import { createHash, randomBytes } from 'node:crypto';
import type { CookieOptions, Response } from 'express';
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  InvalidGrantError,
  InvalidRequestError,
  InvalidTokenError,
  ServerError,
  UnsupportedGrantTypeError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
  OAuthClientInformationFull,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { log } from '../logger';
import type { OAuthBackend } from './backend';
import { MAX_SCOPE_LENGTH } from './clients-store';
import type { ClientsStore } from './clients-store';
import type { Sealer } from './sealer';
import { TtlStore } from './ttl-store';
import { TOKEN_EXCHANGE_ERROR, TokenExchangeError } from './token-exchange';

export const PENDING_COOKIE = 'decodo_oauth_pending';

const PENDING_TTL_MS = 10 * 60 * 1000;

export const CODE_TTL_MS = 10 * 60 * 1000;

export const MAX_STATE_LENGTH = 1024;

export const MAX_CODE_CHALLENGE_LENGTH = 128;

export const MAX_PENDING_COOKIE_LENGTH = 3072;

const MAX_CALLBACK_PARAM_LENGTH = {
  code: 512,
  state: 256,
  error: 64,
  error_description: 512,
} as const;

const SEAL = {
  PENDING: 'pending',
  CODE: 'code',
} as const;

type PendingAuthorization = {
  requestId: string;
  state: string;
  codeVerifier: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  clientState?: string;
};

type IssuedAuthorizationCode = Pick<
  PendingAuthorization,
  'requestId' | 'clientId' | 'redirectUri' | 'codeChallenge' | 'scopes'
> & {
  scraperApiKey: string;
};

export type CallbackQuery = {
  code?: string;
  state?: string;
  error?: string;
  error_description?: string;
};

export const callbackQueryFrom = (query: Record<string, unknown>): CallbackQuery => {
  const picked: CallbackQuery = {};

  for (const [key, max] of Object.entries(MAX_CALLBACK_PARAM_LENGTH) as [
    keyof CallbackQuery,
    number,
  ][]) {
    const value = query[key];

    if (typeof value === 'string' && value.length > 0) {
      picked[key] = value.slice(0, max);
    }
  }

  return picked;
};

export class UnknownAuthorizationRequestError extends Error {
  constructor() {
    super('This sign-in request is unknown or has expired. Start again from your MCP client.');
    this.name = 'UnknownAuthorizationRequestError';
  }
}

const EXCHANGE_ERROR_TO_AUTHORIZATION_ERROR = {
  [TOKEN_EXCHANGE_ERROR.INVALID_GRANT]: 'access_denied',
  [TOKEN_EXCHANGE_ERROR.INVALID_CLIENT]: ServerError.errorCode,
  [TOKEN_EXCHANGE_ERROR.SERVER_ERROR]: ServerError.errorCode,
};

const randomToken = (): string => randomBytes(32).toString('base64url');

const pkceChallenge = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url');

