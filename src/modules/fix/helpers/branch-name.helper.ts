/**
 * Longest name of a branch of a fix
 *
 * @type {number}
 */
const MAX_LENGTH = 50;

/**
 * Prefix of every branch of a fix
 *
 * @type {string}
 */
export const FIX_BRANCH_PREFIX = 'fix/';

/**
 * Words of a text in lowercase, joined by hyphens: only `[a-z0-9-]`
 *
 * @param {string} text
 *
 * @returns {string}
 */
function slugOf(text: string): string {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]/)
    .filter(Boolean)
    .join('-');
}

/**
 * Name of the branch of a fix: `fix/<ticket>-<slug of the summary>`, at most `MAX_LENGTH` characters, never ending in
 * a hyphen
 *
 * @param {string} ticketId
 * @param {string} summary
 *
 * @returns {string}
 */
export function branchNameOf(ticketId: string, summary: string): string {
  const words = [slugOf(ticketId), slugOf(summary)].filter(Boolean).join('-').split('-');
  let name = '';

  for (const word of words) {
    const next = name ? `${name}-${word}` : word;

    if (FIX_BRANCH_PREFIX.length + next.length > MAX_LENGTH) {
      break;
    }

    name = next;
  }

  return `${FIX_BRANCH_PREFIX}${name || words[0]?.slice(0, MAX_LENGTH - FIX_BRANCH_PREFIX.length)}`;
}
