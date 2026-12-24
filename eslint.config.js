// @ts-check
// Shared ESLint config for the whole workspace. Every package runs `eslint .` and picks up
// this file from the repository root.
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { boundaryConfigs } from './tooling/eslint-boundaries.js';

/**
 * Security guardrails (AGENTS.md invariant 2: no code execution from user data), as
 * no-restricted-syntax entries. Shared so configs that extend the rule keep them.
 */
const SAFETY_SELECTORS = [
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
];

const HARDCODED_TEXT =
  'User-visible text must come from an i18n key via t(...) (AGENTS.md invariant 8).';
/** Attributes whose value people read or hear. */
const TEXT_ATTRIBUTES =
  '/^(alt|title|placeholder|label|aria-label|aria-description|aria-roledescription|aria-placeholder|aria-valuetext)$/';

/**
 * Hardcoded user-visible strings in JSX (AGENTS.md invariant 8). Text must come from t(key).
 * Tested in tooling/eslint-i18n.test.ts.
 */
const HARDCODED_TEXT_SELECTORS = [
  // <p>Hello</p>
  { selector: 'JSXText[value=/\\S/]', message: HARDCODED_TEXT },
  // <p>{'Hello'}</p>, <p>{`Hello`}</p>
  {
    selector: 'JSXElement > JSXExpressionContainer > Literal[value=/\\S/]',
    message: HARDCODED_TEXT,
  },
  {
    selector: 'JSXFragment > JSXExpressionContainer > Literal[value=/\\S/]',
    message: HARDCODED_TEXT,
  },
  { selector: 'JSXElement > JSXExpressionContainer > TemplateLiteral', message: HARDCODED_TEXT },
  { selector: 'JSXFragment > JSXExpressionContainer > TemplateLiteral', message: HARDCODED_TEXT },
  // aria-label="Close", title={'Close'}, alt={`Logo`}
  {
    selector: `JSXAttribute[name.name=${TEXT_ATTRIBUTES}] > Literal[value=/\\S/]`,
    message: HARDCODED_TEXT,
  },
  {
    selector: `JSXAttribute[name.name=${TEXT_ATTRIBUTES}] > JSXExpressionContainer > Literal[value=/\\S/]`,
    message: HARDCODED_TEXT,
  },
  {
    selector: `JSXAttribute[name.name=${TEXT_ATTRIBUTES}] > JSXExpressionContainer > TemplateLiteral`,
    message: HARDCODED_TEXT,
  },
];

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
      'packages/server-core/**',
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
      'no-restricted-syntax': ['error', ...SAFETY_SELECTORS],
    },
  },
  {
    // No hardcoded user-visible strings in the web UI (tests may use literal text).
    // no-restricted-syntax is replaced, not merged, per config: keep the safety selectors.
    name: 'livetables/i18n',
    files: ['apps/web/src/**/*.tsx'],
    ignores: ['apps/web/src/**/*.test.tsx'],
    rules: {
      'no-restricted-syntax': ['error', ...SAFETY_SELECTORS, ...HARDCODED_TEXT_SELECTORS],
    },
  },
  boundaryConfigs,
);
