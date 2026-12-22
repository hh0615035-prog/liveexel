/**
 * Secret detection rules for `pnpm scan:secrets` (see scan-secrets.ts). Pure functions only.
 *
 * Findings report the file, line and rule, never the matched text, so the scan output can be
 * shared and logged safely. A line containing `secret-scan:allow` is skipped (use it only for
 * values that are provably not secrets, and say why next to it).
 */

export interface SecretRule {
  readonly name: string;
  readonly pattern: RegExp;
}

export interface SecretFinding {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
}

export const ALLOW_MARKER = 'secret-scan:allow';

/** Common credential formats. */
export const SECRET_RULES: readonly SecretRule[] = [
  { name: 'private-key', pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/ },
  { name: 'aws-access-key-id', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: 'github-fine-grained-token', pattern: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/ },
  { name: 'gitlab-token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'slack-token', pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { name: 'slack-webhook', pattern: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/ },
  { name: 'stripe-key', pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'anthropic-api-key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'openai-api-key', pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/ },
  { name: 'npm-token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: 'sendgrid-key', pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/ },
  {
    name: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  },
  {
    // password = "…", apiKey: '…', client_secret="…" (quoted value, 12+ characters, no spaces)
    name: 'secret-assignment',
    pattern:
      /[A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|api[_-]?key|private[_-]?key|access[_-]?key)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["'`][^"'`\s]{12,}["'`]/i,
  },
  {
    // SESSION_SECRET=… (env-file style line with an uppercase name)
    name: 'secret-env-assignment',
    pattern:
      /^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*\S{8,}/,
  },
];

/** Minimum length of a token checked for high entropy. */
const MIN_ENTROPY_TOKEN_LENGTH = 32;
/** Bits per character above which a mixed-case alphanumeric token looks random. */
const HIGH_ENTROPY_THRESHOLD = 4.3;

/** Shannon entropy of `text`, in bits per character. */
export const shannonEntropy = (text: string): number => {
  if (text.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
};

/**
 * Whether `token` looks like a random key: long, base64-like, with lowercase, uppercase and
 * digits, and high entropy. Hex-only strings (commit SHAs, hashes) and plain words do not count.
 */
export const isHighEntropyToken = (token: string): boolean =>
  token.length >= MIN_ENTROPY_TOKEN_LENGTH &&
  /[a-z]/.test(token) &&
  /[A-Z]/.test(token) &&
  /[0-9]/.test(token) &&
  shannonEntropy(token) >= HIGH_ENTROPY_THRESHOLD;

const TOKEN_PATTERN = new RegExp(`[A-Za-z0-9+/=_-]{${String(MIN_ENTROPY_TOKEN_LENGTH)},}`, 'g');

/** Rules that matched one line (each rule at most once). */
export const scanLine = (line: string): string[] => {
  if (line.includes(ALLOW_MARKER)) return [];
  const rules = SECRET_RULES.filter((rule) => rule.pattern.test(line)).map((rule) => rule.name);
  const tokens = line.match(TOKEN_PATTERN) ?? [];
  if (tokens.some(isHighEntropyToken)) rules.push('high-entropy-string');
  return rules;
};

/** Every finding in one file's text. */
export const scanText = (file: string, text: string): SecretFinding[] =>
  text
    .split(/\r?\n/)
    .flatMap((line, index) => scanLine(line).map((rule) => ({ file, line: index + 1, rule })));

/** True for `.env` and `.env.*` files, except the `.env.example` template. */
export const isForbiddenEnvFile = (path: string): boolean => {
  const name = path.split(/[\\/]/).pop() ?? '';
  return (name === '.env' || name.startsWith('.env.')) && name !== '.env.example';
};

/** Files whose content is expected to look random and is not scanned. */
export const isIgnoredPath = (path: string): boolean => {
  const normalized = path.replace(/\\/g, '/');
  return (
    normalized === 'pnpm-lock.yaml' ||
    normalized.endsWith('/pnpm-lock.yaml') ||
    normalized.includes('/__golden__/')
  );
};

/** Binary files (a NUL byte near the start) are not scanned. */
export const looksBinary = (bytes: Uint8Array): boolean => bytes.subarray(0, 8000).includes(0);
