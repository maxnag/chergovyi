import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { type ITarget, targetSchema } from '../../targets/schemas/target.schema.js';
import { DiscoverService } from '../../targets/services/discover.service.js';
import { HealthChecker } from './health.checker.js';

describe('HealthChecker (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: HealthChecker;
  let discoverService: DeepMocked<DiscoverService>;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let target: ITarget;

  beforeEach(async () => {
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    target = targetSchema.parse({
      name: 'shop',
      repositoryPath: '/srv/shop',
      loki: { address: { url: 'http://127.0.0.1:3100' }, selector: '{service_name="api"}' },
      health: { address: { url: 'http://127.0.0.1:3000' } },
      youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3' } }
    });
    discoverService = createMock<DiscoverService>();
    discoverService.resolve.mockResolvedValue('http://127.0.0.1:3000');

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ HTTP_TIMEOUT_MS: 5000 }));
    moduleFixture = await Test.createTestingModule({
      providers: [
        HealthChecker,
        { provide: DiscoverService, useValue: discoverService },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(HealthChecker);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should be ok when the health path answers 2xx', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));

    expect(await subjectUnderTest.check(target)).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:3000/health');
  });

  it('should fail and forget the address when the path answers an error', async () => {
    fetchMock.mockResolvedValue(new Response('down', { status: 503 }));

    expect(await subjectUnderTest.check(target)).toEqual({ ok: false, problem: '/health answered 503' });
    expect(discoverService.forget).toHaveBeenCalledWith(target.health.address, '/srv/shop');
  });

  it('should name the parts of the answer, whatever its status', async () => {
    const checks = { db: 'up', cache: 'down' };
    const parts = [
      { name: 'db', up: true },
      { name: 'cache', up: false }
    ];

    fetchMock.mockResolvedValueOnce(Response.json({ checks }, { status: 503 }));
    fetchMock.mockResolvedValueOnce(Response.json({ checks }));

    expect(await subjectUnderTest.check(target)).toEqual({ ok: false, problem: '/health answered 503', parts });
    expect(await subjectUnderTest.check(target)).toEqual({ ok: true, parts });
  });

  it('should fail and forget the address when nothing answers', async () => {
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));

    expect(await subjectUnderTest.check(target)).toEqual({ ok: false, problem: '/health did not answer: connect ECONNREFUSED' });
    expect(discoverService.forget).toHaveBeenCalled();
  });

  it('should fail when the address is not found', async () => {
    discoverService.resolve.mockRejectedValue(new Error('`tool status` ended with code 1'));

    expect(await subjectUnderTest.check(target)).toEqual({ ok: false, problem: 'address not found: `tool status` ended with code 1' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
