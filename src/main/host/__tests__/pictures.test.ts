import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { DRAWN_PATH, DrawnPictures } from '../web/pictures';

const dataUrl = (bytes: Buffer, type = 'png'): string =>
  `data:image/${type};base64,${bytes.toString('base64')}`;
const nameOf = (bytes: Buffer, type = 'png'): string =>
  `${createHash('sha1').update(bytes).digest('hex')}.${type}`;

const store = (bytes = 4000, linkChars = 64): DrawnPictures =>
  new DrawnPictures(() => ({ linkChars, bytes }));

describe('pictures a tab loads over HTTP', () => {
  it('sends a picture as an address named by its bytes, and serves those bytes', () => {
    const pictures = store();
    const portrait = randomBytes(300);
    const text = JSON.stringify({
      k: 'reply',
      id: 1,
      r: { picture: dataUrl(portrait), status: { kind: 'drawn' } }
    });
    const linked = JSON.parse(pictures.linked(text)) as { r: { picture: string; status: unknown } };
    expect(linked.r.picture).toBe(`/drawn/${nameOf(portrait)}`);
    expect(linked.r.status).toEqual({ kind: 'drawn' });
    const name = DRAWN_PATH.exec(linked.r.picture)?.[1];
    expect(name).toBe(nameOf(portrait));
    expect(pictures.bytesOf(name!)?.equals(portrait)).toBe(true);
  });

  it('links every picture in one message, each by its own type', () => {
    const pictures = store();
    const [one, two] = [randomBytes(200), randomBytes(201)];
    const text = JSON.stringify({ a: dataUrl(one), b: { picture: dataUrl(two, 'webp') } });
    expect(JSON.parse(pictures.linked(text))).toEqual({
      a: `/drawn/${nameOf(one)}`,
      b: { picture: `/drawn/${nameOf(two, 'webp')}` }
    });
  });

  it('links an idle loop as a picture is linked, by its own type', () => {
    const pictures = store();
    const loop = randomBytes(300);
    const text = JSON.stringify({ loop: `data:video/mp4;base64,${loop.toString('base64')}` });
    const linked = JSON.parse(pictures.linked(text)) as { loop: string };
    expect(linked.loop).toBe(`/drawn/${nameOf(loop, 'mp4')}`);
    expect(pictures.bytesOf(DRAWN_PATH.exec(linked.loop)![1]!)?.equals(loop)).toBe(true);
  });

  it('gives the same picture the same address each time', () => {
    const pictures = store();
    const text = JSON.stringify({ picture: dataUrl(randomBytes(200)) });
    expect(pictures.linked(text)).toBe(pictures.linked(text));
  });

  it('sends a short message, and one with no picture, as it is', () => {
    const pictures = store(4000, 4096);
    const short = JSON.stringify({ picture: dataUrl(randomBytes(30)) });
    expect(pictures.linked(short)).toBe(short);
    const plain = JSON.stringify({ text: 'x'.repeat(8000) });
    expect(pictures.linked(plain)).toBe(plain);
    // The positive control: the same picture in a message long enough is linked.
    const long = JSON.stringify({ picture: dataUrl(randomBytes(30)), pad: 'x'.repeat(8000) });
    expect(pictures.linked(long)).toContain('/drawn/');
  });

  it('leaves console text that quotes a picture as the server printed it', () => {
    const pictures = store();
    const url = dataUrl(randomBytes(200));
    // A quote inside a string is escaped, so it opens no value; nor does a key.
    for (const value of [
      { line: `Someone gossips: "${url}` },
      { line: `${'x'.repeat(100)}\\"${url}` },
      { [url]: 1 }
    ]) {
      const text = JSON.stringify(value);
      expect(pictures.linked(text)).toBe(text);
    }
    // The positive control: the same picture as a value is linked.
    expect(pictures.linked(JSON.stringify({ line: url }))).toContain('/drawn/');
    expect(pictures.linked(JSON.stringify([url]))).toContain('/drawn/');
  });

  it('lets the pictures linked longest ago go past the bytes kept, and keeps one linked again', () => {
    const pictures = store(400);
    const [first, second, third] = [randomBytes(200), randomBytes(200), randomBytes(200)];
    const link = (bytes: Buffer): string => pictures.linked(JSON.stringify({ p: dataUrl(bytes) }));
    link(first);
    link(second);
    link(first);
    link(third);
    expect(pictures.bytesOf(nameOf(first))?.equals(first)).toBe(true);
    expect(pictures.bytesOf(nameOf(second))).toBeNull();
    expect(pictures.bytesOf(nameOf(third))?.equals(third)).toBe(true);
  });

  it('names no path but a hash and a picture type', () => {
    expect(DRAWN_PATH.test('/drawn/../index.html')).toBe(false);
    expect(DRAWN_PATH.test(`/drawn/${'a'.repeat(40)}.svg`)).toBe(false);
    expect(DRAWN_PATH.test(`/drawn/${'a'.repeat(40)}.png`)).toBe(true);
  });
});
