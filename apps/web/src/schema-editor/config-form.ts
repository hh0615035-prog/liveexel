// The settings form of each node kind, pure: a node's config as form fields, and the fields back
// as a node. Values typed in a form are read as the grid reads them (the locale's numbers, dates,
// currencies); the result is checked by the contracts schema of the node, then by the registry
// block's own rules. Errors come back per field, as message keys, to show beside the field.
import {
  AggregateOperator,
  ColumnType,
  LogicOperator,
  MathOperator,
  RoundingMode,
  SchemaNode,
  maxRoundDecimals,
  maxSwitchCases,
  type CellStyle,
  type CellValue,
} from '@livetables/contracts';
import { isBlockKind, prepareBlock, type ConfigOf } from '@livetables/engine';
import type { CellFormat, Hint } from '../grid/locale-format.js';
import { withPorts } from './graph.js';

/** The value types a form can type in (lists are computed, never typed). */
export const VALUE_TYPES = ColumnType.exclude(['array']).options;
export type ValueType = (typeof VALUE_TYPES)[number];

/** A typed-in value: its type and its text as the user writes it. */
export interface ValueText {
  readonly type: ValueType;
  readonly text: string;
}

export const MATH_OPERATORS = MathOperator.options;
export const LOGIC_OPERATORS = LogicOperator.options;
export const AGGREGATE_OPERATORS = AggregateOperator.options;
export const ROUNDING_MODES = RoundingMode.options;
export const CONVERT_TARGETS = ColumnType.exclude(['array']).options;

export const STYLE_ALIGNS = ['left', 'center', 'right'] as const;
export const STYLE_BORDERS = ['thin', 'thick'] as const;
export const STYLE_RADII = ['small', 'large'] as const;
export const STYLE_FONTS = ['sans', 'serif', 'mono'] as const;

/** Colors a style starts from when one is switched on. */
export const DEFAULT_TEXT_COLOR = '#1F2933';
export const DEFAULT_FILL_COLOR = '#FFF3BF';

/** A setStyle node's style as form fields: '' is "unchanged" for the choices. */
export interface StyleForm {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly setTextColor: boolean;
  readonly textColor: string;
  readonly setFill: boolean;
  readonly backgroundColor: string;
  readonly align: '' | (typeof STYLE_ALIGNS)[number];
  readonly border: '' | (typeof STYLE_BORDERS)[number];
  readonly radius: '' | (typeof STYLE_RADII)[number];
  readonly font: '' | (typeof STYLE_FONTS)[number];
}

export type ConfigForm =
  | { readonly kind: 'constant'; readonly value: ValueText }
  | {
      readonly kind: 'math';
      readonly op: ConfigOf<'math'>['op'];
      readonly decimals: string;
      readonly rounding: '' | RoundingMode;
    }
  | { readonly kind: 'logic'; readonly op: ConfigOf<'logic'>['op'] }
  | { readonly kind: 'switch'; readonly cases: readonly ValueText[] }
  | { readonly kind: 'aggregate'; readonly op: ConfigOf<'aggregate'>['op'] }
  | {
      readonly kind: 'convert';
      readonly to: (typeof CONVERT_TARGETS)[number];
      readonly currency: string;
    }
  | { readonly kind: 'setStyle'; readonly style: StyleForm; readonly priority: string }
  | { readonly kind: 'sendToCell'; readonly priority: string }
  | { readonly kind: 'comment'; readonly text: string }
  /** No settings in the form (cellRef is set by the reference picker). */
  | { readonly kind: 'none' }
  /** Kinds without a form of their own (bodies, external calls): their settings as JSON. */
  | { readonly kind: 'json'; readonly text: string };

/** Problems by field: "value", "decimals", "cases.1", "json"… */
export type FormErrors = Readonly<Record<string, Hint>>;

export type FormResult =
  | { readonly ok: true; readonly node: SchemaNode }
  | { readonly ok: false; readonly errors: FormErrors };

const valueText = (value: CellValue, format: CellFormat): ValueText | undefined => {
  if (value.type === 'array') return undefined;
  if (value.type === 'empty') return { type: 'text', text: '' };
  return { type: value.type, text: format.edit(value) };
};

const priorityText = (priority: number | undefined): string =>
  priority === undefined ? '' : String(priority);

