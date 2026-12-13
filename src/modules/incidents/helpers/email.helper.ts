/**
 * Characters that may stand before an address without being part of it
 *
 * @type {string}
 */
const LEADING_PUNCTUATION = `<("'[`;

/**
 * Characters that may stand after an address without being part of it
 *
 * @type {string}
 */
const TRAILING_PUNCTUATION = `>)"'],.;:!?`;

/**
 * The part of a word without the punctuation around it, as a start and an end
 *
 * @param {string} word
 *
 * @returns {readonly [number, number]}
 */
function coreOf(word: string): readonly [number, number] {
  let start = 0;
  let end = word.length;

  while (start < end && LEADING_PUNCTUATION.includes(word.charAt(start))) {
    start += 1;
  }

  while (end > start && TRAILING_PUNCTUATION.includes(word.charAt(end - 1))) {
    end -= 1;
  }

  return [start, end];
}

/**
 * Whether a word is an e-mail address: something before one `@`, a dot somewhere after it, no dot at its end
 *
 * @param {string} word
 *
 * @returns {boolean}
 */
function isEmail(word: string): boolean {
  const at = word.indexOf('@');
  const lastDot = word.lastIndexOf('.');

  return at > 0 && at === word.lastIndexOf('@') && lastDot > at + 1 && lastDot < word.length - 1 && !word.includes('://');
}

/**
 * Replace every e-mail address of a text, word by word: one rule for the fingerprint and for the masking
 *
 * @param {string} text
 * @param {string} placeholder
 *
 * @returns {string}
 */
export function replaceEmails(text: string, placeholder: string): string {
  return text
    .split(/(\s+)/)
    .map(word => {
      const [start, end] = coreOf(word);

      return isEmail(word.slice(start, end)) ? `${word.slice(0, start)}${placeholder}${word.slice(end)}` : word;
    })
    .join('');
}
