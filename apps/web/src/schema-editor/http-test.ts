// The httpGet block form's "Test request": the request the block would make, with the URL's
// placeholders filled from values typed for the test, and the block with a response saved as its
// recorded sample. The secret itself never reaches the browser: only its secretRef goes out.
import type { CellValue, ProxyTestRequest, SchemaNode } from '@livetables/contracts';
import { fillTemplate, placeholdersOf } from '@livetables/engine';

export type HttpGetNode = Extract<SchemaNode, { readonly kind: 'httpGet' }>;

/** The placeholders of the block's URL, each needing a test value. */
export const testPlaceholders = (node: HttpGetNode): readonly string[] =>
  placeholdersOf(node.config.urlTemplate);

/**
 * The request to test: the URL with each placeholder replaced by its test value (URL-encoded, as
 * the engine does), the block's secretRef and headers. Null while the block still needs a secret.
 */
export const testRequestOf = (
  node: HttpGetNode,
  values: Readonly<Record<string, string>>,
): ProxyTestRequest | null => {
  const { config } = node;
  if (config.needsSecret === true) return null;
  return {
    url: fillTemplate(config.urlTemplate, (name) => encodeURIComponent(values[name] ?? '')),
    ...(config.secretRef === undefined ? {} : { secretRef: config.secretRef }),
    ...(config.headers === undefined || config.headers.length === 0
      ? {}
      : { headers: config.headers }),
  };
};

/** The block with `sample` as its recorded response. */
export const withSample = (node: HttpGetNode, sample: CellValue): HttpGetNode => ({
  ...node,
  config: { ...node.config, sample },
});
