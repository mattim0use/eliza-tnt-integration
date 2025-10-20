import { request } from 'undici';

interface IngestPayload {
  serverId: string;
  channelId: string;
  authorId: string;
  authorName?: string;
  text: string;
  messageId: string;
  createdAt: string;
}

interface ContextParams {
  serverId: string;
  channelId: string;
  recentText: string;
}

function enabled(): boolean {
  return process.env.DISCORD_KENGRAM_HIGHWAY === 'true' || process.env.DISCORD_KENGRAM_HIGHWAY === '1';
}

export async function maybeSendToBonfires(payload: IngestPayload): Promise<void> {
  if (!enabled()) return;
  const base = process.env.BONFIRES_API_BASE || 'https://api.bonfires.ai';
  const apiKey = process.env.BONFIRES_INGEST_API_KEY;
  if (!apiKey) return; // silently skip if not configured
  try {
    await request(`${base}/ingest/discord`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(payload)
    });
  } catch {
    // no-op: avoid failing the bot on network issues
  }
}

export async function maybeFetchBonfiresContext(params: ContextParams): Promise<string> {
  if (!enabled()) return '';
  const endpoint = process.env.BONFIRES_CONTEXT_ENDPOINT || `${process.env.BONFIRES_API_BASE || 'https://api.bonfires.ai'}/context`; 
  try {
    const res = await request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverId: params.serverId,
        channelId: params.channelId,
        recentText: params.recentText
      })
    });
    const json = await res.body.json() as any;
    return String(json?.context || '');
  } catch {
    return '';
  }
}



