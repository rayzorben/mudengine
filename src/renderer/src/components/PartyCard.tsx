import { memo, useMemo } from 'react';

import BentoCard, { type CardChrome } from './BentoCard';
import Icon, { type IconName } from './Icon';
import EntityName, { type Inspect, type PersonOpener } from './EntityName';
import PartyMemberRow, {
  PartyAwayRow,
  PartyRemovedRow,
  SightingPill,
  type PartySighting
} from './PartyMemberRow';
import {
  ratio,
  vitalLevel,
  type CharacterState,
  type PartyActivity,
  type PartyMember
} from '@shared/character';
import type { VitalsUiConfig } from '@shared/config';
import { waitByMember, type PartyHold, type PartyWaiting } from '@shared/partyHold';
import { useNow } from '../hooks/useNow';
import { counted } from '../lib/clock';
import { t } from '../lib/i18n';
import { partyRows, type PartyRemovalActions } from '../lib/partyRows';
import { isKnownPlayer, isSelf } from '../lib/players';
import { playerKey, recordOf, type PlayerRegistry } from '@shared/players';
import { memberSheetOf } from '@shared/remotes';
import type { PopoverAnchor } from '../lib/popover';
import { tuning } from '../lib/tuning';

export interface PartyCardProps extends CardChrome {
  character: CharacterState;
  /** The registry, pushed apart from the character: which names are people. */
  players: PlayerRegistry;
  thresholds: VitalsUiConfig;
  /** A member's name clicked: the Player flyout on them, beside the row. */
  onSelect?(name: string, anchor: PopoverAnchor): void;
  /** A class or a monster clicked: the realm's answer, beside it. */
  inspect?: Inspect;
  /** Whoever the flyout is about, as `playerKey` files them, so the row is marked — tonally, never the name. */
  subject?: string | null;
  /**
   * Proposes a command to the arbiter, the way the Room card asks for a look:
   * `follow <name>` and `leave` are the realm's own party verbs, and a button
   * that sends them goes down the path a keystroke takes. Absent, the card
   * reads and does nothing.
   */
  ask?(command: string): void;
  /** Whom the party is stopped for and why, and who was just removed. */
  hold: PartyHold;
  /** Takes a member out of the party this character leads, and back. Absent, no row has the button. */
  removal?: PartyRemovalActions;
}

/**
 * Who is travelling with this character, how they are doing, and whom the
 * party is stopped for and why (Ray, 2026-12-25). In formation, front to back,
 * one line each, the rank a letter at the start of the row (`partyRows`).
 *
 * The party roster is **the only place another character's health is visible**,
 * and it costs one command rather than a second connection. For a client whose
 * whole point is running several characters, that makes it the most valuable
 * listing on this server — and it went unread until a probe with two accounts
 * went looking for it.
 *
 * Nothing here asks the server for anything. A `party` seeds the roster and the
 * invite, follow, rank and rest announcements maintain it; those carry no
 * health, so a member added that way has none until the next listing and the
 * card **says so** rather than drawing an empty bar as though it meant zero.
 *
 * An **invitation is on the card from the moment it goes out**, after the
 * ranks. That is the moment the player is watching for an answer, and the
 * card was the one thing on screen with nothing to say about it: the listing
 * printed while an offer was outstanding read as a party of one, so the card
 * disappeared instead.
 */
