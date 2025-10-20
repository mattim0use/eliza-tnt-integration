import { request } from 'undici';

// Prefer runtime character settings when available, fallback to env
let runtimeSettings: Record<string, any> = {};
function getSetting(name: string): string | undefined {
  const v = (runtimeSettings && (runtimeSettings as any)[name]) as string | undefined;
  return (v !== undefined && v !== null && String(v).length > 0) ? String(v) : process.env[name];
}

function enabled(): boolean {
  const a = getSetting('DISCORD_KENGRAM_HIGHWAY');
  const b = getSetting('TNT_CONTEXT_ENABLE');
  return a === '1' || a === 'true' || a === 'TRUE' || b === '1' || b === 'true' || b === 'TRUE';
}

function normalizeBase(raw?: string): string {
  if (!raw) return 'https://tnt-v2-staging.api.bot.fun';
  return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

function getBase(): string {
  return normalizeBase(getSetting('BONFIRES_API_BASE') || getSetting('TNT_API_BASE'));
}

function getIngestPath(): string {
  return getSetting('BONFIRES_INGEST_PATH') || getSetting('TNT_INGEST_PATH') || '/knowledge_graph/episode_update';
}

function getAgentId(): string | undefined {
  return getSetting('BONFIRES_AGENT_ID') || getSetting('TNT_AGENT_ID') || getSetting('AGENT_ID');
}

function getAgentConfigId(): string | undefined {
  return getSetting('BONFIRES_AGENT_CONFIG_ID') || getSetting('TNT_AGENT_CONFIG_ID') || getAgentId();
}

type RouteStyle = 'query' | 'header' | 'path';
function getRouteStyle(): RouteStyle {
  const raw = (getSetting('BONFIRES_ROUTE_STYLE') || getSetting('TNT_ROUTE_STYLE') || 'query').toLowerCase();
  if (raw === 'header' || raw === 'path') return raw as RouteStyle;
  return 'query';
}

type FetchMode = 'messages' | 'delve';
function getFetchMode(): FetchMode {
  const raw = (getSetting('BONFIRES_FETCH_MODE') || getSetting('TNT_FETCH_MODE') || 'messages').toLowerCase();
  return raw === 'delve' ? 'delve' : 'messages';
}

function getDelvePath(): string {
  return getSetting('BONFIRES_DELVE_PATH') || getSetting('TNT_DELVE_PATH') || '/delve';
}

function getMaxContextChars(): number {
  const raw = getSetting('BONFIRES_MAX_CONTEXT_CHARS') || getSetting('TNT_MAX_CONTEXT_CHARS');
  const n = raw ? parseInt(raw, 10) : 4000;
  return Number.isFinite(n) && n > 256 ? n : 4000;
}

// Track pushed messageIds to avoid duplicates in a single process
const pushedIds = new Set<string>();

// Keep a stable episode UUID per channel for this process
const episodeIdByChannel = new Map<string, string>();

function isLikelyDiscordChannelId(id?: string): boolean {
  if (!id) return false;
  return /^[0-9]{15,22}$/.test(id); // Discord snowflakes are 17-19 digits typically
}

function getEnvDefaultChannelId(): string | undefined {
  const raw = getSetting('DISCORD_CHANNEL_ID') || getSetting('CHANNEL_IDS') || getSetting('DISCORD_LISTEN_CHANNEL_IDS') || getSetting('DISCORD_LISTEN_CHANNELS');
  if (!raw) return undefined;
  const first = raw.split(',')[0]?.trim();
  return first || undefined;
}

function extractFromMessage(message: any): {
  channelId?: string;
  guildId?: string;
  authorId?: string;
  authorName?: string;
  source?: string;
} {
  if (!message || typeof message !== 'object') return {};
  const content = (message as any).content || {};
  const meta = (message as any).metadata || (message as any).meta || {};
  const ctx = (message as any).context || {};
  const channelObj = (message as any).channel || {};
  const authorObj = (message as any).author || {};

  const source = (message as any).source || (message as any).platform || (message as any).provider || ctx.source || ctx.platform;
  const channelId =
    (message as any).channelId ||
    ctx.channelId ||
    meta.channelId ||
    channelObj.id ||
    content.channelId ||
    (message as any).roomId; // fallback to internal room

  const guildId =
    (message as any).serverId ||
    ctx.serverId ||
    meta.serverId ||
    (message as any).guildId ||
    content.serverId;

  const authorId =
    (message as any).userId ||
    ctx.userId ||
    meta.userId ||
    (message as any).authorId ||
    authorObj.id;

  const authorName =
    (message as any).userName ||
    ctx.userName ||
    meta.userName ||
    (message as any).authorName ||
    authorObj.username ||
    authorObj.name;

  return { channelId, guildId, authorId, authorName, source };
}

function extractTextFromAny(message: any): string | undefined {
  try {
    if (!message) return undefined;
    const c = (message as any).content;
    if (typeof c === 'string') return c;
    if (c && typeof c.text === 'string') return c.text;
    if (typeof (message as any).text === 'string') return (message as any).text;
    if (typeof (message as any).body === 'string') return (message as any).body;
    if (typeof (message as any).summary === 'string') return (message as any).summary;
    return undefined;
  } catch {
    return undefined;
  }
}

function messageMentionsAgent(text: string | undefined): boolean {
  if (!text) return false;
  const name = getSetting('AGENT_DISCORD_NAME');
  const raw = getSetting('DISCORD_MESSAGE_NAME_REGEX') || `(^|\\W)(${name}|<@!?\\d+>)(\\W|$)`;
  try {
    const re = new RegExp(raw, 'i');
    return re.test(text);
  } catch {
    try {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re2 = new RegExp(`(^|\\W)(${esc})(\\W|$)`, 'i');
      return re2.test(text);
    } catch {
      return false;
    }
  }
}

function pickDiscordChannelId(preferred?: string): string | undefined {
  if (isLikelyDiscordChannelId(preferred)) return preferred as string;
  return getEnvDefaultChannelId();
}

function generateUUID(): string {
  // Lightweight UUID v4-ish generator without external deps
  // Not cryptographically secure; sufficient for correlation
  const s = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
  return `${s()}${s()}-${s()}-${s()}-${s()}-${s()}${s()}${s()}`;
}

function getOrCreateEpisodeId(channelId: string): string {
  const existing = episodeIdByChannel.get(channelId);
  if (existing) return existing;
  const created = generateUUID();
  episodeIdByChannel.set(channelId, created);
  return created;
}

function isEpisodeUpdateMode(): boolean {
  const path = getIngestPath();
  return path.includes('knowledge_graph/episode_update');
}

function isStackMode(): boolean {
  const mode = (getSetting('BONFIRES_INGEST_MODE') || '').toLowerCase();
  const flag = getSetting('BONFIRES_STACK_ENABLE') || getSetting('TNT_STACK_ENABLE');
  return mode === 'stack' || flag === '1' || flag === 'true' || flag === 'TRUE';
}

function isStackAutoProcess(): boolean {
  const v = getSetting('BONFIRES_STACK_PROCESS') || getSetting('BONFIRES_STACK_PROCESS_AFTER_ADD');
  return v === '1' || v === 'true' || v === 'TRUE';
}

function getStackAddUrl(agentId: string): string | undefined {
  const base = getBase();
  if (!agentId) return undefined;
  return `${base}/agents/${encodeURIComponent(agentId)}/stack/add`;
}

function getStackProcessUrl(agentId: string): string | undefined {
  const base = getBase();
  if (!agentId) return undefined;
  return `${base}/agents/${encodeURIComponent(agentId)}/stack/process`;
}

async function pushToStack(payload: {
  guildId?: string;
  channelId: string;
  messageId: string;
  authorId: string;
  authorName?: string;
  text: string;
  createdAt: string;
}) {
  const agentId = getAgentId();
  const url = agentId ? getStackAddUrl(agentId) : undefined;
  if (!url) return;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = process.env.BONFIRES_INGEST_API_KEY || process.env.TNT_API_KEY;
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
    headers['x-api-key'] = apiKey;
  }
  const body = {
    message: {
      text: payload.text,
      userId: payload.authorId,
      chatId: payload.channelId,
      timestamp: payload.createdAt,
      messageId: payload.messageId,
      authorName: payload.authorName,
      guildId: payload.guildId,
      source: 'discord'
    }
  };
  if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
    // eslint-disable-next-line no-console
    console.log('[CTX:TNT] stack/add', { url, channelId: payload.channelId, messageId: payload.messageId, agentId });
  }
  try {
    const res = await request(url, { method: 'POST', headers, body: JSON.stringify(body) });
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      let text = '';
      try { text = await res.body.text(); } catch {}
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] stack/add result', { status: (res as any).statusCode ?? (res as any).status ?? 0, body: text?.slice(0, 200) });
    }
  } catch (err) {
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] stack/add error', err);
    }
  }
  const autoProcess = getSetting('BONFIRES_STACK_PROCESS') || getSetting('BONFIRES_STACK_PROCESS_AFTER_ADD');
  if (autoProcess === '1' || autoProcess === 'true' || autoProcess === 'TRUE') {
    const purl = getStackProcessUrl(agentId!);
    if (purl) {
      try {
        if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
          // eslint-disable-next-line no-console
          console.log('[CTX:TNT] stack/process', { url: purl });
        }
        const res2 = await request(purl, { method: 'POST', headers: { ...headers } });
        if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
          let text2 = '';
          try { text2 = await res2.body.text(); } catch {}
          // eslint-disable-next-line no-console
          console.log('[CTX:TNT] stack/process result', { status: (res2 as any).statusCode ?? (res2 as any).status ?? 0, body: text2?.slice(0, 200) });
        }
      } catch (err) {
        if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
          // eslint-disable-next-line no-console
          console.log('[CTX:TNT] stack/process error', err);
        }
      }
    }
  }
}

