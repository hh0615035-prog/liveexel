import { describe, expect, it } from 'vitest';
import { DATA_FONT_SIZES, DENSITIES, ROW_HEIGHT_PX } from '../preferences.js';
import appCss from '../styles/app.css?raw';
import tokensCss from '../styles/tokens.css?raw';
import { DESIGN_TOKENS, SPACE_STEP_PX, tokensIn } from './tokens.js';

const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = withoutComments(tokensCss);
const app = withoutComments(appCss);

/** The declarations of the first block whose selector is exactly `selector`. */
const blockOf = (css: string, selector: string): string => {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`no block ${selector}`);
  const end = css.indexOf('}', start);
  return css.slice(start, end);
};
/** Custom properties declared in some CSS, with their values. */
const declarations = (css: string): Map<string, string> =>
  new Map(
    [...css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [
      m[1] ?? '',
      (m[2] ?? '').trim(),
    ]),
  );

const root = declarations(blockOf(tokens, ':root'));
const valueOf = (name: string): string => {
  const value = root.get(name);
  if (value === undefined) throw new Error(`${name} is not defined in :root`);
  return value;
};

describe('design tokens', () => {
  it('lists every token tokens.css defines, and defines every listed one in :root', () => {
    const listed = DESIGN_TOKENS.map((token) => token.name).sort();
    expect(
      [...declarations(tokens).keys()].filter((n, i, all) => all.indexOf(n) === i).sort(),
    ).toEqual(listed);
    expect([...root.keys()].sort()).toEqual(listed);
  });

  it('names each token once', () => {
    const names = DESIGN_TOKENS.map((token) => token.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('has the five base colors and four status colors', () => {
    for (const name of ['background', 'surface', 'border', 'text', 'accent']) {
      expect(root.has(`--color-${name}`)).toBe(true);
    }
    expect(tokensIn('status').map((token) => token.name)).toEqual([
      '--color-status-live',
      '--color-status-ok',
      '--color-status-warn',
      '--color-status-error',
    ]);
  });

  it('spaces in 4 px steps', () => {
    const spacing = tokensIn('spacing');
    expect(spacing.length).toBeGreaterThan(0);
    spacing.forEach((token, index) => {
      expect(valueOf(token.name)).toBe(`${String((index + 1) * SPACE_STEP_PX)}px`);
    });
  });

  it('has radii of 4 and 8 px', () => {
    expect(tokensIn('radii').map((token) => valueOf(token.name))).toEqual(['4px', '8px']);
  });

  it('uses system sans for the interface and monospace 13 px for data by default', () => {
    expect(valueOf('--font-ui')).toMatch(/^system-ui,[\s\S]*sans-serif$/);
    expect(valueOf('--font-mono')).toMatch(/^ui-monospace,[\s\S]*monospace$/);
    expect(valueOf('--font-serif')).toMatch(/^ui-serif,[\s\S]*serif$/);
    expect(valueOf('--font-data')).toBe('var(--font-mono)');
    expect(valueOf('--font-data-size')).toBe('13px');
  });

  it('defines every density preset and every data font size the settings offer', () => {
    for (const density of DENSITIES) {
      const preset = declarations(blockOf(tokens, `[data-density='${density}']`));
      expect([...preset.keys()].sort()).toEqual(
        tokensIn('density')
          .map((t) => t.name)
          .sort(),
      );
    }
    // The comfortable preset is also the :root default.
    const comfortable = declarations(blockOf(tokens, "[data-density='comfortable']"));
    for (const [name, value] of comfortable) expect(valueOf(name)).toBe(value);
    for (const size of DATA_FONT_SIZES) {
      const rule = declarations(blockOf(tokens, `[data-font-data-size='${String(size)}']`));
      expect(rule.get('--font-data-size')).toBe(`${String(size)}px`);
    }
    expect(declarations(blockOf(tokens, "[data-font-data='sans']")).get('--font-data')).toBe(
      'var(--font-ui)',
    );
  });

  it('gives the grid the same row height as the --row-height token of each density', () => {
    for (const density of DENSITIES) {
      const preset = declarations(blockOf(tokens, `[data-density='${density}']`));
      expect(preset.get('--row-height')).toBe(`${String(ROW_HEIGHT_PX[density])}px`);
    }
    expect(valueOf('--row-height')).toBe(`${String(ROW_HEIGHT_PX.comfortable)}px`);
  });

  it('turns motion off when the user prefers reduced motion', () => {
    expect(tokens).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{\s*--motion-duration: 0ms;/,
    );
    expect(app).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*transition-duration: 0ms/);
  });

  it('stops the loading spinner when the user prefers reduced motion', () => {
    expect(app).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.state__spinner \{\s*animation: none;/,
    );
  });

  it('shows a visible focus ring', () => {
    expect(blockOf(app, ':focus-visible')).toContain('outline: 2px solid var(--color-focus)');
  });

  it('uses no raw colors outside the tokens', () => {
    expect(app).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });
});

// ---- contrast (WCAG 2.x relative luminance) ------------------------------------------------

const channel = (hex: string, offset: number) => {
  const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => {
  const digits = hex.replace('#', '');
  return 0.2126 * channel(digits, 0) + 0.7152 * channel(digits, 2) + 0.0722 * channel(digits, 4);
};
const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
};

describe('contrast', () => {
  const backgrounds = ['--color-background', '--color-surface', '--color-surface-sunken'];
  const texts = [
    '--color-text',
    '--color-text-muted',
    '--color-accent',
    '--color-status-live',
    '--color-status-ok',
    '--color-status-warn',
    '--color-status-error',
  ];

  it.each(texts.flatMap((text) => backgrounds.map((background) => [text, background])))(
    '%s on %s meets WCAG AA (4.5:1)',
    (text, background) => {
      expect(contrast(valueOf(text), valueOf(background))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('keeps accent text readable on the accent color', () => {
    expect(
      contrast(valueOf('--color-accent-text'), valueOf('--color-accent')),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the focus ring visible against every background (3:1)', () => {
    for (const background of backgrounds) {
      expect(contrast(valueOf('--color-focus'), valueOf(background))).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps every text color the stylesheet sets on a background at AA (4.5:1)', () => {
    const pairs = [...app.matchAll(/([^{}]+)\{([^}]*)\}/g)].flatMap((rule) => {
      const body = rule[2] ?? '';
      const background = /(?:^|[;\s])background(?:-color)?:\s*var\((--color-[a-z-]+)\)/.exec(body);
      const color = /(?:^|[;\s])color:\s*var\((--color-[a-z-]+)\)/.exec(body);
      return background?.[1] === undefined || color?.[1] === undefined
        ? []
        : [[(rule[1] ?? '').trim(), color[1], background[1]] as const];
    });
    expect(pairs.length).toBeGreaterThan(10);
    const failing = pairs.filter(
      ([, color, background]) => contrast(valueOf(color), valueOf(background)) < 4.5,
    );
    expect(failing).toEqual([]);
  });

  it('keeps the faded dependency lines at 3:1 against the canvas (WCAG 1.4.11)', () => {
    /** `hex` drawn at `opacity` over `under`. */
    const blend = (hex: string, under: string, opacity: number): string =>
      `#${[0, 2, 4]
        .map((offset) => {
          const top = Number.parseInt(hex.slice(1 + offset, 3 + offset), 16);
          const bottom = Number.parseInt(under.slice(1 + offset, 3 + offset), 16);
          return Math.round(top * opacity + bottom * (1 - opacity))
            .toString(16)
            .padStart(2, '0');
        })
        .join('')}`;
    for (const selector of ['.flow__arrow', '.flow__trunk']) {
      // The rule of this selector alone, not the shared stroke rule ".flow__arrow, .flow__trunk".
      const own = new RegExp(`\\}\\s*\\${selector} \\{([^}]*)\\}`).exec(app)?.[1] ?? '';
      const opacity = Number(/opacity:\s*([0-9.]+)/.exec(own)?.[1]);
      expect(opacity).toBeGreaterThan(0);
      for (const background of backgrounds) {
        const line = blend(valueOf('--color-accent'), valueOf(background), opacity);
        expect(contrast(line, valueOf(background))).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('computes contrast like WCAG', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });
});
