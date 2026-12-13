import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import { fixSettingsSchema } from '../../targets/schemas/fix-settings.schema.js';
import { ChecksRunner } from './checks.runner.js';

vi.mock('../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));

/**
 * Worktree of a fictional fix
 *
 * @type {string}
 */
const WORKTREE = '/home/owner/.chergovyi/worktrees/shop/fix-shop-12';

/**
 * Fix settings of a fictional target
 */
const SETTINGS = fixSettingsSchema.parse({
  editablePaths: ['src/**'],
  install: [
    ['tool', 'install'],
    ['tool', 'build']
  ],
  checks: [
    ['tool', 'lint'],
    ['tool', 'test']
  ],
  testPaths: ['**/*.spec.ts'],
  testCommand: ['tool', 'test', '--run', '{files}']
});

describe('ChecksRunner (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: ChecksRunner;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    vi.mocked(runCommand).mockReset();
    vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: '', stderr: '', timedOut: false });

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ FIX_CHECK_TIMEOUT_MS: 600_000 }));
    moduleFixture = await Test.createTestingModule({
      providers: [ChecksRunner, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(ChecksRunner);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should run every install command in order, in the worktree, with the timeout and the signal', async () => {
    expect(await subjectUnderTest.install(SETTINGS, WORKTREE, signal)).toEqual({ ok: true });
    expect(vi.mocked(runCommand).mock.calls.map(([request]) => request.argv)).toEqual([
      ['tool', 'install'],
      ['tool', 'build']
    ]);
    expect(vi.mocked(runCommand).mock.calls[0]?.[0]).toMatchObject({ cwd: WORKTREE, timeoutMs: 600_000, signal });
  });

  it('should stop at the first check that fails and give its command and output', async () => {
    vi.mocked(runCommand).mockResolvedValueOnce({ code: 1, stdout: 'lint says no', stderr: '', timedOut: false });

    expect(await subjectUnderTest.runChecks(SETTINGS, WORKTREE, signal)).toEqual({ ok: false, command: 'tool lint', tail: 'lint says no' });
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  it('should give paths relative to the repository instead of the worktree of the machine', async () => {
    vi.mocked(runCommand).mockResolvedValueOnce({
      code: 1,
      stdout: `${WORKTREE}/src/a.ts\n  3:1  error  bad`,
      stderr: '',
      timedOut: false
    });

    const { tail } = await subjectUnderTest.runChecks(SETTINGS, WORKTREE, signal);

    expect(tail).toBe('src/a.ts\n  3:1  error  bad');
  });

  it('should keep the end of a long output from a whole line', async () => {
    const lines = Array.from({ length: 200 }, (_, index) => `line ${index} ${'x'.repeat(20)}`);

    vi.mocked(runCommand).mockResolvedValueOnce({ code: 1, stdout: lines.join('\n'), stderr: '', timedOut: false });

    const { tail = '' } = await subjectUnderTest.runChecks(SETTINGS, WORKTREE, signal);

    expect(tail.length).toBeLessThanOrEqual(3000);
    expect(tail.split('\n')[0]).toMatch(/^line \d+ x{20}$/);
    expect(tail.endsWith(lines.at(-1) ?? '')).toBe(true);
  });

  it('should say a check passed its timeout and report an abort apart', async () => {
    vi.mocked(runCommand).mockResolvedValueOnce({ code: null, stdout: 'slow', stderr: '', timedOut: true });
    expect((await subjectUnderTest.runChecks(SETTINGS, WORKTREE, signal)).tail).toBe('slow\n(stopped by FIX_CHECK_TIMEOUT_MS)');

    vi.mocked(runCommand).mockResolvedValueOnce({ code: null, stdout: '', stderr: '', timedOut: false, aborted: true });
    expect(await subjectUnderTest.runChecks(SETTINGS, WORKTREE, signal)).toEqual({ ok: false, command: 'tool lint', aborted: true });
  });

  it('should mask secrets in the output', async () => {
    vi.mocked(runCommand).mockResolvedValueOnce({ code: 1, stdout: 'token=fake-value failed', stderr: '', timedOut: false });

    expect((await subjectUnderTest.runChecks(SETTINGS, WORKTREE, signal)).tail).toBe('token=[secret] failed');
  });

  it('should run the tests of the given spec files in place of {files}', async () => {
    await subjectUnderTest.runTests(SETTINGS, WORKTREE, ['src/a.spec.ts', 'src/b.spec.ts'], signal);

    expect(vi.mocked(runCommand).mock.calls[0]?.[0].argv).toEqual(['tool', 'test', '--run', 'src/a.spec.ts', 'src/b.spec.ts']);
  });

  it('should give the commands of the target no token of the watcher', async () => {
    vi.stubEnv('YOUTRACK_TOKEN', 'fake-youtrack');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'fake-bot');

    await subjectUnderTest.runChecks(SETTINGS, WORKTREE, signal);

    expect(vi.mocked(runCommand).mock.calls[0]?.[0].env).not.toHaveProperty('YOUTRACK_TOKEN');
    expect(vi.mocked(runCommand).mock.calls[0]?.[0].env).not.toHaveProperty('TELEGRAM_BOT_TOKEN');
  });
});
