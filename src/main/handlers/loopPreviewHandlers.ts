/**
 * A loop shown in the route panel before it starts: where the lap joins and
 * the leg there (`loop:join`), and the lap itself for the map (`loop:lap`).
 * The stop is the one `LoopRunner.start` would head for and each leg is
 * planned as the lap's own, so what is drawn is what the lap walks once the
 * panel starts it. Asks nothing of the game. A lap's leg that takes long is
 * planned on the route worker (`LapLegReads`): the lap was planned leg by leg
 * on the thread that reads every socket, 2.1 s of it in 29 minutes (2026-12-31).
 */
import { Invoke, type SessionId } from '../../shared/ipc';
import { asLoop } from '../../shared/drafts';
import type { Loop } from '../../shared/loops';
import type { LoopJoin, LoopLap } from '../../shared/movement';
import type { WalkKind } from '../../shared/walk';
import { roomAddress, type RoomId, type Route, type WorldRoom } from '../../shared/world';
import type { CharacterState } from '../../shared/character';
import { t } from '../app/i18n';
import { nextTurn } from '../app/nextTurn';
import { tuning } from '../app/tuning';
import type { LoopRunner } from '../automation/LoopRunner';
import type { Transport } from '../host/Host';

/** What a preview reads of a session. */
export interface LoopPreviewSession {
  loopNamed(name: string): Loop | undefined;
  /** A leg planned for this character; a sentence where it cannot be. */
  leg(from: RoomId, to: RoomId, options: { kind: WalkKind }): Route | string;
  readonly character: Pick<CharacterState, 'room'>;
  readonly loops: Pick<LoopRunner, 'joining' | 'stopRoom' | 'legKind'>;
}

export interface LoopPreviewDeps {
  transport: Pick<Transport, 'handle'>;
  /** The session once its room is placed; undefined for one not connected. */
  placed(session: SessionId): Promise<LoopPreviewSession | undefined>;
  room(session: SessionId, room: RoomId): WorldRoom | undefined;
  /**
   * A lap's leg for this character, held to `ms` of this thread and past
   * that planned on the route worker; a sentence where it cannot be.
   */
  lapLeg(
    session: SessionId,
    from: RoomId,
    to: RoomId,
    ms: number
  ): Route | string | Promise<Route | string>;
}

export function handleLoopPreview({ transport, placed, room, lapLeg }: LoopPreviewDeps): void {
  transport.handle(
    Invoke.loopJoin,
    async (_caller, session: SessionId, asked: unknown): Promise<LoopJoin> => {
      const manager = await placed(session);
      if (manager === undefined) return { refused: t('app.session.notConnected') };
      const loop = loopOf(manager, asked);
      if (loop === null) {
        return {
          refused:
            typeof asked === 'string'
              ? t('app.loop.notFound', { name: asked })
              : t('app.loop.invalidLoop')
        };
      }
      const { stop, standing } = manager.loops.joining(loop);
      if (standing) return { standing: true };
      const here = roomAddress(manager.character.room);
      if (here === null) return { unshown: t('app.route.unknownRoom') };
      const at = manager.loops.stopRoom(loop, stop);
      if (at === null) return { unshown: null };
      const joins = room(session, at);
      if (joins === undefined) return { unshown: t('app.route.noRealmData') };
      // Planned as the lap will walk it: the way out to a loop is priced.
      const route = manager.leg(here, at, { kind: manager.loops.legKind(loop, stop) });
      return typeof route === 'string' ? { unshown: route } : { joins, route };
    }
  );
  /* The last lap asked for by each session: one asked for since stops the older being planned. */
  const latest = new Map<SessionId, number>();
  transport.handle(
    Invoke.loopLap,
    async (_caller, session: SessionId, asked: unknown): Promise<LoopLap | null> => {
      const mine = (latest.get(session) ?? 0) + 1;
      latest.set(session, mine);
      const manager = await placed(session);
      const loop = manager === undefined ? null : loopOf(manager, asked);
      return manager === undefined || loop === null
        ? null
        : lapOf(
            manager,
            loop,
            (from, to) => lapLeg(session, from, to, tuning().world.routeReadMainMs),
            () => latest.get(session) !== mine
          );
    }
  );
}

function loopOf(manager: LoopPreviewSession, asked: unknown): Loop | null {
  return typeof asked === 'string' ? (manager.loopNamed(asked) ?? null) : asLoop(asked);
}

/** The lap leg by leg, a turn of the event loop each: a long loop is two dozen plans. */
async function lapOf(
  manager: LoopPreviewSession,
  loop: Loop,
  legOf: (from: RoomId, to: RoomId) => Route | string | Promise<Route | string>,
  superseded: () => boolean
): Promise<LoopLap | null> {
  const count = loop.stops.length;
  const bounce = loop.bounce === true;
  // There and back walks from an end, so it is drawn from the first stop to the last.
  const first = bounce ? 0 : manager.loops.joining(loop).stop;
  const lap: LoopLap = { steps: [], stops: [{ place: first + 1, at: 0 }], bounce, broken: null };
  let from = manager.loops.stopRoom(loop, first);
  if (from === null)
    return { ...lap, broken: { place: first + 1, reason: t('app.loop.stopNotPlaced') } };
  for (let leg = 1; leg < count + (bounce ? 0 : 1); leg += 1) {
    const stop = (first + leg) % count;
    const to = manager.loops.stopRoom(loop, stop);
    if (to === null) {
      return { ...lap, broken: { place: stop + 1, reason: t('app.loop.stopNotPlaced') } };
    }
    if (to !== from) {
      await nextTurn();
      if (superseded()) return null;
      const route = await legOf(from, to);
      // One asked for while this leg was out on the worker.
      if (superseded()) return null;
      if (typeof route === 'string' || route.blocked) {
        const reason = typeof route === 'string' ? route : (route.reason ?? t('app.loop.noWay'));
        return { ...lap, broken: { place: stop + 1, reason } };
      }
      lap.steps.push(...route.steps);
    }
    if (stop !== first) lap.stops.push({ place: stop + 1, at: lap.steps.length });
    from = to;
  }
  return lap;
}
