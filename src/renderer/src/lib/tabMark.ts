/**
 * A character tab's one mark: trouble first, then what the character is doing.
 * Read by the tab across the top and the row down a side, so the two agree.
 */
import { afflictionWord, needWords, partyWords } from './activity';
import { connectionMark } from './connectionMark';
import { t } from './i18n';
import type { Unseen } from './unseen';

import { vitalLevel, type CharacterState, type VitalThresholds } from '@shared/character';
import { doingOf, type Doing, type DoingKind } from '@shared/doing';
import type { LoopProgress } from '@shared/loops';
import type { PartyHold } from '@shared/partyHold';
import { connectionDown, type ConnectionState } from '@shared/types';
import type { WalkProgress } from '@shared/walk';

/** What a mark is read from. */
export interface MarkedView {
  state: ConnectionState;
  character: CharacterState;
  walk: WalkProgress;
  /** The loop it is running, if any: the rail says `looping` off this. */
  loop: LoopProgress;
  partyHold: PartyHold;
  /**
   * Alerts raised while nobody was looking at this character: with several
   * running, all but one are unattended, and the rail reports on those.
   */
  unseen: Unseen;
}

export interface TabMark {
  level: 'critical' | 'warn' | 'info';
  label: string;
  /** The mark's tooltip, where the label is not the whole of it. */
  detail?: string;
  /** What it is a mark of, for the picture a side row draws beside it. */
  kind?: 'connection' | DoingKind;
}

function alertMark(level: 'critical' | 'warn', count: number, latest: string | null): TabMark {
  return {
    level,
    label: count === 1 ? t('tabs.tab.alertSingular') : t('tabs.tab.alertPlural', { count }),
    ...(latest !== null ? { detail: latest } : {})
  };
}

/**
 * Whether somebody the roster lists as a person is among the attackers.
 *
 * The alert channel's own rule (`pvpNotice`): a name with no listing behind it
 * is as likely to be a quest NPC as a person, and crying wolf here is how the
 * mark stops being read. The chip covers the blows themselves — `attackers`
 * empties at `*Combat Off*` and on a move — not the five-minute hang-up
 * window a player's blow opens, which outlives it and is `HangUpWatch`'s to
 * judge.
 */
function underPlayerAttack(character: CharacterState): boolean {
  return character.combat.attackers.some((name) => {
    const key = name.toLowerCase();
    return character.online.some((entry) => entry.name.toLowerCase() === key);
  });
}

/**
 * The tab's one chip: trouble first, then what the character is doing.
 *
 * Deliberately one word (`offline`, `fighting`, `resting`, `meditating`,
 * `waiting for mana`, `walking`, `looping`, `stopped`) plus the marks that want a
 * person's eye — an alert raised while
 * nobody was looking, a vital in the red, a person attacking. Chat is not on
 * the list: a tab that lights up for every gossip line is a tab nobody reads.
 *
 * Trouble outranks activity, and among the activities a fight outranks the
 * rest it interrupted, which outranks the walk that was holding for it, which
 * outranks the loop that planned it -- each is the more specific answer to
 * *what is this character doing* than the one below it. A walk's own holds sit
 * with it rather than under `walking`, for the reason the loop's do: a tab
 * reading `walking` for a character standing still says the opposite of what
 * is happening. Returned as a word as well as a level, because §6 of the
 * design language forbids stating a condition by colour alone — and `info` is
 * the quiet register, for a status that is not a condition.
 */
export function tabMark(
  view: MarkedView | undefined,
  hpThresholds: VitalThresholds,
  restTo: number
): TabMark | null {
  if (!view) return null;
  const alert = unseenMark(view.unseen);
  /*
   * Something was raised while nobody was looking. Above the connection and
   * vital checks deliberately: those describe a *standing* condition that is
   * still true and can be read off the tab at any time, and this describes
   * something that happened once and will otherwise be missed. Warnings come
   * last: a failed command on an unattended character is worth knowing about,
   * and worth knowing about less than a red health bar.
   */
  if (alert?.level === 'critical') return alert;
  return standingMark(view, hpThresholds, restTo) ?? alert;
}

/** The alerts nobody has looked at, the critical ones where there are any. */
function unseenMark({ critical, warning, latest }: Unseen): TabMark | null {
  if (critical > 0) return alertMark('critical', critical, latest);
  return warning > 0 ? alertMark('warn', warning, latest) : null;
}

/** What is so of the character now, its alerts apart: `tabMark`'s order without them. */
export function standingMark(
  view: MarkedView | undefined,
  hpThresholds: VitalThresholds,
  restTo: number
): TabMark | null {
  if (!view) return null;
  const connection = connectionMark(view.state.phase);
  if (connection !== null) return { ...connection, kind: 'connection' };

  // A person's blow, above the number it moves: the window it opens is the
  // thing nothing else on screen shows.
  if (underPlayerAttack(view.character)) {
    return { level: 'critical', label: t('tabs.tab.markPvp') };
  }

  const hp = vitalLevel(view.character.vitals.hp, view.character.vitals.hpMax, hpThresholds);
  if (hp === 'critical') return { level: 'critical', label: t('tabs.tab.markHurt') };

  // What it is doing, below the trouble above (`doingOf` has the order).
  const doing = doingOf(view.character, view.walk, view.loop, view.partyHold);
  const mark = doingMark(doing, restTo, view);
  return mark === null ? null : { ...mark, kind: doing.kind };
}

