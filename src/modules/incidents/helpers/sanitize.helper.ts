import { replaceEmails } from './email.helper.js';

/**
 * Placeholder of a masked e-mail address
 *
 * @type {string}
 */
const EMAIL_PLACEHOLDER = '[email]';

/**
 * Placeholder of a long token
 *
 * @type {string}
 */
const SECRET_PLACEHOLDER = '[secret]';

/**
 * One part of a path between slashes: a lowercase word with `-`, `_` or `.` between its pieces (kebab, snake, a file
 * name with its extensions)
 *
 * @type {RegExp}
 */
const PATH_PART = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;

/**
 * A long run of token characters, unless it reads as a path: with `/`, without `+` and `=`, every part a lowercase
 * word. A random token mixes cases and almost never takes that shape; a path in camelCase stays masked, on the safe
 * side
 *
 * @param {string} match
 *
 * @returns {string}
 */
function maskLongToken(match: string): string {
  const isPath = match.includes('/') && !/[+=]/.test(match) && match.split('/').every(part => part === '' || PATH_PART.test(part));

  return isPath ? match : SECRET_PLACEHOLDER;
}

/**
 * Replacements applied in order after the e-mail addresses: what could carry a secret goes before the broad number
 * patterns
 *
 * @type {readonly (readonly [RegExp, string | ((match: string) => string)])[]}
 */
const REPLACEMENTS: readonly (readonly [RegExp, string | ((match: string) => string)])[] = [
  [/\b(bearer|basic|token)\s+[\w\-.~+/=]{8,}/gi, '$1 [secret]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]'],
  [/\b((?:api[_-]?key|token|secret|password|passwd|pwd|auth|session|cookie)["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi, '$1[secret]'],
  [/\b(\w+:\/\/)[^\s/:@]+:[^\s/@]+@/g, '$1[credentials]@'],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, maskLongToken],
  [/(?<![\w.])\+?\d[\d\s().-]{8,}\d(?![\w.])/g, '[phone]']
];

/**
 * Placeholder of a cut query string
 *
 * @type {string}
 */
const QUERY_PLACEHOLDER = '?[query]';

/**
 * Cut the query string of every address in a text, absolute or relative: a word with `=` after its `?` loses
 * everything from the `?` on
 *
 * @param {string} text
 *
 * @returns {string}
 */
export function cutQueries(text: string): string {
  return text
    .split(/(\s+)/)
    .map(word => {
      const question = word.indexOf('?');

      return question >= 0 && word.indexOf('=', question) > question ? `${word.slice(0, question)}${QUERY_PLACEHOLDER}` : word;
    })
    .join('');
}

/**
 * Longest text kept
 *
 * @type {number}
 */
const MAX_LENGTH = 4000;

/**
 * A text of the target's log made safe to send anywhere: no e-mail, no query string, no credential, no phone, no
 * long token; clipped to `MAX_LENGTH` characters
 *
 * @param {string} text
 *
 * @returns {string}
 */
export function sanitize(text: string): string {
  const clean = REPLACEMENTS.reduce(
    (current, [pattern, replacement]) =>
      typeof replacement === 'string' ? current.replace(pattern, replacement) : current.replace(pattern, match => replacement(match)),
    cutQueries(replaceEmails(text, EMAIL_PLACEHOLDER))
  );

  return clean.length > MAX_LENGTH ? `${clean.slice(0, MAX_LENGTH)}…` : clean;
}
