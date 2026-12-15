import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { inertMarkdown } from '../../tickets/helpers/inert-markdown.helper.js';
import { listOf } from './list.helper.js';

/**
 * Longest title of a pull request
 *
 * @type {number}
 */
const MAX_TITLE = 100;

/**
 * Longest reason of a fix quoted in a pull request
 *
 * @type {number}
 */
const MAX_REASON = 600;

/**
 * Files named in a pull request; the rest are counted
 *
 * @type {number}
 */
const LISTED_FILES = 5;

/**
 * Title of the pull request of a fix: the subject of its commit, masked, one line
 *
 * @param {string} subject
 *
 * @returns {string}
 */
export function pullRequestTitle(subject: string): string {
  return sanitize(subject.split('\n')[0] ?? '')
    .trim()
    .slice(0, MAX_TITLE);
}

/**
 * Description of the pull request of a fix: why, in the words of the model made inert; the files, listed by the code;
 * the ticket as a link the code builds, and the model
 *
 * @param {string | undefined} reason Summary of the fix the model wrote
 * @param {readonly string[]} files Changed files
 * @param {{ id: string, url: string }} ticket Readable id and address of the ticket
 * @param ticket.id
 * @param ticket.url
 * @param {NonNullable<IIncident['fix']>['fixedBy']} fixedBy
 *
 * @returns {string}
 */
export function pullRequestBody(
  reason: string | undefined,
  files: readonly string[],
  ticket: { readonly id: string; readonly url: string },
  fixedBy: NonNullable<IIncident['fix']>['fixedBy']
): string {
  const why = reason ? inertMarkdown(reason).slice(0, MAX_REASON) : 'Fix of an incident found by the on-call agent.';
  const listed = listOf(files.slice(0, LISTED_FILES).map(file => inertMarkdown(file)));
  const more = files.length > LISTED_FILES ? ` and ${files.length - LISTED_FILES} more` : '';
  const model = fixedBy ? [fixedBy.runner, fixedBy.model && `(${fixedBy.model})`].filter(Boolean).join(' ') : 'unknown';

  return [why, `Files: ${listed}${more}`, `Ticket: [${ticket.id}](${ticket.url})`, `Fixed by: ${inertMarkdown(model)}`].join('\n\n');
}
