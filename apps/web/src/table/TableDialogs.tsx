// The table view's dialogs: names, sizes, formats, styles, column types and deletions. Each one
// collects input and hands it to `onSubmit`; the table view turns it into operations.
import {
  ColumnType,
  DisplayName,
  maxColumnWidth,
  maxNameLength,
  maxRowHeight,
  minColumnWidth,
  minRowHeight,
  type CellStyle,
  type CellValue,
  type Workbook,
} from '@livetables/contracts';
import type { ChangeAnalysis, ChangeDiagnostic } from '@livetables/engine';
import { useState } from 'react';
import {
  DATE_FORMATS,
  MAX_FORMAT_DECIMALS,
  dateFormatOf,
  numberFormatOf,
  numberFormatPattern,
  type CellFormat,
} from '../grid/locale-format.js';
import type { GridColumn } from '../grid/types.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import {
  CheckboxField,
  ColorField,
  NumberField,
  SelectField,
  TextField,
  type SelectOption,
} from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';
import type { StyleChange } from './commands.js';
import { TYPE_LABELS, describeDiagnostic } from './describe.js';

interface Closable {
  readonly onClose: () => void;
}

const closeOn =
  (onClose: () => void) =>
  (open: boolean): void => {
    if (!open) onClose();
  };

/** A name from a field: trimmed; undefined when it is not a valid name. */
const nameOf = (text: string): string | undefined => {
  const trimmed = text.trim();
  return DisplayName.safeParse(trimmed).success ? trimmed : undefined;
};

// ---- names ------------------------------------------------------------------------------------

