// The schema editor of one cell (a tab in the main area): a React Flow graph of the cell's schema,
// a palette, an inspector and, in split view, the table beside it with selections kept in step.
// Edits go to the tab's draft, never to the workbook; only Apply dispatches one setCellSchema
// operation to the store. Run (Ctrl+Enter) previews the draft with the engine's dry run.
import {
  CustomBlockId,
  maxNodesPerSchema,
  versionOfNode,
  type CellReference,
  type Column,
  type CellSchema,
  type CellValue,
  type CustomBlock,
  type Edge,
  type PortType,
  type SchemaNode,
  type Workbook,
} from '@livetables/contracts';
import { analyzeChange, type PortConflict } from '@livetables/engine';
import {
  Background,
  Controls,
  ReactFlow,
  type Connection,
  type Edge as FlowEdge,
  type NodeTypes,
  type OnDelete,
  type OnEdgesChange,
  type OnNodesChange,
} from '@xyflow/react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { cellPlaces, positionLabel, referenceLabel, type CellPosition } from '../canvas/flow.js';
import { useEvaluation } from '../evaluation/EvaluationProvider.js';
import type { SelectRequest } from '../grid/Grid.js';
import { cellFormatFor, type FormatColumn } from '../grid/locale-format.js';
import { BOOLEAN_WORDS, cellWordsOf } from '../grid/words.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Translate } from '../i18n/translate.js';
import type { Density } from '../preferences.js';
import type { OperationMaker } from '../table/commands.js';
import { TYPE_LABELS, describeHistoryError } from '../table/describe.js';
import { DiagnosticList } from '../table/TableDialogs.js';
import { TableView } from '../table/TableView.js';
import { isTextEntry } from '../shell/shortcuts.js';
import { Button } from '../ui/Button.js';
import { SelectField } from '../ui/Field.js';
import { useWorkbook, useWorkbookStore } from '../workbook/WorkbookProvider.js';
import { selectWorkbook } from '../workbook/selectors.js';
import { applyPlan, changedSinceDraft, siteOf, storedSchemaAt } from './apply.js';
import { useDraftEntry, useDrafts, useSchemaDrafts } from './context.js';
import {
  blockNode,
  describeExtractProblem,
  extractBlock,
  saveBlockOperation,
  unpackNode,
  upgradeNode,
  type SaveTarget,
} from './custom-blocks.js';
import { cellChoices, defaultChoice, describeNode } from './describe.js';
import { draftKey, entryOf, type DraftSaveStatus } from './drafts.js';
import { flowLabels } from './flow-labels.js';
import {
  edgeOfConnection,
  flowEdgesOf,
  flowNodesOf,
  type SchemaFlowNode,
  type Size,
} from './flow-model.js';
import {
  EMPTY_SCHEMA,
  LAYOUT_SPACING,
  REFERENCE_KINDS,
  addNode,
  connect,
  disconnect,
  newNode,
  placeForNew,
  positionsOf,
  removeElements,
  replaceNode,
  storedFormOf,
  withTarget,
  type ConnectProblem,
  type PaletteKind,
  type Point,
} from './graph.js';
import { Inspector } from './Inspector.js';
import { Palette } from './Palette.js';
import { DebugPanel } from './DebugPanel.js';
import {
  clampStep,
  debugSchema,
  edgeValuesAt,
  shownNodeOf,
  MAX_EDGE_LABEL_LENGTH,
  type DebugRun,
} from './debug.js';
import { shorten } from './describe.js';
import { PREVIEW_MAKER, runDraft, type RunClock, type RunOutcome } from './run.js';
import { AiDebugPanel } from './AiDebugPanel.js';
import { AiSchemaPanel } from './AiSchemaPanel.js';
import { RunResult } from './RunResult.js';
import { SaveBlockDialog, type SaveBlockChoice } from './SaveBlockDialog.js';
import { SchemaNodeView } from './SchemaNodeView.js';
import { editorShortcutOf } from './shortcuts.js';
import { ShortcutsDialog } from './ShortcutsDialog.js';
import { cellForNodes, indexesOf, nodesForCell } from './sync.js';
import { connectionRefusal, insertConvert, portTypesIn, portTypesLabel } from './typing.js';

