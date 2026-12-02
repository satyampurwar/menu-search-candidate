import { getConfig, type AppConfig } from '../config.js';
import { UpstreamError } from '../embeddings/embedder.js';
import { anySignal } from '../embeddings/openrouterEmbedder.js';
import type { ChatMessage } from './prompt.js';

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
  costUsd: number | null;
}

export type ChatEvent =
  | { type: 'token'; text: string }
  | { type: 'done'; model: string; usage: ChatUsage | null; finishReason: string | null };

export interface ChatClient {
  stream(messages: ChatMessage[], opts?: { signal?: AbortSignal }): AsyncGenerator<ChatEvent>;
}

interface StreamChunk {
  model?: string;
  choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  error?: { message?: string; code?: number };
}

/** Streaming OpenAI-compatible /chat/completions client for OpenRouter. */
export class OpenRouterChat implements ChatClient {
  constructor(private readonly cfg: AppConfig = getConfig()) {}

  get models(): string[] {
    return [this.cfg.OPENROUTER_CHAT_MODEL, ...this.cfg.OPENROUTER_CHAT_FALLBACK_MODELS];
  }

  async *stream(messages: ChatMessage[], opts: { signal?: AbortSignal } = {}): AsyncGenerator<ChatEvent> {
    if (!this.cfg.OPENROUTER_API_KEY) throw new UpstreamError('OPENROUTER_API_KEY is not set');

    const res = await fetch(`${this.cfg.OPENROUTER_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.cfg.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': this.cfg.OPENROUTER_APP_URL,
        'X-Title': this.cfg.OPENROUTER_APP_NAME,
      },
      body: JSON.stringify({
        // `models` makes OpenRouter fail over to the next model when the first is unavailable.
        models: this.models,
        messages,
        stream: true,
        temperature: this.cfg.LLM_TEMPERATURE,
        max_tokens: this.cfg.LLM_MAX_TOKENS,
        usage: { include: true },
      }),
      signal: anySignal(opts.signal, AbortSignal.timeout(this.cfg.LLM_TIMEOUT_MS)),
    });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      throw new UpstreamError(`chat ${res.status}: ${text.slice(0, 300)}`, res.status);
    }

    let model = this.cfg.OPENROUTER_CHAT_MODEL;
    let usage: ChatUsage | null = null;
    let finishReason: string | null = null;
    const decoder = new TextDecoder();
    let buffer = '';

    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        // Lines starting with ":" are keep-alive comments ("OPENROUTER PROCESSING").
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let parsed: StreamChunk;
        try {
          parsed = JSON.parse(data) as StreamChunk;
        } catch {
          continue;
        }
        if (parsed.error) throw new UpstreamError(`chat stream: ${parsed.error.message ?? 'error'}`, parsed.error.code);
        if (parsed.model) model = parsed.model;
        const choice = parsed.choices?.[0];
        if (choice?.delta?.content) yield { type: 'token', text: choice.delta.content };
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        if (parsed.usage) {
          usage = {
            promptTokens: parsed.usage.prompt_tokens ?? 0,
            completionTokens: parsed.usage.completion_tokens ?? 0,
            costUsd: parsed.usage.cost ?? null,
          };
        }
      }
    }
    yield { type: 'done', model, usage, finishReason };
  }
}
