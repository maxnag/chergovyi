import { z } from 'zod';

import { targetSchema } from './target.schema.js';

/**
 * The targets file: every project the watcher looks after, with unique names
 */
export const targetsFileSchema = z
  .object({ targets: z.array(targetSchema).min(1) })
  .strict()
  .refine(file => new Set(file.targets.map(target => target.name)).size === file.targets.length, 'target names must be unique');

export type ITargetsFile = z.infer<typeof targetsFileSchema>;
