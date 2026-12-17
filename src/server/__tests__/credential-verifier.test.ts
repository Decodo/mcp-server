import { AUTH_TYPE } from '../../auth';
import type { AuthCredential } from '../../auth';
import { CREDENTIAL_VERDICT } from '../../clients/scraper-api-client';
import type { CredentialVerdict } from '../../clients/scraper-api-client';
import { CredentialVerifier } from '../credential-verifier';
import { RevokedCredentials } from '../revoked-credentials';

const MINUTE_MS = 60 * 1000;

describe('CredentialVerifier', () => {
  const apiKey: AuthCredential = { type: AUTH_TYPE.API_KEY, value: 'sk-live-key' };

  const setup = (...verdicts: CredentialVerdict[]) => {
    const probe = jest.fn<Promise<CredentialVerdict>, [AuthCredential]>();
    verdicts.forEach(verdict => probe.mockResolvedValueOnce(verdict));
    const revokedCredentials = new RevokedCredentials();

    return {
      probe,
      revokedCredentials,
      verifier: new CredentialVerifier(revokedCredentials, probe),
    };
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('rejects a credential the probe rejects and remembers it as revoked', async () => {
    const { verifier, probe, revokedCredentials } = setup(CREDENTIAL_VERDICT.REJECTED);

    await expect(verifier.isRejected(apiKey)).resolves.toBe(true);
    await expect(verifier.isRejected(apiKey)).resolves.toBe(true);

    expect(revokedCredentials.has(apiKey)).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('does not probe a credential that is already revoked', async () => {
    const { verifier, probe, revokedCredentials } = setup();
    revokedCredentials.add(apiKey);

    await expect(verifier.isRejected(apiKey)).resolves.toBe(true);
    expect(probe).not.toHaveBeenCalled();
  });

  it('probes a revoked credential again once a new sign-in removes it', async () => {
    const { verifier, probe, revokedCredentials } = setup(
      CREDENTIAL_VERDICT.REJECTED,
      CREDENTIAL_VERDICT.ACCEPTED
    );

    await expect(verifier.isRejected(apiKey)).resolves.toBe(true);
    revokedCredentials.remove(apiKey);

    await expect(verifier.isRejected(apiKey)).resolves.toBe(false);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('probes a rejected credential again once it is no longer remembered as revoked', async () => {
    const { verifier, probe } = setup(CREDENTIAL_VERDICT.REJECTED, CREDENTIAL_VERDICT.REJECTED);

    await verifier.isRejected(apiKey);
    jest.advanceTimersByTime(5 * MINUTE_MS);

    await expect(verifier.isRejected(apiKey)).resolves.toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('trusts an accepted credential for five minutes without probing again', async () => {
    const { verifier, probe } = setup(CREDENTIAL_VERDICT.ACCEPTED, CREDENTIAL_VERDICT.REJECTED);

    await expect(verifier.isRejected(apiKey)).resolves.toBe(false);
    jest.advanceTimersByTime(5 * MINUTE_MS - 1);
    await expect(verifier.isRejected(apiKey)).resolves.toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await expect(verifier.isRejected(apiKey)).resolves.toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('rejects an accepted credential as soon as a tool call revokes it', async () => {
    const { verifier, revokedCredentials } = setup(CREDENTIAL_VERDICT.ACCEPTED);

    await expect(verifier.isRejected(apiKey)).resolves.toBe(false);
    revokedCredentials.add(apiKey);

    await expect(verifier.isRejected(apiKey)).resolves.toBe(true);
  });

  it('lets a credential through when the probe gives no verdict and retries a minute later', async () => {
    const { verifier, probe } = setup(CREDENTIAL_VERDICT.INCONCLUSIVE, CREDENTIAL_VERDICT.REJECTED);

    await expect(verifier.isRejected(apiKey)).resolves.toBe(false);
    jest.advanceTimersByTime(MINUTE_MS - 1);
    await expect(verifier.isRejected(apiKey)).resolves.toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await expect(verifier.isRejected(apiKey)).resolves.toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('lets a credential through when the probe itself throws', async () => {
    const { verifier, probe } = setup();
    probe.mockRejectedValueOnce(new Error('boom'));

    await expect(verifier.isRejected(apiKey)).resolves.toBe(false);
  });

  it('shares one probe between concurrent requests for the same credential', async () => {
    const { verifier, probe } = setup();
    let answer: (verdict: CredentialVerdict) => void = () => undefined;
    probe.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));

    const first = verifier.isRejected(apiKey);
    const second = verifier.isRejected(apiKey);
    answer(CREDENTIAL_VERDICT.REJECTED);

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('probes each credential separately, including the same value under another scheme', async () => {
    const { verifier, probe } = setup(
      CREDENTIAL_VERDICT.ACCEPTED,
      CREDENTIAL_VERDICT.REJECTED,
      CREDENTIAL_VERDICT.REJECTED
    );
    const otherKey = { type: AUTH_TYPE.API_KEY, value: 'sk-live-other' };
    const sameValueToken = { type: AUTH_TYPE.TOKEN, value: apiKey.value };

    await expect(verifier.isRejected(apiKey)).resolves.toBe(false);
    await expect(verifier.isRejected(otherKey)).resolves.toBe(true);
    await expect(verifier.isRejected(sameValueToken)).resolves.toBe(true);
    expect(probe).toHaveBeenCalledTimes(3);
  });
});
