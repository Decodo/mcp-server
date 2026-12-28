import { credentialFingerprint } from '../auth';
import type { AuthCredential } from '../auth';
import { CREDENTIAL_VERDICT } from '../clients/scraper-api-client';
import type { CredentialVerdict } from '../clients/scraper-api-client';
import { TtlStore } from '../oauth/ttl-store';
import type { RevokedCredentials } from './revoked-credentials';

export type CredentialProbe = (credential: AuthCredential) => Promise<CredentialVerdict>;

const ACCEPTED_TTL_MS = 5 * 60 * 1000;
const INCONCLUSIVE_TTL_MS = 60 * 1000;
const MAX_REMEMBERED = 10_000;

export class CredentialVerifier {
  private readonly notRejected = new TtlStore<true>(ACCEPTED_TTL_MS, Date.now, MAX_REMEMBERED);

  private readonly probing = new Map<string, Promise<boolean>>();

  constructor(
    private readonly revokedCredentials: RevokedCredentials,
    private readonly probe: CredentialProbe
  ) {}

  async isRejected(credential: AuthCredential): Promise<boolean> {
    if (this.revokedCredentials.has(credential)) {
      return true;
    }

    const fingerprint = credentialFingerprint(credential);

    if (this.notRejected.get(fingerprint)) {
      return false;
    }

    let probing = this.probing.get(fingerprint);

    if (!probing) {
      probing = this.probeOnce(credential, fingerprint).finally(() => {
        this.probing.delete(fingerprint);
      });
      this.probing.set(fingerprint, probing);
    }

    return probing;
  }

  private async probeOnce(credential: AuthCredential, fingerprint: string): Promise<boolean> {
    const verdict = await this.probe(credential).catch(() => CREDENTIAL_VERDICT.INCONCLUSIVE);

    if (verdict === CREDENTIAL_VERDICT.REJECTED) {
      this.revokedCredentials.add(credential);
      return true;
    }

    this.notRejected.set(
      fingerprint,
      true,
      verdict === CREDENTIAL_VERDICT.ACCEPTED ? ACCEPTED_TTL_MS : INCONCLUSIVE_TTL_MS
    );

    return false;
  }
}
