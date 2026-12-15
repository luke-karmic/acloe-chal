// @ts-check
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import { createNodeResolver, importX } from 'eslint-plugin-import-x';
import { configs as tsConfigs } from 'typescript-eslint';

export default defineConfig([
  // check.js is the challenge's own script, kept exactly as given.
  globalIgnores(['dist/', 'check/']),

  js.configs.recommended,
  tsConfigs.strictTypeChecked,
  tsConfigs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  importX.flatConfigs.recommended,
  importX.flatConfigs.typescript,

  {
    settings: {
      'import-x/resolver-next': [
        createTypeScriptImportResolver({ alwaysTryTypes: true }),
        createNodeResolver(),
      ],
      'import-x/internal-regex': '^@(tests)?/',
    },
    rules: {
      // Imports: one order everywhere, and types imported as types.
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/no-import-type-side-effects': 'error',
      'import-x/consistent-type-specifier-style': ['error', 'prefer-top-level'],
      'import-x/order': [
        'error',
        {
          groups: [
            'builtin',
            'external',
            'internal',
            ['parent', 'sibling', 'index'],
          ],
          'newlines-between': 'always',
          alphabetize: { order: 'asc', caseInsensitive: true },
        },
      ],
      'import-x/no-default-export': 'error',
      'import-x/no-cycle': 'error',
      // One way to name another file: the alias across folders, `./` within one.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../*'],
              message: 'Use the @/ alias for a file in another folder.',
            },
            {
              group: ['./*/**'],
              message:
                'Use the @/ alias for a file in another folder; ./ is for the same folder.',
            },
          ],
        },
      ],
      // Layers. Each folder may import only from the folders below it:
      //   server -> application -> infrastructure -> domain -> config
      'import-x/no-restricted-paths': [
        'error',
        {
          basePath: import.meta.dirname,
          zones: [
            { target: './src/config', from: './src', except: ['./config'] },
            {
              target: './src/domain',
              from: './src',
              except: ['./domain'],
            },
            {
              target: './src/infrastructure',
              from: './src',
              except: ['./infrastructure', './domain'],
            },
            {
              target: './src/application',
              from: './src/server',
            },
            { target: './src', from: ['./scripts', './tests'] },
          ],
        },
      ],
      // Every import is at the top of its file, where it can be seen.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message: 'No dynamic import(). Import at the top of the file.',
        },
        {
          selector: 'TSImportType',
          message:
            "No inline import('…') types. Use `import type` at the top of the file.",
        },
        // The environment is read in src/config and nowhere else.
        {
          selector:
            "MemberExpression[object.name='process'][property.name='env']",
          message:
            'Read settings through getConfig() from @/config/env.server.',
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // House style: Array<T>, and interfaces for the shape of an object.
      '@typescript-eslint/array-type': ['error', { default: 'generic' }],
      '@typescript-eslint/consistent-type-definitions': ['error', 'interface'],
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowBoolean: true },
      ],
      '@typescript-eslint/prefer-nullish-coalescing': [
        'error',
        { ignorePrimitives: { string: true, boolean: true } },
      ],
      '@typescript-eslint/non-nullable-type-assertion-style': 'off',
      // What an exported function returns is part of its contract.
      '@typescript-eslint/explicit-module-boundary-types': 'error',
    },
  },

  // The one place the environment is read. The import rules above still apply.
  {
    files: ['src/config/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message: 'No dynamic import(). Import at the top of the file.',
        },
        {
          selector: 'TSImportType',
          message:
            "No inline import('…') types. Use `import type` at the top of the file.",
        },
      ],
    },
  },

  // The app logs through Fastify's logger. Scripts print: their output is the product.
  { files: ['src/**'], rules: { 'no-console': 'error' } },

  // main.ts is the one file that reads settings and wires everything together.
  // Tool configuration files must export a default.
  {
    files: ['*.config.{js,ts}'],
    rules: { 'import-x/no-default-export': 'off' },
  },

  // Plain JavaScript (this file) has no types to check against.
  { files: ['**/*.js'], extends: [tsConfigs.disableTypeChecked] },
]);
