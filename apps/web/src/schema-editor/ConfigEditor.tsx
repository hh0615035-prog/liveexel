// A node's settings as a form. Every change is checked at once (by the contracts and the block's
// own rules): valid settings go to the draft straight away, and problems show beside their field.
// The form keeps what is typed while it is not valid yet; when the node changes from elsewhere
// (another field's change aside: discard, a reloaded draft) the form starts again from it.
import { maxRoundDecimals, maxSwitchCases, type SchemaNode } from '@livetables/contracts';
import { useMemo, useState } from 'react';
import { cellFormatFor, type CellFormat } from '../grid/locale-format.js';
import { BOOLEAN_WORDS, cellWordsOf } from '../grid/words.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import { TYPE_LABELS } from '../table/describe.js';
import { Button } from '../ui/Button.js';
import {
  CheckboxField,
  ColorField,
  NumberField,
  SelectField,
  TextAreaField,
  TextField,
} from '../ui/Field.js';
import {
  AGGREGATE_OPERATORS,
  CONVERT_TARGETS,
  LOGIC_OPERATORS,
  MATH_OPERATORS,
  NEW_CASE,
  ROUNDING_MODES,
  STYLE_ALIGNS,
  STYLE_BORDERS,
  STYLE_FONTS,
  STYLE_RADII,
  VALUE_TYPES,
  formOf,
  nodeFromForm,
  type ConfigForm,
  type FormErrors,
  type StyleForm,
  type ValueText,
  type ValueType,
} from './config-form.js';
import { HttpTest } from './HttpTest.js';

const configKey = (node: SchemaNode): string => JSON.stringify([node.kind, node.config]);

/** Fields whose problems show beside them (a switch case shows its own). */
const SHOWN_FIELDS: ReadonlySet<string> = new Set([
  'value',
  'decimals',
  'currency',
  'priority',
  'cases',
  'json',
]);

export const isShownField = (field: string): boolean =>
  SHOWN_FIELDS.has(field) || /^cases\.\d+$/u.test(field);

const isOneOf = <T extends string>(options: readonly T[], value: string): value is T =>
  (options as readonly string[]).includes(value);

export interface ConfigEditorProps {
  readonly node: SchemaNode;
  /** Called with the node whenever the form holds valid settings that differ from it. */
  readonly onNode: (node: SchemaNode) => void;
}

interface FormState {
  readonly form: ConfigForm;
  /** The node settings the form was last in step with. */
  readonly source: string;
}

const restart = (node: SchemaNode, format: CellFormat): FormState => ({
  form: formOf(node, format),
  source: configKey(node),
});