function buildEpisodeUpdatePayload(args: {
  agentId?: string;
  channelId: string;
  guildId?: string;
  messageId: string;
  authorId: string;
  authorName?: string;
  text: string;
  createdAt: string;
}): any {
  const { agentId, channelId, guildId, messageId, authorId, authorName, text, createdAt } = args;
  const episodeUuid = getOrCreateEpisodeId(channelId);
  const episodeName = `discord:${channelId}`;
  const episodeSummary = `discord channel ${channelId} episode`;
  const episodeContent = `Discord channel ${channelId} episode`; // minimal content to pass validation
  return {
    agent_config_id: agentId,
    bonfire_id: agentId,
    episode: {
      uuid: episodeUuid,
      name: episodeName,
      summary: episodeSummary,
      content: episodeContent,
      start_time: createdAt,
      end_time: null
    },
    events: [
      {
        source: 'discord',
        guildId,
        channelId,
        messageId,
        authorId,
        authorName,
        text,
        createdAt
      }
    ]
  };
}

async function pushMessage(payload: {
  guildId?: string;
  channelId: string;
  messageId: string;
  authorId: string;
  authorName?: string;
  text: string;
  createdAt: string;
}) {
  if (!enabled()) return;
  const agentId = getAgentId();
  const style = getRouteStyle();
  const base = getBase();
  const ingestPath = getIngestPath();
  const url = style === 'path' && agentId
    ? `${base}/agents/${encodeURIComponent(agentId)}${ingestPath}`
    : `${base}${ingestPath}${style === 'query' && agentId ? `?agentId=${encodeURIComponent(agentId)}` : ''}`;
  if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
    // eslint-disable-next-line no-console
    console.log('[CTX:TNT] push', { url, channelId: payload.channelId, messageId: payload.messageId, agentId, style });
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = process.env.BONFIRES_INGEST_API_KEY || process.env.TNT_API_KEY;
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
    headers['x-api-key'] = apiKey; // support either style
  }
  if (style === 'header' && agentId) {
    headers['x-agent-id'] = agentId;
  }
  try {
    // Log routing decision up-front
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      const route = isStackMode() && agentId ? (getStackAddUrl(agentId) || '(no-url)') : url;
      const mode = isStackMode() && agentId ? 'stack' : (isEpisodeUpdateMode() ? 'episode_update' : 'raw');
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] ingestRoute', { mode, route, autoProcess: isStackAutoProcess() });
    }

    const body = isEpisodeUpdateMode()
      ? buildEpisodeUpdatePayload({
          agentId,
          channelId: payload.channelId,
          guildId: payload.guildId,
          messageId: payload.messageId,
          authorId: payload.authorId,
          authorName: payload.authorName,
          text: payload.text,
          createdAt: payload.createdAt
        })
      : payload;
    if (isStackMode() && agentId) {
      await pushToStack(payload);
      return;
    }
    const res = await request(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });
    const status = (res as any).statusCode ?? (res as any).status ?? 0;
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      let text = '';
      try { text = await res.body.text(); } catch {}
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] pushResult', { status, body: text?.slice(0, 200) });
    }
  } catch (err) {
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] pushError', err);
    }
  }
}

