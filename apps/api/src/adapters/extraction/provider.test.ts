import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../config/env.js';
import { AnthropicExtraction } from './anthropic.js';
import { GeminiExtraction } from './gemini.js';
import { createExtractionSetup } from './provider.js';

const base = {
  MONGODB_URI: 'mongodb://localhost/db',
  JWT_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  TOTP_ENC_KEY: 'c'.repeat(64),
};
const CLAUDE_KEY = 'sk-ant-test-key-0123456789';
const GEMINI_KEY = 'AIzaSyTEST-KEY-0123456789abcdefghijklmnop';

const setupFor = (overrides: Record<string, string>) =>
  createExtractionSetup(loadEnv({ ...base, ...overrides }));

describe('extraction provider settings', () => {
  it('defaults to Claude, with Gemini left unset', () => {
    const env = loadEnv({ ...base });
    expect(env.EXTRACTION_PROVIDER).toBe('claude');
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.GEMINI_EXTRACTION_MODEL).toBe('gemini-3.6-flash');
    expect(env.GEMINI_MAX_RETRIES).toBe(4);
    expect(env.GEMINI_TIMEOUT_MS).toBe(300_000);
  });

  it('treats blank values as unset, so an empty .env line changes nothing', () => {
    const env = loadEnv({
      ...base,
      EXTRACTION_PROVIDER: '',
      GEMINI_API_KEY: '',
      GEMINI_EXTRACTION_MODEL: '',
    });
    expect(env.EXTRACTION_PROVIDER).toBe('claude');
    expect(env.GEMINI_API_KEY).toBeUndefined();
  });

  it('accepts gemini, and refuses an unknown provider or an unsafe model id', () => {
    expect(loadEnv({ ...base, EXTRACTION_PROVIDER: 'gemini' }).EXTRACTION_PROVIDER).toBe('gemini');
    expect(() => loadEnv({ ...base, EXTRACTION_PROVIDER: 'openai' })).toThrow();
    expect(() => loadEnv({ ...base, GEMINI_EXTRACTION_MODEL: '../../v1/models' })).toThrow();
    expect(() => loadEnv({ ...base, GEMINI_EXTRACTION_MODEL: 'Gemini 3' })).toThrow();
    expect(() => loadEnv({ ...base, GEMINI_MAX_RETRIES: '9' })).toThrow();
    expect(() => loadEnv({ ...base, GEMINI_TIMEOUT_MS: '0' })).toThrow();
  });
});

describe('createExtractionSetup', () => {
  it('uses Claude by default, even when a Gemini key is also present', () => {
    const setup = setupFor({ ANTHROPIC_API_KEY: CLAUDE_KEY, GEMINI_API_KEY: GEMINI_KEY });
    expect(setup.provider).toBe('claude');
    expect(setup.adapter).toBeInstanceOf(AnthropicExtraction);
    expect(setup.warnings).toEqual([]);
  });

  it('uses Gemini only when asked to, even when a Claude key is also present', () => {
    const setup = setupFor({
      EXTRACTION_PROVIDER: 'gemini',
      ANTHROPIC_API_KEY: CLAUDE_KEY,
      GEMINI_API_KEY: GEMINI_KEY,
      GEMINI_EXTRACTION_MODEL: 'gemini-3.6-flash',
    });
    expect(setup.provider).toBe('gemini');
    expect(setup.adapter).toBeInstanceOf(GeminiExtraction);
    expect(setup.adapter?.model).toBe('gemini-3.6-flash');
    expect(setup.description).toContain('Gemini');
  });

  it('warns at startup that Gemini needs a billing-enabled Google project', () => {
    const setup = setupFor({ EXTRACTION_PROVIDER: 'gemini', GEMINI_API_KEY: GEMINI_KEY });
    expect(setup.warnings).toHaveLength(1);
    expect(setup.warnings[0]).toMatch(/billing enabled/);
    expect(setup.warnings[0]).toMatch(/free tier/);
  });

  it('never falls back: Gemini selected without its key means by hand only, whatever else is set', () => {
    const setup = setupFor({ EXTRACTION_PROVIDER: 'gemini', ANTHROPIC_API_KEY: CLAUDE_KEY });
    expect(setup.adapter).toBeUndefined();
    expect(setup.description).toMatch(/not falling back/);
  });

  it('never falls back the other way either: Claude selected without its key ignores a Gemini key', () => {
    const setup = setupFor({ GEMINI_API_KEY: GEMINI_KEY });
    expect(setup.provider).toBe('claude');
    expect(setup.adapter).toBeUndefined();
    expect(setup.description).toMatch(/ANTHROPIC_API_KEY/);
  });

  it('keeps every key out of the startup description and warnings', () => {
    const gemini = setupFor({ EXTRACTION_PROVIDER: 'gemini', GEMINI_API_KEY: GEMINI_KEY });
    const claude = setupFor({ ANTHROPIC_API_KEY: CLAUDE_KEY });
    for (const setup of [gemini, claude]) {
      const text = JSON.stringify([setup.description, setup.warnings]);
      expect(text).not.toContain(GEMINI_KEY);
      expect(text).not.toContain(CLAUDE_KEY);
    }
  });
});
