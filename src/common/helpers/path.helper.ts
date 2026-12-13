import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { REPOSITORY_ROOT } from '../constants/paths.constants.js';

/**
 * Absolute path of a setting: `~` is the home folder, a relative path is read from the repository root
 *
 * @param {string} path
 *
 * @returns {string}
 */
export function resolveSettingPath(path: string): string {
  if (path === '~' || path.startsWith('~/')) {
    return join(homedir(), path.slice(1));
  }

  return isAbsolute(path) ? path : resolve(REPOSITORY_ROOT, path);
}
