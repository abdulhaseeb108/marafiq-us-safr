/**
 * Keeps the SAR/PKR rate current from an outside source (FX_AUTO_UPDATE=true). A change is a
 * new row, as when staff add one, so saved calculations and quotes keep their own rate.
 */
import type { FxProvider } from '../../adapters/fx/fx.js';
import { SYSTEM_ACTOR } from '../../lib/actor.js';
import { recordAudit } from '../audit/audit.service.js';
import { FxRateModel } from './fx.model.js';
import { getCurrentFx, isLargeChange } from './fx.service.js';

/** How long a rate staff typed in stays before the automatic one replaces it. */
const STAFF_RATE_HOLD_MS = 24 * 60 * 60 * 1000;

export type FxRefresh = 'added' | 'unchanged' | 'staff_rate' | 'large_change';

export async function refreshFxRate(
  provider: FxProvider,
  now: Date = new Date(),
): Promise<FxRefresh> {
  const current = await getCurrentFx(now);
  if (current?.setBy && now.getTime() - current.effectiveAt.getTime() < STAFF_RATE_HOLD_MS) {
    return 'staff_rate';
  }
  const latest = await provider.latest();
  if (current?.rate === latest.rate && current.usdRate === latest.usdRate) return 'unchanged';
  // A jump this size is more likely a wrong figure than the market: staff must enter it.
  if (
    current &&
    (isLargeChange(current.rate, latest.rate) ||
      (current.usdRate && isLargeChange(current.usdRate, latest.usdRate)))
  ) {
    return 'large_change';
  }
  const doc = await FxRateModel.create({
    rate: latest.rate,
    usdRate: latest.usdRate,
    effectiveAt: now,
  });
  await recordAudit({
    actor: SYSTEM_ACTOR,
    action: 'fx.create',
    entityType: 'fxRate',
    entityId: doc.id as string,
    before: current ? { rate: current.rate, usdRate: current.usdRate } : undefined,
    after: {
      rate: latest.rate,
      usdRate: latest.usdRate,
      source: provider.name,
      sourceDate: latest.date,
    },
  });
  return 'added';
}
