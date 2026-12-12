import { z } from 'zod';

/** Response of GET /api/v1/health. */
export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string(),
  time: z.iso.datetime(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/**
 * Why one field was refused, as a code the web app turns into wording in the
 * viewer's language. Never carries what was typed.
 */
export const FieldRuleSchema = z.object({
  rule: z.string(),
  min: z.number().optional(),
  max: z.number().optional(),
});
export type FieldRule = z.infer<typeof FieldRuleSchema>;

/** Error envelope for every API error (docs/02 section 4). */
export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.string()).optional(),
    /** For validation errors: one rule per refused field. */
    fieldRules: z.record(z.string(), FieldRuleSchema).optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
