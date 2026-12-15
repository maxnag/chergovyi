import { DEPENDENCY_LOCK_PATHS, matchesAny } from '../../fix/helpers/diff-gate.helper.js';

/**
 * Files named in a reason, at most
 *
 * @type {number}
 */
const LISTED_FILES = 5;

/**
 * Some files of a list, and how many more there are
 *
 * @param {readonly string[]} files
 *
 * @returns {string}
 */
function listOf(files: readonly string[]): string {
  const more = files.length > LISTED_FILES ? ` and ${files.length - LISTED_FILES} more` : '';

  return `${files.slice(0, LISTED_FILES).join(', ')}${more}`;
}

/**
 * Why a release is not deployed by itself, or nothing when it may be: between the version in the folder and the
 * release it changes the owner's files (migrations), or a lock of dependencies while the target has no install
 * command. A manifest alone changes in every release (its version), so only the locks tell a change of dependencies
 *
 * @param {readonly string[]} paths Files that differ between the two versions, relative to the repository
 * @param {readonly string[]} ownerPaths Glob patterns of the files only the owner changes
 * @param {boolean} installs Whether the target installs dependencies during a deployment
 *
 * @returns {string | undefined}
 */
export function deployRefusalOf(paths: readonly string[], ownerPaths: readonly string[], installs: boolean): string | undefined {
  const ownerFiles = paths.filter(path => matchesAny(path, ownerPaths));

  if (ownerFiles.length > 0) {
    return `the release changes files only the owner changes, such as migrations: ${listOf(ownerFiles)}`;
  }

  const locks = installs ? [] : paths.filter(path => matchesAny(path, DEPENDENCY_LOCK_PATHS));

  return locks.length > 0 ? `the release changes dependencies and deploy.install is empty: ${listOf(locks)}` : undefined;
}
