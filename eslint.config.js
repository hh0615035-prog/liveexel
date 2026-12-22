// @ts-check
// Shared ESLint config for the whole workspace. Every package runs `eslint .` and picks up
// this file from the repository root.
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { boundaryConfigs } from './tooling/eslint-boundaries.js';

export default defineConfig(
  {
    name: 'livetables/ignores',
    ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**'],
  },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    name: 'livetables/language',
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    name: 'livetables/node-globals',
    files: ['apps/api/**', 'apps/worker/**', 'tooling/**', '*.js', '*.ts', '**/vite.config.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    name: 'livetables/browser-globals',
    files: ['apps/web/src/**'],
    languageOptions: { globals: globals.browser },
  },
  {
    name: 'livetables/safety',
    rules: {
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-console': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-implied-eval': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[property.name='innerHTML']",
          message: 'innerHTML is forbidden (AGENTS.md invariant 2).',
        },
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'dangerouslySetInnerHTML is forbidden (AGENTS.md invariant 2).',
        },
      ],
    },
  },
  boundaryConfigs,
);
