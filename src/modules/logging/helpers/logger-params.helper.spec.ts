import { describe, expect, it } from 'vitest';

import { LogLevelEnum } from '../enums/log-level.enum.js';
import { loggerParams } from './logger-params.helper.js';

describe('loggerParams', () => {
  it('should write JSON with the level as a word and redact tokens', () => {
    const { pinoHttp } = loggerParams(LogLevelEnum.INFO, false);
    const [options] = pinoHttp as [Record<string, unknown>, unknown];
    const formatters = options.formatters as { level: (label: string) => unknown };

    expect(options).toMatchObject({ level: 'info', messageKey: 'message', autoLogging: false });
    expect(options.redact).toEqual(expect.arrayContaining(['token', 'authorization', '*.headers.authorization']));
    expect(formatters.level('warn')).toEqual({ level: 'warn' });
  });

  it('should write readable lines through pino-pretty', () => {
    const { pinoHttp } = loggerParams(LogLevelEnum.DEBUG, true);

    expect(pinoHttp).toMatchObject({
      level: 'debug',
      transport: { target: 'pino-pretty', options: { destination: 1, messageKey: 'message', singleLine: true } }
    });
  });

  it('should write to stderr when asked', () => {
    expect(loggerParams(LogLevelEnum.INFO, true, true).pinoHttp).toMatchObject({ transport: { options: { destination: 2 } } });
  });
});
