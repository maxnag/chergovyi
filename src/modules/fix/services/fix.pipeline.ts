import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import { AgentRunnerNameEnum } from '../../agent/enums/agent-runner-name.enum.js';
import { FixStatusEnum } from '../../incidents/enums/fix-status.enum.js';
import { runsOf } from '../../incidents/helpers/fix-runs.helper.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import { RegressionTestEnum } from '../../targets/enums/regression-test.enum.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import { PlanDecisionEnum } from '../enums/plan-decision.enum.js';
import { readConventions } from '../helpers/conventions.helper.js';
import { diffRefusalOf, matchesAny } from '../helpers/diff-gate.helper.js';
import { listOf } from '../helpers/list.helper.js';
import type { ICheckResult } from '../interfaces/check-result.interface.js';
import type { IFixContext } from '../interfaces/fix-context.interface.js';
import type { IFixRunResult } from '../interfaces/fix-run-result.interface.js';
import type { IPlanResult } from '../interfaces/plan-result.interface.js';
import { ChecksRunner } from './checks.runner.js';
import { FixAgent } from './fix.agent.js';
import { LibraryDocsClient } from './library-docs.client.js';
import { PlanAgent } from './plan.agent.js';
import { WorktreeService } from './worktree.service.js';

/**
 * Address of the co-author of a commit, by the runner whose model wrote the fix
 *
 * @type {Readonly<Record<AgentRunnerNameEnum, { name: string, email: string }>>}
 */
const CO_AUTHORS: Readonly<Record<AgentRunnerNameEnum, { readonly name: string; readonly email: string }>> = {
  [AgentRunnerNameEnum.CLAUDE_CODE]: { name: 'Claude', email: 'noreply@anthropic.com' }
};

/**
 * Words of a fix that ended in an outcome, for the logs
 *
 * @type {string}
 */
const ENDED = 'Fix ended';

/**
 * Takes one `code_bug` incident to a commit on a branch of its own: worktree, install, the checks of the untouched base,
 * plan, fix, diff gate, the regression test red without the fix and green with it, the checks of the target, the diff
 * gate again, the commit; the commit takes the tag needs-owner off the ticket.
 * The model writes the plan and the change; the code checks, commits and decides. A fix that cannot pass waits for
 * the owner: the stage Review, the tag needs-owner, a message
 */
@Injectable()
export class FixPipeline {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(FixPipeline.name);

  /**
   * @param {WorktreeService} worktreeService
   * @param {ChecksRunner} checksRunner
   * @param {PlanAgent} planAgent
   * @param {FixAgent} fixAgent
   * @param {LibraryDocsClient} libraryDocsClient
   * @param {IncidentsStore} incidentsStore
   * @param {YouTrackClient} youTrackClient
   * @param {TelegramNotifier} telegramNotifier
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly worktreeService: WorktreeService,
    private readonly checksRunner: ChecksRunner,
    private readonly planAgent: PlanAgent,
    private readonly fixAgent: FixAgent,
    private readonly libraryDocsClient: LibraryDocsClient,
    private readonly incidentsStore: IncidentsStore,
    private readonly youTrackClient: YouTrackClient,
    private readonly telegramNotifier: TelegramNotifier,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Whether the incident sorting marked as touched by instructions in its data: it waits for the owner without a run
   *
   * @param {IIncident} incident
   *
   * @returns {boolean}
   */
  needsOwnerAtOnce(incident: IIncident): boolean {
    return Boolean(incident.suspiciousInput);
  }

  /**
   * Leave an incident for the owner without a run of the agent
   *
   * @param {ITarget} target
   * @param {IIncident & { ticketId: string }} incident
   * @param {string} reason
   *
   * @returns {Promise<void>}
   */
  async leaveForOwner(target: ITarget, incident: IIncident & { readonly ticketId: string }, reason: string): Promise<void> {
    const startedAt = new Date().toISOString();

    await this.incidentsStore.update(incident.fingerprint, {
      fix: { status: FixStatusEnum.NEEDS_OWNER, attempts: 0, reason, startedAt, endedAt: startedAt }
    });
    await this.askOwner(target, incident, reason);
    this.logger.log({ message: ENDED, target: target.name, fingerprint: incident.fingerprint, status: FixStatusEnum.NEEDS_OWNER });
  }

