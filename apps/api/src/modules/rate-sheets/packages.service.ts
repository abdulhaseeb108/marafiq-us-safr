/**
 * Rate packs: views, validation, review edits, and the publish / reject /
 * rollback lifecycle (docs/03 sections 2 and 4).
 *
 * A published pack is never changed in place. Edits are only possible before
 * publishing; a correction afterwards is a new pack that supersedes the old one.
 *
 * The code is split by job into the pack-*.ts and row-*.ts files; import from here.
 */
export { findPackageOr404, syncDocumentStatus } from './pack-common.js';
export { toSummary, getPackageDetail, listPackages } from './pack-views.js';
export { loadPageTexts, revalidate, validateAndView } from './pack-judge.js';
export { updatePackage } from './pack-header-edit.js';
export { changeRow, addHotelRate, clearTheWay, deleteHotelRate } from './pack-rows.js';
export { updateHotelRate } from './row-price-edit.js';
export { confirmHotel } from './row-hotel-link.js';
export { type SourceScanDeps } from './publish-checks.js';
export {
  type AutomaticPublish,
  openCorrection,
  publishPackage,
  rejectPackage,
} from './pack-publish.js';
export { previewRollback, rollbackPackage } from './pack-rollback.js';
