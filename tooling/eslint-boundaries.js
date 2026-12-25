// @ts-check
/**
 * Import boundaries between workspace members (see AGENTS.md, "Repository layout and
 * dependency direction"). Built on ESLint's core `no-restricted-imports` rule.
 *
 * - contracts imports nothing from this repo.
 * - engine imports only contracts, and no Node builtin, network, database or filesystem library.
 * - web, api and worker may import engine and contracts (api and worker also logger and
 *   server-core). web never imports logger or server-core.
 * - logger imports only contracts. engine and web never import logger, nor the logging library
 *   (pino) behind it: logging is server-side only and always goes through the redaction layer.
 * - server-core (database access, repositories) imports only contracts, engine and logger; only
 *   api and worker import it. web never imports a database library either.
 * - Decrypting secrets: only apps/worker imports @livetables/server-core/secret-access, and inside
 *   server-core only the vault (src/vault) and the proxy (src/proxy) import the decryption files
 *   (vault/open, vault/secret-access). The API manages secrets but never decrypts one.
 * - Workspace members are imported by package name only, never by a relative path into
 *   another member's folder.
 */
import { builtinModules } from 'node:module';

export const WORKSPACE_SCOPE = '@livetables';

/** @type {Readonly<Record<string, readonly string[]>>} member folder -> packages it may import */
export const ALLOWED_WORKSPACE_IMPORTS = {
  'packages/contracts': [],
  'packages/engine': ['contracts'],
  'packages/logger': ['contracts'],
  'packages/server-core': ['contracts', 'engine', 'logger'],
  'apps/web': ['contracts', 'engine'],
  'apps/api': ['contracts', 'engine', 'logger', 'server-core'],
  'apps/worker': ['contracts', 'engine', 'logger', 'server-core'],
};

/**
 * Entry points that hold server-only code or names (e.g. server environment variables).
 * Only server apps may import them, so they never reach the browser bundle or the engine.
 */
export const SERVER_ONLY_ENTRY_POINTS = [`${WORKSPACE_SCOPE}/contracts/server-env`];
const SERVER_ONLY_IMPORTERS = new Set(['apps/api', 'apps/worker', 'packages/server-core']);

/** The vault's decryption entry point (AGENTS.md invariant 3): proxy and worker code paths only. */
export const SECRET_ACCESS_ENTRY_POINT = `${WORKSPACE_SCOPE}/server-core/secret-access`; // secret-scan:allow a module path, not a secret
const SECRET_ACCESS_IMPORTERS = new Set(['apps/worker']);
/** server-core folders that may decrypt: the vault itself and the outbound proxy. */
export const SERVER_CORE_DECRYPTING_FOLDERS = ['src/vault', 'src/proxy'];
/** The server-core files that decrypt secrets, as a relative import path ends. */
const DECRYPTION_FILES_REGEX = '(^|/)vault/(open|secret-access)(\\.(js|ts))?$';

/** Logging libraries behind @livetables/logger. */
export const LOGGING_LIBRARIES = ['pino'];
/** Members that never log: the pure engine and the browser app. */
const NO_LOGGING_MEMBERS = new Set(['packages/engine', 'apps/web']);

const MEMBER_NAMES = ['contracts', 'engine', 'logger', 'server-core', 'web', 'api', 'worker'];

/** Database clients, query builders and migration tools: server-side only (server-core). */
export const DATABASE_LIBRARIES = [
  'pg',
  'pg-boss',
  'node-pg-migrate',
  'postgres',
  'mysql',
  'mysql2',
  'mariadb',
  'sqlite3',
  'better-sqlite3',
  'mongodb',
  'mongoose',
  'redis',
  'ioredis',
  '@prisma/client',
  'drizzle-orm',
  'drizzle-kit',
  'kysely',
  'knex',
  'typeorm',
  'sequelize',
];

/** Network, database and filesystem libraries the engine must never import. */
export const ENGINE_FORBIDDEN_LIBRARIES = [
  // network
  'axios',
  'node-fetch',
  'cross-fetch',
  'isomorphic-fetch',
  'undici',
  'got',
  'ky',
  'superagent',
  'ws',
  'socket.io-client',
  'hono',
  ...DATABASE_LIBRARIES,
  // filesystem
  'fs-extra',
  'graceful-fs',
  'glob',
  'fast-glob',
  'chokidar',
];

/** @param {string} s */
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Relative paths that climb out of a member into another member's folder. */
const crossMemberRelativePatterns = [
  {
    regex: '^(\\.\\./)+(packages|apps)(/|$)',
    message: 'Import other workspace packages by name (@livetables/...), not by relative path.',
  },
  {
    regex: `^(\\.\\./)+(${MEMBER_NAMES.map(escapeRegex).join('|')})/src(/|$)`,
    message: 'Import other workspace packages by name (@livetables/...), not by relative path.',
  },
];

