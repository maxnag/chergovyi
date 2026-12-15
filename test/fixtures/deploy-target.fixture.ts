import type { ITarget } from '../../src/modules/targets/schemas/target.schema.js';
import { FIX_SETTINGS } from './fix-context.fixture.js';
import { targetFixture } from './target.fixture.js';

/**
 * Tags of the fictional target with every role a deployment needs
 *
 * @type {Readonly<Record<string, string>>}
 */
export const DEPLOY_TAGS: Readonly<Record<string, string>> = {
  autofix: '6-1',
  codeBug: '6-2',
  unknown: '6-3',
  needsOwner: '6-4',
  rolledBack: '6-5'
};

/**
 * Deploy settings of the fictional target, as the owner writes them
 *
 * @type {Readonly<Record<string, unknown>>}
 */
export const DEPLOY_SETTINGS: Readonly<Record<string, unknown>> = {
  stop: [['./service', 'stop']],
  install: [['tool', 'install']],
  start: [['./service', 'start']]
};

/**
 * The fictional target with pull requests and deployments
 *
 * @param {Readonly<Record<string, unknown>>} deploy Changes of the deploy settings as the owner writes them
 *
 * @returns {ITarget}
 */
export function deployTargetFixture(deploy: Readonly<Record<string, unknown>> = {}): ITarget {
  return targetFixture('/srv/shop', {
    youTrack: { project: 'SHOP', tags: DEPLOY_TAGS },
    fix: { ...FIX_SETTINGS, pullRequest: {} },
    deploy: { ...DEPLOY_SETTINGS, ...deploy }
  });
}
