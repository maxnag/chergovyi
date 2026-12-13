import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Starts, stops and shows the watcher on a Mac as a launchd service. It starts only by command, never at login: the
 * plist lives outside ~/Library/LaunchAgents, `start` loads it and `stop` unloads it. launchd brings a crashed watcher
 * back. The core of the watcher knows nothing of launchd: this is only its wrapper on macOS.
 *
 * Usage: node scripts/launchd.mjs start | stop | status
 */

/**
 * Root of the repository
 *
 * @type {string}
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Label of the service
 *
 * @type {string}
 */
const LABEL = 'local.chergovyi.watcher';

/**
 * Folder of the plist — not ~/Library/LaunchAgents, which macOS loads at login
 *
 * @type {string}
 */
const PLIST_DIRECTORY = join(homedir(), 'Library', 'Application Support', 'chergovyi');

/**
 * The plist file
 *
 * @type {string}
 */
const PLIST_PATH = join(PLIST_DIRECTORY, `${LABEL}.plist`);

/**
 * stdout and stderr of the watcher
 *
 * @type {string}
 */
const LOG_PATH = join(homedir(), 'Library', 'Logs', 'chergovyi', 'watcher.log');

/**
 * launchd domain of the logged-in user
 *
 * @type {string}
 */
const DOMAIN = `gui/${process.getuid?.() ?? 0}`;

/**
 * Milliseconds launchd waits before it starts a crashed watcher again — 30 seconds; the plist takes whole seconds
 *
 * @type {number}
 */
const THROTTLE_INTERVAL_MS = 30_000;

/**
 * Milliseconds in a second
 *
 * @type {number}
 */
const MS_PER_SECOND = 1000;

/**
 * launchctl by its absolute path
 *
 * @type {string}
 */
const LAUNCHCTL = '/bin/launchctl';

/**
 * Escape a value for the XML of a plist
 *
 * @param {string} value
 *
 * @returns {string}
 */
function escapeXML(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/**
 * A `<string>` of a plist
 *
 * @param {string} value
 *
 * @returns {string}
 */
function string(value) {
  return `<string>${escapeXML(value)}</string>`;
}

/**
 * The plist: the Node.js of this run by its absolute path, as launchd knows no version manager; the PATH of this shell,
 * because the watcher runs `claude`, `docker` and the commands of its targets; `NODE_ENV=production`, so the service
 * logs JSON whatever `.env` says — Node does not let `--env-file` override a variable already set
 *
 * @returns {string}
 */
function plist() {
  const args = [process.execPath, `--env-file-if-exists=${join(ROOT, '.env')}`, '--enable-source-maps', join(ROOT, 'dist', 'main.js')];

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>${string(LABEL)}`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...args.map(arg => `    ${string(arg)}`),
    '  </array>',
    `  <key>WorkingDirectory</key>${string(ROOT)}`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    `    <key>PATH</key>${string(process.env.PATH ?? '/usr/bin:/bin')}`,
    `    <key>HOME</key>${string(homedir())}`,
    `    <key>NODE_ENV</key>${string('production')}`,
    '  </dict>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    `  <key>ThrottleInterval</key><integer>${THROTTLE_INTERVAL_MS / MS_PER_SECOND}</integer>`,
    `  <key>StandardOutPath</key>${string(LOG_PATH)}`,
    `  <key>StandardErrorPath</key>${string(LOG_PATH)}`,
    '</dict>',
    '</plist>',
    ''
  ].join('\n');
}

/**
 * Run launchctl
 *
 * @param {string[]} args
 *
 * @returns {{ code: number, output: string }}
 */
function launchctl(args) {
  const result = spawnSync(LAUNCHCTL, args, { encoding: 'utf8' });

  return { code: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

/**
 * Whether the service is loaded
 *
 * @returns {boolean}
 */
function isLoaded() {
  return launchctl(['print', `${DOMAIN}/${LABEL}`]).code === 0;
}

/**
 * Build, then load the service
 *
 * @returns {void}
 */
function start() {
  if (isLoaded()) {
    console.log('watcher: already running — pnpm watch:stop first to start it anew');

    return;
  }

  /** The package manager that runs this script, by its own path: `pnpm watch:start` sets it */
  const packageManager = process.env.npm_execpath;

  if (!packageManager) {
    console.error('watcher: run it as `pnpm watch:start`');
    process.exit(1);
  }

  const build = spawnSync(process.execPath, [packageManager, '--silent', 'build'], { cwd: ROOT, stdio: 'inherit' });

  if (build.status !== 0) {
    console.error('watcher: the build failed, not started');
    process.exit(1);
  }

  mkdirSync(PLIST_DIRECTORY, { recursive: true });
  mkdirSync(dirname(LOG_PATH), { recursive: true });
  writeFileSync(PLIST_PATH, plist());

  const result = launchctl(['bootstrap', DOMAIN, PLIST_PATH]);

  if (result.code !== 0) {
    console.error(`watcher: launchctl bootstrap failed: ${result.output.trim()}`);
    process.exit(1);
  }

  console.log(`watcher: started, log ${LOG_PATH}`);
}

/**
 * Unload the service; launchd no longer brings it back
 *
 * @returns {void}
 */
function stop() {
  if (!isLoaded()) {
    console.log('watcher: not running');

    return;
  }

  const result = launchctl(['bootout', `${DOMAIN}/${LABEL}`]);

  if (result.code !== 0) {
    console.error(`watcher: launchctl bootout failed: ${result.output.trim()}`);
    process.exit(1);
  }

  if (existsSync(PLIST_PATH)) {
    rmSync(PLIST_PATH);
  }

  console.log('watcher: stopped');
}

/**
 * Show the state, the PID and the last exit code
 *
 * @returns {void}
 */
function status() {
  const { code, output } = launchctl(['print', `${DOMAIN}/${LABEL}`]);

  if (code !== 0) {
    console.log('watcher: not running');

    return;
  }

  const field = name => output.match(new RegExp(`^\\s*${name} = (.+)$`, 'm'))?.[1] ?? '—';

  console.log(`watcher: ${field('state')}, pid ${field('pid')}, last exit ${field('last exit code')}, log ${LOG_PATH}`);
}

/**
 * Commands by name
 *
 * @type {Readonly<Record<string, () => void>>}
 */
const COMMANDS = { start, stop, status };

const command = COMMANDS[process.argv[2] ?? ''];

if (process.platform !== 'darwin') {
  console.error('The launchd wrapper runs only on macOS');
  process.exit(1);
}

if (!command) {
  console.error('Usage: node scripts/launchd.mjs start | stop | status');
  process.exit(1);
}

command();
