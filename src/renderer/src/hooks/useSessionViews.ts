/**
 * The facts about every character this window has loaded: one view each, the
 * patch queue that flushes them together, and the subscriptions that fill it.
 *
 * Out of `App` (todo 731). One reducer with one flush; a global store would be
 * a second place a fact lives. Each fact is folded through `useAlerts`' port
 * inside the patch that holds the previous state. See `mudengine-ui` › *The
 * window redraws what changed*.
 */
import type { GearTripProgress } from '@shared/gearTrip';
import { NO_WEEKLIES, type WeeklyBook } from '@shared/weeklies';
import type { SellRunProgress } from '@shared/sellRun';
import type { Boss } from '@shared/bosses';
import type { BossWarning } from '@shared/bossDue';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { keepRoster } from '../lib/roster';
import { NO_TALK_BACKLOG, talkAttached, withSaid, type TalkBacklog } from '../lib/talkBacklog';
import { tuning } from '../lib/tuning';
import { useTalkPages, type EarlierTalk } from './useTalkPages';
import { useShowing } from './useShowing';
import { talkKeepOf, type TalkKeep } from '@shared/talkLog';
import { EMPTY_UNSEEN, mentionMissed, missed, nothingUnseen, type Unseen } from '../lib/unseen';
import type { AlertRaiser } from './useAlerts';
import { EMPTY_AUTOMATION, type AutomationSnapshot } from '@shared/automation';
import { EMPTY_CHARACTER, type CharacterState } from '@shared/character';
import type { Find } from '@shared/finds';
import type { Shelf } from '@shared/shops';
import type { AttachSnapshot, IpcApi, SessionId } from '@shared/ipc';
import { NO_LOOP, type LoopProgress } from '@shared/loops';
import { NO_PARTY_HOLD, type PartyHold } from '@shared/partyHold';
import { NO_PILLS, type Pill } from '@shared/pills';
import type { Discovery } from '@shared/memory';
import { readByEveryWindow, type Notice } from '@shared/notifications';
import { NO_PLAYERS, type PlayerRegistry } from '@shared/players';
import {
  IDLE_QUEST_RUN,
  type QuestRunProgress,
  type QuestWatched,
  type RoomAsk
} from '@shared/quests';
import type { CombatTally } from '@shared/tally';
import {
  IDLE_CONNECTION,
  type ConnectionState,
  type StreamLine,
  type TelnetEvent
} from '@shared/types';
import { EMPTY_ROOM_VERDICT, type RoomVerdict } from '@shared/verdict';
import { IDLE_WALK, type WalkProgress } from '@shared/walk';

/**
 * What this window knows about one character.
 *
 * Held per session rather than only for the one on screen, because the tab rail
 * reports vitals, room and current action for characters whose terminals it is
 * not showing — that is the whole reason the rail is worth having. The coalesced
 * channels already reach every window for every session, so this is a matter of
 * keeping what arrives rather than of asking for more.
 */
