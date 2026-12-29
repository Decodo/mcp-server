import cors from 'cors';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { credentialFromAuthHeader, credentialFromValue } from '../auth';
import { ScraperApiClient } from '../clients/scraper-api-client';
import { createOAuth } from '../oauth';
import { AI_PATH, CLAUDE_PATH, MCP_PATH } from '../oauth/config';
import type { OAuthConfig } from '../oauth';
import { resolveToolsets } from '../utils';
import { CLAUDE_TOOLS } from './claude-tools';
import { corsOptions } from './cors';
import { CredentialVerifier } from './credential-verifier';
import type { CredentialProbe } from './credential-verifier';
import { RevokedCredentials } from './revoked-credentials';
import { HOSTED_INTEGRATION_HEADER, ScraperAPIHttpServer } from './sapi-http-server';
import {
  buildServerCard,
  SERVER_CARD_CACHE_CONTROL,
  SERVER_CARD_MEDIA_TYPE,
  SERVER_CARD_PATH,
} from './server-card';
import type { FlowSchema } from '@decodo/sdk-ts';
import type { TrustProxy } from './trust-proxy';

type FetchLike = typeof fetch;

const OPENAI_APPS_CHALLENGE_PATH = '/.well-known/openai-apps-challenge';
const OPENAI_APPS_CHALLENGE_TOKEN = 'UtWP_qoN-Pas26V8NjuvYKxIgyuxoOYaYW-yAun9b7A';

const wwwAuthenticate = (resourceMetadataUrl: string, error?: string): string =>
  error
    ? `Bearer error="${error}", resource_metadata="${resourceMetadataUrl}"`
    : `Bearer resource_metadata="${resourceMetadataUrl}"`;

export const createApp = ({
  oauth: oauthConfig,
  trustProxy = false,
  revokedCredentials = new RevokedCredentials(),
  probeCredential = new ScraperApiClient({ integrationHeader: HOSTED_INTEGRATION_HEADER })
    .probeCredential,
  hiddenTools = new Set(),
  schema,
  fetch,
}: {
  oauth: OAuthConfig;
  trustProxy?: TrustProxy;
  revokedCredentials?: RevokedCredentials;
  probeCredential?: CredentialProbe;
  hiddenTools?: ReadonlySet<string>;
  schema?: () => FlowSchema;
  fetch?: FetchLike;
}): express.Express => {
  const app = express();
  const credentialVerifier = new CredentialVerifier(revokedCredentials, probeCredential);
  const oauth = createOAuth(oauthConfig, {
    fetch,
    onTokenIssued: scraperApiKey => {
      const credential = credentialFromValue(scraperApiKey);

      if (credential) {
        revokedCredentials.remove(credential);
      }
    },
  });

  app.set('trust proxy', trustProxy);

  // Registered ahead of the allowlist CORS below: the card is public metadata, readable from any origin.
  const serverCard = JSON.stringify(buildServerCard(oauthConfig.publicUrl));

  app
    .route(SERVER_CARD_PATH)
    .all(
      cors({
        origin: '*',
        methods: ['GET'],
        allowedHeaders: ['Content-Type', 'If-None-Match'],
        exposedHeaders: ['ETag'],
      })
    )
    .get((_req, res) => {
      res.set('Cache-Control', SERVER_CARD_CACHE_CONTROL).type(SERVER_CARD_MEDIA_TYPE).send(serverCard);
    });

  app.use(cors(corsOptions));
  app.use(express.json());

  app.use(oauth.router);

  const serveMcp =
    (
      path: string,
      tools: { hiddenTools?: ReadonlySet<string>; visibleTools?: ReadonlySet<string> }
    ): express.RequestHandler =>
    async (req, res) => {
      const resourceMetadataUrl = oauth.resourceMetadataUrl(path);
      const auth = req.headers.authorization;

      if (!auth) {
        res.set('WWW-Authenticate', wwwAuthenticate(resourceMetadataUrl));
        res.status(401).send('Unauthorized');
        return;
      }

      const credential = credentialFromAuthHeader(auth);

      if (!credential) {
        res.set('WWW-Authenticate', wwwAuthenticate(resourceMetadataUrl, 'invalid_token'));
        res.status(401).send("Valid 'Basic' or 'Bearer' authorization required");
        return;
      }

      const rejected = await credentialVerifier.isRejected(credential);

      if (res.closed) {
        return;
      }

      if (rejected) {
        res.set('WWW-Authenticate', wwwAuthenticate(resourceMetadataUrl, 'invalid_token'));
        res.status(401).send('The Scraping API rejected this credential; sign in again');
        return;
      }

      const toolsets = tools.visibleTools ? [] : resolveToolsets(req.query.toolsets as string);

      const server = new ScraperAPIHttpServer({
        toolsets,
        ...tools,
        auth: credential,
        onAuthenticationError: rejected => revokedCredentials.add(rejected),
        schema: schema?.(),
      });

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: false,
      });

      res.on('close', () => {
        transport.close();
      });

      await server.connect(transport);

      await transport.handleRequest(req, res, req.body);
    };

  for (const path of [MCP_PATH, CLAUDE_PATH, AI_PATH]) {
    app.get(path, (_req, res) => {
      res.set('Allow', 'POST');
      res.status(405).send(`Method Not Allowed, use POST ${path}`);
    });
  }

  app.post(MCP_PATH, serveMcp(MCP_PATH, { hiddenTools }));

  app.post(CLAUDE_PATH, serveMcp(CLAUDE_PATH, { visibleTools: CLAUDE_TOOLS }));

  app.post(AI_PATH, serveMcp(AI_PATH, { visibleTools: CLAUDE_TOOLS }));

  app.get(OPENAI_APPS_CHALLENGE_PATH, (_req, res) => {
    res.status(200).type('text/plain').send(OPENAI_APPS_CHALLENGE_TOKEN);
  });

  app.get('/healthz', (_req, res) => {
    res.status(200).send('ok');
  });

  return app;
};
