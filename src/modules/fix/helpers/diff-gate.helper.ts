import { isAbsolute, matchesGlob } from 'node:path';

import type { IFixSettings } from '../../targets/schemas/fix-settings.schema.js';

/**
 * Lock files of dependencies: a change of dependencies always changes one of them
 *
 * @type {readonly string[]}
 */
export const DEPENDENCY_LOCK_PATHS: readonly string[] = [
  '**/pnpm-lock.yaml',
  '**/package-lock.json',
  '**/npm-shrinkwrap.json',
  '**/yarn.lock',
  '**/bun.lock',
  '**/bun.lockb'
];

/**
 * Manifests of dependencies and their locks
 *
 * @type {readonly string[]}
 */
export const DEPENDENCY_PATHS: readonly string[] = ['**/package.json', ...DEPENDENCY_LOCK_PATHS, '**/pnpm-workspace.yaml'];

/**
 * Files a fix never changes, whatever the settings of the target say: CI, the settings of Claude Code and git hooks,
 * dependencies and their locks, configuration and secrets. A change of them waits for the owner
 *
 * @type {readonly string[]}
 */
export const FORBIDDEN_PATHS: readonly string[] = [
  '.git/**',
  '.github/**',
  '.claude/**',
  '.husky/**',
  ...DEPENDENCY_PATHS,
  '**/.env*',
  '**/*.config.*',
  '**/tsconfig*'
];

/**
 * Whether a path matches one of the patterns
 *
 * @param {string} path
 * @param {readonly string[]} patterns
 *
 * @returns {boolean}
 */
export function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns.some(pattern => matchesGlob(path, pattern));
}

/**
 * Why a fix that changes these files is refused, or nothing when it may go on: every path is relative and stays
 * inside the repository, matches the editable paths and none of the owner's or the forbidden ones
 *
 * @param {readonly string[]} paths Relative to the repository, with `/`
 * @param {Pick<IFixSettings, 'editablePaths' | 'ownerPaths'>} rules
 *
 * @returns {string | undefined}
 */
export function diffRefusalOf(paths: readonly string[], rules: Pick<IFixSettings, 'editablePaths' | 'ownerPaths'>): string | undefined {
  const problems = paths.flatMap(path => {
    if (isAbsolute(path) || path.split('/').includes('..')) {
      return [`${path}: outside the repository`];
    }

    if (matchesAny(path, FORBIDDEN_PATHS)) {
      return [`${path}: CI, dependencies, configuration or secrets`];
    }

    if (matchesAny(path, rules.ownerPaths)) {
      return [`${path}: only the owner changes it`];
    }

    return matchesAny(path, rules.editablePaths) ? [] : [`${path}: outside the editable paths`];
  });

  return problems.length > 0 ? problems.join('; ') : undefined;
}
