/**
 * The hunting planner's channels (`shared/huntPlan.ts`): one `HuntPlans` a
 * loaded character, made on its first ask and handed the smallest parts of
 * its session, and every payload from the window parsed at the boundary. An
 * ask out of shape is answered null; a save out of shape is refused and said.
 */
import { EMPTY_CHARACTER, type CharacterState } from '../../shared/character';
import {
  asHuntEvaluateAsk,
  asHuntScoreAsk,
  asHuntSearchAllAsk,
  asHuntSearchAsk,
  asHuntSwapsAsk,
  type HuntSearchProgress
} from '../../shared/huntPlan';
import { NO_HUNT_REALM } from '../../shared/huntRealm';
import { asHuntSaved, type HuntSaved } from '../../shared/huntSaved';
import type { HuntPlayed } from '../../shared/weaponSwings';
import { Invoke, Push, type Addressed, type SessionId } from '../../shared/ipc';
import type { Transport } from '../host/Host';
import type { HuntReach } from '../session/Errands';
import { HuntPlans } from '../session/HuntPlans';
import type { SessionLaps } from '../session/sessionLaps';
import { LearnedExtra } from '../session/huntExtra';
import { NO_HUNT_RATER } from '../session/huntRater';
import type { HuntRating } from '../session/huntRater';
import { NO_HUNT_EXTRA } from '../world/huntLoops';
import { reachOf } from '../world/navigation/reach';
import type { WorldGraph } from '../world/WorldGraph';
import type { HuntRunner } from '../world/huntBench';
import { HuntPool } from '../world/huntPool';
import { HuntSlices } from '../world/huntSlices';
import { t } from '../app/i18n';

/** What of a session its planner reads. */
export interface HuntSession {
  readonly character: CharacterState;
  readonly reach: HuntReach;
}

export interface HuntHandlerDeps {
  transport: Pick<Transport, 'handle'>;
  /** The character's session, or undefined where it is not loaded. */
  session(id: SessionId): HuntSession | undefined;
  /** The realm's ways, for a sweep at another level (`navigation/reach.ts`). */
  ways(id: SessionId): Pick<WorldGraph, 'withinSteps'> | undefined;
  /** The shelf's planned laps for a character, and the file its realm was read from. */
  laps: Pick<SessionLaps, 'laps' | 'file'>;
  /** The worker's built entry (`huntWorker.js`); empty where the build names none. */
  workerFile: string;
  /** The saved characters of the realm a character plays; undefined with no realm. */
  saved(id: SessionId): { readonly saved: HuntSaved; save(saved: HuntSaved): void } | undefined;
  push(channel: string, payload: Addressed<HuntSearchProgress>): void;
  /** The activity record a refusal or a fallback goes into before it is said. */
  record(session: string, tag: string, text: string): void;
  announce(prefix: string, message: string, level: 'warn', session: SessionId | null): void;
}

/** The channels as the composition root holds them. */
export interface HuntChannels {
  /** A character rated at every lair place and loop, for its session's survey (`HuntRater`). */
  rated(id: SessionId, state: CharacterState): HuntRating;
  /** The playing character as the simulator reads it (`HuntPlans.played`). */
  played(id: SessionId): Promise<HuntPlayed | null>;
  /** Drops one character's planner, for a tab that closed. */
  forget(id: SessionId): void;
  dispose(): void;
}

/**
 * Registers the channels. An ask runs on the worker's threads, and on main in
 * slices (`HuntSlices`) where no worker was built or its threads failed.
 */
export function handleHunting(deps: HuntHandlerDeps): HuntChannels {
  const { handle } = deps.transport;
  const planners = new Map<SessionId, HuntPlans>();
  // Recorded before it is said: a refusal or fallback is in the activity log either way.
  const say = (message: string, id: SessionId | null = null): void => {
    deps.record(id ?? '', 'hunt', message);
    deps.announce('hunting', message, 'warn', id);
  };
  const runner: HuntRunner & { dispose(): void } =
    deps.workerFile.length > 0
      ? new HuntPool(deps.workerFile, say, () => new HuntSlices(say))
      : new HuntSlices(say);

  const plansFor = (id: SessionId): HuntPlans | undefined => {
    if (deps.session(id) === undefined) return undefined;
    let plans = planners.get(id);
    if (plans === undefined) {
      // Read at each ask: a session may be made again under the id it had.
      const now = (): HuntSession | undefined => deps.session(id);
      const learned = new LearnedExtra();
      plans = new HuntPlans({
        runner,
        file: () => deps.laps.file(id),
        laps: () => deps.laps.laps(id),
        extra: (tables) => {
          const session = now();
          return session === undefined
            ? NO_HUNT_EXTRA
            : learned.of(tables, session.reach.huntLearned());
        },
        character: () => now()?.character ?? EMPTY_CHARACTER,
        knowsSmash: () => now()?.reach.knowsSmash() ?? false,
        reach: {
          reachNow: (from) => now()?.reach.reachNow(from) ?? new Map(),
          reachKey: () => now()?.reach.reachKey() ?? '',
          reachAt: (from, level) => {
            const session = now();
            const ways = deps.ways(id);
            if (session === undefined || ways === undefined) return new Map();
            return reachOf(ways, from, { ...session.reach.travellerNow(session.character), level });
          }
        },
        saved: () => deps.saved(id),
        progress: (progress) => deps.push(Push.huntSearch, { session: id, payload: progress }),
        say: (message) => say(message, id),
        record: (text) => deps.record(id, 'hunt', text)
      });
      planners.set(id, plans);
    }
    return plans;
  };

  handle(Invoke.huntRealm, (_caller, session: SessionId) => {
    return plansFor(session)?.realm() ?? NO_HUNT_REALM;
  });
  handle(Invoke.huntEvaluate, (_caller, session: SessionId, ask: unknown) => {
    const parsed = asHuntEvaluateAsk(ask);
    return parsed === null ? null : (plansFor(session)?.evaluate(parsed) ?? null);
  });
  handle(Invoke.huntSwaps, (_caller, session: SessionId, ask: unknown) => {
    const parsed = asHuntSwapsAsk(ask);
    return parsed === null ? null : (plansFor(session)?.swaps(parsed) ?? null);
  });
  handle(Invoke.huntSearch, (_caller, session: SessionId, ask: unknown) => {
    const parsed = asHuntSearchAsk(ask);
    return parsed === null ? null : (plansFor(session)?.search(parsed) ?? null);
  });
  handle(Invoke.huntScore, (_caller, session: SessionId, ask: unknown) => {
    const parsed = asHuntScoreAsk(ask);
    return parsed === null ? null : (plansFor(session)?.score(parsed) ?? null);
  });
  handle(Invoke.huntSearchAll, (_caller, session: SessionId, ask: unknown) => {
    const parsed = asHuntSearchAllAsk(ask);
    return parsed === null ? null : (plansFor(session)?.searchAll(parsed) ?? null);
  });
  handle(Invoke.huntSave, (_caller, session: SessionId, saved: unknown) => {
    const parsed = asHuntSaved(saved);
    if (parsed === null) {
      say(t('notices.huntPlans.saveRefused'), session);
      return false;
    }
    return plansFor(session)?.save(parsed) ?? false;
  });

  return {
    rated: (id, state) => (plansFor(id) ?? NO_HUNT_RATER).rated(state),
    played: async (id) => (await plansFor(id)?.played()) ?? null,
    forget: (id) => {
      planners.get(id)?.dispose();
      planners.delete(id);
    },
    dispose: () => runner.dispose()
  };
}
