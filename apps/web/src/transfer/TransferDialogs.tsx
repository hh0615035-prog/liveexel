// The import and export dialogs. Import reads a CSV or XLSX file into a plan and hands it to
// `onImport` (the canvas adds the table through an operation); export writes the values of one
// table or all of them to a file the browser downloads. Values only, in both directions.
import {
  maxImportFileBytes,
  maxImportProblemsListed,
  maxNameLength,
  type Table,
} from '@livetables/contracts';
import { useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey, Translate } from '../i18n/translate.js';
import { BOOLEAN_WORDS } from '../grid/words.js';
import {
  CheckboxField,
  FileField,
  SelectField,
  TextField,
  type SelectOption,
} from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';
import { CSV_DELIMITERS, type CsvDelimiter } from './csv.js';
import { csvOf, fileNameOf, type ExportSheet } from './export-values.js';
import {
  IMPORT_ACCEPT,
  loadImportFile,
  planOf,
  tableNameOf,
  type ImportOptions,
  type ImportSource,
  type LoadFailure,
} from './import-file.js';
import { displayNameOf, type ImportPlan, type ImportProblem } from './import-plan.js';
import { DECIMAL_SEPARATORS, type DecimalSeparator } from './values.js';
import { saveFile } from './download.js';
import { writeXlsx } from './xlsx.js';

const BYTES_PER_MEGABYTE = 1024 * 1024;
const MAX_IMPORT_MEGABYTES = Math.round(maxImportFileBytes / BYTES_PER_MEGABYTE);

const closeOn =
  (onClose: () => void) =>
  (open: boolean): void => {
    if (!open) onClose();
  };

export interface CsvChoice {
  readonly delimiter: CsvDelimiter;
  readonly decimal: DecimalSeparator;
}

/**
 * The CSV options that suit a locale: where the decimal separator is a comma, numbers use it and
 * fields are split by semicolons (as spreadsheets there do); elsewhere a dot and commas.
 */
export const csvChoiceFor = (localeDecimal: string): CsvChoice =>
  localeDecimal === ','
    ? { delimiter: 'semicolon', decimal: 'comma' }
    : { delimiter: 'comma', decimal: 'dot' };

const DELIMITER_LABELS: Readonly<Record<CsvDelimiter, MessageKey>> = {
  comma: 'csv.delimiter.comma',
  semicolon: 'csv.delimiter.semicolon',
  tab: 'csv.delimiter.tab',
  pipe: 'csv.delimiter.pipe',
};

const DECIMAL_LABELS: Readonly<Record<DecimalSeparator, MessageKey>> = {
  dot: 'csv.decimal.dot',
  comma: 'csv.decimal.comma',
};

const isDelimiter = (value: string): value is CsvDelimiter =>
  (CSV_DELIMITERS as readonly string[]).includes(value);
const isDecimal = (value: string): value is DecimalSeparator =>
  (DECIMAL_SEPARATORS as readonly string[]).includes(value);

/** Delimiter and decimal separator pickers (shared by import and export). */
function CsvFields({
  choice,
  onChange,
}: {
  readonly choice: CsvChoice;
  readonly onChange: (choice: CsvChoice) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <SelectField
        label={t('csv.delimiter')}
        value={choice.delimiter}
        options={CSV_DELIMITERS.map((value) => ({ value, label: t(DELIMITER_LABELS[value]) }))}
        onChange={(value) => {
          if (isDelimiter(value)) onChange({ ...choice, delimiter: value });
        }}
      />
      <SelectField
        label={t('csv.decimal')}
        value={choice.decimal}
        options={DECIMAL_SEPARATORS.map((value) => ({ value, label: t(DECIMAL_LABELS[value]) }))}
        onChange={(value) => {
          if (isDecimal(value)) onChange({ ...choice, decimal: value });
        }}
      />
    </>
  );
}

// ---- import ------------------------------------------------------------------------------------

const FAILURE_MESSAGES: Readonly<Record<LoadFailure, MessageKey>> = {
  tooLarge: 'import.tooLarge',
  notXlsx: 'import.notXlsx',
  unreadable: 'import.unreadable',
};

/** A row problem in words, with its line. */
export const describeProblem = (problem: ImportProblem, t: Translate): string => {
  switch (problem.code) {
    case 'fieldCount':
      return t('import.problem.fieldCount', {
        line: problem.line,
        expected: problem.expected,
        found: problem.found,
      });
    case 'unclosedQuote':
      return t('import.problem.unclosedQuote', { line: problem.line });
    case 'tooManyRows':
      return t('import.problem.tooManyRows', { line: problem.line, max: problem.max });
    case 'tooManyColumns':
      return t('import.problem.tooManyColumns', { found: problem.found, max: problem.max });
  }
};

