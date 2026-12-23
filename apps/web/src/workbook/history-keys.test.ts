import { describe, expect, it, vi } from 'vitest';
import { historyShortcutOf, isTextEntry } from '../shell/shortcuts.js';
import { handleHistoryKey, type HistoryKeyEvent } from './history-keys.js';

type Modifiers = Partial<Record<'ctrl' | 'meta' | 'alt' | 'shift', boolean>>;
const press = (key: string, code: string, modifiers: Modifiers = {}) => ({
  key,
  code,
  ctrlKey: modifiers.ctrl ?? false,
  metaKey: modifiers.meta ?? false,
  altKey: modifiers.alt ?? false,
  shiftKey: modifiers.shift ?? false,
});

describe('historyShortcutOf', () => {
  it.each([
    ['Ctrl+Z', press('z', 'KeyZ', { ctrl: true }), 'undo'],
    ['Cmd+Z', press('z', 'KeyZ', { meta: true }), 'undo'],
    ['Ctrl+Shift+Z', press('Z', 'KeyZ', { ctrl: true, shift: true }), 'redo'],
    ['Cmd+Shift+Z', press('Z', 'KeyZ', { meta: true, shift: true }), 'redo'],
    ['Ctrl+Z on a Russian layout', press('я', 'KeyZ', { ctrl: true }), 'undo'],
    ['Ctrl+Shift+Z on a Russian layout', press('Я', 'KeyZ', { ctrl: true, shift: true }), 'redo'],
    ['Ctrl+Z on AZERTY (Z sits on KeyW)', press('z', 'KeyW', { ctrl: true }), 'undo'],
    ['Ctrl+; on Dvorak (on KeyZ)', press(';', 'KeyZ', { ctrl: true }), undefined],
    ['Ctrl+W on AZERTY (on KeyZ)', press('w', 'KeyZ', { ctrl: true }), undefined],
    ['Z alone', press('z', 'KeyZ'), undefined],
    ['Shift+Z', press('Z', 'KeyZ', { shift: true }), undefined],
    ['Ctrl+Alt+Z', press('z', 'KeyZ', { ctrl: true, alt: true }), undefined],
    ['Ctrl+Y', press('y', 'KeyY', { ctrl: true }), undefined],
  ])('%s', (_name, event, expected) => {
    expect(historyShortcutOf(event)).toBe(expected);
  });
});

describe('isTextEntry', () => {
  it.each([
    ['an input', { tagName: 'INPUT' }, true],
    ['a textarea', { tagName: 'textarea' }, true],
    ['an editable element', { tagName: 'DIV', isContentEditable: true }, true],
    ['a button', { tagName: 'BUTTON' }, false],
    ['a select', { tagName: 'SELECT' }, false],
    ['a plain element', { tagName: 'DIV', isContentEditable: false }, false],
    ['the window (no tag)', {}, false],
  ])('%s: %s', (_name, target, expected) => {
    expect(isTextEntry(target as unknown as EventTarget)).toBe(expected);
  });

  it('no target', () => {
    expect(isTextEntry(null)).toBe(false);
  });
});

describe('handleHistoryKey', () => {
  const setup = (event: ReturnType<typeof press>, target: unknown = { tagName: 'BODY' }) => {
    const store = { undo: vi.fn(), redo: vi.fn() };
    const preventDefault = vi.fn();
    const keyEvent: HistoryKeyEvent = {
      ...event,
      target: target as EventTarget,
      preventDefault,
    };
    return { handled: handleHistoryKey(keyEvent, store), store, preventDefault };
  };

  it('Ctrl+Z undoes once and takes the key from the browser', () => {
    const { handled, store, preventDefault } = setup(press('z', 'KeyZ', { ctrl: true }));
    expect(handled).toBe(true);
    expect(store.undo).toHaveBeenCalledTimes(1);
    expect(store.redo).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it('Ctrl+Shift+Z redoes once', () => {
    const { handled, store } = setup(press('Z', 'KeyZ', { ctrl: true, shift: true }));
    expect(handled).toBe(true);
    expect(store.redo).toHaveBeenCalledTimes(1);
    expect(store.undo).not.toHaveBeenCalled();
  });

  it('leaves text fields their own undo', () => {
    const { handled, store, preventDefault } = setup(press('z', 'KeyZ', { ctrl: true }), {
      tagName: 'INPUT',
    });
    expect(handled).toBe(false);
    expect(store.undo).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('ignores other keys', () => {
    const { handled, store, preventDefault } = setup(press('`', 'Backquote', { ctrl: true }));
    expect(handled).toBe(false);
    expect(store.undo).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
