import 'dotenv/config';
// Avoid type imports; different package versions export different type names
import bootstrapPlugin from '@elizaos/plugin-bootstrap';
import discordPlugin from '@elizaos/plugin-discord';
import sqlPlugin from '@elizaos/plugin-sql';

const character = {
  name: process.env.AGENT_DISCORD_NAME,
  description: 'Discord agent that responds only when addressed by name and uses recent channel context.',
  clients: ['discord'],
  plugins: [bootstrapPlugin, sqlPlugin, discordPlugin],
  settings: {
    DISCORD_APPLICATION_ID: process.env.DISCORD_APPLICATION_ID || '',
    DISCORD_API_TOKEN: process.env.DISCORD_API_TOKEN || '',
    // Only include CHANNEL_IDS when provided and non-empty
    ...(process.env.CHANNEL_IDS ? { CHANNEL_IDS: process.env.CHANNEL_IDS } : {}),
    // Local dev DB defaults (PGLite-based project flow uses .eliza dir)
    SQL_DIALECT: process.env.SQL_DIALECT || 'pglite',
    DATABASE_URL: process.env.DATABASE_URL || 'pglite://local',
    SQL_DATABASE_URL: process.env.SQL_DATABASE_URL || 'pglite://local',
    PGLITE_DIR: process.env.PGLITE_DIR || './.eliza/pglite',
    SECRET_SALT: process.env.SECRET_SALT || 'dev-only-secret-salt'
  }
};

export const projectAgent = {
  character,
  init: async () => {
    // No-op: the CLI runtime will handle plugin migrations and startup
  }
};

const project = {
  agents: [projectAgent]
};

export default project;


