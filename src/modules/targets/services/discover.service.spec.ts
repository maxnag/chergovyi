import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import type { IAddress } from '../schemas/address.schema.js';
import { DiscoverService } from './discover.service.js';

vi.mock('../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));

/**
 * An address found by a command of the target
 *
 * @type {IAddress}
 */
const COMMAND_ADDRESS: IAddress = { command: ['tool', 'port'], pattern: '^(\\S+:\\d+)$', scheme: 'http' };

describe('DiscoverService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: DiscoverService;

  beforeEach(async () => {
    vi.mocked(runCommand).mockReset();

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ DISCOVERY_TTL_MS: 60_000, COMMAND_TIMEOUT_MS: 1000 }));
    moduleFixture = await Test.createTestingModule({
      providers: [DiscoverService, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(DiscoverService);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should give a URL as it is, without the trailing slash', async () => {
    expect(await subjectUnderTest.resolve({ url: 'http://127.0.0.1:3100/' }, '/repo')).toBe('http://127.0.0.1:3100');
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('should read host:port from the output of the command', async () => {
    vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: 'noise\n127.0.0.1:43100\n', stderr: '', timedOut: false });

    expect(await subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo')).toBe('http://127.0.0.1:43100');
    expect(runCommand).toHaveBeenCalledWith({ argv: ['tool', 'port'], cwd: '/repo', timeoutMs: 1000 });
  });

  it('should keep a found address for DISCOVERY_TTL_MS and ask again after it', async () => {
    vi.useFakeTimers();
    vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: '127.0.0.1:43100', stderr: '', timedOut: false });

    await subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo');
    vi.advanceTimersByTime(59_999);
    await subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo');

    expect(runCommand).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo');

    expect(runCommand).toHaveBeenCalledTimes(2);
  });

  it('should ask again after forget', async () => {
    vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: '127.0.0.1:43100', stderr: '', timedOut: false });

    await subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo');
    subjectUnderTest.forget(COMMAND_ADDRESS, '/repo');
    await subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo');

    expect(runCommand).toHaveBeenCalledTimes(2);
  });

  it('should fail when the command fails or times out', async () => {
    vi.mocked(runCommand).mockResolvedValueOnce({ code: 2, stdout: '', stderr: 'no', timedOut: false });
    await expect(subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo')).rejects.toThrow('`tool port` ended with code 2');

    vi.mocked(runCommand).mockResolvedValueOnce({ code: null, stdout: '', stderr: '', timedOut: true });
    await expect(subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo')).rejects.toThrow('`tool port` ended with a timeout');
  });

  it('should fail when the output holds no address', async () => {
    vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: 'api: not running\n\n  web: not running\n', stderr: '', timedOut: false });

    await expect(subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo')).rejects.toThrow(
      /^`tool port` gave no address: api: not running \| web: not running$/
    );
  });

  it('should say so when the command printed nothing', async () => {
    vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: '\n', stderr: '', timedOut: false });

    await expect(subjectUnderTest.resolve(COMMAND_ADDRESS, '/repo')).rejects.toThrow('`tool port` gave no address: it printed nothing');
  });
});