function PartyCard({
  character,
  players,
  thresholds,
  onSelect,
  inspect,
  subject = null,
  ask,
  hold,
  removal,
  ...chrome
}: PartyCardProps) {
  const party = {
    ...character.party,
    members: character.party.members.map((m) => ownRow(character, m))
  };
  const hurt = party.members.filter(
    (member) => vitalLevel(member.health, 1, thresholds.hp) === 'critical'
  ).length;

  /*
   * The head of the party goes first in their rank (`partyRows`), whatever
   * order the listing arrived in.
   *
   * That is whoever this character follows, and this character itself when it
   * follows nobody — `You are following <name>.` is printed only for a member
   * that is not at the head of what it can see. Compared case-insensitively,
   * as the rest of the client compares a player's name.
   */
  const head = (party.following ?? character.name)?.toLowerCase() ?? null;
  const isHead = (member: PartyMember): boolean => member.name.toLowerCase() === head;
  const { members } = party;

  // Held by value: the party is rebuilt on every status line, and a new scale
  // object would redraw every memoised row with it.
  const sheets = sheetsKey(members);
  const best = useMemo(() => partyBest(members), [sheets]);

  // A sighting goes stale on the clock, with no push to redraw the card when it does.
  const sighted = Object.keys(party.engaged).length > 0 || Object.keys(party.threatened).length > 0;
  const stopped = hold.stoppedAt !== null;
  const now = useNow({ ticking: sighted || stopped });
  const fights = new Map(members.map((m) => [m.name, fightingOf(character, m.name, now)]));
  const shared = sharedFight(fights);

  const rows = partyRows(members, hold, head);
  // Only the leader can remove anybody, so a follower's card has no button.
  const removes = party.following === null ? removal : undefined;
  const waitedFor = (wait: PartyWaiting | null): number | null =>
    wait === null ? null : now - wait.at;
  const invited = members.filter((entry) => entry.invited).length;
  const badge = (
    <span className="party-heading">
      {shared !== null && <SightingPill inspect={inspect} kind="fighting" sighting={shared} />}
      <PartyBadge
        hold={hold}
        hurt={hurt}
        invited={invited}
        now={now}
        quiet={shared !== null}
        together={members.length - invited}
      />
    </span>
  );

  return (
    <BentoCard
      {...chrome}
      actions={
        ask && members.length > 0
          ? [
              {
                id: 'leave',
                label: t('cards.party.leaveAction'),
                name: t('cards.party.leaveName'),
                icon: 'popout',
                run: () => ask('leave'),
                danger: true
              }
            ]
          : []
      }
      badge={badge}
      className="party-card"
      paned
      title={t('cards.party.title')}
    >
      <div className="scroller">
        {rows.length === 0 ? (
          <div className="empty">{t('cards.party.empty')}</div>
        ) : (
          /* One grid, each row a subgrid of it, so names and figures line up
             down the whole card, by measurement. */
          <ul className="party-roster">
            {rows.map((row) => {
              switch (row.kind) {
                case 'member': {
                  const { member } = row;
                  return (
                    <PartyMemberRow
                      ask={ask}
                      className={classOf(character, players, member)}
                      fighting={fights.get(member.name) ?? null}
                      fightShared={shared !== null && fights.get(member.name)?.said === shared.said}
                      head={isHead(member)}
                      hitBy={hitByOf(character, member.name, now)}
                      inspect={inspect}
                      key={member.name}
                      member={member}
                      onSelect={onSelect}
                      person={isKnownPlayer(players, character, member.name)}
                      removal={removes}
                      selected={playerKey(member.name) === subject}
                      self={isSelf(character, member.name)}
                      standing={row.standing}
                      thresholds={thresholds}
                      wait={row.wait}
                      waited={waitedFor(row.wait)}
                    />
                  );
                }
                case 'away':
                  return (
                    <PartyAwayRow
                      key={row.who}
                      removal={removes}
                      standing={row.standing}
                      wait={row.wait}
                      waited={waitedFor(row.wait)}
                      who={row.who}
                    />
                  );
                case 'removed':
                  return (
                    <PartyRemovedRow
                      key={row.removed.who}
                      removal={removes}
                      removed={row.removed}
                      standing={row.standing}
                    />
                  );
                default: {
                  const unreachable: never = row;
                  return unreachable;
                }
              }
            })}
          </ul>
        )}
        {members.length > 0 && (
          <BestHands best={best} person={onSelect ? { players, character, onSelect } : null} />
        )}
      </div>
    </BentoCard>
  );
}