  /**
   * Fix one incident; every outcome is written to the journal, and the owner learns of it
   *
   * @param {ITarget} target A target with `fix`
   * @param {IIncident & { ticketId: string }} incident A `code_bug` with a ticket
   * @param {AbortSignal} signal Aborted when the watcher shuts down
   *
   * @returns {Promise<void>}
   */
  async processIncident(target: ITarget, incident: IIncident & { readonly ticketId: string }, signal: AbortSignal): Promise<void> {
    const settings = target.fix;
    const startedAt = new Date().toISOString();
    const runs = runsOf(incident.fix) + 1;

    if (!settings) {
      return;
    }

    this.logger.log({
      message: 'Fix started',
      target: target.name,
      fingerprint: incident.fingerprint,
      ticket_id: incident.ticketId,
      runs
    });
    await this.incidentsStore.update(incident.fingerprint, { fix: { status: FixStatusEnum.PLANNED, attempts: 0, runs, startedAt } });

    let context: IFixContext | undefined;

    try {
      const worktree = await this.worktreeService.create(
        target,
        incident.ticketId,
        incident.summary ?? incident.reason ?? incident.exceptionType ?? ''
      );

      await this.incidentsStore.update(incident.fingerprint, {
        fix: { status: FixStatusEnum.PLANNED, attempts: 0, runs, branch: worktree.branch, worktree: worktree.path, startedAt }
      });

      const prepared = { target, settings, incident, worktree, conventions: '', signal };
      const install = await this.checksRunner.install(settings, worktree.path, signal);

      if (!install.ok) {
        await this.end(
          prepared,
          install.aborted ? FixStatusEnum.INTERRUPTED : FixStatusEnum.FAILED,
          `install failed: ${install.command ?? ''}\n${install.tail ?? ''}`
        );

        return;
      }

      const base = await this.checksRunner.runChecks(settings, worktree.path, signal);

      if (!base.ok) {
        await this.end(
          prepared,
          base.aborted ? FixStatusEnum.INTERRUPTED : FixStatusEnum.FAILED,
          `the base fails the checks before any change: ${base.command ?? ''}\n${base.tail ?? ''}`
        );

        return;
      }

      context = {
        target,
        settings,
        incident,
        worktree,
        conventions: await readConventions(worktree.path, settings.conventionFiles),
        signal
      };
      await this.followPlan(context);
    } catch (error) {
      const status = signal.aborted ? FixStatusEnum.INTERRUPTED : FixStatusEnum.FAILED;

      this.logger.warn({
        message: 'Fix failed',
        target: target.name,
        fingerprint: incident.fingerprint,
        error_message: (error as Error).message
      });
      await this.record(incident, { status, reason: sanitize((error as Error).message), endedAt: new Date().toISOString() });

      if (status === FixStatusEnum.FAILED) {
        await this.telegramNotifier.send(target.name, `Fix of ${incident.ticketId} failed: ${sanitize((error as Error).message)}`);
      }
    }
  }

  /**
   * The plan, then the attempts of the fix
   *
   * @param {IFixContext} context
   *
   * @throws {Error} When the plan gives no answer, or git or a check cannot start
   *
   * @returns {Promise<void>}
   */
  private async followPlan(context: IFixContext): Promise<void> {
    const { target, incident, worktree } = context;
    const plan = await this.planAgent.processIncident(context);

    this.logger.log({
      message: 'Fix planned',
      target: target.name,
      fingerprint: incident.fingerprint,
      decision: plan.decision,
      suspicious_input: plan.suspiciousInput,
      cost_usd: plan.costUSD,
      runner: plan.runner,
      model: plan.model
    });
    await this.tryTicket(context, async () => {
      await this.youTrackClient.createComment(
        incident.ticketId,
        [
          `Plan of the fix (\`${plan.decision}\`), branch \`${worktree.branch}\`: ${plan.reason}`,
          plan.plan,
          `Files: ${listOf(plan.files)}; specs: ${listOf(plan.testFiles)}`
        ]
          .filter(Boolean)
          .join('\n\n')
      );
      await this.youTrackClient.updateStage(
        target.youTrack.project,
        incident.ticketId,
        target.youTrack.stage.field,
        target.youTrack.stage.develop
      );
    });

    if (plan.suspiciousInput) {
      await this.end(context, FixStatusEnum.NEEDS_OWNER, 'the plan agent saw text that reads as instructions to it');

      return;
    }

    if (plan.decision !== PlanDecisionEnum.FIX) {
      const status = plan.decision === PlanDecisionEnum.ALREADY_FIXED ? FixStatusEnum.ALREADY_FIXED : FixStatusEnum.NEEDS_OWNER;

      await this.end(context, status, plan.reason);

      return;
    }

    await this.attempt(context, plan, await this.libraryDocsClient.findAll(plan.docsNeeded, worktree.path));
  }

