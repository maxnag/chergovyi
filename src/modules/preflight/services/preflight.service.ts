import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { dirname } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import { SSH_AGENT_VARIABLE, safeEnvironment } from '../../../common/helpers/safe-env.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { AgentRunnersService } from '../../agent/services/agent-runners.service.js';
import { repositoryOf } from '../../github/helpers/repository.helper.js';
import { GitHubClient } from '../../github/services/git-hub.client.js';
import { HealthChecker } from '../../health/services/health.checker.js';
import { LokiClient } from '../../loki/services/loki.client.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { DiscoverService } from '../../targets/services/discover.service.js';
import { TargetsService } from '../../targets/services/targets.service.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';

/**
 * The checks before the watcher starts. What the watcher cannot work without stops the start with a list of what to
 * fix; a target that is down or a Loki that does not answer only warns — the watcher reports them as incidents
 */
@Injectable()
export class PreflightService {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(PreflightService.name);

  /**
   * @param {TargetsService} targetsService
   * @param {DiscoverService} discoverService
   * @param {LokiClient} lokiClient
   * @param {HealthChecker} healthChecker
   * @param {YouTrackClient} youTrackClient
   * @param {AgentRunnersService} agentRunnersService
   * @param {GitHubClient} gitHubClient
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly targetsService: TargetsService,
    private readonly discoverService: DiscoverService,
    private readonly lokiClient: LokiClient,
    private readonly healthChecker: HealthChecker,
    private readonly youTrackClient: YouTrackClient,
    private readonly agentRunnersService: AgentRunnersService,
    private readonly gitHubClient: GitHubClient,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Run every check
   *
   * @throws {Error} Listing every problem that stops the start
   *
   * @returns {Promise<readonly ITarget[]>} The targets to watch
   */
  async validateAll(): Promise<readonly ITarget[]> {
    const problems = [...this.validateEnvironment(), ...(await this.agentRunnersService.validateAll())];
    let targets: readonly ITarget[] = [];

    try {
      targets = await this.targetsService.findAll();
    } catch (error) {
      problems.push(`targets file: ${(error as Error).message}`);
    }

    problems.push(...(await this.validateYouTrack(targets)));

    for (const target of targets) {
      problems.push(...(await this.validateTarget(target)));
    }

    if (problems.length > 0) {
      throw new Error(`The watcher cannot start:\n- ${problems.join('\n- ')}`);
    }

    return targets;
  }

  /**
   * Variables without which nothing works
   *
   * @returns {string[]}
   */
  private validateEnvironment(): string[] {
    const missing = (['YOUTRACK_URL', 'YOUTRACK_TOKEN', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'] as const).filter(
      name => !this.configService.get(name, { infer: true })
    );

    return missing.map(name => `${name} is not set`);
  }

  /**
   * Every tag a target names is visible to the token, and its project has the fields the watcher sets
   *
   * @param {readonly ITarget[]} targets
   *
   * @returns {Promise<string[]>}
   */
  private async validateYouTrack(targets: readonly ITarget[]): Promise<string[]> {
    if (targets.length === 0 || !this.configService.get('YOUTRACK_TOKEN', { infer: true })) {
      return [];
    }

    let tagIds: Set<string>;

    try {
      tagIds = await this.youTrackClient.findTagIds();
    } catch (error) {
      return [`YouTrack: ${(error as Error).message}`];
    }

    const missingTags = targets.flatMap(target =>
      Object.entries(target.youTrack.tags)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !tagIds.has(entry[1]))
        .map(([role, id]) => `${target.name}: the YouTrack tag ${id} (${role}) is missing or not shared with the token`)
    );
    const fieldProblems = await Promise.all(targets.map(async target => this.validateFields(target)));

    return [...missingTags, ...fieldProblems.flat()];
  }

