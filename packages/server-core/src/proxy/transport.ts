// One HTTPS GET to an address the proxy already resolved and checked. The connection goes to
// that IP (never resolved again, so a DNS answer cannot change between the check and the
// connection); the certificate is still checked against the URL's host name. No cookies, no
// connection reuse, no compression, nothing but GET, and the body is read only up to a limit.
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { ProxyErrorCode } from '@livetables/contracts';
import { hostnameOf, portOf } from './url-guard.js';

export interface TransportRequest {
  readonly url: URL;
  /** The checked IP address to connect to. */
  readonly address: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly connectTimeoutMs: number;
  /** Aborts the request (the proxy's total timeout). */
  readonly signal: AbortSignal;
  readonly maxBytes: number;
}

export interface TransportResponse {
  readonly status: number;
  /** The Location header of a redirect, if any. */
  readonly location?: string;
  readonly contentType?: string;
  /** Empty for a redirect: its body is never read. */
  readonly body: Uint8Array;
}

export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

/** A failed request, by the code the proxy reports. */
export class TransportError extends Error {
  constructor(readonly code: ProxyErrorCode) {
    super(code);
    this.name = 'TransportError';
  }
}

const isRedirect = (status: number): boolean =>
  status === 301 || status === 302 || status === 303 || status === 307 || status === 308;

const firstHeader = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/** Reads a response body, failing with RESPONSE_TOO_LARGE past maxBytes. */
export const readLimitedBody = (response: IncomingMessage, maxBytes: number): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    let done = false;
    const finish = (error: TransportError | null, body?: Uint8Array): void => {
      if (done) return;
      done = true;
      if (error === null && body !== undefined) resolve(body);
      else reject(error ?? new TransportError('CONNECTION_FAILED'));
    };
    const tooLarge = (): void => {
      finish(new TransportError('RESPONSE_TOO_LARGE'));
      response.destroy();
    };
    const declared = Number(response.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      tooLarge();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) tooLarge();
      else chunks.push(chunk);
    });
    response.on('end', () => finish(null, new Uint8Array(Buffer.concat(chunks))));
    response.on('error', () => finish(new TransportError('CONNECTION_FAILED')));
    response.on('aborted', () => finish(new TransportError('CONNECTION_FAILED')));
    response.on('close', () => finish(new TransportError('CONNECTION_FAILED')));
  });

/** The real transport: node:https to the given address. */
export const httpsTransport: Transport = ({
  url,
  address,
  headers,
  connectTimeoutMs,
  signal,
  maxBytes,
}) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new TransportError('TIMEOUT'));
      return;
    }
    const hostname = hostnameOf(url);
    let settled = false;
    const fail = (code: ProxyErrorCode): void => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new TransportError(code));
    };

    const req = httpsRequest({
      host: address,
      port: portOf(url),
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      // A host name goes into SNI and the certificate check; an IP literal is checked as an IP.
      ...(isIP(hostname) === 0 ? { servername: hostname } : {}),
      headers: {
        accept: 'application/json, text/csv, text/plain;q=0.9',
        ...headers,
        host: url.host,
        'accept-encoding': 'identity',
        connection: 'close',
      },
      agent: false,
      maxHeaderSize: 16 * 1024,
    });

    const connectTimer = setTimeout(() => fail('CONNECT_TIMEOUT'), connectTimeoutMs);
    const onAbort = (): void => fail('TIMEOUT');
    signal.addEventListener('abort', onAbort, { once: true });
    const cleanUp = (): void => {
      clearTimeout(connectTimer);
      signal.removeEventListener('abort', onAbort);
    };

    req.on('socket', (socket) => {
      socket.once('secureConnect', () => clearTimeout(connectTimer));
    });
    req.on('error', (error) => {
      cleanUp();
      if (error instanceof TransportError) fail(error.code);
      else fail('CONNECTION_FAILED');
    });
    req.on('response', (response) => {
      clearTimeout(connectTimer);
      const status = response.statusCode ?? 0;
      const location = firstHeader(response.headers.location);
      const contentType = firstHeader(response.headers['content-type']);
      if (isRedirect(status)) {
        response.destroy();
        cleanUp();
        if (settled) return;
        settled = true;
        resolve({
          status,
          ...(location === undefined ? {} : { location }),
          body: new Uint8Array(),
        });
        return;
      }
      readLimitedBody(response, maxBytes).then(
        (body) => {
          cleanUp();
          if (settled) return;
          settled = true;
          resolve({
            status,
            ...(contentType === undefined ? {} : { contentType }),
            body,
          });
        },
        (error: unknown) => {
          cleanUp();
          fail(error instanceof TransportError ? error.code : 'CONNECTION_FAILED');
        },
      );
    });
    req.end();
  });
