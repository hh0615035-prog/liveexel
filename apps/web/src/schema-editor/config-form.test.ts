import { SchemaNode, maxRoundDecimals, maxSwitchCases } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { cellFormatFor } from '../grid/locale-format.js';
import { BOOLEAN_WORDS, cellWordsOf } from '../grid/words.js';
import { translate, type Translate } from '../i18n/translate.js';
import {
  DEFAULT_FILL_COLOR,
  DEFAULT_TEXT_COLOR,
  NEW_CASE,
  fieldHint,
  fieldOfPath,
  formOf,
  nodeFromForm,
  type ConfigForm,
  type StyleForm,
} from './config-form.js';
import { withPorts } from './graph.js';

const t: Translate = (key, params) => translate('en', key, params);
const ru: Translate = (key, params) => translate('ru', key, params);
const en = cellFormatFor('en', cellWordsOf(t), BOOLEAN_WORDS);
const russian = cellFormatFor('ru', cellWordsOf(ru), BOOLEAN_WORDS);

const node = (kind: string, config: object) =>
  withPorts(SchemaNode.parse({ id: 'n', kind, kindVersion: 1, inputs: [], outputs: [], config }));
const TARGET = { kind: 'cell', id: 'order-item-1', label: 'Order.Item, row 1' };

const ok = (result: ReturnType<typeof nodeFromForm>) => {
  if (!result.ok) throw new Error(`expected valid settings: ${JSON.stringify(result.errors)}`);
  return result.node;
};
const errorsOf = (result: ReturnType<typeof nodeFromForm>) => {
  if (result.ok) throw new Error('expected problems');
  return result.errors;
};

describe('constant', () => {
  const five = node('constant', { value: { type: 'number', value: '5' } });

  it('shows the value as typed in the locale', () => {
    expect(formOf(five, en)).toEqual({ kind: 'constant', value: { type: 'number', text: '5' } });
    const big = node('constant', { value: { type: 'number', value: '1234.5' } });
    expect(formOf(big, russian)).toEqual({
      kind: 'constant',
      value: { type: 'number', text: '1234,5' },
    });
    expect(formOf(node('constant', { value: { type: 'empty' } }), en)).toEqual({
      kind: 'constant',
      value: { type: 'text', text: '' },
    });
  });

  it('reads a typed value in the locale, and types the output port by it', () => {
    const form: ConfigForm = { kind: 'constant', value: { type: 'number', text: '2,5' } };
    const read = ok(nodeFromForm(five, form, russian));
    expect(read.config).toEqual({ value: { type: 'number', value: '2.5' } });
    const text = ok(
      nodeFromForm(five, { kind: 'constant', value: { type: 'text', text: 'hi' } }, en),
    );
    expect(text.outputs).toEqual([{ key: 'value', type: 'text' }]);
    expect(text.id).toBe('n');
  });

  it('puts a value that cannot be read beside the value field', () => {
    const errors = errorsOf(
      nodeFromForm(five, { kind: 'constant', value: { type: 'number', text: 'lots' } }, en),
    );
    expect(Object.keys(errors)).toEqual(['value']);
  });

  it('shows a list value as JSON, since lists are computed and never typed', () => {
    const list = node('constant', {
      value: { type: 'array', items: [{ type: 'number', value: '1' }] },
    });
    expect(formOf(list, en).kind).toBe('json');
  });
});

describe('math', () => {
  const round = node('math', { op: 'round', decimals: 2, rounding: 'halfEven' });

  it('shows the operator and the rounding options', () => {
    expect(formOf(round, en)).toEqual({
      kind: 'math',
      op: 'round',
      decimals: '2',
      rounding: 'halfEven',
    });
    expect(formOf(node('math', { op: 'add' }), en)).toEqual({
      kind: 'math',
      op: 'add',
      decimals: '',
      rounding: '',
    });
  });

  it('keeps rounding options for round only', () => {
    const form: ConfigForm = { kind: 'math', op: 'add', decimals: '2', rounding: 'halfEven' };
    expect(ok(nodeFromForm(round, form, en)).config).toEqual({ op: 'add' });
    const back = ok(nodeFromForm(round, { ...form, op: 'round' }, en));
    expect(back.config).toEqual({ op: 'round', decimals: 2, rounding: 'halfEven' });
    expect(
      ok(nodeFromForm(round, { kind: 'math', op: 'round', decimals: ' ', rounding: '' }, en))
        .config,
    ).toEqual({ op: 'round' });
  });

  it('puts decimals out of range or not whole beside the decimals field', () => {
    for (const decimals of [String(maxRoundDecimals + 1), '1.5', 'two', '-1']) {
      const errors = errorsOf(
        nodeFromForm(round, { kind: 'math', op: 'round', decimals, rounding: '' }, en),
      );
      expect(errors).toEqual({
        decimals: { key: 'schema.form.decimals', params: { max: maxRoundDecimals } },
      });
    }
    expect(
      ok(
        nodeFromForm(
          round,
          { kind: 'math', op: 'round', decimals: String(maxRoundDecimals), rounding: '' },
          en,
        ),
      ).config,
    ).toEqual({ op: 'round', decimals: maxRoundDecimals });
  });
});

