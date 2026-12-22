/**
 * `pnpm scan:secrets` — fails (exit 1) if a file contains a likely secret or if a `.env` file
 * is part of the repository.
 *
 *   node tooling/scan-secrets.ts            all tracked and new (non-ignored) files
 *   node tooling/scan-secrets.ts --staged   the staged versions of staged files (pre-commit hook)
 *
 * Output names the file, line and rule, never the secret itself.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import {
  isForbiddenEnvFile,
  isIgnoredPath,
  looksBinary,
  scanText,
  type SecretFinding,
} from './secret-scan.ts';

/** Largest git output read at once (file lists, one staged file). */
const MAX_GIT_OUTPUT_BYTES = 256 * 1024 * 1024;

const git = (args: readonly string[]): Buffer =>
  execFileSync('git', args, { maxBuffer: MAX_GIT_OUTPUT_BYTES });

const nulSeparated = (output: Buffer): string[] =>
  output
    .toString('utf8')
    .split('\0')
    .filter((path) => path !== '');

const staged = process.argv.includes('--staged');

const files = staged
  ? nulSeparated(git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']))
  : nulSeparated(git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']));

const envFiles: string[] = [];
const findings: SecretFinding[] = [];

for (const file of files) {
  if (isForbiddenEnvFile(file)) {
    envFiles.push(file);
    continue;
  }
  if (isIgnoredPath(file)) continue;
  if (!staged && !existsSync(file)) continue; // tracked but deleted in the working tree
  const bytes = staged ? git(['show', `:${file}`]) : readFileSync(file);
  if (looksBinary(bytes)) continue;
  findings.push(...scanText(file, bytes.toString('utf8')));
}

const problems = [
  ...envFiles.map((file) => `${file}: .env files must never be committed (use .env.example)`),
  ...findings.map((f) => `${f.file}:${String(f.line)}: possible secret (${f.rule})`),
];

if (problems.length > 0) {
  process.stderr.write(
    [
      `Secret scan failed (${String(problems.length)} problem(s); values are not shown):`,
      ...problems.map((p) => `  ${p}`),
      'If a finding is not a secret, add "secret-scan:allow" on that line with a reason.',
      '',
    ].join('\n'),
  );
  process.exit(1);
}

process.stdout.write(
  `Secret scan passed (${String(files.length)} ${staged ? 'staged ' : ''}files checked).\n`,
);
