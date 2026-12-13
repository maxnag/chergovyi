import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import { withoutTrailingSlash } from '../../../common/helpers/url.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { ClaudeRunner } from '../../agent/services/claude.runner.js';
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
 * Tools of sorting: reading the code of the repository and its history, and Loki. Nothing writes, nothing reaches
 * another system: the agent reads untrusted log text, so it gets no tool that acts. The target may add the read tools
 * of its own MCP servers
 *
 * @type {readonly string[]}
 */
const ALLOWED_TOOLS: readonly string[] = [
  'Read',
  'Glob',
  'Grep',
  'Bash(git log *)',
  'Bash(git show *)',
  'Bash(git blame *)',
  'mcp__loki__*'
];

/**
 * Version of JSON Schema for the answer: Claude Code refuses the default of Zod, draft 2020-12, before the run starts
 *
 * @type {string}
 */
const JSON_SCHEMA_TARGET = 'draft-07';

/**
 * Tools sorting never gets, whatever a setting allows
 *
 * @type {readonly string[]}
 */
const DISALLOWED_TOOLS: readonly string[] = [
  'Edit',
  'Write',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'mcp__youtrack__*',
  'mcp__context7__*',
  'mcp__github__*'
];

/**
 * Asks the agent what an incident is. The agent only proposes: its answer is checked, masked and made inert here,
 * and the watcher makes the ticket from it
 */
@Injectable()
export class TriageAgent {
  /**
   * @param {ClaudeRunner} claudeRunner
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly claudeRunner: ClaudeRunner,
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
    const run = await this.claudeRunner.run({
      prompt,
      cwd: target.repositoryPath,
      model: this.configService.get('TRIAGE_MODEL', { infer: true }),
      allowedTools: [...ALLOWED_TOOLS, ...target.agent.allowedTools],
      disallowedTools: [...DISALLOWED_TOOLS, ...target.agent.disallowedTools],
      extraMCPConfigs: target.agent.mcpConfigs.map(path => resolveSettingPath(join(target.repositoryPath, path))),
      jsonSchema: z.toJSONSchema(triageAnswerSchema, { target: JSON_SCHEMA_TARGET }),
      lokiURL: this.lokiURLForMCP(lokiURL)
    });

    if (run.structuredOutput === undefined) {
      throw new Error(`Sorting gave no answer: ${run.problem ?? 'unknown'}`);
    }

    const answer = triageAnswerSchema.parse(run.structuredOutput);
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
      costUSD: run.costUSD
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

  /**
   * The Loki MCP server runs in a container: a loopback address of Loki becomes `LOKI_MCP_HOST`
   *
   * @param {string} lokiURL
   *
   * @returns {string}
   */
  private lokiURLForMCP(lokiURL: string): string {
    const url = new URL(lokiURL);

    if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      url.hostname = this.configService.get('LOKI_MCP_HOST', { infer: true });
    }

    return withoutTrailingSlash(url.toString());
  }
}
