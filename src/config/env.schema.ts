import { z } from 'zod';

import { withoutTrailingSlash } from '../common/helpers/url.helper.js';
import { AgentRunnerNameEnum } from '../modules/agent/enums/agent-runner-name.enum.js';
import { LogLevelEnum } from '../modules/logging/enums/log-level.enum.js';

/**
 * Treat an empty value (`KEY=` in `.env`) as a missing one
 *
 * @param {unknown} value
 *
 * @returns {unknown}
 */
function emptyToUndefined(value: unknown): unknown {
  return value === '' ? undefined : value;
}

/**
 * Optional string variable: an empty value counts as missing
 *
 * @returns {z.ZodPipe}
 */
function optionalString() {
  return z.preprocess(emptyToUndefined, z.string().min(1).optional());
}

/**
 * Positive integer read from a string variable, with a default
 *
 * @param {number} fallback
 *
 * @returns {z.ZodDefault}
 */
function positiveInt(fallback: number) {
  return z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(fallback));
}

/**
 * Environment of the watcher. Every duration is in milliseconds
 */
export const envSchema = z
  .object({
    NODE_ENV: z.preprocess(emptyToUndefined, z.enum(['development', 'production', 'test']).default('production')),

    LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(LogLevelEnum).default(LogLevelEnum.INFO)),

    /** Targets file, relative to the repository root or absolute */
    CHERGOVYI_TARGETS_FILE: z.preprocess(emptyToUndefined, z.string().default('config/targets.local.json')),

    /** Folder of the journal, the cursors and the pause file, relative to the repository root or absolute */
    CHERGOVYI_STATE_DIR: z.preprocess(emptyToUndefined, z.string().default('state')),

    /** 30 seconds */
    POLL_INTERVAL_MS: positiveInt(30_000),

    /** 10 seconds — a Loki query reaches this far behind the cursor: lines arrive late */
    LOKI_OVERLAP_MS: positiveInt(10_000),

    /** 1 minute — a new error waits this long for its repeats before it is sorted */
    GROUP_WINDOW_MS: positiveInt(60_000),

    /** 5 seconds */
    HTTP_TIMEOUT_MS: positiveInt(5_000),

    /** 30 seconds — a command that reports an address of the target */
    COMMAND_TIMEOUT_MS: positiveInt(30_000),

    /** 5 minutes — addresses found by a command are asked again after this */
    DISCOVERY_TTL_MS: positiveInt(300_000),

    /** 10 minutes — one run of the agent */
    AGENT_TIMEOUT_MS: positiveInt(600_000),

    /** Runs of the agent in a sliding hour, all targets together */
    AGENT_RUNS_PER_HOUR: positiveInt(6),

    /** Attempts to sort one fingerprint before it is left for the owner */
    TRIAGE_MAX_ATTEMPTS: positiveInt(2),

    AGENT_MAX_TURNS: positiveInt(30),

    AGENT_MAX_BUDGET_USD: z.preprocess(emptyToUndefined, z.coerce.number().positive().default(0.5)),

    /** Runner of sorting */
    TRIAGE_RUNNER: z.preprocess(emptyToUndefined, z.enum(AgentRunnerNameEnum).default(AgentRunnerNameEnum.CLAUDE_CODE)),

    /** An alias (`haiku`) follows the newest version; a full model id pins one */
    TRIAGE_MODEL: z.preprocess(emptyToUndefined, z.string().default('haiku')),

    /** Host that replaces a loopback address of Loki for the Loki MCP server, which runs in a container */
    LOKI_MCP_HOST: z.preprocess(emptyToUndefined, z.string().default('host.docker.internal')),

    /** 1 hour — one message and one ticket comment per fingerprint at most this often */
    REPEAT_NOTICE_MS: positiveInt(3_600_000),

    /** Health checks that must fail in a row before the target counts as down */
    HEALTH_FAILURES_TO_ALERT: positiveInt(2),

    CLAUDE_CODE_OAUTH_TOKEN: optionalString(),

    ANTHROPIC_API_KEY: optionalString(),

    /** Base address of YouTrack, without a trailing slash */
    YOUTRACK_URL: z.preprocess(emptyToUndefined, z.url().optional()),

    YOUTRACK_TOKEN: optionalString(),

    TELEGRAM_BOT_TOKEN: optionalString(),

    TELEGRAM_CHAT_ID: optionalString()
  })
  .transform(env => ({ ...env, YOUTRACK_URL: env.YOUTRACK_URL ? withoutTrailingSlash(env.YOUTRACK_URL) : undefined }));

export type IEnv = z.infer<typeof envSchema>;
