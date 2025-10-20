export interface AppEnv {
  DISCORD_APPLICATION_ID: string;
  DISCORD_API_TOKEN: string;
  AGENT_DISCORD_NAME: string;
  CHANNEL_IDS?: string;
  DISCORD_KENGRAM_HIGHWAY: boolean;
  BONFIRES_API_BASE?: string;
  BONFIRES_INGEST_API_KEY?: string;
  BONFIRES_CONTEXT_ENDPOINT?: string;
}

function toBool(value: string | undefined): boolean {
  return value === '1' || value === 'true' || value === 'TRUE';
}

export function getEnv(): AppEnv {
  const DISCORD_APPLICATION_ID = process.env.DISCORD_APPLICATION_ID || '';
  const DISCORD_API_TOKEN = process.env.DISCORD_API_TOKEN || '';
  if (!DISCORD_APPLICATION_ID) throw new Error('Missing DISCORD_APPLICATION_ID');
  if (!DISCORD_API_TOKEN) throw new Error('Missing DISCORD_API_TOKEN');

  const AGENT_DISCORD_NAME = process.env.AGENT_DISCORD_NAME || '{YOUR DISCORD BOT NAME}'; //update this to your specific discord bot name
  const CHANNEL_IDS = process.env.CHANNEL_IDS;
  const DISCORD_KENGRAM_HIGHWAY = toBool(process.env.DISCORD_KENGRAM_HIGHWAY);
  const BONFIRES_API_BASE = process.env.BONFIRES_API_BASE;
  const BONFIRES_INGEST_API_KEY = process.env.BONFIRES_INGEST_API_KEY;
  const BONFIRES_CONTEXT_ENDPOINT = process.env.BONFIRES_CONTEXT_ENDPOINT;

  return {
    DISCORD_APPLICATION_ID,
    DISCORD_API_TOKEN,
    AGENT_DISCORD_NAME,
    CHANNEL_IDS,
    DISCORD_KENGRAM_HIGHWAY,
    BONFIRES_API_BASE,
    BONFIRES_INGEST_API_KEY,
    BONFIRES_CONTEXT_ENDPOINT
  };
}



