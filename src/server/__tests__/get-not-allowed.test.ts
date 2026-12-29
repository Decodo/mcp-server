import type { Server } from 'node:http';
import { OAUTH_BACKEND, oauthConfigFromEnv } from '../../oauth';
import { AI_PATH, CLAUDE_PATH, MCP_PATH } from '../../oauth/config';
import { createApp } from '../app';

const PUBLIC_URL = 'https://mcp.decodo.com';

describe('GET on the MCP endpoints', () => {
  let server: Server;
  let origin: string;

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
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  describe.each([MCP_PATH, CLAUDE_PATH, AI_PATH])('%s', path => {
    it.each([
      ['without authorization', {}],
      ['with authorization', { Authorization: 'Bearer dummy' }],
    ])('answers 405 with Allow: POST %s', async (_case, headers) => {
      const response = await fetch(`${origin}${path}`, {
        headers: { Accept: 'text/event-stream', ...headers },
      });

      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    });
  });

  it('leaves the health route at 200', async () => {
    const response = await fetch(`${origin}/healthz`);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });
});
