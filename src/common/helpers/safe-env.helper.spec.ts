import { afterEach, describe, expect, it, vi } from 'vitest';

import { safeEnvironment } from './safe-env.helper.js';

describe('safeEnvironment', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should keep the variables of the machine and leave out every token of the shell', () => {
    vi.stubEnv('PATH', '/usr/bin');
    vi.stubEnv('HOME', '/home/owner');
    vi.stubEnv('YOUTRACK_TOKEN', 'fake-youtrack');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'fake-bot');
    vi.stubEnv('GITHUB_TOKEN', 'fake-github');
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fake-oauth');

    const environment = safeEnvironment();

    expect(environment).toMatchObject({ PATH: '/usr/bin', HOME: '/home/owner' });
    expect(Object.keys(environment).filter(name => /TOKEN|KEY|SECRET/.test(name))).toEqual([]);
  });

  it('should give the SSH agent only when asked for it', () => {
    vi.stubEnv('SSH_AUTH_SOCK', '/home/owner/.ssh/agent.sock');

    expect(safeEnvironment()).not.toHaveProperty('SSH_AUTH_SOCK');
    expect(safeEnvironment(['SSH_AUTH_SOCK']).SSH_AUTH_SOCK).toBe('/home/owner/.ssh/agent.sock');
  });

  it('should leave out a variable that is not set', () => {
    vi.stubEnv('DOCKER_HOST', undefined);

    expect(safeEnvironment()).not.toHaveProperty('DOCKER_HOST');
  });
});
