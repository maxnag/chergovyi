import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import type { ICommandResult } from '../../../common/interfaces/command.interface.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { PartChecker } from './part.checker.js';

vi.mock('../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));

/**
 * Outcome of a program that ended by itself
 *
 * @param {string} stdout
 * @param {number} code
 *
 * @returns {ICommandResult}
 */
function outcome(stdout: string, code = 0): ICommandResult {
  return { code, stdout, stderr: '', timedOut: false };
}

/**
 * Answer the two commands of Docker Compose
 *
 * @param {string} services Output of `config --services`
 * @param {string} containers Output of `ps`
 *
 * @returns {void}
 */
function mockCompose(services: string, containers: string): void {
  vi.mocked(runCommand).mockImplementation(async ({ argv }) => Promise.resolve(outcome(argv.includes('config') ? services : containers)));
}

describe('PartChecker (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: PartChecker;

  /**
   * The fictional target with parts to watch
   *
   * @param {Partial<ITarget>} changes
   *
   * @returns {ITarget}
   */
  const target = (changes: Partial<ITarget>): ITarget => ({ ...targetFixture(), ...changes });

  beforeEach(async () => {
    vi.mocked(runCommand).mockReset();

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ COMMAND_TIMEOUT_MS: 1000 }));
    moduleFixture = await Test.createTestingModule({
      providers: [PartChecker, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(PartChecker);
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should run nothing for a target that names no parts', async () => {
    expect(await subjectUnderTest.check(target({}))).toEqual([]);
    expect(runCommand).not.toHaveBeenCalled();
  });

  describe('services of Docker Compose', () => {
    it('should call a missing, a restarting and an unhealthy service down', async () => {
      mockCompose('db\nqueue\ncache\nmail\n', 'db|running|healthy\ncache|running|unhealthy\nmail|restarting|\n');

      expect(await subjectUnderTest.check(target({ compose: { exclude: [] } }))).toEqual([
        { name: 'docker compose', up: true },
        { name: 'db', up: true },
        { name: 'queue', up: false },
        { name: 'cache', up: false },
        { name: 'mail', up: false }
      ]);
    });

    it('should call a service down when one of its containers is unhealthy', async () => {
      mockCompose('api\n', 'api|running|healthy\napi|running|unhealthy\n');

      expect(await subjectUnderTest.check(target({ compose: { exclude: [] } }))).toContainEqual({ name: 'api', up: false });
    });

    it('should leave out the excluded services', async () => {
      mockCompose('db\nmigrations\n', 'db|running|\n');

      expect(await subjectUnderTest.check(target({ compose: { exclude: ['migrations'] } }))).toEqual([
        { name: 'docker compose', up: true },
        { name: 'db', up: true }
      ]);
    });

    it('should tell only about Docker Compose when it does not answer', async () => {
      vi.mocked(runCommand).mockImplementation(async ({ argv }) =>
        Promise.resolve(argv.includes('config') ? outcome('db\n') : outcome('', 1))
      );

      expect(await subjectUnderTest.check(target({ compose: { exclude: [] } }))).toEqual([{ name: 'docker compose', up: false }]);
    });
  });

  describe('parts checked by a command', () => {
    it('should match the output line by line and run a shared command once', async () => {
      vi.mocked(runCommand).mockResolvedValue(outcome('api: running\nweb: stopped\n'));

      const command = ['tool', 'status'];
      const parts = [
        { name: 'api', command, pattern: '^api: running$' },
        { name: 'web', command, pattern: '^web: running$' }
      ];

      expect(await subjectUnderTest.check(target({ parts }))).toEqual([
        { name: 'api', up: true },
        { name: 'web', up: false }
      ]);
      expect(runCommand).toHaveBeenCalledTimes(1);
    });

    it('should call a part down when its command fails or cannot start', async () => {
      vi.mocked(runCommand).mockResolvedValueOnce(outcome('web: running', 1)).mockRejectedValueOnce(new Error('tool could not start'));

      const parts = [
        { name: 'web', command: ['tool', 'a'], pattern: 'running' },
        { name: 'worker', command: ['tool', 'b'], pattern: 'running' }
      ];

      expect(await subjectUnderTest.check(target({ parts }))).toEqual([
        { name: 'web', up: false },
        { name: 'worker', up: false }
      ]);
    });
  });
});
