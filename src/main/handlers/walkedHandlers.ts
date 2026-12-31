/**
 * The trail behind a character for the Map card (`world:walked`): the rooms
 * it entered since the window last asked, and how many steps a lap of the
 * loop it is walking takes, which the trail dims over. A lap is counted from
 * the legs the loop walks (`LapLegReads`), once a run and only while a card
 * asks; until it is counted the answer says null and the card goes by the
 * clock. Asks nothing of the game.
 */
import { Invoke, type SessionId } from '../../shared/ipc';
import type { LoopProgress } from '../../shared/loops';
import type { WalkedRoomsAnswer } from '../../shared/walked';
import { errorMessage } from '../../shared/values';
import { roomId, type RoomId } from '../../shared/world';
import { tuning } from '../app/tuning';
import type { Transport } from '../host/Host';
import { plannedLap, type LapLeg } from '../session/plannedLap';
import type { WalkedRooms } from '../session/WalkedRooms';

/** What the trail reads of a session. */
export interface WalkedSlot {
  readonly walked: WalkedRooms;
  readonly manager: {
    readonly loops: {
      readonly progress: Pick<
        LoopProgress,
        'status' | 'reached' | 'name' | 'startedAt' | 'everyStop' | 'bounce' | 'laps'
      >;
    };
  };
}

export interface WalkedDeps {
  transport: Pick<Transport, 'handle'>;
  slot(session: SessionId): WalkedSlot | undefined;
  /** A leg of the character's lap, planned on the route worker where it takes long. */
  lapLeg: LapLeg;
}

/** The lap counted for a character: of which run, and its steps, `counting`, or `failed` in the lap it was tried. */
interface Counted {
  run: string;
  laps: number;
  steps: number | 'counting' | 'failed';
}

export function handleWalked({ transport, slot, lapLeg }: WalkedDeps): void {
  const counts = new WeakMap<WalkedRooms, Counted>();
  const lapOf = (session: SessionId, { walked, manager }: WalkedSlot): number | null => {
    const loop = manager.loops.progress;
    // On the way out to a loop the character is not on its lap yet.
    if (loop.status !== 'running' || !loop.reached) return null;
    const stops = loop.everyStop.flatMap(({ room }) =>
      room === null ? [] : [roomId(room.map, room.room)]
    );
    const { name, startedAt, bounce, laps } = loop;
    const run = [name, startedAt, bounce, ...stops].join('|');
    const held = counts.get(walked);
    // A lap that could not be counted is tried again the next time round.
    if (held?.run === run && (held.steps !== 'failed' || held.laps === laps)) {
      // A loop of one stop walks no lap, so its trail goes by the clock.
      return typeof held.steps === 'number' && held.steps > 0 ? held.steps : null;
    }
    const counted: Counted = { run, laps, steps: 'counting' };
    counts.set(walked, counted);
    void lapSteps(stops, bounce, (from, to) =>
      lapLeg(session, from, to, tuning().world.routeReadMainMs)
    ).then(
      (steps) => {
        counted.steps = steps;
      },
      (error: unknown) => {
        counted.steps = 'failed';
        console.warn(`[walked] the lap of ${String(name)} is not counted: ${errorMessage(error)}`);
      }
    );
    return null;
  };
  transport.handle(
    Invoke.walkedRooms,
    (_caller, session: SessionId, from: unknown): WalkedRoomsAnswer => {
      const now = Date.now();
      const held = slot(session);
      if (held === undefined) return { steps: [], now, lap: null };
      const since = typeof from === 'number' && Number.isFinite(from) ? from : 0;
      return { steps: held.walked.since(since), now, lap: lapOf(session, held) };
    }
  );
}

/** The steps of a lap through the stops; throws with why where a leg has no way. */
async function lapSteps(
  stops: readonly RoomId[],
  bounce: boolean,
  legOf: Parameters<typeof plannedLap>[2]
): Promise<number> {
  let steps = 0;
  for await (const leg of plannedLap(stops, bounce, legOf)) {
    if ('refused' in leg) throw new Error(leg.refused);
    steps += leg.steps.length;
  }
  return steps;
}
