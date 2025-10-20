import 'dotenv/config';
import * as bootstrapMod from '@elizaos/plugin-bootstrap';
import * as discordMod from '@elizaos/plugin-discord';
import * as sqlMod from '@elizaos/plugin-sql';
import { getEnv } from './env.js';
import { appendMessage, getRecentContext } from './messageStore.js';
import { generateReply } from './llm.js';
import { maybeSendToBonfires, maybeFetchBonfiresContext } from './bonfires.js';
import { Client as DiscordClient, GatewayIntentBits, Partials, Events } from 'discord.js';
import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pushMessageToTNT, fetchRecentFromTNT } from './tnt.js';

const env = getEnv();

// Character configuration for Eliza runtime (we leverage Discord service + lifecycle)
const settings: { [key: string]: string | number | boolean | Record<string, any> } = {
  DISCORD_APPLICATION_ID: env.DISCORD_APPLICATION_ID,
  DISCORD_API_TOKEN: env.DISCORD_API_TOKEN
};
if (env.CHANNEL_IDS) settings.CHANNEL_IDS = env.CHANNEL_IDS;

function pickPlugin(mod: any, key: string) {
  if (!mod) return undefined;
  // Prefer named export
  if (mod[key]) return mod[key];
  // Some packages export plugin on default
  if (mod.default?.[key]) return mod.default[key];
  // Some packages export the plugin itself as default
  if (mod.default && mod.default.name) return mod.default;
  // Last resort: module object if it looks like a plugin
  if (mod.name && (mod.services || mod.actions || mod.__isPlugin)) return mod;
  return undefined;
}

const bootstrapPlugin: any = pickPlugin(bootstrapMod as any, 'bootstrapPlugin') || (bootstrapMod as any).default;
const discordPlugin: any = pickPlugin(discordMod as any, 'discordPlugin') || (discordMod as any).default;
const sqlPlugin: any = (sqlMod as any).sqlPlugin || (sqlMod as any).default || sqlMod;

const defaultDbUrl = process.env.SQL_DATABASE_URL || process.env.DATABASE_URL || `file:${process.cwd().replace(/\\/g, '/')}/data/eliza.db?connection_limit=1&socket_timeout=10`;

const character = {
  name: env.AGENT_DISCORD_NAME,
  description: 'Discord agent that replies when addressed and uses channel context.',
  bio: 'A context-aware Discord agent that responds only when addressed by name.',
  plugins: [bootstrapPlugin, sqlPlugin, discordPlugin].filter(Boolean),
  clients: ['discord'],
  settings: {
    ...settings,
    // Default SQLite DB path if not provided via env
    SQL_DATABASE_URL: defaultDbUrl,
    DATABASE_URL: defaultDbUrl,
    SQL_DIALECT: process.env.SQL_DIALECT || 'sqlite'
  }
};

function shouldRespond(content: string, botDisplayName: string): boolean {
  const requireMention = (process.env.DISCORD_REQUIRE_MENTION === 'true' || process.env.DISCORD_REQUIRE_MENTION === '1');
  const replyToMentionsOnly = (process.env.DISCORD_REPLY_TO_MENTIONS_ONLY === 'true' || process.env.DISCORD_REPLY_TO_MENTIONS_ONLY === '1');
  const nameRegexRaw = process.env.DISCORD_MESSAGE_NAME_REGEX || `(^|\\W)(${botDisplayName}|<@!?:?\\d+>)(\\W|$)`;
  let re: RegExp;
  try { re = new RegExp(nameRegexRaw, 'i'); } catch { re = new RegExp(`(^|\\W)(${botDisplayName})(\\W|$)`, 'i'); }
  const matches = re.test(String(content || ''));
  if (requireMention || replyToMentionsOnly) return matches;
  return matches; // default to mention gating if provided
}

function envFlag(name: string): boolean {
  const v = process.env[name];
  return v === '1' || v === 'true' || v === 'TRUE';
}

