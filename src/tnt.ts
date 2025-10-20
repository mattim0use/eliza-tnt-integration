import { request } from 'undici';

interface TntIngestPayload {
  guildId?: string;
  channelId: string;
  messageId: string;
  authorId: string;
  authorName?: string;
  text: string;
  createdAt: string; // ISO
}

interface TntContextParams {
  channelId: string;
  limit?: number;
}

function normalizeBase(raw?: string): string {
  if (!raw) return 'https://tnt-v2-staging.api.bot.fun';
  return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

function getBase(): string {
  return normalizeBase(process.env.BONFIRES_API_BASE || process.env.TNT_API_BASE);
}

function getIngestPath(): string {
  return process.env.BONFIRES_INGEST_PATH || process.env.TNT_INGEST_PATH || '/knowledge_graph/episode_update';
}

function getAgentId(): string | undefined {
  return process.env.BONFIRES_AGENT_ID || process.env.TNT_AGENT_ID || process.env.AGENT_ID;
}

type RouteStyle = 'query' | 'header' | 'path';
function getRouteStyle(): RouteStyle {
  const raw = (process.env.BONFIRES_ROUTE_STYLE || process.env.TNT_ROUTE_STYLE || 'query').toLowerCase();
  if (raw === 'header' || raw === 'path') return raw as RouteStyle;
  return 'query';
}

function enabled(): boolean {
  // Support either the original highway flag or the TNT-specific toggle
  const a = process.env.DISCORD_KENGRAM_HIGHWAY;
  const b = process.env.TNT_CONTEXT_ENABLE;
  return a === '1' || a === 'true' || a === 'TRUE' || b === '1' || b === 'true' || b === 'TRUE';
}

export async function pushMessageToTNT(payload: TntIngestPayload): Promise<void> {
  if (!enabled()) return;
  const base = getBase();
  const ingestPath = getIngestPath();
  const agentId = getAgentId();
  const style = getRouteStyle();
  const url = style === 'path' && agentId
    ? `${base}/agents/${encodeURIComponent(agentId)}${ingestPath}`
    : `${base}${ingestPath}${style === 'query' && agentId ? `?agentId=${encodeURIComponent(agentId)}` : ''}`;
  try {
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] push', { url, channelId: payload.channelId, messageId: payload.messageId, agentId, style });
    }
    const body = {
      agent_config_id: agentId,
      bonfire_id: agentId,
      episode: {
        uuid: `${payload.channelId}-episode`,
        name: `discord:${payload.channelId}`,
        summary: `discord channel ${payload.channelId} episode`,
        content: `Discord channel ${payload.channelId} episode`,
        start_time: payload.createdAt,
        end_time: null
      },
      events: [
        {
          source: 'discord',
          guildId: payload.guildId,
          channelId: payload.channelId,
          messageId: payload.messageId,
          authorId: payload.authorId,
          authorName: payload.authorName,
          text: payload.text,
          createdAt: payload.createdAt
        }
      ]
    };
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiKey = process.env.BONFIRES_INGEST_API_KEY || process.env.TNT_API_KEY;
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
      headers['x-api-key'] = apiKey;
    }
    if (style === 'header' && agentId) headers['x-agent-id'] = agentId;
    await request(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });
  } catch {
    // silent fail to avoid blocking chat
  }
}

export async function fetchRecentFromTNT({ channelId, limit = 50 }: TntContextParams): Promise<string> {
  if (!enabled()) return '';
  const base = getBase();
  const agentId = getAgentId();
  const style = getRouteStyle();
  const url = style === 'path' && agentId
    ? `${base}/agents/${encodeURIComponent(agentId)}/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}`
    : `${base}/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}${style === 'query' && agentId ? `&agentId=${encodeURIComponent(agentId)}` : ''}`;
  try {
    if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
      // eslint-disable-next-line no-console
      console.log('[CTX:TNT] fetch', { url });
    }
    const res = await request(url, { method: 'GET' });
    const json = await res.body.json() as any;
    if (!Array.isArray(json)) return '';
    const lines = json.map((m: any) => {
      const ts = m.createdAt || m.timestamp || new Date().toISOString();
      const who = m.authorName || m.author || m.authorId || 'user';
      const text = m.text || m.content || '';
      return `[${new Date(ts).toLocaleString()}] ${who}: ${text}`;
    });
    return lines.join('\n');
  } catch {
    return '';
  }
}


