import { request } from 'node:http';
import type { Server } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { OAUTH_BACKEND, oauthConfigFromEnv } from '../../oauth';
import { createApp } from '../app';
import { CredentialVerifier } from '../credential-verifier';
import { ScraperAPIBaseServer } from '../sapi-base-server';

const PUBLIC_URL = 'https://mcp.decodo.com';
const RESOURCE_METADATA = `${PUBLIC_URL}/.well-known/oauth-protected-resource`;
const DATA_API_SCRAPE = 'https://data.decodo.com/v1/scrape';
const SCRAPER_API_SCRAPE = 'https://scraper-api.decodo.com/v2/scrape';

const realFetch = global.fetch;
const scrapingApi = jest.fn<Promise<Response>, [string, RequestInit]>();

const apiAnswers = (status: number, body: unknown) =>
  scrapingApi.mockImplementation(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    )
  );

const apiRejectsCredential = () => apiAnswers(401, { status: 'error', message: 'Invalid credentials' });

const apiAcceptsCredential = () =>
  apiAnswers(400, { status: 'error', message: 'Request processing failed' });

const rpc = (method: string, params: object = {}) =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

const INITIALIZE = rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'test', version: '0' },
});

const TOOLS_LIST = rpc('tools/list');

describe('credential check before serving MCP', () => {
  let server: Server;
  let origin: string;

  const post = async ({
    authorization,
    body = INITIALIZE,
    path = '/mcp',
  }: {
    authorization?: string;
    body?: string;
    path?: string;
  }) => {
    const response = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(authorization ? { Authorization: authorization } : {}),
      },
      body,
    });
    const text = await response.text();

    return { status: response.status, challenge: response.headers.get('www-authenticate'), text };
  };

  beforeAll(async () => {
    const app = createApp({
      oauth: oauthConfigFromEnv(
        { PUBLIC_URL, OAUTH_BACKEND: OAUTH_BACKEND.MOCK, OAUTH_STATE_SECRET: 'test-secret' },
        0
      ),
    });

    server = await new Promise(resolve => {
      const listening = app.listen(0, () => resolve(listening));
    });
    origin = `http://localhost:${(server.address() as { port: number }).port}`;

    global.fetch = ((input: string | URL | Request, init?: RequestInit) =>
      String(input).startsWith(origin)
        ? realFetch(input, init)
        : scrapingApi(String(input), init ?? {})) as typeof fetch;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  beforeEach(() => {
    scrapingApi.mockReset();
  });

  describe('a credential the Scraping API rejects', () => {
    beforeEach(() => {
      apiRejectsCredential();
    });

    it('gets 401 invalid_token on initialize and on tools/list', async () => {
      const initialize = await post({ authorization: 'Bearer sk-live-wrong' });
      const toolsList = await post({ authorization: 'Bearer sk-live-wrong', body: TOOLS_LIST });

      for (const response of [initialize, toolsList]) {
        expect(response.status).toBe(401);
        expect(response.challenge).toBe(
          `Bearer error="invalid_token", resource_metadata="${RESOURCE_METADATA}/mcp"`
        );
      }
    });

    it('is checked on the Data API with the same bearer value', async () => {
      await post({ authorization: 'Bearer sk-live-wrong-host' });

      const [url, init] = scrapingApi.mock.calls[0];

      expect(url).toBe(DATA_API_SCRAPE);
      expect(init.headers).toMatchObject({
        Authorization: 'Bearer sk-live-wrong-host',
        'x-integration': 'mcp-hosted',
      });
      expect(JSON.parse(init.body as string)).toEqual({
        target: 'universal',
        url: 'https://does-not-exist.decodo.com',
      });
    });

    it('gets 401 for an unexpanded ${DECODO_AUTH_TOKEN} placeholder', async () => {
      const response = await post({ authorization: 'Bearer ${DECODO_AUTH_TOKEN}' });

      expect(response.status).toBe(401);
      expect(response.challenge).toContain('error="invalid_token"');
      expect(scrapingApi.mock.calls[0][1].headers).toMatchObject({
        Authorization: 'Bearer ${DECODO_AUTH_TOKEN}',
      });
    });

    it('gets 401 for a wrong basic token, checked on the Scraper API', async () => {
      const response = await post({ authorization: 'Basic d3Jvbmc6d3Jvbmc=' });

      expect(response.status).toBe(401);
      expect(response.challenge).toContain('error="invalid_token"');
      expect(scrapingApi.mock.calls[0][0]).toBe(SCRAPER_API_SCRAPE);
      expect(scrapingApi.mock.calls[0][1].headers).toMatchObject({
        Authorization: 'Basic d3Jvbmc6d3Jvbmc=',
      });
    });

    it.each(['/claude', '/ai'])('gets 401 on %s with its own resource metadata', async path => {
      const response = await post({ authorization: `Bearer sk-live-wrong-on${path}`, path });

      expect(response.status).toBe(401);
      expect(response.challenge).toBe(
        `Bearer error="invalid_token", resource_metadata="${RESOURCE_METADATA}${path}"`
      );
    });

    it('is asked about once, not on every request', async () => {
      await post({ authorization: 'Bearer sk-live-wrong-twice' });
      await post({ authorization: 'Bearer sk-live-wrong-twice' });

      expect(scrapingApi).toHaveBeenCalledTimes(1);
    });
  });

  describe('a credential the Scraping API accepts', () => {
    beforeEach(() => {
      apiAcceptsCredential();
    });

    it('is served initialize and tools/list', async () => {
      const initialize = await post({ authorization: 'Bearer sk-live-valid' });
      const toolsList = await post({ authorization: 'Bearer sk-live-valid', body: TOOLS_LIST });

      expect(initialize.status).toBe(200);
      expect(initialize.text).toContain('"serverInfo"');
      expect(toolsList.status).toBe(200);
      expect(toolsList.text).toContain('scrape_as_markdown');
    });

    it('is asked about once, not on every request', async () => {
      await post({ authorization: 'Bearer sk-live-valid-twice' });
      await post({ authorization: 'Bearer sk-live-valid-twice', body: TOOLS_LIST });

      expect(scrapingApi).toHaveBeenCalledTimes(1);
    });

    it('is asked about once when requests arrive together', async () => {
      const check = CredentialVerifier.prototype.isRejected;
      let checks = 0;
      let answerProbe: () => void = () => undefined;
      const bothChecking = new Promise<void>(reached => (answerProbe = reached));
      const isRejected = jest
        .spyOn(CredentialVerifier.prototype, 'isRejected')
        .mockImplementation(function (this: CredentialVerifier, credential) {
          const rejected = check.call(this, credential);
          checks += 1;

          if (checks === 2) {
            answerProbe();
          }

          return rejected;
        });
      scrapingApi.mockImplementation(async () => {
        await bothChecking;

        return new Response('{}', { status: 400 });
      });

      const responses = await Promise.all([
        post({ authorization: 'Bearer sk-live-valid-together' }),
        post({ authorization: 'Bearer sk-live-valid-together' }),
      ]);
      isRejected.mockRestore();

      expect(responses.map(response => response.status)).toEqual([200, 200]);
      expect(scrapingApi).toHaveBeenCalledTimes(1);
    });

    it('is served with a basic token, checked on the Scraper API', async () => {
      const response = await post({ authorization: 'Basic dXNlcjpwYXNz' });

      expect(response.status).toBe(200);
      expect(scrapingApi.mock.calls[0][0]).toBe(SCRAPER_API_SCRAPE);
    });
  });

  describe('a Scraping API that cannot give a verdict', () => {
    it.each([429, 500, 503])('serves the request when the API answers %i', async status => {
      apiAnswers(status, { message: 'Try again later' });

      const response = await post({ authorization: `Bearer sk-live-unknown-${status}` });

      expect(response.status).toBe(200);
      expect(scrapingApi).toHaveBeenCalledTimes(1);
    });

    it('serves the request when the API cannot be reached', async () => {
      scrapingApi.mockRejectedValue(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      );

      const response = await post({ authorization: 'Bearer sk-live-unreachable' });

      expect(response.status).toBe(200);
      expect(scrapingApi).toHaveBeenCalledTimes(1);
    });

    it('serves the request when the API times out', async () => {
      scrapingApi.mockRejectedValue(new DOMException('This operation was aborted', 'AbortError'));

      const response = await post({ authorization: 'Bearer sk-live-slow' });

      expect(response.status).toBe(200);
      expect(scrapingApi).toHaveBeenCalledTimes(1);
    });
  });

  describe('a client that disconnects while its credential is checked', () => {
    let connect: jest.SpyInstance;
    let handleRequest: jest.SpyInstance;

    beforeEach(() => {
      connect = jest.spyOn(ScraperAPIBaseServer.prototype, 'connect');
      handleRequest = jest.spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest');
    });

    afterEach(() => {
      connect.mockRestore();
      handleRequest.mockRestore();
    });

    it('gets no MCP server or transport once the Scraping API answers', async () => {
      let answerProbe: (response: Response) => void = () => undefined;
      const probeStarted = new Promise<void>(started => {
        scrapingApi.mockImplementation(() => {
          started();
          return new Promise<Response>(answer => (answerProbe = answer));
        });
      });
      const connectionClosed = new Promise<void>(closed => {
        server.once('connection', socket => socket.once('close', () => closed()));
      });
      const disconnecting = request(`${origin}/mcp`, {
        method: 'POST',
        agent: false,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: 'Bearer sk-live-gone',
        },
      });
      disconnecting.on('error', () => undefined);
      disconnecting.end(INITIALIZE);

      await probeStarted;
      disconnecting.destroy();
      await connectionClosed;
      answerProbe(
        new Response(JSON.stringify({ status: 'error', message: 'Request processing failed' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      );

      const next = await post({ authorization: 'Bearer sk-live-gone' });

      expect(next.status).toBe(200);
      expect(scrapingApi).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(handleRequest).toHaveBeenCalledTimes(1);
    });
  });

  describe('requests that never reach the Scraping API', () => {
    it('answers a request without a header with the plain OAuth challenge', async () => {
      const response = await post({});

      expect(response.status).toBe(401);
      expect(response.challenge).toBe(`Bearer resource_metadata="${RESOURCE_METADATA}/mcp"`);
      expect(scrapingApi).not.toHaveBeenCalled();
    });

    it('answers a malformed header with invalid_token', async () => {
      const response = await post({ authorization: 'Token abc' });

      expect(response.status).toBe(401);
      expect(response.challenge).toContain('error="invalid_token"');
      expect(scrapingApi).not.toHaveBeenCalled();
    });
  });
});