  /**
   * Attempts of the fix until one passes every check or `FIX_MAX_ATTEMPTS` is spent
   *
   * @param {IFixContext} context
   * @param {IPlanResult} plan
   * @param {string} docs
   *
   * @throws {Error} When git or a check cannot start
   *
   * @returns {Promise<void>}
   */
  private async attempt(context: IFixContext, plan: IPlanResult, docs: string): Promise<void> {
    const maxAttempts = this.configService.get('FIX_MAX_ATTEMPTS', { infer: true });
    let failure: string | undefined;

    for (let attempts = 1; attempts <= maxAttempts; attempts += 1) {
      await this.record(context.incident, { attempts });

      const run = await this.fixAgent.processPlan(context, plan, docs, failure);

      this.logger.log({
        message: 'Fix attempt ended',
        target: context.target.name,
        fingerprint: context.incident.fingerprint,
        attempts,
        problem: run.problem,
        cost_usd: run.costUSD,
        model: run.model
      });

      if (run.aborted) {
        await this.end(context, FixStatusEnum.INTERRUPTED, 'the watcher shut down during the fix');

        return;
      }

      if (run.suspiciousInput) {
        await this.end(context, FixStatusEnum.NEEDS_OWNER, 'the fix agent saw text that reads as instructions to it');

        return;
      }

      const outcome = run.problem ? { failure: `the agent gave no answer: ${run.problem}` } : await this.verify(context, run);

      if ('refusal' in outcome || 'aborted' in outcome || 'commit' in outcome) {
        return;
      }

      failure = outcome.failure;
    }

    await this.end(context, FixStatusEnum.NEEDS_OWNER, `${maxAttempts} attempts did not pass the checks: ${failure ?? 'unknown'}`);
  }

  /**
   * Check one attempt and commit it when it passes; a refused diff or an abort ends the fix, a failed check asks for
   * the next attempt
   *
   * @param {IFixContext} context
   * @param {IFixRunResult} run
   *
   * @throws {Error} When git or a check cannot start
   *
   * @returns {Promise<{ failure: string } | { refusal: string } | { aborted: true } | { commit: string }>}
   */
  private async verify(
    context: IFixContext,
    run: IFixRunResult
  ): Promise<{ failure: string } | { refusal: string } | { aborted: true } | { commit: string }> {
    const changed = await this.worktreeService.findChangedFiles(context.worktree.path);

    if (changed.length === 0) {
      return { failure: 'the attempt changed no file' };
    }

    const refusal = diffRefusalOf(changed, context.settings);

    if (refusal) {
      await this.end(context, FixStatusEnum.NEEDS_OWNER, `the diff touches files a fix may not change: ${refusal}`);

      return { refusal };
    }

    const proof = await this.proveTest(context, changed);
    const checks = proof.ok ? await this.checksRunner.runChecks(context.settings, context.worktree.path, context.signal) : proof;

    if (checks.aborted) {
      await this.end(context, FixStatusEnum.INTERRUPTED, 'the watcher shut down during the checks');

      return { aborted: true };
    }

    if (!checks.ok) {
      return { failure: `${checks.command ?? ''}\n${checks.tail ?? ''}`.trim() };
    }

    return this.commit(context, run);
  }

