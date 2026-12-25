// The real transport against local sockets: timeouts and failures (a TLS handshake that never
// finishes, a refused or dropped connection) and the size-limited body reader.
import { createServer as createHttpServer, get as httpGet, type IncomingMessage } from 'node:http';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  httpsTransport,
  readLimitedBody,
  TransportError,
  type TransportRequest,
} from './transport.js';

const servers: Array<{ close(): void }> = [];
const sockets: Socket[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) server.close();
});

const listen = async (server: Server): Promise<number> => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

const request = (port: number, overrides: Partial<TransportRequest> = {}): TransportRequest => ({
  url: new URL(`https://api.example.com:${port}/v1`),
  address: '127.0.0.1',
  headers: {},
  connectTimeoutMs: 5_000,
  signal: new AbortController().signal,
  maxBytes: 1_000,
  ...overrides,
});

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof TransportError ? error.code : 'other error';
  }
};

describe('httpsTransport', () => {
  it('gives up when the TLS handshake does not finish within the connect timeout', async () => {
    const port = await listen(
      createServer((socket) => {
        sockets.push(socket);
      }),
    );
    expect(await codeOf(httpsTransport(request(port, { connectTimeoutMs: 100 })))).toBe(
      'CONNECT_TIMEOUT',
    );
  });

  it('stops at the total timeout (the abort signal)', async () => {
    const port = await listen(
      createServer((socket) => {
        sockets.push(socket);
      }),
    );
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    expect(await codeOf(httpsTransport(request(port, { signal: controller.signal })))).toBe(
      'TIMEOUT',
    );

    const aborted = new AbortController();
    aborted.abort();
    expect(await codeOf(httpsTransport(request(port, { signal: aborted.signal })))).toBe('TIMEOUT');
  });

  it('reports a dropped or refused connection', async () => {
    const dropping = await listen(createServer((socket) => socket.destroy()));
    expect(await codeOf(httpsTransport(request(dropping)))).toBe('CONNECTION_FAILED');

    const closed = await listen(createServer());
    servers.pop()?.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await codeOf(httpsTransport(request(closed)))).toBe('CONNECTION_FAILED');
  });

  it('refuses a server that does not speak TLS', async () => {
    const port = await listen(
      createServer((socket) => {
        sockets.push(socket);
        socket.end('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{}');
      }),
    );
    expect(await codeOf(httpsTransport(request(port)))).toBe('CONNECTION_FAILED');
  });
});

describe('readLimitedBody', () => {
  const respond = async (
    write: (res: import('node:http').ServerResponse) => void,
  ): Promise<IncomingMessage> => {
    const server = createHttpServer((_req, res) => write(res));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return new Promise((resolve, reject) => {
      httpGet({ host: '127.0.0.1', port, agent: false }, resolve).on('error', reject);
    });
  };

  it('reads a body within the limit', async () => {
    const response = await respond((res) => res.end('{"a":1}'));
    expect(new TextDecoder().decode(await readLimitedBody(response, 100))).toBe('{"a":1}');
  });

  it('refuses a declared Content-Length over the limit without reading it', async () => {
    const response = await respond((res) => {
      res.setHeader('content-length', '5000');
      res.end('x'.repeat(5000));
    });
    expect(await codeOf(readLimitedBody(response, 100))).toBe('RESPONSE_TOO_LARGE');
  });

  it('stops a streamed body as soon as it passes the limit', async () => {
    const response = await respond((res) => {
      res.write('x'.repeat(80));
      res.write('x'.repeat(80));
      res.end();
    });
    expect(await codeOf(readLimitedBody(response, 100))).toBe('RESPONSE_TOO_LARGE');
  });
});
