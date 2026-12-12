/**
 * Source documents: upload with duplicate detection, and extraction into
 * draft packs (docs/03 section 2, steps 1 to 5).
 *
 * The code is split by job into the files re-exported below; import from here.
 */
export {
  EXTRACTION_FAILED_MESSAGE,
  EXTRACTION_STALE_MS,
  SCAN_INFECTED_MESSAGE,
  SCAN_UNAVAILABLE_MESSAGE,
  READING_OUTDATED_MESSAGE,
  READING_NOT_SAVED_MESSAGE,
  extractionErrorCode,
  SAVE_RETRY_DELAYS_MS,
} from './document-messages.js';
export {
  sniffMimeType,
  getDocument,
  listDocuments,
  getDocumentFile,
  uploadDocument,
} from './document-files.js';
export {
  beginExtraction,
  completeExtraction,
  recoverStaleExtractions,
} from './document-reading.js';
export { createBlankPackage } from './document-manual-pack.js';
