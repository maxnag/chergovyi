import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deployTargetFixture } from '../../../../test/fixtures/deploy-target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import type { ICommandResult } from '../../../common/interfaces/command.interface.js';
import { ProjectCopyService } from './project-copy.service.js';

vi.mock('../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));

/**
 * A full commit id
 *
 * @type {string}
 */
const COMMIT = 'a'.repeat(40);

/**
 * A result of git
 *
 * @param {number} code
 * @param {string} stdout
 * @param {string} stderr
 *
 * @returns {ICommandResult}
 */
function git(code: number, stdout = '', stderr = ''): ICommandResult {
  return { code, stdout, stderr, timedOut: false };
}

/**
 * The git commands run, without the program
 *
 * @returns {string[]}
 */
function commands(): string[] {
  return vi.mocked(runCommand).mock.calls.map(([request]) => request.argv.slice(1).join(' '));
}

describe('ProjectCopyService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: ProjectCopyService;
  const target = deployTargetFixture();

  beforeEach(async () => {
    vi.mocked(runCommand).mockReset();
    vi.mocked(runCommand).mockResolvedValue(git(0));

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ COMMAND_TIMEOUT_MS: 1000 }));
    moduleFixture = await Test.createTestingModule({
      providers: [ProjectCopyService, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(ProjectCopyService);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should fetch the base and the tags in the folder, giving only fetch the SSH agent and never a prompt or a token', async () => {
    vi.stubEnv('SSH_AUTH_SOCK', '/home/owner/.ssh/agent.sock');
    vi.stubEnv('GITHUB_TOKEN', 'fake-github');

    await subjectUnderTest.fetchTags(target);
    await subjectUnderTest.isDirty(target);

    expect(commands()).toEqual(['fetch --tags origin main', 'status --porcelain']);

    for (const [request] of vi.mocked(runCommand).mock.calls) {
      expect(request.cwd).toBe('/srv/shop');
      expect(request.env?.GIT_TERMINAL_PROMPT).toBe('0');
      expect(request.env).not.toHaveProperty('GITHUB_TOKEN');
      expect(Boolean(request.env?.SSH_AUTH_SOCK)).toBe(request.argv[1] === 'fetch');
    }
  });

  it('should read the tags of releases merged into the base, newest first', async () => {
    vi.mocked(runCommand).mockResolvedValue(
      git(
        0,
        [
          ['v1.2.0', 'c120', '', '2026-01-02T10:00:00Z', ''],
          ['v1.3.0', 'c130', '', '2026-01-03T10:00:00Z', ''],
          ['nightly', 'c0', '', '2026-01-04T10:00:00Z', '']
        ]
          .map(fields => fields.join('\0'))
          .join('\n')
      )
    );

    const tags = await subjectUnderTest.findReleaseTags(target);

    expect(commands()[0]).toMatch(/^for-each-ref --merged=refs\/remotes\/origin\/main --format=\S+ refs\/tags$/);
    expect(tags.map(tag => tag.tag)).toEqual(['v1.3.0', 'v1.2.0']);
  });

  it('should tell the branch of HEAD, and none when it is detached', async () => {
    vi.mocked(runCommand)
      .mockResolvedValueOnce(git(0, `${COMMIT}\n`))
      .mockResolvedValueOnce(git(0, 'feature/cart\n'));

    expect(await subjectUnderTest.findHead(target)).toEqual({ commit: COMMIT, branch: 'feature/cart' });

    vi.mocked(runCommand)
      .mockResolvedValueOnce(git(0, `${COMMIT}\n`))
      .mockResolvedValueOnce(git(1));

    expect(await subjectUnderTest.findHead(target)).toEqual({ commit: COMMIT, branch: undefined });
  });

  it('should resolve a tag by its full ref and a commit id as it is', async () => {
    vi.mocked(runCommand).mockResolvedValue(git(0, `${COMMIT}\n`));

    await subjectUnderTest.findCommit(target, 'v1.3.0');
    await subjectUnderTest.findCommit(target, COMMIT);

    expect(commands()).toEqual([`rev-parse --verify --quiet refs/tags/v1.3.0^{commit}`, `rev-parse --verify --quiet ${COMMIT}^{commit}`]);
  });

  it('should tell a folder with changes from a clean one', async () => {
    vi.mocked(runCommand).mockResolvedValueOnce(git(0, ' M src/a.ts\n?? notes.txt\n')).mockResolvedValueOnce(git(0, '\n'));

    expect(await subjectUnderTest.isDirty(target)).toBe(true);
    expect(await subjectUnderTest.isDirty(target)).toBe(false);
  });

  it('should stash changed and untracked files with the message, and nothing else', async () => {
    await subjectUnderTest.stash(target, 'chergovyi: before v1.3.0 (main)');

    expect(vi.mocked(runCommand).mock.calls[0]?.[0].argv).toEqual([
      'git',
      'stash',
      'push',
      '--include-untracked',
      '--message',
      'chergovyi: before v1.3.0 (main)'
    ]);
  });

  it('should list the files that differ between two commits', async () => {
    vi.mocked(runCommand).mockResolvedValue(git(0, 'src/a.ts\0pnpm-lock.yaml\0'));

    expect(await subjectUnderTest.findChangedFiles(target, 'c120', 'c130')).toEqual(['src/a.ts', 'pnpm-lock.yaml']);
    expect(commands()[0]).toBe('diff --name-only -z --no-renames c120 c130 --');
  });

  it('should read a file in a commit, and nothing when the commit has no such file', async () => {
    vi.mocked(runCommand).mockResolvedValueOnce(git(0, '{"version":"1.3.0"}\n'));
    vi.mocked(runCommand).mockResolvedValueOnce(git(128, '', "fatal: path 'packages/db/package.json' does not exist"));

    expect(await subjectUnderTest.readFileAt(target, COMMIT, 'packages/db/package.json')).toBe('{"version":"1.3.0"}\n');
    expect(await subjectUnderTest.readFileAt(target, COMMIT, 'packages/db/package.json')).toBeUndefined();
    expect(commands()).toEqual([`show ${COMMIT}:packages/db/package.json`, `show ${COMMIT}:packages/db/package.json`]);
  });

  it('should read a file only by a full commit id', async () => {
    await expect(subjectUnderTest.readFileAt(target, 'main', 'package.json')).rejects.toThrow('main is not a commit id');
    await expect(subjectUnderTest.readFileAt(target, '--output=x', 'package.json')).rejects.toThrow('is not a commit id');
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('should move HEAD detached to a commit id, and refuse anything else', async () => {
    await subjectUnderTest.switchDetached(target, COMMIT);

    expect(commands()).toEqual([`switch --detach ${COMMIT}`]);
    await expect(subjectUnderTest.switchDetached(target, 'main')).rejects.toThrow('main is not a commit id');
    await expect(subjectUnderTest.switchDetached(target, '--orphan')).rejects.toThrow('is not a commit id');
    expect(commands()).toHaveLength(1);
  });

  it('should fail with the end of the output of git, without the path of the folder', async () => {
    vi.mocked(runCommand).mockResolvedValue(git(128, '', 'fatal: /srv/shop/.git/index.lock: File exists'));

    await expect(subjectUnderTest.stash(target, 'message')).rejects.toThrow(
      'git stash ended with code 128: fatal: ./.git/index.lock: File exists'
    );
  });
});
