import { mkdir, writeFile, appendFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface StoredMessage {
  serverId: string;
  serverName?: string;
  channelId: string;
  authorId: string;
  authorName?: string;
  text: string;
  timestamp: string; // ISO
}

const DATA_ROOT = join(process.cwd(), 'data');

function channelFilePath(channelId: string): string {
  return join(DATA_ROOT, `${channelId}.jsonl`);
}

export async function appendMessage(msg: StoredMessage): Promise<void> {
  const file = channelFilePath(msg.channelId);
  const dir = dirname(file);
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
  if (!existsSync(file)) {
    await writeFile(file, '', 'utf8');
  }
  const line = JSON.stringify(msg) + '\n';
  await appendFile(file, line, 'utf8');
}

export async function getRecentContext(channelId: string, maxChars: number = 6000): Promise<string> {
  const file = channelFilePath(channelId);
  if (!existsSync(file)) return '';
  const content = await readFile(file, 'utf8');
  const lines = content.trim().split('\n').filter(Boolean);
  // Take from the end until we hit maxChars
  let acc = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(lines[i]) as StoredMessage;
      const line = `[${new Date(obj.timestamp).toLocaleString()}] ${obj.authorName ?? obj.authorId}: ${obj.text}`;
      const next = `${line}\n${acc}`;
      if (next.length > maxChars && acc.length > 0) break;
      acc = next;
    } catch {
      // ignore bad line
    }
  }
  return acc;
}



