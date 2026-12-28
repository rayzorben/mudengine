import { Fragment, memo, useMemo, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import AppMark from './AppMark';
import CharacterBadge, { type PortraitApi } from './CharacterBadge';
import ClosedCharacters from './ClosedCharacters';
import ExpRatePill from './ExpRatePill';
import TabGroups from './TabGroups';
import HpTrack from './HpTrack';
import Icon from './Icon';
import LevelWaitingBadge from './LevelWaitingBadge';
import NewCharacterButton from './NewCharacterButton';
import RemoteTabs, { type RemoteTabsApi } from './RemoteTabs';
import AwayTabs from './AwayTabs';
import { SideTabFace, SideTabText } from './SideTab';
import TabKeys, { type TabKeysApi } from './TabKeys';
import { useTabPlaces, type RailPanes, type TabPlacesApi } from '../hooks/useTabPlaces';
import { useRemoteCharacters } from '../hooks/useRemoteCharacters';
import type { SharesApi } from '../lib/shares';
import { reordered } from '../lib/reorder';

import type { VitalsUiConfig } from '@shared/config';
import type { ProfileSummary, SessionId, SessionSummary } from '@shared/ipc';
import type { AutomationSnapshot } from '@shared/automation';
import { paceBehind } from '@shared/expPace';
import type { CombatTally } from '@shared/tally';
import { TAB_KEYS } from '@shared/keys';
import { keepFocus } from '../lib/focus';
import { clientChord } from '../lib/platform';
import { ownTabs } from '../lib/roster';
import { useTabDrag } from '../hooks/useTabDrag';
import { t } from '../lib/i18n';
import { sideCharacter } from '../lib/sideCharacter';
import { sideMarks, standingMark, tabMark, type MarkedView } from '../lib/tabMark';
import { connectionDown } from '@shared/types';

/**
 * Which edge the rail takes.
 *
 * `left` and `right` are the same rail mirrored — the tabs stack either way and
 * there is room for words — so everything inside the rail asks *stacked or
 * across*, never which of the two sides it is. Only the marker on the active
 * tab knows the difference, because it sits on the edge nearest the console.
 */
export type RailSide = 'top' | 'left' | 'right';

/** What the rail needs to know about a character it is not showing. */
export interface RailView extends MarkedView {
  /** The Stats card's baseline, so the portrait's exp/hr is the card's figure. */
  statsBase: CombatTally | null;
  /** Its exp against its usual pace, for the pill (`AutomationSnapshot.pace`). */
  automation: Pick<AutomationSnapshot, 'pace'>;
}

export interface TabRailProps extends TabKeysApi {
  sessions: SessionSummary[];
  views: Record<SessionId, RailView>;
  active: SessionId;
  side: RailSide;
  /** Where the circles' portraits come from, and the characters shared with these (`RemoteTabs`). */
  api: PortraitApi & SharesApi & RemoteTabsApi & TabPlacesApi;
  /** This window's panes, for the keys that put a character beside the console or take it out. */
  panes: RailPanes;
  /** Lead the head with the client's mark (`ui.showLogo`), above the circles; an offered build draws it regardless. */
  showLogo: boolean;
  thresholds: VitalsUiConfig;
  /**
   * The ceiling each character rests to — `automation.health.restTo`, resolved
   * for that character, as a fraction. 0 is the single sit-down at the floor.
   *
   * A function rather than a value because the rail draws every character at
   * once and each resolves its own: the whole point of the rail is the three
   * characters nobody is looking at, so one figure for all four would be the
   * shown character's answer printed on somebody else's tab.
   */
  restToFor(session: SessionId): number;
  /**
   * The characters that have a file behind them.
   *
   * A session whose file was deleted while it was connected stays until it is
   * idle, and has nothing for "Edit" to open — and a menu entry that does
   * nothing is worse than one that is not offered.
   */
  editable: readonly SessionId[];
  onSelect(session: SessionId): void;
  /**
   * The rail, dragged into a new order.
   *
   * Handed the whole order rather than a move: main writes down a list, and
   * deriving that list from a move in two places is two chances to disagree
   * about where a tab landed. Ordering is a property of *this window's* rail —
   * a popped-out character is not in this list at all — which is the same
   * scoping the roster itself already has.
   */
  onReorder(order: SessionId[]): void;
  /** Make a character. The way in, beside the characters it makes. */
  onNew(): void;
  /** Every character on disk; the ones with no tab are offered back beside `onNew`. */
  profiles: readonly ProfileSummary[];
  /** Open a tab again for a character whose tab was closed. */
  onOpen(id: SessionId): Promise<void>;
  /** Hands the caret back to the console after the reopen menu took it. */
  returnFocus(): void;
  /**
   * The client's own settings — everything a character inherits.
   *
   * Beside the `+` because that is where somebody already is when they want to
   * change something about the client rather than about one character, and to
   * its *left* because it is the more general of the two: a gear then a plus
   * reads as "the client, and one more of these".
   */
  onEditGlobal(): void;
}

function mentionLabel(count: number): string {
  return count === 1 ? t('tabs.tab.mentionSingular') : t('tabs.tab.mentionPlural', { count });
}

/**
 * The characters this window holds, and which one it is showing.
 *
 * Not merely a switcher. The reason to look at a second character is almost
 * never to read its scrollback — it is to see that it is at 20% health, or that
 * its walk stopped. So the rail carries that, and the two orientations are not
 * one control at two angles: `left` costs horizontal space, which is the
 * expensive axis, and buys room for vitals in numbers, the room name and the
 * current action. `top` costs rows, which are cheap, and collapses to a name, a
 * state dot and a vitals bar. See docs/ui-design.md §3.8.
 */
function TabRail({
  sessions: roster,
  views,
  active,
  side,
  api,
  panes,
  showLogo,
  thresholds,
  restToFor,
  editable,
  onSelect,
  onClose,
  onReorder,
  onNew,
  profiles,
  onOpen,
  returnFocus,
  onEditGlobal,
  onEdit,
  onToggleConnection,
  onStopRetrying
}: TabRailProps) {
  /*
   * Stacked down an edge, rather than which edge.
   *
   * Everything below that used to ask for `left` was asking *is there room for
   * words* — the health in figures, the room name, and the label on the
   * `+` button. `right` is the same rail mirrored and has exactly as much room,
   * so testing for one side would have silently stripped a mirrored rail back
   * to the across-the-top shape it never asked for.
   */
  const stacked = side !== 'top';
  // This install's own characters are dragged and dialled; those controlled from here sit apart.
  const sessions = useMemo(() => ownTabs(roster), [roster]);
  const opened = useMemo(() => roster.filter((entry) => entry.remote !== null), [roster]);
  const sharers = useRemoteCharacters(api, sessions);
  const places = useTabPlaces(api, panes, sessions, profiles);
  /*
   * The rail is the player's arrangement of their characters, exactly as the
   * card rail is their arrangement of what they watch — so it is dragged, and
   * the order is remembered. Before this it was whatever order the profile
   * directory sorted in, which is alphabetical by filename and has nothing to
   * do with which character somebody plays.
   *
   * The ids in drawn order, so the hook commits against the list on screen.
   * Ids and not summaries: two characters can share a display name.
   */
  const drag = useTabDrag(
    sessions.map((entry) => entry.id),
    onReorder
  );
  /*
   * Where the tab would land, as a gap its own size — and not where the drop
   * would change nothing, because there the dimmed tab is already the gap.
   * `reordered` is what the drop commits with, so the two cannot disagree.
   */
  const order = sessions.map((entry) => entry.id);
  const dropAt =
    drag.session !== null &&
    drag.index !== null &&
    reordered(order, drag.session, drag.index) !== order
      ? drag.index
      : null;
  const slot =
    dropAt !== null && drag.ghost !== null ? (
      <div
        className="rail-slot"
        style={
          {
            '--slot-w': `${drag.ghost.w}px`,
            '--slot-h': `${drag.ghost.h}px`
          } as CSSProperties
        }
      />
    ) : null;
  /*
   * The dragged tab's ghost: the tab's own shape, held where the pointer took
   * it, carrying the name — so the tab is felt to move rather than a line
   * to appear. Through a portal, because a fixed box inside the rail would
   * be positioned against whatever ancestor happens to establish a
   * containing block.
   */
  const held = drag.session === null ? null : sessions.find((entry) => entry.id === drag.session);
  const ghost =
    drag.ghost !== null && held !== undefined && held !== null
      ? createPortal(
          <div
            className="drag-ghost tab-ghost"
            style={{
              left: drag.ghost.x,
              top: drag.ghost.y,
              width: drag.ghost.w,
              height: drag.ghost.h
            }}
          >
            {held.name}
          </div>,
          document.body
        )
      : null;

  // Drawn with no tab too: the head is the way to make a character or open one again.
  return (
    <div
      className="tab-rail"
      data-held={drag.session !== null ? 'true' : undefined}
      data-side={side}
      role="tablist"
    >
      {ghost}
      {/*
        Making a character, beside the characters.

        At the *head* of the rail rather than trailing the last tab as a
        browser's does. A trailing button moves every time somebody is added or
        removed, and this rail scrolls — on a left rail with four characters the
        trailing position is the one that scrolls out of sight, which is the
        same failure as burying it twenty-sixth in the palette. The head does
        not move.

        One row regardless of the rail's own orientation: the gear is the
        quieter, icon-only control, and "New character" keeps its label and
        takes whatever width the gear leaves it.
      */}
      <div className="rail-head">
        <AppMark shown={showLogo} />
        <button
          aria-label={t('tabs.head.settingsAria')}
          className="new-character rail-settings"
          onClick={onEditGlobal}
          onMouseDown={keepFocus}
          title={t('tabs.head.settingsTooltip')}
          type="button"
        >
          <Icon name="settings" />
        </button>

        <NewCharacterButton
          onNew={onNew}
          onOpen={onOpen}
          profiles={profiles}
          returnFocus={returnFocus}
          stacked={stacked}
        />
      </div>

      {/*
        The tabs scroll; the button above does not. One scroller, so the head
        stays put however many characters are loaded.
      */}
      <div className="tabs">
        {sessions.length === 0 && <ClosedCharacters onOpen={onOpen} profiles={profiles} />}
        {/*
          Where the tab would land: a gap *between* tabs and never a highlight
          on one, the same `.rail-slot` the card rail opens, because the
          question mid-drag is "before or after this one" and highlighting a
          tab answers neither. Drawn continuously as the pointer moves, so
          releasing never does something the player was not already looking
          at; `TabGroups` puts it inside or outside a group by where it lands.
        */}
        <TabGroups
          dropAt={dropAt}
          grouped={stacked}
          heldServer={held?.server ?? null}
          sessions={sessions}
          slot={slot}
        >
          {sessions.map((session, at) => {
            const view = views[session.id];
            const mark = tabMark(view, thresholds.hp, restToFor(session.id));
            const isActive = session.id === active;
            // `Alt 1` to `Alt 9` show the first nine (`useTabKeys`).
            const tabKey = TAB_KEYS[at];
            const phase = view?.state.phase ?? 'idle';
            const character = sideCharacter(session.name, view?.character);
            const title =
              tabKey === undefined
                ? t('tabs.tab.whoTooltip', {
                    characterName: session.name,
                    realmName: session.server
                  })
                : t('tabs.tab.whoKeyTooltip', {
                    characterName: session.name,
                    realmName: session.server,
                    chord: clientChord(tabKey)
                  });
            const mentioned = view !== undefined && view.unseen.mentions > 0 && (
              /*
               * Somebody wrote `@name` while the tab was not in front (todo
               * 29). Its own mark beside the status: a mention says nothing
               * about what the character is doing, and `tabMark`'s one mark
               * per tab is for that.
               */
              <span className="mention" title={view.unseen.mention ?? undefined}>
                {mentionLabel(view.unseen.mentions)}
              </span>
            );
            const pill = (down: boolean): ReactNode =>
              view !== undefined && (
                <ExpRatePill
                  baseline={view.statsBase}
                  name={session.name}
                  pace={view.automation.pace}
                  tally={view.character.tally}
                  ticking={phase === 'connected' && !down}
                  down={down}
                />
              );
            const behind = view !== undefined && paceBehind(view.automation.pace);
            const keys = (health: ReactNode): ReactNode => (
              <TabKeys
                editable={editable.includes(session.id)}
                onClose={onClose}
                onEdit={onEdit}
                onStopRetrying={onStopRetrying}
                onToggleConnection={onToggleConnection}
                phase={phase}
                places={places}
                session={session}
              >
                {health}
              </TabKeys>
            );
            const health = (
              <HpTrack
                figures={stacked}
                hp={view?.character.vitals.hp ?? null}
                hpMax={view?.character.vitals.hpMax ?? null}
                thresholds={thresholds.hp}
              />
            );

            return (
              <Fragment key={session.id}>
                <div
                  aria-selected={isActive}
                  className={stacked ? 'tab side-tab' : 'tab'}
                  data-accent={session.accent}
                  data-active={isActive ? 'true' : 'false'}
                  data-dragging={drag.session === session.id ? 'true' : undefined}
                  // Two characters can share a display name — the realm names them,
                  // and one account's alts often differ only by slot — so anything
                  // identifying a tab has to key on the id.
                  data-session={session.id}
                  data-phase={phase}
                  onClick={() => onSelect(session.id)}
                  // The caret goes to the terminal of the character being shown, not
                  // to the tab that was clicked.
                  onMouseDown={keepFocus}
                  // The circle is a handle as well as the grip (user, 2026-11-18):
                  // on the hidden rail it is all of a tab that shows. A press that
                  // stays inside the slop is still the click that selects.
                  onPointerDown={(event) => {
                    if (event.target instanceof Element && event.target.closest('.tab-face')) {
                      drag.begin(session.id, event);
                    }
                  }}
                  onKeyDown={(event) => {
                    // A key on one of the tab's own keys is that key's press, not a switch.
                    if (event.target !== event.currentTarget) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelect(session.id);
                    }
                  }}
                  role="tab"
                  tabIndex={0}
                >
                  {/*
                The one standing mark that says a tab can be moved.

                Always drawn, never only on hover — the card grip's rule, and
                the same six dots, so the affordance is learned once and then
                recognised on both rails. On the left, where the character's own
                name starts, because that is the edge a row is dragged by
                everywhere else in this client.

                Its own element rather than the whole tab: a tab is a control
                that selects a character, and a press anywhere on it that turned
                into a drag would make switching characters a gamble on how
                still somebody's hand is.
              */}
                  <span
                    aria-hidden="true"
                    className="tab-grip"
                    onPointerDown={(event) => drag.begin(session.id, event)}
                    title={t('tabs.tab.dragHint')}
                  />

                  {stacked ? (
                    <>
                      <SideTabFace
                        alerts={view?.unseen}
                        character={character}
                        pace={(behind || connectionDown(phase)) && pill(connectionDown(phase))}
                      >
                        <CharacterBadge
                          api={api}
                          className={character.className}
                          name={session.name}
                          race={character.race}
                          session={session.id}
                        />
                      </SideTabFace>
                      <SideTabText
                        character={character}
                        hp={health}
                        keys={keys(null)}
                        marks={sideMarks(
                          standingMark(view, thresholds.hp, restToFor(session.id)),
                          view
                        )}
                        mention={mentioned}
                        // Down, the mark says offline in the rate's place.
                        note={!connectionDown(phase) && pill(false)}
                        room={view?.character.room.name ?? null}
                        title={title}
                      />
                    </>
                  ) : (
                    <>
                      <span className="who" title={title}>
                        <span className="name">{session.name}</span>
                        <LevelWaitingBadge {...character} />
                        {/* The pill only while behind; the row's own `offline` mark says that. */}
                        {behind && pill(false)}
                        {/*
                          Then the two right-aligned facts, in this order: what the
                          character is doing, and which realm it is doing it on.

                          The realm is the **rightmost** thing on the row and the status
                          sits against it, because the two are read differently. The
                          realm is an *address*, the same word on every tab of the
                          same realm; the status is what changes, and it belongs where
                          a change is noticed: beside the edge rather than on it. The
                          name grows into whatever is left (`.tab .name`), so the marks
                          hug the right with no offset of their own.
                        */}
                        {mentioned}
                        {mark && (
                          // The newest alert as the tooltip: the count says how much and
                          // this says what, without the tab growing to hold a sentence.
                          <span className="mark" data-level={mark.level} title={mark.detail}>
                            {mark.label}
                          </span>
                        )}
                        {session.server && <span className="on">{session.server}</span>}
                      </span>
                      {keys(health)}
                    </>
                  )}
                </div>
              </Fragment>
            );
          })}
        </TabGroups>
        <RemoteTabs
          active={active}
          api={api}
          hp={thresholds.hp}
          onClose={onClose}
          onSelect={onSelect}
          opened={opened}
          sharers={sharers}
          stacked={stacked}
          views={views}
        />
        <AwayTabs api={api} places={places} stacked={stacked} views={views} />
      </div>
    </div>
  );
}

/*
 * Memoised, because the window's root re-renders for things that are not the
 * rail's business — a flyout opening, the palette closing — and the rail draws
 * a tab per character with a grip, a dial and a chip each. `views` changes
 * whenever any character's state moves, and that is exactly when it redraws.
 */
export default memo(TabRail);