export function ConfigEditor({ node, onNode }: ConfigEditorProps) {
  const { t, locale } = useI18n();
  const format = useMemo(() => cellFormatFor(locale, cellWordsOf(t), BOOLEAN_WORDS), [locale, t]);
  const [state, setState] = useState(() => restart(node, format));
  const key = configKey(node);
  if (key !== state.source) {
    // Our own change comes back as the same settings: keep the form as typed.
    const own = nodeFromForm(node, state.form, format);
    setState(
      own.ok && configKey(own.node) === key ? { ...state, source: key } : restart(node, format),
    );
  }
  const result = nodeFromForm(node, state.form, format);
  const errors: FormErrors = result.ok ? {} : result.errors;
  const error = (field: string): string | undefined => {
    const hint = errors[field];
    return hint === undefined ? undefined : t(hint.key, hint.params);
  };

  const change = (form: ConfigForm) => {
    const next = nodeFromForm(node, form, format);
    if (next.ok && configKey(next.node) !== key) {
      setState({ form, source: configKey(next.node) });
      onNode(next.node);
    } else {
      setState({ ...state, form });
    }
  };

  const { form } = state;
  // A problem at a field the form does not show (such as a style property) still shows, below.
  const unshown = Object.entries(errors).filter(([field]) => !isShownField(field));
  const fields = () => {
    switch (form.kind) {
      case 'none':
        return node.kind === 'cellRef' ? null : (
          <p className="schema-panel__note">{t('schema.form.none')}</p>
        );
      case 'constant':
        return (
          <ValueFields
            value={form.value}
            typeLabel={t('schema.form.type')}
            valueLabel={t('schema.form.value')}
            error={error('value')}
            onChange={(value) => {
              change({ ...form, value });
            }}
          />
        );
      case 'math':
        return (
          <>
            <SelectField
              label={t('schema.form.operation')}
              value={form.op}
              options={MATH_OPERATORS.map((op) => ({
                value: op,
                label: t(`schema.op.math.${op}`),
              }))}
              onChange={(op) => {
                if (isOneOf(MATH_OPERATORS, op)) change({ ...form, op });
              }}
            />
            {form.op === 'round' ? (
              <>
                <NumberField
                  label={t('schema.form.decimalsLabel')}
                  value={form.decimals}
                  min={0}
                  max={maxRoundDecimals}
                  error={error('decimals')}
                  onChange={(decimals) => {
                    change({ ...form, decimals });
                  }}
                />
                <SelectField
                  label={t('schema.form.rounding')}
                  value={form.rounding}
                  options={[
                    { value: '', label: t('schema.form.roundingDefault') },
                    ...ROUNDING_MODES.map((mode) => ({
                      value: mode,
                      label: t(`schema.rounding.${mode}`),
                    })),
                  ]}
                  onChange={(rounding) => {
                    if (rounding === '' || isOneOf(ROUNDING_MODES, rounding)) {
                      change({ ...form, rounding });
                    }
                  }}
                />
              </>
            ) : null}
          </>
        );
      case 'logic':
        return (
          <SelectField
            label={t('schema.form.operation')}
            value={form.op}
            options={LOGIC_OPERATORS.map((op) => ({
              value: op,
              label: t(`schema.op.logic.${op}`),
            }))}
            onChange={(op) => {
              if (isOneOf(LOGIC_OPERATORS, op)) change({ ...form, op });
            }}
          />
        );
      case 'aggregate':
        return (
          <SelectField
            label={t('schema.form.operation')}
            value={form.op}
            options={AGGREGATE_OPERATORS.map((op) => ({
              value: op,
              label: t(`schema.op.aggregate.${op}`),
            }))}
            onChange={(op) => {
              if (isOneOf(AGGREGATE_OPERATORS, op)) change({ ...form, op });
            }}
          />
        );
      case 'switch':
        return (
          <div className="schema-form__cases">
            {form.cases.map((value, index) => {
              const number = index + 1;
              const replace = (next: ValueText) => {
                change({
                  ...form,
                  cases: form.cases.map((old, at) => (at === index ? next : old)),
                });
              };
              return (
                <fieldset key={index} className="schema-form__case">
                  <legend>{t('schema.form.case', { number })}</legend>
                  <ValueFields
                    value={value}
                    typeLabel={t('schema.form.type')}
                    valueLabel={t('schema.form.value')}
                    error={error(`cases.${String(index)}`)}
                    onChange={replace}
                  />
                  <Button
                    disabled={form.cases.length === 1}
                    onClick={() => {
                      change({ ...form, cases: form.cases.filter((_, at) => at !== index) });
                    }}
                  >
                    {t('schema.form.removeCase', { number })}
                  </Button>
                </fieldset>
              );
            })}
            {error('cases') === undefined ? null : <p className="field__error">{error('cases')}</p>}
            <Button
              disabled={form.cases.length >= maxSwitchCases}
              onClick={() => {
                change({ ...form, cases: [...form.cases, NEW_CASE] });
              }}
            >
              {t('schema.form.addCase')}
            </Button>
          </div>
        );
      case 'convert':
        return (
          <>
            <SelectField
              label={t('schema.form.convertTo')}
              value={form.to}
              options={CONVERT_TARGETS.map((to) => ({ value: to, label: t(TYPE_LABELS[to]) }))}
              onChange={(to) => {
                if (isOneOf(CONVERT_TARGETS, to)) change({ ...form, to });
              }}
            />
            {form.to === 'currency' ? (
              <TextField
                label={t('schema.form.currencyCode')}
                value={form.currency}
                error={error('currency')}
                onChange={(currency) => {
                  change({ ...form, currency });
                }}
              />
            ) : null}
          </>
        );
      case 'setStyle':
        return (
          <>
            <StyleFields
              style={form.style}
              onChange={(style) => {
                change({ ...form, style });
              }}
            />
            <TextField
              label={t('schema.form.priorityLabel')}
              value={form.priority}
              error={error('priority')}
              onChange={(priority) => {
                change({ ...form, priority });
              }}
            />
          </>
        );
      case 'sendToCell':
        return (
          <TextField
            label={t('schema.form.priorityLabel')}
            value={form.priority}
            error={error('priority')}
            onChange={(priority) => {
              change({ ...form, priority });
            }}
          />
        );
      case 'comment':
        return (
          <TextAreaField
            label={t('schema.form.comment')}
            value={form.text}
            rows={5}
            spellCheck
            onChange={(text) => {
              change({ ...form, text });
            }}
          />
        );
      case 'json':
        return (
          <TextAreaField
            label={t('schema.inspector.config')}
            value={form.text}
            error={error('json')}
            onChange={(text) => {
              change({ ...form, text });
            }}
          />
        );
    }
  };
  // The httpGet block can be tried out through the server (with a server only).
  const test = node.kind === 'httpGet' ? <HttpTest node={node} onNode={onNode} /> : null;
  if (unshown.length === 0 && test === null) return fields();
  return (
    <>
      {fields()}
      {unshown.map(([field, hint]) => (
        <p key={field} className="field__error">
          {t(hint.key, hint.params)}
        </p>
      ))}
      {test}
    </>
  );
}