const NODE_TYPES: NodeTypes = { schema: SchemaNodeView };
const DELETE_KEYS = ['Delete', 'Backspace'];
const NO_IDS: ReadonlySet<string> = new Set();
const NO_BLOCKS: readonly CustomBlock[] = [];
/** Fitting the graph never zooms in past 100%. */
const FIT_VIEW = { maxZoom: 1 };

const CONNECT_PROBLEMS = {
  sameNode: 'schema.connect.sameNode',
  unknownPort: 'schema.connect.unknownPort',
  loop: 'schema.connect.loop',
} as const satisfies Record<ConnectProblem, string>;

const STATUS_TEXT = {
  failed: 'schema.status.keepFailed',
  tooLarge: 'schema.status.tooLarge',
} as const;

const keepProblem = (status: DraftSaveStatus) =>
  status.kind === 'failed' || status.kind === 'tooLarge' ? STATUS_TEXT[status.kind] : undefined;

/** The time of a run: the system clock (tests pass a fixed one). */
const systemRunClock = (): RunClock => ({
  now: new Date().toISOString(),
  millis: () => performance.now(),
});

/** A refused connection whose types cannot meet, kept to explain it and offer the fix. */
interface TypeRefusal {
  readonly edge: Edge;
  readonly conflict: PortConflict;
}

/** The refusal of a connection in words: what goes out, what comes in, and the fix if any. */
export const refusalText = (refusal: TypeRefusal, t: Translate, locale: string): string => {
  const { edge, conflict } = refusal;
  const text = t('schema.connect.type', {
    from: t('schema.inspector.source', { node: edge.from.nodeId, port: edge.from.port }),
    to: t('schema.connect.input', { node: edge.to.nodeId, port: edge.to.port }),
    produced: portTypesLabel(conflict.produced, t, locale),
    accepted: portTypesLabel(conflict.accepted, t, locale),
  });
  const fix = conflict.suggestion;
  return `${text} ${
    fix === undefined
      ? t('schema.connect.noFix')
      : t('schema.connect.suggest', { type: t(TYPE_LABELS[fix.to]) })
  }`;
};

const TEXT_COLUMN: FormatColumn = { type: 'text' };

/** How a column shows its values; text when there is no column. */
const formatColumnOf = (column: Column | undefined): FormatColumn => {
  if (column === undefined) return TEXT_COLUMN;
  return column.format === undefined
    ? { type: column.type }
    : { type: column.type, format: column.format };
};

/** The format column of a cell (for showing its values), by ID; text when it is gone. */
const columnOfCell = (workbook: Workbook, cellId: string): FormatColumn => {
  for (const table of workbook.tables) {
    const cell = table.cells.find((candidate) => candidate.id === cellId);
    if (cell === undefined) continue;
    return formatColumnOf(table.columns.find((column) => column.id === cell.columnId));
  }
  return TEXT_COLUMN;
};

export interface SchemaEditorProps {
  readonly position: CellPosition;
  /** Whether the table shows beside the schema. */
  readonly split: boolean;
  readonly onSplitChange: (split: boolean) => void;
  readonly density: Density;
  readonly onDensityChange: (density: Density) => void;
  readonly maker: OperationMaker;
  /** The time of a run (tests pass a fixed one). */
  readonly runClock?: () => RunClock;
}

