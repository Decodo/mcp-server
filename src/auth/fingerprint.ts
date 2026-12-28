import { createHash } from 'node:crypto';
import type { AuthCredential } from './types';

export const credentialFingerprint = ({ type, value }: AuthCredential): string =>
  createHash('sha256').update(`${type}:${value}`).digest('hex');
