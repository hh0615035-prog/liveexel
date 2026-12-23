import { describe, expect, it } from 'vitest';
import {
  DATA_FONT_SIZES,
  DATA_FONTS,
  DEFAULT_PREFERENCES,
  DENSITIES,
  pick,
  preferenceAttributes,
} from './preferences.js';
import { isTerminalShortcut } from './shell/shortcuts.js';
import { routeOf } from './routes.js';

describe('preferences', () => {
  it('defaults to a monospace 13 px data font, comfortable density, English and auto animations', () => {
    expect(DEFAULT_PREFERENCES).toEqual({
      locale: 'en',
      density: 'comfortable',
      dataFont: 'mono',
      dataFontSize: 13,
      animations: 'auto',
    });
  });

  it('has three density presets and offers the default data font size', () => {
    expect(DENSITIES).toEqual(['compact', 'comfortable', 'spacious']);
    expect(DATA_FONTS).toContain(DEFAULT_PREFERENCES.dataFont);
    expect(DATA_FONT_SIZES).toContain(DEFAULT_PREFERENCES.dataFontSize);
  });

  it('turns preferences into data attributes for the CSS', () => {
    expect(
      preferenceAttributes({
        locale: 'ru',
        density: 'compact',
        dataFont: 'sans',
        dataFontSize: 15,
        animations: 'off',
      }),
    ).toEqual({
      'data-density': 'compact',
      'data-font-data': 'sans',
      'data-font-data-size': '15',
    });
  });

  it('accepts only listed option values from a <select>', () => {
    expect(pick(DENSITIES, 'spacious')).toBe('spacious');
    expect(pick(DENSITIES, 'huge')).toBeUndefined();
    expect(pick(DATA_FONT_SIZES, '14')).toBe(14);
    expect(pick(DATA_FONT_SIZES, '14.0')).toBeUndefined();
    expect(pick(DATA_FONT_SIZES, '99')).toBeUndefined();
  });
});

describe('routeOf', () => {
  it.each([
    ['/design', 'design'],
    ['/design/', 'design'],
    ['/', 'workbook'],
    ['', 'workbook'],
    ['/designer', 'workbook'],
    ['/design/x', 'workbook'],
    ['/unknown', 'workbook'],
  ])('%s → %s', (path, route) => {
    expect(routeOf(path)).toBe(route);
  });
});

describe('isTerminalShortcut', () => {
  const press = (
    key: string,
    modifiers: Partial<Record<'ctrl' | 'meta' | 'alt' | 'shift', boolean>>,
  ) => ({
    key,
    ctrlKey: modifiers.ctrl ?? false,
    metaKey: modifiers.meta ?? false,
    altKey: modifiers.alt ?? false,
    shiftKey: modifiers.shift ?? false,
  });

  it.each([
    ['Ctrl+`', press('`', { ctrl: true }), true],
    ['Cmd+`', press('`', { meta: true }), true],
    ['` alone', press('`', {}), false],
    ['Ctrl+Alt+`', press('`', { ctrl: true, alt: true }), false],
    ['Ctrl+Shift+`', press('`', { ctrl: true, shift: true }), false],
    ['Ctrl+j', press('j', { ctrl: true }), false],
  ])('%s', (_name, event, expected) => {
    expect(isTerminalShortcut(event)).toBe(expected);
  });
});
