import { z } from 'zod';

/**
 * Result object of `claude -p --output-format json`; the names are those Claude Code prints
 */
export const claudeOutputSchema = z.looseObject({
  is_error: z.boolean().optional(),
  subtype: z.string().optional(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  total_cost_usd: z.number().optional()
});

export type IClaudeOutput = z.infer<typeof claudeOutputSchema>;
