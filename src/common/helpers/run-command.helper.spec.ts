import { describe, expect, it } from 'vitest';

import { runCommand } from './run-command.helper.js';

describe('runCommand', () => {
  it('should give the output and the exit code of a program', async () => {
    const result = await runCommand({
      argv: [process.execPath, '-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'],
      cwd: process.cwd(),
      timeoutMs: 10_000
    });

    expect(result).toEqual({ code: 3, stdout: 'out', stderr: 'err', timedOut: false, aborted: false });
  });

  it('should pass the arguments without a shell', async () => {
    const result = await runCommand({
      argv: [process.execPath, '-e', 'process.stdout.write(process.argv[1])', '$(echo no); rm -rf x'],
      cwd: process.cwd(),
      timeoutMs: 10_000
    });

    expect(result.stdout).toBe('$(echo no); rm -rf x');
  });

  it('should pass only the given environment', async () => {
    const result = await runCommand({
      argv: [process.execPath, '-e', 'process.stdout.write(String(process.env.ONLY ?? "") + "|" + String(process.env.HOME ?? ""))'],
      cwd: process.cwd(),
      timeoutMs: 10_000,
      env: { ONLY: 'yes' }
    });

    expect(result.stdout).toBe('yes|');
  });

  it('should stop a program that passes the timeout', async () => {
    const result = await runCommand({ argv: [process.execPath, '-e', 'setTimeout(() => {}, 10_000)'], cwd: process.cwd(), timeoutMs: 200 });

    expect(result.timedOut).toBe(true);
  });

  it('should stop a program when the signal is aborted, and not count it as a timeout', async () => {
    const controller = new AbortController();
    const running = runCommand({
      argv: [process.execPath, '-e', 'setTimeout(() => {}, 10_000)'],
      cwd: process.cwd(),
      timeoutMs: 10_000,
      signal: controller.signal
    });

    controller.abort();

    expect(await running).toMatchObject({ aborted: true, timedOut: false, code: null });
  });

  it('should fail when the program cannot start', async () => {
    await expect(runCommand({ argv: ['chergovyi-no-such-program'], cwd: process.cwd(), timeoutMs: 1000 })).rejects.toThrow(
      'chergovyi-no-such-program could not start'
    );
    await expect(runCommand({ argv: [], cwd: process.cwd(), timeoutMs: 1000 })).rejects.toThrow('A command needs a program');
  });
});
