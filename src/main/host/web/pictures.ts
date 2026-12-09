/**
 * Pictures a browser tab loads over HTTP instead of being sent on its socket.
 * A portrait is about 1.5 MB as a `data:` URL, and seven of them were 10.6 MB
 * of the 18 MB a new window was sent ahead of its first console line
 * (`logs/web.log`, 2026-12-06). A message's pictures are swapped for an
 * address named by the picture's own hash, so the browser keeps each for
 * good and asks beside the socket. See `mudengine-session` › `parts/hosts.md`.
 */
import { createHash } from 'node:crypto';

/** Where a tab loads one from: the SHA-1 of its bytes and its type's extension. */
export const DRAWN_PATH = /^\/drawn\/([0-9a-f]{40}\.(?:png|webp|mp4))$/;

/**
 * A picture as a string value in a serialised message. A value's opening
 * quote follows `:`, `,` or `[`; a quote inside a string follows the
 * backslash that escapes it, so a line of console text that quotes a `data:`
 * URL is left as the server printed it. Base64 has nothing JSON escapes, so
 * the closing quote is the value's own. A living portrait's idle loop is an
 * MP4 and goes the same way (todo 20261209-1200-01).
 */
const PICTURE =
  /(?<=[:,[])"data:(?:image\/(png|webp)|video\/(mp4));base64,([A-Za-z0-9+/]+={0,2})"(?!:)/g;
const MARK = '"data:';

export interface PictureLimits {
  /** `tuning().web.pictureLinkChars`: a shorter message is sent as it is. */
  linkChars: number;
  /** `tuning().web.picturesBytes`: past it the pictures linked longest ago go. */
  bytes: number;
}

export class DrawnPictures {
  /** By name, the one linked longest ago first. */
  private readonly kept = new Map<string, Buffer>();
  private bytes = 0;

  constructor(private readonly limits: () => PictureLimits) {}

  /** `text`, a serialised message, with each picture in it as the address a tab loads it from. */
  linked(text: string): string {
    if (text.length < this.limits().linkChars || !text.includes(MARK)) return text;
    return text.replace(
      PICTURE,
      (_whole, image: string | undefined, video: string | undefined, data: string) =>
        `"/drawn/${this.keep(image ?? video!, data)}"`
    );
  }

  /** The bytes behind a name a tab was sent, or null: never linked, or let go since. */
  bytesOf(name: string): Buffer | null {
    return this.kept.get(name) ?? null;
  }

  /** The name the picture is kept under. Decoded each time: the text it came in is not held. */
  private keep(type: string, data: string): string {
    const bytes = Buffer.from(data, 'base64');
    const name = `${createHash('sha1').update(bytes).digest('hex')}.${type}`;
    const known = this.kept.get(name);
    if (known !== undefined) {
      // Linked again, so the newest.
      this.kept.delete(name);
      this.kept.set(name, known);
      return name;
    }
    this.kept.set(name, bytes);
    this.bytes += bytes.length;
    const most = this.limits().bytes;
    for (const [oldest, gone] of this.kept) {
      // The one just linked stays, whatever its size.
      if (this.bytes <= most || oldest === name) break;
      this.kept.delete(oldest);
      this.bytes -= gone.length;
    }
    return name;
  }
}
