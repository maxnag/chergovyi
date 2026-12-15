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
  let configService: ReturnType<typeof createMock<ConfigService>>;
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

    configService = createMock<ConfigService>();
    configService.get.mockImplementation(
      configByKey({
        COMMAND_TIMEOUT_MS: 1000,
        FIX_CHECK_TIMEOUT_MS: 5000,
        CHERGOVYI_WORKTREES_DIR: worktreesDir,
        FIX_COMMIT_NAME: 'Chergovyi'
      })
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

  describe('commit by the watcher', () => {
    beforeEach(() => {
      configService.get.mockImplementation(
        configByKey({
          COMMAND_TIMEOUT_MS: 1000,
          FIX_CHECK_TIMEOUT_MS: 5000,
          FIX_COMMIT_NAME: 'Chergovyi',
          FIX_COMMIT_EMAIL: 'oncall@example.org'
        })
      );
    });

    it('should make the watcher the author and the committer, without a signature, by options of the command', async () => {
      await subjectUnderTest.commit('/w', ['src/a.ts'], ['fix: a']);

      expect(commands()[1]).toBe('-c user.name=Chergovyi -c user.email=oncall@example.org -c commit.gpgsign=false commit -m fix: a');
    });

    it('should change no variable the hooks of the target see', async () => {
      await subjectUnderTest.commit('/w', ['src/a.ts'], ['fix: a']);

      const env = vi.mocked(runCommand).mock.calls[1]?.[0].env ?? {};

      expect(Object.keys(env).filter(name => name.startsWith('GIT_AUTHOR') || name.startsWith('GIT_COMMITTER'))).toEqual([]);
    });

    it('should name the commit, not an option, when a hook refuses it', async () => {
      vi.mocked(runCommand).mockImplementation(async request => Promise.resolve(request.argv.includes('commit') ? git(1) : git(0)));

      await expect(subjectUnderTest.commit('/w', ['src/a.ts'], ['fix: a'])).rejects.toThrow('git commit ended with code 1');
    });

    it('should leave the machine its own author without FIX_COMMIT_EMAIL', async () => {
      configService.get.mockImplementation(
        configByKey({ COMMAND_TIMEOUT_MS: 1000, FIX_CHECK_TIMEOUT_MS: 5000, FIX_COMMIT_NAME: 'Chergovyi' })
      );

      await subjectUnderTest.commit('/w', ['src/a.ts'], ['fix: a']);

      expect(commands()[1]).toBe('commit -m fix: a');
    });
  });

  describe('hasBranch', () => {
    it('should tell whether the repository has a local branch', async () => {
      takenBranches.add('fix/shop-12-a');

      expect(await subjectUnderTest.hasBranch(target, 'fix/shop-12-a')).toBe(true);
      expect(await subjectUnderTest.hasBranch(target, 'fix/shop-13-b')).toBe(false);
      expect(commands()[0]).toBe('rev-parse --verify --quiet refs/heads/fix/shop-12-a');
    });
  });

  describe('findOrigin', () => {
    it('should give the address of origin without the line break', async () => {
      vi.mocked(runCommand).mockResolvedValue(git(0, 'git@github.com:acme/shop.git\n'));

      expect(await subjectUnderTest.findOrigin(target)).toBe('git@github.com:acme/shop.git');
      expect(commands()).toEqual(['remote get-url origin']);
    });

    it('should fail when the repository has no origin', async () => {
      vi.mocked(runCommand).mockResolvedValue(git(2));

      await expect(subjectUnderTest.findOrigin(target)).rejects.toThrow('git remote ended with code 2');
    });
  });

  describe('findSubject', () => {
    it('should give the subject of the last commit of the branch', async () => {
      vi.mocked(runCommand).mockResolvedValue(git(0, 'fix(order): keep the total\n'));

      expect(await subjectUnderTest.findSubject(target, 'fix/shop-12-a')).toBe('fix(order): keep the total');
      expect(commands()).toEqual(['log -1 --format=%s refs/heads/fix/shop-12-a']);
    });
  });

  describe('diffAgainstBase', () => {
    it('should fetch the base over the SSH agent, then give the diff without context and the changed files', async () => {
      vi.stubEnv('SSH_AUTH_SOCK', '/home/owner/.ssh/agent.sock');
      vi.mocked(runCommand).mockImplementation(async request => {
        const args = request.argv.slice(1);

        if (args.includes('--name-only')) {
          return Promise.resolve(git(0, 'src/a.ts\0src/a b.ts\0'));
        }

        return Promise.resolve(args[0] === 'diff' ? git(0, '+added\n') : git(0));
      });

      expect(await subjectUnderTest.diffAgainstBase(target, 'fix/shop-12-a')).toEqual({
        diff: '+added\n',
        files: ['src/a.ts', 'src/a b.ts']
      });
      expect(commands()).toEqual([
        'fetch origin main',
        'diff --unified=0 --no-color --no-ext-diff --no-textconv origin/main...refs/heads/fix/shop-12-a',
        'diff --name-only -z origin/main...refs/heads/fix/shop-12-a'
      ]);
      expect(vi.mocked(runCommand).mock.calls[0]?.[0].env?.SSH_AUTH_SOCK).toBe('/home/owner/.ssh/agent.sock');
      expect(vi.mocked(runCommand).mock.calls[1]?.[0].env).not.toHaveProperty('SSH_AUTH_SOCK');
    });
  });

  describe('push', () => {
    it('should push the branch to the same name with an explicit refspec, the hooks on and the SSH agent', async () => {
      vi.stubEnv('SSH_AUTH_SOCK', '/home/owner/.ssh/agent.sock');
      vi.stubEnv('GITHUB_TOKEN', 'fake-github');

      await subjectUnderTest.push(target, 'fix/shop-12-a');

      const request = vi.mocked(runCommand).mock.calls[0]?.[0];

      expect(commands()).toEqual(['push origin refs/heads/fix/shop-12-a:refs/heads/fix/shop-12-a']);
      expect(request?.timeoutMs).toBe(5000);
      expect(request?.env?.SSH_AUTH_SOCK).toBe('/home/owner/.ssh/agent.sock');
      expect(request?.env?.GIT_TERMINAL_PROMPT).toBe('0');
      expect(request?.env).not.toHaveProperty('GITHUB_TOKEN');
    });

    it('should refuse a branch that is not of a fix or has unusual characters, without running git', async () => {
      await expect(subjectUnderTest.push(target, 'main')).rejects.toThrow('main is not a branch of a fix');
      await expect(subjectUnderTest.push(target, 'fix/a b')).rejects.toThrow('fix/a b is not a branch of a fix');
      await expect(subjectUnderTest.push(target, 'fix/a:main')).rejects.toThrow('fix/a:main is not a branch of a fix');
      expect(runCommand).not.toHaveBeenCalled();
    });

    it('should fail when a hook or the remote refuses the push', async () => {
      vi.mocked(runCommand).mockResolvedValue(git(1));

      await expect(subjectUnderTest.push(target, 'fix/shop-12-a')).rejects.toThrow('git push ended with code 1: fatal: refused');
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
