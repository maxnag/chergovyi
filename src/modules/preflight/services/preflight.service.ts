import { access } from 'node:fs/promises';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { REPOSITORY_ROOT } from '../../../common/constants/paths.constants.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { ClaudeRunner } from '../../agent/services/claude.runner.js';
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
   * @param {ClaudeRunner} claudeRunner
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly targetsService: TargetsService,
    private readonly discoverService: DiscoverService,
    private readonly lokiClient: LokiClient,
    private readonly healthChecker: HealthChecker,
    private readonly youTrackClient: YouTrackClient,
    private readonly claudeRunner: ClaudeRunner,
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
    const problems = [...this.validateEnvironment(), ...(await this.validateClaude())];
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
    const problems = missing.map(name => `${name} is not set`);

    const signInMethods = this.claudeRunner.findSignInMethods();

    if (signInMethods.length === 0) {
      problems.push('CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_API_KEY is not set');
    } else {
      this.logger.log({ message: 'Agent sign-in chosen', sign_in: signInMethods[0] });
    }

    if (signInMethods.length > 1) {
      this.logger.warn({ message: 'Both ways to sign in are set: the agent uses the subscription, ANTHROPIC_API_KEY is not used' });
    }

    return problems;
  }

  /**
   * Claude Code is installed
   *
   * @returns {Promise<string[]>}
   */
  private async validateClaude(): Promise<string[]> {
    try {
      const result = await runCommand({
        argv: ['claude', '--version'],
        cwd: REPOSITORY_ROOT,
        timeoutMs: this.configService.get('COMMAND_TIMEOUT_MS', { infer: true })
      });

      return result.code === 0 ? [] : [`\`claude --version\` ended with code ${result.code}`];
    } catch {
      return ['`claude` is not installed or not on PATH'];
    }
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
        .filter(([, id]) => !tagIds.has(id))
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
      }

      return problems;
    } catch (error) {
      return [`${target.name}: ${(error as Error).message}`];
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

    const [loki, health] = await Promise.all([this.checkLoki(target), this.healthChecker.check(target)]);

    this.logger.log({ message: 'Target checked', target: target.name, loki, health: health.ok ? 'ok' : health.problem });

    return [];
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