const styleForm = (style: CellStyle): StyleForm => ({
  bold: style.bold === true,
  italic: style.italic === true,
  underline: style.underline === true,
  setTextColor: style.textColor !== undefined,
  textColor: style.textColor ?? DEFAULT_TEXT_COLOR,
  setFill: style.backgroundColor !== undefined,
  backgroundColor: style.backgroundColor ?? DEFAULT_FILL_COLOR,
  align: style.align ?? '',
  border: style.border ?? '',
  radius: style.radius ?? '',
  font: style.font ?? '',
});

const jsonForm = (node: SchemaNode): ConfigForm => ({
  kind: 'json',
  text: JSON.stringify(node.config, null, 2),
});

/**
 * A node's settings as form fields. A custom block node has none: its version changes only by
 * upgrading it, since its ports come with the version.
 */
export const formOf = (node: SchemaNode, format: CellFormat): ConfigForm => {
  switch (node.kind) {
    case 'constant': {
      const value = valueText(node.config.value, format);
      return value === undefined ? jsonForm(node) : { kind: 'constant', value };
    }
    case 'math':
      return {
        kind: 'math',
        op: node.config.op,
        decimals: node.config.decimals === undefined ? '' : String(node.config.decimals),
        rounding: node.config.rounding ?? '',
      };
    case 'logic':
      return { kind: 'logic', op: node.config.op };
    case 'switch': {
      const cases = node.config.cases.map((value) => valueText(value, format));
      return cases.every((value) => value !== undefined)
        ? { kind: 'switch', cases }
        : jsonForm(node);
    }
    case 'aggregate':
      return { kind: 'aggregate', op: node.config.op };
    case 'convert':
      return node.config.to === 'array'
        ? jsonForm(node)
        : { kind: 'convert', to: node.config.to, currency: node.config.currency ?? '' };
    case 'setStyle':
      return {
        kind: 'setStyle',
        style: styleForm(node.config.style),
        priority: priorityText(node.config.priority),
      };
    case 'sendToCell':
      return { kind: 'sendToCell', priority: priorityText(node.config.priority) };
    case 'comment':
      return { kind: 'comment', text: node.config.text };
    case 'cellRef':
    case 'ifEmpty':
    case 'clock':
    case 'customBlock':
      return { kind: 'none' };
    default:
      return jsonForm(node);
  }
};

// ---- reading the fields back -----------------------------------------------------------------

const PRIORITY = /^[+-]?\d{1,9}$/u;

/** The message for a contracts or block problem at a field. */
export const fieldHint = (field: string): Hint => {
  if (field === 'decimals')
    return { key: 'schema.form.decimals', params: { max: maxRoundDecimals } };
  if (field === 'currency') return { key: 'schema.form.currency' };
  if (field === 'priority') return { key: 'schema.form.priority' };
  if (field === 'cases') return { key: 'schema.form.cases', params: { max: maxSwitchCases } };
  return { key: 'schema.form.invalid' };
};

/** The first-level config field of a contracts issue path (after "config"). */
export const fieldOfPath = (path: readonly PropertyKey[]): string => {
  const parts = path[0] === 'config' ? path.slice(1) : path;
  const [first, second] = parts;
  if (first === undefined) return 'config';
  if (first === 'cases' && typeof second === 'number') return `cases.${String(second)}`;
  if (first === 'style' && typeof second === 'string') return `style.${second}`;
  return String(first);
};

interface Collected {
  readonly config: unknown;
  readonly errors: Record<string, Hint>;
}

const readValue = (
  field: string,
  value: ValueText,
  previous: CellValue,
  format: CellFormat,
  errors: Record<string, Hint>,
): CellValue | undefined => {
  const parsed = format.parse(value.text, value.type, previous);
  if (parsed.ok) return parsed.value;
  errors[field] = parsed.error;
  return undefined;
};

const readPriority = (text: string, errors: Record<string, Hint>): number | undefined => {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  if (PRIORITY.test(trimmed)) return Number(trimmed);
  errors['priority'] = fieldHint('priority');
  return undefined;
};