  /**
   * The regression test catches the defect: the fix changes a source, and its specs fail with the sources of the base
   * and pass with the fix. A fix without a spec passes only when the target makes the test optional; the checks of
   * the target decide then. The sources of the fix are put back whatever happens
   *
   * @param {IFixContext} context
   * @param {readonly string[]} changed
   *
   * @throws {Error} When a file cannot be read or written, or the tests cannot start
   *
   * @returns {Promise<ICheckResult>}
   */
  private async proveTest(context: IFixContext, changed: readonly string[]): Promise<ICheckResult> {
    const { settings, worktree, signal } = context;
    const tests = changed.filter(file => matchesAny(file, settings.testPaths));
    const sources = changed.filter(file => !tests.includes(file));

    if (sources.length === 0) {
      return { ok: false, command: 'regression test', tail: 'a fix changes at least one source file' };
    }

    if (tests.length === 0) {
      return settings.regressionTest === RegressionTestEnum.OPTIONAL
        ? { ok: true }
        : { ok: false, command: 'regression test', tail: 'the target requires a spec file that fails without the fix' };
    }

    const fixed = new Map(await Promise.all(sources.map(async file => [file, await this.textOf(join(worktree.path, file))] as const)));
    let red: ICheckResult;

    try {
      await Promise.all(
        sources.map(async file => this.put(worktree.path, file, await this.worktreeService.findBaseContent(worktree.path, file)))
      );
      red = await this.checksRunner.runTests(settings, worktree.path, tests, signal);
    } finally {
      await Promise.all([...fixed].map(async ([file, text]) => this.put(worktree.path, file, text)));
    }

    if (red.aborted) {
      return red;
    }

    if (red.ok) {
      return { ok: false, command: 'regression test', tail: 'the new spec passes without the fix: it does not catch the defect' };
    }

    const green = await this.checksRunner.runTests(settings, worktree.path, tests, signal);

    return green.ok || green.aborted ? green : { ...green, tail: `the new spec fails with the fix:\n${green.tail ?? ''}` };
  }

  /**
   * Commit the checked attempt; the diff gate runs again first, since the fixers of a linter may have touched more
   *
   * @param {IFixContext} context
   * @param {IFixRunResult} run
   *
   * @throws {Error} When git cannot start
   *
   * @returns {Promise<{ refusal: string } | { commit: string }>}
   */
  private async commit(context: IFixContext, run: IFixRunResult): Promise<{ refusal: string } | { commit: string }> {
    const { target, incident, worktree } = context;
    const changed = await this.worktreeService.findChangedFiles(worktree.path);
    const refusal = diffRefusalOf(changed, context.settings);

    if (refusal) {
      await this.end(context, FixStatusEnum.NEEDS_OWNER, `after the checks the diff touches files a fix may not change: ${refusal}`);

      return { refusal };
    }

    const coAuthor = CO_AUTHORS[run.runner];
    const coAuthorName = run.model ? `${coAuthor.name} (${run.model})` : coAuthor.name;
    let commit: string;

    try {
      commit = await this.worktreeService.commit(worktree.path, changed, [
        run.commitSubject ?? `fix: ${incident.ticketId}`,
        run.commitBody.join('\n'),
        `Co-Authored-By: ${coAuthorName} <${coAuthor.email}>`
      ]);
    } catch (error) {
      const reason = `the commit was refused: ${sanitize((error as Error).message)}`;

      await this.end(context, FixStatusEnum.NEEDS_OWNER, reason);

      return { refusal: reason };
    }

    await this.record(incident, {
      status: FixStatusEnum.COMMITTED,
      commit,
      reason: run.summary,
      fixedBy: { runner: run.runner, model: run.model },
      endedAt: new Date().toISOString()
    });
    await this.tryTicket(context, async () => {
      const { needsOwner } = target.youTrack.tags;

      await this.youTrackClient.createComment(
        incident.ticketId,
        `Fix committed on the local branch \`${worktree.branch}\`, commit \`${commit.slice(0, 12)}\`: ${run.summary}\n\nFiles: ${listOf(changed)}`
      );

      if (needsOwner) {
        await this.youTrackClient.removeTag(incident.ticketId, needsOwner);
      }
    });
    await this.telegramNotifier.send(
      target.name,
      `Fix of ${incident.ticketId} committed on ${worktree.branch}, waits for review\n${this.youTrackClient.linkOf(incident.ticketId)}`
    );
    this.logger.log({ message: ENDED, target: target.name, fingerprint: incident.fingerprint, status: FixStatusEnum.COMMITTED, commit });

    return { commit };
  }

