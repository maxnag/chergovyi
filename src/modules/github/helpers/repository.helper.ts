import type { IGitHubRepository } from '../interfaces/git-hub-repository.interface.js';

/**
 * Addresses of a repository on GitHub: `git@github.com:o/r.git`, `ssh://git@github.com/o/r.git`,
 * `https://github.com/o/r.git`, with or without `.git`
 *
 * @type {readonly RegExp[]}
 */
const GITHUB_ADDRESSES: readonly RegExp[] = [
  /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/,
  /^ssh:\/\/git@github\.com(?::\d+)?\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/,
  /^https:\/\/(?:[^@/]+@)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/
];

/**
 * The repository on GitHub an address of `origin` points to
 *
 * @param {string} origin Address of the remote
 *
 * @throws {Error} When the address is not of github.com
 *
 * @returns {IGitHubRepository}
 */
export function repositoryOf(origin: string): IGitHubRepository {
  const address = origin.trim();

  for (const pattern of GITHUB_ADDRESSES) {
    const [, owner, repo] = pattern.exec(address) ?? [];

    if (owner && repo) {
      return { owner, repo };
    }
  }

  throw new Error('origin is not a repository on github.com');
}
