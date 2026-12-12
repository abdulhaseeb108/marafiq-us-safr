import type { AdminRoute } from '../../middleware/admin-route.js';
import { getAudit } from './audit.controller.js';

export const auditAdminRoutes: AdminRoute[] = [
  { method: 'get', path: '/audit', roles: ['admin'], handler: getAudit },
];
