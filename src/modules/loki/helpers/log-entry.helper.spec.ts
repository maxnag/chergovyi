import { describe, expect, it } from 'vitest';

import { errorQuery, toLogEntries } from './log-entry.helper.js';

describe('toLogEntries', () => {
  it('should read the fields of a stream and sort the lines by time', () => {
    const entries = toLogEntries({
      status: 'success',
      data: {
        resultType: 'streams',
        result: [
          {
            stream: {
              service_name: 'api',
              severity_text: 'error',
              context: 'OrderService',
              request_id: 'r-1',
              exception_type: 'TypeError',
              exception_stacktrace: 'stack'
            },
            values: [['1767261600000000002', 'second']]
          },
          {
            stream: { service_name: 'web', detected_level: 'fatal', err_name: 'RangeError', err_stack: 'err stack' },
            values: [['1767261600000000001', 'first']]
          }
        ]
      }
    });

    expect(entries.map(entry => entry.message)).toEqual(['first', 'second']);
    expect(entries[1]).toMatchObject({
      timestampNs: 1767261600000000002n,
      timestampMs: 1767261600000,
      service: 'api',
      severity: 'error',
      context: 'OrderService',
      requestId: 'r-1',
      exceptionType: 'TypeError',
      stack: 'stack'
    });
    expect(entries[0]).toMatchObject({
      service: 'web',
      severity: 'fatal',
      exceptionType: 'RangeError',
      stack: 'err stack',
      context: undefined
    });
  });

  it('should fall back to an unknown service and the error level, and skip empty fields', () => {
    const [entry] = toLogEntries({
      status: 'success',
      data: { resultType: 'streams', result: [{ stream: { exception_type: '', err_type: 'Error' }, values: [['1000000', 'line']] }] }
    });

    expect(entry).toMatchObject({ service: 'unknown', severity: 'error', exceptionType: 'Error' });
  });

  it('should read the version of the build from service_version, and none without it', () => {
    const entries = toLogEntries({
      status: 'success',
      data: {
        resultType: 'streams',
        result: [
          { stream: { service_name: 'api', service_version: '0.42.2' }, values: [['1000000', 'with']] },
          { stream: { service_name: 'api', service_version: '' }, values: [['2000000', 'without']] }
        ]
      }
    });

    expect(entries.map(entry => entry.version)).toEqual(['0.42.2', undefined]);
  });

  it('should key a line by its time and text', () => {
    const answer = (message: string): ReturnType<typeof toLogEntries> =>
      toLogEntries({
        status: 'success',
        data: { resultType: 'streams', result: [{ stream: { service_name: 'api' }, values: [['5000000', message]] }] }
      });

    expect(answer('a')[0]?.key).toMatch(/^5000000:[0-9a-f]{16}$/);
    expect(answer('a')[0]?.key).toBe(answer('a')[0]?.key);
    expect(answer('a')[0]?.key).not.toBe(answer('b')[0]?.key);
  });
});

describe('errorQuery', () => {
  it('should filter the selector by the levels', () => {
    expect(errorQuery('{service_name="api"}', ['error', 'fatal'])).toBe('{service_name="api"} | severity_text=~"error|fatal"');
  });

  it('should escape the characters of a regular expression in a level', () => {
    expect(errorQuery('{a="b"}', ['err.or'])).toBe('{a="b"} | severity_text=~"err\\\\.or"');
  });
});
