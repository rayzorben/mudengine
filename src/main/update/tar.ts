/**
 * A tar archive of plain files, written and read: the format an update build
 * travels in (`scripts/build-update.mjs` writes it, `main/update/` reads it).
 * Node has gzip and no tar, and the client takes no package for one format it
 * also writes. Only regular files with relative paths; anything else in an
 * archive refuses the whole of it.
 */

export interface TarEntry {
  /** Relative, forward slashes, no `.` or `..` part. */
  path: string;
  bytes: Uint8Array;
}

const BLOCK = 512;
const NAME_BYTES = 100;
const PREFIX_BYTES = 155;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** A path an archive may name: relative, inside the directory it is unpacked to. */
export function safeArchivePath(candidate: string): boolean {
  if (candidate.length === 0 || candidate.startsWith('/') || candidate.includes('\\')) return false;
  // A colon is a drive or, on Windows, a second stream of a file.
  if (candidate.includes(':') || candidate.includes('\0')) return false;
  // Windows drops a trailing dot or space, which makes `..` of `.. ` and one file of two names.
  return candidate.split('/').every((part) => part.length > 0 && !/[. ]$/.test(part));
}

/** Where a long path splits into ustar's prefix and name, or null when it fits neither. */
function splitPath(bytes: Uint8Array): { prefix: Uint8Array; name: Uint8Array } | null {
  if (bytes.length <= NAME_BYTES) return { prefix: new Uint8Array(0), name: bytes };
  for (let at = bytes.length - NAME_BYTES - 1; at <= PREFIX_BYTES && at < bytes.length; at += 1) {
    if (at < 1 || bytes[at] !== 0x2f) continue;
    return { prefix: bytes.subarray(0, at), name: bytes.subarray(at + 1) };
  }
  return null;
}

function writeOctal(header: Uint8Array, at: number, width: number, value: number): void {
  const digits = value.toString(8).padStart(width - 1, '0');
  header.set(encoder.encode(digits), at);
}

function checksumOf(header: Uint8Array): number {
  let sum = 0;
  // The checksum field itself counts as eight spaces.
  for (let at = 0; at < BLOCK; at += 1) sum += at >= 148 && at < 156 ? 0x20 : header[at]!;
  return sum;
}

/** The archive of these files, in the order given. Throws on a path no archive may hold. */
export function packTar(entries: readonly TarEntry[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    if (!safeArchivePath(entry.path)) throw new Error(`tar: ${entry.path} is not a relative path`);
    const split = splitPath(encoder.encode(entry.path));
    if (split === null) throw new Error(`tar: ${entry.path} is too long for a ustar header`);
    const header = new Uint8Array(BLOCK);
    header.set(split.name, 0);
    writeOctal(header, 100, 8, 0o644);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, entry.bytes.length);
    // No time: two builds of one commit are the same bytes.
    writeOctal(header, 136, 12, 0);
    header[156] = 0x30;
    header.set(encoder.encode('ustar\x0000'), 257);
    header.set(split.prefix, 345);
    header.set(encoder.encode(`${checksumOf(header).toString(8).padStart(6, '0')}\0 `), 148);
    blocks.push(header, entry.bytes);
    const over = entry.bytes.length % BLOCK;
    if (over > 0) blocks.push(new Uint8Array(BLOCK - over));
  }
  blocks.push(new Uint8Array(BLOCK * 2));
  const whole = new Uint8Array(blocks.reduce((sum, block) => sum + block.length, 0));
  let at = 0;
  for (const block of blocks) {
    whole.set(block, at);
    at += block.length;
  }
  return whole;
}

function fieldText(header: Uint8Array, at: number, width: number): string | null {
  const field = header.subarray(at, at + width);
  const end = field.indexOf(0);
  try {
    return decoder.decode(end === -1 ? field : field.subarray(0, end));
  } catch {
    return null;
  }
}

function readOctal(header: Uint8Array, at: number, width: number): number | null {
  const text = fieldText(header, at, width)?.trim() ?? null;
  if (text === null || !/^[0-7]+$/.test(text)) return null;
  return Number.parseInt(text, 8);
}

/** The files of an archive, or null when any part of it is not a plain file safely named. */
export function unpackTar(archive: Uint8Array): TarEntry[] | null {
  const entries: TarEntry[] = [];
  const seen = new Set<string>();
  let at = 0;
  while (at + BLOCK <= archive.length) {
    const header = archive.subarray(at, at + BLOCK);
    // The end is two empty blocks; one is enough to stop on.
    if (header.every((byte) => byte === 0)) return entries;
    const size = readOctal(header, 124, 12);
    const stated = readOctal(header, 148, 8);
    if (size === null || stated === null || stated !== checksumOf(header)) return null;
    const type = header[156];
    if (type !== 0x30 && type !== 0) return null;
    const name = fieldText(header, 0, NAME_BYTES);
    const prefix = fieldText(header, 345, PREFIX_BYTES);
    if (name === null || prefix === null) return null;
    const path = prefix.length > 0 ? `${prefix}/${name}` : name;
    // Compared without case: two names apart only by case are one file on Windows and macOS.
    if (!safeArchivePath(path) || seen.has(path.toLowerCase())) return null;
    const start = at + BLOCK;
    if (start + size > archive.length) return null;
    seen.add(path.toLowerCase());
    entries.push({ path, bytes: archive.subarray(start, start + size) });
    at = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  // Ran off the end with no closing block: cut short.
  return null;
}
