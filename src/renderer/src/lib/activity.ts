/**
 * What the activity bar above the console says: one status at a time, from the
 * facts each character's view already carries. `doingOf` decides what the
 * character is doing; this adds the connection above it and the words, the
 * trail and the steps left beside it. Pure, so it is tested without a window.
 */
import type { CharacterState, Vitals } from '@shared/character';
import { doingOf, type Doing, type DoingKind } from '@shared/doing';
import type { LoopProgress } from '@shared/loops';
import { movementOf, navigationFace, type MovementKind } from '@shared/movement';
import type { ConnectionPhase } from '@shared/types';
import type { AfflictionHold, WalkProgress } from '@shared/walk';
import { t } from './i18n';

/** `doingOf`'s kinds, the connection's three above them, and a lap being walked. */
export type ActivityKind = DoingKind | 'disconnected' | 'connecting' | 'error' | 'lap';

/** What colour says: moving, waiting, resting, fighting, wants a person, or nothing running. */
export type ActivityTone = 'move' | 'wait' | 'rest' | 'fight' | 'danger' | 'idle';

/** The steps of the walk in hand: walked, all of them, and the step the next stop is at. */
export interface ActivityTrack {
  done: number;
  total: number;
  stop: number | null;
}

export interface Activity {
  kind: ActivityKind;
  tone: ActivityTone;
  label: string;
  /** From the loop or the destination down to this moment; the last is the one happening. */
  trail: string[];
  /** The figure on the right: health or mana while resting, else the steps left. */
  count: string | null;
  track: ActivityTrack | null;
}

export interface ActivityFacts {
  phase: ConnectionPhase;
  inCombat: CharacterState['inCombat'];
  vitals: Vitals;
  /** What the character is attacking, named in a fight. */
  target: string | null;
  walk: WalkProgress;
  loop: LoopProgress;
}

const TONES: Record<ActivityKind, ActivityTone> = {
  disconnected: 'idle',
  connecting: 'wait',
  error: 'danger',
  fighting: 'fight',
  partyFighting: 'fight',
  resting: 'rest',
  meditating: 'rest',
  recovering: 'rest',
  shopping: 'move',
  offline: 'wait',
  blocked: 'wait',
  searching: 'wait',
  lighting: 'wait',
  regrouping: 'wait',
  passage: 'wait',
  roomSpell: 'wait',
  afflicted: 'wait',
  walking: 'move',
  running: 'move',
  lap: 'move',
  looping: 'move',
  stopped: 'danger',
  idle: 'idle'
};

/** A fraction of a known maximum, the figure alone where the maximum is unknown, or nothing. */
function outOf(now: number | null, max: number | null): string | null {
  if (now === null) return null;
  return max === null ? String(now) : `${now}/${max}`;
}

/** The condition a walk or a lap is waiting out, as the tab and the bar name it. */
export function afflictionWord(hold: AfflictionHold): string {
  switch (hold) {
    case 'blind':
      return t('tabs.tab.markBlind');
    case 'held':
      return t('tabs.tab.markHeld');
    case 'poisoned':
      return t('tabs.tab.markPoisoned');
    case 'confused':
      return t('tabs.tab.markConfused');
    case 'afraid':
      return t('tabs.tab.markAfraid');
    default: {
      const unreachable: never = hold;
      return unreachable;
    }
  }
}

/** Whether the rest in hand is for mana: the walk or the lap holds for it. */
function restsForMana({ walk, loop }: Pick<ActivityFacts, 'walk' | 'loop'>): boolean {
  return (
    (walk.status === 'walking' && walk.hold === 'mana') ||
    (loop.status === 'running' && loop.hold === 'mana')
  );
}

