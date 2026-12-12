import { Router } from 'express';
import { createReadinessHandler, getHealth, type ReadinessDeps } from './health.controller.js';

/** Liveness at `/`, unchanged. Readiness at `/ready`: MongoDB decides, ClamAV only degrades. */
export function createHealthRouter(deps: ReadinessDeps = {}): Router {
  const router = Router();
  router.get('/', getHealth);
  router.get('/ready', createReadinessHandler(deps));
  return router;
}

export const healthRouter = createHealthRouter();
