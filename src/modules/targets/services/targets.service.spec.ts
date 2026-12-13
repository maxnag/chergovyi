import { rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import { TargetsService } from './targets.service.js';

/**
 * A target of a fictional project as the owner writes it
 *
 * @type {Readonly<Record<string, unknown>>}
 */
const TARGET: Readonly<Record<string, unknown>> = {
  name: 'shop',
  repositoryPath: '~/projects/shop',
  loki: { address: { command: ['tool', 'port'], pattern: '^(\\S+:\\d+)$' }, selector: '{service_name="api"}' },
  health: { address: { url: 'http://127.0.0.1:3000' } },
  logFiles: ['~/logs/api.log'],
  youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3' } }
};

describe('TargetsService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: TargetsService;
  let folder: string;

  beforeEach(async () => {
    folder = await temporaryFolder('targets');

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ CHERGOVYI_TARGETS_FILE: join(folder, 'targets.json') }));
    moduleFixture = await Test.createTestingModule({
      providers: [TargetsService, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(TargetsService);
  });

  afterEach(async () => {
    await moduleFixture.close();
    await rm(folder, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should read the targets, resolve their paths and fill the defaults', async () => {
    await writeFile(join(folder, 'targets.json'), JSON.stringify({ targets: [TARGET] }));

    const [target] = await subjectUnderTest.findAll();

    expect(target).toMatchObject({
      repositoryPath: join(homedir(), 'projects', 'shop'),
      logFiles: [join(homedir(), 'logs', 'api.log')],
      loki: { levels: ['error', 'fatal'], address: { scheme: 'http' } },
      health: { path: '/health' },
      youTrack: { fingerprintField: 'Fingerprint', stage: { field: 'Stage', initial: 'Backlog', done: 'Done' } },
      agent: { mcpConfigs: [], allowedTools: [], disallowedTools: [] }
    });
  });

  it('should resolve the convention files of a fix', async () => {
    const fix = {
      editablePaths: ['src/**'],
      install: [['tool', 'install']],
      checks: [['tool', 'check']],
      testPaths: ['**/*.spec.ts'],
      testCommand: ['tool', 'test', '{files}'],
      conventionFiles: ['~/conventions/style.md']
    };

    await writeFile(
      join(folder, 'targets.json'),
      JSON.stringify({
        targets: [
          { ...TARGET, youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } }, fix }
        ]
      })
    );

    const [target] = await subjectUnderTest.findAll();

    expect(target?.fix?.conventionFiles).toEqual([join(homedir(), 'conventions', 'style.md')]);
  });

  it('should read the file once', async () => {
    await writeFile(join(folder, 'targets.json'), JSON.stringify({ targets: [TARGET] }));
    await subjectUnderTest.findAll();
    await writeFile(join(folder, 'targets.json'), JSON.stringify({ targets: [] }));

    expect(await subjectUnderTest.findAll()).toHaveLength(1);
  });

  it('should refuse an unknown key and a pattern without a group', async () => {
    await writeFile(join(folder, 'targets.json'), JSON.stringify({ targets: [{ ...TARGET, extra: true }] }));
    await expect(subjectUnderTest.findAll()).rejects.toThrow();

    await writeFile(
      join(folder, 'targets.json'),
      JSON.stringify({ targets: [{ ...TARGET, loki: { address: { command: ['tool'], pattern: '^\\S+$' }, selector: '{a="b"}' } }] })
    );
    await expect(subjectUnderTest.findAll()).rejects.toThrow('pattern needs a group for host:port');
  });

  it('should fail when the file is missing', async () => {
    await expect(subjectUnderTest.findAll()).rejects.toThrow('ENOENT');
  });
});
