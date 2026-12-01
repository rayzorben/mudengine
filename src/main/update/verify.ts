/**
 * What makes a download a build: `update.json` signed by the project's key,
 * and the build's bytes hashing to what that manifest says. The client holds
 * realm passwords, so a build is never run on the connection's word alone.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';

import { asSignedManifest, asUpdateManifest, type UpdateManifest } from '../../shared/update';

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The manifest inside `update.json`'s text, or null when it is unsigned, altered or malformed. */
export function readSignedManifest(text: string, publicKeyPem: string): UpdateManifest | null {
  try {
    const envelope = asSignedManifest(JSON.parse(text));
    if (envelope === null) return null;
    const signed = verify(
      null,
      Buffer.from(envelope.signed, 'utf8'),
      createPublicKey(publicKeyPem),
      Buffer.from(envelope.signature, 'base64')
    );
    return signed ? asUpdateManifest(JSON.parse(envelope.signed)) : null;
  } catch {
    // Not JSON, or a signature that is not one: the same answer as a wrong signature.
    return null;
  }
}