/** Names a table, row or column. Rows may go back to their number (an empty name). */
export function RenameDialog({
  title,
  description,
  initial,
  allowEmpty,
  submitLabel,
  onSubmit,
  onClose,
}: Closable & {
  readonly title: string;
  readonly description: string;
  readonly initial: string;
  readonly allowEmpty: boolean;
  /** The submit button's text; "Apply" when absent. */
  readonly submitLabel?: string;
  readonly onSubmit: (name: string | null) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(initial);
  const [tried, setTried] = useState(false);
  const empty = text.trim() === '';
  const name = nameOf(text);
  const error =
    !tried || (empty && allowEmpty) || name !== undefined
      ? undefined
      : empty
        ? t('table.name.required')
        : t('table.name.tooLong', { max: maxNameLength });
  return (
    <FormDialog
      open
      onOpenChange={closeOn(onClose)}
      title={title}
      description={description}
      submitLabel={submitLabel ?? t('dialog.apply')}
      cancelLabel={t('dialog.cancel')}
      onSubmit={() => {
        setTried(true);
        if (empty && allowEmpty) onSubmit(null);
        else if (name !== undefined) onSubmit(name);
      }}
    >
      <TextField label={t('table.name.label')} value={text} onChange={setText} error={error} />
    </FormDialog>
  );
}

const typeOptions = (t: (key: MessageKey) => string): SelectOption[] =>
  ColumnType.options.map((type) => ({ value: type, label: t(TYPE_LABELS[type]) }));

/** Names a new column and picks its type. */
export function InsertColumnDialog({
  defaultName,
  onSubmit,
  onClose,
}: Closable & {
  readonly defaultName: string;
  readonly onSubmit: (name: string, type: ColumnType) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(defaultName);
  const [type, setType] = useState<ColumnType>('text');
  const [tried, setTried] = useState(false);
  const name = nameOf(text);
  const error =
    !tried || name !== undefined
      ? undefined
      : text.trim() === ''
        ? t('table.name.required')
        : t('table.name.tooLong', { max: maxNameLength });
  return (
    <FormDialog
      open
      onOpenChange={closeOn(onClose)}
      title={t('table.insertColumn.title')}
      description={t('table.insertColumn.description')}
      submitLabel={t('table.insertColumn.submit')}
      cancelLabel={t('dialog.cancel')}
      onSubmit={() => {
        setTried(true);
        if (name !== undefined) onSubmit(name, type);
      }}
    >
      <TextField label={t('table.name.label')} value={text} onChange={setText} error={error} />
      <SelectField
        label={t('table.type.label')}
        value={type}
        options={typeOptions(t)}
        onChange={(value) => {
          const parsed = ColumnType.safeParse(value);
          if (parsed.success) setType(parsed.data);
        }}
      />
    </FormDialog>
  );
}

// ---- sizes ------------------------------------------------------------------------------------

/** A whole number of px within the limits, or undefined. */
export const sizeOf = (text: string, min: number, max: number): number | undefined => {
  if (!/^\d+$/.test(text.trim())) return undefined;
  const size = Number(text.trim());
  return size >= min && size <= max ? size : undefined;
};

/** Sets a column's width or a row's height by number (the keyboard way to resize). */
export function SizeDialog({
  kind,
  name,
  initial,
  isDefault,
  onSubmit,
  onClose,
}: Closable & {
  readonly kind: 'column' | 'row';
  /** The column's or row's label, for the title. */
  readonly name: string;
  readonly initial: number;
  /** For rows: whether the row has the default height. */
  readonly isDefault: boolean;
  readonly onSubmit: (size: number | null) => void;
}) {
  const { t } = useI18n();
  const [min, max] =
    kind === 'column' ? [minColumnWidth, maxColumnWidth] : [minRowHeight, maxRowHeight];
  const [text, setText] = useState(String(Math.round(initial)));
  const [useDefault, setUseDefault] = useState(kind === 'row' && isDefault);
  const [tried, setTried] = useState(false);
  const size = sizeOf(text, min, max);
  const error =
    tried && !useDefault && size === undefined ? t('table.size.invalid', { min, max }) : undefined;
  return (
    <FormDialog
      open
      onOpenChange={closeOn(onClose)}
      title={t(kind === 'column' ? 'table.size.columnTitle' : 'table.size.rowTitle', { name })}
      description={t('table.size.description', { min, max })}
      submitLabel={t('dialog.apply')}
      cancelLabel={t('dialog.cancel')}
      onSubmit={() => {
        setTried(true);
        if (useDefault) onSubmit(null);
        else if (size !== undefined) onSubmit(size);
      }}
    >
      <NumberField
        label={t('table.size.label')}
        value={text}
        onChange={setText}
        min={min}
        max={max}
        error={error}
        disabled={useDefault}
      />
      {kind === 'row' ? (
        <CheckboxField
          label={t('table.size.useDefault')}
          checked={useDefault}
          onChange={setUseDefault}
        />
      ) : null}
    </FormDialog>
  );
}

// ---- formats ----------------------------------------------------------------------------------

const AUTO = 'auto';

/** Picks how a number, currency or date column shows its values. */
export function FormatDialog({
  column,
  sample,
  format,
  onSubmit,
  onClose,
}: Closable & {
  readonly column: GridColumn;
  /** A value to preview the format with. */
  readonly sample: CellValue;
  readonly format: CellFormat;
  readonly onSubmit: (format: string | null) => void;
}) {
  const { t } = useI18n();
  const numeric = column.type === 'number' || column.type === 'currency';
  const dated = column.type === 'datetime';
  const initialNumber = numberFormatOf(column.format);
  const [decimals, setDecimals] = useState(
    initialNumber.decimals === undefined ? AUTO : String(initialNumber.decimals),
  );
  const [grouping, setGrouping] = useState(initialNumber.grouping);
  const [dateChoice, setDateChoice] = useState<string>(dateFormatOf(column.format) ?? AUTO);

  const pattern = numeric
    ? numberFormatPattern({
        grouping,
        ...(decimals === AUTO ? {} : { decimals: Number(decimals) }),
      })
    : dated
      ? (dateFormatOf(dateChoice) ?? null)
      : null;
  const preview = format.display(sample, {
    type: column.type,
    ...(pattern === null ? {} : { format: pattern }),
  });

  return (
    <FormDialog
      open
      onOpenChange={closeOn(onClose)}
      title={t('table.format.title', { column: column.name })}
      description={t(numeric || dated ? 'table.format.description' : 'table.format.none')}
      submitLabel={t('dialog.apply')}
      cancelLabel={t('dialog.cancel')}
      submitDisabled={!numeric && !dated}
      onSubmit={() => {
        onSubmit(pattern);
      }}
    >
      {numeric ? (
        <>
          <SelectField
            label={t('table.format.decimals')}
            value={decimals}
            options={[
              { value: AUTO, label: t('table.format.decimalsAuto') },
              ...Array.from({ length: MAX_FORMAT_DECIMALS + 1 }, (_, places) => ({
                value: String(places),
                label: String(places),
              })),
            ]}
            onChange={setDecimals}
          />
          <CheckboxField
            label={t('table.format.grouping')}
            checked={grouping}
            onChange={setGrouping}
          />
        </>
      ) : null}
      {dated ? (
        <SelectField
          label={t('table.format.show')}
          value={dateChoice}
          options={[
            { value: AUTO, label: t('table.format.dateAuto') },
            ...DATE_FORMATS.map((option) => ({
              value: option,
              label: t(option === 'date' ? 'table.format.dateOnly' : 'table.format.dateTime'),
            })),
          ]}
          onChange={setDateChoice}
        />
      ) : null}
      {numeric || dated ? (
        <p className="dialog__preview" aria-live="polite">
          {t('table.format.preview', { value: preview })}
        </p>
      ) : null}
    </FormDialog>
  );
}

// ---- styles -----------------------------------------------------------------------------------

const BORDERS = ['none', 'thin', 'thick'] as const;
const RADII = ['none', 'small', 'large'] as const;
const FONTS = ['default', 'sans', 'serif', 'mono'] as const;
/** The fill a new fill starts with: a light yellow, readable under dark text. */
const DEFAULT_FILL = '#FFF3BF';

const pickOf = <T extends string>(options: readonly T[], value: string): T | undefined =>
  options.find((option) => option === value);

/** Fill, border, corner radius and font of the selected cells. */
export function StyleDialog({
  count,
  initial,
  onSubmit,
  onClose,
}: Closable & {
  /** How many cells the style applies to. */
  readonly count: number;
  /** The active cell's style, to start from. */
  readonly initial: CellStyle | undefined;
  readonly onSubmit: (change: StyleChange) => void;
}) {
  const { t } = useI18n();
  const [fill, setFill] = useState(initial?.backgroundColor !== undefined);
  const [color, setColor] = useState(initial?.backgroundColor ?? DEFAULT_FILL);
  const [border, setBorder] = useState<(typeof BORDERS)[number]>(initial?.border ?? 'none');
  const [radius, setRadius] = useState<(typeof RADII)[number]>(initial?.radius ?? 'none');
  const [font, setFont] = useState<(typeof FONTS)[number]>(initial?.font ?? 'default');
  return (
    <FormDialog
      open
      onOpenChange={closeOn(onClose)}
      title={t('table.style.title')}
      description={t('table.style.description', { count })}
      submitLabel={t('dialog.apply')}
      cancelLabel={t('dialog.cancel')}
      onSubmit={() => {
        onSubmit({
          backgroundColor: fill ? color.toUpperCase() : null,
          border: border === 'none' ? null : border,
          radius: radius === 'none' ? null : radius,
          font: font === 'default' ? null : font,
        });
      }}
    >
      <CheckboxField label={t('table.style.fill')} checked={fill} onChange={setFill} />
      <ColorField
        label={t('table.style.fillColor')}
        value={color.toLowerCase()}
        onChange={setColor}
        disabled={!fill}
      />
      <SelectField
        label={t('table.style.border')}
        value={border}
        options={BORDERS.map((value) => ({ value, label: t(`style.border.${value}`) }))}
        onChange={(value) => {
          setBorder(pickOf(BORDERS, value) ?? 'none');
        }}
      />
      <SelectField
        label={t('table.style.radius')}
        value={radius}
        options={RADII.map((value) => ({ value, label: t(`style.radius.${value}`) }))}
        onChange={(value) => {
          setRadius(pickOf(RADII, value) ?? 'none');
        }}
      />
      <SelectField
        label={t('table.style.font')}
        value={font}
        options={FONTS.map((value) => ({ value, label: t(`style.font.${value}`) }))}
        onChange={(value) => {
          setFont(pickOf(FONTS, value) ?? 'default');
        }}
      />
    </FormDialog>
  );
}

// ---- analysed changes -------------------------------------------------------------------------

const SEVERITY_LABELS: Readonly<Record<ChangeDiagnostic['severity'], MessageKey>> = {
  error: 'diagnostic.severity.error',
  warning: 'diagnostic.severity.warning',
  info: 'diagnostic.severity.info',
};

/** The diagnostics of analyzeChange as a list; each says its severity in words. */
export function DiagnosticList({
  analysis,
  workbook,
  show,
}: {
  readonly analysis: ChangeAnalysis;
  readonly workbook: Workbook;
  readonly show: (value: CellValue) => string;
}) {
  const { t } = useI18n();
  const shown = analysis.diagnostics.filter(
    (diagnostic) => diagnostic.code !== 'AFFECTED_CELLS' || diagnostic.cells.length > 0,
  );
  if (shown.length === 0) return <p className="diagnostics__none">{t('diagnostic.none')}</p>;
  return (
    <ul className="diagnostics" aria-label={t('diagnostic.listLabel')}>
      {shown.map((diagnostic, index) => (
        <li key={index} className={`diagnostics__item diagnostics__item--${diagnostic.severity}`}>
          <strong>{t(SEVERITY_LABELS[diagnostic.severity])}</strong>{' '}
          {describeDiagnostic(diagnostic, workbook, t, show)}
        </li>
      ))}
    </ul>
  );
}

/** Picks a column's new type and shows what analyzeChange says about it before applying. */
export function ChangeTypeDialog({
  column,
  workbook,
  analyze,
  show,
  onSubmit,
  onClose,
}: Closable & {
  readonly column: GridColumn;
  readonly workbook: Workbook;
  /** The analysis of changing to `type`, and how many stored values do not match it. */
  readonly analyze: (type: ColumnType) => {
    readonly analysis: ChangeAnalysis;
    readonly mismatched: number;
  };
  readonly show: (value: CellValue) => string;
  readonly onSubmit: (type: ColumnType) => void;
}) {
  const { t } = useI18n();
  const [type, setType] = useState<ColumnType>(column.type);
  const changed = type !== column.type;
  const result = changed ? analyze(type) : undefined;
  return (
    <FormDialog
      open
      onOpenChange={closeOn(onClose)}
      title={t('table.type.title', { column: column.name })}
      description={t('table.type.description')}
      submitLabel={t('dialog.apply')}
      cancelLabel={t('dialog.cancel')}
      submitDisabled={result === undefined || !result.analysis.canApply}
      onSubmit={() => {
        onSubmit(type);
      }}
    >
      <SelectField
        label={t('table.type.label')}
        value={type}
        options={typeOptions(t)}
        onChange={(value) => {
          const parsed = ColumnType.safeParse(value);
          if (parsed.success) setType(parsed.data);
        }}
      />
      {result === undefined ? null : (
        <div aria-live="polite">
          {result.mismatched > 0 ? (
            <p className="diagnostics__note">
              {t('table.type.mismatched', { count: result.mismatched })}
            </p>
          ) : null}
          <DiagnosticList analysis={result.analysis} workbook={workbook} show={show} />
        </div>
      )}
    </FormDialog>
  );
}

/** Confirms deleting a row or column, with what analyzeChange says it breaks. */
export function DeleteDialog({
  title,
  analysis,
  workbook,
  show,
  onSubmit,
  onClose,
}: Closable & {
  readonly title: string;
  readonly analysis: ChangeAnalysis;
  readonly workbook: Workbook;
  readonly show: (value: CellValue) => string;
  readonly onSubmit: () => void;
}) {
  const { t } = useI18n();
  return (
    <FormDialog
      open
      onOpenChange={closeOn(onClose)}
      title={title}
      description={t('table.delete.description')}
      submitLabel={t('table.delete.submit')}
      cancelLabel={t('dialog.cancel')}
      submitDisabled={!analysis.canApply}
      onSubmit={onSubmit}
    >
      <DiagnosticList analysis={analysis} workbook={workbook} show={show} />
    </FormDialog>
  );
}