describe('logic, aggregate and blocks without settings', () => {
  it('keeps the operator', () => {
    const logic = node('logic', { op: 'and' });
    expect(formOf(logic, en)).toEqual({ kind: 'logic', op: 'and' });
    expect(ok(nodeFromForm(logic, { kind: 'logic', op: 'gte' }, en)).config).toEqual({
      op: 'gte',
    });
    const aggregate = node('aggregate', { op: 'sum' });
    expect(formOf(aggregate, en)).toEqual({ kind: 'aggregate', op: 'sum' });
    expect(ok(nodeFromForm(aggregate, { kind: 'aggregate', op: 'max' }, en)).config).toEqual({
      op: 'max',
    });
  });

  it('has no form for a reference, a fallback or a clock, and keeps their settings', () => {
    const reference = node('cellRef', { ref: TARGET });
    expect(formOf(reference, en)).toEqual({ kind: 'none' });
    expect(formOf(node('ifEmpty', {}), en)).toEqual({ kind: 'none' });
    expect(formOf(node('clock', {}), en)).toEqual({ kind: 'none' });
    expect(ok(nodeFromForm(reference, { kind: 'none' }, en)).config).toEqual(reference.config);
  });
});

describe('switch', () => {
  const choose = node('switch', {
    cases: [
      { type: 'number', value: '1' },
      { type: 'text', value: 'b' },
    ],
  });

  it('shows each case as a typed value', () => {
    expect(formOf(choose, en)).toEqual({
      kind: 'switch',
      cases: [
        { type: 'number', text: '1' },
        { type: 'text', text: 'b' },
      ],
    });
  });

  it('reads every case, and puts a bad one beside its own field', () => {
    const form: ConfigForm = {
      kind: 'switch',
      cases: [
        { type: 'number', text: '1' },
        { type: 'number', text: 'x' },
      ],
    };
    expect(Object.keys(errorsOf(nodeFromForm(choose, form, en)))).toEqual(['cases.1']);
    const read = ok(
      nodeFromForm(choose, { kind: 'switch', cases: [{ type: 'number', text: '3' }] }, en),
    );
    expect(read.config).toEqual({ cases: [{ type: 'number', value: '3' }] });
  });

  it('says how many cases a switch may have', () => {
    const tooMany = Array.from({ length: maxSwitchCases + 1 }, (_, index) => ({
      type: 'number' as const,
      text: String(index),
    }));
    expect(errorsOf(nodeFromForm(choose, { kind: 'switch', cases: tooMany }, en))).toEqual({
      cases: { key: 'schema.form.cases', params: { max: maxSwitchCases } },
    });
    expect(errorsOf(nodeFromForm(choose, { kind: 'switch', cases: [] }, en))).toHaveProperty(
      'cases',
    );
  });

  it('adds a new case as a valid value to fill in', () => {
    const added = ok(
      nodeFromForm(
        choose,
        { kind: 'switch', cases: [{ type: 'number', text: '1' }, NEW_CASE] },
        en,
      ),
    );
    expect(added.config).toMatchObject({ cases: [{ type: 'number', value: '1' }, {}] });
  });
});

describe('convert', () => {
  const toNumber = node('convert', { to: 'number' });

  it('shows the target and the currency code', () => {
    expect(formOf(toNumber, en)).toEqual({ kind: 'convert', to: 'number', currency: '' });
    expect(formOf(node('convert', { to: 'currency', currency: 'EUR' }), en)).toEqual({
      kind: 'convert',
      to: 'currency',
      currency: 'EUR',
    });
  });

  it('asks for a currency code only for a currency target', () => {
    const form: ConfigForm = { kind: 'convert', to: 'currency', currency: '' };
    expect(errorsOf(nodeFromForm(toNumber, form, en))).toEqual({
      currency: { key: 'schema.form.currency' },
    });
    const usd = ok(nodeFromForm(toNumber, { ...form, currency: ' usd ' }, en));
    expect(usd.config).toEqual({ to: 'currency', currency: 'USD' });
    expect(usd.outputs).toEqual([{ key: 'value', type: 'currency' }]);
    expect(ok(nodeFromForm(toNumber, { ...form, to: 'text', currency: 'USD' }, en)).config).toEqual(
      { to: 'text' },
    );
  });

  it('puts a code that is not three letters beside the currency field', () => {
    const form: ConfigForm = { kind: 'convert', to: 'currency', currency: 'DOLLAR' };
    expect(Object.keys(errorsOf(nodeFromForm(toNumber, form, en)))).toEqual(['currency']);
  });
});

