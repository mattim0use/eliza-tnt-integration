## Discord Eliza Agent

Discord agent that responds when addressed by name or mention, stores channel messages for context, and optionally integrates with Bonfires.ai for k-engrams.

### Features
- Responds when mentioned or addressed by `AGENT_DISCORD_NAME` (e.g., "Hey discord_bitch, ...").
- Stores raw messages per channel in `data/<channelId>.jsonl` and uses recent context in replies.
- Optional Bonfires.ai ingestion and context fetch behind `DISCORD_KENGRAM_HIGHWAY`.
- LLM via OpenAI or OpenRouter.

### Quickstart
1) Install dependencies
```bash
npm i
```

2) Configure environment
- see .env.example and rename as .env and set the variables. if they dont read when you deploy, paste them into your terminal as:
        $env:LLM_PROVIDER="openai"
        $env:OPENAI_API_KEY="sk-proj-xyz"
        $env:OPENAI_MODEL="gpt-4o-mini"
        $env:OPENAI_USE_COMPACT="true"
        $env:BONFIRES_INGEST_API_KEY=""

  this will ensure they are read by eliza. 

  *****IMPORTANT****** in character.json you must rename the plugin path to your specific path. under plugins its set to "file:///C:/Users/{whoeveryouare}/discord-eliza/plugins/tnt-context-plugin/dist/index.js", keep in mind discord-eliza portion of that path will need updating to whatever you decide to name your local folder.  

- Minimum required: `DISCORD_APPLICATION_ID`, `DISCORD_API_TOKEN`, and the above variables. Recommended: `AGENT_DISCORD_NAME=whatever you want the bot to listen for before responding from TNT context`, ie: puppy_bot, discord_baby, etc as requested.

3) Run plugin build
npm run build:plugin:tnt

4) Run eliza 
npx elizaos start --character ./character.json

#### Dont run those until you've appropriately set up character.json ####
The instructions for that can be found below:

### Discord setup
- Create a Discord application and bot in the Developer Portal.
- Invite the bot to your server (`whatever the discord server name is`) with message content intent and proper permissions.
- Provide:
  - `DISCORD_APPLICATION_ID` = Application ID
  - `DISCORD_API_TOKEN` = Bot token
  - Optional: `CHANNEL_IDS` = comma-separated channel IDs to restrict responses

if you cant find this, head to your Discord User Settings (gear icon next to your name) and go to Advanced, then toggle Developer Mode, then save the changes. This will allow you to right click channel ID's in your test server and copy the channel id for this application. 

### Bonfires/TNT integration
- Uses a local Eliza plugin at `plugins/tnt-context-plugin` to:
  - Push messages to TNT via either:
    - Stack flow: `POST /agents/{agent_id}/stack/add` and optional `POST /agents/{agent_id}/stack/process`
  - Fetch context via `POST /delve` with `agent_config_id`.
- Configuration lives in `character.json` under `settings` so per-session env export is minimal.
- Set `DISCORD_KENGRAM_HIGHWAY=true` to enable plugin behavior.

#### Required settings (character.json → settings)
- `BONFIRES_API_BASE` e.g. `https://tnt-v2-staging.api.bot.fun`
- `BONFIRES_AGENT_ID`, `BONFIRES_AGENT_CONFIG_ID`
- `BONFIRES_INGEST_PATH` (default `/stack/add`) or enable stack mode with `BONFIRES_STACK_ENABLE=true`
- `BONFIRES_DELVE_PATH=/delve`
- `BONFIRES_ROUTE_STYLE=query`
- `BONFIRES_FETCH_MODE=delve`

#### off case update that you need to do
C:\Users\{your username}\discord-eliza\src\env.ts has a fall back for AGENT_DISCORD_NAME, you'll wanna set that too if you have weird edgecase errors.

#### Optional runtime envs
- `BONFIRES_INGEST_API_KEY` (only if your server requires it)
- OpenAI keys (see example.env)

### Scripts
- `npm run dev` – run with tsx in watch mode
- `npm run build` – compile TypeScript to `dist/`
- `npm start` – run compiled JS from `dist/`
- `npm run build:plugin:tnt` – compile the local TNT plugin

### References
- Discord plugin examples: `[docs.elizaos.ai/plugin-registry/platform/discord/examples](https://docs.elizaos.ai/plugin-registry/platform/discord/examples)`
 - TNT server reference (stack + episodes): `https://github.com/NERDDAO/TnT`



