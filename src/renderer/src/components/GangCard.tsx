import { memo, useMemo, type CSSProperties } from 'react';

import BentoCard, { type CardChrome, type CardTab } from './BentoCard';
import CardTable, { type Column } from './CardTable';
import EntityName, { type Inspect } from './EntityName';
import RemoteList from './RemoteList';
import Dot from './viz/Dot';
import Kpi from './viz/Kpi';
import Ring from './viz/Ring';
import { t } from '../lib/i18n';
import { membersOf, type Member } from '../lib/gangs';
import { PlayerName } from '../lib/players';
import type { PopoverAnchor } from '../lib/popover';
import { ownGang, type CharacterState } from '@shared/character';
import { playerKey, type PlayerRegistry } from '@shared/players';
import type { RemotesConfig } from '@shared/config';
import type { SessionId } from '@shared/ipc';
import {
  ACTIONABLE_REMOTES,
  GRANTABLE_REMOTES,
  type RemoteName,
  type RemoteStance
} from '@shared/remotes';

export interface GangCardProps extends CardChrome {
  character: CharacterState;
  /** The character's registry, pushed apart from it; `bg` writes the members' rows there. */
  players: PlayerRegistry;
  /** Which character's table this is, so its sort is remembered per character. */
  session: SessionId;
  /** This character's resolved `automation.remotes`. */
  remotes: RemotesConfig;
  /**
   * The gang's whole list, written to the character's own options file.
   *
   * The whole list rather than one remote at a time, because *Allow all* is one
   * press: twenty writes would be twenty rewrites of the same YAML racing each
   * other, and the last to land would win.
   */
  onSetGangRemotes(remotes: RemoteName[]): void;
  /** Whether the gangpath is answered on at all. */
  onSetGangpath(on: boolean): void;
  /** A member's name clicked: the Player flyout on them, beside the row. */
  onSelect?(name: string, anchor: PopoverAnchor): void;
  /** A member's race or class clicked: the realm's answer, beside it. */
  inspect?: Inspect;
  /** Whoever the flyout is about, as `playerKey` files them, so the row is marked. */
  subject?: string | null;
  /**
   * Sends a command as though typed. Only `bg`, and only from the button — see
   * the listing note on the card for why this is asked for rather than polled.
   */
  ask?(command: string): void;
}

/**
 * The gang, and what anybody in it may ask this character for.
 *
 * ## Why a card and not a settings page
 *
 * The gang list is the one permission whose *subject* the client learns from
 * the wire rather than from a form. Which gang this character is in comes off
 * the `who` listing; who else is in it comes off the same listing; and both
 * change while somebody is playing. A screen you have to leave the game to open
 * cannot state any of that, and the list would read as an abstract set of
 * checkboxes with nothing saying who it currently applies to.
 *
 * So the card carries three things that belong together: **which gang**, **who
 * is in it right now**, and **what they may ask for**. The same list is also on
 * the settings screen, through the same component, for a character that is not
 * connected — a permission reachable only while logged in is one you cannot set
 * up in advance.
 *
 * ## Two faces: who they are, then what they may do
 *
 * The permission grid used to sit under the member list on one face, which put
 * fifty-seven rows of controls between the reader and the question the card is
 * usually opened for — *who is in my gang, and are they on*. They are two
 * questions asked at different times: membership is watched while playing, and
 * permissions are set once and revisited rarely. So `MEMBERS` is the card and
 * `REMOTES` is the second face, which is also the order the card is read in.
 *
 * ## Where the members come from, and why there is a button
 *
 * **`who` cannot answer this.** Its row carries a name, a *rank title*, an
 * alignment and a gang — no level, no race, no class — and the rank title is
 * not the class: one capture has a character whose `who` row reads `Monk` and
 * whose description reads `Mystic`, and `Monk` is not a class the realm data
 * contains at all. `who` also lists who is *logged in*, so a gang member who is
 * not has no row in it and there is no absence to notice.
 *
 * `bg` with no argument answers all of it — the whole membership, each row
 * marked online or not, with a level, a race, a class and the leader's mark.
 * That is the listing this card is built on.
 *
 * It is **asked for, never polled.** A gang's membership changes on the scale
 * of days, so a poll would spend from the command budget walking and fighting
 * spend from to re-learn something that has not changed. And the command is
 * sharp: `bg <anything>` broadcasts that text to the entire gang, so the bare
 * form is the one this client sends and it sends it only when somebody presses
 * the button.
 *
 * Until it is pressed the table falls back to the roster, which knows who is
 * *online* and in this gang and nothing else — so the level, race and class
 * columns are honestly blank rather than absent, and the card says which of the
 * two it is showing.
 *
 * ## One list, and the consequence is said out loud
 *
 * `automation.remotes.gang` is a single list meaning *whichever gang this
 * character is in*, not a map keyed by gang name. A character is in one gang at
 * a time and this card shows that gang, so a second key would be a distinction
 * the surface cannot make. The cost is real and is therefore printed on the
 * card rather than buried: leave this gang for another and the new one inherits
 * the list.
 *
 * ## Unknown is not "no gang"
 *
 * `ownGang` returns `undefined` while nothing has said, `null` for a row a
 * listing wrote in full with no gang on it, and a name otherwise. The card
 * states all three differently, because they need different actions from the
 * reader: type `who`, there is nothing to configure, or here is the list. A
 * card that drew an unknown gang as "no gang" would be telling somebody their
 * grant is inert when it may be live the moment a listing arrives.
 */
