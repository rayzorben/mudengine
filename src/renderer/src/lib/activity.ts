/**
 * What the activity bar above the console says: one status at a time, from the
 * facts each character's view already carries. `doingOf` decides what the
 * character is doing; this adds the connection above it and the words, the
 * trail and the steps left beside it. Pure, so it is tested without a window.
 */
import { percentText } from '@shared/automation';
import { ratio, type CharacterState, type Vitals } from '@shared/character';
import {
  afflictionOf,
  doingOf,
  needOf,
  runsHome,
  type Doing,
  type DoingKind,
  type Need
} from '@shared/doing';
import type { LoopProgress } from '@shared/loops';
import { movementOf, navigationFace, type MovementKind } from '@shared/movement';
import { waitByMember, type PartyHold } from '@shared/partyHold';
import type { ConnectionPhase } from '@shared/types';
import type { AfflictionHold, WalkProgress } from '@shared/walk';
import { t } from './i18n';
import { waitWords } from './partyRows';
import { hasPool } from './phone';

/** `doingOf`'s kinds, the connection's three above them, and a lap being walked. */
export type ActivityKind = DoingKind | Beside;
type Beside = 'disconnected' | 'connecting' | 'error' | 'lap';
/** What the label is read from: the kind, with what `doingOf` said of it. */
type Shown = Doing | { kind: Beside };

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
  /** Whom the party is stopped for. */
  party: PartyHold;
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
  regen: 'wait',
  unread: 'wait',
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

type Pool = 'health' | 'mana';

/**
 * The pool being won back: the one the hold names, else the one further from
 * full. Null with neither short, or where an unread figure leaves it undecided.
 */
function poolOf(need: Need | null, vitals: Vitals): Pool | null {
  if (need?.why === 'mana') return 'mana';
  if (need?.why === 'health' || need?.why === 'trap') return 'health';
  const hp = ratio(vitals.hp, vitals.hpMax);
  const mana = hasPool(vitals) ? ratio(vitals.mana, vitals.manaMax) : 1;
  if (hp === null || mana === null) return null;
  if (mana < hp) return 'mana';
  return hp < 1 ? 'health' : null;
}

function poolWord(pool: Pool, { manaType }: Vitals): string {
  if (pool === 'health') return t('activityBar.pool.hp');
  // An unread pool is not guessed at.
  if (manaType === null) return t('activityBar.pool.unread');
  return manaType === 'KAI' ? t('activityBar.pool.kai') : t('activityBar.pool.mana');
}

/** What a character on its feet waits for, as the bar and the tab both say it. */
export function needWords(need: Need, vitals: Vitals): string {
  if (need.why === 'settle') return t('activityBar.need.settle');
  if (need.why === 'player') return t('activityBar.need.player');
  const pool = poolOf(need, vitals);
  return pool === null
    ? t('activityBar.need.unstated')
    : t('activityBar.need.pool', { what: poolWord(pool, vitals) });
}

/** Whom the party waits for: the one member by name, or the party. */
export function partyWords(party: PartyHold): string {
  const waits = [...waitByMember(party).values()];
  return waits.length === 1
    ? t('activityBar.party.member', { who: waits[0]!.who })
    : t('activityBar.party.several');
}

/** Why each member is waited for; the names only where the label has none. */
function partyReasons(party: PartyHold): string | null {
  const waits = [...waitByMember(party).values()];
  if (waits.length === 0) return null;
  if (waits.length === 1) return waitWords(waits[0]!).text;
  return waits
    .map((wait) => t('activityBar.party.reason', { who: wait.who, why: waitWords(wait).text }))
    .join(', ');
}

/** What a resting character also waits for, which the rest alone does not say. */
function besideTheRest({ walk, loop, party, vitals }: ActivityFacts): string[] {
  const affliction = afflictionOf(walk, loop);
  const need = needOf(walk, loop);
  const held = affliction === null ? [] : [afflictionWord(affliction)];
  if (need?.why === 'player' || need?.why === 'settle') held.push(needWords(need, vitals));
  if (party.stoppedAt === null) return held;
  return [...held, partyWords(party), partyReasons(party) ?? ''];
}

