import { z } from 'zod';

import { RegressionTestEnum } from '../enums/regression-test.enum.js';

/**
 * A command of the target without a shell: the program and its arguments
 */
export const argvSchema = z.array(z.string().min(1)).min(1);

/**
 * Placeholder of `fix.testCommand` that becomes the spec files of a fix
 *
 * @type {string}
 */
const TEST_FILES_PLACEHOLDER = '{files}';

/**
 * Fixes of `code_bug` incidents in a worktree of the target; without it no fix starts for the target
 */
export const fixSettingsSchema = z
  .object({
    /** Branch of `origin` a fix starts from */
    baseBranch: z.string().min(1).default('main'),
    /** Glob patterns, relative to the repository, of the files a fix may change */
    editablePaths: z.array(z.string().min(1)).min(1),
    /** Glob patterns of the files only the owner changes, such as migrations; they win over `editablePaths` */
    ownerPaths: z.array(z.string().min(1)).default([]),
    /**
     * Prepares a fresh worktree before the agent changes it, one command after another: dependencies, then the builds
     * the checks need (packages of a monorepo). A failure here ends the fix without an attempt of the agent
     */
    install: z.array(argvSchema).min(1),
    /** Checks run one after another after a fix: lint, format, types, tests */
    checks: z.array(argvSchema).min(1),
    /** Glob patterns of spec files; a spec of a fix lies only here */
    testPaths: z.array(z.string().min(1)).min(1),
    /** Whether every fix brings a regression test, or only when a spec of `testPaths` fits */
    regressionTest: z.enum(RegressionTestEnum).default(RegressionTestEnum.REQUIRED),
    /** Runs the given spec files; `{files}` stands for them */
    testCommand: argvSchema.refine(
      argv => argv.includes(TEST_FILES_PLACEHOLDER),
      `testCommand needs the argument ${TEST_FILES_PLACEHOLDER}`
    ),
    /** Files of the owner's conventions outside the repository (style, tests), added to the prompt of the fix */
    conventionFiles: z.array(z.string().min(1)).default([]),
    /** Push of a committed fix and its pull request on GitHub; without it a fix stays a local commit */
    pullRequest: z
      .object({
        /** Whether the pull request opens as a draft */
        draft: z.boolean().default(false)
      })
      .strict()
      .optional()
  })
  .strict();

export type IFixSettings = z.infer<typeof fixSettingsSchema>;
