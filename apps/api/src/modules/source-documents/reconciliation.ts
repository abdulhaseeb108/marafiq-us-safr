/**
 * Preview of existing records that need attention under the current scan rules.
 *
 * READ ONLY. It only queries, and only reads stored files. It never writes to the database
 * or to storage, never asks a scanner, never queues work and never changes a pack. The
 * report holds counts, record ids and fixed codes: no file names, supplier details,
 * prices, hashes, storage keys or document contents.
 *
 * The same records and the same `asOf` give the same report. It is not a snapshot: records
 * changed while it runs may be seen before or after the change.
 */
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import { DocumentProcessingJobModel } from '../document-intelligence/document-processing.model.js';
import { sourceIdsByPack } from '../rate-sheets/pack-sources.js';
import { RatePackageModel, SourceDocumentModel } from '../rate-sheets/rate-sheet.model.js';
import { recordStaleness, type ScanRecord, type StaleReason } from './scan-freshness.js';

/** Why a source cannot be relied on. A published pack lists every one that applies. */
export const SOURCE_CATEGORIES = [
  'infected',
  'infectedOnlyOnJob',
  'infectedByIdenticalFile',
  'cleanWithoutVersionInfo',
  'cleanOlderThan72Hours',
  'cleanWithUnfinishedOrFailedRescan',
  'cleanForDifferentContent',
  'neverScanned',
  'fileMissing',
  'fileHashMismatch',
  'fileUnverifiable',
] as const;
export type SourceCategory = (typeof SOURCE_CATEGORIES)[number];

const INFECTED_CATEGORIES: readonly SourceCategory[] = [
  'infected',
  'infectedOnlyOnJob',
  'infectedByIdenticalFile',
];

const STALE_CATEGORY: Partial<Record<StaleReason, SourceCategory>> = {
  no_version_info: 'cleanWithoutVersionInfo',
  expired: 'cleanOlderThan72Hours',
  rescan_unfinished: 'cleanWithUnfinishedOrFailedRescan',
  rescan_failed: 'cleanWithUnfinishedOrFailedRescan',
  content_changed: 'cleanForDifferentContent',
};

export interface Finding {
  count: number;
  ids: string[];
}

export interface ReconciliationReport {
  report: 'source-document-scan-reconciliation';
  formatVersion: 1;
  mode: 'preview';
  asOf: string;
  filesChecked: boolean;
  totals: {
    sourceDocuments: number;
    ratePackages: number;
    publishedRatePackages: number;
    processingJobs: number;
  };
  sourceDocuments: Record<SourceCategory, Finding> & {
    /** Part of neverScanned: an older job says clean, which does not count. */
    neverScannedWithCleanJobOnly: Finding;
    /** Clean, versioned and within 72 hours. Whether the scanner still agrees is unknown. */
    cleanWithinAgeScannerNotAsked: Finding;
  };
  missingSourceDocuments: {
    count: number;
    items: { sourceDocumentId: string; referencedBy: string[] }[];
  };
  ratePackages: {
    withoutSourceReference: Finding;
    withMissingSourceDocument: Finding;
    publishedLinkedToAffectedSources: {
      count: number;
      items: { packageId: string; sourceDocumentId: string | null; reasons: string[] }[];
    };
    publishedFromInfectedSourceNotFlagged: Finding;
  };
  limitations: string[];
}

export interface PreviewOptions {
  /** Without it, stored files are not opened and the report says so. */
  storage?: Pick<StorageAdapter, 'get'>;
  /** The moment clean verdicts are judged against. */
  asOf: Date;
}

const finding = (ids: Iterable<string>): Finding => {
  const sorted = [...new Set(ids)].sort();
  return { count: sorted.length, ids: sorted };
};

const objectIdText = (value: unknown): string | null =>
  value instanceof mongoose.Types.ObjectId ? String(value) : null;

/** Only these mean "not there"; any other failure leaves the file's state unknown. */
function saysMissing(error: unknown): boolean {
  const { code, name, message } = (error ?? {}) as {
    code?: unknown;
    name?: unknown;
    message?: unknown;
  };
  return (
    code === 'ENOENT' ||
    name === 'NoSuchKey' ||
    (typeof message === 'string' && message.startsWith('No stored file at '))
  );
}

async function checkFile(
  storage: Pick<StorageAdapter, 'get'>,
  fileKey: string,
  sha256: string,
): Promise<SourceCategory | null> {
  try {
    const data = await storage.get(fileKey);
    return createHash('sha256').update(data).digest('hex') === sha256 ? null : 'fileHashMismatch';
  } catch (error) {
    // The message is dropped: it can name keys or hosts.
    return saysMissing(error) ? 'fileMissing' : 'fileUnverifiable';
  }
}

