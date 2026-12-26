import { z } from 'zod';
import { maxIdLength } from './limits.js';

/**
 * Stable IDs are opaque strings. Never parse meaning out of them and never use names as IDs:
 * names are display-only, so renames never break references.
 * Allowed characters cover UUIDs and nanoid-style IDs.
 */
const opaqueId = () =>
  z
    .string()
    .min(1)
    .max(maxIdLength)
    .regex(/^[A-Za-z0-9_-]+$/);

/** A user account. Server-side: who an `Actor` is. */
export const UserId = opaqueId().brand<'UserId'>();
export type UserId = z.infer<typeof UserId>;

export const WorkspaceId = opaqueId().brand<'WorkspaceId'>();
export type WorkspaceId = z.infer<typeof WorkspaceId>;

export const WorkbookId = opaqueId().brand<'WorkbookId'>();
export type WorkbookId = z.infer<typeof WorkbookId>;

export const TableId = opaqueId().brand<'TableId'>();
export type TableId = z.infer<typeof TableId>;

export const ColumnId = opaqueId().brand<'ColumnId'>();
export type ColumnId = z.infer<typeof ColumnId>;

export const RowId = opaqueId().brand<'RowId'>();
export type RowId = z.infer<typeof RowId>;

export const CellId = opaqueId().brand<'CellId'>();
export type CellId = z.infer<typeof CellId>;

export const NodeId = opaqueId().brand<'NodeId'>();
export type NodeId = z.infer<typeof NodeId>;

/** Opaque reference to a server-stored secret. Never the secret itself. */
export const SecretRef = opaqueId().brand<'SecretRef'>();
export type SecretRef = z.infer<typeof SecretRef>;

/** A workspace member (recipient of `notify` blocks). */
export const MemberId = opaqueId().brand<'MemberId'>();
export type MemberId = z.infer<typeof MemberId>;

/** Identifies one API request; echoed in every response envelope and in logs. */
export const RequestId = opaqueId().brand<'RequestId'>();
export type RequestId = z.infer<typeof RequestId>;

/** One workbook change (an Operation), supplied by whoever creates it. */
export const OperationId = opaqueId().brand<'OperationId'>();
export type OperationId = z.infer<typeof OperationId>;

/** An incoming webhook token of a cell (never the token itself, which is stored hashed). */
export const WebhookId = opaqueId().brand<'WebhookId'>();
export type WebhookId = z.infer<typeof WebhookId>;

/** An in-app notification of a member (P38). */
export const NotificationId = opaqueId().brand<'NotificationId'>();
export type NotificationId = z.infer<typeof NotificationId>;

/** An invitation to join a workspace (P39); never its token, which is stored hashed. */
export const InvitationId = opaqueId().brand<'InvitationId'>();
export type InvitationId = z.infer<typeof InvitationId>;

/** A public view link of a workbook or table (P40); never its token, which is stored hashed. */
export const PublicLinkId = opaqueId().brand<'PublicLinkId'>();
export type PublicLinkId = z.infer<typeof PublicLinkId>;

/** A report of abuse sent from a public view page (P40). */
export const AbuseReportId = opaqueId().brand<'AbuseReportId'>();
export type AbuseReportId = z.infer<typeof AbuseReportId>;

/** A draft branch of a workbook (P41): an author's overlay on main, awaiting approval. */
export const BranchId = opaqueId().brand<'BranchId'>();
export type BranchId = z.infer<typeof BranchId>;

/** A named, immutable copy of a workbook's full state (P41). */
export const SnapshotId = opaqueId().brand<'SnapshotId'>();
export type SnapshotId = z.infer<typeof SnapshotId>;

/** A saved custom block (reusable subgraph). */
export const CustomBlockId = opaqueId().brand<'CustomBlockId'>();
export type CustomBlockId = z.infer<typeof CustomBlockId>;

/**
 * Source of fresh opaque ID strings. Injected by the host (UUIDs in production, a counter in
 * tests) so that code using it stays deterministic and free of global randomness.
 */
export type IdGenerator = () => string;

/** Creates a new branded ID of the given kind from an injected generator. */
export const newId = <S extends z.ZodType<string>>(schema: S, generate: IdGenerator): z.output<S> =>
  schema.parse(generate());
