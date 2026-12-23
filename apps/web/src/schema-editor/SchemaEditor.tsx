// The schema editor of one cell (a tab in the main area): a React Flow graph of the cell's schema,
// a palette, an inspector and, in split view, the table beside it with selections kept in step.
// Edits go to the tab's draft, never to the workbook; only Apply dispatches one setCellSchema
// operation to the store. Nothing is evaluated here.
import {
  maxNodesPerSchema,
  type CellSchema,
  type CellValue,
  type Edge,
} from '@livetables/contracts';
import { analyzeChange } from '@livetables/engine';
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
import { useId, useMemo, useRef, useState } from 'react';
import { positionLabel, type CellPosition } from '../canvas/flow.js';
import type { SelectRequest } from '../grid/Grid.js';
import { cellFormatFor } from '../grid/locale-format.js';
import { BOOLEAN_WORDS, cellWordsOf } from '../grid/words.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Density } from '../preferences.js';
import type { OperationMaker } from '../table/commands.js';
import { cellLabelOf, describeHistoryError } from '../table/describe.js';
import { DiagnosticList } from '../table/TableDialogs.js';
import { TableView } from '../table/TableView.js';
import { Button } from '../ui/Button.js';
import { SelectField } from '../ui/Field.js';
import { useWorkbook, useWorkbookStore } from '../workbook/WorkbookProvider.js';
import { identitySource } from '../workbook/identity.js';
import { selectWorkbook } from '../workbook/selectors.js';
import { applyPlan, changedSinceDraft, siteOf, storedSchemaAt } from './apply.js';
import { useDraftEntry, useDrafts, useSchemaDrafts } from './context.js';
import { cellChoices, defaultChoice, describeNode, type CellChoice } from './describe.js';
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
  REFERENCE_KINDS,
  addNode,
  connect,
  connectProblem,
  disconnect,
  newNode,
  placeForNew,
  positionsOf,
  removeElements,
  storedFormOf,
  withConfigText,
  withTarget,
  type ConnectProblem,
  type PaletteKind,
  type Point,
} from './graph.js';
import { Inspector, Palette } from './Inspector.js';
import { SchemaNodeView } from './SchemaNodeView.js';
import { cellForNodes, indexesOf, nodesForCell } from './sync.js';

const NODE_TYPES: NodeTypes = { schema: SchemaNodeView };
const DELETE_KEYS = ['Delete', 'Backspace'];
const NO_IDS: ReadonlySet<string> = new Set();
/** Fitting the graph never zooms in past 100%. */
const FIT_VIEW = { maxZoom: 1 };

/** IDs for the operation that is only analyzed (never dispatched) while editing. */
const PREVIEW_MAKER: OperationMaker = {
  identity: identitySource(
    () => 'schema-preview',
    () => new Date(0),
  ),
  newId: () => 'schema-preview-cell',
};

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

export interface SchemaEditorProps {
  readonly position: CellPosition;
  /** Whether the table shows beside the schema. */
  readonly split: boolean;
  readonly onSplitChange: (split: boolean) => void;
  readonly density: Density;
  readonly onDensityChange: (density: Density) => void;
  readonly maker: OperationMaker;
}

export function SchemaEditor({
  position,
  split,
  onSplitChange,
  density,
  onDensityChange,
  maker,
}: SchemaEditorProps) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const store = useWorkbookStore();
  const workbook = useWorkbook(selectWorkbook);
  const drafts = useSchemaDrafts();
  const key = draftKey(position);
  const entry = useDraftEntry(drafts, key);
  const saveStatus = useDrafts(drafts, (state) => state.status);
  const stored = storedSchemaAt(workbook, position);
  const schema = entry.draft?.schema ?? stored ?? EMPTY_SCHEMA;
  const site = siteOf(workbook, position);

  const format = useMemo(() => cellFormatFor(locale, cellWordsOf(t), BOOLEAN_WORDS), [locale, t]);
  const show = (value: CellValue) => format.display(value, { type: 'text' });

  const [message, setMessage] = useState('');
  const [selected, setSelectedState] = useState<ReadonlySet<string>>(NO_IDS);
  const selectedRef = useRef(selected);
  const [selectedEdges, setSelectedEdges] = useState<ReadonlySet<string>>(NO_IDS);
  const [measured, setMeasured] = useState<ReadonlyMap<string, Size>>(new Map());

  // The split view's table: the edited cell's table at first, and the cell to select in it.
  const [paneTableId, setPaneTableId] = useState(position.tableId);
  const requests = useRef(1);
  const [request, setRequest] = useState<SelectRequest | undefined>(() => {
    const at = indexesOf(workbook, position);
    return at === undefined ? undefined : { ...at, key: requests.current, focus: false };
  });
  const [paneCell, setPaneCell] = useState<CellPosition | undefined>(undefined);

  const positions = useMemo(() => positionsOf(schema, entry.positions), [schema, entry.positions]);
  const nodes = useMemo(() => {
    const showValue = (value: CellValue) => format.display(value, { type: 'text' });
    const cellLabel = (id: string) => cellLabelOf(workbook, id, t);
    return flowNodesOf(schema, { positions, selected, measured }, (node) =>
      describeNode(node, t, cellLabel, showValue),
    );
  }, [schema, positions, selected, measured, t, workbook, format]);
  const edges = useMemo(() => flowEdgesOf(schema, selectedEdges), [schema, selectedEdges]);
  const choices = useMemo(() => cellChoices(workbook, t), [workbook, t]);
  const labels = useMemo(() => flowLabels(t), [t]);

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

  const connectEdge = (edge: Edge) => {
    const problem = connectProblem(schema, edge);
    if (problem === undefined) edit(connect(schema, edge));
    else setMessage(t(CONNECT_PROBLEMS[problem]));
  };

  const onConnect = (connection: Connection) => {
    const edge = edgeOfConnection(connection);
    if (edge !== undefined) connectEdge(edge);
  };

  const isValidConnection = (connection: Connection | FlowEdge): boolean => {
    const edge = edgeOfConnection(connection);
    return edge !== undefined && connectProblem(schema, edge) === undefined;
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

  const onTarget = (nodeId: string, choice: CellChoice) => {
    edit(withTarget(schema, nodeId, choice.ref, choice.type));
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

  const onConfig = (nodeId: string, text: string) => {
    const result = withConfigText(schema, nodeId, text);
    if (result.ok) edit(result.schema);
    return result;
  };

  // ---- applying ----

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

  const discard = () => {
    drafts.clear(key);
    setSelected(NO_IDS, false);
    setMessage('');
  };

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
          <Button variant="primary" disabled={!canApply} onClick={apply}>
            {t('schema.apply')}
          </Button>
          <Button disabled={!dirty} onClick={discard}>
            {t('schema.discard')}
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
      <p className="schema-editor__message" role="alert">
        {message}
      </p>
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
          <Palette canReference={fallback !== undefined} onAdd={add} />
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
            choices={choices}
            onTarget={onTarget}
            onSource={onSource}
            onConfig={onConfig}
            onDelete={(nodeId) => {
              remove([nodeId], []);
            }}
          />
        </div>
      </div>
      <div className="schema-editor__analysis" aria-live="polite">
        {storedFormOf(schema) === null && stored !== null ? (
          <p className="diagnostics__note">{t('schema.removes')}</p>
        ) : null}
        {analysis === undefined ? null : (
          <DiagnosticList analysis={analysis} workbook={workbook} show={show} />
        )}
      </div>
    </section>
  );
}
