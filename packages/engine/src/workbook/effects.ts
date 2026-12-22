// Deterministic resolution of effects that write the same cell property: the higher priority
// wins; a tie goes to the lower node ID (then the lower source cell ID, as node IDs are only
// unique within one schema) and is reported as a warning.
import { CellStyle, type CellId, type CellValue, type Effect } from '@livetables/contracts';
import { compareIds } from '../graph/dependency-graph.js';
import type { EffectConflictWarning, EffectProperty, EffectSource, StyleOutcome } from './types.js';

/** An effect with the cell whose schema declared it. */
export interface SourcedEffect<E extends Effect = Effect> {
  readonly cellId: CellId;
  readonly effect: E;
}

type StyleEffect = Extract<Effect, { kind: 'setStyle' }>;
type ValueEffect = Extract<Effect, { kind: 'sendToCell' }>;

/** Style properties in a fixed order, so resolved styles compare and serialize stably. */
const STYLE_PROPERTIES = CellStyle.keyof().options;

const sourceOf = ({ cellId, effect }: SourcedEffect): EffectSource => ({
  cellId,
  nodeId: effect.sourceNodeId,
  priority: effect.priority,
});

/** Winner first: higher priority, then lower node ID, then lower source cell ID. */
const byRank = (a: SourcedEffect, b: SourcedEffect): number => {
  if (a.effect.priority !== b.effect.priority)
    return a.effect.priority > b.effect.priority ? -1 : 1;
  return compareIds(a.effect.sourceNodeId, b.effect.sourceNodeId) || compareIds(a.cellId, b.cellId);
};

/** The winning candidate, and a warning when others had its priority. */
const pick = <C extends SourcedEffect>(
  property: EffectProperty,
  candidates: readonly C[],
): { readonly winner: C; readonly warning: EffectConflictWarning | undefined } | undefined => {
  const [winner, ...rest] = [...candidates].sort(byRank);
  if (winner === undefined) return undefined;
  const tied = rest.filter((other) => other.effect.priority === winner.effect.priority);
  const warning: EffectConflictWarning | undefined =
    tied.length === 0
      ? undefined
      : {
          code: 'EffectConflict',
          property,
          winner: sourceOf(winner),
          losers: tied.map(sourceOf),
        };
  return { winner, warning };
};

/** The value sendToCell effects write to one cell, if any. */
export const resolveSentValue = (
  effects: readonly SourcedEffect[],
):
  | { readonly value: CellValue; readonly warning: EffectConflictWarning | undefined }
  | undefined => {
  const candidates = effects.filter(
    (sourced): sourced is SourcedEffect<ValueEffect> => sourced.effect.kind === 'sendToCell',
  );
  const picked = pick('value', candidates);
  return picked === undefined
    ? undefined
    : { value: picked.winner.effect.value, warning: picked.warning };
};

const setProperty = <K extends keyof CellStyle>(
  style: CellStyle,
  key: K,
  from: CellStyle,
): void => {
  style[key] = from[key];
};

/** The style layer setStyle effects give one cell, resolved property by property. */
export const resolveStyle = (effects: readonly SourcedEffect[]): StyleOutcome => {
  const candidates = effects.filter(
    (sourced): sourced is SourcedEffect<StyleEffect> => sourced.effect.kind === 'setStyle',
  );
  const style: CellStyle = {};
  const warnings: EffectConflictWarning[] = [];
  for (const property of STYLE_PROPERTIES) {
    const picked = pick(
      property,
      candidates.filter((sourced) => sourced.effect.style[property] !== undefined),
    );
    if (picked === undefined) continue;
    setProperty(style, property, picked.winner.effect.style);
    if (picked.warning !== undefined) warnings.push(picked.warning);
  }
  return { style, warnings };
};
