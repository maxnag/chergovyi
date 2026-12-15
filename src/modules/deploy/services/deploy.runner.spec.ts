import { setTimeout as sleep } from 'node:timers/promises';

import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deployTargetFixture } from '../../../../test/fixtures/deploy-target.fixture.js';
import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import type { ICommandResult } from '../../../common/interfaces/command.interface.js';
import { HealthChecker } from '../../health/services/health.checker.js';
import { DeployRunner } from './deploy.runner.js';
import { ProjectCopyService } from './project-copy.service.js';

vi.mock('../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => Promise.resolve()) }));

/**
 * The commit of the deployed tag
 *
 * @type {string}
 */
const COMMIT = 'b'.repeat(40);

/**
 * A result of a command
 *
 * @param {number | null} code
 * @param {Partial<ICommandResult>} changes
 *
 * @returns {ICommandResult}
 */
function result(code: number | null, changes: Partial<ICommandResult> = {}): ICommandResult {
  return { code, stdout: '', stderr: '', timedOut: false, ...changes };
}

describe('DeployRunner (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: DeployRunner;
  let projectCopyService: DeepMocked<ProjectCopyService>;
  let healthChecker: DeepMocked<HealthChecker>;
  let steps: string[];
  let values: Record<string, unknown>;
  const target = deployTargetFixture();

  beforeEach(async () => {
    steps = [];
    vi.mocked(runCommand).mockReset();
    vi.mocked(runCommand).mockImplementation(async request => {
      steps.push(request.argv.join(' '));

      return Promise.resolve(result(0));
    });
    projectCopyService = createMock<ProjectCopyService>();
    projectCopyService.findCommit.mockResolvedValue(COMMIT);
    projectCopyService.switchDetached.mockImplementation(async (_target, commit) => {
      steps.push(`switch ${commit}`);

      return Promise.resolve();
    });
    healthChecker = createMock<HealthChecker>();
    healthChecker.check.mockResolvedValue({ ok: true });

    const configService = createMock<ConfigService>();

    values = { DEPLOY_COMMAND_TIMEOUT_MS: 900_000, DEPLOY_START_TIMEOUT_MS: 20 };
    vi.mocked(sleep).mockClear();
    configService.get.mockImplementation(key => configByKey(values)(key));
    moduleFixture = await Test.createTestingModule({
      providers: [
        DeployRunner,
        { provide: ProjectCopyService, useValue: projectCopyService },
        { provide: HealthChecker, useValue: healthChecker },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(DeployRunner);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should stop, switch HEAD to the commit of the tag, install, start, then pass health', async () => {
    expect(await subjectUnderTest.processVersion(target, 'v1.3.0')).toEqual({ ok: true });
    expect(projectCopyService.findCommit).toHaveBeenCalledWith(target, 'v1.3.0');
    expect(steps).toEqual(['./service stop', `switch ${COMMIT}`, 'tool install', './service start']);
  });

  it('should run the commands of the target in its folder, without a shell secret and within DEPLOY_COMMAND_TIMEOUT_MS', async () => {
    vi.stubEnv('YOUTRACK_TOKEN', 'fake-youtrack');

    await subjectUnderTest.processVersion(target, 'v1.3.0');

    for (const [request] of vi.mocked(runCommand).mock.calls) {
      expect(request).toMatchObject({ cwd: '/srv/shop', timeoutMs: 900_000 });
      expect(request.env).not.toHaveProperty('YOUTRACK_TOKEN');
    }
  });

  it('should touch nothing more when the stop fails', async () => {
    vi.mocked(runCommand).mockResolvedValueOnce(result(1, { stderr: 'service is busy' }));

    expect(await subjectUnderTest.processVersion(target, 'v1.3.0')).toEqual({ ok: false, problem: './service stop ended with code 1' });
    expect(projectCopyService.switchDetached).not.toHaveBeenCalled();
    expect(healthChecker.check).not.toHaveBeenCalled();
  });

  it('should not start after a failed install, and name a command stopped by its timeout', async () => {
    vi.mocked(runCommand)
      .mockResolvedValueOnce(result(0))
      .mockResolvedValueOnce(result(null, { timedOut: true }));

    expect(await subjectUnderTest.processVersion(target, 'v1.3.0')).toEqual({
      ok: false,
      problem: 'tool install ended with code null (stopped by DEPLOY_COMMAND_TIMEOUT_MS)'
    });
    expect(vi.mocked(runCommand)).toHaveBeenCalledTimes(2);
  });

  it('should log the end of a failed output from a whole line, without the path of the folder, masked', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const output = `${'noise\n'.repeat(200)}Error in /srv/shop/src/main.ts for olena@example.com`;

    vi.mocked(runCommand).mockResolvedValueOnce(result(1, { stdout: output }));

    await subjectUnderTest.processVersion(target, 'v1.3.0');

    const { tail } = warn.mock.calls[0]?.[0] as { tail: string };

    expect(tail.length).toBeLessThanOrEqual(500);
    expect(tail.startsWith('noise\n')).toBe(true);
    expect(tail).toContain('Error in src/main.ts');
    expect(tail).not.toContain('/srv/shop');
    expect(tail).not.toContain('olena@example.com');
    warn.mockRestore();
  });

  it('should fail with the health problem when health does not pass within DEPLOY_START_TIMEOUT_MS', async () => {
    healthChecker.check.mockResolvedValue({ ok: false, problem: '/health answered 503' });

    expect(await subjectUnderTest.processVersion(target, 'v1.3.0')).toEqual({
      ok: false,
      problem: 'no health within DEPLOY_START_TIMEOUT_MS: /health answered 503'
    });
  });

  it('should check health again every 5 seconds and pass when it comes up before the timeout', async () => {
    values.DEPLOY_START_TIMEOUT_MS = 300_000;
    healthChecker.check.mockResolvedValueOnce({ ok: false, problem: 'starting' }).mockResolvedValueOnce({ ok: true });

    expect(await subjectUnderTest.processVersion(target, 'v1.3.0')).toEqual({ ok: true });
    expect(healthChecker.check).toHaveBeenCalledTimes(2);
    expect(vi.mocked(sleep)).toHaveBeenCalledWith(5_000);
  });

  it('should fail with a masked message when git refuses the switch', async () => {
    projectCopyService.switchDetached.mockRejectedValue(new Error('git switch ended with code 1: refused for olena@example.com'));

    const outcome = await subjectUnderTest.processVersion(target, 'v1.3.0');

    expect(outcome.ok).toBe(false);
    expect(outcome.problem).toContain('git switch ended with code 1');
    expect(outcome.problem).not.toContain('olena@example.com');
  });

  it('should refuse a target without deploy settings', async () => {
    expect(await subjectUnderTest.processVersion(targetFixture(), 'v1.3.0')).toEqual({
      ok: false,
      problem: 'the target has no deploy settings'
    });
    expect(vi.mocked(runCommand)).not.toHaveBeenCalled();
  });
});
