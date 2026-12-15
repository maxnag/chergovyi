import { DEPENDENCY_LOCK_PATHS, matchesAny } from '../../fix/helpers/diff-gate.helper.js';

/**
 * Files named in a reason, at most
 *
 * @type {number}
 */
const LISTED_FILES = 5;

/**
 * Manifests whose `version` a release tool raises in every release
 *
 * @type {readonly string[]}
 */
export const VERSIONED_MANIFEST_PATHS: readonly string[] = ['**/package.json'];

/**
 * Field of a manifest that holds its version
 *
 * @type {string}
 */
const VERSION_FIELD = 'version';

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
 * A manifest without its version, as text to compare; nothing when it is no JSON object
 *
 * @param {string} text
 *
 * @returns {string | undefined}
 */
function withoutVersion(text: string): string | undefined {
  try {
    const manifest: unknown = JSON.parse(text);

    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      return undefined;
    }

    return JSON.stringify(Object.entries(manifest).filter(([key]) => key !== VERSION_FIELD));
  } catch {
    return undefined;
  }
}

/**
 * Whether two texts of a manifest differ only in its version: a release tool raised it, nothing else changed. A
 * missing side or a text that is no JSON object is a real change
 *
 * @param {string | undefined} before The manifest in the version of the folder
 * @param {string | undefined} after The manifest in the release
 *
 * @returns {boolean}
 */
export function isVersionBump(before: string | undefined, after: string | undefined): boolean {
  if (before === undefined || after === undefined) {
    return false;
  }

  const left = withoutVersion(before);

  return left !== undefined && left === withoutVersion(after);
}

/**
 * Why a release is not deployed by itself, or nothing when it may be: between the version in the folder and the
 * release it changes the owner's files (migrations), or a lock of dependencies while the target has no install
 * command. A manifest alone changes in every release (its version), so only the locks tell a change of dependencies;
 * a manifest whose only change is its version is left out of the paths by the caller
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
    return `it changes files of fix.ownerPaths, such as migrations: ${listOf(ownerFiles)}`;
  }

  const locks = installs ? [] : paths.filter(path => matchesAny(path, DEPENDENCY_LOCK_PATHS));

  return locks.length > 0 ? `it changes a lock of dependencies and deploy.install is empty: ${listOf(locks)}` : undefined;
}
