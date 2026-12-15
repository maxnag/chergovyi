import { createHash } from 'node:crypto';

import type { ILogEntry } from '../interfaces/log-entry.interface.js';
import type { ILokiStreams } from '../schemas/loki-streams.schema.js';

/**
 * Digits of a nanosecond time below a millisecond
 *
 * @type {number}
 */
const NS_DIGITS_PER_MS = 6;

/**
 * Field names of a stream, first match wins: loggers name the error fields in two ways
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const FIELDS = {
  service: ['service_name'],
  severity: ['severity_text', 'detected_level', 'level'],
  context: ['context'],
  requestId: ['request_id'],
  exceptionType: ['exception_type', 'err_type', 'err_name'],
  stack: ['exception_stacktrace', 'err_stack'],
  version: ['service_version']
} as const;

/**
 * The first present field of a stream
 *
 * @param {Readonly<Record<string, string>>} stream
 * @param {readonly string[]} names
 *
 * @returns {string | undefined}
 */
function pick(stream: Readonly<Record<string, string>>, names: readonly string[]): string | undefined {
  return names.map(name => stream[name]).find(value => value !== undefined && value !== '');
}

/**
 * Order of two lines by their time
 *
 * @param {ILogEntry} left
 * @param {ILogEntry} right
 *
 * @returns {number}
 */
function byTime(left: ILogEntry, right: ILogEntry): number {
  if (left.timestampNs === right.timestampNs) {
    return 0;
  }

  return left.timestampNs < right.timestampNs ? -1 : 1;
}

/**
 * Error lines of a Loki answer, oldest first
 *
 * @param {ILokiStreams} answer
 *
 * @returns {ILogEntry[]}
 */
export function toLogEntries(answer: ILokiStreams): ILogEntry[] {
  return answer.data.result
    .flatMap(({ stream, values }) =>
      values.map(([timestamp, message]): ILogEntry => {
        const service = pick(stream, FIELDS.service) ?? 'unknown';
        const hash = createHash('sha1')
          .update(`${service}\n${pick(stream, FIELDS.context) ?? ''}\n${message}`)
          .digest('hex');

        return {
          timestampNs: BigInt(timestamp),
          timestampMs: +timestamp.slice(0, -NS_DIGITS_PER_MS),
          key: `${timestamp}:${hash.slice(0, 16)}`,
          service,
          severity: pick(stream, FIELDS.severity) ?? 'error',
          context: pick(stream, FIELDS.context),
          requestId: pick(stream, FIELDS.requestId),
          message,
          exceptionType: pick(stream, FIELDS.exceptionType),
          stack: pick(stream, FIELDS.stack),
          version: pick(stream, FIELDS.version)
        };
      })
    )
    .sort(byTime);
}

/**
 * LogQL of the error lines of a selector
 *
 * @param {string} selector Stream selector of the target, `{service_name=~"api|web"}`
 * @param {readonly string[]} levels
 *
 * @returns {string}
 */
export function errorQuery(selector: string, levels: readonly string[]): string {
  const alternatives = levels.map(level => level.replace(/[\\.^$|?*+()[\]{}]/g, '\\\\$&')).join('|');

  return `${selector} | severity_text=~"${alternatives}"`;
}
