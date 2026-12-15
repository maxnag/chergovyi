import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { runCommand } from '../../../common/helpers/run-command.helper.js';
import { SSH_AGENT_VARIABLE, safeEnvironment } from '../../../common/helpers/safe-env.helper.js';
import type { ICommandResult } from '../../../common/interfaces/command.interface.js';
import type { IEnv } from '../../../config/env.schema.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { TAG_FORMAT, releaseTagsOf } from '../helpers/release-tag.helper.js';
import type { IHeadState } from '../interfaces/head-state.interface.js';
import type { IReleaseTag } from '../interfaces/release-tag.interface.js';

/**
 * Characters of the output of a failed git command quoted in the error
 *
 * @type {number}
 */
const QUOTED_OUTPUT = 300;

/**
 * A full id of a commit
 *
 * @type {RegExp}
 */
const COMMIT_ID = /^[0-9a-f]{40}$/;

/**
 * Git in the folder of the project, where the service of the target runs. It fetches, stashes the owner's changes and
 * moves `HEAD` only: no `reset`, no `clean`, no `stash drop`, no branch is moved or deleted
 */
@Injectable()
export class ProjectCopyService {
  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Fetch the base branch and the tags of `origin`, over the SSH agent of the machine
   *
   * @param {ITarget} target
   *
   * @throws {Error} When git fails
   *
   * @returns {Promise<void>}
   */
  async fetchTags(target: ITarget): Promise<void> {
    await this.git(target, ['fetch', '--tags', 'origin', this.baseBranchOf(target)], [SSH_AGENT_VARIABLE]);
  }

  /**
   * Tags of releases on `origin/<baseBranch>`, newest version first
   *
   * @param {ITarget} target A target with `deploy`
   *
   * @throws {Error} When git fails
   *
   * @returns {Promise<IReleaseTag[]>}
   */
  async findReleaseTags(target: ITarget): Promise<IReleaseTag[]> {
    const { stdout } = await this.git(target, [
      'for-each-ref',
      `--merged=refs/remotes/origin/${this.baseBranchOf(target)}`,
      `--format=${TAG_FORMAT}`,
      'refs/tags'
    ]);

    return releaseTagsOf(stdout, target.deploy?.tagPattern ?? '');
  }

  /**
   * Where `HEAD` of the folder stands
   *
   * @param {ITarget} target
   *
   * @throws {Error} When git fails
   *
   * @returns {Promise<IHeadState>}
   */
  async findHead(target: ITarget): Promise<IHeadState> {
    const commit = (await this.git(target, ['rev-parse', 'HEAD'])).stdout.trim();
    const branch = await runCommand({
      argv: ['git', 'symbolic-ref', '--short', '--quiet', 'HEAD'],
      cwd: target.repositoryPath,
      timeoutMs: this.timeoutMs(),
      env: this.environment()
    });

    return { commit, branch: branch.code === 0 ? branch.stdout.trim() || undefined : undefined };
  }

  /**
   * Commit of a tag or of a commit id
   *
   * @param {ITarget} target
   * @param {string} ref Tag or full commit id
   *
   * @throws {Error} When the ref is not known
   *
   * @returns {Promise<string>}
   */
  async findCommit(target: ITarget, ref: string): Promise<string> {
    const name = COMMIT_ID.test(ref) ? ref : `refs/tags/${ref}`;

    return (await this.git(target, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`])).stdout.trim();
  }

  /**
   * Whether the folder holds changes git would lose on a switch: changed or untracked files; ignored ones do not count
   *
   * @param {ITarget} target
   *
   * @throws {Error} When git fails
   *
   * @returns {Promise<boolean>}
   */
  async isDirty(target: ITarget): Promise<boolean> {
    return (await this.git(target, ['status', '--porcelain'])).stdout.trim() !== '';
  }

  /**
   * Put the changed and untracked files of the folder into a stash; the ignored ones (`.env`, data) stay
   *
   * @param {ITarget} target
   * @param {string} message
   *
   * @throws {Error} When git refuses: a merge or a rebase in progress, a locked index
   *
   * @returns {Promise<void>}
   */
  async stash(target: ITarget, message: string): Promise<void> {
    await this.git(target, ['stash', 'push', '--include-untracked', '--message', message]);
  }

  /**
   * Files that differ between two commits, in either direction
   *
   * @param {ITarget} target
   * @param {string} from Commit
   * @param {string} to Commit
   *
   * @throws {Error} When git fails
   *
   * @returns {Promise<string[]>}
   */
  async findChangedFiles(target: ITarget, from: string, to: string): Promise<string[]> {
    const { stdout } = await this.git(target, ['diff', '--name-only', '-z', '--no-renames', from, to, '--']);

    return stdout.split('\0').filter(Boolean);
  }

  /**
   * Text of a file in a commit; nothing when the commit has no such file
   *
   * @param {ITarget} target
   * @param {string} commit Full commit id
   * @param {string} path Relative to the repository, as git names it
   *
   * @throws {Error} When it is not a commit id
   *
   * @returns {Promise<string | undefined>}
   */
  async readFileAt(target: ITarget, commit: string, path: string): Promise<string | undefined> {
    if (!COMMIT_ID.test(commit)) {
      throw new Error(`${commit} is not a commit id`);
    }

    const result = await runCommand({
      argv: ['git', 'show', `${commit}:${path}`],
      cwd: target.repositoryPath,
      timeoutMs: this.timeoutMs(),
      env: this.environment()
    });

    return result.code === 0 ? result.stdout : undefined;
  }

  /**
   * Move `HEAD` of the folder to a commit, detached: the branch it stood on stays as it is
   *
   * @param {ITarget} target
   * @param {string} commit Full commit id
   *
   * @throws {Error} When it is not a commit id, or git refuses
   *
   * @returns {Promise<void>}
   */
  async switchDetached(target: ITarget, commit: string): Promise<void> {
    if (!COMMIT_ID.test(commit)) {
      throw new Error(`${commit} is not a commit id`);
    }

    await this.git(target, ['switch', '--detach', commit]);
  }

  /**
   * Branch of `origin` releases are made on
   *
   * @param {ITarget} target
   *
   * @returns {string}
   */
  private baseBranchOf(target: ITarget): string {
    return target.fix?.baseBranch ?? 'main';
  }

  /**
   * One git command in the folder that must succeed
   *
   * @param {ITarget} target
   * @param {readonly string[]} args
   * @param {readonly string[]} extraVariables Variables of the machine it needs besides the usual ones
   *
   * @throws {Error} When git ends with an error
   *
   * @returns {Promise<ICommandResult>}
   */
  private async git(target: ITarget, args: readonly string[], extraVariables: readonly string[] = []): Promise<ICommandResult> {
    const result = await runCommand({
      argv: ['git', ...args],
      cwd: target.repositoryPath,
      timeoutMs: this.timeoutMs(),
      env: this.environment(extraVariables)
    });

    if (result.code !== 0) {
      const quoted = sanitize((result.stderr || result.stdout).trim().replaceAll(target.repositoryPath, '.').slice(-QUOTED_OUTPUT));

      throw new Error(`git ${args[0] ?? ''} ended with code ${result.code}: ${quoted}`);
    }

    return result;
  }

  /**
   * Time a git command may take
   *
   * @returns {number}
   */
  private timeoutMs(): number {
    return this.configService.get('COMMAND_TIMEOUT_MS', { infer: true });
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
