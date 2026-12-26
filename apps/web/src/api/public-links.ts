// The API's public link routes (apps/api/src/public-links/routes.ts, P40), typed by the
// contracts schemas. Two halves: the signed-in app lists, creates and revokes a workbook's links
// (creating is the only answer that carries a link: the caller shows it once and keeps it
// nowhere), and the public view page reads a link's view and reports it, through a client that
// sends no cookie.
import {
  AbuseReportReceipt,
  CreatedPublicLink,
  PublicLinkList,
  PublicView,
  RevokedPublicLink,
  publicViewPath,
  type AbuseReportRequest,
  type CreatePublicLinkRequest,
  type IdempotencyKey,
  type PublicLinkId,
  type PublicLinkToken,
  type WorkbookId,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface PublicLinksApi {
  /** The workbook's links that are not revoked, newest first: never their tokens. */
  readonly list: (workbookId: WorkbookId) => Promise<ApiResult<PublicLinkList>>;
  /**
   * A new link (admins only). A retry of the same create sends the same `key`; the server then
   * refuses to show the link again (CONFLICT `errors.publicLink.shownOnce`).
   */
  readonly create: (
    workbookId: WorkbookId,
    request: CreatePublicLinkRequest,
    key: IdempotencyKey,
  ) => Promise<ApiResult<CreatedPublicLink>>;
  readonly revoke: (
    workbookId: WorkbookId,
    id: PublicLinkId,
  ) => Promise<ApiResult<RevokedPublicLink>>;
}

const linksPath = (workbookId: WorkbookId) =>
  `/workbooks/${encodeURIComponent(workbookId)}/public-links`;

export const publicLinksApi = (client: ApiClient): PublicLinksApi => ({
  list: (workbookId) => client.get(linksPath(workbookId), PublicLinkList),
  create: (workbookId, request, key) =>
    client.mutate('POST', linksPath(workbookId), CreatedPublicLink, {
      body: request,
      idempotencyKey: key,
    }),
  revoke: (workbookId, id) =>
    client.mutate(
      'DELETE',
      `${linksPath(workbookId)}/${encodeURIComponent(id)}`,
      RevokedPublicLink,
    ),
});

/** What a public view page asks the API; its client must send no cookie. */
export interface PublicViewApi {
  /** The link's values and styles; NOT_FOUND `errors.publicLink.notFound` when it stopped working. */
  readonly view: (token: PublicLinkToken) => Promise<ApiResult<PublicView>>;
  /** Reports the link; the same visitor counts once. */
  readonly report: (
    token: PublicLinkToken,
    report: AbuseReportRequest,
  ) => Promise<ApiResult<AbuseReportReceipt>>;
}

export const publicViewApi = (client: ApiClient): PublicViewApi => ({
  view: (token) => client.get(publicViewPath(token), PublicView),
  report: (token, report) =>
    client.mutate('POST', `${publicViewPath(token)}/reports`, AbuseReportReceipt, {
      body: report,
    }),
});
