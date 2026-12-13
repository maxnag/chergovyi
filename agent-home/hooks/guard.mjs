import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, matchesGlob, relative, resolve, sep } from 'node:path';

/**
 * PreToolUse hook of the on-call agent: the second wall behind its permissions. The agent reads untrusted text, so
 * whatever its permissions allow, this hook refuses any write the task did not grant, any read outside the repository
 * of the target, any file of secrets, any shell command but reading git history, and any MCP tool the watcher did not
 * grant. Exit code 2 refuses the call and shows the reason to the agent.
 *
 * The watcher sets CHERGOVYI_REPOSITORY (the repository or worktree the agent may read), CHERGOVYI_EDITABLE (glob
 * patterns of the files it may change, relative to that folder, separated by commas; a pattern that starts with `!`
 * excludes what it matches; no plain pattern — nothing) and
 * CHERGOVYI_ALLOWED_MCP (prefixes of the MCP tools it may call, separated by commas).
 */

/**
 * Exit code that refuses a tool call
 *
 * @type {number}
 */
const REFUSE = 2;

/**
 * Tools that write files, within the editable paths of the task
 *
 * @type {ReadonlySet<string>}
 */
const WRITING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);

/**
 * Tools that are refused whatever the task grants
 *
 * @type {ReadonlySet<string>}
 */
const REFUSED_TOOLS = new Set(['NotebookEdit']);

/**
 * Folders write never enters, whatever the patterns say: git itself, the settings of Claude Code and CI
 *
 * @type {ReadonlySet<string>}
 */
const UNWRITABLE_FOLDERS = new Set(['.git', '.claude', '.github']);

/**
 * Tools that read files
 *
 * @type {ReadonlySet<string>}
 */
const READING_TOOLS = new Set(['Read', 'Glob', 'Grep']);

/**
 * The only shell commands: reading the history of the repository
 *
 * @type {RegExp}
 */
const ALLOWED_SHELL = /^git\s+(log|show|blame)(\s|$)/;

/**
 * Parts of a shell command that are refused anywhere in it: chaining and redirection, options of git that write a
 * file, run a program or leave the repository, and files of secrets
 *
 * @type {readonly RegExp[]}
 */
