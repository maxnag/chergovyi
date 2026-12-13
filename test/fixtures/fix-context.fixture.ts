import type { IFixContext } from '../../src/modules/fix/interfaces/fix-context.interface.js';
import { fixSettingsSchema } from '../../src/modules/targets/schemas/fix-settings.schema.js';
import { incidentFixture } from './incident.fixture.js';
import { targetFixture } from './target.fixture.js';

/**
 * Fix settings of the fictional target, as the owner writes them
 *
 * @type {Readonly<Record<string, unknown>>}
 */
export const FIX_SETTINGS: Readonly<Record<string, unknown>> = {
  editablePaths: ['src/**'],
  ownerPaths: ['src/migrations/**'],
  install: [['tool', 'install']],
  checks: [
    ['tool', 'lint'],
    ['tool', 'test']
  ],
  testPaths: ['**/*.spec.ts'],
  testCommand: ['tool', 'test', '{files}']
};

/**
 * What every step of a fix of the fictional target knows
 *
 * @param {Partial<IFixContext>} changes
 * @param {Readonly<Record<string, unknown>>} settings Changes of the fix settings as the owner writes them
 *
 * @returns {IFixContext}
 */
export function fixContextFixture(changes: Partial<IFixContext> = {}, settings: Readonly<Record<string, unknown>> = {}): IFixContext {
  const fix = { ...FIX_SETTINGS, ...settings };
  const target = targetFixture('/srv/shop', {
    youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
    fix
  });

  return {
    target,
    settings: fixSettingsSchema.parse(fix),
    incident: {
      ...incidentFixture({ verdict: 'code_bug' as never, reason: 'The cart has no total', summary: 'Payment fails' }),
      ticketId: 'SHOP-12'
    },
    worktree: { path: '/srv/worktrees/shop/fix-shop-12-payment-fails', branch: 'fix/shop-12-payment-fails', baseCommit: 'abc123' },
    conventions: '# File CLAUDE.md\n\nKebab-case files',
    signal: new AbortController().signal,
    ...changes
  };
}
