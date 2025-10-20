import { pushMessageToTNT, fetchRecentFromTNT } from '../tnt.js';

// Minimal Eliza plugin to push Discord messages to TNT and enrich context
const tntContextPlugin = {
  name: 'tnt-context-plugin',
  description: 'Pushes messages to TNT/BONFIRES base and enriches context with recent TNT messages.',
  priority: 0,
  providers: [
    {
      name: 'tnt-recent-context',
      description: 'Recent messages from TNT for this Discord channel',
      position: 5,
      async get(_runtime: any, message: any) {
        try {
          const channelId = (message as any).channelId;
          if (!channelId) return { text: '' };
          const text = await fetchRecentFromTNT({ channelId, limit: 50 });
          if (process.env.DEBUG_CONTEXT === 'true' || process.env.DEBUG_CONTEXT === '1') {
            // eslint-disable-next-line no-console
            console.log('[CTX:TNT] provider returned chars', text.length);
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
      async ({ runtime, message }: any) => {
        try {
          // Only push if we have Discord metadata
          const channelId = (message as any).channelId;
          const guildId = (message as any).serverId;
          const authorId = message.userId;
          const text = (message.content as any)?.text || '';
          if (!channelId || !authorId || !text) return;
          await pushMessageToTNT({
            guildId,
            channelId,
            messageId: (message as any).id || `${Date.now()}`,
            authorId,
            authorName: (message as any).userName,
            text,
            createdAt: new Date().toISOString()
          });
        } catch {
          // ignore
        }
      }
    ]
  }
};

export default tntContextPlugin;


