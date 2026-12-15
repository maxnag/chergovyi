import { z } from 'zod';

/**
 * A pull request as GitHub sends it, only the fields the watcher reads
 */
export const pullRequestSchema = z.looseObject({
  number: z.number().int().positive(),
  html_url: z.string(),
  state: z.enum(['open', 'closed']),
  merged_at: z.string().nullish()
});
