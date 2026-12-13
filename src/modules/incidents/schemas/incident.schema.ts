import { z } from 'zod';

import { IncidentKindEnum } from '../enums/incident-kind.enum.js';
import { VerdictEnum } from '../enums/verdict.enum.js';

/**
 * One problem of a target in the journal: every occurrence of the same fingerprint joins it. Texts are sanitized
 */
export const incidentSchema = z.object({
  fingerprint: z.string(),
  targetName: z.string(),
  kind: z.enum(IncidentKindEnum),
  service: z.string(),
  context: z.string().optional(),
  exceptionType: z.string().optional(),
  sample: z.string(),
  stack: z.string().optional(),
  requestIds: z.array(z.string()),
  count: z.number().int().positive(),
  firstSeenAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
  triageAttempts: z.number().int().nonnegative(),
  verdict: z.enum(VerdictEnum).optional(),
  reason: z.string().optional(),
  ticketId: z.string().optional(),
  triagedAt: z.iso.datetime().optional(),
  triagedBy: z.object({ runner: z.string(), model: z.string().optional() }).optional(),
  noticedAt: z.iso.datetime().optional(),
  commentedAt: z.iso.datetime().optional(),
  countAtComment: z.number().int().nonnegative().optional(),
  resolvedAt: z.iso.datetime().optional()
});

export type IIncident = z.infer<typeof incidentSchema>;
