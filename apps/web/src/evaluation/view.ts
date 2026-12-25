// What the page keeps of the worker's evaluation: the newest snapshot by cell, the cells to flash,
// the server's errors of live cells (polled), and the terminal panel's error log. Pure: the
// provider holds it in React state.
import {
  ProxyErrorCode,
  maxTerminalEntries,
  proxyErrorMessageKey,
  type CellId,
  type ServerCellState,
} from '@livetables/contracts';
import type { CellMark } from '../grid/types.js';
import { isMessageKey, type MessageKey } from '../i18n/translate.js';
import { cellStateOf } from './cell-state.js';
import type { CellRuntime, EvaluationSnapshot } from './protocol.js';

/** One error in the terminal panel. */
export interface TerminalEntry {
  /** Unique within the page, in the order entries were added. */
  readonly id: number;
  /** When it was logged, in milliseconds since the epoch. */
  readonly at: number;
  readonly cellId: CellId;
  readonly code: string;
}

/** What the server last reported about a live cell (its worker runs and recomputes). */
export interface ServerCellView {
  /** Error codes of its last server run, sorted (empty: none). */
  readonly errors: readonly string[];
  /** Since when its source fails, once it is marked unavailable (UTC ISO); null: available. */
  readonly unavailableSince: string | null;
}

export interface EvaluationView {
  /** The snapshot's generation (0: none yet). */
  readonly generation: number;
  readonly cells: ReadonlyMap<string, CellRuntime>;
  /** The server's errors of live cells, kept across snapshots. */
  readonly serverCells: ReadonlyMap<string, ServerCellView>;
  /** Cells the newest recompute changed, until their flash is over. */
  readonly flashing: ReadonlySet<string>;
  /** Oldest first, at most `maxTerminalEntries`. */
  readonly entries: readonly TerminalEntry[];
  readonly nextEntryId: number;
}

export const EMPTY_VIEW: EvaluationView = {
  generation: 0,
  cells: new Map(),
  serverCells: new Map(),
  flashing: new Set(),
  entries: [],
  nextEntryId: 1,
};

/** The view after a snapshot arrived at `at`: its errors are added to the log. */
export const withSnapshot = (
  view: EvaluationView,
  snapshot: EvaluationSnapshot,
  at: number,
  maxEntries: number = maxTerminalEntries,
): EvaluationView => {
  const added = snapshot.raised.map((raised, index): TerminalEntry => ({
    id: view.nextEntryId + index,
    at,
    cellId: raised.cellId,
    code: raised.code,
  }));
  return {
    generation: snapshot.generation,
    cells: new Map(Object.entries(snapshot.cells)),
    serverCells: view.serverCells,
    // The first evaluation of an opened workbook is no change the user made: nothing flashes.
    flashing: new Set(view.generation === 0 ? [] : snapshot.changed),
    entries: [...view.entries, ...added].slice(-maxEntries),
    nextEntryId: view.nextEntryId + added.length,
  };
};

/**
 * The view after the server reported `cells` at `at`: their errors replace the earlier ones,
 * and every error code a cell did not have before is added to the log.
 */
export const withServerCells = (
  view: EvaluationView,
  cells: readonly ServerCellState[],
  at: number,
  maxEntries: number = maxTerminalEntries,
): EvaluationView => {
  const serverCells = new Map(view.serverCells);
  const added: TerminalEntry[] = [];
  for (const cell of cells) {
    const before = new Set(serverCells.get(cell.cellId)?.errors ?? []);
    for (const code of cell.errors) {
      if (before.has(code)) continue;
      added.push({ id: view.nextEntryId + added.length, at, cellId: cell.cellId, code });
    }
    serverCells.set(cell.cellId, {
      errors: [...cell.errors],
      unavailableSince: cell.unavailableSince,
    });
  }
  return {
    ...view,
    serverCells,
    entries: [...view.entries, ...added].slice(-maxEntries),
    nextEntryId: view.nextEntryId + added.length,
  };
};

/** The view once the flash of `generation` is over (a newer snapshot keeps its own). */
export const withoutFlash = (view: EvaluationView, generation: number): EvaluationView =>
  view.generation !== generation || view.flashing.size === 0
    ? view
    : { ...view, flashing: new Set() };

/** The mark of a cell, or undefined for a plain cell that did not just change. */
export const markOf = (view: EvaluationView, cellId: string): CellMark | undefined => {
  const runtime = view.cells.get(cellId);
  const fromServer = view.serverCells.get(cellId);
  const flash = view.flashing.has(cellId) ? { flash: view.generation } : {};
  if (runtime === undefined && fromServer === undefined) {
    return view.flashing.has(cellId)
      ? { state: undefined, local: false, server: false, ...flash }
      : undefined;
  }
  // The server's errors count as much as this browser's: they are the errors of its runs.
  const errorCodes = [...new Set([...(runtime?.errorCodes ?? []), ...(fromServer?.errors ?? [])])];
  const state = cellStateOf({
    conflict: false,
    errorCodes,
    stale: runtime?.stale ?? false,
    changedInDraft: false,
    live: runtime?.live ?? true,
  });
  const unavailable =
    fromServer?.unavailableSince === null || fromServer === undefined
      ? {}
      : { unavailableSince: fromServer.unavailableSince };
  return {
    state,
    local: runtime?.local ?? false,
    server: runtime?.server ?? false,
    ...unavailable,
    ...flash,
  };
};

/** The short message of each error code in the terminal panel. */
const ERROR_MESSAGES: Readonly<Record<string, MessageKey>> = {
  BrokenReference: 'cellError.BrokenReference',
  InvalidEffectTarget: 'cellError.InvalidEffectTarget',
  TypeMismatch: 'cellError.TypeMismatch',
  CurrencyMismatch: 'cellError.CurrencyMismatch',
  DivisionByZero: 'cellError.DivisionByZero',
  InvalidConfig: 'cellError.InvalidConfig',
  InvalidValue: 'cellError.InvalidValue',
  BUDGET_EXCEEDED: 'cellError.BUDGET_EXCEEDED',
  CycleDetected: 'cellError.CycleDetected',
  InvalidSchema: 'cellError.InvalidSchema',
  UnsupportedNode: 'cellError.UnsupportedNode',
  UnknownBlock: 'cellError.UnknownBlock',
  RecursiveBlock: 'cellError.RecursiveBlock',
  InternalError: 'cellError.InternalError',
  ValueNotStored: 'cellError.ValueNotStored',
  UPSTREAM_STATUS: 'cellError.UPSTREAM_STATUS',
  INVALID_RESPONSE: 'cellError.INVALID_RESPONSE',
};

/** The message of an error code: the engine's, the worker's, or a proxy error's. */
export const errorMessageKey = (code: string): MessageKey => {
  if (Object.hasOwn(ERROR_MESSAGES, code)) return ERROR_MESSAGES[code] ?? 'cellError.unknown';
  const proxy = ProxyErrorCode.safeParse(code);
  if (proxy.success) {
    const key = proxyErrorMessageKey(proxy.data);
    if (isMessageKey(key)) return key;
  }
  return 'cellError.unknown';
};

/** A time of day as the clock shows it (HH:MM, 24 hours) in `timeZone` (absent: the system's). */
export const clockTimeOf = (iso: string, timeZone?: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(new Date(iso));
