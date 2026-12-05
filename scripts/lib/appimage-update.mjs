/**
 * electron-builder's `artifactBuildCompleted` hook: writes AppImage update
 * information into the AppImage's `.upd_info` section and makes the `.zsync`
 * file beside it, so AppImageUpdate and AppImageLauncher can update it from
 * the latest GitHub release (the AppImage catalog's check, 2026-12-05).
 * electron-builder writes neither. Any other artifact is left alone. The block
 * map electron-builder embedded no longer matches the runtime's bytes, and
 * nothing reads it: the client updates through its own build download.
 *
 * `zsyncmake` comes from the `zsync` package. Without it a CI build fails and
 * a local one says the AppImage carries no update information.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SECTION = '.upd_info';

/** `owner|repo` from `package.json`'s repository, the one place it is written. */
function githubRepository(projectDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8'));
  const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  const match = /github\.com[/:]([^/]+)\/([^/.]+)/.exec(url ?? '');
  if (match === null) throw new Error(`package.json repository is not a GitHub URL: ${url}`);
  return `${match[1]}|${match[2]}`;
}

/** Offset and size of a named section of a 64-bit little-endian ELF file. */
function sectionOf(fd, name) {
  const header = Buffer.alloc(64);
  fs.readSync(fd, header, 0, 64, 0);
  if (header.readUInt32BE(0) !== 0x7f454c46 || header[4] !== 2 || header[5] !== 1) {
    throw new Error('the AppImage runtime is not a 64-bit little-endian ELF file');
  }
  const shoff = Number(header.readBigUInt64LE(0x28));
  const shentsize = header.readUInt16LE(0x3a);
  const shnum = header.readUInt16LE(0x3c);
  const shstrndx = header.readUInt16LE(0x3e);
  const table = Buffer.alloc(shentsize * shnum);
  fs.readSync(fd, table, 0, table.length, shoff);
  const entry = (index) => ({
    nameAt: table.readUInt32LE(index * shentsize),
    offset: Number(table.readBigUInt64LE(index * shentsize + 0x18)),
    size: Number(table.readBigUInt64LE(index * shentsize + 0x20))
  });
  const strings = entry(shstrndx);
  const names = Buffer.alloc(strings.size);
  fs.readSync(fd, names, 0, names.length, strings.offset);
  for (let index = 0; index < shnum; index++) {
    const section = entry(index);
    const end = names.indexOf(0, section.nameAt);
    if (names.toString('latin1', section.nameAt, end) === name) return section;
  }
  throw new Error(`the AppImage runtime has no ${name} section`);
}

function writeUpdateInformation(file, text) {
  const fd = fs.openSync(file, 'r+');
  try {
    const { offset, size } = sectionOf(fd, SECTION);
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.length >= size) {
      throw new Error(`update information is ${bytes.length} bytes; ${SECTION} holds ${size}`);
    }
    const padded = Buffer.alloc(size);
    bytes.copy(padded);
    fs.writeSync(fd, padded, 0, size, offset);
  } finally {
    fs.closeSync(fd);
  }
}

export default async function artifactBuildCompleted(context) {
  const file = context.file;
  if (typeof file !== 'string' || !file.endsWith('.AppImage')) return;

  // `status` as well as `error`: a zsyncmake missing a shared library is found and exits 127.
  const zsyncmake = spawnSync('zsyncmake', ['-V'], { encoding: 'utf8' });
  if (zsyncmake.error !== undefined || zsyncmake.status !== 0) {
    const why = `zsyncmake does not run here (install zsync), so ${path.basename(file)} carries no update information`;
    if (process.env['CI']) throw new Error(why);
    console.warn(`  • ${why}`);
    return;
  }

  const name = path.basename(file);
  const version = context.packager.appInfo.version;
  if (!name.includes(version)) throw new Error(`${name} does not carry the version ${version}`);
  const pattern = `${name.replace(version, '*')}.zsync`;
  const information = `gh-releases-zsync|${githubRepository(context.packager.info.projectDir)}|latest|${pattern}`;
  writeUpdateInformation(file, information);

  // After the write: the .zsync describes the AppImage's final bytes.
  const made = spawnSync('zsyncmake', ['-u', name, '-o', `${name}.zsync`, name], {
    cwd: path.dirname(file),
    stdio: 'inherit'
  });
  if (made.status !== 0) {
    throw new Error(`zsyncmake failed for ${name} (exit ${made.status ?? made.signal})`);
  }
  console.log(`  • update information  ${information}`);
}