export interface SessionView extends TalkBacklog {
  state: ConnectionState;
  character: CharacterState;
  /** What is known about the other players: its own push, never the character's (todo 730). */
  players: PlayerRegistry;
  walk: WalkProgress;
  loop: LoopProgress;
  automation: AutomationSnapshot;
  /** The room appraised — *can I fight this?* — beside the character it is about. */
  verdict: RoomVerdict;
  /** What the things standing in the room answer to, for this character. See `asksHere`. */
  asks: RoomAsk[];
  /**
   * The Combat Stats card's baseline: the totals every figure on it is a
   * difference from, or null for the whole session.
   *
   * Main's (`StatsBaseline`), pushed on each reset: the card's button, a lap
   * beginning, and a party member's `@reset` all write the one value, and a
   * reset made while no window is open still takes.
   */
  statsBase: CombatTally | null;
  lines: StreamLine[];
  telnet: TelnetEvent[];
  /*
   * What has been said, per character, is `TalkBacklog`'s `talk`.
   *
   * The terminal carries every line, but it carries *everything* — a telepath
   * scrolls out of reach behind a combat burst within seconds, which is exactly
   * when nobody can go looking for it. Kept here so a second view of the same
   * stream can hold it.
   */
  /**
   * What is worth knowing, ranked.
   *
   * Derived here rather than in main because it is a *reading* of facts that
   * already arrive, not a new fact: main publishes blocks and character state,
   * and turning those into "this deserves an alert" is presentation. Adding an
   * IPC channel for it would mean a second place that has to agree about what
   * counts as urgent.
   */
  notices: Notice[];
  /**
   * What has been raised while nobody was looking at this character.
   *
   * The point of running four characters is that three of them are unattended,
   * and the point of a tab rail is that it reports on the ones whose terminal
   * is not on screen. Vitals and walk state already reach it; *alerts* did not,
   * so a hostile arriving in an unattended character's room raised nothing
   * anybody would see.
   *
   * Cleared when the character is put on screen, because that is what "seen"
   * means. Counted rather than kept: the notices themselves are already in
   * `notices`, and a tab has room for a number. Mentions of `@name` are
   * counted beside them (`lib/unseen.ts`).
   */
  unseen: Unseen;
  /**
   * What this character has found that the realm data does not have.
   *
   * Per character rather than per realm, like the file it comes from: two
   * characters on one realm have been to different places, and the record is a
   * record of where *this* one has been.
   */
  learned: Discovery[];
  /**
   * What a `search` has turned up in this realm.
   *
   * Per **realm** rather than per character, unlike `learned` above it: that a
   * room hides a rusty key is a fact about the world, so every character
   * dialling the realm reads the same log. See `src/shared/finds.ts`.
   */
  finds: Find[];
  /** Every counter's last `list` in this realm, per realm like `finds`. See `src/shared/shops.ts`. */
  shops: Shelf[];
  /**
   * The rank each quest has been *seen* to reach, from what this character was
   * watched doing this session.
   *
   * Nothing on the wire announces a counter moving, so this is the character's
   * own action and nothing more — the quest book ranks it under the realm's own
   * count *as of when that was read* and above the mark somebody set by hand.
   * See `questReading` for how the three are ranked, `stepSaid` for the line
   * typed at an asker, `stepKilled` for the monster a step is owned by.
   */
  questSaid: QuestWatched;
  /** How a run of a quest's plan is going, or how the last one ended. */
  questRun: QuestRunProgress;
  /** The Adventurer's Board and this character's weekly quests. */
  weeklies: WeeklyBook;
  /** The gear trip under way, or the last one as it ended; null before any. */
  gearTrip: GearTripProgress | null;
  /** The sell run under way, or the last one as it ended; null before any. */
  sellRun: SellRunProgress | null;
  /** Whom the party is stopped for and why, for the Party card. */
  partyHold: PartyHold;
  /** The messages shown over this character's console, most urgent first. */
  pills: readonly Pill[];
  /** The newest boss warning, or null before any. See `BossWatch`. */
  bossDue: BossWarning | null;
  /** The bosses this realm's characters have seen or killed. See `src/shared/bosses.ts`. */
  bosses: Boss[];
  /**
   * Whether this window's attach for the character has answered. Until then
   * the view holds only what was pushed; what is asked for a character
   * beyond its attach waits on this (`useNameIndexes`).
   */
  attached: boolean;
}

export const EMPTY_VIEW: SessionView = {
  state: IDLE_CONNECTION,
  character: EMPTY_CHARACTER,
  players: NO_PLAYERS,
  walk: IDLE_WALK,
  loop: NO_LOOP,
  automation: EMPTY_AUTOMATION,
  verdict: EMPTY_ROOM_VERDICT,
  asks: [],
  statsBase: null,
  lines: [],
  telnet: [],
  ...NO_TALK_BACKLOG,
  notices: [],
  unseen: EMPTY_UNSEEN,
  learned: [],
  finds: [],
  shops: [],
  questSaid: {},
  questRun: IDLE_QUEST_RUN,
  weeklies: NO_WEEKLIES,
  gearTrip: null,
  sellRun: null,
  partyHold: NO_PARTY_HOLD,
  pills: NO_PILLS,
  bossDue: null,
  bosses: [],
  attached: false
};

/** Keeps a log bounded without reallocating it on every append. */
function capped<T>(log: T[], entry: T, limit: number): T[] {
  const next = [...log, entry];
  return next.length > limit ? next.slice(-limit) : next;
}

/** How much talk a view keeps, by the figures in force as the line arrives. */
function talkKeep(): TalkKeep {
  const { talkLimit, talkKeepMost, talkKeepHours } = tuning();
  return talkKeepOf({ talkLimit, talkKeepMost, talkKeepHours });
}

