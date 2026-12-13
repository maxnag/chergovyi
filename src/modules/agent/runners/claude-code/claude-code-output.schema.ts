import { z } from 'zod';

/**
 * Result object of `claude -p --output-format json`; the names are those Claude Code prints. `modelUsage` is keyed by
 * the full id of each model the run used
 */
export const claudeCodeOutputSchema = z.looseObject({
  is_error: z.boolean().optional(),
  subtype: z.string().optional(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  total_cost_usd: z.number().optional(),
  modelUsage: z.record(z.string(), z.looseObject({ costUSD: z.number().optional() })).optional()
});

export type IClaudeCodeOutput = z.infer<typeof claudeCodeOutputSchema>;