export async function previewReconciliation(
  options: PreviewOptions,
): Promise<ReconciliationReport> {
  const { storage, asOf } = options;
  const documents = await SourceDocumentModel.find({})
    .select('_id sha256 fileKey malwareScanStatus malwareScan')
    .sort({ _id: 1 })
    .lean();
  const jobs = await DocumentProcessingJobModel.find({})
    .select('_id sourceDocumentId status malwareScanStatus')
    .sort({ _id: 1 })
    .lean();
  const packs = await RatePackageModel.find({})
    .select('_id sourceDocumentId status sourceFlag')
    .sort({ _id: 1 })
    .lean();
  const evidenceSources: unknown[] = await DocumentEvidenceModel.distinct('sourceDocumentId');

  const infectedJobSources = new Set<string>();
  const cleanJobSources = new Set<string>();
  for (const job of jobs) {
    const source = String(job.sourceDocumentId);
    if (job.status === 'infected' || job.malwareScanStatus === 'infected') {
      infectedJobSources.add(source);
    } else if (job.malwareScanStatus === 'clean') {
      cleanJobSources.add(source);
    }
  }
  const infectedHashes = new Set(
    documents
      .filter((d) => d.malwareScanStatus === 'infected' || infectedJobSources.has(String(d._id)))
      .map((d) => d.sha256)
      .filter(Boolean),
  );

  const categories = Object.fromEntries(
    SOURCE_CATEGORIES.map((c): [SourceCategory, string[]] => [c, []]),
  ) as Record<SourceCategory, string[]>;
  const affected = new Map<string, SourceCategory[]>();
  const cleanOnlyOnJob: string[] = [];
  const withinAge: string[] = [];

  // One file at a time, so that large files do not pile up in memory.
  for (const document of documents) {
    const source = String(document._id);
    const reasons: SourceCategory[] = [];

    if (document.malwareScanStatus === 'infected') reasons.push('infected');
    else if (infectedJobSources.has(source)) reasons.push('infectedOnlyOnJob');
    else if (infectedHashes.has(document.sha256)) reasons.push('infectedByIdenticalFile');
    else if (document.malwareScanStatus === 'clean') {
      const stale = recordStaleness(document as ScanRecord, asOf);
      if (stale) reasons.push(STALE_CATEGORY[stale] ?? 'cleanWithoutVersionInfo');
      else withinAge.push(source);
    } else {
      reasons.push('neverScanned');
      if (cleanJobSources.has(source)) cleanOnlyOnJob.push(source);
    }

    if (storage) {
      const problem = await checkFile(storage, document.fileKey, document.sha256);
      if (problem) reasons.push(problem);
    }

    for (const reason of reasons) categories[reason].push(source);
    if (reasons.length > 0) affected.set(source, reasons);
  }

  const known = new Set(documents.map((d) => String(d._id)));
  const missing = new Map<string, Set<string>>();
  const reference = (value: unknown, from: string) => {
    const source = objectIdText(value);
    if (!source || known.has(source)) return;
    const referrers = missing.get(source) ?? new Set<string>();
    referrers.add(from);
    missing.set(source, referrers);
  };

  const withoutReference: string[] = [];
  const withMissing: string[] = [];
  const notFlagged: string[] = [];
  const publishedAffected: ReconciliationReport['ratePackages']['publishedLinkedToAffectedSources']['items'] =
    [];
  // A pack can also keep prices read from earlier sheets: those files count as well.
  const sourcesByPack = await sourceIdsByPack(packs);
  for (const pack of packs) {
    const packageId = String(pack._id);
    const source = objectIdText(pack.sourceDocumentId);
    const keptSources = (sourcesByPack.get(packageId) ?? []).filter((other) => other !== source);
    let reasons: string[];
    if (!source) {
      withoutReference.push(packageId);
      reasons = ['noSourceReference'];
    } else if (!known.has(source)) {
      withMissing.push(packageId);
      reference(pack.sourceDocumentId, 'ratePackage');
      reasons = ['sourceDocumentMissing'];
    } else {
      reasons = [...(affected.get(source) ?? [])];
    }
    for (const kept of keptSources) {
      if (!known.has(kept)) {
        reference(kept, 'ratePackage');
        reasons.push('sourceDocumentMissing');
      } else reasons.push(...(affected.get(kept) ?? []));
    }
    reasons = [...new Set(reasons)];
    if (pack.status !== 'published' || reasons.length === 0) continue;
    publishedAffected.push({ packageId, sourceDocumentId: source, reasons });
    const infected = reasons.some((r) => INFECTED_CATEGORIES.includes(r as SourceCategory));
    if (infected && pack.sourceFlag?.code !== 'infected_source') notFlagged.push(packageId);
  }
  for (const job of jobs) reference(job.sourceDocumentId, 'processingJob');
  for (const source of evidenceSources) reference(source, 'evidence');

  // Ids are unique here, so ordering by id alone is a fixed order.
  const missingItems = [...missing]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([sourceDocumentId, referrers]) => ({
      sourceDocumentId,
      referencedBy: [...referrers].sort(),
    }));

  return {
    report: 'source-document-scan-reconciliation',
    formatVersion: 1,
    mode: 'preview',
    asOf: asOf.toISOString(),
    filesChecked: Boolean(storage),
    totals: {
      sourceDocuments: documents.length,
      ratePackages: packs.length,
      publishedRatePackages: packs.filter((p) => p.status === 'published').length,
      processingJobs: jobs.length,
    },
    sourceDocuments: {
      ...(Object.fromEntries(SOURCE_CATEGORIES.map((c) => [c, finding(categories[c])])) as Record<
        SourceCategory,
        Finding
      >),
      neverScannedWithCleanJobOnly: finding(cleanOnlyOnJob),
      cleanWithinAgeScannerNotAsked: finding(withinAge),
    },
    missingSourceDocuments: { count: missingItems.length, items: missingItems },
    ratePackages: {
      withoutSourceReference: finding(withoutReference),
      withMissingSourceDocument: finding(withMissing),
      publishedLinkedToAffectedSources: {
        count: publishedAffected.length,
        items: publishedAffected,
      },
      publishedFromInfectedSourceNotFlagged: finding(notFlagged),
    },
    limitations: [
      'The scanner is not asked: a clean verdict within 72 hours may still be stale because signatures changed.',
      ...(storage
        ? []
        : ['Stored files were not opened, so missing and changed files are unknown.']),
      'A pack typed from a different file than the one it is linked to cannot be detected.',
      'This is not a snapshot: records changed during the run may be reported either way.',
    ],
  };
}
