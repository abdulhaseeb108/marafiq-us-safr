/** Editing a draft's header and visa prices. */
import { type RatePackageDetail, type UpdateRatePackageBody } from '@marafiq/shared';
import { HttpError } from '../../lib/http-error.js';
import { dropKeptPrices, keepEarlierPrices, updatedPack } from './carry-over.js';
import { withRateMutation } from './pack-mutation.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { RatePackageModel, VisaRateModel, type RatePackageDoc } from './rate-sheet.model.js';
import { id, findPackageOr404, assertEditable, claimDraft, packSnapshot } from './pack-common.js';
import { toVisaView, getPackageDetail } from './pack-views.js';
import { revalidate } from './pack-judge.js';

export async function updatePackage(
  packageId: string,
  body: UpdateRatePackageBody,
  actor: Actor,
): Promise<RatePackageDetail> {
  const found = await findPackageOr404(packageId);
  assertEditable(found);
  await withRateMutation({ supplierId: found.supplierId }, async () => {
    const pack = await claimDraft(found, body.expectedRevision);
    await applyPackUpdate(pack, body, actor);
  });
  return getPackageDetail(packageId);
}

/** The body of a header and visa edit, run inside its rate change. */
async function applyPackUpdate(
  pack: RatePackageDoc,
  body: UpdateRatePackageBody,
  actor: Actor,
): Promise<void> {
  const visaDoc =
    (await VisaRateModel.findOne({ packageId: pack._id })) ??
    new VisaRateModel({ packageId: pack._id });
  const before = { ...packSnapshot(pack), visa: toVisaView(visaDoc) };
  // Which pack is named, and whether this draft updates it (and so keeps its prices).
  const pairing = async () =>
    `${pack.supersedesId ? id(pack.supersedesId) : ''}|${(await updatedPack(pack))?.id ?? ''}`;
  const pairedBefore = await pairing();

  if (body.supersedesId !== undefined) {
    if (body.supersedesId !== null) {
      const target =
        body.supersedesId === pack.id ? null : await RatePackageModel.findById(body.supersedesId);
      if (
        !target ||
        target.status !== 'published' ||
        id(target.supplierId) !== id(pack.supplierId)
      ) {
        throw new HttpError(
          400,
          'invalid_replacement',
          'A pack can only replace a published pack from the same supplier.',
        );
      }
    }
    pack.set('supersedesId', body.supersedesId);
  }
  if (body.packName !== undefined) pack.packName = body.packName;
  if (body.seasonLabel !== undefined) pack.set('seasonLabel', body.seasonLabel ?? undefined);
  if (body.nightFrom !== undefined) pack.nightFrom = body.nightFrom;
  if (body.nightTo !== undefined) pack.nightTo = body.nightTo;
  if (body.effectiveFrom !== undefined) pack.effectiveFrom = body.effectiveFrom;
  if (body.issueDate !== undefined) pack.issueDate = body.issueDate;

  if (body.visa) {
    const { visa } = body;
    if (visa.directPerPersonMinor !== undefined) {
      visaDoc.set('direct.perPersonMinor', visa.directPerPersonMinor);
    }
    for (const size of ['1', '2', '3', '4'] as const) {
      const amount = visa.indirectByGroupSizeMinor?.[size];
      if (amount !== undefined) visaDoc.set(`indirectByGroupSize.${size}`, amount);
    }
    if (visa.infantMinor !== undefined) visaDoc.infantMinor = visa.infantMinor;
    if (visa.appliesNote !== undefined) visaDoc.set('appliesNote', visa.appliesNote ?? undefined);
    await visaDoc.save();
  }
  await pack.save();
  // A different pairing keeps different prices: what was kept for the old one goes.
  if ((await pairing()) !== pairedBefore) {
    await dropKeptPrices(pack._id);
    const target = await updatedPack(pack);
    if (target) await keepEarlierPrices(pack, target);
  }
  await revalidate(pack);
  const visaAfter = await VisaRateModel.findOne({ packageId: pack._id });

  await recordAudit({
    actor,
    action: 'ratePackage.update',
    entityType: 'ratePackage',
    entityId: pack.id as string,
    before,
    after: { ...packSnapshot(pack), visa: toVisaView(visaAfter) },
    ip: actor.ip,
  });
}
