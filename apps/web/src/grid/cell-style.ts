// A cell's style layer as CSS: colors and text styles inline (colors only when they are valid
// "#RRGGBB" values), border, corner radius and font as classes that use the design tokens.
import { HexColor, type CellStyle } from '@livetables/contracts';
import type { CSSProperties } from 'react';

export interface CellCss {
  readonly classNames: readonly string[];
  readonly style: CSSProperties;
}

const JUSTIFY: Readonly<Record<NonNullable<CellStyle['align']>, CSSProperties['justifyContent']>> =
  { left: 'flex-start', center: 'center', right: 'flex-end' };

const color = (value: string | undefined): string | undefined =>
  value !== undefined && HexColor.safeParse(value).success ? value : undefined;

/** The CSS of a style layer; an absent layer adds nothing. */
export const cellCssOf = (style: CellStyle | undefined): CellCss => {
  if (style === undefined) return { classNames: [], style: {} };
  const css: CSSProperties = {};
  const background = color(style.backgroundColor);
  const text = color(style.textColor);
  if (background !== undefined) css.backgroundColor = background;
  if (text !== undefined) css.color = text;
  if (style.bold === true) css.fontWeight = 700;
  if (style.italic === true) css.fontStyle = 'italic';
  if (style.underline === true) css.textDecoration = 'underline';
  if (style.align !== undefined) css.justifyContent = JUSTIFY[style.align];
  const classNames = [
    style.border === undefined ? '' : `grid__cell--border-${style.border}`,
    style.radius === undefined ? '' : `grid__cell--radius-${style.radius}`,
    style.font === undefined ? '' : `grid__cell--font-${style.font}`,
  ].filter((name) => name !== '');
  return { classNames, style: css };
};
