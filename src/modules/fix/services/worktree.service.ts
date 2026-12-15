import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import { SSH_AGENT_VARIABLE, safeEnvironment } from '../../../common/helpers/safe-env.helper.js';
import type { ICommandResult } from '../../../common/interfaces/command.interface.js';
import type { IEnv } from '../../../config/env.schema.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { FIX_BRANCH_PREFIX, branchNameOf } from '../helpers/branch-name.helper.js';
import type { IWorktree } from '../interfaces/worktree.interface.js';

/**
 * Names tried for the branch of one fix: the name, then with `-2` … `-9`
 *
 * @type {number}
 */
const MAX_NAME_TRIES = 9;

/**
 * Characters of the output of a failed git command quoted in the error
 *
 * @type {number}
 */
const QUOTED_OUTPUT = 300;

/**
 * Status line of a renamed or copied file: its old path follows as the next entry
 *
 * @type {RegExp}
 */
const RENAMED_STATUS = /^[RC]/;

/**
 * Name of a branch git may push without surprise: letters, digits and `/._-`
 *
 * @type {RegExp}
 */
const SAFE_BRANCH = /^[\w./-]+$/;

/**
 * Worktrees and branches of fixes in the repository of a target. Branches and worktrees are made here and never
 * deleted: removing them is the owner's work
 */
@Injectable()
export class WorktreeService {
  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * A new worktree on a new branch from the latest `origin/<baseBranch>`; the branch tracks nothing
   *
   * @param {ITarget} target A target with `fix`
   * @param {string} ticketId
   * @param {string} summary Words for the name of the branch
   *
   * @throws {Error} When git fails or no free name is left
   *
   * @returns {Promise<IWorktree>}
   */
  async create(target: ITarget, ticketId: string, summary: string): Promise<IWorktree> {
    const baseBranch = target.fix?.baseBranch ?? 'main';
    const repository = target.repositoryPath;

    await this.git(repository, ['fetch', 'origin', baseBranch], [SSH_AGENT_VARIABLE]);

    const { branch, path } = await this.freeName(target, branchNameOf(ticketId, summary));

    await mkdir(join(path, '..'), { recursive: true });
    await this.git(repository, ['worktree', 'add', '--no-track', '-b', branch, path, `origin/${baseBranch}`]);

    const baseCommit = (await this.git(path, ['rev-parse', 'HEAD'])).stdout.trim();

    return { path, branch, baseCommit };
  }

  /**
   * Files changed, added or removed in a worktree against its last commit, relative to its root with `/`
   *
   * @param {string} worktree
   *
   * @throws {Error} When git fails
   *
   * @returns {Promise<string[]>}
   */
  async findChangedFiles(worktree: string): Promise<string[]> {
    const { stdout } = await this.git(worktree, ['status', '--porcelain', '-z', '--untracked-files=all']);
    const entries = stdout.split('\0').filter(Boolean);
    const files: string[] = [];

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index] ?? '';

      files.push(entry.slice(3));