async function fetchRecent(channelId: string, limit = 50): Promise<string> {
  if (!enabled()) return '';
  const agentId = getAgentId();
  const style = getRouteStyle();
  const base = getBase();
  const url = style === 'path' && agentId
    ? `${base}/agents/${encodeURIComponent(agentId)}/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}`
    : `${base}/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}${style === 'query' && agentId ? `&agentId=${encodeURIComponent(agentId)}` : ''}`;
  if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
    // eslint-disable-next-line no-console
    console.log('[CTX:TNT] fetch', { url, agentId, style });
  }
  try {
    const res = await request(url, { method: 'GET' });
    const status = (res as any).statusCode ?? (res as any).status ?? 0;
    const json = await res.body.json() as any;
    if (!Array.isArray(json)) return '';
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] fetchResult', { status, count: json.length });
    }
    return json.map((m: any) => {
      const ts = m.createdAt || m.timestamp || new Date().toISOString();
      const who = m.authorName || m.author || m.authorId || 'user';
      const text = m.text || m.content || '';
      return `[${new Date(ts).toLocaleString()}] ${who}: ${text}`;
    }).join('\n');
  } catch {
    return '';
  }
}

async function fetchDelve(channelId: string, queryText: string | undefined, limit = 50): Promise<string> {
  if (!enabled()) return '';
  const agentId = getAgentId();
  const agentConfigId = getAgentConfigId();
  const style = getRouteStyle();
  const base = getBase();
  const delvePath = getDelvePath();
  const url = style === 'path' && agentId
    ? `${base}/agents/${encodeURIComponent(agentId)}${delvePath}`
    : `${base}${delvePath}${style === 'query' && agentId ? `?agentId=${encodeURIComponent(agentId)}` : ''}`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = process.env.BONFIRES_INGEST_API_KEY || process.env.TNT_API_KEY;
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
    headers['x-api-key'] = apiKey;
  }
  if (style === 'header' && agentId) headers['x-agent-id'] = agentId;
  const bodyPayload = {
    channelId,
    limit,
    // include both field names to maximize compatibility
    text: queryText || '',
    query: queryText || '',
    agent_config_id: agentConfigId
  };
  if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
    // eslint-disable-next-line no-console
    console.log('[CTX:TNT] delve', { url, agentId, style, bytes: (queryText || '').length });
  }
  try {
    const res = await request(url, { method: 'POST', headers, body: JSON.stringify(bodyPayload) });
    const status = (res as any).statusCode ?? (res as any).status ?? 0;
    let text = '';
    try { text = await res.body.text(); } catch {}
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] delveResult', { status, body: text.slice(0, 200) });
    }
    // attempt to parse JSON and extract array of texts
    try {
      const json = JSON.parse(text);
      const lines: string[] = [];
      const add = (s: string) => { if (s && s.trim()) lines.push(s.trim()); };
      const toTs = (v: any) => new Date((v || new Date()).toString()).toLocaleString();
      // Episodes
      const episodes = Array.isArray(json?.episodes) ? json.episodes : [];
      for (const e of episodes) {
        const ts = toTs(e?.valid_at || e?.created_at);
        let content = e?.content || e?.summary || e?.name || '';
        if (typeof content === 'object') content = JSON.stringify(content);
        add(`[${ts}] episode: ${String(content).slice(0, 400)}`);
      }
      // Entities
      const entities = Array.isArray(json?.entities) ? json.entities : [];
      for (const ent of entities) {
        const ts = toTs(ent?.created_at);
        add(`[${ts}] entity ${ent?.name || 'entity'}: ${String(ent?.summary || '').slice(0, 300)}`);
      }
      // Edges
      const edges = Array.isArray(json?.edges) ? json.edges : [];
      for (const edge of edges) {
        const ts = toTs(edge?.valid_at || edge?.created_at);
        add(`[${ts}] ${edge?.name || 'edge'}: ${String(edge?.fact || '').slice(0, 200)}`);
      }
      if (!lines.length) {
        // Fallback deep extraction
        const gathered: string[] = [];
        const visit = (node: any, depth = 0) => {
          if (!node || depth > 4 || gathered.length > 200) return;
          if (typeof node === 'string') { if (node.trim()) gathered.push(node.trim()); return; }
          if (Array.isArray(node)) { for (const x of node) visit(x, depth + 1); return; }
          if (typeof node === 'object') {
            const keys = ['text','content','body','summary','title','name'];
            for (const k of keys) if (node[k]) visit(node[k], depth + 1);
            for (const k in node) if (!keys.includes(k)) visit(node[k], depth + 1);
          }
        };
        visit(json);
        lines.push(...gathered.slice(0, 50));
      }
      const budget = getMaxContextChars();
      let out = '';
      for (const l of lines) {
        const next = out ? `${out}\n${l}` : l;
        if (next.length > budget) break;
        out = next;
      }
      if (out) return out;
      // generic deep string extraction fallback
      const gathered: string[] = [];
      const visit = (node: any, depth = 0) => {
        if (!node || depth > 4 || gathered.length > 200) return;
        if (typeof node === 'string') { if (node.trim()) gathered.push(node.trim()); return; }
        if (Array.isArray(node)) { for (const x of node) visit(x, depth + 1); return; }
        if (typeof node === 'object') {
          const keys = ['text','content','body','summary','title','name'];
          for (const k of keys) if (node[k]) visit(node[k], depth + 1);
          for (const k in node) if (!keys.includes(k)) visit(node[k], depth + 1);
        }
      };
      visit(json);
      if (gathered.length) return gathered.slice(0, 100).join('\n');
    } catch {
      // ignore parse errors, fallback to raw text
    }
    return '';
  } catch (err) {
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] delveError', err);
    }
    return '';
  }
}

