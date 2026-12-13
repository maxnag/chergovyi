import { describe, expect, it } from 'vitest';

import { envSchema } from './env.schema.js';

describe('envSchema', () => {
  it('should fill the defaults of an empty environment', () => {
    expect(envSchema.parse({})).toMatchObject({
      NODE_ENV: 'production',
      LOG_LEVEL: 'info',
      CHERGOVYI_TARGETS_FILE: 'config/targets.local.json',
      CHERGOVYI_STATE_DIR: 'state',
      POLL_INTERVAL_MS: 30_000,
      GROUP_WINDOW_MS: 60_000,
      AGENT_RUNS_PER_HOUR: 6,
      AGENT_MAX_BUDGET_USD: 0.5,
      TRIAGE_RUNNER: 'claude-code',
      TRIAGE_MODEL: 'haiku',
      LOKI_MCP_HOST: 'host.docker.internal'
    });
  });

  it('should fill the defaults of the plan and the fix', () => {
    expect(envSchema.parse({})).toMatchObject({
      PLAN_RUNNER: 'claude-code',
      PLAN_MODEL: 'sonnet',
      FIX_RUNNER: 'claude-code',
      FIX_MODEL: 'sonnet',
      FIX_MAX_TURNS: 60,
      FIX_MAX_BUDGET_USD: 2,
      FIX_TIMEOUT_MS: 1_200_000,
      FIX_CHECK_TIMEOUT_MS: 600_000,
      FIX_MAX_ATTEMPTS: 2,
      FIX_RUNS_PER_DAY: 3,
      FIX_MAX_OPEN: 3,
      CHERGOVYI_WORKTREES_DIR: '~/.chergovyi/worktrees'
    });
    expect(envSchema.parse({ CONTEXT7_API_KEY: '' }).CONTEXT7_API_KEY).toBeUndefined();
  });

  it('should treat an empty value as not set', () => {
    const env = envSchema.parse({
      POLL_INTERVAL_MS: '',
      TRIAGE_RUNNER: '',
      TRIAGE_MODEL: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      YOUTRACK_URL: ''
    });

    expect(env.POLL_INTERVAL_MS).toBe(30_000);
    expect(env.TRIAGE_RUNNER).toBe('claude-code');
    expect(env.TRIAGE_MODEL).toBe('haiku');
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(env.YOUTRACK_URL).toBeUndefined();
  });

  it('should read numbers from strings', () => {
    expect(envSchema.parse({ POLL_INTERVAL_MS: '5000', AGENT_MAX_BUDGET_USD: '0.25' })).toMatchObject({
      POLL_INTERVAL_MS: 5000,
      AGENT_MAX_BUDGET_USD: 0.25
    });
  });

  it('should drop the trailing slash of the YouTrack address', () => {
    expect(envSchema.parse({ YOUTRACK_URL: 'https://tracker.example/' }).YOUTRACK_URL).toBe('https://tracker.example');
  });

  it('should refuse a wrong value', () => {
    expect(() => envSchema.parse({ POLL_INTERVAL_MS: '0' })).toThrow();
    expect(() => envSchema.parse({ POLL_INTERVAL_MS: '1.5' })).toThrow();
    expect(() => envSchema.parse({ NODE_ENV: 'staging' })).toThrow();
    expect(() => envSchema.parse({ YOUTRACK_URL: 'not an address' })).toThrow();
    expect(() => envSchema.parse({ TRIAGE_RUNNER: 'other' })).toThrow();
    expect(() => envSchema.parse({ FIX_RUNNER: 'other' })).toThrow();
    expect(() => envSchema.parse({ FIX_MAX_ATTEMPTS: '0' })).toThrow();
  });
});
