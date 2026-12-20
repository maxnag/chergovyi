import { z } from 'zod';

import { addressSchema } from './address.schema.js';
import { deploySettingsSchema } from './deploy-settings.schema.js';
import { fixSettingsSchema } from './fix-settings.schema.js';
import { partSchema } from './part.schema.js';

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
    /**
     * Watch every service of the Docker Compose project in the repository of the target, a service added later too.
     * `exclude` names the ones that end by themselves (migrations) or are checked another way
     */
    compose: z
      .object({ exclude: z.array(z.string().min(1)).default([]) })
      .strict()
      .optional(),
    /** Parts checked by a command, besides the services of `compose` and the `checks` of the health endpoint */
    parts: z
      .array(partSchema)
      .refine(parts => new Set(parts.map(part => part.name)).size === parts.length, 'names of parts repeat')
      .default([]),
    logFiles: z.array(z.string().min(1)).default([]),
    youTrack: z
      .object({
        project: z.string().min(1),
        fingerprintField: z.string().min(1).default('Fingerprint'),
        stage: z
          .object({
            field: z.string().min(1).default('Stage'),
            initial: z.string().min(1).default('Backlog'),
            develop: z.string().min(1).default('Develop'),
            review: z.string().min(1).default('Review'),
            staging: z.string().min(1).default('Staging'),
            done: z.string().min(1).default('Done')
          })
          .strict()
          .default({ field: 'Stage', initial: 'Backlog', develop: 'Develop', review: 'Review', staging: 'Staging', done: 'Done' }),
        tags: z
          .object({
            autofix: z.string().min(1),
            codeBug: z.string().min(1),
            unknown: z.string().min(1),
            /** Set when a fix stops and waits for the owner; required with `fix` */
            needsOwner: z.string().min(1).optional(),
            /** Set when a deployed fix is rolled back */
            rolledBack: z.string().min(1).optional()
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
      .default({ mcpConfigs: [], allowedTools: [], disallowedTools: [] }),
    fix: fixSettingsSchema.optional(),
    deploy: deploySettingsSchema.optional()
  })
  .strict()
  .refine(target => !target.fix || target.youTrack.tags.needsOwner, {
    message: 'youTrack.tags.needsOwner is required when fix is set',
    path: ['youTrack', 'tags', 'needsOwner']
  })
  .refine(target => !target.deploy || target.fix?.pullRequest, {
    message: 'fix.pullRequest is required when deploy is set: only a merged fix is deployed',
    path: ['deploy']
  })
  .refine(target => !target.deploy || target.youTrack.tags.rolledBack, {
    message: 'youTrack.tags.rolledBack is required when deploy is set',
    path: ['youTrack', 'tags', 'rolledBack']
  });

export type ITarget = z.infer<typeof targetSchema>;
