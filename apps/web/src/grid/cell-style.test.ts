import type { CellStyle } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { cellCssOf } from './cell-style.js';

describe('cellCssOf', () => {
  it('adds nothing for a cell without a style layer', () => {
    expect(cellCssOf(undefined)).toEqual({ classNames: [], style: {} });
    expect(cellCssOf({})).toEqual({ classNames: [], style: {} });
  });

  it('puts fill, text color and text styles inline', () => {
    expect(
      cellCssOf({
        backgroundColor: '#FFF3BF',
        textColor: '#1A1A1A',
        bold: true,
        italic: true,
        underline: true,
        align: 'center',
      }).style,
    ).toEqual({
      backgroundColor: '#FFF3BF',
      color: '#1A1A1A',
      fontWeight: 700,
      fontStyle: 'italic',
      textDecoration: 'underline',
      justifyContent: 'center',
    });
    expect(cellCssOf({ bold: false, align: 'right' }).style).toEqual({
      justifyContent: 'flex-end',
    });
  });

  it('turns border, corners and font into classes', () => {
    expect(cellCssOf({ border: 'thick', radius: 'small', font: 'serif' }).classNames).toEqual([
      'grid__cell--border-thick',
      'grid__cell--radius-small',
      'grid__cell--font-serif',
    ]);
  });

  it('never puts a color that is not "#RRGGBB" into CSS', () => {
    const unchecked = {
      backgroundColor: 'red; background-image: url(x)',
      textColor: 'url(x)',
    } as unknown as CellStyle;
    expect(cellCssOf(unchecked).style).toEqual({});
  });
});