async function startDiscordJsFallback() {
  // eslint-disable-next-line no-console
  console.log('[DBG] Starting direct discord.js client (plugin disabled or not available)...');
  const client = new DiscordClient({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.DirectMessages
    ],
    partials: [Partials.Channel]
  });

  client.on(Events.ClientReady, (c) => {
    // eslint-disable-next-line no-console
    console.log(`Discord.js connected as ${c.user.tag}. Listening for messages...`);
  });
  client.on('error', (e) => console.error('discord.js error', e));
  client.on('warn', (m) => console.warn('discord.js warn', m));

  client.on(Events.MessageCreate, async (msg) => {
    try {
      if (msg.author?.bot) return;
      if (!msg.channel) return;
      const serverId = (msg.guild?.id) ?? 'dm';
      const serverName = (msg.guild?.name) ?? 'DM';
      const channelId = msg.channel.id;
      const authorId = msg.author.id;
      const authorName = (msg.member?.displayName) ?? msg.author.username;
      const content: string = (typeof msg.content === 'string' ? msg.content : (msg.cleanContent ?? '')) ?? '';

      if (process.env.DEBUG_DISCORD === '1' || process.env.DEBUG_DISCORD === 'true') {
        console.log('[DBG] messageCreate (fallback)', { serverId, channelId, author: authorName, content, hasContent: Boolean(content) });
      }

      await appendMessage({
        serverId,
        serverName,
        channelId,
        authorId,
        authorName,
        text: content,
        timestamp: new Date().toISOString()
      });

      await maybeSendToBonfires({
        serverId,
        channelId,
        authorId,
        authorName,
        text: content,
        messageId: msg.id,
        createdAt: new Date().toISOString()
      });

      const doRespond = shouldRespond(String(content), env.AGENT_DISCORD_NAME);
      if (process.env.DEBUG_DISCORD === '1' || process.env.DEBUG_DISCORD === 'true') {
        console.log('[DBG] shouldRespond (fallback)', { doRespond, key: env.AGENT_DISCORD_NAME });
      }
      if (!doRespond) return;

      let contextFromHighway = '';
      if (env.DISCORD_KENGRAM_HIGHWAY) {
        contextFromHighway = await maybeFetchBonfiresContext({
          serverId,
          channelId,
          recentText: await getRecentContext(channelId, 6000)
        });
      }
      const localContext = await getRecentContext(channelId, 8000);
      const combinedContext = [contextFromHighway, localContext].filter(Boolean).join('\n');

      const system = `You are ${env.AGENT_DISCORD_NAME}, a helpful Discord agent in server "${serverName}". Use the provided recent context heavily, prioritizing relevance. Keep responses concise and conversational.`;
      const reply = await generateReply({ system, context: combinedContext, user: content });
      if (reply && reply.trim().length > 0) {
        await msg.reply({ content: reply.slice(0, 1900) });
      }
    } catch (err) {
      console.error('messageCreate fallback error', err);
    }
  });

  await client.login(env.DISCORD_API_TOKEN);
}