export function SchemaEditor({
  position,
  split,
  onSplitChange,
  density,
  onDensityChange,
  maker,
  runClock = systemRunClock,
}: SchemaEditorProps) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const store = useWorkbookStore();
  const workbook = useWorkbook(selectWorkbook);
  const evaluation = useEvaluation();
  const drafts = useSchemaDrafts();
  const key = draftKey(position);
  const entry = useDraftEntry(drafts, key);
  const saveStatus = useDrafts(drafts, (state) => state.status);
  const stored = storedSchemaAt(workbook, position);
  const schema = entry.draft?.schema ?? stored ?? EMPTY_SCHEMA;
  const site = siteOf(workbook, position);
  const searchRef = useRef<HTMLInputElement>(null);

  const format = useMemo(() => cellFormatFor(locale, cellWordsOf(t), BOOLEAN_WORDS), [locale, t]);
  const show = (value: CellValue) => format.display(value, { type: 'text' });

  const [message, setMessage] = useState('');
  const [refusal, setRefusal] = useState<TypeRefusal | undefined>(undefined);
  const [selected, setSelectedState] = useState<ReadonlySet<string>>(NO_IDS);
  const selectedRef = useRef(selected);
  const [selectedEdges, setSelectedEdges] = useState<ReadonlySet<string>>(NO_IDS);
  const [measured, setMeasured] = useState<ReadonlyMap<string, Size>>(new Map());
  const [helpOpen, setHelpOpen] = useState(false);
  /**
   * The last run, with the schema it ran: it shows while the draft is still that schema. `step`
   * is the trace step shown while debugging (the last one at first: the final state).
   */
  const [run, setRun] = useState<
    | {
        readonly schema: CellSchema;
        readonly outcome: RunOutcome;
        readonly debug: DebugRun;
        readonly step: number;
      }
    | undefined
  >(undefined);
  const shownRun = run?.schema === schema ? run : undefined;
  const debugStep =
    shownRun === undefined ? undefined : clampStep(shownRun.debug.trace, shownRun.step);
  const debugEntry =
    shownRun === undefined || debugStep === undefined ? undefined : shownRun.debug.trace[debugStep];

  // The split view's table: the edited cell's table at first, and the cell to select in it.
  const [paneTableId, setPaneTableId] = useState(position.tableId);
  const requests = useRef(1);
  const [request, setRequest] = useState<SelectRequest | undefined>(() => {
    const at = indexesOf(workbook, position);
    return at === undefined ? undefined : { ...at, key: requests.current, focus: false };
  });
  const [paneCell, setPaneCell] = useState<CellPosition | undefined>(undefined);

  const blocks = workbook.customBlocks ?? NO_BLOCKS;
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const types = useMemo(() => portTypesIn(schema, workbook), [schema, workbook]);
  const positions = useMemo(() => positionsOf(schema, entry.positions), [schema, entry.positions]);
  const nodes = useMemo(() => {
    const showValue = (value: CellValue) => format.display(value, { type: 'text' });
    const places = cellPlaces(workbook);
    const cellLabel = (id: CellReference['id']) => referenceLabel(workbook, places, id, t);
    const current =
      debugEntry === undefined || debugStep === undefined
        ? undefined
        : {
            nodeId: shownNodeOf(debugEntry),
            label: t('schema.debug.here', { step: debugStep + 1 }),
          };
    return flowNodesOf(
      schema,
      { positions, selected, measured, ...(current === undefined ? {} : { current }) },
      (node) => describeNode(node, t, cellLabel, showValue, workbook.customBlocks ?? NO_BLOCKS),
      types,
    );
  }, [schema, positions, selected, measured, t, workbook, format, types, debugEntry, debugStep]);
  const edges = useMemo(() => {
    if (shownRun === undefined || debugStep === undefined) {
      return flowEdgesOf(schema, selectedEdges);
    }
    const values = edgeValuesAt(schema, shownRun.debug.trace, debugStep);
    const labels = new Map(
      [...values].map(([id, value]) => [
        id,
        shorten(
          value.type === 'empty'
            ? t('schema.run.emptyValue')
            : format.display(value, { type: 'text' }),
          MAX_EDGE_LABEL_LENGTH,
        ),
      ]),
    );
    return flowEdgesOf(schema, selectedEdges, labels);
  }, [schema, selectedEdges, shownRun, debugStep, format, t]);
  const choices = useMemo(() => cellChoices(workbook, t), [workbook, t]);
  const labels = useMemo(() => flowLabels(t), [t]);
  const local = useMemo(
    () =>
      new Map(
        [...evaluation.cells].flatMap(([id, runtime]) =>
          runtime.local ? [[id, runtime.value] as const] : [],
        ),
      ),
    [evaluation.cells],
  );

  const preview = useMemo(
    () => applyPlan(workbook, position, schema, PREVIEW_MAKER),
    [workbook, position, schema],
  );
  const analysis = useMemo(
    () => (preview.kind === 'operation' ? analyzeChange(workbook, preview.operation) : undefined),
    [workbook, preview],
  );

  // ---- editing the draft ----

  const edit = (next: CellSchema) => {
    drafts.edit(key, stored, next);
    setMessage('');
    setRefusal(undefined);
  };

  /** Fixes the layout as shown, with some nodes moved (or placed) and removed ones dropped. */
  const place = (moved: Readonly<Record<string, Point>>, keep: (id: string) => boolean) => {
    const current = Object.fromEntries([...positions].filter(([id]) => keep(id)));
    drafts.setPositions(key, { ...current, ...moved });
  };

  const setSelected = (next: ReadonlySet<string>, fromUser: boolean) => {
    selectedRef.current = next;
    setSelectedState(next);
    if (!fromUser || !split) return;
    // A block that points at a cell selects that cell in the table, without taking focus.
    const target = cellForNodes(schema, workbook, next);
    if (target === undefined) return;
    requests.current += 1;
    setPaneTableId(target.tableId);
    setRequest({ row: target.row, col: target.col, key: requests.current, focus: false });
  };

  const onNodesChange: OnNodesChange<SchemaFlowNode> = (changes) => {
    const moved: Record<string, Point> = {};
    let selection: Set<string> | undefined;
    const sizes: [string, Size][] = [];
    for (const change of changes) {
      if (change.type === 'position' && change.position !== undefined) {
        moved[change.id] = change.position;
      } else if (change.type === 'dimensions' && change.dimensions !== undefined) {
        sizes.push([change.id, change.dimensions]);
      } else if (change.type === 'select') {
        selection ??= new Set(selectedRef.current);
        if (change.selected) selection.add(change.id);
        else selection.delete(change.id);
      }
    }
    if (Object.keys(moved).length > 0) {
      const current = entryOf(drafts.getState(), key).positions;
      drafts.setPositions(key, { ...Object.fromEntries(positions), ...current, ...moved });
    }
    if (sizes.length > 0) {
      setMeasured((previous) => new Map([...previous, ...sizes]));
    }
    if (selection !== undefined) setSelected(selection, true);
  };

  const onEdgesChange: OnEdgesChange = (changes) => {
    const picks = changes.getByType('select');
    if (picks.length === 0) return;
    setSelectedEdges((previous) => {
      const next = new Set(previous);
      for (const change of picks) {
        if (change.selected) next.add(change.id);
        else next.delete(change.id);
      }
      return next;
    });
  };

  const remove = (nodeIds: readonly string[], edgeIds: readonly string[]) => {
    if (nodeIds.length === 0 && edgeIds.length === 0) return;
    const gone = new Set(nodeIds);
    edit(removeElements(schema, nodeIds, edgeIds));
    if (gone.size > 0) place({}, (id) => !gone.has(id));
    setSelected(new Set([...selectedRef.current].filter((id) => !gone.has(id))), false);
    setSelectedEdges(NO_IDS);
  };

  const onDelete: OnDelete<SchemaFlowNode, FlowEdge> = ({ nodes: deleted, edges: cut }) => {
    remove(
      deleted.map((node) => node.id),
      cut.map((edge) => edge.id),
    );
  };

  /** Connects an edge, or says why not: types that cannot meet come with the fix. */
  const connectEdge = (edge: Edge) => {
    const refused = connectionRefusal(schema, edge, types);
    if (refused === undefined) {
      edit(connect(schema, edge));
    } else if (refused.kind === 'structure') {
      setRefusal(undefined);
      setMessage(t(CONNECT_PROBLEMS[refused.problem]));
    } else {
      setMessage('');
      setRefusal({ edge: refused.edge, conflict: refused.conflict });
    }
  };

  const onConnect = (connection: Connection) => {
    const edge = edgeOfConnection(connection);
    if (edge !== undefined) connectEdge(edge);
  };

  // Types that cannot meet are let through to onConnect, which explains them and offers the fix.
  const isValidConnection = (connection: Connection | FlowEdge): boolean => {
    const edge = edgeOfConnection(connection);
    return edge !== undefined && connectionRefusal(schema, edge, types)?.kind !== 'structure';
  };

  const insertFix = () => {
    const fix = refusal?.conflict.suggestion;
    if (refusal === undefined || fix === undefined) return;
    const inserted = insertConvert(schema, refusal.edge, fix.to);
    if (inserted === undefined) {
      setRefusal(undefined);
      setMessage(t('schema.full', { max: maxNodesPerSchema }));
      return;
    }
    edit(inserted.schema);
    const from = positions.get(refusal.edge.from.nodeId) ?? { x: 0, y: 0 };
    const to = positions.get(refusal.edge.to.nodeId) ?? from;
    place(
      { [inserted.nodeId]: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 + 60 } },
      () => true,
    );
    setSelected(new Set([inserted.nodeId]), false);
    setMessage(
      t(
        fix.needsCurrency === true ? 'schema.connect.insertedCurrency' : 'schema.connect.inserted',
        {
          id: inserted.nodeId,
        },
      ),
    );
  };

  const editedCellId = site?.cell?.id;
  const preferredCell = paneCell === undefined ? undefined : siteOf(workbook, paneCell)?.cell?.id;
  const fallback = defaultChoice(choices, editedCellId, preferredCell);

  const add = (kind: PaletteKind) => {
    const target = REFERENCE_KINDS.has(kind) ? fallback : undefined;
    const node = newNode(schema, kind, target?.ref, target?.type);
    if (node === undefined) {
      setMessage(t('schema.palette.needsCell'));
      return;
    }
    const next = addNode(schema, node);
    if (next === undefined) {
      setMessage(t('schema.full', { max: maxNodesPerSchema }));
      return;
    }
    edit(next);
    place({ [node.id]: placeForNew(positions) }, () => true);
    setSelected(new Set([node.id]), true);
  };

  // ---- custom blocks ----

  /** Adds a node using a library block's latest version. */
  const addBlock = (block: CustomBlock) => {
    const node = blockNode(schema, block);
    const next = node === undefined ? undefined : addNode(schema, node);
    if (node === undefined || next === undefined) {
      setMessage(t('schema.full', { max: maxNodesPerSchema }));
      return;
    }
    edit(next);
    place({ [node.id]: placeForNew(positions) }, () => true);
    setSelected(new Set([node.id]), true);
  };

  /**
   * Saves the selected nodes as a block (or a new version of one) in the workbook, and puts one
   * node using it in the draft in their place.
   */
  const saveBlock = (choice: SaveBlockChoice) => {
    const chosen = selectedRef.current;
    const target: SaveTarget =
      choice.kind === 'new'
        ? { kind: 'new', blockId: CustomBlockId.parse(maker.newId()), name: choice.name }
        : { kind: 'version', blockId: choice.block.id };
    const extraction = extractBlock(schema, chosen, blocks, types, target);
    if (!extraction.ok) {
      setSaveError(describeExtractProblem(extraction.problem, workbook, t));
      return;
    }
    const result = store.dispatch(saveBlockOperation(maker, extraction.from, extraction.to));
    if (!result.ok) {
      setSaveError(describeHistoryError(result.error, workbook, t));
      return;
    }
    const points = [...chosen].flatMap((id) => {
      const point = positions.get(id);
      return point === undefined ? [] : [point];
    });
    const middle =
      points.length === 0
        ? placeForNew(positions)
        : {
            x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
            y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
          };
    edit(extraction.schema);
    place({ [extraction.nodeId]: middle }, (id) => !chosen.has(id));
    setSelected(new Set([extraction.nodeId]), false);
    setSaveOpen(false);
    setSaveError(undefined);
    setMessage(
      t('schema.saveBlock.saved', {
        name: extraction.to.name,
        version: extraction.to.versions.length,
      }),
    );
  };

  const upgrade = (nodeId: string) => {
    const upgraded = upgradeNode(schema, nodeId, blocks);
    if (upgraded === undefined) return;
    edit(upgraded.schema);
    const node = upgraded.schema.nodes.find((candidate) => candidate.id === nodeId);
    const version = node?.kind === 'customBlock' ? versionOfNode(node.config) : 0;
    setMessage(
      upgraded.dropped === 0
        ? t('schema.block.upgraded', { version })
        : t('schema.block.upgradedDropped', { version, count: upgraded.dropped }),
    );
  };

  const unpack = (nodeId: string) => {
    const unpacked = unpackNode(schema, nodeId, blocks);
    if (!unpacked.ok) {
      setMessage(
        unpacked.reason === 'full'
          ? t('schema.full', { max: maxNodesPerSchema })
          : t('schema.block.cannotUnpack'),
      );
      return;
    }
    const at = positions.get(nodeId) ?? placeForNew(positions);
    const moved = Object.fromEntries(
      unpacked.nodeIds.map((id, index) => [
        id,
        {
          x: at.x + (index % 3) * LAYOUT_SPACING.x,
          y: at.y + Math.floor(index / 3) * LAYOUT_SPACING.y,
        },
      ]),
    );
    edit(unpacked.schema);
    place(moved, (id) => id !== nodeId);
    setSelected(new Set(unpacked.nodeIds), false);
    setMessage(t('schema.block.unpacked', { count: unpacked.nodeIds.length }));
  };

  const onTarget = (nodeId: string, ref: CellReference, type: PortType) => {
    edit(withTarget(schema, nodeId, ref, type));
  };

  const onSource = (input: Edge['to'], source: string) => {
    const dot = source.indexOf('.');
    if (dot === -1) {
      edit(disconnect(schema, input));
      return;
    }
    const edge = edgeOfConnection({
      source: source.slice(0, dot),
      sourceHandle: source.slice(dot + 1),
      target: input.nodeId,
      targetHandle: input.port,
    });
    if (edge !== undefined) connectEdge(edge);
  };

  const onNode = (node: SchemaNode) => {
    edit(replaceNode(schema, node));
  };

  // ---- running and applying ----

  /** Runs the draft once: the workbook preview, and the schema's own run to step through. */
  const runNow = () => {
    const clock = runClock();
    const debug = debugSchema(workbook, schema, local, clock);
    setRun({
      schema,
      outcome: runDraft(workbook, position, schema, local, clock),
      debug,
      step: debug.trace.length - 1,
    });
  };

  const setStep = (step: number) => {
    setRun((previous) => (previous === undefined ? previous : { ...previous, step }));
  };

  const apply = () => {
    const plan = applyPlan(workbook, position, schema, maker);
    if (plan.kind === 'gone') {
      setMessage(t('schema.gone'));
      return;
    }
    if (plan.kind === 'unchanged') {
      drafts.clear(key);
      return;
    }
    const result = store.dispatch(plan.operation);
    if (result.ok) {
      drafts.clear(key);
      setMessage(t('schema.applied'));
    } else {
      setMessage(describeHistoryError(result.error, workbook, t));
    }
  };

  /** Applies a schema the member confirmed in the AI panel, like apply(): one operation. */
  const applyGenerated = (proposed: CellSchema): boolean => {
    const plan = applyPlan(workbook, position, proposed, maker);
    if (plan.kind === 'gone') {
      setMessage(t('schema.gone'));
      return false;
    }
    if (plan.kind === 'operation') {
      const result = store.dispatch(plan.operation);
      if (!result.ok) {
        setMessage(describeHistoryError(result.error, workbook, t));
        return false;
      }
    }
    drafts.clear(key);
    setSelected(NO_IDS, false);
    setRefusal(undefined);
    setMessage(t('ai.schema.applied'));
    return true;
  };

  const discard = () => {
    drafts.clear(key);
    setSelected(NO_IDS, false);
    setMessage('');
    setRefusal(undefined);
  };

  // ---- shortcuts: Ctrl+K searches the blocks, Ctrl+Enter runs, "?" lists the shortcuts ----

  const shortcutHandler = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    shortcutHandler.current = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target;
      // A dialog (this list, or another) keeps its keys.
      if (target instanceof Element && target.closest('[role="dialog"]') !== null) return;
      const shortcut = editorShortcutOf(event, isTextEntry(target));
      if (shortcut === undefined) return;
      event.preventDefault();
      if (shortcut === 'search') {
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (shortcut === 'run') {
        runNow();
      } else {
        setHelpOpen(true);
      }
    };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      shortcutHandler.current(event);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // ---- the table beside the schema ----

  const paneTable =
    workbook.tables.find((table) => table.id === paneTableId) ?? site?.table ?? workbook.tables[0];

  const onCellFocus = (rowId: string, columnId: string) => {
    if (paneTable === undefined) return;
    const cell = { tableId: paneTable.id, rowId, columnId };
    setPaneCell(cell);
    setSelected(new Set(nodesForCell(schema, workbook, cell)), false);
  };

  const dirty = entry.draft !== undefined;
  const stale =
    entry.draft !== undefined && changedSinceDraft(workbook, position, entry.draft.base);
  const problem = keepProblem(saveStatus);
  const canApply = analysis?.canApply === true;
  const cell = positionLabel(workbook, position, t) ?? t('flow.deletedCell');
  const editedColumn = site?.table.columns.find((column) => column.id === position.columnId);
  const showRun = (value: CellValue, cellId: string | undefined) =>
    format.display(
      value,
      cellId === undefined ? formatColumnOf(editedColumn) : columnOfCell(workbook, cellId),
    );

  return (
    <section className="schema-editor" aria-labelledby={titleId}>
      <div className="schema-editor__header">
        <h2 id={titleId} className="schema-editor__title">
          {t('schema.title', { cell })}
        </h2>
        <div className="schema-editor__toolbar" role="toolbar" aria-label={t('schema.toolbar')}>
          <Button
            aria-pressed={split}
            onClick={() => {
              onSplitChange(!split);
            }}
          >
            {t('schema.split')}
          </Button>
          <Button aria-keyshortcuts="Control+Enter Meta+Enter" onClick={runNow}>
            {t('schema.run')}
          </Button>
          <Button variant="primary" disabled={!canApply} onClick={apply}>
            {t('schema.apply')}
          </Button>
          <Button disabled={!dirty} onClick={discard}>
            {t('schema.discard')}
          </Button>
          <Button
            disabled={selected.size === 0}
            onClick={() => {
              setSaveError(undefined);
              setSaveOpen(true);
            }}
          >
            {t('schema.saveBlock')}
          </Button>
          <Button
            aria-keyshortcuts="?"
            onClick={() => {
              setHelpOpen(true);
            }}
          >
            {t('schema.shortcuts')}
          </Button>
        </div>
        <p className="schema-editor__status" role="status">
          {dirty ? t(problem ?? 'schema.status.dirty') : t('schema.status.clean')}
        </p>
      </div>
      <p className="schema-editor__note">{t('schema.notEvaluated')}</p>
      {stale ? (
        <p className="schema-editor__warning">
          <strong>{t('diagnostic.severity.warning')}</strong> {t('schema.changedSince')}
        </p>
      ) : null}
      {site === undefined ? (
        <p className="schema-editor__warning">
          <strong>{t('diagnostic.severity.error')}</strong> {t('schema.gone')}
        </p>
      ) : null}
      <div className="schema-editor__message" role="alert">
        {message === '' ? null : <p>{message}</p>}
        {refusal === undefined ? null : (
          <div className="schema-editor__refusal">
            <p>{refusalText(refusal, t, locale)}</p>
            {refusal.conflict.suggestion === undefined ? null : (
              <Button onClick={insertFix}>{t('schema.connect.insert')}</Button>
            )}
          </div>
        )}
      </div>
      {site === undefined ? null : (
        <AiSchemaPanel
          workbook={workbook}
          position={position}
          current={storedFormOf(schema)}
          dirty={dirty}
          show={show}
          onApply={applyGenerated}
        />
      )}
      {site?.cell?.schema === undefined ? null : (
        <AiDebugPanel
          key={site.cell.id}
          workbook={workbook}
          position={position}
          tableId={site.table.id}
          cellId={site.cell.id}
          current={storedFormOf(schema)}
          dirty={dirty}
          show={show}
          onApply={applyGenerated}
        />
      )}
      <div
        className={split ? 'schema-editor__body schema-editor__body--split' : 'schema-editor__body'}
      >
        {split ? (
          <section className="schema-editor__table" aria-label={t('schema.tablePane')}>
            <SelectField
              label={t('schema.tablePicker')}
              value={paneTable?.id ?? ''}
              options={workbook.tables.map((table) => ({ value: table.id, label: table.name }))}
              onChange={setPaneTableId}
            />
            {paneTable === undefined ? null : (
              <TableView
                key={paneTable.id}
                table={paneTable}
                density={density}
                onDensityChange={onDensityChange}
                maker={maker}
                selectRequest={request}
                onCellFocus={onCellFocus}
              />
            )}
          </section>
        ) : null}
        <div className="schema-editor__graph">
          <Palette
            canReference={fallback !== undefined}
            onAdd={add}
            blocks={blocks}
            onAddBlock={addBlock}
            searchRef={searchRef}
          />
          <div className="schema-editor__flow" role="group" aria-label={t('schema.graph')}>
            <ReactFlow<SchemaFlowNode, FlowEdge>
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              onDelete={onDelete}
              deleteKeyCode={DELETE_KEYS}
              edgesReconnectable={false}
              ariaLabelConfig={labels}
              fitView
              fitViewOptions={FIT_VIEW}
            >
              <Background />
              <Controls showInteractive={false} />
            </ReactFlow>
            {schema.nodes.length === 0 ? (
              <p className="schema-editor__empty">{t('schema.empty')}</p>
            ) : null}
          </div>
          <Inspector
            schema={schema}
            selected={selected}
            types={types}
            edited={editedCellId}
            selectedCell={split ? paneCell : undefined}
            onTarget={onTarget}
            onSource={onSource}
            onNode={onNode}
            onDelete={(nodeId) => {
              remove([nodeId], []);
            }}
            blocks={blocks}
            onUpgrade={upgrade}
            onUnpack={unpack}
          />
        </div>
      </div>
      {shownRun === undefined ? null : (
        <div className="schema-editor__run">
          <RunResult outcome={shownRun.outcome} workbook={workbook} cell={cell} show={showRun} />
          <DebugPanel
            debug={shownRun.debug}
            step={shownRun.step}
            onStep={setStep}
            show={(value) => format.display(value, { type: 'text' })}
          />
        </div>
      )}
      <div className="schema-editor__analysis" aria-live="polite">
        {storedFormOf(schema) === null && stored !== null ? (
          <p className="diagnostics__note">{t('schema.removes')}</p>
        ) : null}
        {analysis === undefined ? null : (
          <DiagnosticList analysis={analysis} workbook={workbook} show={show} />
        )}
      </div>
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      {saveOpen ? (
        <SaveBlockDialog
          open
          onOpenChange={setSaveOpen}
          count={selected.size}
          blocks={blocks}
          error={saveError}
          onSubmit={saveBlock}
        />
      ) : null}
    </section>
  );
}
