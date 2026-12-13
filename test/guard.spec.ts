import { spawnSync } from 'node:child_process';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { temporaryFolder } from './helpers/temporary-folder.helper.js';

/**
 * The guard hook of the agent's profile
 *
 * @type {string}
 */
const GUARD = resolve(import.meta.dirname, '..', 'agent-home', 'hooks', 'guard.mjs');

/**
 * Exit code that refuses a call
 *
 * @type {number}
 */
const REFUSE = 2;

describe('guard hook of the agent', () => {
  let root: string;
  let repository: string;

  /**
   * Run the hook on one tool call as Claude Code does: the event on stdin, the settings of the run in the environment
   *
   * @param {string} tool
   * @param {Record<string, unknown>} input
   * @param {Record<string, string>} environment
   *
   * @returns {number | null} Exit code
   */
  function exitCodeOf(tool: string, input: Record<string, unknown>, environment: Record<string, string> = {}): number | null {
    const result = spawnSync(process.execPath, [GUARD], {
      input: JSON.stringify({ tool_name: tool, tool_input: input, cwd: repository }),
      env: { PATH: process.env.PATH ?? '', CHERGOVYI_REPOSITORY: repository, ...environment },
      encoding: 'utf8'
    });

    return result.status;
  }

  beforeAll(async () => {
    root = await temporaryFolder('guard');
    repository = join(root, 'repo');
    await mkdir(join(repository, 'src'), { recursive: true });
    await writeFile(join(repository, 'src', 'a.ts'), 'x');
    await writeFile(join(repository, '.env.example'), 'X=');
    await writeFile(join(root, 'key'), 'x');
    await symlink(join(root, 'key'), join(repository, 'src', 'link'));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  describe('reading files', () => {
    it('should allow a file, a search and a pattern inside the repository', () => {
      expect(exitCodeOf('Read', { file_path: join(repository, 'src', 'a.ts') })).toBe(0);
      expect(exitCodeOf('Read', { file_path: 'src/a.ts' })).toBe(0);
      expect(exitCodeOf('Grep', { pattern: 'x', path: join(repository, 'src') })).toBe(0);
      expect(exitCodeOf('Glob', { pattern: 'src/**/*.ts' })).toBe(0);
      expect(exitCodeOf('Read', { file_path: join(repository, '.env.example') })).toBe(0);
    });

    it('should judge a missing file by where it would be, also when the repository path holds a link', () => {
      expect(exitCodeOf('Read', { file_path: join(repository, 'src', 'missing.ts') })).toBe(0);
      expect(exitCodeOf('Read', { file_path: join(repository, 'new', 'deep', 'missing.ts') })).toBe(0);
      expect(exitCodeOf('Read', { file_path: join(root, 'missing.ts') })).toBe(REFUSE);
    });

    it('should refuse a path outside the repository, through .. or through a link', () => {
      expect(exitCodeOf('Read', { file_path: '/etc/hosts' })).toBe(REFUSE);
      expect(exitCodeOf('Read', { file_path: join(repository, '..', 'key') })).toBe(REFUSE);
      expect(exitCodeOf('Read', { file_path: join(repository, 'src', 'link') })).toBe(REFUSE);
      expect(exitCodeOf('Grep', { pattern: 'root', path: '/etc' })).toBe(REFUSE);
    });

    it('should refuse a pattern that leaves the folder it searches', () => {
      expect(exitCodeOf('Glob', { pattern: '/Users/**/*.pem' })).toBe(REFUSE);
      expect(exitCodeOf('Glob', { pattern: '../**' })).toBe(REFUSE);
      expect(exitCodeOf('Glob', { pattern: '~/.ssh/*' })).toBe(REFUSE);
      expect(exitCodeOf('Grep', { pattern: 'x', glob: '../*' })).toBe(REFUSE);
    });

    it('should refuse files of secrets', () => {
      expect(exitCodeOf('Read', { file_path: join(repository, '.env') })).toBe(REFUSE);
      expect(exitCodeOf('Read', { file_path: join(repository, '.env.local') })).toBe(REFUSE);
      expect(exitCodeOf('Grep', { pattern: 'TOKEN', glob: '**/.env*' })).toBe(REFUSE);
    });

    it('should refuse every read when the repository is unknown', () => {
      const result = spawnSync(process.execPath, [GUARD], {
        input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: '/x' } }),
        env: { PATH: process.env.PATH ?? '' },
        encoding: 'utf8'
      });

      expect(result.status).toBe(REFUSE);
      expect(result.stderr).toContain('the repository of the target is unknown');
    });
  });

  describe('writing', () => {
    /**
     * Paths a task that edits may write
     *
     * @type {Record<string, string>}
     */
    const EDITABLE: Record<string, string> = { CHERGOVYI_EDITABLE: 'src/**,!src/migrations/**' };

    it('should refuse every tool that writes when the task grants no paths', () => {
      for (const tool of ['Edit', 'Write', 'NotebookEdit', 'MultiEdit']) {
        expect(exitCodeOf(tool, { file_path: join(repository, 'src', 'a.ts') })).toBe(REFUSE);
      }

      expect(exitCodeOf('Edit', { file_path: join(repository, 'src', 'a.ts') }, { CHERGOVYI_EDITABLE: '!src/**' })).toBe(REFUSE);
    });

    it('should allow Edit, Write and MultiEdit of a file the patterns name, also a new one', () => {
      for (const tool of ['Edit', 'Write', 'MultiEdit']) {
        expect(exitCodeOf(tool, { file_path: join(repository, 'src', 'a.ts') }, EDITABLE)).toBe(0);
      }

      expect(exitCodeOf('Write', { file_path: 'src/new/b.ts' }, EDITABLE)).toBe(0);
    });

    it('should refuse a file outside the patterns or in an excluding one', () => {
      expect(exitCodeOf('Write', { file_path: join(repository, 'index.ts') }, EDITABLE)).toBe(REFUSE);
      expect(exitCodeOf('Write', { file_path: join(repository, 'src', 'migrations', '1.ts') }, EDITABLE)).toBe(REFUSE);
    });

    it('should refuse a path outside the folder, through .. or through a link', () => {
      expect(exitCodeOf('Write', { file_path: join(root, 'key') }, { CHERGOVYI_EDITABLE: '**' })).toBe(REFUSE);
      expect(exitCodeOf('Write', { file_path: 'src/../../key' }, EDITABLE)).toBe(REFUSE);
      expect(exitCodeOf('Edit', { file_path: join(repository, 'src', 'link') }, EDITABLE)).toBe(REFUSE);
    });

    it('should never write secrets, git, the settings of Claude Code or CI, whatever the patterns say', () => {
      for (const file of ['src/.env', '.env.local', '.git/config', '.claude/settings.json', '.github/workflows/ci.yml']) {
        expect(exitCodeOf('Write', { file_path: file }, { CHERGOVYI_EDITABLE: '**,src/**,.git/**,.claude/**,.github/**,.env*' })).toBe(
          REFUSE
        );
      }
    });

    it('should refuse NotebookEdit even with patterns', () => {
      expect(exitCodeOf('NotebookEdit', { notebook_path: 'src/a.ipynb' }, { CHERGOVYI_EDITABLE: '**' })).toBe(REFUSE);
    });

    it('should refuse a write without a path or an unknown folder', () => {
      expect(exitCodeOf('Write', {}, EDITABLE)).toBe(REFUSE);
    });
  });

  describe('shell', () => {
    it('should allow reading the history of the repository', () => {
      expect(exitCodeOf('Bash', { command: 'git log -5 --oneline' })).toBe(0);
      expect(exitCodeOf('Bash', { command: 'git log HEAD~3..HEAD' })).toBe(0);
      expect(exitCodeOf('Bash', { command: 'git show HEAD:src/a.ts' })).toBe(0);
      expect(exitCodeOf('Bash', { command: 'git blame src/a.ts' })).toBe(0);
    });

    it('should refuse options of git that write, run a program or leave the repository', () => {
      for (const command of [
        'git log --output=x',
        'git log -p --ext-diff',
        'git log --textconv',
        'git -c core.pager=sh log',
        'git log -C /etc',
        'git show --no-index a b'
      ]) {
        expect(exitCodeOf('Bash', { command })).toBe(REFUSE);
      }
    });

    it('should refuse other commands, chains and redirection', () => {
      for (const command of ['ls', 'cat .env', 'git log; cat x', 'git log | sh', 'git log > x', 'git log $(id)', 'git push']) {
        expect(exitCodeOf('Bash', { command })).toBe(REFUSE);
      }
    });
  });

  describe('MCP tools', () => {
    it('should allow Loki only when the watcher granted it', () => {
      expect(exitCodeOf('mcp__loki__loki_query', {}, { CHERGOVYI_ALLOWED_MCP: 'mcp__loki__' })).toBe(0);
      expect(exitCodeOf('mcp__loki__loki_query', {})).toBe(REFUSE);
    });

    it('should refuse YouTrack, Context7 and a server the watcher did not grant', () => {
      expect(exitCodeOf('mcp__youtrack__create_issue', {})).toBe(REFUSE);
      expect(exitCodeOf('mcp__context7__query-docs', {})).toBe(REFUSE);
      expect(exitCodeOf('mcp__shop-db__list', {})).toBe(REFUSE);
    });

    it('should allow a server the watcher granted', () => {
      expect(exitCodeOf('mcp__shop-db__list', {}, { CHERGOVYI_ALLOWED_MCP: 'mcp__shop-db__' })).toBe(0);
      expect(exitCodeOf('mcp__other__list', {}, { CHERGOVYI_ALLOWED_MCP: 'mcp__shop-db__' })).toBe(REFUSE);
    });
  });
});
