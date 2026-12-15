import { z } from 'zod';

import { FixStatusEnum } from '../enums/fix-status.enum.js';
import { IncidentKindEnum } from '../enums/incident-kind.enum.js';
import { VerdictEnum } from '../enums/verdict.enum.js';

/**
 * The fix of an incident in a worktree of its target
 */
const fixSchema = z.object({
  status: z.enum(FixStatusEnum),
  attempts: z.number().int().nonnegative(),
  runs: z.number().int().positive().optional(),
  branch: z.string().optional(),
  worktree: z.string().optional(),
  commit: z.string().optional(),
  reason: z.string().optional(),
  fixedBy: z.object({ runner: z.string(), model: z.string().optional() }).optional(),
  pullRequest: z.object({ number: z.number().int().positive(), url: z.string() }).optional(),
  publishAttempts: z.number().int().nonnegative().optional(),
  mergedAt: z.iso.datetime().optional(),
  deployedVersion: z.string().optional(),
  deployedAt: z.iso.datetime().optional(),
  verifiedAt: z.iso.datetime().optional(),
  returnedAt: z.iso.datetime().optional(),
  returnedVersion: z.string().optional(),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().optional()
});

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
  lastVersion: z.string().optional(),
  triageAttempts: z.number().int().nonnegative(),
  verdict: z.enum(VerdictEnum).optional(),
  reason: z.string().optional(),
  summary: z.string().optional(),
  ticketId: z.string().optional(),
  triagedAt: z.iso.datetime().optional(),
  triagedBy: z.object({ runner: z.string(), model: z.string().optional() }).optional(),
  suspiciousInput: z.boolean().optional(),
  fix: fixSchema.optional(),
  noticedAt: z.iso.datetime().optional(),
  commentedAt: z.iso.datetime().optional(),
  countAtComment: z.number().int().nonnegative().optional(),
  resolvedAt: z.iso.datetime().optional()
});

export type IIncident = z.infer<typeof incidentSchema>;
