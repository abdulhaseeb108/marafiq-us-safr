/**
 * Wording for a refused field. The API sends a rule code, never text to show: all
 * wording lives in the locale files, so it is the same everywhere and in both
 * languages. The server's own text is deliberately never displayed.
 */
import type { FieldRule } from '@marafiq/shared';
import type { TFunction } from 'i18next';
import { ApiRequestError } from './api';

/** Fields that are picked from a list, so a missing one is "select", not "enter". */
const CHOICES = new Set([
  'type',
  'role',
  'city',
  'destination',
  'status',
  'supplierId',
  'hotelId',
  'targetId',
  'makkah',
  'madinah',
]);

/** "lineItems.0.description" -> "description", "aliases.1" -> "aliases". */
const fieldName = (path: string) =>
  path
    .split('.')
    .filter((part) => !/^\d+$/.test(part))
    .at(-1) ?? '';

export function fieldMessage(
  t: TFunction,
  path: string,
  rule: FieldRule | undefined,
  context?: string,
): string {
  const fallback = t('validation.check');
  if (!rule) return fallback;
  const name = fieldName(path);
  const values = { min: rule.min, max: rule.max };

  // Wording written for one field on one screen comes first.
  const special = context
    ? t(`validation.overrides.${context}.${name}_${rule.rule}`, { ...values, defaultValue: '' })
    : '';
  if (special) return special;

  // Money is stored in minor units, so a numeric limit would mislead: name no number.
  if (name.endsWith('Minor') && (rule.rule === 'number_min' || rule.rule === 'number_max')) {
    return t('validation.rules.amount');
  }

  if (rule.rule === 'required') {
    const field = t(`validation.fields.${name}`, { defaultValue: '' });
    if (!field) return t('validation.rules.required_unnamed');
    return t(CHOICES.has(name) ? 'validation.rules.choose' : 'validation.rules.required', {
      field,
    });
  }
  return t(`validation.rules.${rule.rule}`, { ...values, defaultValue: fallback });
}

/** One friendly message for each field the API refused; empty for any other error. */
export function fieldErrors(
  error: unknown,
  t: TFunction,
  context?: string,
): Record<string, string> {
  if (!(error instanceof ApiRequestError) || error.code !== 'validation_error') return {};
  const paths = Object.keys(error.fieldRules ?? error.fields ?? {});
  return Object.fromEntries(
    paths.map((path) => [path, fieldMessage(t, path, error.fieldRules?.[path], context)]),
  );
}

/** The message a customer page shows when a request fails for a reason of its own. */
export function publicFailureKey(error: unknown): string {
  const code = error instanceof ApiRequestError ? error.code : '';
  if (code === 'network_error') return 'site.networkError';
  if (code === 'action_unconfirmed') return 'site.unconfirmed';
  if (code === 'rate_limited') return 'site.tooMany';
  return 'site.loadError';
}
