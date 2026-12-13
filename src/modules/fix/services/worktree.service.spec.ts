import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import type { ICommandRequest, ICommandResult } from '../../../common/interfaces/command.interface.js';
import { WorktreeService } from './worktree.service.js';

vi.mock('../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));

/**
 * A result of git
 *
 * @param {number} code
 * @param {string} stdout
 *
 * @returns {ICommandResult}
 */
function git(code: number, stdout = ''): ICommandResult {
  return { code, stdout, stderr: code === 0 ? '' : 'fatal: refused', timedOut: false };
}

/**
 * The git commands run, without the program
 *
 * @returns {string[]}
 */
function commands(): string[] {
  return vi.mocked(runCommand).mock.calls.map(([request]) => request.argv.slice(1).join(' '));
}

describe('WorktreeService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: WorktreeService;
  let worktreesDir: string;
  let takenBranches: Set<string>;
  const target = targetFixture('/srv/shop', {
    youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
    fix: {
      editablePaths: ['src/**'],
      install: [['tool']],
      checks: [['tool']],
      testPaths: ['**/*.spec.ts'],
      testCommand: ['tool', '{files}']
    }
  });

  /**
   * A fictional repository of the target: answers git by its command
   *
   * @param {ICommandRequest} request
   *
   * @returns {Promise<ICommandResult>}
   */
  async function repository(request: ICommandRequest): Promise<ICommandResult> {
    const args = request.argv.slice(1);

    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      return Promise.resolve(git(takenBranches.has(args.at(-1)?.replace('refs/heads/', '') ?? '') ? 0 : 1));
    }

    return Promise.resolve(args[0] === 'rev-parse' ? git(0, 'abc123\n') : git(0));
  }

  beforeEach(async () => {
    worktreesDir = await temporaryFolder('worktrees');
    takenBranches = new Set();
    vi.mocked(runCommand).mockReset();
    vi.mocked(runCommand).mockImplementation(repository);

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(
      configByKey({ COMMAND_TIMEOUT_MS: 1000, FIX_CHECK_TIMEOUT_MS: 5000, CHERGOVYI_WORKTREES_DIR: worktreesDir })
    );
    moduleFixture = await Test.createTestingModule({
      providers: [WorktreeService, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(WorktreeService);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await moduleFixture.close();
    await rm(worktreesDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('create', () => {
    it('should fetch the base and add a worktree on a new branch that tracks nothing', async () => {
      const worktree = await subjectUnderTest.create(target, 'SHOP-12', 'Payment fails');
      const path = join(worktreesDir, 'shop', 'fix-shop-12-payment-fails');

      expect(worktree).toEqual({ path, branch: 'fix/shop-12-payment-fails', baseCommit: 'abc123' });
      expect(commands()).toContain('fetch origin main');
      expect(commands()).toContain(`worktree add --no-track -b fix/shop-12-payment-fails ${path} origin/main`);
    });

    it('should give only git fetch the SSH agent, and git never a prompt or a token', async () => {
      vi.stubEnv('SSH_AUTH_SOCK', '/home/owner/.ssh/agent.sock');
      vi.stubEnv('GITHUB_TOKEN', 'fake-github');

      await subjectUnderTest.create(target, 'SHOP-12', 'Payment fails');

      for (const [request] of vi.mocked(runCommand).mock.calls) {
        expect(request.env?.GIT_TERMINAL_PROMPT).toBe('0');
        expect(request.env).not.toHaveProperty('GITHUB_TOKEN');
        expect(Boolean(request.env?.SSH_AUTH_SOCK)).toBe(request.argv[1] === 'fetch');
      }
    });

    it('should take the next free name when the branch or the folder is taken', async () => {
      takenBranches.add('fix/shop-12-payment-fails');
      await mkdir(join(worktreesDir, 'shop', 'fix-shop-12-payment-fails-2'), { recursive: true });

      expect((await subjectUnderTest.create(target, 'SHOP-12', 'Payment fails')).branch).toBe('fix/shop-12-payment-fails-3');
    });

    it('should fail when git refuses, naming the command', async () => {
      vi.mocked(runCommand).mockImplementation(async request =>
        request.argv[1] === 'fetch' ? Promise.resolve(git(128)) : repository(request)
      );

      await expect(subjectUnderTest.create(target, 'SHOP-12', 'Payment fails')).rejects.toThrow(
        'git fetch ended with code 128: fatal: refused'
      );
    });
  });

  describe('findChangedFiles', () => {
    it('should read changed, new, removed and renamed files from the status', async () => {
      vi.mocked(runCommand).mockResolvedValue(git(0, ' M src/a.ts\0?? src/b.spec.ts\0 D src/c.ts\0R  src/new.ts\0src/old.ts\0'));

      expect(await subjectUnderTest.findChangedFiles('/w')).toEqual(['src/a.ts', 'src/b.spec.ts', 'src/c.ts', 'src/new.ts', 'src/old.ts']);
      expect(commands()).toEqual(['status --porcelain -z --untracked-files=all']);
    });
  });

  describe('findBaseContent', () => {
    it('should give the text at the last commit, or nothing for a new file', async () => {
      vi.mocked(runCommand).mockResolvedValueOnce(git(0, 'old text'));
      expect(await subjectUnderTest.findBaseContent('/w', 'src/a.ts')).toBe('old text');
      expect(commands()).toEqual(['show HEAD:src/a.ts']);

      vi.mocked(runCommand).mockResolvedValueOnce(git(128));
      expect(await subjectUnderTest.findBaseContent('/w', 'src/new.ts')).toBeUndefined();
    });
  });

  describe('commit', () => {
    it('should add the files and commit with the hooks of the target', async () => {
      expect(
        await subjectUnderTest.commit('/w', ['src/a.ts'], ['fix: a', '- one\n- two', 'Co-Authored-By: Claude <noreply@anthropic.com>'])
      ).toBe('abc123');
      expect(commands()).toEqual([
        'add -A -- src/a.ts',
        'commit -m fix: a -m - one\n- two -m Co-Authored-By: Claude <noreply@anthropic.com>',
        'rev-parse HEAD'
      ]);
      expect(commands().join(' ')).not.toContain('--no-verify');
      expect(vi.mocked(runCommand).mock.calls[1]?.[0].timeoutMs).toBe(5000);
    });

    it('should fail when a hook of the target refuses the commit', async () => {
      vi.mocked(runCommand).mockImplementation(async request => Promise.resolve(request.argv[1] === 'commit' ? git(1) : git(0)));

      await expect(subjectUnderTest.commit('/w', ['src/a.ts'], ['fix: a'])).rejects.toThrow('git commit ended with code 1');
    });
  });

  describe('countOpenBranches', () => {
    it('should count only the branches of fixes not merged into the base', async () => {
      vi.mocked(runCommand).mockResolvedValue(git(0, 'fix/shop-12-a\nfix/shop-13-b\n'));

      expect(await subjectUnderTest.countOpenBranches(target)).toBe(2);
      expect(commands()).toEqual(['for-each-ref --format=%(refname:short) --no-merged=origin/main refs/heads/fix/']);
    });
  });

  describe('isChangedLocally', () => {
    /**
     * A repository where the file exists in origin or not, and differs or not
     *
     * @param {boolean} inOrigin
     * @param {boolean} differs
     *
     * @returns {void}
     */
    function file(inOrigin: boolean, differs: boolean): void {
      vi.mocked(runCommand).mockImplementation(async request => {
        const args = request.argv.slice(1);

        if (args[0] === 'cat-file') {
          return Promise.resolve(git(inOrigin ? 0 : 128));
        }

        return Promise.resolve(git(args[0] === 'diff' && differs ? 1 : 0));
      });
    }

    it('should be false for a file the same as in origin', async () => {
      file(true, false);

      expect(await subjectUnderTest.isChangedLocally(target, 'src/a.ts')).toBe(false);
      expect(commands()).toEqual(['fetch origin main', 'cat-file -e origin/main:src/a.ts', 'diff --quiet origin/main -- src/a.ts']);
    });

    it('should be true for a file that differs or that origin does not have', async () => {
      file(true, true);
      expect(await subjectUnderTest.isChangedLocally(target, 'src/a.ts')).toBe(true);

      file(false, false);
      expect(await subjectUnderTest.isChangedLocally(target, 'src/new.ts')).toBe(true);
    });

    it('should compare with the last known base when the fetch fails', async () => {
      vi.mocked(runCommand).mockImplementation(async request => Promise.resolve(git(request.argv[1] === 'fetch' ? 128 : 0)));

      expect(await subjectUnderTest.isChangedLocally(target, 'src/a.ts')).toBe(false);
    });
  });
});
