import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { LokiClient } from './loki.client.js';

describe('LokiClient (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: LokiClient;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(async () => {
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ HTTP_TIMEOUT_MS: 5000 }));
    moduleFixture = await Test.createTestingModule({
      providers: [LokiClient, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(LokiClient);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('isReady', () => {
    it('should follow the answer of /ready', async () => {
      fetchMock.mockResolvedValueOnce(new Response('ready')).mockResolvedValueOnce(new Response('not', { status: 503 }));

      expect(await subjectUnderTest.isReady('http://127.0.0.1:3100')).toBe(true);
      expect(await subjectUnderTest.isReady('http://127.0.0.1:3100')).toBe(false);
      expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:3100/ready');
    });

    it('should be false when nothing answers', async () => {
      fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));

      expect(await subjectUnderTest.isReady('http://127.0.0.1:3100')).toBe(false);
    });
  });

  describe('findAll', () => {
    it('should ask query_range forward for the window and give the lines', async () => {
      fetchMock.mockResolvedValue(
        Response.json({
          status: 'success',
          data: { resultType: 'streams', result: [{ stream: { service_name: 'api' }, values: [['2000000', 'boom']] }] }
        })
      );

      const entries = await subjectUnderTest.findAll('http://127.0.0.1:3100', '{a="b"}', 1000n, 3000n);
      const requested = fetchMock.mock.calls[0]?.[0];
      const url = new URL(typeof requested === 'string' ? requested : 'about:blank');

      expect(url.pathname).toBe('/loki/api/v1/query_range');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        query: '{a="b"}',
        start: '1000',
        end: '3000',
        limit: '1000',
        direction: 'forward'
      });
      expect(entries.map(entry => entry.message)).toEqual(['boom']);
    });

    it('should fail on an error of Loki, quoting its answer', async () => {
      fetchMock.mockResolvedValue(new Response('parse error at line 1', { status: 400 }));

      await expect(subjectUnderTest.findAll('http://127.0.0.1:3100', '{', 1n, 2n)).rejects.toThrow(
        'Loki answered 400: parse error at line 1'
      );
    });

    it('should fail on an answer of another shape', async () => {
      fetchMock.mockResolvedValue(Response.json({ status: 'success', data: { resultType: 'matrix', result: [] } }));

      await expect(subjectUnderTest.findAll('http://127.0.0.1:3100', '{a="b"}', 1n, 2n)).rejects.toThrow();
    });
  });
});