/** The share a hold goes on at, or what it is before. */
function untilWords(need: Need | null): string | null {
  if (need === null) return null;
  if (need.why === 'trap') return t('activityBar.trail.beforeTrap');
  return 'to' in need ? t('activityBar.trail.until', { percent: percentText(need.to) }) : null;
}

function restingWords({ walk, loop, vitals }: ActivityFacts): string {
  const pool = poolOf(needOf(walk, loop), vitals);
  return pool === null
    ? t('activityBar.label.resting')
    : t('activityBar.label.restingFor', { what: poolWord(pool, vitals) });
}

function labelOf(shown: Shown, facts: ActivityFacts): string {
  switch (shown.kind) {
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
      return restingWords(facts);
    case 'meditating':
      return t('activityBar.label.meditating');
    case 'recovering':
      return needWords(shown.need, facts.vitals);
    case 'regen':
      return t('activityBar.label.regen');
    case 'unread':
      return t('activityBar.label.unread');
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
      return partyWords(facts.party);
    case 'passage':
      return t('activityBar.label.passage');
    case 'roomSpell':
      return t('activityBar.label.roomSpell');
    case 'afflicted':
      return t('activityBar.label.afflicted', { what: afflictionWord(shown.hold) });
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
      const unreachable: never = shown;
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
  const { walk, loop, party } = facts;
  if (runsHome(walk, loop)) return [walk.destination];
  if (loop.status === 'running') {
    return [loop.name, t('activityBar.trail.lap', { lap: loop.laps + 1 }), loop.stopName];
  }
  if (doing.kind === 'stopped' || (party.stoppedAt !== null && walk.status !== 'walking')) {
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
function momentOf(doing: Doing, facts: ActivityFacts): string | string[] | null {
  const { walk, loop } = facts;
  switch (doing.kind) {
    case 'fighting':
      return facts.target;
    case 'resting':
    case 'meditating':
      return [untilWords(needOf(walk, loop)) ?? '', ...besideTheRest(facts)];
    case 'recovering':
      return untilWords(doing.need);
    case 'regrouping':
      return partyReasons(facts.party);
    case 'regen':
      // The stop waited for, where the lap's own crumb is not it already.
      return loop.wait === null || loop.wait.stop === loop.stopName ? null : loop.wait.stop;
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
    case 'afflicted':
    case 'unread':
    case 'shopping':
    case 'offline':
    case 'lighting':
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
  if (kind === 'meditating') return outOf(vitals.mana, vitals.manaMax);
  if (kind === 'resting' || kind === 'recovering') {
    const pool = poolOf(needOf(facts.walk, facts.loop), vitals);
    // Neither short: nothing to count, unless the maximum is only unread.
    if (pool === null && vitals.hpMax !== null) return null;
    return pool === 'mana' ? outOf(vitals.mana, vitals.manaMax) : outOf(vitals.hp, vitals.hpMax);
  }
  return track === null ? null : t('activityBar.count.left', { count: track.total - track.done });
}

/** The one status the bar draws. */
export function activityOf(facts: ActivityFacts): Activity {
  const still = (kind: Beside): Activity => ({
    kind,
    tone: TONES[kind],
    label: labelOf({ kind }, facts),
    trail: [],
    count: null,
    track: null
  });
  // The socket first: nothing below is happening while it is down.
  if (facts.phase === 'error') return still('error');
  if (facts.phase === 'connecting') return still('connecting');
  if (facts.phase !== 'connected') return still('disconnected');

  const doing = doingOf(facts, facts.walk, facts.loop, facts.party);
  // A lap's leg is the lap to the player: `Looping`, as the Navigation card draws it.
  const walked = doing.kind === 'walking' || doing.kind === 'running';
  const lapLeg =
    walked &&
    !runsHome(facts.walk, facts.loop) &&
    navigationFace(facts.walk, facts.loop) === 'loop';
  const shown: Shown = lapLeg ? { kind: 'lap' } : doing;
  const { kind } = shown;
  const track = trackOf(facts.walk);
  return {
    kind,
    tone: TONES[kind],
    label: labelOf(shown, facts),
    trail: [...goingTo(doing, facts), momentOf(doing, facts)]
      .flat()
      .filter((crumb): crumb is string => crumb !== null && crumb !== ''),
    count: countOf(kind, facts, track),
    track
  };
}
