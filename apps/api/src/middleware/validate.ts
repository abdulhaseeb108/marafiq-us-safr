import type { FieldRule } from '@marafiq/shared';
import type { z } from 'zod';
import { validationFailed } from '../lib/http-error.js';

/**
 * Messages our own schemas write where the generic rule would lose the meaning.
 * Each has a rule code that the web app translates.
 */
const NAMED_RULES: Record<string, string> = {
  'Enter the 6-digit code': 'six_digits',
  'Use a decimal string such as "74.50"': 'fx_decimal',
  'FX rate must be greater than zero': 'fx_positive',
  'Enter your name': 'your_name',
  'Enter your phone number': 'phone_required',
  'Enter a Pakistani mobile number, e.g. 0300 1234567': 'pk_mobile',
  'Enter a valid email or leave it empty': 'optional_email',
  'Please agree so we can contact you': 'consent',
  'Please reload the page and try again': 'reload',
  'Describe the item': 'line_description',
  'Name the supplier': 'line_supplier',
  'Write your question': 'question',
  'More people than beds in this room': 'room_beds',
  'Add at least one night': 'nights_none',
  'We price groups of up to 49 travelers here': 'too_many_travelers',
  'Every adult and child needs a place in a room (infants share a bed)': 'rooms_match',
  'Choose a hotel': 'choose_hotel',
  'Each extra once': 'extras_once',
  'The high estimate cannot be below the low estimate': 'high_below_low',
  'Nothing to update': 'nothing_to_update',
  'Nothing to change': 'nothing_to_update',
};

/** The validation library's own wording, which must never reach a person. */
const LIBRARY_WORDING = /^(Too small|Too big|Invalid|Unrecognized)\b/;
const SAFE_MESSAGE = 'Please check this field and try again.';

const valueAt = (data: unknown, path: readonly PropertyKey[]): unknown =>
  path.reduce<unknown>(
    (value, key) =>
      typeof value === 'object' && value !== null
        ? (value as Record<PropertyKey, unknown>)[key]
        : undefined,
    data,
  );

/** The rule an issue broke. `value` is only looked at to tell "missing" from "wrong". */
function ruleFor(issue: z.core.$ZodIssue, value: unknown): FieldRule {
  const named = NAMED_RULES[issue.message];
  if (named) return { rule: named };
  const missing =
    value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
  if (missing) return { rule: 'required' };

  switch (issue.code) {
    case 'too_small': {
      const min = Number(issue.minimum);
      if (issue.origin === 'string') return { rule: 'too_short', min };
      if (issue.origin === 'array') return { rule: 'required' };
      if (min === 0 && !issue.inclusive) return { rule: 'positive' };
      return { rule: 'number_min', min };
    }
    case 'too_big': {
      const max = Number(issue.maximum);
      if (issue.origin === 'string') return { rule: 'too_long', max };
      if (issue.origin === 'array') return { rule: 'too_many', max };
      return { rule: 'number_max', max };
    }
    case 'invalid_format':
      if (issue.format === 'email') return { rule: 'email' };
      if (issue.format === 'date') return { rule: 'date' };
      return { rule: 'invalid' };
    case 'invalid_type':
      return { rule: ['number', 'int'].includes(issue.expected) ? 'number' : 'invalid' };
    case 'invalid_value':
      return { rule: 'choice' };
    default:
      return { rule: 'invalid' };
  }
}

/** Parse with Zod or throw a 400 with one safe message and one rule per field. */
export function parseOrThrow<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  const fieldRules: Record<string, FieldRule> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.join('.') || '_';
    if (key in fields) continue;
    let rule = ruleFor(issue, valueAt(data, issue.path));
    // An address typed as "empty or email" fails as a union: still say it is the email.
    if (rule.rule === 'invalid' && issue.path.at(-1) === 'email') rule = { rule: 'email' };
    fields[key] = LIBRARY_WORDING.test(issue.message) ? SAFE_MESSAGE : issue.message;
    fieldRules[key] = rule;
  }
  throw validationFailed(fields, fieldRules);
}
