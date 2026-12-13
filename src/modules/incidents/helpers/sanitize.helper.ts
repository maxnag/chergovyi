import { replaceEmails } from './email.helper.js';

/**
 * Placeholder of a masked e-mail address
 *
 * @type {string}
 */
const EMAIL_PLACEHOLDER = '[email]';

/**
 * Replacements applied in order after the e-mail addresses: what could carry a secret goes before the broad number
 * patterns
 *
 * @type {readonly (readonly [RegExp, string])[]}
 */
const REPLACEMENTS: readonly (readonly [RegExp, string])[] = [
  [/\b(bearer|basic|token)\s+[\w\-.~+/=]{8,}/gi, '$1 [secret]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]'],
  [/\b((?:api[_-]?key|token|secret|password|passwd|pwd|auth|session|cookie)["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi, '$1[secret]'],
  [/\b(\w+:\/\/)[^\s/:@]+:[^\s/@]+@/g, '$1[credentials]@'],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, '[secret]'],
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
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    cutQueries(replaceEmails(text, EMAIL_PLACEHOLDER))
  );

  return clean.length > MAX_LENGTH ? `${clean.slice(0, MAX_LENGTH)}…` : clean;
}
