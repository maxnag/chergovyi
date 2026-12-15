import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEPLOY_SETTINGS, DEPLOY_TAGS } from '../../../../test/fixtures/deploy-target.fixture.js';
import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import { AgentRunnersService } from '../../agent/services/agent-runners.service.js';
import { GitHubClient } from '../../github/services/git-hub.client.js';
import { HealthChecker } from '../../health/services/health.checker.js';
import { LokiClient } from '../../loki/services/loki.client.js';
import { DiscoverService } from '../../targets/services/discover.service.js';
import { TargetsService } from '../../targets/services/targets.service.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import { PreflightService } from './preflight.service.js';

vi.mock('../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));

/**
 * A fictional target with fixes on
 *
 * @param {Readonly<Record<string, unknown>>} settings Changes of the fix settings as the owner writes them
 *
 * @returns {ReturnType<typeof targetFixture>}
 */
function fixTarget(settings: Readonly<Record<string, unknown>> = {}): ReturnType<typeof targetFixture> {
  return targetFixture(process.cwd(), {
    youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
    fix: {
      editablePaths: ['src/**'],
      install: [['tool', 'install']],
      checks: [['tool', 'check']],
      testPaths: ['**/*.spec.ts'],
      testCommand: ['tool', 'test', '{files}'],
      ...settings
    }
  });
}

/**
 * Answer of git to the two questions of preflight: the address of `origin` and whether a folder is inside a repository
 *
 * @param {boolean} hasOrigin
 * @param {boolean} worktreesInsideRepository
 * @param {string} origin Address of `origin`
 *
 * @returns {void}
 */
function answerGit(hasOrigin: boolean, worktreesInsideRepository: boolean, origin = 'git@example.invalid:shop.git'): void {
  vi.mocked(runCommand).mockImplementation(async request =>
    Promise.resolve(
      request.argv.includes('get-url')
        ? { code: hasOrigin ? 0 : 2, stdout: hasOrigin ? `${origin}\n` : '', stderr: '', timedOut: false }
        : { code: worktreesInsideRepository ? 0 : 128, stdout: worktreesInsideRepository ? 'true\n' : '', stderr: '', timedOut: false }
    )
  );
}

/**
 * Every variable the watcher needs, with fictional values
 *
 * @type {Readonly<Record<string, unknown>>}
 */
const VARIABLES: Readonly<Record<string, unknown>> = {
  YOUTRACK_URL: 'https://tracker.example',
  YOUTRACK_TOKEN: 'fake-token',
  TELEGRAM_BOT_TOKEN: 'fake-bot',
  TELEGRAM_CHAT_ID: '42',
  COMMAND_TIMEOUT_MS: 1000,
  CHERGOVYI_WORKTREES_DIR: '/nonexistent/chergovyi/worktrees'
};

describe('PreflightService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: PreflightService;
  let targetsService: DeepMocked<TargetsService>;
  let youTrackClient: DeepMocked<YouTrackClient>;
  let agentRunnersService: DeepMocked<AgentRunnersService>;
  let healthChecker: DeepMocked<HealthChecker>;
  let gitHubClient: DeepMocked<GitHubClient>;

  /**
   * Build the service with the given variables
   *
   * @param {Readonly<Record<string, unknown>>} variables
   *
   * @returns {Promise<void>}
   */
  async function build(variables: Readonly<Record<string, unknown>>): Promise<void> {
    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey(variables));
    moduleFixture = await Test.createTestingModule({
      providers: [
        PreflightService,
        { provide: TargetsService, useValue: targetsService },
        {
          provide: DiscoverService,
          useValue: createMock<DiscoverService>({ resolve: vi.fn().mockResolvedValue('http://127.0.0.1:3100') })
        },
        { provide: LokiClient, useValue: createMock<LokiClient>({ isReady: vi.fn().mockResolvedValue(true) }) },
        { provide: HealthChecker, useValue: healthChecker },
        { provide: YouTrackClient, useValue: youTrackClient },
        { provide: AgentRunnersService, useValue: agentRunnersService },
        { provide: GitHubClient, useValue: gitHubClient },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(PreflightService);
  }

  beforeEach(async () => {
    targetsService = createMock<TargetsService>();
    targetsService.findAll.mockResolvedValue([targetFixture(process.cwd())]);
    youTrackClient = createMock<YouTrackClient>();
    youTrackClient.findTagIds.mockResolvedValue(new Set(['6-1', '6-2', '6-3']));
    youTrackClient.findProject.mockResolvedValue({
      id: '0-7',
      fieldTypes: new Map([
        ['Fingerprint', 'string'],
        ['Stage', 'state[1]']
      ])
    });
    agentRunnersService = createMock<AgentRunnersService>();
    agentRunnersService.validateAll.mockResolvedValue([]);
    healthChecker = createMock<HealthChecker>();
    healthChecker.check.mockResolvedValue({ ok: true });
    gitHubClient = createMock<GitHubClient>();
    gitHubClient.findRepository.mockResolvedValue();
    await build(VARIABLES);
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should give the targets when everything is in place', async () => {
    expect(await subjectUnderTest.validateAll()).toHaveLength(1);
  });

  it('should let the watcher start while a target is down: it is an incident, not a stop', async () => {
    healthChecker.check.mockResolvedValue({ ok: false, problem: '/health answered 503' });

    await expect(subjectUnderTest.validateAll()).resolves.toHaveLength(1);
  });

  it('should list every missing variable and what stops an agent runner', async () => {
    agentRunnersService.validateAll.mockResolvedValue([
      'CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_API_KEY is not set'
    ]);
    await moduleFixture.close();
    await build({ COMMAND_TIMEOUT_MS: 1000 });

    const error = (await subjectUnderTest.validateAll().catch((caught: unknown) => caught)) as Error;

    expect(error.message).toContain('YOUTRACK_URL is not set');
    expect(error.message).toContain('YOUTRACK_TOKEN is not set');
    expect(error.message).toContain('TELEGRAM_BOT_TOKEN is not set');
    expect(error.message).toContain('TELEGRAM_CHAT_ID is not set');
    expect(error.message).toContain('CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_API_KEY is not set');
  });

  it('should stop when an agent runner cannot work', async () => {
    agentRunnersService.validateAll.mockResolvedValue(['`claude` is not installed or not on PATH']);

    await expect(subjectUnderTest.validateAll()).rejects.toThrow('`claude` is not installed or not on PATH');
  });

  it('should stop on a broken targets file', async () => {
    targetsService.findAll.mockRejectedValue(new Error('Unexpected token'));

    await expect(subjectUnderTest.validateAll()).rejects.toThrow('targets file: Unexpected token');
  });

  it('should stop when a tag is not shared with the token', async () => {
    youTrackClient.findTagIds.mockResolvedValue(new Set(['6-1', '6-2']));

    await expect(subjectUnderTest.validateAll()).rejects.toThrow(
      'shop: the YouTrack tag 6-3 (unknown) is missing or not shared with the token'
    );
  });

  it('should stop when YouTrack does not answer', async () => {
    youTrackClient.findTagIds.mockRejectedValue(new Error('YouTrack answered 401 to GET /api/tags'));

    await expect(subjectUnderTest.validateAll()).rejects.toThrow('YouTrack: YouTrack answered 401 to GET /api/tags');
  });

  it('should stop when the fingerprint field is not a string or the stage field is missing', async () => {
    youTrackClient.findProject.mockResolvedValue({ id: '0-7', fieldTypes: new Map([['Fingerprint', 'enum[1]']]) });

    const error = (await subjectUnderTest.validateAll().catch((caught: unknown) => caught)) as Error;

    expect(error.message).toContain('shop: the field Fingerprint is missing in YouTrack or not a string field');
    expect(error.message).toContain('shop: the field Stage is missing in YouTrack');
  });

  it('should stop when the repository of a target does not exist', async () => {
    targetsService.findAll.mockResolvedValue([targetFixture('/srv/no-such-repository')]);

    await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: repository /srv/no-such-repository does not exist');
  });
  describe('a target with fixes', () => {
    beforeEach(() => {
      targetsService.findAll.mockResolvedValue([fixTarget()]);
      youTrackClient.findTagIds.mockResolvedValue(new Set(['6-1', '6-2', '6-3', '6-4']));
      youTrackClient.findFieldValues.mockResolvedValue(new Set(['Backlog', 'Develop', 'Review', 'Done']));
      answerGit(true, false);
    });

    it('should start when the target has origin, the stages and the tag, and worktrees lie outside every repository', async () => {
      expect(await subjectUnderTest.validateAll()).toHaveLength(1);
      expect(youTrackClient.findFieldValues).toHaveBeenCalledWith('Stage');
    });

    it('should start when every convention file can be read', async () => {
      const target = fixTarget();

      targetsService.findAll.mockResolvedValue([
        { ...target, fix: { ...(target.fix as NonNullable<typeof target.fix>), conventionFiles: [`${process.cwd()}/package.json`] } }
      ]);

      expect(await subjectUnderTest.validateAll()).toHaveLength(1);
    });

    it('should refuse a convention file that cannot be read, naming each one', async () => {
      const target = fixTarget();
      const missing = '/nonexistent/conventions/code-style.md';

      targetsService.findAll.mockResolvedValue([
        {
          ...target,
          fix: { ...(target.fix as NonNullable<typeof target.fix>), conventionFiles: [`${process.cwd()}/package.json`, missing] }
        }
      ]);

      await expect(subjectUnderTest.validateAll()).rejects.toThrow(`shop: fix.conventionFiles cannot read ${missing}`);
    });

    it('should refuse a target without origin', async () => {
      answerGit(false, false);

      await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: the repository has no remote origin, which a fix starts from');
    });

    it('should refuse a folder of worktrees inside a git repository', async () => {
      answerGit(true, true);

      await expect(subjectUnderTest.validateAll()).rejects.toThrow('CHERGOVYI_WORKTREES_DIR lies inside a git repository');
    });

    it('should refuse a stage field without the values a fix sets', async () => {
      youTrackClient.findFieldValues.mockResolvedValue(new Set(['Backlog', 'Develop', 'Done']));

      await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: the field Stage has no value Review, which a fix sets');
    });

    it('should only warn when the token cannot see the values of the stage field', async () => {
      youTrackClient.findFieldValues.mockResolvedValue(new Set());

      expect(await subjectUnderTest.validateAll()).toHaveLength(1);
    });

    it('should refuse a needs-owner tag the token cannot see', async () => {
      youTrackClient.findTagIds.mockResolvedValue(new Set(['6-1', '6-2', '6-3']));

      await expect(subjectUnderTest.validateAll()).rejects.toThrow(
        'shop: the YouTrack tag 6-4 (needsOwner) is missing or not shared with the token'
      );
    });

    it('should not ask GitHub for a target that does not publish pull requests', async () => {
      await subjectUnderTest.validateAll();

      expect(gitHubClient.findRepository).not.toHaveBeenCalled();
    });

    it('should not ask git or the stage values for a target without fixes', async () => {
      targetsService.findAll.mockResolvedValue([targetFixture(process.cwd())]);
      vi.mocked(runCommand).mockClear();

      await subjectUnderTest.validateAll();

      expect(runCommand).not.toHaveBeenCalled();
      expect(youTrackClient.findFieldValues).not.toHaveBeenCalled();
    });
  });

  describe('a target that publishes pull requests', () => {
    beforeEach(async () => {
      targetsService.findAll.mockResolvedValue([fixTarget({ pullRequest: {} })]);
      youTrackClient.findTagIds.mockResolvedValue(new Set(['6-1', '6-2', '6-3', '6-4']));
      youTrackClient.findFieldValues.mockResolvedValue(new Set(['Backlog', 'Develop', 'Review', 'Done']));
      answerGit(true, false, 'git@github.com:acme/shop.git');
      await moduleFixture.close();
      await build({ ...VARIABLES, GITHUB_TOKEN: 'fake-github-token' });
    });

    it('should start when the token sees the repository of origin on GitHub', async () => {
      expect(await subjectUnderTest.validateAll()).toHaveLength(1);
      expect(gitHubClient.findRepository).toHaveBeenCalledWith({ owner: 'acme', repo: 'shop' });
    });

    it('should refuse a target without GITHUB_TOKEN, without asking GitHub', async () => {
      await moduleFixture.close();
      await build(VARIABLES);

      await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: GITHUB_TOKEN is not set, which fix.pullRequest needs');
      expect(gitHubClient.findRepository).not.toHaveBeenCalled();
    });

    it('should refuse an origin that is not on GitHub', async () => {
      answerGit(true, false, 'git@gitlab.example:acme/shop.git');

      await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: fix.pullRequest: origin is not a repository on github.com');
    });

    it('should refuse a repository the token cannot see', async () => {
      gitHubClient.findRepository.mockRejectedValue(new Error('GitHub answered 404 to GET /repos/acme/shop'));

      await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: fix.pullRequest: GitHub answered 404 to GET /repos/acme/shop');
    });

    it('should refuse a stage field without Done, which a merged pull request sets', async () => {
      youTrackClient.findFieldValues.mockResolvedValue(new Set(['Backlog', 'Develop', 'Review']));

      await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: the field Stage has no value Done, which a fix sets');
    });

    it('should not require Done of a target that does not publish', async () => {
      targetsService.findAll.mockResolvedValue([fixTarget()]);
      youTrackClient.findFieldValues.mockResolvedValue(new Set(['Backlog', 'Develop', 'Review']));

      expect(await subjectUnderTest.validateAll()).toHaveLength(1);
    });
  });

  describe('a target that deploys', () => {
    /**
     * Answer git as a repository on GitHub whose origin holds these tags
     *
     * @param {number} code Of `git ls-remote`
     * @param {readonly string[]} tags
     *
     * @returns {void}
     */
    function answerTags(code: number, tags: readonly string[]): void {
      vi.mocked(runCommand).mockImplementation(async request => {
        if (request.argv.includes('ls-remote')) {
          return Promise.resolve({
            code,
            stdout: tags.map(tag => `${'a'.repeat(40)}\trefs/tags/${tag}`).join('\n'),
            stderr: '',
            timedOut: false
          });
        }

        return Promise.resolve(
          request.argv.includes('get-url')
            ? { code: 0, stdout: 'git@github.com:acme/shop.git\n', stderr: '', timedOut: false }
            : { code: 128, stdout: '', stderr: '', timedOut: false }
        );
      });
    }

    beforeEach(async () => {
      targetsService.findAll.mockResolvedValue([
        targetFixture(process.cwd(), {
          youTrack: { project: 'SHOP', tags: DEPLOY_TAGS },
          fix: {
            editablePaths: ['src/**'],
            install: [['tool']],
            checks: [['tool']],
            testPaths: ['**/*.spec.ts'],
            testCommand: ['tool', '{files}'],
            pullRequest: {}
          },
          deploy: DEPLOY_SETTINGS
        })
      ]);
      youTrackClient.findTagIds.mockResolvedValue(new Set(Object.values(DEPLOY_TAGS)));
      youTrackClient.findFieldValues.mockResolvedValue(new Set(['Backlog', 'Develop', 'Review', 'Staging', 'Done']));
      answerTags(0, ['nightly', 'v1.2.0']);
      await moduleFixture.close();
      await build({ ...VARIABLES, GITHUB_TOKEN: 'fake-github-token' });
    });

    it('should start when origin holds a tag of a release, read over the SSH agent without a prompt', async () => {
      vi.stubEnv('SSH_AUTH_SOCK', '/home/owner/.ssh/agent.sock');

      expect(await subjectUnderTest.validateAll()).toHaveLength(1);

      const request = vi
        .mocked(runCommand)
        .mock.calls.map(([call]) => call)
        .find(call => call.argv.includes('ls-remote'));

      expect(request?.argv).toEqual(['git', 'ls-remote', '--tags', '--refs', 'origin']);
      expect(request?.env).toMatchObject({ SSH_AUTH_SOCK: '/home/owner/.ssh/agent.sock', GIT_TERMINAL_PROMPT: '0' });
      vi.unstubAllEnvs();
    });

    it('should refuse an origin without a tag of deploy.tagPattern', async () => {
      answerTags(0, ['nightly', 'release-1']);

      await expect(subjectUnderTest.validateAll()).rejects.toThrow(
        String.raw`shop: deploy: origin has no tag of deploy.tagPattern ^v\d+\.\d+\.\d+$`
      );
    });

    it('should refuse a folder whose origin git cannot read', async () => {
      answerTags(128, []);

      await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: deploy: git cannot read the tags of origin');
    });

    it('should refuse a stage field without Staging, which a deployment sets', async () => {
      youTrackClient.findFieldValues.mockResolvedValue(new Set(['Backlog', 'Develop', 'Review', 'Done']));

      await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: the field Stage has no value Staging, which a fix sets');
    });
  });
});
