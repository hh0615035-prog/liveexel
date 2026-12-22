import { z } from 'zod';

/** "#RRGGBB". */
export const HexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

/**
 * The style layer of a cell. Kept apart from the value: styling never changes a value.
 * Every field is optional; a missing field means "default".
 */
export const CellStyle = z
  .object({
    textColor: HexColor.optional(),
    backgroundColor: HexColor.optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    align: z.enum(['left', 'center', 'right']).optional(),
  })
  .strict();
export type CellStyle = z.infer<typeof CellStyle>;