function labelOf(kind: ActivityKind, facts: ActivityFacts): string {
  switch (kind) {
    case 'disconnected':
      return t('activityBar.label.disconnected');
    case 'connecting':
      return t('activityBar.label.connecting');
    case 'error':
      return t('activityBar.label.error');
    case 'fighting':
      return t('activityBar.label.fighting');
    case 'partyFighting':
      return t('activityBar.label.partyFighting');
    case 'resting':
      if (!restsForMana(facts)) return t('activityBar.label.restingFor', { what: 'HP' });
      // MA or KAI as the statline names it; an unread pool is not guessed at.
      return facts.vitals.manaType === null
        ? t('activityBar.label.resting')
        : t('activityBar.label.restingFor', { what: facts.vitals.manaType });
    case 'meditating':
      return t('activityBar.label.meditating');
    case 'recovering':
      return t('activityBar.label.recovering');
    case 'shopping':
      return t('activityBar.label.shopping');
    case 'offline':
      return t('activityBar.label.offline');
    case 'blocked':
      return t('activityBar.label.blocked');
    case 'searching':
      return t('activityBar.label.searching');
    case 'lighting':
      return t('activityBar.label.lighting');
    case 'regrouping':
      return t('activityBar.label.regrouping');
    case 'passage':
      return t('activityBar.label.passage');
    case 'roomSpell':
      return t('activityBar.label.roomSpell');
    case 'afflicted':
      return t('activityBar.label.afflicted');
    case 'walking':
      return t('activityBar.label.walking');
    case 'running':
      return t('activityBar.label.running');
    case 'lap':
    case 'looping':
      return t('activityBar.label.looping');
    case 'stopped':
      return t('activityBar.label.stopped');
    case 'idle':
      return t('activityBar.label.idle');
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}

/**
 * Which of the two stopped, as `movementOf` reads them. A stopped lap leaves
 * the walk holding its last leg, stopped for that leg's own reason (a fight,
 * most often), so the walk's reason is shown only where the route is the movement.
 */
function stoppedKind({ walk, loop }: Pick<ActivityFacts, 'walk' | 'loop'>): MovementKind {
  return walk.status === 'stopped' && movementOf(walk, loop).kind === 'route' ? 'route' : 'loop';
}

/** Where the character is going or was: the lap and its stop, or the route's end. */
function goingTo(doing: Doing, facts: ActivityFacts): (string | null)[] {
  const { walk, loop } = facts;
  if (loop.status === 'running') {
    return [loop.name, t('activityBar.trail.lap', { lap: loop.laps + 1 }), loop.stopName];
  }
  if (doing.kind === 'stopped') {
    return [stoppedKind(facts) === 'loop' ? loop.name : walk.destination];
  }
  return walk.status === 'walking' ? [walk.destination] : [];
}

/** The next room where the walk does more than step, and how far off it is. */
function nextStop(walk: WalkProgress): string | null {
  const stop = walk.stop;
  if (stop === null) return null;
  return stop.left === 1
    ? t('activityBar.trail.next.one', { what: stop.what })
    : t('activityBar.trail.next.many', { what: stop.what, count: stop.left });
}

/** What this moment adds to the trail: the door, the passage, the target, the reason. */
function momentOf(doing: Doing, facts: ActivityFacts): string | null {
  const { walk, loop } = facts;
  switch (doing.kind) {
    case 'fighting':
      return facts.target;
    case 'afflicted':
      return afflictionWord(doing.hold);
    case 'passage':
      return walk.step?.command ?? null;
    case 'blocked':
      return walk.step?.note ?? walk.step?.name ?? null;
    case 'searching':
    case 'roomSpell':
      return walk.step?.name ?? null;
    case 'stopped':
      return stoppedKind(facts) === 'loop' ? loop.reason : walk.reason;
    case 'walking':
    case 'running':
      return nextStop(walk);
    case 'partyFighting':
    case 'resting':
    case 'meditating':
    case 'recovering':
    case 'shopping':
    case 'offline':
    case 'lighting':
    case 'regrouping':
    case 'looping':
    case 'idle':
      return null;
    default: {
      const unreachable: never = doing;
      return unreachable;
    }
  }
}

function trackOf(walk: WalkProgress): ActivityTrack | null {
  if (walk.status !== 'walking' || walk.total <= 0) return null;
  const done = Math.min(walk.done, walk.total);
  return { done, total: walk.total, stop: walk.stop === null ? null : done + walk.stop.left };
}

function countOf(
  kind: ActivityKind,
  facts: ActivityFacts,
  track: ActivityTrack | null
): string | null {
  const { vitals } = facts;
  if (kind === 'meditating' || (kind === 'resting' && restsForMana(facts))) {
    return outOf(vitals.mana, vitals.manaMax);
  }
  if (kind === 'resting' || kind === 'recovering') return outOf(vitals.hp, vitals.hpMax);
  return track === null ? null : t('activityBar.count.left', { count: track.total - track.done });
}

/** The one status the bar draws. */
export function activityOf(facts: ActivityFacts): Activity {
  const still = (kind: ActivityKind): Activity => ({
    kind,
    tone: TONES[kind],
    label: labelOf(kind, facts),
    trail: [],
    count: null,
    track: null
  });
  // The socket first: nothing below is happening while it is down.
  if (facts.phase === 'error') return still('error');
  if (facts.phase === 'connecting') return still('connecting');
  if (facts.phase !== 'connected') return still('disconnected');

  const doing = doingOf(facts, facts.walk, facts.loop);
  // A lap's leg is the lap to the player: `Looping`, as the Navigation card draws it.
  const walked = doing.kind === 'walking' || doing.kind === 'running';
  const kind: ActivityKind =
    walked && navigationFace(facts.walk, facts.loop) === 'loop' ? 'lap' : doing.kind;
  const track = trackOf(facts.walk);
  return {
    kind,
    tone: TONES[kind],
    label: labelOf(kind, facts),
    trail: [...goingTo(doing, facts), momentOf(doing, facts)].filter(
      (crumb): crumb is string => crumb !== null && crumb !== ''
    ),
    count: countOf(kind, facts, track),
    track
  };
}