/**
 * @param {string} member folder of the workspace member, e.g. "packages/engine"
 * @param {{ readonly decrypts?: boolean }} [options] decrypts: files of server-core that may
 *   import the vault's decryption files
 * @returns {import('eslint').Linter.RuleEntry}
 */
const restrictedImportsFor = (member, options = {}) => {
  const allowed = ALLOWED_WORKSPACE_IMPORTS[member] ?? [];
  const allowedGroup = allowed.map(escapeRegex).join('|');
  const workspaceRegex =
    allowed.length === 0
      ? `^${escapeRegex(WORKSPACE_SCOPE)}/`
      : `^${escapeRegex(WORKSPACE_SCOPE)}/(?!(${allowedGroup})(/|$))`;
  const allowedText = allowed.length === 0 ? 'nothing' : allowed.join(', ');

  /** @type {Array<{ regex: string; message: string }>} */
  const patterns = [
    {
      regex: workspaceRegex,
      message: `${member} may import only these workspace packages: ${allowedText}.`,
    },
    ...crossMemberRelativePatterns,
  ];

  if (!SERVER_ONLY_IMPORTERS.has(member)) {
    patterns.push({
      regex: `^(${SERVER_ONLY_ENTRY_POINTS.map(escapeRegex).join('|')})$`,
      message: `Server-only module: only ${[...SERVER_ONLY_IMPORTERS].join(' and ')} may import it.`,
    });
  }

  if (!SECRET_ACCESS_IMPORTERS.has(member)) {
    patterns.push({
      regex: `^${escapeRegex(SECRET_ACCESS_ENTRY_POINT)}$`,
      message: 'Decrypting secrets is for the proxy and the worker only (AGENTS.md invariant 3).',
    });
  }

  if (member === 'packages/server-core' && options.decrypts !== true) {
    patterns.push({
      regex: DECRYPTION_FILES_REGEX,
      message: 'Only the vault (src/vault) and the proxy (src/proxy) may decrypt secrets.',
    });
  }

  if (NO_LOGGING_MEMBERS.has(member)) {
    patterns.push({
      regex: `^(${LOGGING_LIBRARIES.map(escapeRegex).join('|')})(/|$)`,
      message: 'No logging library here: only api and worker log, through @livetables/logger.',
    });
  }

  if (member === 'apps/web') {
    patterns.push({
      regex: `^(${DATABASE_LIBRARIES.map(escapeRegex).join('|')})(/|$)`,
      message: 'No database library in the browser: the database is reached through the API.',
    });
  }

  if (member === 'packages/engine') {
    patterns.push({
      regex: '^node:',
      message: 'The engine is pure: no Node builtins (I/O, network, filesystem).',
    });
    // Base names only; their subpaths (e.g. "fs/promises") are covered by the pattern below.
    const builtins = builtinModules.filter((m) => !m.startsWith('_') && !m.includes('/'));
    const baseNames = [...builtins, ...ENGINE_FORBIDDEN_LIBRARIES];
    return [
      'error',
      {
        paths: [
          ...builtins.map((name) => ({
            name,
            message: 'The engine is pure: no Node builtins (I/O, network, filesystem).',
          })),
          ...ENGINE_FORBIDDEN_LIBRARIES.map((name) => ({
            name,
            message: 'The engine is pure: no network, database or filesystem library.',
          })),
        ],
        patterns: [
          ...patterns,
          {
            // Subpaths such as "fs/promises" or "drizzle-orm/pg-core".
            regex: `^(${baseNames.map(escapeRegex).join('|')})/`,
            message: 'The engine is pure: no network, database, filesystem or Node builtin module.',
          },
        ],
      },
    ];
  }

  return ['error', { patterns }];
};

/** @type {import('eslint').Linter.Config[]} */
export const boundaryConfigs = [
  ...Object.keys(ALLOWED_WORKSPACE_IMPORTS).map((member) => ({
    name: `livetables/boundaries/${member}`,
    files: [`${member}/**/*.{ts,tsx,js,jsx,mts,cts}`],
    rules: { 'no-restricted-imports': restrictedImportsFor(member) },
  })),
  {
    name: 'livetables/boundaries/packages/server-core/decryption',
    files: SERVER_CORE_DECRYPTING_FOLDERS.map(
      (folder) => `packages/server-core/${folder}/**/*.{ts,tsx,js,jsx,mts,cts}`,
    ),
    rules: {
      'no-restricted-imports': restrictedImportsFor('packages/server-core', { decrypts: true }),
    },
  },
  {
    name: 'livetables/boundaries/engine-globals',
    files: ['packages/engine/**/*.{ts,tsx,js,jsx,mts,cts}'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'].map((name) => ({
          name,
          message: 'The engine never performs external calls; the host does.',
        })),
      ],
    },
  },
];
