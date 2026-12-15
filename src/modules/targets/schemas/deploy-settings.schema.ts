import { z } from 'zod';

import { argvSchema } from './fix-settings.schema.js';

/**
 * Tags of a release by default: `v<major>.<minor>.<patch>`, as release-please makes them
 *
 * @type {string}
 */
const DEFAULT_TAG_PATTERN = String.raw`^v\d+\.\d+\.\d+$`;

/**
 * Whether a text is a regular expression JavaScript accepts
 *
 * @param {string} pattern
 *
 * @returns {boolean}
 */
function isRegExp(pattern: string): boolean {
  try {
    new RegExp(pattern);

    return true;
  } catch {
    return false;
  }
}

/**
 * Deployment of the releases that carry merged fixes, in the folder of the project; without it a merge ends the fix
 */
export const deploySettingsSchema = z
  .object({
    /** Stops the service, one command after another; it waits until the service ends its work */
    stop: z.array(argvSchema).min(1),
    /** Builds and starts the service, one command after another */
    start: z.array(argvSchema).min(1),
    /** Installs the dependencies by the lock file between the stop and the start; empty: a release with a new lock waits for the owner */
    install: z.array(argvSchema).default([]),
    /** Regular expression of the tags of a release */
    tagPattern: z.string().min(1).refine(isRegExp, 'tagPattern is not a regular expression').default(DEFAULT_TAG_PATTERN)
  })
  .strict();

export type IDeploySettings = z.infer<typeof deploySettingsSchema>;
