import { maxImportFileBytes } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { BOOLEAN_WORDS } from '../grid/words.js';
import {
  isXlsxName,
  loadImportFile,
  planOf,
  tableNameOf,
  type ImportOptions,
  type ImportSource,
} from './import-file.js';
import type { XlsxRead } from './xlsx.js';

const OPTIONS: ImportOptions = { delimiter: 'comma', decimal: 'dot', header: true, sheet: 0 };
const columnName = (n: number) => `Column ${String(n)}`;
const neverRead = (): Promise<XlsxRead> => Promise.reject(new Error('not expected'));

describe('loadImportFile', () => {
  it('refuses a file over the size cap without reading it', async () => {
    let read = false;
    const file = new File([new Uint8Array(maxImportFileBytes + 1)], 'big.xlsx');
    const result = await loadImportFile(file, () => {
      read = true;
      return Promise.resolve({ ok: true, sheets: [] });
    });
    expect(result).toEqual({ ok: false, reason: 'tooLarge' });
    expect(read).toBe(false);
  });

  it('takes a file of exactly the cap', async () => {
    const file = new File([new Uint8Array(maxImportFileBytes)], 'edge.csv');
    expect((await loadImportFile(file, neverRead)).ok).toBe(true);
  });

  it('reads other files as CSV text', async () => {
    const result = await loadImportFile(new File(['a,b\n1,2\n'], 'data.csv'), neverRead);
    expect(result).toEqual({
      ok: true,
      source: { kind: 'csv', fileName: 'data.csv', text: 'a,b\n1,2\n' },
    });
  });

  it('reads .xlsx files as workbooks, and passes on why one cannot be read', async () => {
    const sheets = [{ name: 'S', rows: [['x']] }];
    const ok = await loadImportFile(new File(['zip'], 'Book.XLSX'), () =>
      Promise.resolve({ ok: true, sheets }),
    );
    expect(ok).toEqual({ ok: true, source: { kind: 'xlsx', fileName: 'Book.XLSX', sheets } });
    const old = await loadImportFile(new File(['zip'], 'old.xlsx'), () =>
      Promise.resolve({ ok: false, reason: 'notXlsx' }),
    );
    expect(old).toEqual({ ok: false, reason: 'notXlsx' });
    const broken = await loadImportFile(new File(['zip'], 'bad.xlsx'), neverRead);
    expect(broken).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('tells .xlsx names by their extension', () => {
    expect(isXlsxName('a.xlsx')).toBe(true);
    expect(isXlsxName('a.XLSX')).toBe(true);
    expect(isXlsxName('a.xls')).toBe(false);
    expect(isXlsxName('xlsx.csv')).toBe(false);
  });
});

describe('planOf', () => {
  it('plans CSV text with the CSV options', () => {
    const source: ImportSource = { kind: 'csv', fileName: 'a.csv', text: 'a;b\n1;2\n' };
    const plan = planOf(source, { ...OPTIONS, delimiter: 'semicolon' }, BOOLEAN_WORDS, columnName);
    expect(plan.columns.map((column) => column.name)).toEqual(['a', 'b']);
  });

  it('plans the chosen sheet of a workbook; a sheet that is not there plans nothing', () => {
    const source: ImportSource = {
      kind: 'xlsx',
      fileName: 'b.xlsx',
      sheets: [
        { name: 'One', rows: [['first']] },
        { name: 'Two', rows: [['second'], ['x']] },
      ],
    };
    const second = planOf(source, { ...OPTIONS, sheet: 1 }, BOOLEAN_WORDS, columnName);
    expect(second.columns.map((column) => column.name)).toEqual(['second']);
    expect(second.rows).toEqual([[{ type: 'text', value: 'x' }]]);
    const missing = planOf(source, { ...OPTIONS, sheet: 5 }, BOOLEAN_WORDS, columnName);
    expect(missing.columns).toEqual([]);
  });
});

describe('tableNameOf', () => {
  it('names a table after its file, without the extension', () => {
    expect(tableNameOf('Sales 2026.csv')).toBe('Sales 2026');
    expect(tableNameOf('archive.tar.xlsx')).toBe('archive.tar');
    expect(tableNameOf('noextension')).toBe('noextension');
    expect(tableNameOf('.csv')).toBeUndefined();
  });
});
