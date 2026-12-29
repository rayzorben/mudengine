/**
 * The lines sent that the server has not read yet, oldest first.
 *
 * MajorMUD echoes a line when it reads it, and reads none while a move, an
 * `sn`, a bash or a cast is being worked off. What is sent meanwhile is read
 * later, one line at a time: on Omniverse 72% of the commands sent behind
 * another waited over a second for their echo, a typed line 2.5 s at the
 * median (Yang, OCI, 2026-12-28). Paradigm read 99% of them within 0.16 s.
 * `CommandQueue` sends nothing more while a line is here, so a line the player
 * types is read next. See `mudengine-automation` › *Nothing is sent behind a
 * line MajorMUD has not read*.
 */
import type { Block } from '../../shared/blocks';
import { asEchoed, REREAD_ROOM } from '../../shared/commands';
import { echoedCommand } from '../parse/echo';

interface Unread {
  /** As its echo spells it. */
  command: string;
  /** Typed by the player: its letters may have been echoed key by key, so its Enter alone comes back. */
  typed: boolean;
  /** When its turn to be read came: its send, or the read of the line ahead of it. */
  since: number;
}

/** The command a block echoes, the empty line for a bare Enter's, or null for any other block. */
function echoIn(block: Pick<Block, 'type' | 'text' | 'terminator'>): string | null {
  if (block.type === 'command-echo') return asEchoed(block.text);
  const ended = block.terminator === 'newline';
  if (block.type === 'status-line') {
    const tail = echoedCommand(block.text);
    return tail === null ? (ended ? REREAD_ROOM : null) : asEchoed(tail);
  }
  return ended && block.text.trim() === '' ? REREAD_ROOM : null;
}

export class UnreadLines {
  private lines: readonly Unread[] = [];

  sent(command: string, at: number, typed = false): void {
    this.lines = [...this.lines, { command: asEchoed(command), typed, since: at }];
  }

  /**
   * One block: true where it is the echo of a line here, which is read and
   * every line ahead of it with it. An empty line is the echo of a bare Enter,
   * or of a line typed key by key, only when that one is next, since the
   * server prints empty lines of its own.
   * Two Enters waiting together come back as one empty line and two rooms
   * (Yang, OCI, 2026-12-28, 120 times), so it reads every Enter at the front.
   */
  onBlock(block: Pick<Block, 'type' | 'text' | 'terminator'>, now: number): boolean {
    if (this.lines.length === 0) return false;
    const echoed = echoIn(block);
    if (echoed === null) return false;
    const read =
      echoed === REREAD_ROOM
        ? this.readByEnter()
        : this.lines.findIndex((line) => line.command === echoed) + 1;
    if (read === 0) return false;
    this.take(read, now);
    return true;
  }

  /**
   * Writes off the oldest line where its echo is `limitMs` late, and says
   * whether it did: one never recognised must not hold the queue for good.
   */
  lapse(now: number, limitMs: number): boolean {
    const oldest = this.lines[0];
    if (oldest === undefined || this.heldFor(now, limitMs) > 0) return false;
    // The next one's turn came as this one was due, so lines long overdue go together.
    this.take(1, oldest.since + limitMs);
    return true;
  }

  /** How long until the oldest line is due to be written off (`lapse`), 0 with none unread. */
  heldFor(now: number, limitMs: number): number {
    const oldest = this.lines[0];
    return oldest === undefined ? 0 : Math.max(0, oldest.since + limitMs - now);
  }

  /** Whether a bare Enter waits to be read, so its reprint shows the room as it is from here on. */
  get reread(): boolean {
    return this.lines.some((line) => line.command === REREAD_ROOM);
  }

  clear(): void {
    this.lines = [];
  }

  /** How many lines at the front one empty line reads. */
  private readByEnter(): number {
    const first = this.lines[0];
    if (first?.typed === true && first.command !== REREAD_ROOM) return 1;
    const other = this.lines.findIndex((line) => line.command !== REREAD_ROOM);
    return other < 0 ? this.lines.length : other;
  }

  /** Takes the first `count` off; the next one's turn starts at `at`, or at its own send if later. */
  private take(count: number, at: number): void {
    this.lines = this.lines
      .slice(count)
      .map((line) => ({ ...line, since: Math.max(line.since, at) }));
  }
}
