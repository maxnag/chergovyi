import type { Params } from 'nestjs-pino';
import { destination as pinoDestination } from 'pino';

import { LogLevelEnum } from '../enums/log-level.enum.js';

/**
 * Paths of fields the logger never writes
 *
 * @type {readonly string[]}
 */
const REDACT_PATHS: readonly string[] = ['token', 'authorization', '*.token', '*.authorization', '*.headers.authorization'];

/**
 * Key of the message in a line
 *
 * @type {string}
 */
const MESSAGE_KEY = 'message';

/**
 * File descriptor of stderr — a command keeps stdout for its result
 *
 * @type {number}
 */
const STDERR_FD = 2;

/**
 * File descriptor of stdout
 *
 * @type {number}
 */
const STDOUT_FD = 1;

/**
 * Settings of the logger: JSON lines with the level as a word; readable lines only in development
 *
 * @param {LogLevelEnum} level
 * @param {boolean} pretty
 * @param {boolean} toStderr A command writes its log to stderr
 *
 * @returns {Params}
 */
export function loggerParams(level: LogLevelEnum, pretty: boolean, toStderr = false): Params {
  const fd = toStderr ? STDERR_FD : STDOUT_FD;
  const common = { level, messageKey: MESSAGE_KEY, redact: [...REDACT_PATHS], autoLogging: false };

  if (pretty) {
    return {
      pinoHttp: {
        ...common,
        transport: { target: 'pino-pretty', options: { destination: fd, messageKey: MESSAGE_KEY, singleLine: true } }
      }
    };
  }

  return { pinoHttp: [{ ...common, formatters: { level: (label: string) => ({ level: label }) } }, pinoDestination(fd)] };
}
