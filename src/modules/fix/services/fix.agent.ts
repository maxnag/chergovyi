import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import { AgentAbilityEnum } from '../../agent/enums/agent-ability.enum.js';
import { AgentTaskEnum } from '../../agent/enums/agent-task.enum.js';
import { AgentRunnersService } from '../../agent/services/agent-runners.service.js';
import { withoutFences } from '../../incidents/helpers/fence.helper.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import { inertMarkdown } from '../../tickets/helpers/inert-markdown.helper.js';
import { renderTemplate } from '../../triage/helpers/template.helper.js';
import { FORBIDDEN_PATHS } from '../helpers/diff-gate.helper.js';
import { fixTaskLimits } from '../helpers/fix-task-limits.helper.js';
import { listOf } from '../helpers/list.helper.js';
import { regressionTestRule } from '../helpers/regression-test-rule.helper.js';
import type { IFixContext } from '../interfaces/fix-context.interface.js';
import type { IFixRunResult } from '../interfaces/fix-run-result.interface.js';
import type { IPlanResult } from '../interfaces/plan-result.interface.js';
import { fixAnswerSchema } from '../schemas/fix-answer.schema.js';

/**
 * Template of the fix task
 *
 * @type {string}
 */
const PROMPT_FILE = fileURLToPath(new URL('../prompts/fix.md', import.meta.url));

/**
 * What the fix may do: read the worktree and change its editable files; no shell, no logs, no network
 *
 * @type {readonly AgentAbilityEnum[]}
 */
const ABILITIES: readonly AgentAbilityEnum[] = [AgentAbilityEnum.READ_REPOSITORY, AgentAbilityEnum.EDIT_WORKTREE];

/**
 * Mark of a pattern that excludes, for the guard hook
 *
 * @type {string}
 */
const EXCLUDE = '!';

/**
 * Asks the agent to make the fix a plan describes. It writes only inside the worktree, in the editable paths minus the
 * owner's and the forbidden ones; what it changed is read by the watcher from the worktree, never from its answer
 */
@Injectable()
export class FixAgent {
  /**
   * @param {AgentRunnersService} agentRunnersService
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly agentRunnersService: AgentRunnersService,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * One attempt of the fix
   *
   * @param {IFixContext} context
   * @param {IPlanResult} plan
   * @param {string} docs Documentation of libraries, safe inside a fenced block; empty when none
   * @param {string | undefined} failure Output of the check that failed the previous attempt, masked
   *
   * @throws {Error} When the runner cannot start
   *
   * @returns {Promise<IFixRunResult>}
   */
  async processPlan(context: IFixContext, plan: IPlanResult, docs: string, failure: string | undefined): Promise<IFixRunResult> {
    const prompt = renderTemplate(await readFile(PROMPT_FILE, 'utf8'), this.promptValues(context, plan, docs, failure));
    const runner = this.agentRunnersService.forTask(AgentTaskEnum.FIX);
    const { settings } = context;
    const run = await runner.run({
      task: AgentTaskEnum.FIX,
      prompt,
      cwd: context.worktree.path,
      limits: fixTaskLimits(this.configService),
      editablePaths: [...settings.editablePaths, ...[...settings.ownerPaths, ...FORBIDDEN_PATHS].map(pattern => `${EXCLUDE}${pattern}`)],
      abilities: ABILITIES,
      answerSchema: fixAnswerSchema,
      model: this.configService.get('FIX_MODEL', { infer: true }),
      targetTools: { mcpConfigs: [], allowedTools: [], disallowedTools: [] },
      signal: context.signal
    });
    const { answer } = run;
    const facts = { aborted: Boolean(run.aborted), costUSD: run.costUSD, runner: runner.name, model: run.model };

    if (!answer) {
      return { ...facts, commitBody: [], summary: '', problem: run.problem ?? 'unknown', suspiciousInput: false };
    }

    return {
      ...facts,
      commitSubject: this.lineOf(answer.commit_subject),
      commitBody: answer.commit_body.map(point => `- ${this.lineOf(point)}`),
      summary: inertMarkdown(answer.summary),
      suspiciousInput: answer.suspicious_input
    };
  }

  /**
   * A line a model wrote for the commit: masked, one line
   *
   * @param {string} text
   *
   * @returns {string}
   */
  private lineOf(text: string): string {
    return sanitize(text).replace(/\s+/g, ' ').trim();
  }

  /**
   * Values of the template
   *
   * @param {IFixContext} context
   * @param {IPlanResult} plan
   * @param {string} docs
   * @param {string | undefined} failure
   *
   * @returns {Record<string, string>}
   */
  private promptValues(context: IFixContext, plan: IPlanResult, docs: string, failure: string | undefined): Record<string, string> {
    const { target, settings, incident, worktree, conventions } = context;

    return {
      target: target.name,
      branch: worktree.branch,
      ticket: incident.ticketId,
      plan: withoutFences(plan.plan),
      files: listOf(plan.files),
      test_files: listOf(plan.testFiles),
      sample: withoutFences(incident.sample),
      stack: incident.stack ? withoutFences(incident.stack) : '—',
      conventions: conventions || '—',
      docs: docs || '—',
      failure: failure ? withoutFences(failure) : '— (this is the first attempt)',
      editable_paths: listOf(settings.editablePaths),
      owner_paths: listOf(settings.ownerPaths),
      test_paths: listOf(settings.testPaths),
      regression_test: regressionTestRule(settings.regressionTest)
    };
  }
}
