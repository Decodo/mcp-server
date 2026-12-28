import { credentialFingerprint } from '../auth';
import type { AuthCredential } from '../auth';
import { TtlStore } from '../oauth/ttl-store';

const REMEMBER_MS = 5 * 60 * 1000;
const MAX_REMEMBERED = 10_000;

export class RevokedCredentials {
  private readonly rejected = new TtlStore<true>(REMEMBER_MS, Date.now, MAX_REMEMBERED);

  add(credential: AuthCredential): void {
    this.rejected.set(credentialFingerprint(credential), true);
  }

  has(credential: AuthCredential): boolean {
    return this.rejected.get(credentialFingerprint(credential)) === true;
  }

  remove(credential: AuthCredential): void {
    this.rejected.delete(credentialFingerprint(credential));
  }
}