const styleOf = (form: StyleForm): CellStyle => ({
  ...(form.bold ? { bold: true } : {}),
  ...(form.italic ? { italic: true } : {}),
  ...(form.underline ? { underline: true } : {}),
  ...(form.setTextColor ? { textColor: form.textColor.toUpperCase() } : {}),
  ...(form.setFill ? { backgroundColor: form.backgroundColor.toUpperCase() } : {}),
  ...(form.align === '' ? {} : { align: form.align }),
  ...(form.border === '' ? {} : { border: form.border }),
  ...(form.radius === '' ? {} : { radius: form.radius }),
  ...(form.font === '' ? {} : { font: form.font }),
});

const emptyValue: CellValue = { type: 'empty' };

const collect = (node: SchemaNode, form: ConfigForm, format: CellFormat): Collected => {
  const errors: Record<string, Hint> = {};
  switch (form.kind) {
    case 'constant': {
      const previous = node.kind === 'constant' ? node.config.value : emptyValue;
      return {
        config: { value: readValue('value', form.value, previous, format, errors) },
        errors,
      };
    }
    case 'math': {
      const round = form.op === 'round';
      const decimals = form.decimals.trim();
      const config = {
        op: form.op,
        // Only round has these options: the form hides them for other operators.
        ...(round && decimals !== ''
          ? { decimals: /^\d+$/u.test(decimals) ? Number(decimals) : decimals }
          : {}),
        ...(round && form.rounding !== '' ? { rounding: form.rounding } : {}),
      };
      return { config, errors };
    }
    case 'logic':
    case 'aggregate':
      return { config: { op: form.op }, errors };
    case 'switch': {
      const previous = node.kind === 'switch' ? node.config.cases : [];
      const cases = form.cases.map((value, index) =>
        readValue(`cases.${String(index)}`, value, previous[index] ?? emptyValue, format, errors),
      );
      return { config: { cases }, errors };
    }
    case 'convert': {
      const currency = form.currency.trim().toUpperCase();
      return {
        config: form.to === 'currency' ? { to: form.to, currency } : { to: form.to },
        errors,
      };
    }
    case 'setStyle': {
      const priority = readPriority(form.priority, errors);
      const target = node.kind === 'setStyle' ? node.config.target : undefined;
      return {
        config: {
          target,
          style: styleOf(form.style),
          ...(priority === undefined ? {} : { priority }),
        },
        errors,
      };
    }
    case 'sendToCell': {
      const priority = readPriority(form.priority, errors);
      const target = node.kind === 'sendToCell' ? node.config.target : undefined;
      return { config: { target, ...(priority === undefined ? {} : { priority }) }, errors };
    }
    case 'comment':
      return { config: { text: form.text }, errors };
    case 'none':
      return { config: node.config, errors };
    case 'json':
      try {
        // JSON.parse only builds data; the contracts schema checks it below.
        return { config: JSON.parse(form.text) as unknown, errors };
      } catch {
        return { config: node.config, errors: { json: { key: 'schema.inspector.configJson' } } };
      }
  }
};

/**
 * The node with the form's settings, checked by the contracts and the registry block; or the
 * problems, by field. The node keeps its ID and kind; its ports follow the new settings.
 */
export const nodeFromForm = (
  node: SchemaNode,
  form: ConfigForm,
  format: CellFormat,
): FormResult => {
  const { config, errors } = collect(node, form, format);
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const parsed = SchemaNode.safeParse({ ...node, config });
  if (!parsed.success) {
    if (form.kind === 'json')
      return { ok: false, errors: { json: { key: 'schema.inspector.configInvalid' } } };
    const found: Record<string, Hint> = {};
    for (const issue of parsed.error.issues) {
      const field = fieldOfPath(issue.path);
      found[field] ??= fieldHint(field.startsWith('cases.') ? 'case' : field);
    }
    return { ok: false, errors: found };
  }
  if (isBlockKind(parsed.data.kind)) {
    const prepared = prepareBlock(parsed.data);
    if (!prepared.ok) {
      const field = form.kind === 'json' ? 'json' : fieldOfPath(prepared.error.path);
      const hint =
        form.kind === 'json'
          ? { key: 'schema.inspector.configInvalid' as const }
          : fieldHint(field);
      return { ok: false, errors: { [field]: hint } };
    }
  }
  return { ok: true, node: withPorts(parsed.data) };
};

/** A new switch case: a number, as the switch's default first case. */
export const NEW_CASE: ValueText = { type: 'number', text: '' };
