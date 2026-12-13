import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { withoutFences } from '../../incidents/helpers/fence.helper.js';

/**
 * Longest text of the conventions in a prompt
 *
 * @type {number}
 */
const MAX_LENGTH = 20_000;

/**
 * Folder of the rules of a project for Claude Code, relative to its root
 *
 * @type {string}
 */
const RULES_FOLDER = join('.claude', 'rules');

/**
 * Text of a file, or nothing when it cannot be read
 *
 * @param {string} path
 *
 * @returns {Promise<string | undefined>}
 */
async function textOf(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Markdown files of the rules folder of a project, in the order of their names
 *
 * @param {string} root
 *
 * @returns {Promise<string[]>}
 */
async function rulesOf(root: string): Promise<string[]> {
  try {
    const names = await readdir(join(root, RULES_FOLDER));

    return names
      .filter(name => name.endsWith('.md'))
      .sort((a, b) => a.localeCompare(b))
      .map(name => join(RULES_FOLDER, name));
  } catch {
    return [];
  }
}

/**
 * Conventions of a project for the prompt of a fix: its `CLAUDE.md` and `.claude/rules/*.md`, which Claude Code does not
 * load for the agent, then the owner's files the target names. Each under its name, safe inside a fenced block, the
 * whole clipped to `MAX_LENGTH`
 *
 * @param {string} root Worktree of the fix
 * @param {readonly string[]} conventionFiles Absolute paths
 *
 * @returns {Promise<string>} Empty when there is nothing
 */
export async function readConventions(root: string, conventionFiles: readonly string[]): Promise<string> {
  const projectFiles = ['CLAUDE.md', ...(await rulesOf(root))];
  const sections = await Promise.all([
    ...projectFiles.map(async name => [name, await textOf(join(root, name))] as const),
    ...conventionFiles.map(async path => [path.split('/').pop() ?? path, await textOf(path)] as const)
  ]);
  const text = sections
    .filter((section): section is readonly [string, string] => Boolean(section[1]?.trim()))
    .map(([name, content]) => `# File ${name}\n\n${withoutFences(content.trim())}`)
    .join('\n\n');

  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}