const REFUSED_SHELL = [
  /[;&|`\n]|\$\(|>|</,
  /(^|\s)(--output|--ext-diff|--textconv|--no-index|--exec|--upload-pack|--git-dir|--work-tree|-c|-C|-O)(\s|=|$)/,
  /\.env\b/
];

/**
 * The folder the agent may read, resolved through links; undefined when it is unknown
 *
 * @param {string | undefined} cwd
 *
 * @returns {string | undefined}
 */
function rootOf(cwd) {
  const folder = process.env.CHERGOVYI_REPOSITORY || cwd;

  try {
    return folder ? realpathSync(folder) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A path with its links resolved; for a path that does not exist, the nearest folder above it that exists is resolved
 * and the rest is added to it, so a missing file is judged by where it would be
 *
 * @param {string} full
 *
 * @returns {string}
 */
function realOf(full) {
  const rest = [];
  let current = full;

  for (;;) {
    try {
      return join(realpathSync(current), ...rest);
    } catch {
      const parent = dirname(current);

      if (parent === current) {
        return full;
      }

      rest.unshift(basename(current));
      current = parent;
    }
  }
}

/**
 * Whether a path lies inside the root, after links are resolved
 *
 * @param {string} root
 * @param {string} path
 *
 * @returns {boolean}
 */
function isInside(root, path) {
  const inside = relative(root, realOf(resolve(root, path)));

  return inside === '' || (!inside.startsWith(`..${sep}`) && inside !== '..' && !isAbsolute(inside));
}

/**
 * Whether a glob pattern may reach outside the folder it searches
 *
 * @param {unknown} pattern
 *
 * @returns {boolean}
 */
function isEscapingPattern(pattern) {
  if (typeof pattern !== 'string') {
    return false;
  }

  return isAbsolute(pattern) || pattern.startsWith('~') || pattern.split(/[\\/]/).includes('..');
}

/**
 * Whether a path is a file of secrets: `.env` or `.env.<name>`, but not `.env.example`
 *
 * @param {unknown} path
 *
 * @returns {boolean}
 */
function isSecretFile(path) {
  if (typeof path !== 'string' || path === '') {
    return false;
  }

  const name = basename(path);

  return (name === '.env' || name.startsWith('.env.')) && name !== '.env.example';
}

/**
 * Why a file tool is refused, or nothing when it may run
 *
 * @param {Record<string, unknown>} input
 * @param {string | undefined} root
 *
 * @returns {string | undefined}
 */
function readingRefusalOf(input, root) {
  if (!root) {
    return 'the repository of the target is unknown';
  }

  const paths = [input.file_path, input.path].filter(path => typeof path === 'string' && path !== '');

  if (paths.some(path => !isInside(root, path)) || [input.pattern, input.glob].some(isEscapingPattern)) {
    return 'only files inside the repository of the target are read';
  }

  if ([...paths, input.glob, input.pattern].some(isSecretFile) || String(input.glob ?? '').includes('.env')) {
    return 'files of secrets are never read';
  }

  return undefined;
}

/**
 * Mark of a pattern that excludes
 *
 * @type {string}
 */
const EXCLUDE = '!';

/**
 * Patterns of the files the task may change, and those it may not
 *
 * @returns {{ included: string[], excluded: string[] }}
 */
function editablePatterns() {
  const patterns = (process.env.CHERGOVYI_EDITABLE ?? '')
    .split(',')
    .map(pattern => pattern.trim())
    .filter(Boolean);

  return {
    included: patterns.filter(pattern => !pattern.startsWith(EXCLUDE)),
    excluded: patterns.filter(pattern => pattern.startsWith(EXCLUDE)).map(pattern => pattern.slice(EXCLUDE.length))
  };
}

/**
 * Why write is refused, or nothing when it may run: the task grants writes, the path after its links are resolved
 * lies inside the folder, matches one of the patterns and none of the excluding ones, enters no forbidden folder and
 * is no file of secrets
 *
 * @param {Record<string, unknown>} input
 * @param {string | undefined} root
 *
 * @returns {string | undefined}
 */
function writingRefusalOf(input, root) {
  const { included, excluded } = editablePatterns();

  if (included.length === 0) {
    return 'this task does not write files';
  }

  if (!root || typeof input.file_path !== 'string' || input.file_path === '') {
    return 'the folder of the task or the path of the file is unknown';
  }

  if (!isInside(root, input.file_path)) {
    return 'only files inside the folder of the task are written';
  }

  const inside = relative(root, realOf(resolve(root, input.file_path)));

  if (isSecretFile(inside) || inside.split(sep).some(part => UNWRITABLE_FOLDERS.has(part))) {
    return 'files of secrets, git, Claude Code and CI are never written';
  }

  const path = inside.split(sep).join('/');

  return included.some(pattern => matchesGlob(path, pattern)) && !excluded.some(pattern => matchesGlob(path, pattern))
    ? undefined
    : 'only the files the task names may be changed';
}

/**
 * Why a call is refused, or nothing when it may run
 *
 * @param {string} tool
 * @param {Record<string, unknown>} input
 * @param {string | undefined} root
 *
 * @returns {string | undefined}
 */
function refusalOf(tool, input, root) {
  if (REFUSED_TOOLS.has(tool)) {
    return 'this tool is never used by the on-call agent';
  }

  if (WRITING_TOOLS.has(tool)) {
    return writingRefusalOf(input, root);
  }

  if (READING_TOOLS.has(tool)) {
    return readingRefusalOf(input, root);
  }

  if (tool === 'Bash') {
    const command = String(input.command ?? '').trim();

    return ALLOWED_SHELL.test(command) && !REFUSED_SHELL.some(pattern => pattern.test(command))
      ? undefined
      : 'only `git log`, `git show` and `git blame` without options that write, run or leave the repository';
  }

  if (tool.startsWith('mcp__')) {
    const granted = (process.env.CHERGOVYI_ALLOWED_MCP ?? '').split(',').filter(Boolean);

    return granted.some(prefix => (prefix.endsWith('__') ? tool.startsWith(prefix) : tool === prefix))
      ? undefined
      : 'this MCP tool is not granted to the on-call agent';
  }

  return undefined;
}

let text = '';

for await (const chunk of process.stdin) {
  text += chunk;
}

const event = JSON.parse(text || '{}');
const refusal = refusalOf(String(event.tool_name ?? ''), event.tool_input ?? {}, rootOf(event.cwd));

if (refusal) {
  process.stderr.write(`Refused: ${refusal}\n`);
  process.exit(REFUSE);
}
