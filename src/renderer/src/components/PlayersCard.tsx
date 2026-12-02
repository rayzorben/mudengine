import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import { t } from '../lib/i18n';
import { GangName } from '../lib/gangs';
import { ago, AGO_GRAIN_SECONDS, place, PlayerName, standingRank } from '../lib/players';
import type { PopoverAnchor } from '../lib/popover';
import { useShares, type SharedControlApi } from '../hooks/useShares';

import BentoCard, { type CardChrome } from './BentoCard';
import CardTable, { type Column } from './CardTable';
import { RoomName } from './EntityName';
import PlayerLevel from './PlayerLevel';
import SharedCharacters from './SharedCharacters';
import type { Facet } from './ListTools';
import Histogram, { type HistogramSeries } from './viz/Histogram';
import Recency from './viz/Recency';
import { isHostile } from '@shared/character';
import { knownPlayers, playerKey, type PlayerRecord, type PlayerRegistry } from '@shared/players';
import type { SessionId } from '@shared/ipc';
import { errorMessage } from '@shared/values';

export interface PlayersCardProps extends CardChrome {
  /**
   * The registry, and not the character: a status line replaces the character
   * and not this, so the listing redraws when somebody's record moves and not
   * ten times a second in a fight (todo 730).
   */
  players: PlayerRegistry;
  /**
   * This character's own level, a figure and not the character, for the same
   * reason: each row's level is tinted against it. Null while unknown.
   */
  ownLevel: number | null;
  /** Whether the character is in the realm, for what an empty listing says. */
  inGame: boolean;
  /** Which character's knowledge this is, so its filters and sort are remembered per character. */
  session: SessionId;
  /** The name the Player flyout is about, lower-cased, so this row can say so. */
  subject: string | null;
  /** A name clicked, and where: the Player flyout slides out beside this card. */
  onSelect(name: string, anchor: PopoverAnchor): void;
  /** A gang clicked, and where: the Gang flyout slides out beside this card. */
  onSelectGang?(gang: string, anchor: PopoverAnchor): void;
  /** Opens the route panel at a person's last room. Null on a pinned float, which cannot. */
  goToRoom?: ((room: string) => void) | null;
  /** The characters other players share with this one, read and followed here (`SharedCharacters`). */
  shares: SharedControlApi;
}

/**
 * The four groups the listing can be cut into, and they are about **reach, not
 * standing**.
 *
 * The Realm card already cuts by alignment; repeating that here would be the
 * same question asked twice, and the rule is one filtering dimension per table.
 * The question this card exists for is different — *who can talk to this
 * character, and who has been trying* — so the chips answer that.
 */
const GROUPS: readonly Facet[] = [
  { id: 'here', label: t('cards.players.facet.here') },
  { id: 'party', label: t('cards.player.chip.party') },
  { id: 'asking', label: t('cards.players.facet.asking'), level: 'warning' },
  { id: 'gone', label: t('cards.players.facet.gone') }
];

/*
 * `gone` is labelled *offline* — not in the realm now — rather than a claim
 * that they left: the registry is seeded from the realm's book, so somebody in
 * it may never have crossed this character's path at all.
 */
function groupOf(record: PlayerRecord): string {
  if (record.commandsSent > 0) return 'asking';
  if (record.inParty) return 'party';
  return record.online ? 'here' : 'gone';
}

/** How many levels one column of the level chart covers. */
const LEVEL_BAND = 5;

interface LevelSpread {
  /** Players in each band, lowest band first. */
  counts: number[];
  low: number;
  high: number;
  known: number;
}

/**
 * How the players whose level a gang list stated spread over the levels, in
 * bands of five; null while nobody's level is known. A player with no level
 * is left out rather than counted as level 0.
 */
function levelSpread(players: readonly PlayerRecord[]): LevelSpread | null {
  const levels = players.flatMap((record) => (record.level === null ? [] : [record.level]));
  if (levels.length === 0) return null;
  const low = Math.floor(Math.min(...levels) / LEVEL_BAND) * LEVEL_BAND;
  const high = Math.max(...levels);
  const counts = Array.from({ length: Math.floor((high - low) / LEVEL_BAND) + 1 }, () => 0);
  for (const level of levels) {
    const band = Math.floor((level - low) / LEVEL_BAND);
    counts[band] = (counts[band] ?? 0) + 1;
  }
  return { counts, low, high, known: levels.length };
}

/**
 * The chart's columns, with the band this character's own level falls in drawn
 * in the accent and the rest quiet. One accent series while the own level is
 * unknown or outside every band, so nothing is marked on a guess.
 */
