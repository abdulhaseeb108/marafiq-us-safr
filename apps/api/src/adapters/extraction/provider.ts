import type { Env } from '../../config/env.js';
import { AnthropicExtraction } from './anthropic.js';
import type { ExtractionAdapter } from './extraction.js';
import { GeminiExtraction, type GeminiRetryEvent } from './gemini.js';

/** What the server needs from the environment to choose a provider. */
export type ExtractionProviderEnv = Pick<
  Env,
  | 'EXTRACTION_PROVIDER'
  | 'ANTHROPIC_API_KEY'
  | 'EXTRACTION_MODEL'
  | 'GEMINI_API_KEY'
  | 'GEMINI_EXTRACTION_MODEL'
  | 'GEMINI_TIMEOUT_MS'
  | 'GEMINI_MAX_RETRIES'
>;

export interface ExtractionSetup {
  /** Undefined means sheets are entered by hand only. */
  adapter: ExtractionAdapter | undefined;
  provider: 'claude' | 'gemini';
  /** One line for the startup log. Contains no key. */
  description: string;
  /** Things worth a startup warning. */
  warnings: string[];
}

export interface ExtractionSetupHooks {
  /** Called on each Gemini retry with timing only. */
  onGeminiRetry?: (event: GeminiRetryEvent) => void;
}

/**
 * Builds the one provider EXTRACTION_PROVIDER names. There is deliberately no
 * fallback: if the chosen provider has no key, sheets are entered by hand and
 * the other provider's key, even if present, is never used. Claude is the
 * default.
 */
export function createExtractionSetup(
  env: ExtractionProviderEnv,
  hooks: ExtractionSetupHooks = {},
): ExtractionSetup {
  if (env.EXTRACTION_PROVIDER === 'gemini') {
    if (!env.GEMINI_API_KEY) {
      return {
        adapter: undefined,
        provider: 'gemini',
        description:
          'by hand only (EXTRACTION_PROVIDER=gemini but GEMINI_API_KEY is not set; not falling back to another provider)',
        warnings: [],
      };
    }
    const adapter = new GeminiExtraction({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_EXTRACTION_MODEL,
      requestTimeoutMs: env.GEMINI_TIMEOUT_MS,
      maxRetries: env.GEMINI_MAX_RETRIES,
      onRetry: hooks.onGeminiRetry,
    });
    return {
      adapter,
      provider: 'gemini',
      description: `with ${adapter.model} (Gemini)`,
      warnings: [
        'Gemini is selected for reading rate sheets. Production must use a Google project with billing enabled: on the free tier Google may use what is sent to improve its products (docs/DEPLOY.md).',
      ],
    };
  }

  if (!env.ANTHROPIC_API_KEY) {
    return {
      adapter: undefined,
      provider: 'claude',
      description: 'by hand only (no ANTHROPIC_API_KEY)',
      warnings: [],
    };
  }
  const adapter = new AnthropicExtraction(env.ANTHROPIC_API_KEY, env.EXTRACTION_MODEL);
  return {
    adapter,
    provider: 'claude',
    description: `with ${adapter.model} (Claude)`,
    warnings: [],
  };
}
