import { CellId } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '../i18n/translate.js';
import type { CellRuntime, EvaluationSnapshot } from './protocol.js';
import {
  EMPTY_VIEW,
  clockTimeOf,
  errorMessageKey,
  markOf,
  withServerCells,
  withSnapshot,
  withoutFlash,
} from './view.js';

const id = (value: string) => CellId.parse(value);
const runtime = (change: Partial<CellRuntime> = {}): CellRuntime => ({
  value: { type: 'number', value: '1' },
  live: true,
  local: false,
  server: false,
  pending: false,
  stale: false,
  errorCodes: [],
  ...change,
});
const snapshot = (change: Partial<EvaluationSnapshot> = {}): EvaluationSnapshot => ({
  generation: 1,
  cells: {},
  changed: [],
  raised: [],
  ...change,
});

/** A view after the workbook's first evaluation. */
const OPENED = withSnapshot(EMPTY_VIEW, snapshot(), 0);

describe('evaluation view', () => {
  it('takes the cells and the changed cells of each snapshot', () => {
    const view = withSnapshot(
      OPENED,
      snapshot({ generation: 3, cells: { a: runtime() }, changed: [id('a')] }),
      1000,
    );
    expect(view.generation).toBe(3);
    expect(view.cells.get('a')).toEqual(runtime());
    expect([...view.flashing]).toEqual(['a']);
  });

  it('flashes nothing on the first evaluation of an opened workbook', () => {
    const first = withSnapshot(
      EMPTY_VIEW,
      snapshot({ cells: { a: runtime() }, changed: [id('a')] }),
      0,
    );
    expect(first.flashing.size).toBe(0);
    expect(first.cells.get('a')).toEqual(runtime());
  });

  it('logs each raised error with its time, numbering entries in order', () => {
    const first = withSnapshot(
      EMPTY_VIEW,
      snapshot({ raised: [{ cellId: id('a'), code: 'DivisionByZero' }] }),
      1000,
    );
    const second = withSnapshot(
      first,
      snapshot({
        generation: 2,
        raised: [
          { cellId: id('b'), code: 'BrokenReference' },
          { cellId: id('c'), code: 'BUDGET_EXCEEDED' },
        ],
      }),
      2000,
    );
    expect(second.entries).toEqual([
      { id: 1, at: 1000, cellId: 'a', code: 'DivisionByZero' },
      { id: 2, at: 2000, cellId: 'b', code: 'BrokenReference' },
      { id: 3, at: 2000, cellId: 'c', code: 'BUDGET_EXCEEDED' },
    ]);
    expect(second.nextEntryId).toBe(4);
  });

  it('keeps only the newest entries', () => {
    let view = EMPTY_VIEW;
    for (let index = 0; index < 5; index += 1) {
      view = withSnapshot(view, snapshot({ raised: [{ cellId: id('a'), code: 'X' }] }), index, 3);
    }
    expect(view.entries.map((entry) => entry.id)).toEqual([3, 4, 5]);
  });

  it('ends the flash of its own generation only', () => {
    const view = withSnapshot(OPENED, snapshot({ generation: 2, changed: [id('a')] }), 0);
    expect(withoutFlash(view, 1)).toBe(view);
    expect(withoutFlash(view, 2).flashing.size).toBe(0);
    expect(withoutFlash(view, 2).cells).toBe(view.cells);
  });

  it('marks cells by their state, the local and server flags and the flash', () => {
    const view = withSnapshot(
      OPENED,
      snapshot({
        generation: 7,
        cells: {
          live: runtime({ local: true }),
          failed: runtime({ errorCodes: ['DivisionByZero'] }),
          server: runtime({ server: true, pending: true }),
        },
        changed: [id('live'), id('plain')],
      }),
      0,
    );
    expect(markOf(view, 'live')).toEqual({ state: 'live', local: true, server: false, flash: 7 });
    expect(markOf(view, 'failed')).toEqual({ state: 'error', local: false, server: false });
    expect(markOf(view, 'server')).toEqual({ state: 'live', local: false, server: true });
    // A plain cell that a sendToCell effect changed still flashes.
    expect(markOf(view, 'plain')).toEqual({
      state: undefined,
      local: false,
      server: false,
      flash: 7,
    });
    expect(markOf(view, 'other')).toBeUndefined();
  });

  it('has a short message for every engine error code in every language', () => {
    const codes = [
      'BrokenReference',
      'InvalidEffectTarget',
      'TypeMismatch',
      'CurrencyMismatch',
      'DivisionByZero',
      'InvalidConfig',
      'InvalidValue',
      'BUDGET_EXCEEDED',
      'CycleDetected',
      'InvalidSchema',
      'UnsupportedNode',
      'UnknownBlock',
      'RecursiveBlock',
      'InternalError',
    ];
    for (const code of codes) {
      expect(errorMessageKey(code)).toBe(`cellError.${code}`);
      for (const messages of Object.values(MESSAGES)) {
        expect(messages[errorMessageKey(code)].length).toBeGreaterThan(0);
      }
    }
    expect(errorMessageKey('SomethingNew')).toBe('cellError.unknown');
    expect(errorMessageKey('toString')).toBe('cellError.unknown');
  });
});

