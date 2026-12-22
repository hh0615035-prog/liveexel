import { z } from 'zod';
import { CellId, NodeId } from './ids.js';
import { CellStyle } from './style.js';
import { CellValue } from './values.js';

/**
 * Fields every effect has. Effects are applied in a final deterministic phase; conflicts on the
 * same target resolve by higher `priority` first, then by lower `sourceNodeId`.
 */
const effectBase = {
  target: CellId,
  priority: z.int(),
  sourceNodeId: NodeId,
};

/** Writes to the target cell's style layer. Never changes its value. */
export const SetStyleEffect = z
  .object({ ...effectBase, kind: z.literal('setStyle'), style: CellStyle })
  .strict();

/** Sends a value to the target cell. */
export const SendToCellEffect = z
  .object({ ...effectBase, kind: z.literal('sendToCell'), value: CellValue })
  .strict();

/** A declared side action of a schema. */
export const Effect = z.discriminatedUnion('kind', [SetStyleEffect, SendToCellEffect]);
export type Effect = z.infer<typeof Effect>;
