/**
 * A message to a browser tab too long to send whole goes as parts
 * (`RpcPart`): its JSON text cut in order, each part numbered and acked like
 * any message. A browser tells the page nothing of a message until all of it
 * has arrived, so over a slow link one of megabytes left the tab silent past
 * two beats and its client hearing no ack past a ping, and each end gave the
 * other up. Main cuts (`host/web/tabs.ts`); the tab joins (`lib/webLink.ts`).
 *
 * The gateway's relay cuts with `cutForParts` too (`peerRelay.ts`
 * `relayParts`) and joins its own way: its parts share their message's
 * number and several messages arrive interleaved. A tab's parts are each
 * acked, so each has a number of its own.
 */
import type { RpcPart } from './rpc';

/** `text` in pieces of at most `chars`, in order; one piece when it is no longer than that. */
export function cutForParts(text: string, chars: number): string[] {
  const size = Math.max(1, Math.floor(chars));
  if (text.length <= size) return [text];
  const pieces: string[] = [];
  for (let at = 0; at < text.length; at += size) pieces.push(text.slice(at, at + size));
  return pieces;
}

/** The tab's half: the parts taken so far of the message now arriving. */
export class PartJoiner {
  private pieces: string[] = [];

  /** The whole message's text once its last part is in, or null while more are owed. */
  take(part: Pick<RpcPart, 't' | 'more'>): string | null {
    this.pieces.push(part.t);
    if (part.more) return null;
    const whole = this.pieces.join('');
    this.pieces = [];
    return whole;
  }

  /** A new window holds nothing of a message the old one was being sent. */
  clear(): void {
    this.pieces = [];
  }
}