describe('server cells in the view', () => {
  const failing = {
    cellId: id('rate'),
    value: { type: 'number', value: '1' } as const,
    errors: ['TIMEOUT'],
    unavailableSince: null,
  };

  it('keeps the server errors of live cells and logs each new code once', () => {
    const first = withServerCells(OPENED, [failing], 1000);
    expect(first.serverCells.get('rate')).toEqual({ errors: ['TIMEOUT'], unavailableSince: null });
    expect(first.entries).toEqual([{ id: 1, at: 1000, cellId: 'rate', code: 'TIMEOUT' }]);
    // The same error again adds nothing; a new one is logged.
    const again = withServerCells(first, [failing], 2000);
    expect(again.entries).toHaveLength(1);
    const worse = withServerCells(
      again,
      [{ ...failing, errors: ['TIMEOUT', 'UPSTREAM_STATUS'] }],
      3000,
    );
    expect(worse.entries.map((entry) => entry.code)).toEqual(['TIMEOUT', 'UPSTREAM_STATUS']);
    // A good run clears them.
    const fine = withServerCells(worse, [{ ...failing, errors: [] }], 4000);
    expect(fine.serverCells.get('rate')?.errors).toEqual([]);
    // Snapshots of this browser keep them.
    const later = withSnapshot(
      worse,
      snapshot({ generation: 2, cells: { rate: runtime() } }),
      5000,
    );
    expect(later.serverCells).toBe(worse.serverCells);
  });

  it('marks a cell with server errors as failed, and an unavailable source with its time', () => {
    const view = withSnapshot(
      OPENED,
      snapshot({ generation: 2, cells: { rate: runtime({ server: true, pending: true }) } }),
      0,
    );
    expect(markOf(view, 'rate')).toEqual({ state: 'live', local: false, server: true });
    const failed = withServerCells(view, [failing], 0);
    expect(markOf(failed, 'rate')).toMatchObject({ state: 'error', server: true });
    const unavailable = withServerCells(
      view,
      [{ ...failing, unavailableSince: '2026-12-25T10:05:00.000Z' }],
      0,
    );
    expect(markOf(unavailable, 'rate')).toMatchObject({
      state: 'error',
      unavailableSince: '2026-12-25T10:05:00.000Z',
    });
    // A server cell this browser has not evaluated yet still shows its errors.
    expect(markOf(withServerCells(OPENED, [failing], 0), 'rate')).toMatchObject({
      state: 'error',
    });
  });

  it('names worker and proxy errors in every locale', () => {
    for (const code of ['UPSTREAM_STATUS', 'INVALID_RESPONSE', 'ValueNotStored']) {
      expect(errorMessageKey(code)).toBe(`cellError.${code}`);
    }
    expect(errorMessageKey('TIMEOUT')).toBe('errors.proxy.timeout');
    expect(errorMessageKey('RATE_LIMITED')).toBe('errors.proxy.rateLimited');
    expect(errorMessageKey('NOT_A_CODE')).toBe('cellError.unknown');
    for (const messages of Object.values(MESSAGES)) {
      expect(messages['cellState.unavailableSince']).toContain('{time}');
    }
  });

  it('shows times of day as HH:MM', () => {
    expect(clockTimeOf('2026-12-25T09:05:00.000Z', 'UTC')).toBe('09:05');
    expect(clockTimeOf('2026-12-25T21:45:00.000Z', 'Europe/Berlin')).toBe('22:45');
  });
});