  /**
   * The project of a target exists, and YouTrack has the fingerprint field as a string and the stage field; whether
   * they are attached to the project only YouTrack can tell, when it opens a ticket
   *
   * @param {ITarget} target
   *
   * @returns {Promise<string[]>}
   */
  private async validateFields(target: ITarget): Promise<string[]> {
    const { project, fingerprintField, stage } = target.youTrack;

    try {
      const { fieldTypes } = await this.youTrackClient.findProject(project);
      const problems: string[] = [];

      if (fieldTypes.get(fingerprintField) !== 'string') {
        problems.push(`${target.name}: the field ${fingerprintField} is missing in YouTrack or not a string field`);
      }

      if (!fieldTypes.has(stage.field)) {
        problems.push(`${target.name}: the field ${stage.field} is missing in YouTrack`);
      } else if (target.fix) {
        problems.push(...(await this.validateStages(target)));
      }

      return problems;
    } catch (error) {
      return [`${target.name}: ${(error as Error).message}`];
    }
  }

  /**
   * The stage field of a target with `fix` has the values a fix sets: `done` too when it publishes pull requests,
   * `staging` when it deploys. A token that cannot see the values only warns: YouTrack tells when a fix sets them
   *
   * @param {ITarget} target
   *
   * @throws {Error} When YouTrack refuses or does not answer
   *
   * @returns {Promise<string[]>}
   */
  private async validateStages(target: ITarget): Promise<string[]> {
    const { field, develop, review, staging, done } = target.youTrack.stage;
    const values = await this.youTrackClient.findFieldValues(field);

    if (values.size === 0) {
      this.logger.warn({ message: 'Values of the stage field are not visible to the token', target: target.name, field });

      return [];
    }

    return [develop, review, ...(target.fix?.pullRequest ? [done] : []), ...(target.deploy ? [staging] : [])]
      .filter(value => !values.has(value))
      .map(value => `${target.name}: the field ${field} has no value ${value}, which a fix sets`);
  }

  /**
   * A target with `fix` has `origin` (on GitHub, seen by the token, when it publishes pull requests), the folder of
   * worktrees lies outside every git repository (Claude Code would read the instructions of a repository above the
   * worktree), and its convention files can be read
   *
   * @param {ITarget} target
   *
   * @returns {Promise<string[]>}
   */
  private async validateFix(target: ITarget): Promise<string[]> {
    const timeoutMs = this.configService.get('COMMAND_TIMEOUT_MS', { infer: true });
    const problems: string[] = [];
    const origin = await runCommand({
      argv: ['git', 'remote', 'get-url', 'origin'],
      cwd: target.repositoryPath,
      timeoutMs,
      env: safeEnvironment()
    });

    if (origin.code !== 0) {
      problems.push(`${target.name}: the repository has no remote origin, which a fix starts from`);
    } else if (target.fix?.pullRequest) {
      problems.push(...(await this.validatePullRequests(target, origin.stdout)));
    }

    const folder = await this.existingFolderOf(resolveSettingPath(this.configService.get('CHERGOVYI_WORKTREES_DIR', { infer: true })));
    const inside = await runCommand({
      argv: ['git', 'rev-parse', '--is-inside-work-tree'],
      cwd: folder,
      timeoutMs,
      env: safeEnvironment()
    });

    if (inside.code === 0 && inside.stdout.trim() === 'true') {
      problems.push('CHERGOVYI_WORKTREES_DIR lies inside a git repository: move it outside every repository');
    }

    return [...problems, ...(await this.validateConventionFiles(target))];
  }

  /**
   * A target with `fix.pullRequest`: `GITHUB_TOKEN` is set, `origin` is on GitHub, and the token sees the repository
   *
   * @param {ITarget} target
   * @param {string} origin Address of `origin`
   *
   * @returns {Promise<string[]>}
   */
  private async validatePullRequests(target: ITarget, origin: string): Promise<string[]> {
    if (!this.configService.get('GITHUB_TOKEN', { infer: true })) {
      return [`${target.name}: GITHUB_TOKEN is not set, which fix.pullRequest needs`];
    }

    try {
      await this.gitHubClient.findRepository(repositoryOf(origin));

      return [];
    } catch (error) {
      return [`${target.name}: fix.pullRequest: ${(error as Error).message}`];
    }
  }

