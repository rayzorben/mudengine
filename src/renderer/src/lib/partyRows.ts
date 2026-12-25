/**
 * What the Party card draws, worked out from the party and its stop: which rows
 * in which order, and a wait's words. See `mudengine-ui` › `parts/cards.md` ›
 * *The Party card*.
 */
import type { CharacterState, PartyMember } from '@shared/character';
import {
  waitByMember,
  type PartyHold,
  type PartyRemoved,
  type PartyWaiting
} from '@shared/partyHold';

import { t } from './i18n';

/** Where a row stands: a rank, or why it has none. In the order the card draws them. */
const STANDINGS = ['front', 'mid', 'back', 'unranked', 'invited'] as const;
export type Standing = (typeof STANDINGS)[number];

/** One row: a member, one a hangup took out, or one just removed. */
export type PartyRow =
  | { kind: 'member'; standing: Standing; member: PartyMember; wait: PartyWaiting | null }
  | { kind: 'away'; standing: Standing; who: string; wait: PartyWaiting | null }
  | { kind: 'removed'; standing: Standing; removed: PartyRemoved };

/** The card's remove button and its undo, addressed at one character. */
export interface PartyRemovalActions {
  remove(who: string): void;
  undo(who: string): void;
}

/** Whether the card has a row to draw: a party, or somebody still owed an answer. */
export function partyShown(character: CharacterState, hold: PartyHold): boolean {
  return character.party.members.length + hold.away.length + hold.removed.length > 0;
}

/**
 * The formation, front to back: within a rank `head`, the lower-cased name the
 * party follows, then the party list's own order. A member away is on no party
 * list, so they come after the ranks; one just removed keeps the place they
 * had until they are gone.
 */
export function partyRows(
  members: readonly PartyMember[],
  hold: PartyHold,
  head: string | null
): readonly PartyRow[] {
  const waits = waitByMember(hold);
  const removed = new Set(hold.removed.map(({ who }) => who.toLowerCase()));
  const listed = new Set(members.map(({ name }) => name.toLowerCase()));
  const rows: PartyRow[] = [];
  members.forEach((member) => {
    const key = member.name.toLowerCase();
    if (removed.has(key)) return;
    const standing = standingOf(member);
    rows.push({ kind: 'member', standing, member, wait: waits.get(key) ?? null });
  });
  for (const row of [...hold.removed].sort((a, b) => a.index - b.index))
    rows.splice(row.index, 0, {
      kind: 'removed',
      standing: standingOf(row),
      removed: row
    });
  for (const who of hold.away) {
    const key = who.toLowerCase();
    if (removed.has(key) || listed.has(key)) continue;
    rows.push({ kind: 'away', standing: 'unranked', who, wait: waits.get(key) ?? null });
  }
  const leads = (row: PartyRow): number =>
    Number(row.kind === 'member' && row.member.name.toLowerCase() === head);
  return rows.sort(
    (a, b) => STANDINGS.indexOf(a.standing) - STANDINGS.indexOf(b.standing) || leads(b) - leads(a)
  );
}

const standingOf = ({ invited, rank }: Pick<PartyMember, 'invited' | 'rank'>): Standing =>
  invited ? 'invited' : (rank ?? 'unranked');

/** The rank's letter at the start of a row, and the word a hover gives it. */
export function standingWords(standing: Standing): { letter: string; word: string } {
  switch (standing) {
    case 'front':
      return { letter: t('cards.party.letter.front'), word: t('cards.party.groups.front') };
    case 'mid':
      return { letter: t('cards.party.letter.middle'), word: t('cards.party.groups.middle') };
    case 'back':
      return { letter: t('cards.party.letter.back'), word: t('cards.party.groups.back') };
    case 'unranked':
      return {
        letter: t('cards.party.letter.rankUnknown'),
        word: t('cards.party.groups.rankUnknown')
      };
    case 'invited':
      return { letter: t('cards.party.letter.invited'), word: t('cards.party.groups.invited') };
    default: {
      const unreachable: never = standing;
      return unreachable;
    }
  }
}

/** The glyph a wait is drawn with, by what it is about. */
export type WaitIcon =
  'heart' | 'drop' | 'stopwatch' | 'lock' | 'eyeOff' | 'alertTriangle' | 'unplug' | 'plus';

export interface WaitWords {
  readonly icon: WaitIcon;
  readonly text: string;
  /** Whether the member cannot come along at all, rather than resting up. */
  readonly stuck: boolean;
}

const percent = (share: number): number => Math.round(share * 100);

/** Why the party waits for a member, in a few words. */
export function waitWords(wait: PartyWaiting): WaitWords {
  switch (wait.why) {
    case 'away':
      // Left behind a step, or lost before this client looked: only a hangup read here is called one.
      return wait.hungUp
        ? { icon: 'unplug', text: t('cards.party.wait.hungUp'), stuck: true }
        : { icon: 'stopwatch', text: t('cards.party.wait.notBack'), stuck: true };
    case 'invited':
      return { icon: 'plus', text: t('cards.party.wait.invited'), stuck: false };
    case 'hurt':
    case 'low':
      return barWords(wait);
    case 'asked':
      return askedWords(wait.said);
    default: {
      const unreachable: never = wait.why;
      return unreachable;
    }
  }
}

function barWords({ until }: PartyWaiting): WaitWords {
  if (until.hp !== null)
    return {
      icon: 'heart',
      text: t('cards.party.wait.hp', { percent: percent(until.hp) }),
      stuck: false
    };
  if (until.mana !== null)
    return {
      icon: 'drop',
      text: t('cards.party.wait.mana', { percent: percent(until.mana) }),
      stuck: false
    };
  return { icon: 'stopwatch', text: t('cards.party.wait.asked'), stuck: false };
}

function askedWords(said: PartyWaiting['said']): WaitWords {
  switch (said) {
    case 'health':
      return { icon: 'heart', text: t('cards.party.wait.askedHealth'), stuck: false };
    case 'mana':
      return { icon: 'drop', text: t('cards.party.wait.askedMana'), stuck: false };
    case 'held':
    case 'confused':
      return { icon: 'lock', text: t('cards.party.wait.cantMove'), stuck: true };
    case 'blind':
      return { icon: 'eyeOff', text: t('cards.party.wait.blind'), stuck: true };
    case 'poisoned':
      return { icon: 'alertTriangle', text: t('cards.party.wait.poisoned'), stuck: true };
    case 'afraid':
      return { icon: 'alertTriangle', text: t('cards.party.wait.afraid'), stuck: true };
    // A bare `@wait`, a bracket nobody here wrote, or no word read.
    case 'unstated':
    case 'other':
    case null:
      return { icon: 'stopwatch', text: t('cards.party.wait.asked'), stuck: false };
    default: {
      const unreachable: never = said;
      return unreachable;
    }
  }
}