/**
 * The heading's figure, the one somebody acts on: whom the party is stopped
 * for and how long, else how many are hurt. How many travel together is trivia
 * the rows already show, so a fight named beside it takes its place (`quiet`);
 * an invitation alone on the roster is an offer, not company.
 */
function PartyBadge({
  hold,
  hurt,
  invited,
  together,
  now,
  quiet
}: {
  hold: PartyHold;
  hurt: number;
  invited: number;
  together: number;
  now: number;
  quiet: boolean;
}) {
  const waiting = waitByMember(hold).size;
  if (hold.stoppedAt !== null && waiting > 0) {
    const { limit } = hold;
    const waited =
      limit === null
        ? counted(now - hold.stoppedAt)
        : t('cards.party.waitedOf', {
            elapsed: counted(now - limit.at),
            limit: counted(limit.ms)
          });
    return (
      <>
        <span className="party-waited">{waited}</span>
        <span className="chip party-waiting">
          {t('cards.party.badge.waiting', { count: waiting })}
        </span>
      </>
    );
  }
  if (hurt > 0)
    return <span className="chip bad">{t('cards.party.badge.hurt', { count: hurt })}</span>;
  if (quiet) return null;
  if (together > 0)
    return <span className="chip off">{t('cards.party.badge.together', { count: together })}</span>;
  if (invited > 0)
    return <span className="chip off">{t('cards.party.badge.invited', { count: invited })}</span>;
  return null;
}

/**
 * This character's own row, from its prompt: the prompt repaints every few
 * hundred milliseconds and the party list is only as fresh as the last `par`.
 * Health and mana need the stat sheet's maxima to be a fraction, so each keeps
 * the party list's figure until one is known; resting is the prompt's once a
 * prompt has been read.
 */
function ownRow(character: CharacterState, member: PartyMember): PartyMember {
  if (!isSelf(character, member.name)) return member;
  const { hp, hpMax, mana, manaMax, resting, meditating } = character.vitals;
  const sheet = memberSheetOf(character.progress);
  const health = ratio(hp, hpMax);
  const magic = ratio(mana, manaMax);
  // The server's order on the listing: resting, then meditating, then poison,
  // which the prompt never shows and the character's own sentences do.
  const activity: PartyActivity | null = resting
    ? { state: 'resting' }
    : meditating
      ? { state: 'meditating' }
      : character.afflictions.poisoned === 'yes'
        ? { state: 'poisoned' }
        : null;
  return {
    ...member,
    health: health ?? member.health,
    mana: magic ?? member.mana,
    pool: character.vitals.manaType ?? member.pool,
    activity: character.lastStatusAt === null ? member.activity : activity,
    vitals: hp === null || hpMax === null ? member.vitals : { hp, hpMax, mana, manaMax },
    sheet: sheet ?? member.sheet
  };
}

/**
 * A member's class: this character's own off its stat sheet, anyone else's
 * off the listing, else the player record (`bg` states it). Unknown stays
 * unknown.
 */
function classOf(
  character: CharacterState,
  players: PlayerRegistry,
  member: PartyMember
): string | null {
  if (isSelf(character, member.name)) return character.className ?? member.className;
  return member.className ?? recordOf(players, member.name)?.className ?? null;
}

/** A sheet figure the footer names: who goes at a trap, a lock and a door. */
type HandFigure = 'traps' | 'picklocks' | 'strength';

/** The party's highest of each figure the footer names, and who holds it. */
type PartyBest = Readonly<Partial<Record<HandFigure, { name: string; value: number }>>>;

/** The party's highest of each footer figure, in one pass over the members whose sheet states it. */
function partyBest(members: readonly PartyMember[]): PartyBest {
  const best: Partial<Record<HandFigure, { name: string; value: number }>> = {};
  for (const member of members) {
    if (member.sheet === null) continue;
    for (const { key } of HANDS) {
      const value = member.sheet[key];
      const held = best[key];
      if (value !== null && (held === undefined || value > held.value)) {
        best[key] = { name: member.name, value };
      }
    }
  }
  return best;
}

