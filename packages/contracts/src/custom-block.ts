import { z } from 'zod';
import { CellSchema, CustomBlockVersionNumber, PortKey, PortRef, PortType } from './cell-schema.js';
import { CustomBlockId } from './ids.js';
import { maxCustomBlockPorts, maxCustomBlockVersions, maxNameLength } from './limits.js';

/**
 * A typed input of a custom block. Its value feeds the `targets`: input ports of nodes inside
 * the block's body, which have no edge of their own.
 */
export const CustomBlockInput = z
  .object({ key: PortKey, type: PortType, targets: z.array(PortRef).min(1) })
  .strict();
export type CustomBlockInput = z.infer<typeof CustomBlockInput>;

/** A typed output of a custom block: what the `source` output port inside its body gives. */
export const CustomBlockOutput = z
  .object({ key: PortKey, type: PortType, source: PortRef })
  .strict();
export type CustomBlockOutput = z.infer<typeof CustomBlockOutput>;

const uniqueKeys = (ports: readonly { readonly key: string }[]): boolean =>
  new Set(ports.map((port) => port.key)).size === ports.length;

/**
 * One saved version of a custom block: its body (a subgraph) and the typed inputs and outputs
 * that connect it to the schema using it. Versions never change once saved.
 */
export const CustomBlockVersion = z
  .object({
    version: CustomBlockVersionNumber,
    inputs: z.array(CustomBlockInput).max(maxCustomBlockPorts),
    outputs: z.array(CustomBlockOutput).min(1).max(maxCustomBlockPorts),
    body: CellSchema,
  })
  .strict()
  .refine((version) => uniqueKeys(version.inputs), {
    message: 'Input keys must be unique',
    path: ['inputs'],
  })
  .refine((version) => uniqueKeys(version.outputs), {
    message: 'Output keys must be unique',
    path: ['outputs'],
  });
export type CustomBlockVersion = z.infer<typeof CustomBlockVersion>;

/**
 * A saved, reusable subgraph. Editing it adds a version; cells keep the version they use until
 * they are upgraded. `versions` holds every version, oldest first, numbered 1, 2, 3…
 */
export const CustomBlock = z
  .object({
    id: CustomBlockId,
    name: z.string().min(1).max(maxNameLength),
    versions: z.array(CustomBlockVersion).min(1).max(maxCustomBlockVersions),
  })
  .strict()
  .refine((block) => block.versions.every((entry, index) => entry.version === index + 1), {
    message: 'Versions must be numbered 1, 2, 3… in order',
    path: ['versions'],
  });
export type CustomBlock = z.infer<typeof CustomBlock>;

/** The version a customBlock node uses (absent: version 1). */
export const versionOfNode = (config: { readonly version?: number | undefined }): number =>
  config.version ?? 1;

/** The saved version `version` of block `blockId`, if the library has it. */
export const findBlockVersion = (
  blocks: readonly CustomBlock[],
  blockId: string,
  version: number,
): CustomBlockVersion | undefined =>
  blocks.find((block) => block.id === blockId)?.versions.find((entry) => entry.version === version);
