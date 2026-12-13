import js from '@eslint/js';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import { importX } from 'eslint-plugin-import-x';
import jsdoc from 'eslint-plugin-jsdoc';
import prettierRecommended from 'eslint-plugin-prettier/recommended';
import sonarjs from 'eslint-plugin-sonarjs';
import globals from 'globals';
import tseslint from 'typescript-eslint';

import core from './core.mjs';
import { enumExpectation, numberCast, promiseConstructor, runnerGlobals, tooManyParams } from './restrictions.mjs';

const IGNORES = ['**/dist/**', '**/coverage/**', '**/node_modules/**', '**/migrations/**'];

/** The shared rules need TypeScript or JavaScript: templates and other files stay out of them. */
const SOURCES = ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'];

/**
 * @param {{ rootDir: string, ignores?: string[] }} options `rootDir` is the folder of the project's config:
 *   `import.meta.dirname`
 *
 * @returns {import('eslint').Linter.Config[]}
 */
export default function base({ rootDir, ignores = [] }) {
  const shared = [
    js.configs.recommended,
    ...tseslint.configs.recommendedTypeChecked,
    importX.flatConfigs.recommended,
    importX.flatConfigs.typescript,
    sonarjs.configs.recommended,
    jsdoc.configs['flat/recommended-typescript'],
    prettierRecommended,
    {
      plugins: { core },
      linterOptions: { noInlineConfig: true },
      languageOptions: {
        globals: { ...globals.node },
        parserOptions: { projectService: true, tsconfigRootDir: rootDir }
      },
      settings: {
        'import-x/resolver-next': [createTypeScriptImportResolver({ alwaysTryTypes: true })],
        jsdoc: { tagNamePreference: { var: 'var' } }
      },
      rules: {
        curly: ['error', 'all'],
        'brace-style': ['error', '1tbs'],
        'padded-blocks': ['error', 'never'],
        'object-curly-spacing': ['error', 'always'],
        'max-len': [
          'error',
          { code: 140, ignoreStrings: true, ignoreTemplateLiterals: true, ignoreUrls: true, ignoreRegExpLiterals: true }
        ],
        'no-inline-comments': ['error', { ignorePattern: '^\\*' }],
        'padding-line-between-statements': [
          'error',
          { blankLine: 'always', prev: '*', next: ['return', 'if', 'for', 'while', 'do', 'switch', 'try', 'class', 'function'] },
          { blankLine: 'always', prev: ['const', 'let'], next: '*' },
          { blankLine: 'any', prev: ['const', 'let'], next: ['const', 'let'] },
          { blankLine: 'always', prev: ['if', 'for', 'while', 'do', 'switch', 'try'], next: '*' }
        ],
        'no-restricted-syntax': ['error', ...tooManyParams, numberCast, promiseConstructor],

        'core/dto-name': 'error',
        'core/file-name': 'error',
        'core/member-gap': 'error',
        'core/no-forbidden-locale': 'error',
        'core/no-ticket': 'error',
        'core/one-enum': 'error',
        'core/one-export': 'error',
        'core/only-jsdoc': 'error',
        'core/property-jsdoc': 'error',

        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/no-floating-promises': 'error',
        '@typescript-eslint/unbound-method': ['error', { ignoreStatic: true }],
        '@typescript-eslint/no-unused-vars': [
          'error',
          { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }
        ],
        '@typescript-eslint/consistent-type-definitions': ['error', 'interface'],
        '@typescript-eslint/no-extraneous-class': 'off',
        '@typescript-eslint/naming-convention': [
          'error',
          { selector: 'interface', format: ['PascalCase'], prefix: ['I'] },
          { selector: 'enum', format: ['PascalCase'], suffix: ['Enum'] },
          { selector: 'enumMember', format: ['UPPER_CASE'] }
        ],
        '@typescript-eslint/adjacent-overload-signatures': 'error',
        '@typescript-eslint/array-type': 'error',
        '@typescript-eslint/ban-tslint-comment': 'error',
        '@typescript-eslint/class-literal-property-style': 'error',
        '@typescript-eslint/consistent-generic-constructors': 'error',
        '@typescript-eslint/consistent-indexed-object-style': 'error',
        '@typescript-eslint/consistent-type-assertions': 'error',
        '@typescript-eslint/no-confusing-non-null-assertion': 'error',
        '@typescript-eslint/no-empty-function': 'error',
        '@typescript-eslint/no-inferrable-types': 'error',
        '@typescript-eslint/prefer-for-of': 'error',
        '@typescript-eslint/prefer-function-type': 'error',

        'import-x/no-cycle': 'warn',
        'import-x/no-extraneous-dependencies': ['error', { devDependencies: true }],
        'import-x/no-named-as-default-member': 'off',
        'import-x/no-unresolved': 'off',
        'import-x/namespace': 'off',

        'sonarjs/no-duplicate-string': 'off',
        'sonarjs/no-small-switch': 'off',
        'sonarjs/no-useless-catch': 'off',
        'sonarjs/no-unused-vars': 'off',
        'sonarjs/no-hardcoded-passwords': 'off',
        'sonarjs/cognitive-complexity': ['error', 30],
        'sonarjs/no-nested-functions': ['error', { threshold: 6 }],
        'sonarjs/todo-tag': 'warn',
        'sonarjs/fixme-tag': 'warn',
        'sonarjs/no-commented-code': 'warn',

        'jsdoc/require-jsdoc': [
          'error',
          {
            require: { ClassDeclaration: true, MethodDefinition: true, FunctionDeclaration: true },

            checkConstructors: false
          }
        ],
        'jsdoc/sort-tags': [
          'error',
          {
            tagSequence: [
              { tags: ['param'] },
              { tags: ['template', 'type', 'var', 'deprecated'] },
              { tags: ['throws'] },
              { tags: ['returns'] }
            ]
          }
        ],
        'jsdoc/require-returns-type': 'off',
        'jsdoc/require-param-type': 'off',
        'jsdoc/no-types': 'off',
        'jsdoc/check-tag-names': ['error', { definedTags: ['var'] }],
        'jsdoc/tag-lines': ['error', 'any', { startLines: 1 }],
        'jsdoc/require-param-description': 'off',
        'jsdoc/require-returns-description': 'off',
        'jsdoc/require-property-description': 'off'
      }
    }
  ];

  return [
    { ignores: [...IGNORES, ...ignores] },
    ...shared.map(config => ({ ...config, files: config.files ?? SOURCES })),
    {
      files: ['**/*.{js,cjs,mjs}', '*.{mts,cts}', '*.config.ts'],
      ...tseslint.configs.disableTypeChecked
    },
    {
      files: ['**/*.config.{js,cjs,mjs,ts,mts}', 'eslint/*.mjs'],
      rules: { 'import-x/no-named-as-default': 'off' }
    },
    {
      files: ['**/*.{spec,test}.{ts,tsx}', '**/*.e2e-spec.ts', '**/test/**/*.{ts,tsx}'],
      rules: {
        'no-restricted-syntax': ['error', ...tooManyParams, ...runnerGlobals, numberCast, promiseConstructor, enumExpectation],
        'core/one-enum': 'off',
        'core/one-export': 'off',
        'core/property-jsdoc': 'off',
        '@typescript-eslint/no-empty-function': 'off',
        '@typescript-eslint/unbound-method': 'off'
      }
    }
  ];
}
