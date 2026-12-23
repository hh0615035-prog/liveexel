// Display preferences, changed in the settings dialog. They reach the CSS as data attributes on
// the app root, where tokens.css turns them into token values.
import { DEFAULT_LOCALE, type Locale, type MessageKey } from './i18n/translate.js';
import type { AnimationSetting } from './motion.js';

export const DENSITIES = ['compact', 'comfortable', 'spacious'] as const;
export type Density = (typeof DENSITIES)[number];

/**
 * Row height of each density in px: the `--row-height` token in tokens.css, for components that
 * need it as a number (the virtualized grid). A test keeps the two equal.
 */
export const ROW_HEIGHT_PX: Readonly<Record<Density, number>> = {
  compact: 24,
  comfortable: 28,
  spacious: 36,
};

export const DATA_FONTS = ['mono', 'sans'] as const;
export type DataFont = (typeof DATA_FONTS)[number];

/** Data font sizes offered in settings, in px. Each one has a rule in tokens.css. */
export const DATA_FONT_SIZES = [12, 13, 14, 15, 16] as const;
export type DataFontSize = (typeof DATA_FONT_SIZES)[number];

/** Display names of the options (language names read the same in every locale). */
export const LOCALE_LABELS: Readonly<Record<Locale, MessageKey>> = {
  en: 'locale.en',
  ru: 'locale.ru',
  es: 'locale.es',
};
export const DENSITY_LABELS: Readonly<Record<Density, MessageKey>> = {
  compact: 'density.compact',
  comfortable: 'density.comfortable',
  spacious: 'density.spacious',
};
export const DATA_FONT_LABELS: Readonly<Record<DataFont, MessageKey>> = {
  mono: 'dataFont.mono',
  sans: 'dataFont.sans',
};

export interface Preferences {
  readonly locale: Locale;
  readonly density: Density;
  readonly dataFont: DataFont;
  readonly dataFontSize: DataFontSize;
  /** Off turns animations off; auto leaves it to the device (see motion.ts). */
  readonly animations: AnimationSetting;
}

/** Monospace 13 px data, comfortable density, English, animations as the device allows. */
export const DEFAULT_PREFERENCES: Preferences = {
  locale: DEFAULT_LOCALE,
  density: 'comfortable',
  dataFont: 'mono',
  dataFontSize: 13,
  animations: 'auto',
};

/** The option list a `<select>` value belongs to, or undefined for anything else. */
export const pick = <T extends string | number>(
  options: readonly T[],
  value: string,
): T | undefined => options.find((option) => String(option) === value);

/** Data attributes for the app root (and for density samples on the design page). */
export const preferenceAttributes = (preferences: Preferences) => ({
  'data-density': preferences.density,
  'data-font-data': preferences.dataFont,
  'data-font-data-size': String(preferences.dataFontSize),
});
