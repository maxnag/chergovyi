import { z } from 'zod';

import { DeployStatusEnum } from '../enums/deploy-status.enum.js';

/**
 * The last deployment of a target. Texts are masked
 */
export const deployRecordSchema = z.object({
  targetName: z.string(),
  status: z.enum(DeployStatusEnum),
  /** Version, tag and commit of the deployed release */
  version: z.string(),
  tag: z.string(),
  commit: z.string(),
  /** Version before the deployment; none when the folder stood on no release */
  previousVersion: z.string().optional(),
  /** Tag, or commit when there is no earlier tag, a rollback goes to */
  previousRef: z.string(),
  /** Fingerprints of the fixes the release carries */
  fingerprints: z.array(z.string()),
  /** Stash of the changes the folder held before the deployment */
  stash: z.object({ message: z.string(), branch: z.string().optional() }).optional(),
  startedAt: z.iso.datetime(),
  /** First passed health of the release: the start phase runs from here */
  healthyAt: z.iso.datetime().optional(),
  /** End of the start phase or of the rollback */
  endedAt: z.iso.datetime().optional(),
  /** Why the release was rolled back */
  reason: z.string().optional(),
  /** Deployments of the target wait for `pnpm deploy:resume` */
  stopped: z.boolean()
});

export type IDeployRecord = z.infer<typeof deployRecordSchema>;