function GangCard({
  character,
  players,
  session,
  remotes,
  onSetGangRemotes,
  onSetGangpath,
  onSelect,
  inspect,
  subject,
  ask,
  ...chrome
}: GangCardProps) {
  const gang = ownGang(character);

  /*
   * Everybody in this gang. The assembly is `lib/gangs.ts` rather than here,
   * because the same question is asked of *another* gang the moment one is
   * clicked in the console — and two copies of it would have the card and the
   * flyout disagreeing about who is in a gang.
   */
  const members = useMemo<Member[]>(
    () => (gang === undefined || gang === null ? [] : membersOf(players, character, gang)),
    [players, character, gang]
  );

  /* Whether anything here came from a `bg` listing, which is what the level,
     race and class columns are filled from. Drives the note under the table. */
  const listed = members.some((row) => !row.rosterOnly);
  const online = members.filter((row) => row.online).length;
  /* The highest level a listing stated, which each level's hairline is drawn
     against; null while no level is known. */
  const topLevel = members.reduce<number | null>(
    (top, row) => (row.level === null ? top : Math.max(top ?? 0, row.level)),
    null
  );
  /* The arcs by value, so the memoised ring redraws only when a count moves. */
  const share = members.length === 0 ? null : online / members.length;
  const ringArcs = useMemo(() => [{ fraction: share, tone: 'ok' as const }], [share]);
  const allowed = useMemo(() => new Set(remotes.gang), [remotes.gang]);
  const granted = GRANTABLE_REMOTES.filter((name) => allowed.has(name)).length;
  const levels = members.flatMap((row) => (row.level === null ? [] : [row.level]));

  const badge =
    granted > 0 ? (
      <span className="chip on">{t('cards.gang.badge.allowed', { count: granted })}</span>
    ) : (
      <span className="chip off">{t('cards.gang.badge.none')}</span>
    );

  const columns: ReadonlyArray<Column<Member>> = [
    {
      id: 'name',
      label: t('cards.realm.column.name'),
      wide: true,
      value: (row) => row.name,
      cell: (row) => (
        <span className="gang-who">
          {/* On or not before everything else, so the column reads at a glance;
              the Status column says it in words where the card is large. */}
          <Dot
            hollow={!row.online}
            label={row.online ? t('cards.gang.online') : t('cards.gang.offline')}
            tone={row.online ? 'ok' : 'quiet'}
          />
          {/* The leader's mark, before the name, so the column still starts in
              one place: a star drawn after a name of variable length is a mark
              nobody can scan down. Titled, because a glyph states nothing on
              its own — §6 forbids saying anything by appearance alone. */}
          {row.rank === null ? null : (
            <span className="gang-rank" title={t('cards.gang.rankTooltip', { rank: row.rank })}>
              {row.rank === 'Leader' ? '★' : '☆'}
            </span>
          )}
          {/* This character's own name stays text: its card is the rail, and a
              flyout about yourself would open on an empty registry entry — the
              listings' own rule, applied here now that the row is drawn. */}
          {onSelect && !row.self ? (
            <PlayerName className="name" name={row.name} onSelect={onSelect} self={false} />
          ) : (
            row.name
          )}
        </span>
      )
    },
    {
      id: 'level',
      label: t('cards.gang.column.level'),
      // Small, a member is a name and whether they are on (`lib/cardSize.ts`).
      from: 'medium',
      numeric: true,
      value: (row) => row.level,
      /* Large, a hairline under the figure against the gang's highest level. */
      cell: (row) =>
        row.level === null ? (
          <span className="quiet-note">—</span>
        ) : (
          <span
            className="gang-level"
            style={{ '--share': topLevel ? row.level / topLevel : 0 } as CSSProperties}
          >
            {row.level}
            <i aria-hidden="true" />
          </span>
        )
    },
    {
      id: 'race',
      label: t('cards.gang.column.race'),
      from: 'medium',
      value: (row) => row.race,
      cell: (row) =>
        row.race === null ? (
          <span className="quiet-note">—</span>
        ) : (
          <EntityName inspect={inspect} name={row.race} />
        )
    },
    {
      id: 'class',
      label: t('cards.gang.column.class'),
      from: 'medium',
      value: (row) => row.className,
      cell: (row) =>
        row.className === null ? (
          <span className="quiet-note">—</span>
        ) : (
          <EntityName inspect={inspect} name={row.className} />
        )
    },
    {
      id: 'online',
      label: t('cards.gang.column.online'),
      // The dot before each name says it below large.
      from: 'large',
      /* Sorted by the word, so pointing the column puts one group together
         rather than interleaving them; the card's own order already leads with
         the online half. */
      value: (row) => (row.online ? t('cards.gang.online') : t('cards.gang.offline')),
      cell: (row) =>
        row.online ? (
          <span className="chip on">{t('cards.gang.online')}</span>
        ) : (
          <span className="chip off">{t('cards.gang.offline')}</span>
        )
    }
  ];

  const membersFace = (
    <>
      {/*
        Which gang, and how much of it is on: a ring of the members online
        around their count, the gang's name beside it, and which listing the
        table is drawn from under the name, because the two answer different
        questions and the columns look identical either way. Without the
        button pressed this is who is *online* in the gang; with it, the
        membership.
      */}
      <div className="gang-summary from-medium">
        <Ring
          arcs={ringArcs}
          label={t('cards.gang.fromListing', { online, total: members.length })}
        >
          {members.length === 0 ? '—' : online}
        </Ring>
        <div className="gang-summary-text">
          <em>{t('cards.gang.title')}</em>
          <b className={gang === undefined || gang === null ? 'inert' : undefined}>{gang ?? '—'}</b>
          {gang === undefined || gang === null ? null : (
            <small>
              {listed
                ? t('cards.gang.fromListing', { online, total: members.length })
                : t('cards.gang.fromRoster')}
            </small>
          )}
        </div>
      </div>

      {/*
        Large, the figures the table adds up to: who is on, the levels a gang
        list stated, and how much the other face lets them ask for.
      */}
      {gang === undefined || gang === null ? null : (
        <div className="kpis gang-figures from-large">
          <Kpi
            hint={t('cards.gang.figures.onlineOf', { total: members.length })}
            label={t('cards.gang.figures.online')}
            tone={online > 0 ? 'ok' : undefined}
            value={online}
          />
          <Kpi
            hint={
              levels.length === 0
                ? undefined
                : t('cards.gang.figures.levelRange', {
                    low: Math.min(...levels),
                    high: Math.max(...levels)
                  })
            }
            label={t('cards.gang.figures.level')}
            value={
              levels.length === 0
                ? null
                : Math.round(levels.reduce((sum, level) => sum + level, 0) / levels.length)
            }
          />
          <Kpi
            hint={t('cards.gang.figures.remotesOf', { total: GRANTABLE_REMOTES.length })}
            label={t('cards.gang.figures.remotes')}
            tone={granted > 0 ? 'accent' : undefined}
            value={granted}
          />
        </div>
      )}

      {/*
        Said before the list, in the order somebody reads: whether anything the
        other face grants can take effect at all, then whether this character is
        in a gang for any of it to apply to.
      */}
      {!remotes.enabled ? <p className="settings-warn">{t('cards.gang.offWarning')}</p> : null}
      {gang === undefined ? (
        <p className="settings-warn">{t('cards.gang.unknownGang')}</p>
      ) : gang === null ? (
        <p className="settings-warn">{t('cards.gang.noGang')}</p>
      ) : null}

      {/*
        A listing that lost a row says so. The server's own count and the rows
        it printed are the same number by construction, so a gap is a row this
        client could not read — and a table quietly one member short is the
        silent shrink the party roster already has scar tissue from. Said out
        loud rather than swallowed, which is what this project asks of anything
        that declines.
      */}
      {character.gangListing?.short == null ? null : (
        <p className="settings-warn">
          {t('cards.gang.shortListing', {
            expected: character.gangListing.short,
            read: character.gangListing.expected
          })}
        </p>
      )}

      <CardTable
        caption={t('cards.gang.tableCaption')}
        className="gang-table"
        columns={columns}
        find={t('cards.gang.find')}
        empty={
          gang === undefined || gang === null
            ? t('cards.gang.noGangMembers')
            : t('cards.gang.noMembers', { gang })
        }
        keyOf={(row) => playerKey(row.name)}
        name="gang"
        returnFocus={chrome.returnFocus}
        /* The selection marks the **row**, in the listings' own recipe
           (`tr[data-selected]`), never the name — the rule the Realm and
           Players cards already keep. Set on a span it matched no rule at all,
           so clicking a name opened the flyout and marked nothing. */
        rowAttrs={(row) => ({
          'data-offline': row.online ? undefined : 'true',
          'data-selected': playerKey(row.name) === subject ? 'true' : undefined
        })}
        rows={members}
        session={session}
      />
    </>
  );

  const remotesFace = (
    <>
      {/*
        The switch, above the list it governs. A gang grant that nobody can use
        from the gang's own channel is the "setting somebody changes and then
        waits to see work" failure, so the two are on one face and in that
        order.
      */}
      <label className="gang-gangpath">
        <input
          checked={remotes.gangpath}
          onChange={(event) => onSetGangpath(event.target.checked)}
          type="checkbox"
        />
        <span>{t('cards.gang.gangpathLabel')}</span>
      </label>
      <p className="settings-note">{t('cards.gang.gangpathHint')}</p>

      {!remotes.enabled ? <p className="settings-warn">{t('cards.gang.offWarning')}</p> : null}
      {gang === undefined ? (
        <p className="settings-warn">{t('cards.gang.unknownGang')}</p>
      ) : gang === null ? (
        <p className="settings-warn">{t('cards.gang.noGang')}</p>
      ) : (
        <p className="settings-note">{t('cards.gang.switchWarning', { gang })}</p>
      )}

      <div className="scroller">
        {/*
          Every remote a grant can carry as one square each, lit where the gang
          may send it: how much is shared, before the rows.
        */}
        <figure className="gang-grants from-medium">
          <figcaption>
            {t('cards.gang.grantsCount', { allowed: granted, total: GRANTABLE_REMOTES.length })}
          </figcaption>
          <ul aria-hidden="true" className="gang-grants-grid">
            {GRANTABLE_REMOTES.map((name) => (
              <li data-on={allowed.has(name) ? 'true' : undefined} key={name} title={`@${name}`} />
            ))}
          </ul>
        </figure>
        <h4 className="gang-legend">
          {gang === undefined || gang === null
            ? t('cards.gang.legendUnknown')
            : t('cards.gang.legend', { gang })}
        </h4>
        <RemoteList
          allow={remotes.gang}
          mode="gang"
          onSet={(remote: RemoteName, stance: RemoteStance) =>
            onSetGangRemotes(
              stance === 'allow'
                ? [...remotes.gang, remote]
                : remotes.gang.filter((entry) => entry !== remote)
            )
          }
          onSetAll={(stance) => onSetGangRemotes(stance === 'allow' ? [...ACTIONABLE_REMOTES] : [])}
          returnFocus={chrome.returnFocus}
          subject={gang ?? t('cards.gang.legendUnknown')}
        />
      </div>
    </>
  );

  /* Each face copies what it shows: the members, or the grant. Copying the
     grant while the table is on screen would put something the reader cannot
     see on the clipboard, which is the one thing the copy rule forbids. */
  const tabs: CardTab[] = [
    {
      id: 'members',
      label: t('cards.gang.title'),
      content: membersFace,
      paned: true,
      copyText: () =>
        members.length === 0
          ? '—'
          : members
              .map((row) =>
                [
                  row.rank === null ? '' : `[${row.rank}] `,
                  row.name,
                  row.level === null ? '' : ` ${row.level}`,
                  row.race === null ? '' : ` ${row.race}`,
                  row.className === null ? '' : ` ${row.className}`,
                  row.online ? ` — ${t('cards.gang.online')}` : ` — ${t('cards.gang.offline')}`
                ].join('')
              )
              .join('\n')
    },
    {
      id: 'remotes',
      label: t('cards.gang.tabRemotes'),
      content: remotesFace,
      paned: true,
      copyText: () =>
        `${gang === undefined ? '?' : (gang ?? '—')}: ${
          remotes.gang.map((name) => `@${name}`).join(', ') || '—'
        }`
    }
  ];

  return (
    <BentoCard
      {...chrome}
      actions={
        /*
         * Only while in-game and only while there is a gang to ask about:
         * `bg` is refused outright by the server for a gangless character, so
         * offering it would be a button whose only outcome is a refusal.
         */
        ask && character.phase === 'in-game' && gang !== undefined && gang !== null
          ? [
              {
                id: 'bg',
                label: t('cards.gang.actions.askMembersTooltip'),
                name: t('cards.gang.actions.askMembers'),
                icon: 'users',
                run: () => ask('bg')
              }
            ]
          : undefined
      }
      badge={badge}
      className="gang-card"
      tabs={tabs}
      title={t('cards.gang.title')}
    />
  );
}

/** What a `bg` listing established about somebody, as a row. */

export default memo(GangCard);