      if (RENAMED_STATUS.test(entry)) {
        index += 1;
        files.push(entries[index] ?? '');
      }
    }

    return [...new Set(files.filter(Boolean))];
  }

  /**
   * Text of a file at the last commit of a worktree; nothing when the commit has no such file
   *
   * @param {string} worktree
   * @param {string} file Relative to the root, with `/`
   *
   * @returns {Promise<string | undefined>}
   */
  async findBaseContent(worktree: string, file: string): Promise<string | undefined> {
    const result = await runCommand({
      argv: ['git', 'show', `HEAD:${file}`],
      cwd: worktree,
      timeoutMs: this.configService.get('COMMAND_TIMEOUT_MS', { infer: true }),
      env: this.environment()
    });

    return result.code === 0 ? result.stdout : undefined;
  }

  /**
   * Commit the files of a fix with the hooks of the target; never `--no-verify`. With `FIX_COMMIT_EMAIL` the author
   * and the committer are the watcher, without a signature
   *
   * @param {string} worktree
   * @param {readonly string[]} files
   * @param {readonly string[]} paragraphs The subject, the body, the trailers
   *
   * @throws {Error} When git or a hook of the target refuses
   *
   * @returns {Promise<string>} Id of the commit
   */
  async commit(worktree: string, files: readonly string[], paragraphs: readonly string[]): Promise<string> {
    await this.git(worktree, ['add', '-A', '--', ...files]);
    await this.git(
      worktree,
      [...this.identityOptions(), 'commit', ...paragraphs.flatMap(paragraph => ['-m', paragraph])],
      [],
      this.configService.get('FIX_CHECK_TIMEOUT_MS', { infer: true })
    );

    return (await this.git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
  }

  /**
   * Whether a file of the target's working copy differs from `origin/<baseBranch>`: an edit not committed, not
   * pushed, or a file `origin` does not have. The base is fetched first; a failed fetch compares with the last known
   * one
   *
   * @param {ITarget} target
   * @param {string} file Relative to the repository
   *
   * @throws {Error} When git cannot start
   *
   * @returns {Promise<boolean>}
   */
  async isChangedLocally(target: ITarget, file: string): Promise<boolean> {
    const base = `origin/${target.fix?.baseBranch ?? 'main'}`;
    const run = async (args: readonly string[], extraVariables: readonly string[] = []) =>
      runCommand({
        argv: ['git', ...args],
        cwd: target.repositoryPath,
        timeoutMs: this.configService.get('COMMAND_TIMEOUT_MS', { infer: true }),
        env: this.environment(extraVariables)
      });

    await run(['fetch', 'origin', target.fix?.baseBranch ?? 'main'], [SSH_AGENT_VARIABLE]);

    if ((await run(['cat-file', '-e', `${base}:${file}`])).code !== 0) {
      return true;
    }

    return (await run(['diff', '--quiet', base, '--', file])).code !== 0;
  }

  /**
   * Whether the repository of a target has a local branch
   *
   * @param {ITarget} target
   * @param {string} branch
   *
   * @returns {Promise<boolean>}
   */
  async hasBranch(target: ITarget, branch: string): Promise<boolean> {
    const result = await runCommand({
      argv: ['git', 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
      cwd: target.repositoryPath,
      timeoutMs: this.configService.get('COMMAND_TIMEOUT_MS', { infer: true }),
      env: this.environment()
    });

    return result.code === 0;
  }

  /**
   * Address of `origin` of the repository of a target
   *
   * @param {ITarget} target
   *
   * @throws {Error} When the repository has no `origin`
   *
   * @returns {Promise<string>}
   */
  async findOrigin(target: ITarget): Promise<string> {
    return (await this.git(target.repositoryPath, ['remote', 'get-url', 'origin'])).stdout.trim();
  }

  /**
   * Subject of the last commit of a branch of a fix
   *
   * @param {ITarget} target
   * @param {string} branch
   *
   * @throws {Error} When git fails
   *
   * @returns {Promise<string>}
   */
  async findSubject(target: ITarget, branch: string): Promise<string> {
    return (await this.git(target.repositoryPath, ['log', '-1', '--format=%s', `refs/heads/${branch}`])).stdout.trim();
  }

  /**
   * What a branch of a fix adds to the latest `origin/<baseBranch>`: the diff without context and the changed files
   *
   * @param {ITarget} target
   * @param {string} branch
   *
   * @throws {Error} When git fails
   *
   * @returns {Promise<{ diff: string, files: string[] }>}
   */
  async diffAgainstBase(target: ITarget, branch: string): Promise<{ diff: string; files: string[] }> {
    const baseBranch = target.fix?.baseBranch ?? 'main';
    const range = `origin/${baseBranch}...refs/heads/${branch}`;

    await this.git(target.repositoryPath, ['fetch', 'origin', baseBranch], [SSH_AGENT_VARIABLE]);

    const [diff, names] = await Promise.all([
      this.git(target.repositoryPath, ['diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv', range]),
      this.git(target.repositoryPath, ['diff', '--name-only', '-z', range])
    ]);

    return { diff: diff.stdout, files: names.stdout.split('\0').filter(Boolean) };
  }

  /**
   * Push a branch of a fix to a branch of the same name on `origin`: an explicit refspec, never `--force` or
   * `--no-verify`, so the `pre-push` hooks of the target run. Over the SSH agent of the machine; a remote that asks
   * for a password fails at once
   *
   * @param {ITarget} target
   * @param {string} branch
   *
   * @throws {Error} When the branch is not of a fix, or git or a hook refuses
   *
   * @returns {Promise<void>}
   */
  async push(target: ITarget, branch: string): Promise<void> {
    if (!branch.startsWith(FIX_BRANCH_PREFIX) || !SAFE_BRANCH.test(branch)) {
      throw new Error(`${branch} is not a branch of a fix`);
    }

    await this.git(
      target.repositoryPath,
      ['push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`],
      [SSH_AGENT_VARIABLE],
      this.configService.get('FIX_CHECK_TIMEOUT_MS', { infer: true })
    );
  }

  /**
   * The first name of the branch and the worktree that are both free
   *
   * @param {ITarget} target
   * @param {string} name
   *
   * @throws {Error} When every name is taken
   *
   * @returns {Promise<{ branch: string, path: string }>}
   */
  private async freeName(target: ITarget, name: string): Promise<{ branch: string; path: string }> {
    const root = join(resolveSettingPath(this.configService.get('CHERGOVYI_WORKTREES_DIR', { infer: true })), target.name);

    for (let attempt = 1; attempt <= MAX_NAME_TRIES; attempt += 1) {
      const branch = attempt === 1 ? name : `${name}-${attempt}`;
      const path = join(root, branch.replaceAll('/', '-'));

      if (!(await this.hasBranch(target, branch)) && !(await this.exists(path))) {
        return { branch, path };
      }
    }

    throw new Error(`No free name for the branch ${name}: delete old branches of fixes`);
  }

  /**
   * Whether a path exists
   *
   * @param {string} path
   *
   * @returns {Promise<boolean>}
   */
  private async exists(path: string): Promise<boolean> {
    try {
      await access(path);

      return true;
    } catch {
      return false;
    }
  }

  /**
   * One git command that must succeed
   *
   * @param {string} cwd
   * @param {readonly string[]} args
   * @param {readonly string[]} extraVariables Variables of the machine it needs besides the usual ones
   * @param {number} timeoutMs
   *
   * @throws {Error} When git ends with an error
   *
   * @returns {Promise<ICommandResult>}
   */
  private async git(
    cwd: string,
    args: readonly string[],
    extraVariables: readonly string[] = [],
    timeoutMs: number = this.configService.get('COMMAND_TIMEOUT_MS', { infer: true })
  ): Promise<ICommandResult> {
    const result = await runCommand({ argv: ['git', ...args], cwd, timeoutMs, env: this.environment(extraVariables) });

    if (result.code !== 0) {
      const quoted = (result.stderr || result.stdout).trim().slice(-QUOTED_OUTPUT);

      const subcommand = args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-c') ?? '';

      throw new Error(`git ${subcommand} ended with code ${result.code}: ${quoted}`);
    }

    return result;
  }

  /**
   * Options of git that make the watcher the author and the committer of a commit, without a signature: the key of
   * the machine's owner never signs a commit under another address. Nothing without `FIX_COMMIT_EMAIL`. Options of
   * the command, not variables: the hooks of the target see the same environment as before
   *
   * @returns {string[]}
   */
  private identityOptions(): string[] {
    const email = this.configService.get('FIX_COMMIT_EMAIL', { infer: true });

    if (!email) {
      return [];
    }

    return [
      '-c',
      `user.name=${this.configService.get('FIX_COMMIT_NAME', { infer: true })}`,
      '-c',
      `user.email=${email}`,
      '-c',
      'commit.gpgsign=false'
    ];
  }

  /**
   * Environment of git: the machine's variables without secrets, and no prompt for a password
   *
   * @param {readonly string[]} extraVariables
   *
   * @returns {NodeJS.ProcessEnv}
   */
  private environment(extraVariables: readonly string[] = []): NodeJS.ProcessEnv {
    return { ...safeEnvironment(extraVariables), GIT_TERMINAL_PROMPT: '0' };
  }
}
