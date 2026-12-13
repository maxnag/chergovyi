import { createHash } from 'node:crypto';

import { IncidentKindEnum } from '../enums/incident-kind.enum.js';
import type { IObservation } from '../interfaces/observation.interface.js';
import { replaceEmails } from './email.helper.js';
import { cutQueries } from './sanitize.helper.js';

/**
 * Frames of a stack that make the fingerprint
 *
 * @type {number}
 */
const FRAMES = 3;

/**
 * Characters of a fingerprint
 *
 * @type {number}
 */
const FINGERPRINT_LENGTH = 12;

/**
 * Longest normalized message
 *
 * @type {number}
 */
const MESSAGE_LENGTH = 200;

/**
 * What changes from one occurrence of an error to the next, replaced by a placeholder
 *
 * @type {readonly (readonly [RegExp, string])[]}
 */
const VARIABLE_PARTS: readonly (readonly [RegExp, string])[] = [
  [/\b\w+:\/\/\S+/g, '<url>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  [/"[^"]*"|'[^']*'|`[^`]*`/g, '<str>'],
  [/\b[0-9a-f]{8,}\b/gi, '<hex>'],
  [/\d+(?:\.\d+)?/g, '<n>'],
  [/\s+/g, ' ']
];

/**
 * A message without what changes between occurrences: query strings, numbers, ids, addresses and quoted values
 *
 * @param {string} message
 *
 * @returns {string}
 */
export function normalizeMessage(message: string): string {
  const normalized = VARIABLE_PARTS.reduce(
    (current, [pattern, placeholder]) => current.replace(pattern, placeholder),
    cutQueries(replaceEmails(message.toLowerCase(), '<email>'))
  );

  return normalized.trim().slice(0, MESSAGE_LENGTH);
}

/**
 * A path of a frame from the folder of the sources or the build on: `(file:///…/dist/a/b.js` becomes `a/b.js`
 *
 * @param {string} word
 *
 * @returns {string}
 */
function withoutBuildFolder(word: string): string {
  const cut = Math.max(word.lastIndexOf('/src/'), word.lastIndexOf('/dist/'));

  return cut < 0 ? word : word.slice(word.indexOf('/', cut + 1) + 1);
}

/**
 * The top frames of a stack that belong to the program — no `node:` internals — as `function file`, without the line
 * and the column, which move with every edit, and without the folder of the build
 *
 * @param {string | undefined} stack
 *
 * @returns {string[]}
 */
export function topFrames(stack: string | undefined): string[] {
  if (!stack) {
    return [];
  }

  return stack
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('at ') && !line.includes('node:'))
    .slice(0, FRAMES)
    .map(line =>
      line
        .replace(/:\d+(?::\d+)?\)?$/, '')
        .split(' ')
        .map(withoutBuildFolder)
        .join(' ')
        .replace(/[()]/g, '')
    );
}

/**
 * Fingerprint of an error: the same for every occurrence of one defect, different for different defects. A problem
 * of the target as a whole (down, Loki unreachable) is one incident whatever its text says
 *
 * @param {IObservation} source
 *
 * @returns {string}
 */
export function fingerprint(source: IObservation): string {
  const parts = [
    source.targetName,
    source.kind,
    source.service,
    source.context ?? '',
    source.exceptionType ?? '',
    source.kind === IncidentKindEnum.LOG ? normalizeMessage(source.message) : '',
    ...topFrames(source.stack)
  ];

  return createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, FINGERPRINT_LENGTH);
}
