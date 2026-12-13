import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import { AgentAbilityEnum } from '../../agent/enums/agent-ability.enum.js';
import { AgentTaskEnum } from '../../agent/enums/agent-task.enum.js';
import { AgentRunnersService } from '../../agent/services/agent-runners.service.js';
import { withoutFences } from '../../incidents/helpers/fence.helper.js';
import { RegressionTestEnum } from '../../targets/enums/regression-test.enum.js';
import { inertMarkdown } from '../../tickets/helpers/inert-markdown.helper.js';
import { renderTemplate } from '../../triage/helpers/template.helper.js';
import { PlanDecisionEnum } from '../enums/plan-decision.enum.js';
import { diffRefusalOf, matchesAny } from '../helpers/diff-gate.helper.js';
import { fixTaskLimits } from '../helpers/fix-task-limits.helper.js';
import { listOf } from '../helpers/list.helper.js';
import { regressionTestRule } from '../helpers/regression-test-rule.helper.js';
import type { IFixContext } from '../interfaces/fix-context.interface.js';
import type { IPlanResult } from '../interfaces/plan-result.interface.js';
import { planAnswerSchema } from '../schemas/plan-answer.schema.js';

/**
 * Template of the plan task
 *
 * @type {string}
 */
const PROMPT_FILE = fileURLToPath(new URL('../prompts/plan.md', import.meta.url));

/**
 * What the plan may do: read the worktree and its history; no logs, no network, no tool of the target
 *
 * @type {readonly AgentAbilityEnum[]}
 */
const ABILITIES: readonly AgentAbilityEnum[] = [AgentAbilityEnum.READ_REPOSITORY, AgentAbilityEnum.READ_GIT_HISTORY];

/**
 * Asks the agent for the plan of a fix. The agent only proposes: the files it names are checked here against the
 * settings of the target, and a plan that reaches outside them waits for the owner whatever the agent decided
 */
@Injectable()
export class PlanAgent {
  /**
   * @param {AgentRunnersService} agentRunnersService
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly agentRunnersService: AgentRunnersService,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Plan the fix of one incident
   *
   * @param {IFixContext} context
   *
   * @throws {Error} When the run gives no valid answer
   *
   * @returns {Promise<IPlanResult>}
   */
  async processIncident(context: IFixContext): Promise<IPlanResult> {
    const prompt = renderTemplate(await readFile(PROMPT_FILE, 'utf8'), this.promptValues(context));
    const runner = this.agentRunnersService.forTask(AgentTaskEnum.PLAN);
    const run = await runner.run({
      task: AgentTaskEnum.PLAN,
      prompt,
      cwd: context.worktree.path,
      limits: fixTaskLimits(this.configService),
      abilities: ABILITIES,
      answerSchema: planAnswerSchema,
      model: this.configService.get('PLAN_MODEL', { infer: true }),
      targetTools: { mcpConfigs: [], allowedTools: [], disallowedTools: [] },
      signal: context.signal
    });
    const { answer } = run;

    if (!answer) {
      throw new Error(`The plan gave no answer: ${run.problem ?? 'unknown'}`);
    }

    let decision = answer.decision;
    let reason = answer.reason;

    if (decision === PlanDecisionEnum.FIX) {
      const refusal = this.filesRefusalOf(answer.files, answer.test_files, context);

      if (refusal) {
        decision = PlanDecisionEnum.NEEDS_OWNER;
        reason = `${answer.reason} The watcher refused the files of the plan: ${refusal}`;
      }
    }

    return {
      decision,
      reason: inertMarkdown(reason),
      plan: inertMarkdown(answer.plan),
      files: answer.files,
      testFiles: answer.test_files,
      docsNeeded: answer.docs_needed,
      suspiciousInput: answer.suspicious_input,
      costUSD: run.costUSD,
      runner: runner.name,
      model: run.model
    };
  }

  /**
   * Why the files of a plan are refused, or nothing: a plan names a source file, a spec file too when the target
   * requires a regression test, every spec file matches the spec paths of the target, and every file passes the diff
   * gate
   *
   * @param {readonly string[]} files
   * @param {readonly string[]} testFiles
   * @param {IFixContext} context
   *
   * @returns {string | undefined}
   */
  private filesRefusalOf(files: readonly string[], testFiles: readonly string[], context: IFixContext): string | undefined {
    if (files.length === 0) {
      return 'the plan names no source file';
    }

    if (testFiles.length === 0 && context.settings.regressionTest === RegressionTestEnum.REQUIRED) {
      return 'the plan names no spec file, and the target requires a regression test';
    }

    const strayTests = testFiles.filter(file => !matchesAny(file, context.settings.testPaths));

    if (strayTests.length > 0) {
      return `spec files outside the spec paths: ${strayTests.join(', ')}`;
    }

    return diffRefusalOf([...files, ...testFiles], context.settings);
  }

  /**
   * Values of the template
   *
   * @param {IFixContext} context
   *
   * @returns {Record<string, string>}
   */
  private promptValues(context: IFixContext): Record<string, string> {
    const { target, settings, incident, worktree, conventions } = context;

    return {
      target: target.name,
      branch: worktree.branch,
      base_branch: settings.baseBranch,
      ticket: incident.ticketId,
      fingerprint: incident.fingerprint,
      service: incident.service,
      context: incident.context ?? '—',
      exception_type: incident.exceptionType ?? '—',
      count: String(incident.count),
      first_seen: incident.firstSeenAt,
      last_seen: incident.lastSeenAt,
      triage_reason: withoutFences(incident.reason ?? '—'),
      sample: withoutFences(incident.sample),
      stack: incident.stack ? withoutFences(incident.stack) : '—',
      conventions: conventions || '—',
      editable_paths: listOf(settings.editablePaths),
      owner_paths: listOf(settings.ownerPaths),
      test_paths: listOf(settings.testPaths),
      regression_test: regressionTestRule(settings.regressionTest)
    };
  }
}