/** What `partyBest` reads, as one string: a status line that moves nothing here keeps it. */
function sheetsKey(members: readonly PartyMember[]): string {
  return members
    .map((m) => `${m.name}:${m.sheet === null ? '' : HANDS.map((h) => m.sheet?.[h.key]).join('/')}`)
    .join(',');
}

/** The three hands the footer names, each with its glyph and the sheet figure it reads. */
const HANDS: ReadonlyArray<{ key: HandFigure; label: string; icon: IconName }> = [
  { key: 'traps', label: t('cards.party.stat.traps'), icon: 'eye' },
  { key: 'picklocks', label: t('cards.party.stat.picklocks'), icon: 'key' },
  { key: 'strength', label: t('cards.party.bash'), icon: 'hammer' }
];

/**
 * Who the party has for a trap, a lock and a door: the best Traps, Picklocks
 * and Strength among the members whose sheet states one. The question those
 * three figures answer, asked once for the party.
 */
function BestHands({ best, person }: { best: PartyBest; person: PersonOpener | null }) {
  return (
    <div className="party-best from-medium">
      {HANDS.map(({ key, label, icon }) => {
        const found = best[key];
        return (
          <span className="party-hand" data-known={found !== undefined} key={key} title={label}>
            <Icon name={icon} />
            <em>{label}</em>
            {found === undefined ? (
              <b>{t('cards.party.sheetUnknown')}</b>
            ) : (
              <>
                <EntityName className="party-hand-name" name={found.name} person={person} />
                <b>{found.value}</b>
              </>
            )}
          </span>
        );
      })}
    </div>
  );
}

/**
 * A member's entry in `engaged` or `threatened`, matched by name as either
 * source spells it, or undefined once the sighting is older than
 * `fightingFreshMs`.
 */
function freshSighting<T extends { at: number }>(
  seen: Readonly<Record<string, T>>,
  name: string,
  now: number
): T | undefined {
  const key = Object.keys(seen).find((entry) => entry.toLowerCase() === name.toLowerCase());
  const entry = key === undefined ? undefined : seen[key];
  return entry && now - entry.at <= tuning().fightingFreshMs ? entry : undefined;
}

/** What a member was last seen fighting, or null once the sighting is stale. */
function fightingOf(character: CharacterState, name: string, now: number): PartySighting | null {
  const seen = freshSighting(character.party.engaged, name, now);
  if (!seen) return null;
  return seen.kind === 'room'
    ? { name: t('cards.party.everyone'), said: t('cards.party.fightingRoom'), monster: false }
    : {
        name: seen.target,
        said: t('cards.party.fighting', { target: seen.target }),
        monster: true
      };
}

/**
 * The fight two or more members share, the most common one, or null. The card
 * names it once above the roster and each of those members wears only the
 * sword, so a party on one monster has one pill above the ranks and a sword
 * on each row.
 */
function sharedFight(fights: ReadonlyMap<string, PartySighting | null>): PartySighting | null {
  const counts = new Map<string, { fight: PartySighting; count: number }>();
  for (const fight of fights.values()) {
    if (fight === null) continue;
    const held = counts.get(fight.said);
    counts.set(fight.said, { fight, count: (held?.count ?? 0) + 1 });
  }
  let shared: PartySighting | null = null;
  let most = 1;
  for (const { fight, count } of counts.values()) {
    if (count > most) {
      shared = fight;
      most = count;
    }
  }
  return shared;
}

/** The monster last seen hitting a member, or null once the sighting is stale. */
function hitByOf(character: CharacterState, name: string, now: number): PartySighting | null {
  const seen = freshSighting(character.party.threatened, name, now);
  return seen
    ? { name: seen.target, said: t('cards.party.hitBy', { target: seen.target }), monster: true }
    : null;
}

export default memo(PartyCard);