export class DecodoOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: ClientsStore;

  private readonly backend: OAuthBackend;

  private readonly sealer: Sealer;

  private readonly cookieOptions: CookieOptions;

  private readonly onTokenIssued?: (scraperApiKey: string) => void;

  private readonly redeemedCodes = new TtlStore<true>(CODE_TTL_MS);

  constructor({
    clientsStore,
    backend,
    sealer,
    callbackUrl,
    onTokenIssued,
  }: {
    clientsStore: ClientsStore;
    backend: OAuthBackend;
    sealer: Sealer;
    callbackUrl: URL;
    onTokenIssued?: (scraperApiKey: string) => void;
  }) {
    this.clientsStore = clientsStore;
    this.backend = backend;
    this.sealer = sealer;
    this.onTokenIssued = onTokenIssued;
    this.cookieOptions = {
      httpOnly: true,
      secure: callbackUrl.protocol === 'https:',
      sameSite: 'lax',
      path: callbackUrl.pathname,
      maxAge: PENDING_TTL_MS,
    };
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response
  ): Promise<void> {
    if (params.state && params.state.length > MAX_STATE_LENGTH) {
      throw new InvalidRequestError(`state must be at most ${MAX_STATE_LENGTH} characters`);
    }

    if (params.codeChallenge.length > MAX_CODE_CHALLENGE_LENGTH) {
      throw new InvalidRequestError(
        `code_challenge must be at most ${MAX_CODE_CHALLENGE_LENGTH} characters`
      );
    }

    if ((params.scopes ?? []).join(' ').length > MAX_SCOPE_LENGTH) {
      throw new InvalidRequestError(`scope must be at most ${MAX_SCOPE_LENGTH} characters`);
    }

    const pending: PendingAuthorization = {
      requestId: randomToken(),
      state: randomToken(),
      codeVerifier: randomToken(),
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      scopes: params.scopes ?? [],
      clientState: params.state,
    };

    const cookie = this.sealer.seal(SEAL.PENDING, pending, PENDING_TTL_MS);

    if (cookie.length > MAX_PENDING_COOKIE_LENGTH) {
      throw new InvalidRequestError('authorization request is too large');
    }

    const url = await this.backend.authorizationUrl({
      state: pending.state,
      codeChallenge: pkceChallenge(pending.codeVerifier),
    });

    log('info', 'oauth.authorize', { clientId: client.client_id, requestId: pending.requestId });

    res.cookie(PENDING_COOKIE, cookie, this.cookieOptions);
    res.redirect(302, url.href);
  }

  async handleCallback({
    query,
    pendingCookie,
    res,
  }: {
    query: CallbackQuery;
    pendingCookie?: string;
    res: Response;
  }): Promise<string> {
    const pending = pendingCookie
      ? this.sealer.unseal<PendingAuthorization>(SEAL.PENDING, pendingCookie)
      : undefined;

    if (!pending || !query.state || query.state !== pending.state) {
      throw new UnknownAuthorizationRequestError();
    }

    res.clearCookie(PENDING_COOKIE, this.cookieOptions);

    const redirect = new URL(pending.redirectUri);

    if (pending.clientState) {
      redirect.searchParams.set('state', pending.clientState);
    }

    if (query.error || !query.code) {
      const error = query.error || InvalidRequestError.errorCode;
      redirect.searchParams.set('error', error);

      if (query.error_description) {
        redirect.searchParams.set('error_description', query.error_description);
      }

      log('info', 'oauth.callback.denied', { requestId: pending.requestId, error });

      return redirect.href;
    }

    let scraperApiKey: string;

    try {
      scraperApiKey = await this.backend.exchange({
        code: query.code,
        codeVerifier: pending.codeVerifier,
      });
    } catch (error) {
      if (!(error instanceof TokenExchangeError)) {
        throw error;
      }

      log('warn', 'oauth.token_exchange.failed', {
        requestId: pending.requestId,
        code: error.code,
        error: error.message,
      });
      redirect.searchParams.set('error', EXCHANGE_ERROR_TO_AUTHORIZATION_ERROR[error.code]);
      redirect.searchParams.set(
        'error_description',
        'Decodo could not issue a Scraping API key; try connecting again'
      );

      return redirect.href;
    }

    const issued: IssuedAuthorizationCode = {
      requestId: pending.requestId,
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      scopes: pending.scopes,
      scraperApiKey,
    };

    redirect.searchParams.set('code', this.sealer.seal(SEAL.CODE, issued, CODE_TTL_MS));

    log('info', 'oauth.callback.approved', { requestId: pending.requestId });

    return redirect.href;
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    return this.issuedCode(client, authorizationCode).codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string
  ): Promise<OAuthTokens> {
    const issued = this.issuedCode(client, authorizationCode);

    if (redirectUri && redirectUri !== issued.redirectUri) {
      throw new InvalidGrantError('redirect_uri does not match the authorization request');
    }

    if (this.redeemedCodes.get(issued.requestId)) {
      throw new InvalidGrantError('authorization code has already been used');
    }

    this.redeemedCodes.set(issued.requestId, true);

    const { scraperApiKey } = issued;

    log('info', 'oauth.token.issued', { requestId: issued.requestId, clientId: client.client_id });
    this.onTokenIssued?.(scraperApiKey);

    return {
      access_token: scraperApiKey,
      token_type: 'bearer',
      scope: issued.scopes.length > 0 ? issued.scopes.join(' ') : undefined,
    };
  }

  async exchangeRefreshToken(): Promise<OAuthTokens> {
    throw new UnsupportedGrantTypeError(
      'refresh tokens are not issued; reconnect to get a new key'
    );
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    if (!token.trim()) {
      throw new InvalidTokenError('empty access token');
    }

    return { token, clientId: 'unknown', scopes: [] };
  }

  private issuedCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): IssuedAuthorizationCode {
    const issued = this.sealer.unseal<IssuedAuthorizationCode>(SEAL.CODE, authorizationCode);

    if (!issued || issued.clientId !== client.client_id) {
      throw new InvalidGrantError('unknown or expired authorization code');
    }

    return issued;
  }
}
