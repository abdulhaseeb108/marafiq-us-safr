/**
 * Current exchange rates from the open-source exchange-api
 * (github.com/fawazahmed0/exchange-api): free, no key, new figures once a day. Only the
 * currency code is sent. The figures are market mid rates, not a bank's selling rate.
 */
import { z } from 'zod';

export interface LatestFx {
  /** PKR per 1 SAR, a decimal string. */
  rate: string;
  /** PKR per 1 USD. */
  usdRate: string;
  /** The day the source published the figures. */
  date: string;
}

export interface FxProvider {
  name: string;
  latest(): Promise<LatestFx>;
}

/** The project's own two addresses for the same files; the second covers the first failing. */
const SOURCES = [
  (code: string) =>
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${code}.min.json`,
  (code: string) => `https://latest.currency-api.pages.dev/v1/currencies/${code}.min.json`,
];

const TIMEOUT_MS = 10_000;
const perUnit = z.object({ pkr: z.number().min(1).max(10_000) });
const SarSchema = z.object({ date: z.iso.date(), sar: perUnit });
const UsdSchema = z.object({ usd: perUnit });

export class ExchangeApiFx implements FxProvider {
  readonly name = 'exchange-api';

  constructor(private readonly fetcher: typeof fetch = fetch) {}

  async latest(): Promise<LatestFx> {
    const [sar, usd] = await Promise.all([
      this.read('sar', SarSchema),
      this.read('usd', UsdSchema),
    ]);
    // Rounded to paisa: a rate is stored as text and money arithmetic uses integers (money.ts).
    return { rate: sar.sar.pkr.toFixed(2), usdRate: usd.usd.pkr.toFixed(2), date: sar.date };
  }

  private async read<T>(code: string, schema: z.ZodType<T>): Promise<T> {
    let failure: unknown;
    for (const source of SOURCES) {
      try {
        const response = await this.fetcher(source(code), {
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`exchange rate service answered ${response.status}`);
        return schema.parse(await response.json());
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }
}
