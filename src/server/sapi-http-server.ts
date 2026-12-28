import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { FlowSchema } from '@decodo/sdk-ts';
import type { AuthCredential } from '../auth';
import { ScraperApiClient } from '../clients/scraper-api-client';
import type { AuthenticationErrorListener } from '../clients/scraper-api-client';
import { ScraperAPIBaseServer } from './sapi-base-server';
import { TOOLSET } from '../constants';

export const HOSTED_INTEGRATION_HEADER = 'mcp-hosted';

export class ScraperAPIHttpServer extends ScraperAPIBaseServer {
  server: McpServer;

  sapiClient: ScraperApiClient;

  constructor({
    toolsets = [],
    hiddenTools,
    visibleTools,
    auth,
    onAuthenticationError,
    schema,
  }: {
    toolsets: TOOLSET[];
    hiddenTools?: ReadonlySet<string>;
    visibleTools?: ReadonlySet<string>;
    auth: AuthCredential;
    onAuthenticationError?: AuthenticationErrorListener;
    schema?: FlowSchema;
  }) {
    super({
      auth,
      toolsets,
      hiddenTools,
      visibleTools,
      onAuthenticationError,
      integrationHeader: HOSTED_INTEGRATION_HEADER,
      schema,
    });
  }
}