function ValueFields({
  value,
  typeLabel,
  valueLabel,
  error,
  onChange,
}: {
  readonly value: ValueText;
  readonly typeLabel: string;
  readonly valueLabel: string;
  readonly error: string | undefined;
  readonly onChange: (value: ValueText) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <SelectField
        label={typeLabel}
        value={value.type}
        options={VALUE_TYPES.map((type) => ({ value: type, label: t(TYPE_LABELS[type]) }))}
        onChange={(type) => {
          if (isOneOf<ValueType>(VALUE_TYPES, type)) onChange({ ...value, type });
        }}
      />
      <TextField
        label={valueLabel}
        value={value.text}
        error={error}
        onChange={(text) => {
          onChange({ ...value, text });
        }}
      />
    </>
  );
}

const choice = <T extends string>(
  options: readonly T[],
  labelOf: (option: T) => MessageKey,
  unchanged: string,
  t: (key: MessageKey) => string,
) => [
  { value: '', label: unchanged },
  ...options.map((option) => ({ value: option, label: t(labelOf(option)) })),
];

function StyleFields({
  style,
  onChange,
}: {
  readonly style: StyleForm;
  readonly onChange: (style: StyleForm) => void;
}) {
  const { t } = useI18n();
  const unchanged = t('schema.form.unchanged');
  return (
    <fieldset className="schema-form__style">
      <legend>{t('schema.form.style')}</legend>
      <CheckboxField
        label={t('schema.form.bold')}
        checked={style.bold}
        onChange={(bold) => {
          onChange({ ...style, bold });
        }}
      />
      <CheckboxField
        label={t('schema.form.italic')}
        checked={style.italic}
        onChange={(italic) => {
          onChange({ ...style, italic });
        }}
      />
      <CheckboxField
        label={t('schema.form.underline')}
        checked={style.underline}
        onChange={(underline) => {
          onChange({ ...style, underline });
        }}
      />
      <CheckboxField
        label={t('schema.form.setTextColor')}
        checked={style.setTextColor}
        onChange={(setTextColor) => {
          onChange({ ...style, setTextColor });
        }}
      />
      <ColorField
        label={t('schema.form.textColor')}
        value={style.textColor}
        disabled={!style.setTextColor}
        onChange={(textColor) => {
          onChange({ ...style, textColor });
        }}
      />
      <CheckboxField
        label={t('schema.form.setFill')}
        checked={style.setFill}
        onChange={(setFill) => {
          onChange({ ...style, setFill });
        }}
      />
      <ColorField
        label={t('table.style.fillColor')}
        value={style.backgroundColor}
        disabled={!style.setFill}
        onChange={(backgroundColor) => {
          onChange({ ...style, backgroundColor });
        }}
      />
      <SelectField
        label={t('schema.form.align')}
        value={style.align}
        options={choice(STYLE_ALIGNS, (align) => `schema.align.${align}`, unchanged, t)}
        onChange={(align) => {
          if (align === '' || isOneOf(STYLE_ALIGNS, align)) onChange({ ...style, align });
        }}
      />
      <SelectField
        label={t('table.style.border')}
        value={style.border}
        options={choice(STYLE_BORDERS, (border) => `style.border.${border}`, unchanged, t)}
        onChange={(border) => {
          if (border === '' || isOneOf(STYLE_BORDERS, border)) onChange({ ...style, border });
        }}
      />
      <SelectField
        label={t('table.style.radius')}
        value={style.radius}
        options={choice(STYLE_RADII, (radius) => `style.radius.${radius}`, unchanged, t)}
        onChange={(radius) => {
          if (radius === '' || isOneOf(STYLE_RADII, radius)) onChange({ ...style, radius });
        }}
      />
      <SelectField
        label={t('table.style.font')}
        value={style.font}
        options={choice(STYLE_FONTS, (font) => `style.font.${font}`, unchanged, t)}
        onChange={(font) => {
          if (font === '' || isOneOf(STYLE_FONTS, font)) onChange({ ...style, font });
        }}
      />
    </fieldset>
  );
}
