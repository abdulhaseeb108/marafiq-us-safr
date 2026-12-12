import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExchangeApiFx, type FxProvider } from '../../adapters/fx/fx.js';
import { makeApp } from '../../test/helpers.js';
import { FxRateModel } from './fx.model.js';
import { refreshFxRate } from './fx.auto.js';

const gives = (rate: string, usdRate = '276.27'): FxProvider => ({
  name: 'test',
  latest: async () => ({ rate, usdRate, date: '2026-12-11' }),
});

const rates = async () => (await FxRateModel.find().sort({ _id: 1 }).lean()).map((r) => r.rate);

const staffRate = (rate: string, hoursAgo: number) =>
  FxRateModel.create({
    rate,
    effectiveAt: new Date(Date.now() - hoursAgo * 60 * 60 * 1000),
    setBy: '64b7f0c2a1b2c3d4e5f60718',
  });

describe('automatic exchange rate', () => {
  beforeEach(() => {
    makeApp();
  });

  it('adds the fetched rate, and adds nothing while it stays the same', async () => {
    expect(await refreshFxRate(gives('73.67'))).toBe('added');
    expect(await refreshFxRate(gives('73.67'))).toBe('unchanged');
    expect(await refreshFxRate(gives('73.80'))).toBe('added');
    expect(await rates()).toEqual(['73.67', '73.80']);
  });

  it('leaves a rate staff entered in place for a day', async () => {
    await staffRate('75.00', 1);
    expect(await refreshFxRate(gives('73.67'))).toBe('staff_rate');
    await FxRateModel.deleteMany({});
    await staffRate('75.00', 25);
    expect(await refreshFxRate(gives('73.67'))).toBe('added');
  });

  it('does not save a figure more than 30% away from the current one', async () => {
    await refreshFxRate(gives('73.67'));
    expect(await refreshFxRate(gives('7.36'))).toBe('large_change');
    expect(await rates()).toEqual(['73.67']);
  });
});

describe('exchange-api provider', () => {
  const answer = (pkr: number) =>
    new Response(JSON.stringify({ date: '2026-12-11', sar: { pkr }, usd: { pkr: pkr * 4 } }));

  it('reads both rates as two-decimal strings, using the mirror when the first address fails', async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('jsdelivr')) throw new Error('down');
      return answer(73.67179907);
    });
    await expect(new ExchangeApiFx(fetcher).latest()).resolves.toEqual({
      rate: '73.67',
      usdRate: '294.69',
      date: '2026-12-11',
    });
  });

  it('refuses an answer without a usable rate', async () => {
    const fetcher = vi.fn(async () => answer(0));
    await expect(new ExchangeApiFx(fetcher).latest()).rejects.toThrow();
  });
});
