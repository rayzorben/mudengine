/**
 * Whether a browser tab's socket still carries anything, judged at each ping
 * sweep (`TabSessions.sweep`). A tab is there while it says anything: a pong,
 * an ack, a request. One that has said nothing since its last ping is gone
 * only once that ping has had a whole sweep to reach it. A ping written
 * behind megabytes the tab is still taking has not left main yet, and while
 * what is ahead of it drains the tab is reading. See `mudengine-session` ›
 * `parts/hosts.md`.
 */

/** What of a socket the pulse reads (`WebSocketConnection`). */
export interface Flow {
  /** Bytes handed to the socket so far. */
  readonly sent: number;
  /** Of those, the bytes that have left main for the tab. */
  readonly left: number;
}

/**
 * `ping`: it is there, ask again. `wait`: its last ping cannot have been
 * answered yet. `stalled`: it has stopped taking what it is sent. `silent`:
 * its ping reached the wire a sweep ago and nothing came back.
 */
export type PulseVerdict = 'ping' | 'wait' | 'stalled' | 'silent';

export class Pulse {
  /** Said something since the last ping; a new socket has just said hello. */
  private heard = true;
  /** Where in the stream the last ping ended. */
  private pingEnd = 0;
  /** The last ping was seen to have left main at a sweep before this one. */
  private pingOut = true;
  /** How much had left main at the last sweep. */
  private leftBefore = 0;

  /** The tab said something. */
  hear(): void {
    this.heard = true;
  }

  /** What to do with the tab at this sweep. */
  judge(flow: Flow): PulseVerdict {
    if (this.heard) return 'ping';
    const { left } = flow;
    if (left < this.pingEnd) {
      const draining = left > this.leftBefore;
      this.leftBefore = left;
      return draining ? 'wait' : 'stalled';
    }
    if (this.pingOut) return 'silent';
    // It left main since the last sweep: it is owed a whole one.
    this.pingOut = true;
    return 'wait';
  }

  /** A ping was just written to the socket. */
  pinged(flow: Flow): void {
    this.heard = false;
    this.pingEnd = flow.sent;
    this.pingOut = flow.left >= flow.sent;
    this.leftBefore = flow.left;
  }
}