  /**
   * End a fix that did not commit: the journal; for the owner also the ticket and a message
   *
   * @param {IFixContext} context
   * @param {FixStatusEnum} status
   * @param {string} reason
   *
   * @returns {Promise<void>}
   */
  private async end(context: IFixContext, status: FixStatusEnum, reason: string): Promise<void> {
    const { target, incident } = context;
    const clean = sanitize(reason);

    await this.record(incident, { status, reason: clean, endedAt: new Date().toISOString() });
    this.logger.log({ message: ENDED, target: target.name, fingerprint: incident.fingerprint, status });

    if (status === FixStatusEnum.NEEDS_OWNER) {
      await this.askOwner(target, incident, clean);
    } else if (status === FixStatusEnum.ALREADY_FIXED) {
      const { project, stage } = target.youTrack;

      await this.tryTicket(context, async () => {
        await this.youTrackClient.createComment(incident.ticketId, `The plan found it already fixed, the owner closes it: ${clean}`);
        await this.youTrackClient.updateStage(project, incident.ticketId, stage.field, stage.review);
      });
      await this.telegramNotifier.send(target.name, `${incident.ticketId} looks already fixed: ${clean}`);
    } else if (status === FixStatusEnum.FAILED) {
      await this.telegramNotifier.send(target.name, `Fix of ${incident.ticketId} failed: ${clean}`);
    }
  }

  /**
   * Hand a fix to the owner: a comment, the stage Review, the tag needs-owner, a message
   *
   * @param {ITarget} target
   * @param {IIncident & { ticketId: string }} incident
   * @param {string} reason Masked
   *
   * @returns {Promise<void>}
   */
  private async askOwner(target: ITarget, incident: IIncident & { readonly ticketId: string }, reason: string): Promise<void> {
    const { project, stage, tags } = target.youTrack;

    try {
      await this.youTrackClient.createComment(incident.ticketId, `The fix waits for the owner: ${reason}`);
      await this.youTrackClient.updateStage(project, incident.ticketId, stage.field, stage.review);

      if (tags.needsOwner) {
        await this.youTrackClient.addTag(incident.ticketId, tags.needsOwner);
      }
    } catch (error) {
      this.logger.warn({ message: 'Ticket update failed', ticket_id: incident.ticketId, error_message: (error as Error).message });
    }

    await this.telegramNotifier.send(
      target.name,
      `Fix of ${incident.ticketId} waits for the owner: ${reason.slice(0, 300)}\n${this.youTrackClient.linkOf(incident.ticketId)}`
    );
  }

  /**
   * Change the ticket; a failure is logged and the fix goes on
   *
   * @param {IFixContext} context
   * @param {() => Promise<void>} change
   *
   * @returns {Promise<void>}
   */
  private async tryTicket(context: IFixContext, change: () => Promise<void>): Promise<void> {
    try {
      await change();
    } catch (error) {
      this.logger.warn({ message: 'Ticket update failed', ticket_id: context.incident.ticketId, error_message: (error as Error).message });
    }
  }

  /**
   * Change the fix of an incident in the journal
   *
   * @param {IIncident} incident
   * @param {Partial<NonNullable<IIncident['fix']>>} changes
   *
   * @returns {Promise<void>}
   */
  private async record(incident: IIncident, changes: Partial<NonNullable<IIncident['fix']>>): Promise<void> {
    const current = (await this.incidentsStore.findAll()).find(candidate => candidate.fingerprint === incident.fingerprint)?.fix;
    const base = current ?? { status: FixStatusEnum.PLANNED, attempts: 0, startedAt: new Date().toISOString() };

    await this.incidentsStore.update(incident.fingerprint, { fix: { ...base, ...changes } });
  }

  /**
   * Text of a file, or nothing when it does not exist
   *
   * @param {string} path
   *
   * @returns {Promise<string | undefined>}
   */
  private async textOf(path: string): Promise<string | undefined> {
    try {
      return await readFile(path, 'utf8');
    } catch {
      return undefined;
    }
  }

  /**
   * Put a text into a file of the worktree; nothing removes the file
   *
   * @param {string} worktree
   * @param {string} file
   * @param {string | undefined} text
   *
   * @returns {Promise<void>}
   */
  private async put(worktree: string, file: string, text: string | undefined): Promise<void> {
    const path = join(worktree, file);

    await (text === undefined ? rm(path, { force: true }) : writeFile(path, text, 'utf8'));
  }
}