function levelSeries(spread: LevelSpread, ownLevel: number | null): HistogramSeries[] {
  const own = ownLevel === null ? -1 : Math.floor((ownLevel - spread.low) / LEVEL_BAND);
  if (own < 0 || own >= spread.counts.length) {
    return [{ key: 'level', tone: 'accent', values: spread.counts }];
  }
  return [
    {
      key: 'others',
      tone: 'quiet',
      values: spread.counts.map((n, band) => (band === own ? 0 : n))
    },
    { key: 'own', tone: 'accent', values: spread.counts.map((n, band) => (band === own ? n : 0)) }
  ];
}

/** What the chip on somebody who sent an `@` command says: the command and how long ago. */
function asked(record: PlayerRecord, now: number): string {
  return record.lastCommand === null || record.lastCommandAt === null
    ? t('cards.players.facet.asking')
    : t('cards.players.asked', {
        command: record.lastCommand,
        when: ago(record.lastCommandAt, now)
      });
}

/**
 * Everyone any character on this realm has seen, and who is here now.
 *
 * The sibling of the Realm card, and the difference between them is the
 * *question*, not the population. Realm is the listing the server maintains,
 * cut by what the realm thinks of somebody — who is dangerous. This is what
 * every character on the realm has accumulated — kept after somebody walks
 * out, shared between characters and across restarts (`PlayerBook`) — cut by
 * reach: who can talk to this character, and who has been trying. Two cards
 * rather than two faces of one because a table takes one filtering dimension,
 * and because both are read at once by somebody deciding whether to stay.
 *
 * ## What it does not do
 *
 * It asks the server for nothing. Every fact here arrived on a broadcast, a
 * listing or a room some character on this realm was in anyway; a card that
 * sent `who` to fill itself in would spend from the budget walking and
 * fighting spend from, once per glance.
 *
 * ## A name is a control
 *
 * Clicking one slides the Player flyout out on that person, which is where the
 * numbers, the last sighting and the `@` gate live. This card answers *who*,
 * and the card it opens answers *what about them*.
 *
 * ## A person is two lines, and still a table row
 *
 * The level square, then who they are over where they were last seen
 * (user, 2026-12-02). Each fact stays a column of `CardTable`, so it sorts and
 * is found as before; the stylesheet lays a row's cells out as the two lines
 * (`.player-list`), and the headings are the row of sorts above them.
 */
