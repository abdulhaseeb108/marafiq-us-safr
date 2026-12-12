import type { Env } from '../../config/env.js';
import { AnthropicExtraction } from './anthropic.js';
import type { ExtractionAdapter } from './extraction.js';
import { OpenAiExtraction, type OpenAiRetryEvent, type OpenAiUsageEvent } from './openai.js';

/** What the server needs from the environment to choose a provider. */
export type ExtractionProviderEnv = Pick<
  Env,
  | 'EXTRACTION_PROVIDER'
  | 'ANTHROPIC_API_KEY'
  | 'EXTRACTION_MODEL'
  | 'OPENAI_API_KEY'
  | 'OPENAI_EXTRACTION_MODEL'
  | 'OPENAI_TIMEOUT_MS'
  | 'OPENAI_MAX_RETRIES'
>;

export interface ExtractionSetup {
  /** Undefined means sheets are entered by hand only. */
  adapter: ExtractionAdapter | undefined;
  provider: 'claude' | 'openai';
  /** One line for the startup log. Contains no key. */
  description: string;
}

export interface ExtractionSetupHooks {
  /** Called on each OpenAI retry with timing only. */
  onOpenAiRetry?: (event: OpenAiRetryEvent) => void;
  /** Called with the token counts of each answered OpenAI request. */
  onOpenAiUsage?: (event: OpenAiUsageEvent) => void;
}

/**
 * Builds the one provider EXTRACTION_PROVIDER names. There is deliberately no
 * fallback: if the chosen provider has no key, sheets are entered by hand and
 * the other provider's key, even if present, is never used. Claude is the
 * default while OpenAI is being evaluated.
 */
export function createExtractionSetup(
  env: ExtractionProviderEnv,
  hooks: ExtractionSetupHooks = {},
): ExtractionSetup {
  if (env.EXTRACTION_PROVIDER === 'openai') {
    if (!env.OPENAI_API_KEY) {
      return {
        adapter: undefined,
        provider: 'openai',
        description:
          'by hand only (EXTRACTION_PROVIDER=openai but OPENAI_API_KEY is not set; not falling back to another provider)',
      };
    }
    const adapter = new OpenAiExtraction({
      apiKey: env.OPENAI_API_KEY,
      model: env.OPENAI_EXTRACTION_MODEL,
      timeoutMs: env.OPENAI_TIMEOUT_MS,
      maxRetries: env.OPENAI_MAX_RETRIES,
      onRetry: hooks.onOpenAiRetry,
      onUsage: hooks.onOpenAiUsage,
    });
    return { adapter, provider: 'openai', description: `with ${adapter.model} (OpenAI)` };
  }

  if (!env.ANTHROPIC_API_KEY) {
    return {
      adapter: undefined,
      provider: 'claude',
      description: 'by hand only (no ANTHROPIC_API_KEY)',
    };
  }
  const adapter = new AnthropicExtraction(env.ANTHROPIC_API_KEY, env.EXTRACTION_MODEL);
  return { adapter, provider: 'claude', description: `with ${adapter.model} (Claude)` };
}
