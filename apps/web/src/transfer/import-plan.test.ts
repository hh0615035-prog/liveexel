import {
  Table,
  maxImportColumns,
  maxNameLength,
  maxRowsPerTable,
  type CellValue,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { addTable } from '../canvas/commands.js';
import { NEW_COLUMN_WIDTH } from '../table/commands.js';
import { BOOLEAN_WORDS } from '../grid/words.js';
import { emptyWorkbook } from '../workbook/empty-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity } from '../workbook/test-kit.js';
import { csvOf, type ExportSheet } from './export-values.js';
import {
  displayNameOf,
  importedTable,
  planCsv,
  planXlsx,
  uniqueNames,
  xlsxValueOf,
  type CsvOptions,
  type XlsxField,
} from './import-plan.js';

const columnName = (n: number) => `Column ${String(n)}`;
const COMMA: CsvOptions = { delimiter: 'comma', decimal: 'dot', header: true };
const csv = (text: string, options: Partial<CsvOptions> = {}) =>
  planCsv(text, { ...COMMA, ...options }, BOOLEAN_WORDS, columnName);

const number = (value: string): CellValue => ({ type: 'number', value });
const text = (value: string): CellValue => ({ type: 'text', value });
const EMPTY: CellValue = { type: 'empty' };

describe('planCsv', () => {
  it('names columns by the header row and infers their types', () => {
    const plan = csv('Item,Qty,Paid\nTea,2,true\nCoffee,1.5,false\n');
    expect(plan.columns).toEqual([
      { name: 'Item', type: 'text' },
      { name: 'Qty', type: 'number' },
      { name: 'Paid', type: 'boolean' },
    ]);
    expect(plan.rows).toEqual([
      [text('Tea'), number('2'), { type: 'boolean', value: true }],
      [text('Coffee'), number('1.5'), { type: 'boolean', value: false }],
    ]);
    expect(plan.problems).toEqual([]);
  });

  it('without a header, names columns by number and imports the first row as data', () => {
    const plan = csv('1,2\n3,4\n', { header: false });
    expect(plan.columns.map((column) => column.name)).toEqual(['Column 1', 'Column 2']);
    expect(plan.rows).toEqual([
      [number('1'), number('2')],
      [number('3'), number('4')],
    ]);
  });

  it('fills in blank names, trims and cuts long ones, and numbers repeats', () => {
    const long = 'x'.repeat(maxNameLength + 10);
    const plan = csv(` Name ,,Name,${long}\na,b,c,d\n`);
    expect(plan.columns.map((column) => column.name)).toEqual([
      'Name',
      'Column 2',
      'Name 2',
      'x'.repeat(maxNameLength),
    ]);
  });

  it('reads the chosen delimiter and decimal separator', () => {
    const plan = csv('Item;Price\nTea;1.234,5\nCake;"2,5"\n', {
      delimiter: 'semicolon',
      decimal: 'comma',
    });
    expect(plan.rows).toEqual([
      [text('Tea'), number('1234.5')],
      [text('Cake'), number('2.5')],
    ]);
  });

  it('reports each row with the wrong number of fields by its line and leaves it out', () => {
    const plan = csv('a,b,c\n1,2,3\n\n4,5\n6,7,8,9\n10,11,12\n');
    expect(plan.rows).toEqual([
      [number('1'), number('2'), number('3')],
      [number('10'), number('11'), number('12')],
    ]);
    expect(plan.problems).toEqual([
      { code: 'fieldCount', line: 4, expected: 3, found: 2 },
      { code: 'fieldCount', line: 5, expected: 3, found: 4 },
    ]);
  });

  it('reports a quoted field that never closes and keeps the rows before it', () => {
    const plan = csv('a,b\n1,2\n3,"open\n4,5\n');
    expect(plan.rows).toEqual([[number('1'), number('2')]]);
    expect(plan.problems).toEqual([{ code: 'unclosedQuote', line: 3 }]);
  });

  it('skips blank rows, and a file of nothing plans nothing', () => {
    expect(csv('a\n,\n\n1\n').rows).toEqual([[number('1')]]);
    expect(csv('a,b\n,\n').rows).toEqual([]);
    expect(csv('')).toEqual({ columns: [], rows: [], problems: [] });
    expect(csv('\n\n , \n')).toEqual({ columns: [], rows: [], problems: [] });
  });

  it('undoes the export’s formula guard, so guarded fields come back as written', () => {
    const plan = csv("n,f\n'-5,'=SUM(A1)\n'-2.5,'@x\n");
    expect(plan.columns.map((column) => column.type)).toEqual(['number', 'text']);
    expect(plan.rows).toEqual([
      [number('-5'), text('=SUM(A1)')],
      [number('-2.5'), text('@x')],
    ]);
  });

  it('keeps identifiers with leading zeros as text', () => {
    expect(csv('zip\n01234\n10115\n').columns).toEqual([{ name: 'zip', type: 'text' }]);
  });

  it('leaves out columns past the column limit and says so once', () => {
    const width = maxImportColumns + 5;
    const row = Array.from({ length: width }, (_, index) => String(index)).join(',');
    const plan = csv(`${row}\n${row}\n`);
    expect(plan.columns).toHaveLength(maxImportColumns);
    expect(plan.rows[0]).toHaveLength(maxImportColumns);
    expect(plan.problems).toEqual([
      { code: 'tooManyColumns', max: maxImportColumns, found: width },
    ]);
  });

  it('leaves out rows past the row limit, from the line of the first one left out', () => {
    const plan = csv(`n\n${'1\n'.repeat(maxRowsPerTable + 3)}`);
    expect(plan.rows).toHaveLength(maxRowsPerTable);
    expect(plan.problems).toEqual([
      { code: 'tooManyRows', line: maxRowsPerTable + 2, max: maxRowsPerTable },
    ]);
  });

  it('reads back what the CSV export wrote, for every delimiter and decimal separator', () => {
    const sheet: ExportSheet = {
      name: 'T',
      header: ['Text', 'Number', 'Amount', 'When', 'Flag', 'Data'],
      rows: [
        [
          text('=cmd|"/c calc"!A1'),
          number('-12.50'),
          { type: 'currency', amount: '3.50', currency: 'EUR' },
          { type: 'datetime', value: '2026-12-22T10:00:00Z' },
          { type: 'boolean', value: true },
          { type: 'json', value: { a: [1, 'x;y'] } },
        ],
        [text('line\nbreak, "quoted"'), number('1234.5'), EMPTY, EMPTY, EMPTY, EMPTY],
      ],
    };
    for (const delimiter of ['comma', 'semicolon', 'tab', 'pipe'] as const) {
      for (const decimal of ['dot', 'comma'] as const) {
        const plan = csv(csvOf(sheet, delimiter, decimal), { delimiter, decimal });
        expect(plan.columns.map((column) => column.name)).toEqual(sheet.header);
        expect(plan.rows).toEqual(sheet.rows);
        expect(plan.problems).toEqual([]);
      }
    }
  });
});

describe('XLSX values', () => {
  it('turns each kind of cell into a value', () => {
    expect(xlsxValueOf(null)).toEqual(EMPTY);
    expect(xlsxValueOf('  ')).toEqual(EMPTY);
    expect(xlsxValueOf('Tea')).toEqual(text('Tea'));
    expect(xlsxValueOf('=1+1')).toEqual(text('=1+1'));
    expect(xlsxValueOf(true)).toEqual({ type: 'boolean', value: true });
    expect(xlsxValueOf({ number: '1.5E-3' })).toEqual(number('0.0015'));
    expect(xlsxValueOf({ number: 'NaN' })).toEqual(text('NaN'));
    expect(xlsxValueOf(new Date(Date.UTC(2026, 0, 2)))).toEqual({
      type: 'datetime',
      value: '2026-01-02T00:00:00Z',
    });
    expect(xlsxValueOf(new Date(Number.NaN))).toEqual(EMPTY);
  });

  it('pads short rows, takes the widest row as the width, and types mixed columns as text', () => {
    const rows: XlsxField[][] = [
      ['Name', { number: '2026' }],
      ['a', { number: '1' }, true],
      ['b', 'x'],
      [null, null, null],
      [{ number: '5' }],
    ];
    const plan = planXlsx(rows, true, columnName);
    expect(plan.columns).toEqual([
      { name: 'Name', type: 'text' },
      { name: '2026', type: 'text' },
      { name: 'Column 3', type: 'boolean' },
    ]);
    expect(plan.rows).toEqual([
      [text('a'), text('1'), { type: 'boolean', value: true }],
      [text('b'), text('x'), EMPTY],
      [text('5'), EMPTY, EMPTY],
    ]);
    expect(plan.problems).toEqual([]);
  });

  it('keeps one-type columns as that type, without a header too', () => {
    const plan = planXlsx(
      [
        [{ number: '1' }, false],
        [{ number: '2.5' }, null],
      ],
      false,
      columnName,
    );
    expect(plan.columns).toEqual([
      { name: 'Column 1', type: 'number' },
      { name: 'Column 2', type: 'boolean' },
    ]);
    expect(plan.rows).toEqual([
      [number('1'), { type: 'boolean', value: false }],
      [number('2.5'), EMPTY],
    ]);
  });

  it('numbers rows from 1 when it cuts at the row limit', () => {
    const rows: XlsxField[][] = [
      ['n'],
      ...Array.from({ length: maxRowsPerTable + 1 }, (): XlsxField[] => [{ number: '1' }]),
    ];
    expect(planXlsx(rows, true, columnName).problems).toEqual([
      { code: 'tooManyRows', line: maxRowsPerTable + 2, max: maxRowsPerTable },
    ]);
  });
});

describe('names', () => {
  it('numbers repeated names, keeping them within the longest name', () => {
    expect(uniqueNames(['a', 'a', 'b', 'a', 'a 2'])).toEqual(['a', 'a 2', 'b', 'a 3', 'a 2 2']);
    const long = 'y'.repeat(maxNameLength);
    const [, second = ''] = uniqueNames([long, long]);
    expect(second).toHaveLength(maxNameLength);
    expect(second.endsWith(' 2')).toBe(true);
  });

  it('makes display names from file text, or nothing when blank', () => {
    expect(displayNameOf('  Sales  ')).toBe('Sales');
    expect(displayNameOf('   ')).toBeUndefined();
    expect(displayNameOf(`${'z'.repeat(maxNameLength)}  more`)).toBe('z'.repeat(maxNameLength));
  });
});

describe('importedTable', () => {
  const plan = csv('Item,Qty\nTea,2\n,\nCake,\n');

  it('holds the plan: its columns, a row per row and a cell per filled value', () => {
    let next = 0;
    const table = importedTable(
      plan,
      'Orders',
      { x: 10, y: 20 },
      {
        identity: counterIdentity(),
        newId: () => `id-${String((next += 1))}`,
      },
    );
    expect(Table.safeParse(table).success).toBe(true);
    expect(table.name).toBe('Orders');
    expect(table.position).toEqual({ x: 10, y: 20 });
    expect(table.columns.map((column) => [column.name, column.type, column.width])).toEqual([
      ['Item', 'text', NEW_COLUMN_WIDTH],
      ['Qty', 'number', NEW_COLUMN_WIDTH],
    ]);
    expect(table.rows).toHaveLength(2);
    expect(table.cells.map((cell) => cell.value)).toEqual([text('Tea'), number('2'), text('Cake')]);
    const [item, qty] = table.columns;
    const [first, second] = table.rows;
    expect(table.cells.map((cell) => [cell.rowId, cell.columnId])).toEqual([
      [first?.id, item?.id],
      [first?.id, qty?.id],
      [second?.id, item?.id],
    ]);
    expect(new Set([table.id, ...table.cells.map((cell) => cell.id)]).size).toBe(4);
  });

  it('becomes a table through one operation, undone in one step', () => {
    let next = 0;
    const maker = { identity: counterIdentity(), newId: () => `n${String((next += 1))}` };
    const store = createWorkbookStore(
      emptyWorkbook('Book', () => 'wb'),
      counterIdentity(),
    );
    const table = importedTable(plan, 'Orders', { x: 0, y: 0 }, maker);
    const result = store.dispatch(addTable(store.getState().workbook, table, maker));
    expect(result.ok).toBe(true);
    expect(store.getState().workbook.tables.map((each) => each.name)).toEqual(['Orders']);
    expect(store.getState().workbook.tables[0]?.cells).toHaveLength(3);
    store.undo();
    expect(store.getState().workbook.tables).toEqual([]);
  });
});
