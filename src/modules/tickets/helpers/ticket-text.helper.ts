import { withoutFences } from '../../incidents/helpers/fence.helper.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import type { ITriageResult } from '../../triage/interfaces/triage-result.interface.js';

/**
 * Lines of the stack quoted in a ticket
 *
 * @type {number}
 */
const STACK_LINES = 15;

/**
 * A text of the log inside a fenced block
 *
 * @param {string} text
 *
 * @returns {string}
 */
function fenced(text: string): string {
  return ['```text', withoutFences(text), '```'].join('\n');
}

/**
 * Title of a ticket
 *
 * @param {string} targetName
 * @param {ITriageResult} result
 *
 * @returns {string}
 */
export function ticketSummary(targetName: string, result: ITriageResult): string {
  return `[${targetName}] ${result.summary}`;
}

/**
 * Description of a ticket: the sections the agent wrote, already masked and inert, then the facts the watcher knows
 * itself — they never come from the model
 *
 * @param {IIncident} incident
 * @param {ITriageResult} result
 *
 * @returns {string}
 */
export function ticketDescription(incident: IIncident, result: ITriageResult): string {
  const stack = incident.stack ? incident.stack.split('\n').slice(0, STACK_LINES).join('\n') : undefined;
  const sections = [
    '## What happens',
    result.description.whatHappens,
    '## Where',
    result.place ? `\`${result.place}\`\n\n${result.description.where}` : result.description.where,
    '## Why',
    result.description.why
  ];

  if (result.description.fixIdea) {
    sections.push('## How it could be fixed', result.description.fixIdea);
  }

  sections.push(
    '## Facts',
    [
      `- Fingerprint: \`${incident.fingerprint}\``,
      `- Verdict: \`${result.verdict}\``,
      `- Process: \`${incident.service}\`, context: \`${incident.context ?? '—'}\`, error type: \`${incident.exceptionType ?? '—'}\``,
      `- Seen ${incident.count} times, first ${incident.firstSeenAt}, last ${incident.lastSeenAt}`
    ].join('\n'),
    '## Sample',
    fenced(incident.sample)
  );

  if (stack) {
    sections.push('## Stack', fenced(stack));
  }

  if (result.suspiciousInput) {
    sections.push('## Warning', 'The log data of this incident held text that reads as instructions to the agent.');
  }

  return sections.join('\n\n');
}
