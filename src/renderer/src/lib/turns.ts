/**
 * Work the consoles take turns at, one at a time, the shown console's first.
 *
 * Every character's terminal is mounted at launch, and each has the same two
 * things to do: ask main for its attach, then write the backscroll it was
 * sent. Done side by side, the console the player is looking at finished last
 * among equals (todo 02, 2026-09-23; `logs/web.log`, 2026-12-06). See
 * `mudengine-ui` › *A launch restores the shown console first*.
 */

export interface Turn {
  /** Whether this console is the one on screen, asked when a slot frees. */
  shown(): boolean;
  /** Do the work; call `done` once the next console may start. */
  run(done: () => void): void;
}

export interface TurnQueue {
  /** Queue a turn; the answer takes it back, running or not. */
  add(turn: Turn): () => void;
  /**
   * A shown console whose turn is still on its way: no hidden one takes the
   * slot until it arrives. The answer lets go, and is safe to call twice.
   */
  hold(): () => void;
}

/**
 * @param settle When a free slot is given out after a turn is added. At once
 *   by default. A queue whose turns are all added in one commit passes
 *   `queueMicrotask`, so the shown console's turn is chosen from all of them.
 */
export function turnQueue(settle: (choose: () => void) => void = (choose) => choose()): TurnQueue {
  const waiting: Turn[] = [];
  let running: Turn | null = null;
  let holds = 0;

  const next = (): void => {
    if (running !== null || waiting.length === 0) return;
    const shown = waiting.findIndex((turn) => turn.shown());
    if (shown === -1 && holds > 0) return;
    const [turn] = waiting.splice(shown === -1 ? 0 : shown, 1);
    if (turn === undefined) return;
    running = turn;
    turn.run(() => {
      // A turn taken back while it ran has already freed the slot.
      if (running !== turn) return;
      running = null;
      next();
    });
  };

  return {
    add(turn) {
      waiting.push(turn);
      settle(next);
      return () => {
        const at = waiting.indexOf(turn);
        if (at !== -1) waiting.splice(at, 1);
        if (running === turn) {
          // A terminal disposed mid-turn never calls back. Settled like an
          // add: when the window starts over every console leaves in one
          // commit, and none of them is given the slot the one before freed.
          running = null;
          settle(next);
        }
      };
    },
    hold() {
      holds += 1;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        holds -= 1;
        next();
      };
    }
  };
}

/** A request made in its turn, and the way out of the queue. */
export interface AskedInTurn<T> {
  /** The answer, once the turn has come and the request has been answered. */
  answered: Promise<T>;
  /**
   * Leave the queue. Answers whether the request was made: one never made
   * has nothing to undo. After this it is never made.
   */
  leave(): boolean;
}

/**
 * Makes a request when its turn comes, and lets the next turn start once it
 * is answered or refused. The request is made in the same step the turn is
 * given, so a console that left before it was never asks.
 */
export function askInTurn<T>(
  queue: TurnQueue,
  shown: () => boolean,
  ask: () => Promise<T>
): AskedInTurn<T> {
  let asked = false;
  let takeBack = (): void => {};
  const answered = new Promise<T>((give, fail) => {
    takeBack = queue.add({
      shown,
      run: (done) => {
        asked = true;
        ask().finally(done).then(give, fail);
      }
    });
  });
  return {
    answered,
    leave: () => {
      takeBack();
      return asked;
    }
  };
}