/** The bar's words in a tab's lower case; only the first letter, since a name may follow. */
const inTab = (words: string): string => words.charAt(0).toLowerCase() + words.slice(1);

type Mark = { level: 'warn' | 'info'; label: string };
const info = (label: string): Mark => ({ level: 'info', label });
const warn = (label: string): Mark => ({ level: 'warn', label });

/**
 * The tab's word for what the character is doing, or null where it is doing
 * nothing. `info` is the quiet register: a fight, a rest or a search is the
 * client at work. `warn` is a state somebody may want to come and look at: a
 * shut door nothing is working on, a condition to cure, a walk that stopped.
 */
function doingMark(
  doing: Doing,
  restTo: number,
  { character, partyHold }: Pick<MarkedView, 'character' | 'partyHold'>
): Mark | null {
  switch (doing.kind) {
    case 'fighting':
      return info(t('tabs.tab.markFighting'));
    case 'partyFighting':
      return info(t('tabs.tab.markPartyFighting'));
    case 'resting':
      return info(restingLabel(restTo));
    case 'meditating':
      return info(t('tabs.tab.markMeditating'));
    case 'recovering':
      return info(inTab(needWords(doing.need, character.vitals)));
    case 'regen':
      return info(t('tabs.tab.markRegen'));
    case 'unread':
      return info(t('tabs.tab.markUnread'));
    case 'shopping':
      return info(t('tabs.tab.markShopping'));
    case 'offline':
      return info(t('tabs.tab.markOffline'));
    case 'blocked':
      return warn(t('tabs.tab.markBlocked'));
    case 'searching':
      return info(t('tabs.tab.markSearching'));
    case 'lighting':
      return info(t('tabs.tab.markLighting'));
    case 'regrouping':
      return info(inTab(partyWords(partyHold)));
    case 'passage':
      return info(t('tabs.tab.markPassage'));
    case 'roomSpell':
      return info(t('tabs.tab.markRoomSpell'));
    case 'afflicted':
      return warn(afflictionWord(doing.hold));
    case 'walking':
      return info(t('tabs.tab.markWalking'));
    case 'running':
      return info(t('tabs.tab.markRunning'));
    case 'looping':
      return info(t('tabs.tab.markLooping'));
    case 'stopped':
      return warn(t('tabs.tab.markStopped'));
    case 'idle':
      return null;
    default: {
      const unreachable: never = doing;
      return unreachable;
    }
  }
}

/**
 * What a rest is resting *to*, in the ceiling's own words.
 *
 * `restTo` is the fraction a stretch of resting is carried on to, and the
 * whole reason it is worth printing on a tab is that it answers "will this be
 * a moment or four minutes" without switching to the character. 0 is no
 * ceiling -- a single sit-down at the floor -- and claims nothing beyond the
 * flag itself; a full one is said in the word people use for it rather than as
 * `resting to 100%`.
 */
function restingLabel(restTo: number): string {
  if (restTo <= 0) return t('tabs.tab.markResting');
  if (restTo >= 1) return t('tabs.tab.markRestingToFull');
  return t('tabs.tab.markRestingTo', { percent: Math.round(restTo * 100) });
}

/** How far along its route the character is, or null while it is on none. */
function stepsWord(view: Pick<MarkedView, 'walk'> | undefined): string | null {
  if (view?.walk.status !== 'walking') return null;
  const steps = { done: view.walk.done, total: view.walk.total };
  return view.walk.pace === 'running'
    ? t('tabs.tab.activityRunning', steps)
    : t('tabs.tab.activityWalking', steps);
}

/**
 * A side row's marks: the standing one, a walk's with its steps, and that the
 * character is dialing or offline, for one nobody has connected yet too. A lap
 * held for the connection is said by either. Its alerts are not among them
 * (Ray, 2026-12-29); the tab across the top still counts them.
 */
export function sideMarks(
  mark: TabMark | null,
  view: Pick<MarkedView, 'state' | 'walk'> | undefined
): TabMark[] {
  const steps = mark?.kind === 'walking' || mark?.kind === 'running' ? stepsWord(view) : null;
  const marks =
    mark === null || mark.kind === 'offline'
      ? []
      : [steps === null ? mark : { ...mark, label: steps }];
  const phase = view?.state.phase;
  if (phase === 'connecting') {
    return [...marks, { level: 'info', label: t('tabs.tab.activityConnecting') }];
  }
  if (phase !== undefined && connectionDown(phase) && mark?.kind !== 'connection') {
    return [...marks, { level: 'warn', label: t('tabs.tab.markOffline') }];
  }
  return marks.length === 0 && mark !== null ? [mark] : marks;
}
