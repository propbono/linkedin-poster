import type { AIRequest, AIResponse, AIAction } from '@linkedin-poster/render';

/**
 * Pluggable AI provider behind `POST /api/ai`. Both providers are
 * OpenAI-compatible chat-completions APIs:
 *   - DeepSeek: https://api.deepseek.com (cloud, default)
 *   - Ollama:   http://localhost:11434 (local, $0)
 *
 * AI runs only at compose time; nothing about scheduling depends on it.
 */

export interface AIProviderConfig {
  provider: 'deepseek' | 'ollama';
  model: string;
  apiKey?: string;
}

const DEEPSEEK_BASE = 'https://api.deepseek.com';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-chat';
const OLLAMA_BASE = 'http://localhost:11434';
const OLLAMA_DEFAULT_MODEL = 'llama3.2:3b';

const SYSTEM_PROMPT =
  'You are an expert LinkedIn post writer. You write in Markdown. ' +
  'Keep posts under 2,950 characters (a safety margin within LinkedIn\'s 3,000-character limit), use short paragraphs, and include a few #hashtags where natural. ' +
  'Output ONLY the Markdown for the post — no preamble, no explanation, no code fences.';

function buildUserPrompt(req: AIRequest): string {
  switch (req.action) {
    case 'draft':
      return `Draft a LinkedIn post from these notes:\n\n${req.notes ?? ''}`;
    case 'rewrite':
      return `Rewrite this LinkedIn post to be clearer and more engaging. Keep the meaning and hashtags.\n\n---\n${req.markdown ?? ''}\n---`;
    case 'shorten':
      return `Shorten this LinkedIn post while keeping its core message and at least one hashtag.\n\n---\n${req.markdown ?? ''}\n---`;
    case 'tone':
      return `Rewrite this LinkedIn post in a ${req.tone ?? 'more confident'} tone.\n\n---\n${req.markdown ?? ''}\n---`;
    case 'hook':
      return `Rewrite the opening of this LinkedIn post to add a strong, scroll-stopping hook. Keep the rest mostly intact.\n\n---\n${req.markdown ?? ''}\n---`;
  }
}

/** Strip a leading/trailing ```markdown fence if the model wrapped the output. */
export function stripMarkdownFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```[a-zA-Z]*\n([\s\S]*?)\n```$/.exec(trimmed);
  if (match) return match[1]!.trim();
  return trimmed;
}

export function resolveProvider(
  provider: 'deepseek' | 'ollama',
  modelOverride: string,
  apiKey: string | undefined,
): AIProviderConfig {
  if (provider === 'ollama') {
    return {
      provider: 'ollama',
      model: modelOverride || OLLAMA_DEFAULT_MODEL,
    };
  }
  return {
    provider: 'deepseek',
    model: modelOverride || DEEPSEEK_DEFAULT_MODEL,
    apiKey,
  };
}

async function callOpenAICompatible(
  cfg: AIProviderConfig,
  userPrompt: string,
): Promise<string> {
  const base = cfg.provider === 'ollama' ? OLLAMA_BASE : DEEPSEEK_BASE;
  // Ollama exposes OpenAI compatibility at /v1/; DeepSeek accepts /chat/completions directly.
  const url = cfg.provider === 'ollama' ? `${base}/v1/chat/completions` : `${base}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers['Authorization'] = `Bearer ${cfg.apiKey}`;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: cfg.model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.7,
      max_tokens: 1500,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`AI provider error (${res.status}): ${text.slice(0, 500)}`);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('AI provider returned an empty response');
  return stripMarkdownFence(content);
}

export async function runAI(
  req: AIRequest,
  cfg: AIProviderConfig,
): Promise<AIResponse> {
  if (cfg.provider === 'deepseek' && !cfg.apiKey) {
    throw new Error('DeepSeek provider selected but DEEPSEEK_API_KEY is not set');
  }
  const markdown = await callOpenAICompatible(cfg, buildUserPrompt(req));
  return { markdown, provider: cfg.provider, model: cfg.model };
}
