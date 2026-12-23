// The catalog of design tokens shown on the /design page. It must list exactly the custom
// properties tokens.css defines (tokens.test.ts checks both directions).
import type { MessageKey, MessageParams } from '../i18n/translate.js';

export type TokenGroup =
  'colors' | 'status' | 'spacing' | 'radii' | 'typography' | 'density' | 'motion';

export interface DesignToken {
  /** The CSS custom property, e.g. `--color-accent`. */
  readonly name: `--${string}`;
  readonly group: TokenGroup;
  /** What the token is for. */
  readonly use: MessageKey;
  readonly useParams?: MessageParams;
}

const SPACE_STEPS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
/** The spacing scale's step, in px. */
export const SPACE_STEP_PX = 4;

export const DESIGN_TOKENS: readonly DesignToken[] = [
  { name: '--color-background', group: 'colors', use: 'token.color.background' },
  { name: '--color-surface', group: 'colors', use: 'token.color.surface' },
  { name: '--color-surface-sunken', group: 'colors', use: 'token.color.surfaceSunken' },
  { name: '--color-border', group: 'colors', use: 'token.color.border' },
  { name: '--color-text', group: 'colors', use: 'token.color.text' },
  { name: '--color-text-muted', group: 'colors', use: 'token.color.textMuted' },
  { name: '--color-accent', group: 'colors', use: 'token.color.accent' },
  { name: '--color-accent-text', group: 'colors', use: 'token.color.accentText' },
  { name: '--color-focus', group: 'colors', use: 'token.color.focus' },
  { name: '--color-overlay', group: 'colors', use: 'token.color.overlay' },
  { name: '--shadow-raised', group: 'colors', use: 'token.shadow.raised' },
  { name: '--color-cell-live', group: 'colors', use: 'token.cell.live' },
  { name: '--color-cell-recompute', group: 'colors', use: 'token.cell.recompute' },

  { name: '--color-status-live', group: 'status', use: 'token.status.live' },
  { name: '--color-status-ok', group: 'status', use: 'token.status.ok' },
  { name: '--color-status-warn', group: 'status', use: 'token.status.warn' },
  { name: '--color-status-error', group: 'status', use: 'token.status.error' },

  ...SPACE_STEPS.map((step): DesignToken => ({
    name: `--space-${String(step)}`,
    group: 'spacing',
    use: 'token.space',
    useParams: { size: step * SPACE_STEP_PX },
  })),

  { name: '--radius-small', group: 'radii', use: 'token.radius.small' },
  { name: '--radius-large', group: 'radii', use: 'token.radius.large' },

  { name: '--font-ui', group: 'typography', use: 'token.font.ui' },
  { name: '--font-ui-size', group: 'typography', use: 'token.font.uiSize' },
  { name: '--font-heading-size', group: 'typography', use: 'token.font.headingSize' },
  { name: '--font-data', group: 'typography', use: 'token.font.data' },
  { name: '--font-data-size', group: 'typography', use: 'token.font.dataSize' },
  { name: '--font-small-size', group: 'typography', use: 'token.font.smallSize' },
  { name: '--font-mono', group: 'typography', use: 'token.font.mono' },
  { name: '--font-serif', group: 'typography', use: 'token.font.serif' },

  { name: '--control-height', group: 'density', use: 'token.density.controlHeight' },
  { name: '--row-height', group: 'density', use: 'token.density.rowHeight' },
  { name: '--gap', group: 'density', use: 'token.density.gap' },

  { name: '--motion-duration', group: 'motion', use: 'token.motion.duration' },
  {
    name: '--motion-recompute-duration',
    group: 'motion',
    use: 'token.motion.recomputeDuration',
  },
];

export const tokensIn = (group: TokenGroup): readonly DesignToken[] =>
  DESIGN_TOKENS.filter((token) => token.group === group);
