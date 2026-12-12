import {
  AddHotelRateBodySchema,
  ConfirmHotelBodySchema,
  ListQuerySchema,
  NameDecisionBodySchema,
  DeleteHotelRateQuerySchema,
  PublishBodySchema,
  RatePackageListQuerySchema,
  RollbackBodySchema,
  RejectBodySchema,
  UpdateHotelRateBodySchema,
  UpdateRatePackageBodySchema,
  ValidateBodySchema,
} from '@marafiq/shared';
import type { Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { ExtractionAdapter } from '../../adapters/extraction/extraction.js';
import type { MalwareScanner } from '../../adapters/malware-scanning/scanner.js';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import { actorOf } from '../../lib/actor.js';
import type { AdminRoute } from '../../middleware/admin-route.js';
import { HttpError, validationFailed } from '../../lib/http-error.js';
import { errorName, log } from '../../lib/logger.js';
import { reportError } from '../../lib/monitoring.js';
import { parseOrThrow } from '../../middleware/validate.js';
import type { Actor } from '../audit/audit.service.js';
import {
  beginExtraction,
  completeExtraction,
  createBlankPackage,
  getDocument,
  getDocumentFile,
  listDocuments,
  uploadDocument,
} from './documents.service.js';
import { autoPublish, packIdsOf, waitForPageText } from './auto-publish.js';
import { deleteDocument } from './delete-document.js';
import { decideName } from './name-decision.service.js';
import {
  addHotelRate,
  confirmHotel,
  deleteHotelRate,
  getPackageDetail,
  listPackages,
  openCorrection,
  previewRollback,
  publishPackage,
  rejectPackage,
  rollbackPackage,
  updateHotelRate,
  updatePackage,
  validateAndView,
} from './packages.service.js';
import { viewSourceInspection } from './source-inspection.js';

export interface RateSheetDeps {
  storage: StorageAdapter;
  /** Absent when the selected provider has no key configured (EXTRACTION_PROVIDER). */
  extraction?: ExtractionAdapter;
  /** Without it nothing is read automatically, in any environment (scan-gate.ts). */
  scanner?: MalwareScanner;
  /** Tests wait for extraction; production answers at once and reads in the background. */
  inlineJobs: boolean;
  maxUploadBytes: number;
  /** Read every upload at once and publish what is clear (auto-publish.ts). */
  autoProcess?: boolean;
  /** How long a reading waits for the page text that prices are checked against. */
  pageTextWaitMs?: number;
}

const idOf = (req: Request): string => String(req.params.id ?? '');

const UploadFieldsSchema = z.object({
  supplierId: z.string().min(1),
  notes: z.string().trim().max(2000).optional(),
});
const BlankPackageBodySchema = z.object({ packName: z.string().trim().min(1).max(120) });

/** Upload, review and publish: admin and ops (docs/02 section 3). The dashboard uses it too. */
export const RATE_SHEET_ROLES = ['admin', 'ops'] as const;
const ROLES = RATE_SHEET_ROLES;

/** A readable page, with fixed wording only, for an original that cannot be shown. */
function sendFileProblemPage(res: Response, error: unknown): void {
  const status = error instanceof HttpError ? error.status : 500;
  if (!(error instanceof HttpError)) {
    log.error('an original file could not be opened', { error: errorName(error) });
    reportError(error, { area: 'rate-sheet-file' });
  }
  const message =
    error instanceof HttpError && error.code === 'infected_document'
      ? 'Security warning: this file is blocked for security reasons. Please contact the administrator.'
      : "We couldn't open this file. Please try again or contact the administrator.";
  res
    .status(status)
    .set('Cache-Control', 'private, no-store')
    .type('html')
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>File not available</title></head><body><p>${message}</p></body></html>`,
    );
}

export function rateSheetAdminRoutes(deps: RateSheetDeps): AdminRoute[] {
  // Held in memory: the file is hashed and checked before it is stored anywhere.
  const receiveFile: RequestHandler = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxUploadBytes, files: 1, fields: 5 },
  }).single('file');

  /** Refuses if a reading may not start. The reading itself records how it ends. */
  const startReading = async (documentId: string, actor: Actor): Promise<void> => {
    const doc = await beginExtraction(documentId, deps.extraction, deps.scanner);
    const read = () =>
      completeExtraction(
        doc,
        deps.extraction as ExtractionAdapter,
        deps.storage,
        actor,
        deps.scanner,
      );
    const readAndPublish = async () => {
      const earlier = await packIdsOf(doc._id);
      // A failure to wait only means less to check against: rows are then held, not published.
      await waitForPageText(doc._id, deps.pageTextWaitMs ?? 0).catch((error: unknown) => {
        log.warn('could not wait for the page text', { error: errorName(error) });
      });
      await read();
      await autoPublish(doc._id, earlier, actor, deps);
    };
    const job = deps.autoProcess
      ? readAndPublish().catch((error: unknown) => {
          log.error('automatic processing failed', { error: errorName(error) });
          reportError(error, { area: 'auto-process' });
        })
      : read();
    if (deps.inlineJobs) await job;
  };

  // With autoProcess, uploading a sheet also sends it to be read (a paid call), after the same
  // checks the "read" button makes. A reading that cannot start leaves the upload in place.
  const upload = async (req: Request, res: Response) => {
    if (!req.file) {
      throw validationFailed(
        { file: 'Choose a rate sheet to upload' },
        { file: { rule: 'file_required' } },
      );
    }
    const fields = parseOrThrow(UploadFieldsSchema, req.body);
    const view = await uploadDocument(
      {
        supplierId: fields.supplierId,
        file: req.file.buffer,
        fileName: req.file.originalname,
        notes: fields.notes,
      },
      deps.storage,
      actorOf(req),
    );
    if (deps.autoProcess && deps.extraction && deps.scanner) {
      try {
        await startReading(view.id, actorOf(req));
      } catch (error) {
        // The file is stored; staff can still read it or type it in.
        log.warn('an upload could not be read automatically', { error: errorName(error) });
      }
      res.status(201).json(await getDocument(view.id));
      return;
    }
    res.status(201).json(view);
  };

  const file = async (req: Request, res: Response) => {
    let original: Awaited<ReturnType<typeof getDocumentFile>>;
    try {
      original = await getDocumentFile(idOf(req), deps.storage);
    } catch (error) {
      // "View original" opens a tab or frame: a person, not a program, reads the answer.
      if (req.accepts(['json', 'html']) !== 'html') throw error;
      sendFileProblemPage(res, error);
      return;
    }
    const { data, mimeType, fileName } = original;
    res.set({
      'Content-Type': mimeType,
      // Shown inside the review screen; never run as a page of this site.
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.end(data);
  };

  const extract = async (req: Request, res: Response) => {
    await startReading(idOf(req), actorOf(req));
    // 202: reading a sheet takes around a minute; the screen polls the document.
    res.status(202).json(await getDocument(idOf(req)));
  };

  const route = (
    method: AdminRoute['method'],
    path: string,
    handler: RequestHandler,
    before?: RequestHandler[],
  ): AdminRoute => ({ method, path, roles: ROLES, handler, before });

  return [
    route('post', '/source-documents', upload, [receiveFile]),
    route('get', '/source-documents', async (req, res) => {
      res.json(await listDocuments(parseOrThrow(ListQuerySchema, req.query)));
    }),
    route('get', '/source-documents/:id', async (req, res) => {
      res.json(await getDocument(idOf(req)));
    }),
    route('get', '/source-documents/:id/file', file),
    route('delete', '/source-documents/:id', async (req, res) => {
      const includePublished = req.query.includePublished === 'true';
      await deleteDocument(idOf(req), actorOf(req), deps.storage, { includePublished });
      res.status(204).end();
    }),
    route('post', '/source-documents/:id/extract', extract),
    route('post', '/source-documents/:id/rate-packages', async (req, res) => {
      const { packName } = parseOrThrow(BlankPackageBodySchema, req.body);
      res.status(201).json(await createBlankPackage(idOf(req), packName, actorOf(req)));
    }),

    route('get', '/rate-packages', async (req, res) => {
      res.json(await listPackages(parseOrThrow(RatePackageListQuerySchema, req.query)));
    }),
    route('get', '/rate-packages/:id', async (req, res) => {
      res.json(await getPackageDetail(idOf(req)));
    }),
    route('patch', '/rate-packages/:id', async (req, res) => {
      const body = parseOrThrow(UpdateRatePackageBodySchema, req.body);
      res.json(await updatePackage(idOf(req), body, actorOf(req)));
    }),
    route('post', '/rate-packages/:id/validate', async (req, res) => {
      const { expectedRevision } = parseOrThrow(ValidateBodySchema, req.body ?? {});
      res.json(await validateAndView(idOf(req), expectedRevision));
    }),
    route('post', '/rate-packages/:id/publish', async (req, res) => {
      const { acknowledgedWarnings, expectedRevision } = parseOrThrow(
        PublishBodySchema,
        req.body ?? {},
      );
      res.json(
        await publishPackage(idOf(req), acknowledgedWarnings, actorOf(req), deps, expectedRevision),
      );
    }),
    route('post', '/rate-packages/:id/correction', async (req, res) => {
      res.json(await openCorrection(idOf(req), actorOf(req)));
    }),
    route('post', '/rate-packages/:id/reject', async (req, res) => {
      const { reason, expectedRevision } = parseOrThrow(RejectBodySchema, req.body ?? {});
      res.json(await rejectPackage(idOf(req), reason, actorOf(req), expectedRevision));
    }),
    route('get', '/rate-packages/:id/rollback-preview', async (req, res) => {
      res.json(await previewRollback(idOf(req)));
    }),
    route('post', '/rate-packages/:id/rollback', async (req, res) => {
      const body = parseOrThrow(RollbackBodySchema, req.body ?? {});
      res.json(await rollbackPackage(idOf(req), body, actorOf(req), deps));
    }),
    route('post', '/rate-packages/:id/hotel-rates', async (req, res) => {
      const body = parseOrThrow(AddHotelRateBodySchema, req.body);
      res.status(201).json(await addHotelRate(idOf(req), body, actorOf(req)));
    }),

    route('patch', '/hotel-rates/:id', async (req, res) => {
      const body = parseOrThrow(UpdateHotelRateBodySchema, req.body);
      res.json(await updateHotelRate(idOf(req), body, actorOf(req), deps.storage));
    }),
    // The original row, drawn from the stored file for a signed-in admin or ops user only.
    route('get', '/hotel-rates/:id/source-inspection', async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      res.json(await viewSourceInspection(idOf(req), deps.storage, actorOf(req)));
    }),
    // What a joined or unclear hotel name on one row means, decided on the original row.
    route('post', '/hotel-rates/:id/name-decision', async (req, res) => {
      const body = parseOrThrow(NameDecisionBodySchema, req.body);
      res.json(await decideName(idOf(req), body, actorOf(req), deps.storage));
    }),
    route('delete', '/hotel-rates/:id', async (req, res) => {
      const { expectedRevision } = parseOrThrow(DeleteHotelRateQuerySchema, req.query);
      res.json(await deleteHotelRate(idOf(req), actorOf(req), expectedRevision));
    }),
    route('post', '/hotel-rates/:id/confirm-hotel', async (req, res) => {
      const body = parseOrThrow(ConfirmHotelBodySchema, req.body);
      res.json(await confirmHotel(idOf(req), body, actorOf(req)));
    }),
  ];
}
