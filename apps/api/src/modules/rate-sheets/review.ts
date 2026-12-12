/**
 * What ties a staff member's acceptance to the exact warnings they read.
 */
import { createHash } from 'node:crypto';
import type { ValidationIssue } from '@marafiq/shared';

/**
 * Names a set of warnings: their codes, what they point at and their text, whatever order
 * they were found in. Null when there are none.
 */
export function warningsFingerprint(warnings: readonly ValidationIssue[]): string | null {
  if (warnings.length === 0) return null;
  const entries = warnings
    .map((issue) => JSON.stringify([issue.code, issue.path ?? '', issue.message]))
    .sort();
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}
