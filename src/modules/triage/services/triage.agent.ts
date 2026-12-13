import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { AgentAbilityEnum } from '../../agent/enums/agent-ability.enum.js';
import { AgentTaskEnum } from '../../agent/enums/agent-task.enum.js';
import { AgentRunnersService } from '../../agent/services/agent-runners.service.js';
import { withoutFences } from '../../incidents/helpers/fence.helper.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { inertMarkdown } from '../../tickets/helpers/inert-markdown.helper.js';
import { placeInRepository } from '../helpers/place.helper.js';
import { renderTemplate } from '../helpers/template.helper.js';
import type { ITriageResult } from '../interfaces/triage-result.interface.js';
import { triageAnswerSchema } from '../schemas/triage-answer.schema.js';

/**
 * Template of the sorting task
 *
 * @type {string}
 */
const PROMPT_FILE = fileURLToPath(new URL('../prompts/triage.md', import.meta.url));

/**
 * What sorting may do: read the code of the repository, its history and the logs. The target may add the read tools of
 * its own MCP servers
 *
 * @type {readonly AgentAbilityEnum[]}
 */
const ABILITIES: readonly AgentAbilityEnum[] = [
  AgentAbilityEnum.READ_REPOSITORY,
  AgentAbilityEnum.READ_GIT_HISTORY,
  AgentAbilityEnum.READ_LOGS
];

/**
 * Asks the agent what an incident is. The agent only proposes: its answer is checked, masked and made inert here,
 * and the watcher makes the ticket from it
 */
@Injectable()
export class TriageAgent {
  /**
   * @param {AgentRunnersService} agentRunnersService
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly agentRunnersService: AgentRunnersService,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Sort one incident
   *
   * @param {ITarget} target
   * @param {IIncident} incident
   * @param {string} lokiURL Address of the target's Loki
   *
   * @throws {Error} When the run gives no valid answer
   *
   * @returns {Promise<ITriageResult>}
   */
  async processIncident(target: ITarget, incident: IIncident, lokiURL: string): Promise<ITriageResult> {
    const prompt = renderTemplate(await readFile(PROMPT_FILE, 'utf8'), this.promptValues(target, incident));
    const runner = this.agentRunnersService.forTask(AgentTaskEnum.TRIAGE);
    const run = await runner.run({
      task: AgentTaskEnum.TRIAGE,
      prompt,
      cwd: target.repositoryPath,
      limits: {
        maxTurns: this.configService.get('AGENT_MAX_TURNS', { infer: true }),
        maxBudgetUSD: this.configService.get('AGENT_MAX_BUDGET_USD', { infer: true }),
        timeoutMs: this.configService.get('AGENT_TIMEOUT_MS', { infer: true })
      },
      abilities: ABILITIES,
      answerSchema: triageAnswerSchema,
      model: this.configService.get('TRIAGE_MODEL', { infer: true }),
      targetTools: {
        mcpConfigs: target.agent.mcpConfigs.map(path => resolveSettingPath(join(target.repositoryPath, path))),
        allowedTools: target.agent.allowedTools,
        disallowedTools: target.agent.disallowedTools
      },
      logsURL: lokiURL
    });
    const { answer } = run;

    if (!answer) {
      throw new Error(`Sorting gave no answer: ${run.problem ?? 'unknown'}`);
    }

    const place = await placeInRepository(target.repositoryPath, answer.suspect_file, answer.suspect_line);

    return {
      verdict: answer.verdict,
      reason: inertMarkdown(place ? `${answer.reason} (${place})` : answer.reason),
      summary: inertMarkdown(answer.summary.split('\n')[0] ?? ''),
      description: {
        whatHappens: inertMarkdown(answer.description.what_happens),
        where: inertMarkdown(answer.description.where),
        why: inertMarkdown(answer.description.why),
        fixIdea: inertMarkdown(answer.description.fix_idea)
      },
      place,
      suspiciousInput: answer.suspicious_input,
      costUSD: run.costUSD,
      runner: runner.name,
      model: run.model
    };
  }

  /**
   * Values of the template
   *
   * @param {ITarget} target
   * @param {IIncident} incident
   *
   * @returns {Record<string, string>}
   */
  private promptValues(target: ITarget, incident: IIncident): Record<string, string> {
    return {
      target: target.name,
      kind: incident.kind,
      fingerprint: incident.fingerprint,
      service: incident.service,
      context: incident.context ?? '—',
      exception_type: incident.exceptionType ?? '—',
      count: String(incident.count),
      first_seen: incident.firstSeenAt,
      last_seen: incident.lastSeenAt,
      request_ids: incident.requestIds.join(', ') || '—',
      sample: withoutFences(incident.sample),
      stack: incident.stack ? withoutFences(incident.stack) : '—',
      loki_selector: target.loki.selector
    };
  }
}
