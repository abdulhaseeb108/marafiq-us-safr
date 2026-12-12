import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../config/env.js';
import { OPENAI_TEST_KEY as OPENAI_KEY } from '../../test/openai-stand-in.js';
import { AnthropicExtraction } from './anthropic.js';
import { OpenAiExtraction } from './openai.js';
import { createExtractionSetup } from './provider.js';

const base = {
  MONGODB_URI: 'mongodb://localhost/db',
  JWT_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  TOTP_ENC_KEY: 'c'.repeat(64),
};
const CLAUDE_KEY = 'sk-ant-test-key-0123456789';

const setupFor = (overrides: Record<string, string>) =>
  createExtractionSetup(loadEnv({ ...base, ...overrides }));

describe('extraction provider settings', () => {
  it('defaults to Claude, with OpenAI left unset', () => {
    const env = loadEnv({ ...base });
    expect(env.EXTRACTION_PROVIDER).toBe('claude');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENAI_EXTRACTION_MODEL).toBe('gpt-6.2-sol');
    expect(env.OPENAI_MAX_RETRIES).toBe(2);
    expect(env.OPENAI_TIMEOUT_MS).toBe(420_000);
  });

  it('treats blank values as unset, so an empty .env line changes nothing', () => {
    const env = loadEnv({
      ...base,
      EXTRACTION_PROVIDER: '',
      OPENAI_API_KEY: '',
      OPENAI_EXTRACTION_MODEL: '',
    });
    expect(env.EXTRACTION_PROVIDER).toBe('claude');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENAI_EXTRACTION_MODEL).toBe('gpt-6.2-sol');
  });

  it('accepts openai, and refuses an unknown provider or unsafe settings', () => {
    expect(loadEnv({ ...base, EXTRACTION_PROVIDER: 'openai' }).EXTRACTION_PROVIDER).toBe('openai');
    // A removed provider must stop the start-up, not quietly become another one.
    expect(() => loadEnv({ ...base, EXTRACTION_PROVIDER: 'gemini' })).toThrow();
    expect(() => loadEnv({ ...base, OPENAI_EXTRACTION_MODEL: '../../v1/models' })).toThrow();
    expect(() => loadEnv({ ...base, OPENAI_EXTRACTION_MODEL: 'claude-sonnet-5-5' })).toThrow();
    expect(() => loadEnv({ ...base, OPENAI_MAX_RETRIES: '5' })).toThrow();
    expect(() => loadEnv({ ...base, OPENAI_TIMEOUT_MS: '0' })).toThrow();
    expect(() => loadEnv({ ...base, OPENAI_TIMEOUT_MS: '420001' })).toThrow();
  });
});

describe('createExtractionSetup', () => {
  it('uses Claude by default, even when an OpenAI key is also present', () => {
    const setup = setupFor({ ANTHROPIC_API_KEY: CLAUDE_KEY, OPENAI_API_KEY: OPENAI_KEY });
    expect(setup.provider).toBe('claude');
    expect(setup.adapter).toBeInstanceOf(AnthropicExtraction);
  });

  it('uses OpenAI only when asked to, and never with the Claude model id', () => {
    const setup = setupFor({
      EXTRACTION_PROVIDER: 'openai',
      EXTRACTION_MODEL: 'claude-sonnet-5-5',
      ANTHROPIC_API_KEY: CLAUDE_KEY,
      OPENAI_API_KEY: OPENAI_KEY,
    });
    expect(setup.provider).toBe('openai');
    expect(setup.adapter).toBeInstanceOf(OpenAiExtraction);
    expect(setup.adapter?.model).toBe('gpt-6.2-sol');
    expect(setup.description).toContain('OpenAI');
  });

  it('never falls back: OpenAI selected without its key means by hand only', () => {
    const setup = setupFor({ EXTRACTION_PROVIDER: 'openai', ANTHROPIC_API_KEY: CLAUDE_KEY });
    expect(setup.adapter).toBeUndefined();
    expect(setup.description).toMatch(/not falling back/);
  });

  it('never falls back the other way either: Claude selected without its key ignores OpenAI', () => {
    const setup = setupFor({ OPENAI_API_KEY: OPENAI_KEY });
    expect(setup.provider).toBe('claude');
    expect(setup.adapter).toBeUndefined();
    expect(setup.description).toMatch(/ANTHROPIC_API_KEY/);
  });

  it('keeps every key out of the startup description', () => {
    const openai = setupFor({ EXTRACTION_PROVIDER: 'openai', OPENAI_API_KEY: OPENAI_KEY });
    const claude = setupFor({ ANTHROPIC_API_KEY: CLAUDE_KEY });
    for (const setup of [openai, claude]) {
      expect(setup.description).not.toContain(OPENAI_KEY);
      expect(setup.description).not.toContain(CLAUDE_KEY);
    }
  });
});
