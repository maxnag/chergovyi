import { sanitize } from '../../incidents/helpers/sanitize.helper.js';

/**
 * What stands for a removed image
 *
 * @type {string}
 */
const IMAGE_PLACEHOLDER = '[image removed]';

/**
 * Remove every Markdown image `![alt](address)`: a browser loads an image by itself when the ticket opens, and its
 * address can carry data away
 *
 * @param {string} text
 *
 * @returns {string}
 */
function withoutImages(text: string): string {
  let result = '';
  let rest = text;

  for (let start = rest.indexOf('!['); start >= 0; start = rest.indexOf('![')) {
    const middle = rest.indexOf('](', start);
    const end = middle >= 0 ? rest.indexOf(')', middle) : -1;

    if (end < 0) {
      break;
    }

    result += `${rest.slice(0, start)}${IMAGE_PLACEHOLDER}`;
    rest = rest.slice(end + 1);
  }

  return `${result}${rest}`;
}

/**
 * Text a model wrote, made safe to show in a ticket or a message: without images (removed first, while their
 * addresses are whole), masked like a log line, without HTML, and with every address broken (`https://` becomes
 * `https[:]//`), so nothing loads or opens by a click
 *
 * @param {string} text
 *
 * @returns {string}
 */
export function inertMarkdown(text: string): string {
  return sanitize(withoutImages(text)).replaceAll('<', '\\<').replaceAll('>', '\\>').replaceAll('://', '[:]//');
}
