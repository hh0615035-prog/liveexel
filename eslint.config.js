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
    files: [
      'apps/api/**',
      'apps/worker/**',
      'packages/logger/**',
      'tooling/**',
      '*.js',
      '*.ts',
      '**/vite.config.ts',
    ],
    languageOptions: { globals: globals.node },
  },
  {
    name: 'livetables/browser-globals',
    files: ['apps/web/src/**'],
    languageOptions: { globals: globals.browser },
  },
  {
    // Security guardrails (AGENTS.md invariant 2: no code execution from user data).
    // Tested in tooling/eslint-security.test.ts.
    name: 'livetables/safety',
    rules: {
      // eval(), including indirect forms such as window.eval and (0, eval).
      'no-eval': ['error', { allowIndirect: false }],
      // new Function(...) and Function(...).
      'no-new-func': 'error',
      // setTimeout / setInterval / execScript with a string (type-aware: catches string variables).
      '@typescript-eslint/no-implied-eval': 'error',
      'no-console': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'AssignmentExpression > MemberExpression.left[property.name=/^(innerHTML|outerHTML)$/]',
          message: 'Assigning innerHTML/outerHTML is forbidden (AGENTS.md invariant 2).',
        },
        {
          selector:
            'AssignmentExpression > MemberExpression.left[property.value=/^(innerHTML|outerHTML)$/]',
          message: 'Assigning innerHTML/outerHTML is forbidden (AGENTS.md invariant 2).',
        },
        {
          selector: "CallExpression > MemberExpression.callee[property.name='insertAdjacentHTML']",
          message: 'insertAdjacentHTML is forbidden (AGENTS.md invariant 2).',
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