  /**
   * Every file of `fix.conventionFiles` can be read: a path with a typo would drop the owner's rules from the prompt
   * without a word
   *
   * @param {ITarget} target A target with `fix`
   *
   * @returns {Promise<string[]>}
   */
  private async validateConventionFiles(target: ITarget): Promise<string[]> {
    const unreadable = await Promise.all(
      (target.fix?.conventionFiles ?? []).map(async path => {
        try {
          await access(path, constants.R_OK);

          return undefined;
        } catch {
          return `${target.name}: fix.conventionFiles cannot read ${path}`;
        }
      })
    );

    return unreadable.filter((problem): problem is string => Boolean(problem));
  }

  /**
   * The path itself, or the nearest folder above it that exists
   *
   * @param {string} path
   *
   * @returns {Promise<string>}
   */
  private async existingFolderOf(path: string): Promise<string> {
    for (let current = path; ; current = dirname(current)) {
      try {
        await access(current);

        return current;
      } catch {
        if (dirname(current) === current) {
          return current;
        }
      }
    }
  }

  /**
   * The repository exists; Loki and health are only reported
   *
   * @param {ITarget} target
   *
   * @returns {Promise<string[]>}
   */
  private async validateTarget(target: ITarget): Promise<string[]> {
    try {
      await access(target.repositoryPath);
    } catch {
      return [`${target.name}: repository ${target.repositoryPath} does not exist`];
    }

    const fixProblems = target.fix ? await this.validateFix(target) : [];
    const deployProblems = target.deploy ? await this.validateDeploy(target) : [];

    const [loki, health] = await Promise.all([this.checkLoki(target), this.healthChecker.check(target)]);

    this.logger.log({
      message: 'Target checked',
      target: target.name,
      loki,
      health: health.ok ? 'ok' : health.problem,
      fix: target.fix ? 'on' : 'off',
      deploy: target.deploy ? 'on' : 'off'
    });

    return [...fixProblems, ...deployProblems];
  }

  /**
   * A target with `deploy`: its folder is a git repository whose `origin` answers over the SSH agent and holds at least
   * one tag of `deploy.tagPattern`
   *
   * @param {ITarget} target
   *
   * @returns {Promise<string[]>}
   */
  private async validateDeploy(target: ITarget): Promise<string[]> {
    const tags = await runCommand({
      argv: ['git', 'ls-remote', '--tags', '--refs', 'origin'],
      cwd: target.repositoryPath,
      timeoutMs: this.configService.get('COMMAND_TIMEOUT_MS', { infer: true }),
      env: { ...safeEnvironment([SSH_AGENT_VARIABLE]), GIT_TERMINAL_PROMPT: '0' }
    });

    if (tags.code !== 0) {
      return [`${target.name}: deploy: git cannot read the tags of origin in ${target.repositoryPath}`];
    }

    const pattern = new RegExp(target.deploy?.tagPattern ?? '');
    const names = tags.stdout
      .split('\n')
      .map(line => line.split('\t')[1]?.replace(/^refs\/tags\//, '') ?? '')
      .filter(Boolean);

    return names.some(name => pattern.test(name))
      ? []
      : [`${target.name}: deploy: origin has no tag of deploy.tagPattern ${target.deploy?.tagPattern ?? ''}`];
  }

  /**
   * Whether the Loki of a target is found and ready, in words
   *
   * @param {ITarget} target
   *
   * @returns {Promise<string>}
   */
  private async checkLoki(target: ITarget): Promise<string> {
    try {
      const baseURL = await this.discoverService.resolve(target.loki.address, target.repositoryPath);

      return (await this.lokiClient.isReady(baseURL)) ? `ready at ${baseURL}` : `not ready at ${baseURL}`;
    } catch (error) {
      return `not found: ${(error as Error).message}`;
    }
  }
}
