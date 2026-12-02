/**
 * A release host for the updater's tests: it answers the addresses the client
 * asks as GitHub does, a 404 for what is not published, a 304 for an
 * `If-None-Match` that still holds, and counts what it was asked.
 */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { packTar, type TarEntry } from '../../../shared/tar';
import {
  BUILD_PACKAGE,
  buildUrl,
  manifestUrl,
  pictureUrl,
  PICTURES_FILE,
  type Pictures,
  type UpdateChannel,
  type UpdateManifest
} from '../../../shared/update';

export const sha256 = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

export interface Published {
  channel: UpdateChannel;
  commit: string;
  shell?: number;
  /** The build's own list of pictures. */
  pictures?: Pictures;
  /** Signed with another key than the one the client holds. */
  wrongKey?: boolean;
  /** The build's bytes are not the ones the manifest names. */
  altered?: boolean;
  /** The archive lacks the file that makes its `.js` files modules. */
  noPackage?: boolean;
  builtAt?: string;
  hosts?: UpdateManifest['hosts'];
  notes?: UpdateManifest['notes'];
}

export class ChannelFake {
  readonly publicKey: string;
  readonly asked: string[] = [];
  private readonly key: KeyObject;
  private readonly other = generateKeyPairSync('ed25519').privateKey;
  private readonly served = new Map<string, { bytes: Uint8Array; etag: string }>();

  constructor() {
    const pair = generateKeyPairSync('ed25519');
    this.key = pair.privateKey;
    this.publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  }

  /** How many times an address was asked. */
  count(url: string): number {
    return this.asked.filter((each) => each === url).length;
  }

  serve(url: string, bytes: Uint8Array): void {
    this.served.set(url, { bytes, etag: `"${sha256(bytes).slice(0, 16)}"` });
  }

  /** Puts a build and its signed manifest on a channel, replacing what was there. */
  publish(published: Published): UpdateManifest {
    const entries: TarEntry[] = [
      ...(published.noPackage
        ? []
        : [{ path: BUILD_PACKAGE, bytes: Buffer.from('{"type":"module"}') }]),
      { path: 'out/main/index.js', bytes: Buffer.from(`// ${published.commit}`) },
      {
        path: `out/renderer/${PICTURES_FILE}`,
        bytes: Buffer.from(JSON.stringify(published.pictures ?? {}))
      },
      { path: 'resources/config/default.yaml', bytes: Buffer.from('updates:\n') }
    ];
    const build = gzipSync(packTar(entries));
    const manifest: UpdateManifest = {
      format: 1,
      channel: published.channel,
      commit: published.commit,
      version: '0.12.0',
      builtAt: published.builtAt ?? '2026-12-01T22:00:00.000Z',
      shell: published.shell ?? 1,
      hosts: published.hosts ?? ['electron', 'web'],
      tag: published.channel === 'commit' ? 'commit' : 'v0.12.0',
      size: build.length,
      sha256: sha256(build),
      notes: published.notes ?? [
        { commit: published.commit, title: 'A change', paragraphs: ['What it does now.'] }
      ]
    };
    const signed = JSON.stringify(manifest);
    const signature = sign(null, Buffer.from(signed), published.wrongKey ? this.other : this.key);
    this.serve(
      manifestUrl(published.channel),
      Buffer.from(JSON.stringify({ signed, signature: signature.toString('base64') }))
    );
    if (published.altered) build[build.length - 1]! ^= 0xff;
    this.serve(buildUrl(manifest), build);
    return manifest;
  }

  /** Puts one picture of a commit where the client fetches it. */
  picture(commit: string, at: string, bytes: Uint8Array): void {
    this.serve(pictureUrl(commit, at), bytes);
  }

  readonly fetch: typeof fetch = (input, init) => {
    const url = String(input);
    this.asked.push(url);
    const found = this.served.get(url);
    if (found === undefined) return Promise.resolve(new Response(null, { status: 404 }));
    const match = new Headers(init?.headers).get('if-none-match');
    if (match === found.etag) return Promise.resolve(new Response(null, { status: 304 }));
    return Promise.resolve(
      new Response(Buffer.from(found.bytes), { status: 200, headers: { etag: found.etag } })
    );
  };
}
