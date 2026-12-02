import { z } from 'zod';

export const searchSchema = z.object({
  tenantId: z.string().min(1).max(64),
  query: z.string().trim().min(1).max(300),
  /** Instant to evaluate "open now" against; defaults to the server's current time. */
  at: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});
export type SearchBody = z.infer<typeof searchSchema>;

export const askSchema = searchSchema.omit({ limit: true });
export type AskBody = z.infer<typeof askSchema>;

export const searchJsonSchema = z.toJSONSchema(searchSchema) as Record<string, unknown>;
export const askJsonSchema = z.toJSONSchema(askSchema) as Record<string, unknown>;