function PlayersCard({
  players: registry,
  ownLevel,
  inGame,
  session,
  subject,
  onSelect,
  onSelectGang,
  goToRoom,
  shares,
  ...chrome
}: PlayersCardProps) {
  const players = useMemo(() => knownPlayers(registry), [registry]);
  const { sheets } = useShares(shares, session);
  // Opening a shared character's terminal; main's refusal stays under the list until the next press.
  const [controlRefused, setControlRefused] = useState<string | null>(null);
  const control = useCallback(
    (name: string) => {
      shares
        .controlOpen(session, name)
        .then(setControlRefused, (error: unknown) => setControlRefused(errorMessage(error)));
    },
    [shares, session]
  );
  /*
   * The ages are this card's own clock, since nothing it is handed moves on a
   * status line (`mudengine-ui` › *a number that ticks is not state*): read
   * afresh when a record moves, and stepped at `ago`'s finest grain between,
   * so `just now` does not stand for minutes through a quiet fight.
   */
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!inGame) return;
    const timer = window.setInterval(() => setTick((n) => n + 1), AGO_GRAIN_SECONDS * 1000);
    return () => window.clearInterval(timer);
  }, [inGame]);
  const now = useMemo(() => Date.now(), [registry, tick]);
  const asking = players.filter((record) => record.commandsSent > 0).length;
  const spread = useMemo(() => levelSpread(players), [players]);
  const spreadSeries = useMemo(
    () => (spread === null ? [] : levelSeries(spread, ownLevel)),
    [spread, ownLevel]
  );

  /*
   * The badge reports the actionable number. Somebody trying to drive this
   * character is worth a glance; a count of everybody ever seen is trivia, and
   * the table's own `12 of 40` line already states the total when it matters.
   */
  const badge =
    asking > 0 ? (
      <span className="chip warn">{t('cards.players.badge.asking', { asking })}</span>
    ) : (
      <span className="chip off">{t('cards.players.badge.known', { count: players.length })}</span>
    );

  // In the order the headings read; where each cell sits in a row is the stylesheet's.
  const columns: Column<PlayerRecord>[] = [
    {
      id: 'level',
      label: t('cards.player.detail.level'),
      value: (record) => record.level,
      cell: (record) => <PlayerLevel level={record.level} online={record.online} own={ownLevel} />
    },
    {
      id: 'name',
      label: t('cards.realm.column.name'),
      value: (record) => record.name,
      /*
       * The name is the control that selects somebody, following the Room and
       * Carrying cards — the shared `PlayerName` cell, so this listing and the
       * Realm card's cannot drift apart. The chips beside it say why the row
       * is in its group: in the party, or sent an `@` command and which.
       */
      cell: (record) => (
        <span className="player-who">
          <PlayerName
            className="player-name"
            name={record.name}
            offline={!record.online}
            onSelect={onSelect}
          />
          {record.inParty && <span className="chip">{t('cards.player.chip.party')}</span>}
          {record.commandsSent > 0 && <span className="chip warn">{asked(record, now)}</span>}
        </span>
      )
    },
    {
      id: 'class',
      label: t('cards.player.detail.class'),
      // Small, a person is a level, a name and when they were last seen; each
      // size up adds what the client has learned of them (`lib/cardSize.ts`).
      from: 'medium',
      value: (record) => record.className,
      cell: (record) => record.className
    },
    {
      id: 'alignment',
      label: t('cards.realm.column.standing'),
      from: 'large',
      // The realm's own ranking, as on the Realm card, and its own word.
      value: (record) => standingRank(record.alignment),
      cell: (record) => record.alignment
    },
    {
      id: 'where',
      label: t('cards.player.detail.where'),
      from: 'medium',
      value: (record) => record.lastRoomName ?? record.lastRoom,
      cell: (record) => (
        <RoomName className="player-where" open={goToRoom} room={record.lastRoom}>
          {place(record)}
        </RoomName>
      )
    },
    {
      id: 'gang',
      label: t('cards.realm.column.gang'),
      from: 'large',
      value: (record) => record.gang,
      cell: (record) =>
        record.gang === null ? null : (
          <GangName className="player-gang" gang={record.gang} onSelect={onSelectGang} />
        )
    },
    {
      id: 'seen',
      /*
       * When they were last seen **in a room**, which is what the column
       * beside it is the answer to — not `lastSeen`, which moves for a
       * telepath, a `who` and a party listing alike.
       *
       * The two were the same column for a while and the pairing was a lie a
       * reader acts on: `Rand — not seen in a room — 1m ago` says in one row
       * that this client has never placed him and that it placed him a minute
       * ago. The flyout has always kept the two apart (`Last online` over
       * `Last seen`); this is the listing catching up with it.
       *
       * Sorted by the timestamp and shown as the phrase: sorting by "just now"
       * alphabetically would put an hour ago above a second ago. A record with
       * no room sighting at all sorts as the oldest thing there is rather than
       * as the newest, which is what a bare `?? 0` would do only by luck — it
       * is said here on purpose.
       */
      label: t('cards.players.column.seen'),
      value: (record) => record.lastRoomAt ?? 0,
      /* The pips go out one by one with the sighting's age, so a column of
         them shows at a glance who was seen lately; the words stay beside. */
      cell: (record) => (
        <span className="player-when">
          <Recency at={record.lastRoomAt} now={now} tone={record.online ? 'ok' : 'quiet'} />
          {record.lastRoomAt === null ? (
            <span className="player-seen quiet-note">{t('cards.player.neverInRoom')}</span>
          ) : (
            <span className="player-seen">{ago(record.lastRoomAt, now)}</span>
          )}
        </span>
      )
    }
  ];

  return (
    <BentoCard
      {...chrome}
      badge={badge}
      className="players-card"
      paned
      title={t('cards.players.title')}
    >
      <SharedCharacters
        onControl={control}
        onSelect={onSelect}
        refused={controlRefused}
        sheets={sheets}
      />
      {/*
        Large, how the levels a gang list stated spread, in bands of five,
        with this character's own band marked: whether the people about are
        above this character or below it.
      */}
      {spread === null ? null : (
        <figure className="players-levels from-large">
          <figcaption>
            <span>{t('cards.players.levelsHeading')}</span>
            <span className="quiet-note">
              {ownLevel === null
                ? t('cards.players.levelsRange', {
                    low: spread.low,
                    high: spread.high,
                    known: spread.known
                  })
                : t('cards.players.levelsRangeOwn', {
                    low: spread.low,
                    high: spread.high,
                    known: spread.known,
                    own: ownLevel
                  })}
            </span>
          </figcaption>
          <div className="players-levels-chart">
            <Histogram label={t('cards.players.levelsHeading')} series={spreadSeries} />
          </div>
        </figure>
      )}
      <CardTable
        caption={t('cards.players.caption')}
        className="player-list"
        columns={columns}
        empty={inGame ? t('cards.players.emptyInGame') : t('cards.realm.emptyOffline')}
        facetOf={groupOf}
        facets={GROUPS}
        find={t('cards.realm.findPlaceholder')}
        keyOf={(record) => record.name}
        name="players"
        returnFocus={chrome.returnFocus}
        rowAttrs={(record) => ({
          'data-selected': playerKey(record.name) === subject ? 'true' : undefined,
          'data-offline': record.online ? undefined : 'true',
          'data-hostile': isHostile(record.alignment) ? 'true' : undefined,
          'data-asking': record.commandsSent > 0 ? 'true' : undefined
        })}
        rows={players}
        session={session}
      />
    </BentoCard>
  );
}

export default memo(PlayersCard);