/** What the import will create, and the problems it found (the first ones listed, the rest counted). */
export function ImportSummary({ plan }: { readonly plan: ImportPlan }) {
  const { t } = useI18n();
  const listed = plan.problems.slice(0, maxImportProblemsListed);
  const more = plan.problems.length - listed.length;
  return (
    <div className="import__summary" aria-live="polite">
      <p className="diagnostics__note">
        {plan.columns.length === 0
          ? t('import.nothing')
          : t('import.summary', { rows: plan.rows.length, columns: plan.columns.length })}
      </p>
      {listed.length === 0 ? null : (
        <ul className="diagnostics import__problems" aria-label={t('import.problems')}>
          {listed.map((problem, index) => (
            <li key={index} className="diagnostics__item diagnostics__item--warning">
              {describeProblem(problem, t)}
            </li>
          ))}
          {more > 0 ? <li>{t('import.problem.more', { count: more })}</li> : null}
        </ul>
      )}
    </div>
  );
}

type Loading =
  | { readonly kind: 'none' }
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed'; readonly reason: LoadFailure }
  | { readonly kind: 'loaded'; readonly source: ImportSource };

/** Picks a file and its options, shows what it will import, and imports it as a new table. */
export function ImportDialog({
  localeDecimal,
  onImport,
  onClose,
  initialSource,
}: {
  /** The user's locale's decimal separator, for the default CSV options. */
  readonly localeDecimal: string;
  readonly onImport: (plan: ImportPlan, name: string) => void;
  readonly onClose: () => void;
  /** A file already read (tests). */
  readonly initialSource?: ImportSource;
}) {
  const { t } = useI18n();
  const [loading, setLoading] = useState<Loading>(
    initialSource === undefined ? { kind: 'none' } : { kind: 'loaded', source: initialSource },
  );
  const [options, setOptions] = useState<ImportOptions>({
    ...csvChoiceFor(localeDecimal),
    header: true,
    sheet: 0,
  });
  const [name, setName] = useState(
    initialSource === undefined ? '' : (tableNameOf(initialSource.fileName) ?? ''),
  );
  const [tried, setTried] = useState(false);
  // The newest pick: a slower read of an earlier file must not replace it.
  const picks = useRef(0);

  const source = loading.kind === 'loaded' ? loading.source : undefined;
  const plan = useMemo(
    () =>
      source === undefined
        ? undefined
        : planOf(source, options, BOOLEAN_WORDS, (number) =>
            t('table.insertColumn.defaultName', { number }),
          ),
    [source, options, t],
  );
  const tableName = displayNameOf(name);

  const pick = (file: File | undefined) => {
    picks.current += 1;
    const pickNumber = picks.current;
    if (file === undefined) {
      setLoading({ kind: 'none' });
      return;
    }
    setLoading({ kind: 'reading' });
    void loadImportFile(file).then((result) => {
      if (pickNumber !== picks.current) return;
      if (!result.ok) {
        setLoading({ kind: 'failed', reason: result.reason });
        return;
      }
      setLoading({ kind: 'loaded', source: result.source });
      setOptions((current) => ({ ...current, sheet: 0 }));
      setName(tableNameOf(file.name) ?? '');
    });
  };

  const sheetOptions: SelectOption[] =
    source?.kind === 'xlsx'
      ? source.sheets.map((sheet, index) => ({ value: String(index), label: sheet.name }))
      : [];

  return (
    <FormDialog
      open
      onOpenChange={closeOn(onClose)}
      title={t('import.title')}
      description={t('import.description', { max: MAX_IMPORT_MEGABYTES })}
      submitLabel={t('import.submit')}
      cancelLabel={t('dialog.cancel')}
      submitDisabled={plan === undefined || plan.columns.length === 0}
      onSubmit={() => {
        setTried(true);
        if (plan !== undefined && plan.columns.length > 0 && tableName !== undefined) {
          onImport(plan, tableName);
        }
      }}
    >
      <FileField
        label={t('import.file')}
        accept={IMPORT_ACCEPT}
        onChange={pick}
        error={
          loading.kind === 'failed'
            ? t(FAILURE_MESSAGES[loading.reason], { max: MAX_IMPORT_MEGABYTES })
            : undefined
        }
      />
      <p className="import__status" role="status">
        {loading.kind === 'reading' ? t('import.reading') : ''}
      </p>
      {source?.kind === 'csv' ? (
        <CsvFields
          choice={options}
          onChange={(choice) => {
            setOptions((current) => ({ ...current, ...choice }));
          }}
        />
      ) : null}
      {sheetOptions.length > 1 ? (
        <SelectField
          label={t('import.sheet')}
          value={String(options.sheet)}
          options={sheetOptions}
          onChange={(value) => {
            setOptions((current) => ({ ...current, sheet: Number(value) }));
          }}
        />
      ) : null}
      {source === undefined ? null : (
        <>
          <CheckboxField
            label={t('import.header')}
            checked={options.header}
            onChange={(header) => {
              setOptions((current) => ({ ...current, header }));
            }}
          />
          <TextField
            label={t('import.name')}
            value={name}
            onChange={setName}
            error={
              tried && tableName === undefined
                ? name.trim() === ''
                  ? t('table.name.required')
                  : t('table.name.tooLong', { max: maxNameLength })
                : undefined
            }
          />
        </>
      )}
      {plan === undefined ? null : <ImportSummary plan={plan} />}
    </FormDialog>
  );
}

