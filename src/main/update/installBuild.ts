/**
 * A manifest's build brought onto disk: downloaded, checked against the
 * manifest's size and hash, unpacked beside the home, and the pictures it
 * wants that the installed program lacks fetched. The directory takes its
 * name only once all of that is done, so a directory under `builds/` is
 * always a whole build.
 */
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

import { writeWhole } from '../app/writeWhole';
import { unpackTar, type TarEntry } from '../../shared/tar';
import {
  asPictures,
  BUILD_FOLDERS,
  BUILD_PACKAGE,
  buildUrl,
  pictureFileName,
  pictureUrl,
  PICTURES_FILE,
  type Pictures,
  type UpdateManifest
} from '../../shared/update';
import { errorMessage } from '../../shared/values';
import { fetchBytes } from './fetchBytes';
import { BUILD_FACTS, type UpdateLayout } from './updateLayout';
import { sha256Hex } from './verify';

const unzip = promisify(gunzip);

/** `tuning.update`'s share of this. */
export interface InstallLimits {
  requestMs: number;
  downloadMs: number;
  mostBuildBytes: number;
  mostUnpackedBytes: number;
  picturesAtOnce: number;
}

export interface InstallDeps {
  layout: UpdateLayout;
  limits(): InstallLimits;
  /** The installed program's pictures, or null where it has no list of them. */
  installedPictures(): Promise<Pictures | null>;
  /** Ends the install early: the client is quitting. */
  signal?: AbortSignal | undefined;
  fetch?: typeof fetch | undefined;
}

export type Installed = { ok: true } | { ok: false; reason: string };

/** Whether a path is one a build's archive holds. Anything else in it refuses the archive. */
const inBuild = (at: string): boolean =>
  at === BUILD_PACKAGE || BUILD_FOLDERS.some((folder) => at.startsWith(`${folder}/`));
const PICTURES_ENTRY = `out/renderer/${PICTURES_FILE}`;

/** Whether a build's directory is whole on disk. */
export function isInstalled(layout: UpdateLayout, commit: string): boolean {
  return fs.existsSync(path.join(layout.build(commit), BUILD_FACTS));
}

/** The pictures a build names that are neither the installed program's nor fetched already. */
export function picturesToFetch(
  wanted: Pictures,
  installed: Pictures,
  fetched: ReadonlySet<string>
): Array<{ at: string; hash: string }> {
  return Object.entries(wanted)
    .filter(([at, hash]) => installed[at] !== hash && !fetched.has(pictureFileName(at, hash)))
    .map(([at, hash]) => ({ at, hash }));
}

/** The names in a directory; none where it does not exist yet. */
export async function listing(dir: string): Promise<Set<string>> {
  return new Set(
    await fs.promises.readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })
  );
}

async function fetchPictures(
  manifest: UpdateManifest,
  wanted: Pictures,
  deps: InstallDeps
): Promise<string | null> {
  const installed = await deps.installedPictures();
  if (installed === null) return 'the installed program has no list of its pictures';
  const missing = picturesToFetch(wanted, installed, await listing(deps.layout.pictures));
  const limits = deps.limits();
  let next = 0;
  let problem: string | null = null;
  const worker = async (): Promise<void> => {
    while (problem === null && next < missing.length) {
      const { at, hash } = missing[next]!;
      next += 1;
      const got = await fetchBytes(pictureUrl(manifest.commit, at), {
        timeoutMs: limits.requestMs,
        mostBytes: limits.mostBuildBytes,
        signal: deps.signal,
        fetch: deps.fetch
      });
      if (got.kind !== 'bytes') {
        problem = `${at}: ${got.kind === 'failed' ? got.reason : got.kind}`;
      } else if (sha256Hex(got.bytes) !== hash) {
        problem = `${at} is not the picture the build names`;
      } else {
        await writeWhole(path.join(deps.layout.pictures, pictureFileName(at, hash)), got.bytes);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, limits.picturesAtOnce) }, worker));
  return problem;
}

async function unpack(bytes: Uint8Array, mostBytes: number): Promise<TarEntry[] | null> {
  const archive = await unzip(bytes, { maxOutputLength: mostBytes });
  const entries = unpackTar(archive);
  const whole =
    entries?.some((entry) => entry.path === BUILD_PACKAGE) &&
    entries.every((entry) => inBuild(entry.path));
  return whole ? entries : null;
}

export async function installBuild(
  manifest: UpdateManifest,
  deps: InstallDeps
): Promise<Installed> {
  const limits = deps.limits();
  if (manifest.size > limits.mostBuildBytes) {
    return { ok: false, reason: `the build is ${manifest.size} bytes, over the limit` };
  }
  const got = await fetchBytes(buildUrl(manifest), {
    timeoutMs: limits.downloadMs,
    mostBytes: manifest.size,
    signal: deps.signal,
    fetch: deps.fetch
  });
  if (got.kind !== 'bytes') {
    return { ok: false, reason: got.kind === 'failed' ? got.reason : `the build is ${got.kind}` };
  }
  if (got.bytes.length !== manifest.size || sha256Hex(got.bytes) !== manifest.sha256) {
    return { ok: false, reason: 'the download is not the build the channel signed' };
  }

  const dir = deps.layout.build(manifest.commit);
  const partial = `${dir}.partial`;
  try {
    const entries = await unpack(got.bytes, limits.mostUnpackedBytes);
    if (entries === null) return { ok: false, reason: 'the build is not an archive of a build' };
    const list = entries.find((entry) => entry.path === PICTURES_ENTRY);
    const wanted =
      list === undefined
        ? null
        : asPictures(JSON.parse(Buffer.from(list.bytes).toString('utf8')) as unknown);
    if (wanted === null) return { ok: false, reason: 'the build has no list of its pictures' };
    const problem = await fetchPictures(manifest, wanted, deps);
    if (problem !== null) return { ok: false, reason: problem };
    // Nothing is written under `builds/` once the client has begun to quit.
    if (deps.signal?.aborted) return { ok: false, reason: 'the client is quitting' };

    await fs.promises.rm(partial, { recursive: true, force: true });
    for (const entry of entries) {
      const file = path.join(partial, ...entry.path.split('/'));
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, entry.bytes);
    }
    // Last, so a directory that has it has everything.
    await fs.promises.writeFile(path.join(partial, BUILD_FACTS), `${JSON.stringify(manifest)}\n`);
    await fs.promises.rm(dir, { recursive: true, force: true });
    await fs.promises.rename(partial, dir);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  } finally {
    await fs.promises.rm(partial, { recursive: true, force: true });
  }
}
