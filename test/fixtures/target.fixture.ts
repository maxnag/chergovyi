import { type ITarget, targetSchema } from '../../src/modules/targets/schemas/target.schema.js';

/**
 * A fictional target with the defaults of the schema filled in
 *
 * @param {string} repositoryPath
 * @param {Record<string, unknown>} changes Top-level keys of the target as the owner writes them
 *
 * @returns {ITarget}
 */
export function targetFixture(repositoryPath = '/srv/shop', changes: Record<string, unknown> = {}): ITarget {
  return targetSchema.parse({
    name: 'shop',
    repositoryPath,
    loki: { address: { url: 'http://127.0.0.1:3100' }, selector: '{service_name="api"}' },
    health: { address: { url: 'http://127.0.0.1:3000' } },
    youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3' } },
    ...changes
  });
}