// ---- export ------------------------------------------------------------------------------------

export const EXPORT_FORMATS = ['csv', 'xlsx'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const FORMAT_LABELS: Readonly<Record<ExportFormat, MessageKey>> = {
  csv: 'export.format.csv',
  xlsx: 'export.format.xlsx',
};

/** The choice of every table (XLSX only). */
export const ALL_TABLES = 'all';

const isFormat = (value: string): value is ExportFormat =>
  (EXPORT_FORMATS as readonly string[]).includes(value);

/** The notice that an export carries values only, never schemas. */
export function SchemaNotice() {
  const { t } = useI18n();
  return (
    <p className="export__notice" role="note">
      {t('export.schemaNotice')}
    </p>
  );
}

type Exporting = 'idle' | 'working' | 'failed';

/** Exports one table as CSV, or one or all tables as XLSX, with the values the cells show. */
export function ExportDialog({
  tables,
  workbookName,
  sheetFor,
  localeDecimal,
  onClose,
}: {
  readonly tables: readonly Table[];
  readonly workbookName: string;
  /** A table's column names and the values its cells show. */
  readonly sheetFor: (table: Table) => ExportSheet;
  readonly localeDecimal: string;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const [format, setFormat] = useState<ExportFormat>('xlsx');
  const [tableId, setTableId] = useState<string>(ALL_TABLES);
  const [choice, setChoice] = useState<CsvChoice>(csvChoiceFor(localeDecimal));
  const [state, setState] = useState<Exporting>('idle');

  // CSV holds one table: "all tables" becomes the first one.
  const chosenId = format === 'csv' && tableId === ALL_TABLES ? (tables[0]?.id ?? '') : tableId;
  const chosen = tables.filter((table) => chosenId === ALL_TABLES || table.id === chosenId);
  const tableOptions: SelectOption[] = [
    ...(format === 'xlsx' ? [{ value: ALL_TABLES, label: t('export.allTables') }] : []),
    ...tables.map((table) => ({ value: table.id, label: table.name })),
  ];

  const write = async (): Promise<void> => {
    const sheets = chosen.map(sheetFor);
    const [first] = sheets;
    if (first === undefined) return;
    if (format === 'csv') {
      const text = csvOf(first, choice.delimiter, choice.decimal);
      saveFile(new Blob([text], { type: 'text/csv;charset=utf-8' }), fileNameOf(first.name, 'csv'));
      return;
    }
    const name = chosenId === ALL_TABLES ? workbookName : first.name;
    saveFile(await writeXlsx(sheets), fileNameOf(name, 'xlsx'));
  };

  return (
    <FormDialog
      open
      onOpenChange={closeOn(onClose)}
      title={t('export.title')}
      description={t('export.description')}
      submitLabel={t('export.submit')}
      cancelLabel={t('dialog.cancel')}
      submitDisabled={chosen.length === 0 || state === 'working'}
      onSubmit={() => {
        setState('working');
        write().then(onClose, () => {
          setState('failed');
        });
      }}
    >
      <SchemaNotice />
      <SelectField
        label={t('export.format')}
        value={format}
        options={EXPORT_FORMATS.map((value) => ({ value, label: t(FORMAT_LABELS[value]) }))}
        onChange={(value) => {
          if (isFormat(value)) setFormat(value);
        }}
      />
      <SelectField
        label={t('export.table')}
        value={chosenId}
        options={tableOptions}
        onChange={setTableId}
      />
      {format === 'csv' ? (
        <>
          <CsvFields choice={choice} onChange={setChoice} />
          <p className="settings__note">{t('export.csvGuard')}</p>
        </>
      ) : null}
      <p className={state === 'failed' ? 'field__error' : 'settings__note'} role="status">
        {state === 'working' ? t('export.working') : state === 'failed' ? t('export.failed') : ''}
      </p>
    </FormDialog>
  );
}
