import { describe, expect, it } from 'vitest';

import { packTar, safeArchivePath, unpackTar } from '../tar';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (data: Uint8Array): string => new TextDecoder().decode(data);

describe('a tar of plain files', () => {
  it('reads back what it wrote, in order', () => {
    // Over the 100 bytes a header's name holds, so it is split at a folder.
    const long = `out/renderer/${'d'.repeat(60)}/${'e'.repeat(60)}/index.js`;
    expect(() => packTar([{ path: `out/${'f'.repeat(120)}.js`, bytes: bytes('x') }])).toThrow(
      'too long'
    );
    const archive = packTar([
      { path: 'out/main/index.js', bytes: bytes('main') },
      { path: 'resources/config/default.yaml', bytes: new Uint8Array(0) },
      { path: long, bytes: bytes('x'.repeat(1300)) }
    ]);
    expect(archive.length % 512).toBe(0);
    const entries = unpackTar(archive);
    expect(entries?.map((entry) => entry.path)).toEqual([
      'out/main/index.js',
      'resources/config/default.yaml',
      long
    ]);
    expect(text(entries![0]!.bytes)).toBe('main');
    expect(entries![1]!.bytes.length).toBe(0);
    expect(text(entries![2]!.bytes)).toBe('x'.repeat(1300));
  });

  it('refuses to write a path that leaves the directory it is unpacked to', () => {
    const unsafe = [
      '../up',
      '/abs',
      'a/../b',
      'a\\b',
      'C:/x',
      '',
      'a//b',
      './a',
      'a/b:c',
      'a/b.',
      'a /b'
    ];
    for (const path of unsafe) {
      expect(safeArchivePath(path), path).toBe(false);
      expect(() => packTar([{ path, bytes: bytes('x') }]), path).toThrow();
    }
    expect(safeArchivePath('out/main/index.js')).toBe(true);
  });

  it('refuses an archive naming such a path', () => {
    const archive = packTar([{ path: 'aa/b', bytes: bytes('x') }]);
    // Positive control: the archive reads as written.
    expect(unpackTar(archive)?.[0]?.path).toBe('aa/b');
    // `aa/b` becomes `../b`, with the header's checksum made to match.
    archive.set(bytes('..'), 0);
    const sum = [...archive.subarray(0, 512)].reduce(
      (total, byte, at) => total + (at >= 148 && at < 156 ? 0x20 : byte),
      0
    );
    archive.set(bytes(`${sum.toString(8).padStart(6, '0')}\0 `), 148);
    expect(unpackTar(archive)).toBeNull();
  });

  it('refuses an archive that is cut short, altered or holds anything but files', () => {
    const archive = packTar([{ path: 'out/a', bytes: bytes('x'.repeat(700)) }]);
    expect(unpackTar(archive)).not.toBeNull();
    expect(unpackTar(archive.subarray(0, 1024))).toBeNull();

    const altered = archive.slice();
    altered[0] = 0x70;
    expect(unpackTar(altered)).toBeNull();

    const link = archive.slice();
    // Type `2` is a symbolic link; the checksum is made to match.
    link[156] = 0x32;
    const sum = [...link.subarray(0, 512)].reduce(
      (total, byte, at) => total + (at >= 148 && at < 156 ? 0x20 : byte),
      0
    );
    link.set(bytes(`${sum.toString(8).padStart(6, '0')}\0 `), 148);
    expect(unpackTar(link)).toBeNull();
  });

  it('refuses the same path twice', () => {
    const once = packTar([{ path: 'out/a', bytes: bytes('1') }]);
    const twice = new Uint8Array(1024 + once.length);
    twice.set(once.subarray(0, 1024), 0);
    twice.set(once, 1024);
    expect(unpackTar(twice)).toBeNull();
  });
});