describe('effects on other cells', () => {
  const style: StyleForm = {
    bold: true,
    italic: false,
    underline: false,
    setTextColor: true,
    textColor: '#aa0000',
    setFill: false,
    backgroundColor: DEFAULT_FILL_COLOR,
    align: 'center',
    border: '',
    radius: '',
    font: 'mono',
  };
  const styled = node('setStyle', { target: TARGET, style: { italic: true }, priority: 3 });

  it('shows a style as switches and choices, with unset colors at their defaults', () => {
    expect(formOf(styled, en)).toEqual({
      kind: 'setStyle',
      priority: '3',
      style: {
        bold: false,
        italic: true,
        underline: false,
        setTextColor: false,
        textColor: DEFAULT_TEXT_COLOR,
        setFill: false,
        backgroundColor: DEFAULT_FILL_COLOR,
        align: '',
        border: '',
        radius: '',
        font: '',
      },
    });
  });

  it('reads the style back, keeping the target, and only what is switched on', () => {
    const read = ok(nodeFromForm(styled, { kind: 'setStyle', style, priority: '' }, en));
    expect(read.config).toEqual({
      target: TARGET,
      style: { bold: true, textColor: '#AA0000', align: 'center', font: 'mono' },
    });
  });

  it('reads a whole priority, and puts anything else beside the priority field', () => {
    expect(
      ok(nodeFromForm(styled, { kind: 'setStyle', style, priority: ' -12 ' }, en)).config,
    ).toMatchObject({ priority: -12 });
    for (const priority of ['1.5', 'high', '1234567890']) {
      expect(errorsOf(nodeFromForm(styled, { kind: 'setStyle', style, priority }, en))).toEqual({
        priority: fieldHint('priority'),
      });
    }
    const send = node('sendToCell', { target: TARGET });
    expect(formOf(send, en)).toEqual({ kind: 'sendToCell', priority: '' });
    expect(ok(nodeFromForm(send, { kind: 'sendToCell', priority: '7' }, en)).config).toEqual({
      target: TARGET,
      priority: 7,
    });
    expect(
      Object.keys(errorsOf(nodeFromForm(send, { kind: 'sendToCell', priority: 'x' }, en))),
    ).toEqual(['priority']);
  });
});

describe('comment', () => {
  it('keeps the text as typed, line breaks included', () => {
    const note = node('comment', { text: 'old' });
    expect(formOf(note, en)).toEqual({ kind: 'comment', text: 'old' });
    expect(
      ok(nodeFromForm(note, { kind: 'comment', text: 'Why:\nprices include tax' }, en)).config,
    ).toEqual({ text: 'Why:\nprices include tax' });
  });
});

describe('JSON settings for kinds without a form', () => {
  const repeat = node('httpGet', { urlTemplate: 'https://example.com/a', cacheTtlSeconds: 60 });

  it('shows the settings as indented JSON', () => {
    expect(formOf(repeat, en)).toEqual({
      kind: 'json',
      text: JSON.stringify(repeat.config, null, 2),
    });
  });

  it('says whether the text is not JSON, or not settings for this kind', () => {
    expect(errorsOf(nodeFromForm(repeat, { kind: 'json', text: '{' }, en))).toEqual({
      json: { key: 'schema.inspector.configJson' },
    });
    expect(
      errorsOf(nodeFromForm(repeat, { kind: 'json', text: '{"urlTemplate": "http://a"}' }, en)),
    ).toEqual({
      json: { key: 'schema.inspector.configInvalid' },
    });
  });

  it('takes valid settings', () => {
    const text = JSON.stringify({ ...repeat.config, urlTemplate: 'https://example.com/b' });
    expect(ok(nodeFromForm(repeat, { kind: 'json', text }, en)).config).toEqual({
      urlTemplate: 'https://example.com/b',
      cacheTtlSeconds: 60,
    });
  });

  it('checks a registry block’s own rules too', () => {
    const toNumber = node('convert', { to: 'number' });
    expect(
      errorsOf(nodeFromForm(toNumber, { kind: 'json', text: '{"to":"currency"}' }, en)),
    ).toEqual({ json: { key: 'schema.inspector.configInvalid' } });
  });
});

describe('fields of a problem', () => {
  it('names the config field a contracts or block problem is at', () => {
    expect(fieldOfPath(['config', 'decimals'])).toBe('decimals');
    expect(fieldOfPath(['currency'])).toBe('currency');
    expect(fieldOfPath(['config', 'cases', 2, 'value'])).toBe('cases.2');
    expect(fieldOfPath(['config', 'cases'])).toBe('cases');
    expect(fieldOfPath(['config', 'style', 'textColor'])).toBe('style.textColor');
    expect(fieldOfPath(['config'])).toBe('config');
    expect(fieldOfPath([])).toBe('config');
  });
});

describe('field hints', () => {
  it('has a message for each field, and a general one otherwise', () => {
    expect(fieldHint('decimals')).toEqual({
      key: 'schema.form.decimals',
      params: { max: maxRoundDecimals },
    });
    expect(fieldHint('currency')).toEqual({ key: 'schema.form.currency' });
    expect(fieldHint('priority')).toEqual({ key: 'schema.form.priority' });
    expect(fieldHint('cases')).toEqual({
      key: 'schema.form.cases',
      params: { max: maxSwitchCases },
    });
    expect(fieldHint('value')).toEqual({ key: 'schema.form.invalid' });
  });
});