async function main() {
  if (envFlag('DISABLE_ELIZA_DISCORD_PLUGIN')) {
    await startDiscordJsFallback();
    return;
  }
  const core = await import('@elizaos/core');
  const RuntimeCtor = (core as any).AgentRuntime || (core as any).default?.AgentRuntime || (core as any);
  // Ensure data directory exists for local SQLite
  const dataDir = `${process.cwd().replace(/\\/g, '/')}/data`;
  if (!existsSync(dataDir)) {
    try { await mkdir(dataDir, { recursive: true }); } catch {}
  }

  const runtime = new RuntimeCtor({
    character,
    plugins: [bootstrapPlugin, sqlPlugin, discordPlugin].filter(Boolean),
    allAvailablePlugins: [bootstrapPlugin, sqlPlugin, discordPlugin].filter(Boolean),
    settings: {
      DATABASE_URL: defaultDbUrl,
      SQL_DATABASE_URL: defaultDbUrl,
      SQL_DIALECT: 'sqlite'
    }
  });
  try {
    // Some versions require explicit plugin registration
    if (bootstrapPlugin) (runtime as any).registerPlugin?.(bootstrapPlugin);
    if (sqlPlugin) (runtime as any).registerPlugin?.(sqlPlugin);
    if (discordPlugin) (runtime as any).registerPlugin?.(discordPlugin);
  } catch {}

  // Attach after Discord client is ready
  let discordWired = false;
  const tryWireClient = async () => {
    try {
      const discordService = (runtime as any).getService?.('discord');
      const client = discordService?.client;
      if (!client || discordWired) return;

      discordWired = true;
      client.removeAllListeners('messageCreate');

      client.on('ready', () => {
        // eslint-disable-next-line no-console
        console.log(`Discord connected as ${client.user?.tag}. Listening for messages...`);
      });
      client.on('error', (e: any) => console.error('Discord client error:', e));
      client.on('shardError', (e: any) => console.error('Discord shard error:', e));
      client.on('warn', (m: any) => console.warn('Discord warn:', m));

      client.on('messageCreate', async (msg: any) => {
        try {
          if (msg.author?.bot) return;
          if (!msg.channel) return;

          const serverId = msg.guild?.id ?? 'dm';
          const serverName = msg.guild?.name ?? 'DM';
          const channelId = msg.channel.id;
          const authorId = msg.author.id;
          const authorName = msg.member?.displayName ?? msg.author.username;
          const content: string = (typeof msg.content === 'string' ? msg.content : (msg.cleanContent ?? '')) ?? '';

          if (process.env.DEBUG_DISCORD === '1' || process.env.DEBUG_DISCORD === 'true') {
            console.log('[DBG] messageCreate', { serverId, channelId, author: authorName, content, hasContent: Boolean(content) });
          }

          await appendMessage({
            serverId,
            serverName,
            channelId,
            authorId,
            authorName,
            text: content,
            timestamp: new Date().toISOString()
          });

          const doRespond = shouldRespond(String(content), env.AGENT_DISCORD_NAME);
          if (process.env.DEBUG_DISCORD === '1' || process.env.DEBUG_DISCORD === 'true') {
            console.log('[DBG] shouldRespond', { doRespond, key: env.AGENT_DISCORD_NAME });
          }
          if (!doRespond) return;

          let contextFromHighway = '';
          if (env.DISCORD_KENGRAM_HIGHWAY) {
            contextFromHighway = await maybeFetchBonfiresContext({
              serverId,
              channelId,
              recentText: await getRecentContext(channelId, 6000)
            });
          }
          const localContext = await getRecentContext(channelId, 8000);
          const combinedContext = [contextFromHighway, localContext].filter(Boolean).join('\n');

          const system = `You are ${env.AGENT_DISCORD_NAME}, a helpful Discord agent in server "${serverName}". Use the provided recent context heavily, prioritizing relevance. Keep responses concise and conversational.`;
          const userPrompt = content;

          const reply = await generateReply({ system, context: combinedContext, user: userPrompt });
          if (reply && reply.trim().length > 0) {
            await msg.reply({ content: reply.slice(0, 1900) });
          }
        } catch (err) {
          console.error('messageCreate error', err);
        }
      });
    } catch (e) {
      // ignore and retry
    }
  };
  runtime.on('DISCORD_READY', async (event: any) => {
    const { client } = event;
    const me = client.user;
    if (!me) return;
    // eslint-disable-next-line no-console
    console.log(`Discord connected as ${me.tag}. Listening for messages...`);

    if (discordWired) return; // prevent duplicate handlers on reconnects
    discordWired = true;
    client.removeAllListeners('messageCreate');

    client.on('messageCreate', async (msg: any) => {
      try {
        if (msg.author?.bot) return; // ignore bots
        if (!msg.channel) return;

        const serverId = msg.guild?.id ?? 'dm';
        const serverName = msg.guild?.name ?? 'DM';
        const channelId = msg.channel.id;
        const authorId = msg.author.id;
        const authorName = msg.member?.displayName ?? msg.author.username;
        const content: string = (typeof msg.content === 'string' ? msg.content : (msg.cleanContent ?? '')) ?? '';

        if (process.env.DEBUG_DISCORD === '1' || process.env.DEBUG_DISCORD === 'true') {
          // eslint-disable-next-line no-console
          console.log('[DBG] messageCreate', {
            serverId,
            channelId,
            author: authorName,
            content,
            hasContent: Boolean(content)
          });
        }

        // Persist raw message for context
        await appendMessage({
          serverId,
          serverName,
          channelId,
          authorId,
          authorName,
          text: content,
          timestamp: new Date().toISOString()
        });

        // Optional: push to TNT
        await pushMessageToTNT({
          guildId: serverId === 'dm' ? undefined : serverId,
          channelId,
          messageId: msg.id,
          authorId,
          authorName,
          text: content,
          createdAt: msg.createdAt?.toISOString?.() ?? new Date().toISOString()
        });

        // Optional: forward to Bonfires ingestion
        await maybeSendToBonfires({
          serverId,
          channelId,
          authorId,
          authorName,
          text: content,
          messageId: msg.id,
          createdAt: msg.createdAt?.toISOString?.() ?? new Date().toISOString()
        });

        const doRespond = shouldRespond(String(content), env.AGENT_DISCORD_NAME);
        if (process.env.DEBUG_DISCORD === '1' || process.env.DEBUG_DISCORD === 'true') {
          // eslint-disable-next-line no-console
          console.log('[DBG] shouldRespond', { doRespond, key: env.AGENT_DISCORD_NAME });
        }
        if (!doRespond) return;

        // Build conversation context
        let contextFromHighway = '';
        if (env.DISCORD_KENGRAM_HIGHWAY) {
          contextFromHighway = await maybeFetchBonfiresContext({
            serverId,
            channelId,
            recentText: await getRecentContext(channelId, 6000)
          });
        }
        const localContext = await getRecentContext(channelId, 8000);
        const tntContext = await fetchRecentFromTNT({ channelId, limit: 50 });
        const combinedContext = [contextFromHighway, tntContext, localContext].filter(Boolean).join('\n');

        const system = `You are ${env.AGENT_DISCORD_NAME}, a helpful Discord agent in server "${serverName}". Use the provided recent context heavily, prioritizing relevance. Keep responses concise and conversational.`;
        const userPrompt = content;

        const reply = await generateReply({
          system,
          context: combinedContext,
          user: userPrompt
        });

        if (reply && reply.trim().length > 0) {
          await msg.reply({ content: reply.slice(0, 1900) });
        }
      } catch (err) {
        // Best-effort logging via runtime logger if available
        // eslint-disable-next-line no-console
        console.error('messageCreate error', err);
      }
    });
  });

  // Eliza runtime usually starts when constructed; if explicit start is needed in your version,
  // prefer start?() optional call to satisfy typings.
  // Ensure runtime is fully initialized
  await (runtime as any).initialize?.();
  await (runtime as any).start?.();
  // eslint-disable-next-line no-console
  console.log(`Started Discord agent '${env.AGENT_DISCORD_NAME}'. Waiting for events...`);
  // Debug: verify discord service availability
  try {
    const svc = (runtime as any).getService?.('discord');
    // eslint-disable-next-line no-console
    console.log('Discord service available:', Boolean(svc), 'Plugins:', {
      bootstrapType: typeof bootstrapPlugin,
      discordType: typeof discordPlugin,
      bootstrapKeys: Object.keys(bootstrapMod || {}),
      discordKeys: Object.keys(discordMod || {}),
      sqlKeys: Object.keys(sqlMod || {})
    });
  } catch {}

  // Retry wiring the direct Discord client in case DISCORD_READY never fires
  for (let i = 0; i < 30 && !discordWired; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    await tryWireClient();
    if (!discordWired) {
      const svc = (runtime as any).getService?.('discord');
      // eslint-disable-next-line no-console
      console.log(`[DBG] attempt ${i + 1}: discord service present?`, Boolean(svc));
    }
  }

  // If Eliza discord plugin did not wire, fallback to direct discord.js client
  if (!discordWired) {
    // eslint-disable-next-line no-console
    console.log('[DBG] Falling back to direct discord.js client...');
    const client = new DiscordClient({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.DirectMessages
      ],
      partials: [Partials.Channel]
    });

    client.on(Events.ClientReady, (c) => {
      // eslint-disable-next-line no-console
      console.log(`Discord.js connected as ${c.user.tag}. Listening for messages...`);
    });
    client.on('error', (e) => console.error('discord.js error', e));
    client.on('warn', (m) => console.warn('discord.js warn', m));

    client.on(Events.MessageCreate, async (msg) => {
      try {
        if (msg.author?.bot) return;
        if (!msg.channel) return;
        const serverId = (msg.guild?.id) ?? 'dm';
        const serverName = (msg.guild?.name) ?? 'DM';
        const channelId = msg.channel.id;
        const authorId = msg.author.id;
        const authorName = (msg.member?.displayName) ?? msg.author.username;
        const content: string = (typeof msg.content === 'string' ? msg.content : (msg.cleanContent ?? '')) ?? '';

        if (process.env.DEBUG_DISCORD === '1' || process.env.DEBUG_DISCORD === 'true') {
          console.log('[DBG] messageCreate (fallback)', { serverId, channelId, author: authorName, content, hasContent: Boolean(content) });
        }

        await appendMessage({
          serverId,
          serverName,
          channelId,
          authorId,
          authorName,
          text: content,
          timestamp: new Date().toISOString()
        });

        await maybeSendToBonfires({
          serverId,
          channelId,
          authorId,
          authorName,
          text: content,
          messageId: msg.id,
          createdAt: new Date().toISOString()
        });

        const doRespond = shouldRespond(String(content), env.AGENT_DISCORD_NAME);
        if (process.env.DEBUG_DISCORD === '1' || process.env.DEBUG_DISCORD === 'true') {
          console.log('[DBG] shouldRespond (fallback)', { doRespond, key: env.AGENT_DISCORD_NAME });
        }
        if (!doRespond) return;

        let contextFromHighway = '';
        if (env.DISCORD_KENGRAM_HIGHWAY) {
          contextFromHighway = await maybeFetchBonfiresContext({
            serverId,
            channelId,
            recentText: await getRecentContext(channelId, 6000)
          });
        }
        const localContext = await getRecentContext(channelId, 8000);
        const combinedContext = [contextFromHighway, localContext].filter(Boolean).join('\n');

        const system = `You are ${env.AGENT_DISCORD_NAME}, a helpful Discord agent in server "${serverName}". Use the provided recent context heavily, prioritizing relevance. Keep responses concise and conversational.`;
        const reply = await generateReply({ system, context: combinedContext, user: content });
        if (reply && reply.trim().length > 0) {
          await msg.reply({ content: reply.slice(0, 1900) });
        }
      } catch (err) {
        console.error('messageCreate fallback error', err);
      }
    });

    await client.login(env.DISCORD_API_TOKEN);
  }

  // Keep the process alive even if the runtime doesn't block the event loop
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  setInterval(() => { /* keep-alive */ }, ONE_DAY_MS);

  // Optional: surface unexpected errors instead of silent exits
  process.on('uncaughtException', (err) => {
    // eslint-disable-next-line no-console
    console.error('Uncaught exception:', err);
  });
  process.on('unhandledRejection', (reason) => {
    // eslint-disable-next-line no-console
    console.error('Unhandled rejection:', reason);
  });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});


