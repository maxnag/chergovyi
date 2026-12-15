import { sanitize } from '../../incidents/helpers/sanitize.helper.js';

/**
 * First line of a file in a diff; its header lasts until the first hunk
 *
 * @type {string}
 */
const FILE_START = 'diff --git ';

/**
 * Header of the new side of a file in a diff: `+++ b/<path>`, or `+++ /dev/null` for a removed file
 *
 * @type {RegExp}
 */
const NEW_FILE_HEADER = /^\+\+\+ (?:b\/(.*)|\/dev\/null)$/;

/**
 * Header of a hunk: the first line of its new side follows `+`
 *
 * @type {RegExp}
 */
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Places of the lines a diff adds that masking would change: an e-mail address, a phone, a token, a query string,
 * credentials in an address. A false alarm sends the fix to the owner, which is the safe side. The place is the file
 * and the line, never the line itself
 *
 * @param {string} diff Output of `git diff --unified=0`
 *
 * @returns {string[]} `<file>:<line>` of every finding
 */
export function privacyFindingsOf(diff: string): string[] {
  const findings: string[] = [];
  let file = '';
  let line = 0;
  let inHeader = false;

  for (const text of diff.split('\n')) {
    if (text.startsWith(FILE_START)) {
      inHeader = true;
      file = '';
      continue;
    }

    const hunk = HUNK_HEADER.exec(text);

    if (hunk) {
      inHeader = false;
      line = +(hunk[1] ?? 0);
      continue;
    }

    if (inHeader) {
      const header = NEW_FILE_HEADER.exec(text);

      file = header ? (header[1] ?? '') : file;
      continue;
    }

    if (text.startsWith('+') && file) {
      const added = text.slice(1);

      if (sanitize(added) !== added) {
        findings.push(`${file}:${line}`);
      }

      line += 1;
    }
  }

  return findings;
}
