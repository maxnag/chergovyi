import { z } from 'zod';

import { addressSchema } from './address.schema.js';

/**
 * Name of a target: it opens every message and names its state; kebab-case
 *
 * @type {RegExp}
 */
const TARGET_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * A project the watcher looks after
 */
export const targetSchema = z
  .object({
    name: z.string().regex(TARGET_NAME_PATTERN),
    repositoryPath: z.string().min(1),
    loki: z
      .object({
        address: addressSchema,
        selector: z.string().min(1),
        levels: z.array(z.string().min(1)).min(1).default(['error', 'fatal'])
      })
      .strict(),
    health: z
      .object({
        address: addressSchema,
        path: z.string().startsWith('/').default('/health')
      })
      .strict(),
    logFiles: z.array(z.string().min(1)).default([]),
    youTrack: z
      .object({
        project: z.string().min(1),
        fingerprintField: z.string().min(1).default('Fingerprint'),
        stage: z
          .object({
            field: z.string().min(1).default('Stage'),
            initial: z.string().min(1).default('Backlog'),
            done: z.string().min(1).default('Done')
          })
          .strict()
          .default({ field: 'Stage', initial: 'Backlog', done: 'Done' }),
        tags: z
          .object({
            autofix: z.string().min(1),
            codeBug: z.string().min(1),
            unknown: z.string().min(1)
          })
          .strict()
      })
      .strict(),
    agent: z
      .object({
        /**
         * MCP servers of the target the sorting agent may read; none by default. A server with personal data puts
         * them in reach of a model that reads untrusted log text
         */
        mcpConfigs: z.array(z.string().min(1)).default([]),
        allowedTools: z.array(z.string().min(1)).default([]),
        disallowedTools: z.array(z.string().min(1)).default([])
      })
      .strict()
      .default({ mcpConfigs: [], allowedTools: [], disallowedTools: [] })
  })
  .strict();

export type ITarget = z.infer<typeof targetSchema>;