/** Raised notices folded into a view's log, and counted if nobody is looking. */
function heard(
  view: SessionView,
  raised: Notice[],
  shown: boolean
): Pick<SessionView, 'notices' | 'unseen'> {
  return {
    notices: raised.reduce(
      (log, notice) => capped(log, notice, tuning().noticeLimit),
      view.notices
    ),
    unseen: missed(view.unseen, raised, shown)
  };
}

/** The pushes the views are folded from, and the three things the views ask of main. */
export type ViewFeeds = Pick<
  IpcApi,
  | 'onState'
  | 'onCharacter'
  | 'onWalk'
  | 'onLoop'
  | 'onPlayers'
  | 'onLearned'
  | 'onFinds'
  | 'onShops'
  | 'onQuestSaid'
  | 'onQuestRun'
  | 'onWeeklies'
  | 'onGearTrip'
  | 'onSellRun'
  | 'onPartyHold'
  | 'onPills'
  | 'onBossDue'
  | 'onBosses'
  | 'onAutomation'
  | 'onVerdict'
  | 'onAsks'
  | 'onTelnet'
  | 'onLine'
  | 'onBlock'
  | 'onSessions'
  | 'onStatsBase'
  | 'resetStats'
  | 'talkPage'
  | 'showing'
>;

/** What a card asks of the views, addressed at one character. */
export interface ViewAsks {
  /** Re-base one character's Combat Stats card to its totals as they stand. */
  resetStats(id: SessionId): void;
  /** The page of one character's conversation before line `before` (`useTalkPages`). */
  earlierTalk: EarlierTalk;
}

/** What `App` reads of the views, and the writes it makes through the one queue. */
export interface SessionViews {
  views: Readonly<Record<SessionId, SessionView>>;
  /** Queue a change to one character's view; see the flush below. */
  patchView(id: SessionId, patch: (view: SessionView) => SessionView): void;
  /** A window attaching to a running session: everything main kept for it. */
  applySnapshot(id: SessionId, snapshot: AttachSnapshot): void;
  /** The cards' asks, one object for as long as the bridge is. */
  cardAsks: ViewAsks;
}

/**
 * @param feeds The pushes, as the bridge delivers them.
 * @param alerts What each fact is worth saying; identity-stable (`useAlerts`).
 * @param shown The characters on screen, which have seen what they raise.
 */