const tntContextPlugin = {
  name: 'tnt-context-plugin',
  description: 'Pushes messages to TNT/BONFIRES base and enriches context with recent TNT messages.',
  priority: 0,
  async init(_config: Record<string, string>, _runtime: any) {
    try {
      runtimeSettings = { ...(_runtime?.character?.settings || {}), ...(_config || {}) };
    } catch {
      runtimeSettings = { ...(_config || {}) };
    }
    // Always log basic init so we can confirm plugin activation under the CLI
    // eslint-disable-next-line no-console
    console.log('[CTX:TNT] init', {
      enabled: enabled(),
      base: getBase(),
      highway: getSetting('DISCORD_KENGRAM_HIGHWAY'),
      debugContext: getSetting('DEBUG_CONTEXT'),
      fetchMode: getFetchMode(),
      routeStyle: getRouteStyle(),
      ingestPath: getIngestPath(),
      delvePath: getDelvePath(),
      agentId: getAgentId(),
      stackMode: isStackMode()
    });
  },
  providers: [
    {
      name: 'tnt-recent-context',
      description: 'Recent messages from TNT for this Discord channel',
      position: 5,
      async get(_runtime: any, message: any) {
        try {
          const extracted = extractFromMessage(message);
          const channelId = pickDiscordChannelId(extracted.channelId);
          if (!channelId) {
            if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
              // eslint-disable-next-line no-console
              console.log('[CTX:TNT] provider skipped: missing channelId', {
                source: extracted.source,
                envFallback: getEnvDefaultChannelId()
              });
            }
            return { text: '' };
          }
          // Opportunistically ingest the triggering message if available
          const incomingText = extractTextFromAny(message);
          const incomingId = (message as any)?.id as string | undefined;
          const authorId = extracted.authorId || 'unknown';
          if (enabled() && incomingText) {
            const key = incomingId || `${Date.now()}`;
            if (!pushedIds.has(key)) {
              if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
                // eslint-disable-next-line no-console
                console.log('[CTX:TNT] provider ingest', { channelId, bytes: incomingText.length });
              }
              await pushMessage({
                guildId: extracted.guildId,
                channelId,
                messageId: key,
                authorId,
                authorName: extracted.authorName,
                text: incomingText,
                createdAt: new Date().toISOString()
              });
              pushedIds.add(key);
            }
          }
          else if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
            // eslint-disable-next-line no-console
            console.log('[CTX:TNT] provider skipped ingest', { reason: !incomingText ? 'no_text' : 'disabled' });
          }
          const mode = getFetchMode();
          const allowDelve = messageMentionsAgent(incomingText);
          let text = '';
          if (mode === 'delve') {
            text = allowDelve ? (await fetchDelve(channelId, incomingText, 50)) : '';
          } else {
            text = await fetchRecent(channelId, 50);
          }
          if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
            // eslint-disable-next-line no-console
            console.log('[CTX:TNT] provider returned chars', text.length, { channelId });
          }
          return { text };
        } catch {
          return { text: '' };
        }
      }
    }
  ],
  events: {
    MESSAGE_RECEIVED: [
      async ({ message }: any) => {
        try {
          const extracted = extractFromMessage(message);
          const channelId = pickDiscordChannelId(extracted.channelId);
          const guildId = extracted.guildId;
          const authorId = extracted.authorId as string | undefined;
          const text = extractTextFromAny(message) || '';
          if (!channelId || !authorId || !text) return;
          if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
            // eslint-disable-next-line no-console
            console.log('[CTX:TNT] onMessage', { channelId, guildId, bytes: text.length, source: extracted.source });
          }
          await pushMessage({
            guildId,
            channelId,
            messageId: (message as any).id || `${Date.now()}`,
            authorId: authorId!,
            authorName: extracted.authorName,
            text,
            createdAt: new Date().toISOString()
          });
        } catch {
          // ignore
        }
      }
    ],
    // Internal message bus often uses lowercase names
    new_message: [
      async (payload: any) => {
        const message = payload?.message ?? payload;
        if (!message) return;
        try {
          const extracted = extractFromMessage(message);
          const channelId = pickDiscordChannelId(extracted.channelId);
          const guildId = extracted.guildId;
          const authorId = extracted.authorId as string | undefined;
          const text = extractTextFromAny(message) || '';
          if (!channelId || !authorId || !text) return;
          if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
            // eslint-disable-next-line no-console
            console.log('[CTX:TNT] onMessage(new_message)', { channelId, guildId, bytes: text.length, source: extracted.source });
          }
          await pushMessage({
            guildId,
            channelId,
            messageId: (message as any).id || `${Date.now()}`,
            authorId: authorId!,
            authorName: extracted.authorName,
            text,
            createdAt: new Date().toISOString()
          });
        } catch {}
      }
    ],
    MESSAGE: [
      async (payload: any) => {
        const message = payload?.message ?? payload;
        if (!message) return;
        try {
          const extracted = extractFromMessage(message);
          const channelId = pickDiscordChannelId(extracted.channelId);
          const guildId = extracted.guildId;
          const authorId = extracted.authorId as string | undefined;
          const text = extractTextFromAny(message) || '';
          if (!channelId || !authorId || !text) return;
          if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
            // eslint-disable-next-line no-console
            console.log('[CTX:TNT] onMessage(MESSAGE)', { channelId, guildId, bytes: text.length, source: extracted.source });
          }
          await pushMessage({
            guildId,
            channelId,
            messageId: (message as any).id || `${Date.now()}`,
            authorId: authorId!,
            authorName: extracted.authorName,
            text,
            createdAt: new Date().toISOString()
          });
        } catch {}
      }
    ],
    NEW_MESSAGE: [
      async (payload: any) => {
        const message = payload?.message ?? payload;
        if (!message) return;
        try {
          const extracted = extractFromMessage(message);
          const channelId = pickDiscordChannelId(extracted.channelId);
          const guildId = extracted.guildId;
          const authorId = extracted.authorId as string | undefined;
          const text = extractTextFromAny(message) || '';
          if (!channelId || !authorId || !text) return;
          if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
            // eslint-disable-next-line no-console
            console.log('[CTX:TNT] onMessage(NEW_MESSAGE)', { channelId, guildId, bytes: text.length, source: extracted.source });
          }
          await pushMessage({
            guildId,
            channelId,
            messageId: (message as any).id || `${Date.now()}`,
            authorId: authorId!,
            authorName: extracted.authorName,
            text,
            createdAt: new Date().toISOString()
          });
        } catch {}
      }
    ]
  }
};

export default tntContextPlugin;



