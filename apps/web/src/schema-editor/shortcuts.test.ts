import { describe, expect, it } from 'vitest';
import { isLetterKey } from '../shell/shortcuts.js';
import { SHORTCUT_KEYS, editorShortcutOf } from './shortcuts.js';

const press = (
  key: string,
  modifiers: { ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {},
  code = '',
) => ({
  key,
  code,
  ctrlKey: modifiers.ctrl === true,
  metaKey: modifiers.meta === true,
  altKey: modifiers.alt === true,
  shiftKey: modifiers.shift === true,
});

describe('schema editor shortcuts', () => {
  it('searches the blocks on Ctrl+K or Cmd+K, even in a text field', () => {
    expect(editorShortcutOf(press('k', { ctrl: true }), false)).toBe('search');
    expect(editorShortcutOf(press('K', { meta: true }), true)).toBe('search');
  });

  it('reads K by the physical key on a layout whose letters are not Latin', () => {
    expect(editorShortcutOf(press('л', { ctrl: true }, 'KeyK'), false)).toBe('search');
    expect(editorShortcutOf(press('л', { ctrl: true }, 'KeyL'), false)).toBeUndefined();
  });

  it('runs on Ctrl+Enter or Cmd+Enter, even in a text field', () => {
    expect(editorShortcutOf(press('Enter', { ctrl: true }), false)).toBe('run');
    expect(editorShortcutOf(press('Enter', { meta: true }), true)).toBe('run');
  });

  it('ignores the command keys with Alt or Shift, and plain K or Enter', () => {
    expect(editorShortcutOf(press('k', { ctrl: true, alt: true }), false)).toBeUndefined();
    expect(editorShortcutOf(press('k', { ctrl: true, shift: true }), false)).toBeUndefined();
    expect(editorShortcutOf(press('Enter', { ctrl: true, shift: true }), false)).toBeUndefined();
    expect(editorShortcutOf(press('k'), false)).toBeUndefined();
    expect(editorShortcutOf(press('Enter'), false)).toBeUndefined();
    expect(editorShortcutOf(press('j', { ctrl: true }), false)).toBeUndefined();
  });

  it('lists the shortcuts on "?" outside a text field only', () => {
    expect(editorShortcutOf(press('?', { shift: true }), false)).toBe('help');
    expect(editorShortcutOf(press('?'), false)).toBe('help');
    expect(editorShortcutOf(press('?', { shift: true }), true)).toBeUndefined();
    expect(editorShortcutOf(press('?', { ctrl: true }), false)).toBeUndefined();
    expect(editorShortcutOf(press('?', { meta: true }), false)).toBeUndefined();
    expect(editorShortcutOf(press('?', { alt: true }), false)).toBeUndefined();
  });

  it('shows each shortcut by its keys', () => {
    expect(SHORTCUT_KEYS.search).toEqual(['Ctrl', 'K']);
    expect(SHORTCUT_KEYS.run).toEqual(['Ctrl', 'Enter']);
    expect(SHORTCUT_KEYS.help).toEqual(['?']);
  });
});

describe('letter keys', () => {
  it('reads a Latin letter by the key, in either case, on any Latin layout', () => {
    expect(isLetterKey(press('Z'), 'z')).toBe(true);
    expect(isLetterKey(press('z', {}, 'KeyY'), 'z')).toBe(true);
    expect(isLetterKey(press('y', {}, 'KeyZ'), 'z')).toBe(false);
  });

  it('reads a letter of another alphabet by the physical key', () => {
    expect(isLetterKey(press('я', {}, 'KeyZ'), 'z')).toBe(true);
    expect(isLetterKey(press('я', {}, 'KeyX'), 'z')).toBe(false);
  });

  it('never reads a key that is not a letter', () => {
    expect(isLetterKey(press('Enter', {}, 'KeyZ'), 'z')).toBe(false);
    expect(isLetterKey(press('1', {}, 'KeyZ'), 'z')).toBe(false);
  });
});