export function useSessionViews(
  feeds: ViewFeeds,
  alerts: AlertRaiser,
  shown: readonly SessionId[]
): SessionViews {
  const [views, setViews] = useState<Record<SessionId, SessionView>>({});

  /**
   * Which characters are on screen right now.
   *
   * A set rather than a single id, because a split shows several at once and
   * all of them count as seen. Read through a ref for the reason `useAlerts`
   * reads the thresholds through one: these subscriptions are registered for
   * the window's lifetime and must not be rebuilt every time somebody changes
   * tab.
   */
  const shownRef = useRef<Set<SessionId>>(new Set());

  /**
   * View patches queue and flush together, at most every
   * `tuning.chromeFlushMs` — chrome must never be able to pace the stream.
   *
   * Applying each push as its own state update re-rendered every card on the
   * rail per pushed fact, and on a busy realm that is many times a second: the
   * renderer spent its whole budget redrawing chrome and the console's own
   * writes — the player's echoed keystrokes among them — queued behind it.
   * Leading edge, so a lone change still paints at once; the sweep behind it
   * catches whatever a burst adds. One queue for every caller, because a
   * direct write landing between queued patches would apply them out of the
   * order they were pushed in.
   */
  const pendingPatches = useRef(new Map<SessionId, Array<(view: SessionView) => SessionView>>());
  const patchTimer = useRef<number | null>(null);
  const flushPatches = useCallback(() => {
    const batch = pendingPatches.current;
    if (batch.size === 0) return;
    pendingPatches.current = new Map();
    setViews((prev) => {
      const next = { ...prev };
      for (const [id, patches] of batch) {
        next[id] = patches.reduce((view, patch) => patch(view), next[id] ?? EMPTY_VIEW);
      }
      return next;
    });
  }, []);
  const patchView = useCallback(
    (id: SessionId, patch: (view: SessionView) => SessionView) => {
      const batch = pendingPatches.current;
      const queued = batch.get(id);
      if (queued) queued.push(patch);
      else batch.set(id, [patch]);
      if (patchTimer.current !== null) return;
      flushPatches();
      patchTimer.current = window.setTimeout(() => {
        patchTimer.current = null;
        flushPatches();
      }, tuning().chromeFlushMs);
    },
    [flushPatches]
  );
  useEffect(
    () => () => {
      if (patchTimer.current !== null) window.clearTimeout(patchTimer.current);
      // Forgotten too: StrictMode and Fast Refresh re-run the effects on this
      // same instance, and a handle still held would hold every patch (753).
      patchTimer.current = null;
    },
    []
  );

  const applySnapshot = useCallback(
    (id: SessionId, snapshot: AttachSnapshot) => {
      patchView(id, () => ({
        state: snapshot.state,
        character: snapshot.character,
        players: snapshot.players,
        walk: snapshot.walk,
        loop: snapshot.loop,
        automation: snapshot.automation,
        verdict: snapshot.verdict,
        asks: snapshot.asks,
        statsBase: snapshot.statsBase,
        lines: snapshot.lines.slice(-tuning().lineLogLimit),
        telnet: snapshot.telnet.slice(-tuning().telnetLogLimit),
        // The conversation log's tail: main keeps what was said on disk, so a
        // restart restores the Talk card instead of starting it empty.
        ...talkAttached(snapshot.talk),
        notices: [],
        // A window that has just attached has not missed anything: the
        // backscroll it replays is the record, and a count of alerts raised
        // before it existed is a number nobody can act on.
        unseen: EMPTY_UNSEEN,
        learned: snapshot.learned,
        finds: snapshot.finds,
        shops: snapshot.shops,
        questSaid: snapshot.questSaid,
        questRun: snapshot.questRun,
        weeklies: snapshot.weeklies,
        gearTrip: snapshot.gearTrip,
        sellRun: snapshot.sellRun,
        partyHold: snapshot.partyHold,
        pills: snapshot.pills,
        bossDue: snapshot.bossDue,
        bosses: snapshot.bosses,
        attached: true
      }));
    },
    [patchView]
  );

  /*
   * Putting a character on screen is what "seen" means, so its unseen count
   * clears here rather than on a click: a split that brings a second character
   * up, a pane closing, and a tab switch are all the same event as far as
   * having looked at it is concerned.
   */
  useEffect(() => {
    shownRef.current = new Set(shown);
    for (const id of shown) {
      patchView(id, (v) => (nothingUnseen(v.unseen) ? v : { ...v, unseen: EMPTY_UNSEEN }));
    }
  }, [shown, patchView]);
  // And main is told, which sends this window what only a shown character's cards draw.
  useShowing(feeds, shown);

  const earlierTalk = useTalkPages(feeds, patchView);
  const cardAsks = useMemo<ViewAsks>(
    // Main pushes the re-based baseline back.
    () => ({ resetStats: (sid) => void feeds.resetStats(sid), earlierTalk }),
    [feeds, earlierTalk]
  );

  /**
   * Facts about every character, kept for every character.
   *
   * These channels are addressed but not filtered: the tab rail draws vitals
   * and current action for characters this window is not showing, which is the
   * point of the rail. They are coalesced and low-rate, so keeping all of them
   * costs a state update per change rather than per line.
   */
  useEffect(() => {
    const off = [
      /*
       * The roster says whether each character is connected before its
       * terminal's attach answers. Until then a view read `idle`, so a tab
       * opened on a character playing all day showed it offline, and its
       * Connect dialled again (2026-09-28). Only a view nothing has written
       * a state into takes it; the snapshot and `onState` come after.
       */
      feeds.onSessions((roster) => {
        for (const entry of roster) {
          patchView(entry.id, (v) =>
            v.state === IDLE_CONNECTION ? { ...v, state: entry.state } : v
          );
        }
      }),
      feeds.onState(({ session: id, payload }) =>
        patchView(id, (v) => {
          const raised = alerts.link(id, v.state, payload);
          return {
            ...v,
            state: payload,
            ...heard(v, raised, shownRef.current.has(id))
          };
        })
      ),
      feeds.onCharacter(({ session: id, payload }) =>
        patchView(id, (v) => {
          // From the character the patch has in hand, because the alert is the
          // crossing, and read against the live rows (`useAlerts`).
          const raised = alerts.character(id, v.character, payload);
          return {
            ...v,
            character: keepRoster(v.character, payload),
            ...heard(v, raised, shownRef.current.has(id))
          };
        })
      ),
      feeds.onWalk(({ session: id, payload }) =>
        patchView(id, (v) => {
          const raised = alerts.walk(id, v.walk, payload);
          return {
            ...v,
            walk: payload,
            ...heard(v, raised, shownRef.current.has(id))
          };
        })
      ),
      feeds.onLoop(({ session: id, payload }) =>
        patchView(id, (v) => {
          const raised = alerts.loop(id, v.loop, payload);
          return { ...v, loop: payload, ...heard(v, raised, shownRef.current.has(id)) };
        })
      ),
      feeds.onStatsBase(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, statsBase: payload }))
      ),
      feeds.onPlayers(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, players: payload }))
      ),
      feeds.onLearned(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, learned: payload }))
      ),
      feeds.onFinds(({ session: id, payload }) => patchView(id, (v) => ({ ...v, finds: payload }))),
      feeds.onBosses(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, bosses: payload }))
      ),
      feeds.onShops(({ session: id, payload }) => patchView(id, (v) => ({ ...v, shops: payload }))),
      feeds.onPills(({ session: id, payload }) => patchView(id, (v) => ({ ...v, pills: payload }))),
      feeds.onPartyHold(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, partyHold: payload }))
      ),
      feeds.onQuestSaid(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, questSaid: payload }))
      ),
      feeds.onWeeklies(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, weeklies: payload }))
      ),
      feeds.onQuestRun(({ session: id, payload }) =>
        patchView(id, (v) => {
          const raised = alerts.questRun(id, v.questRun, payload);
          return { ...v, questRun: payload, ...heard(v, raised, shownRef.current.has(id)) };
        })
      ),
      feeds.onGearTrip(({ session: id, payload }) =>
        patchView(id, (v) => {
          const raised = alerts.trip(id, v.gearTrip, payload);
          return { ...v, gearTrip: payload, ...heard(v, raised, shownRef.current.has(id)) };
        })
      ),
      feeds.onSellRun(({ session: id, payload }) =>
        patchView(id, (v) => {
          const raised = alerts.trip(id, v.sellRun, payload);
          return { ...v, sellRun: payload, ...heard(v, raised, shownRef.current.has(id)) };
        })
      ),
      feeds.onBossDue(({ session: id, payload }) =>
        patchView(id, (v) => {
          const raised = alerts.boss(id, v.bossDue, payload);
          return { ...v, bossDue: payload, ...heard(v, raised, shownRef.current.has(id)) };
        })
      ),
      feeds.onAutomation(({ session: id, payload }) =>
        patchView(id, (v) => {
          const raised = alerts.pace(id, v.automation.pace, payload.pace);
          return { ...v, automation: payload, ...heard(v, raised, shownRef.current.has(id)) };
        })
      ),
      feeds.onVerdict(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, verdict: payload }))
      ),
      feeds.onAsks(({ session: id, payload }) => patchView(id, (v) => ({ ...v, asks: payload }))),
      feeds.onTelnet(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, telnet: capped(v.telnet, payload, tuning().telnetLogLimit) }))
      ),
      feeds.onLine(({ session: id, payload }) =>
        patchView(id, (v) => ({ ...v, lines: capped(v.lines, payload, tuning().lineLogLimit) }))
      ),
      // Facts, read two more ways. Nothing is asked of the server for either:
      // both are second views of the block feed the terminal already carries.
      feeds.onBlock(({ session: id, payload }) => {
        // The blocks main sends every window (`readByEveryWindow`); another
        // reaches here only while a view of this window reads every block.
        if (!readByEveryWindow(payload)) return;
        patchView(id, (v) => {
          /*
           * Inside the patch, because one notice depends on who threw the
           * punch: a blow from a monster is the weather, and the same blow from
           * a *player* opens the five-minute window in which hanging up kills.
           * The roster that tells them apart is on the view being patched.
           */
          const raised = alerts.block(id, payload, v.character);
          const onScreen = shownRef.current.has(id);
          const told = heard(v, raised, onScreen);
          return {
            ...withSaid(v, payload, talkKeep()),
            ...told,
            // A line with `@name` in it marks the tab whatever the alert rows let through (todo 29).
            unseen: mentionMissed(told.unseen, payload, v.character.name, onScreen)
          };
        });
      })
    ];

    return () => off.forEach((unsubscribe) => unsubscribe());
  }, [feeds, alerts, patchView]);

  return { views, patchView, applySnapshot, cardAsks };
}
