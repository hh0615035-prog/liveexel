import { describe, expect, it } from 'vitest';
import { editCommandOf, gridCommandOf } from './keys.js';

type Modifiers = Partial<Record<'ctrl' | 'meta' | 'alt' | 'shift', boolean>>;
const press = (key: string, modifiers: Modifiers = {}) => ({
  key,
  ctrlKey: modifiers.ctrl ?? false,
  metaKey: modifiers.meta ?? false,
  altKey: modifiers.alt ?? false,
  shiftKey: modifiers.shift ?? false,
});

describe('gridCommandOf', () => {
  it.each([
    ['ArrowUp', press('ArrowUp'), { kind: 'move', row: -1, col: 0, extend: false }],
    ['ArrowDown', press('ArrowDown'), { kind: 'move', row: 1, col: 0, extend: false }],
    ['ArrowLeft', press('ArrowLeft'), { kind: 'move', row: 0, col: -1, extend: false }],
    ['ArrowRight', press('ArrowRight'), { kind: 'move', row: 0, col: 1, extend: false }],
    [
      'Shift+ArrowDown',
      press('ArrowDown', { shift: true }),
      { kind: 'move', row: 1, col: 0, extend: true },
    ],
    ['Tab', press('Tab'), { kind: 'tab', back: false }],
    ['Shift+Tab', press('Tab', { shift: true }), { kind: 'tab', back: true }],
    ['Enter', press('Enter'), { kind: 'enter', back: false }],
    ['Shift+Enter', press('Enter', { shift: true }), { kind: 'enter', back: true }],
    ['Ctrl+Enter', press('Enter', { ctrl: true }), { kind: 'openLink' }],
    ['Cmd+Enter', press('Enter', { meta: true }), { kind: 'openLink' }],
    ['F2', press('F2'), { kind: 'edit' }],
    ['Escape', press('Escape'), { kind: 'collapse' }],
    ['a letter', press('a'), { kind: 'edit', text: 'a' }],
    ['a capital', press('Q', { shift: true }), { kind: 'edit', text: 'Q' }],
    ['a Cyrillic letter', press('ж'), { kind: 'edit', text: 'ж' }],
    ['a digit', press('7'), { kind: 'edit', text: '7' }],
    ['a space', press(' '), { kind: 'edit', text: ' ' }],
    ['= (a formula-looking start)', press('='), { kind: 'edit', text: '=' }],
    [
      'AltGr+Q (@ on German keyboards)',
      press('@', { ctrl: true, alt: true }),
      { kind: 'edit', text: '@' },
    ],
    ['an emoji', press('😀'), { kind: 'edit', text: '😀' }],
  ])('%s', (_name, event, command) => {
    expect(gridCommandOf(event)).toEqual(command);
  });

  it.each([
    ['Ctrl+C (copy goes through the copy event)', press('c', { ctrl: true })],
    ['Cmd+V', press('v', { meta: true })],
    ['Ctrl+ArrowDown', press('ArrowDown', { ctrl: true })],
    ['Alt+ArrowDown', press('ArrowDown', { alt: true })],
    ['Ctrl+Tab', press('Tab', { ctrl: true })],
    ['Alt+Enter', press('Enter', { alt: true })],
    ['Shift alone', press('Shift', { shift: true })],
    ['Home', press('Home')],
    ['F5', press('F5')],
  ])('ignores %s', (_name, event) => {
    expect(gridCommandOf(event)).toBeUndefined();
  });
});

describe('editCommandOf', () => {
  it.each([
    ['Enter', press('Enter'), { kind: 'commit', then: 'enter', back: false }],
    ['Shift+Enter', press('Enter', { shift: true }), { kind: 'commit', then: 'enter', back: true }],
    ['Tab', press('Tab'), { kind: 'commit', then: 'tab', back: false }],
    ['Shift+Tab', press('Tab', { shift: true }), { kind: 'commit', then: 'tab', back: true }],
    ['Escape', press('Escape'), { kind: 'cancel' }],
  ])('%s', (_name, event, command) => {
    expect(editCommandOf(event)).toEqual(command);
  });

  it.each([
    ['arrows (they move the caret)', press('ArrowLeft')],
    ['letters', press('x')],
    ['F2', press('F2')],
    ['Ctrl+Enter', press('Enter', { ctrl: true })],
    ['Ctrl+Z (the input undoes itself)', press('z', { ctrl: true })],
  ])('leaves %s to the editor', (_name, event) => {
    expect(editCommandOf(event)).toBeUndefined();
  });
});
