import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

const compose = read('docker-compose.yml');
const workflow = read('.github/workflows/ci.yml');

const images = (yaml: string): string[] =>
  [...yaml.matchAll(/^\s*image:\s*(\S+)\s*$/gm)].map((m) => m[1] ?? '');

describe('docker-compose.yml', () => {
  it('pins the Postgres image to an exact version', () => {
    expect(images(compose)).toHaveLength(1);
    expect(images(compose)[0]).toMatch(/^postgres:\d+\.\d+(-[a-z0-9.]+)?$/);
  });

  it('keeps the data in a named volume', () => {
    expect(compose).toMatch(/^\s+- postgres-data:\/var\/lib\/postgresql\s*$/m);
    expect(compose).toMatch(/^volumes:\s*\n\s+postgres-data:\s*$/m);
  });

  it('has a pg_isready healthcheck', () => {
    expect(compose).toMatch(/healthcheck:\s*\n\s+test: \[.*pg_isready.*\]/);
  });

  it('publishes the port on localhost only', () => {
    expect(compose).toContain("- '127.0.0.1:5432:5432'");
  });

  it('uses the same image as the CI database service', () => {
    expect(images(workflow)).toEqual(images(compose));
  });
});

describe('server-core', () => {
  it('seeds the same sample workbook the web app opens in development', () => {
    const seed: unknown = JSON.parse(read('packages/server-core/src/seed/sample-workbook.json'));
    const web: unknown = JSON.parse(read('apps/web/src/workbook/fixtures/sample-workbook.json'));
    expect(seed).toEqual(web);
  });

  it('names migrations <4-digit number>_<name>.sql, numbered without gaps', () => {
    const files = readdirSync(
      fileURLToPath(new URL('../packages/server-core/migrations', import.meta.url)),
    ).sort();
    expect(files.length).toBeGreaterThan(0);
    files.forEach((file, index) => {
      expect(file).toMatch(/^\d{4}_[a-z0-9_-]+\.sql$/);
      expect(Number(file.slice(0, 4))).toBe(index + 1);
      const sqlText = read(`packages/server-core/migrations/${file}`);
      expect(sqlText).toMatch(/^-- Up Migration$/m);
      expect(sqlText).toMatch(/^-- Down Migration$/m);
    });
  });
});
