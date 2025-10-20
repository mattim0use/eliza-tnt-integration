import OpenAI from 'openai';
import { request } from 'undici';

export interface GenerateParams {
  system: string;
  context: string;
  user: string;
}

function envBool(value: string | undefined): boolean {
  return value === '1' || value === 'true' || value === 'TRUE';
}

export async function generateReply(params: GenerateParams): Promise<string> {
  const provider = process.env.LLM_PROVIDER?.toLowerCase() || (process.env.OPENAI_API_KEY ? 'openai' : 'openrouter');
  if (provider === 'openai') return generateWithOpenAI(params);
  return generateWithOpenRouter(params);
}

async function generateWithOpenAI({ system, context, user }: GenerateParams): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return 'OpenAI API key not configured.';
  const client = new OpenAI({ apiKey });
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const compact = envBool(process.env.OPENAI_USE_COMPACT || 'true');
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: 'system', content: system },
    { role: 'system', content: `Recent channel context:\n${context}` },
    { role: 'user', content: user }
  ];
  const res = await client.chat.completions.create({
    model,
    messages,
    temperature: compact ? 0.3 : 0.7,
    max_tokens: 400
  });
  return res.choices[0]?.message?.content?.trim() || '';
}

async function generateWithOpenRouter({ system, context, user }: GenerateParams): Promise<string> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return 'OpenRouter API key not configured.';
  const model = process.env.OPENROUTER_MODEL || 'openrouter/auto';
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'system', content: `Recent channel context:\n${context}` },
      { role: 'user', content: user }
    ],
    temperature: 0.4,
    max_tokens: 400
  };
  const res = await request('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      'HTTP-Referer': process.env.OPENROUTER_REFERRER || 'https://localhost',
      'X-Title': process.env.OPENROUTER_APP_NAME || 'discord-eliza'
    },
    body: JSON.stringify(body)
  });
  const json = await res.body.json() as any;
  return json?.choices?.[0]?.message?.content?.trim?.() || '';
}



