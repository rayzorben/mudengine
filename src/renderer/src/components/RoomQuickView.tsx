/**
 * What the realm knows about a room nobody is standing in, beside the thing
 * that named it.
 *
 * The map has drawn a lair glyph since the realm data was indexed, and the
 * question that glyph raises — *what is in there* — had no answer anywhere:
 * the Room card's `LAIR` face is about the room the character is *in*, and a
 * room on the map is somewhere else by definition. So this is that face, and
 * the rest of the room's facts with it, hanging off whatever named the room —
 * a room on the map, a step on a route list.
 *
 * A panel rather than a card, for the reason the Reference popover is one: it
 * is read and put away, and a card on the rail is somewhere else on the screen
 * from the thing that was pointed at. It shares `usePopoverFrame` with the
 * other three, so it places, moves, pins, resizes and dismisses identically.
 *
 * **Opened by a pointer resting on a room, not by a click.** Reading what is
 * in a lair is the reason to look at the map at all, and a click is already
 * spoken for — it plans the way there. The dwell and the linger are the
 * caller's (`useSlideOuts`), which owns the one-panel-at-a-time rule.
 *
 * The one action is the walk: it is the thing to do *about* a room, it belongs
 * where the reader has just decided to do it, and it is the affordance the
 * map's bare click used to be.
 */
import { portalAt } from './portalAt';
import { useEffect, useState, type ReactNode } from 'react';

import EntityName, { RoomName, type Inspect } from './EntityName';
import EntityNumber from './EntityNumber';
import Icon, { type IconName } from './Icon';
import LairList from './LairList';
import { shopKindLabel } from './ShopFace';
import PopoverHead, { PopoverSizer } from './PopoverHead';
import RoomSpellRows from './RoomSpellRows';
import { usePopoverFrame } from '../hooks/usePopoverFrame';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { PopoverAnchor } from '../lib/popover';
import type { Standing } from '@shared/mobs';
import { errorMessage } from '@shared/values';
import { lightPhrase } from '@shared/light';
import { DIRECTION_NAME, type Direction, type RoomBrief, type RoomId } from '@shared/world';

/**
 * A room somebody pointed at, and where.
 *
 * Built fresh per peek for the reason `Asked` is: effects key on the object,
 * so pointing at the same room twice still re-opens it.
 */
export interface RoomAsked {
  room: RoomId;
  anchor: PopoverAnchor;
  /**
   * Whether somebody clicked the room rather than merely pointing at it.
   *
   * A hovered panel goes when the pointer leaves both it and the room; a
   * settled one stays until it is dismissed like any other, because clicking
   * is how a reader says *keep this*. The linger belongs to the caller, so
   * this is the fact the caller reads.
   */
  settled: boolean;
  /**
   * Whether the thing it hangs off is itself inside a dialog.
   *
   * A scrim exists to dim what is *behind* the dialog, and this panel hangs
   * off a row inside one — so at the popover layer's ordinary height it was
   * drawn under the route panel's own scrim and read as greyed-out. It is in
   * front of the dialog, not behind it, and says so.
   */
  overDialog?: boolean;
  /**
   * What the one action does to this room, and what it is called.
   *
   * The map's is *plan route* — lay the way there out, which is what a room's
   * click used to do on its own. A route list's is *walk here* — walk the plan on
   * screen only as far as this room. Null where there is nothing to offer: a
   * pinned float cannot plan on somebody else's realm, and a control bound to
   * nowhere is worse than none.
   */
  act: RoomAct | null;
  /**
   * Unfilled actions beside `act`: a route list's *run here*, the same prefix
   * walked with auto-combat off, or the map's *Walk* and *Run*, which start the
   * plan with no dialog. Empty where there are none.
   */
  also: RoomAct[];
}

/** One action on the panel, and what it is called. */
export interface RoomAct {
  label: string;
  hint: string;
  run(): void;
}

export interface RoomQuickViewProps {
  asked: RoomAsked;
  /** Asks the character's own realm. Two characters may be on two realms. */
  load(room: RoomId): Promise<RoomBrief | null>;
  /** How the reader stands with a monster, for the lair's hostility words. */
  standing: Standing;
  onDismiss(): void;
  /**
   * The pointer entered or left the panel, so the caller's linger can be
   * cancelled and restarted. A panel opened by hovering has to be reachable by
   * the hand that opened it.
   */
  onPointerEnter(): void;
  onPointerLeave(): void;
  /** A monster or item named here clicked: the realm's answer, replacing this panel. */
  inspect?: Inspect;
  /** A way out's room clicked: this panel on that room. */
  peek?(room: RoomId, at: Element): void;
}

export default function RoomQuickView({
  asked,
  load,
  standing,
  onDismiss,
  onPointerEnter,
  onPointerLeave,
  inspect,
  peek
}: RoomQuickViewProps) {
  const [brief, setBrief] = useState<RoomBrief | null | 'pending'>('pending');

  /*
   * `dismiss` rather than `hold` when the anchor goes: this panel hangs off a
   * room on a picture that is redrawn from a fresh fetch every time the
   * character moves, and a panel left beside a room that is no longer on the
   * map is a panel pointing at nothing.
   */
  const frame = usePopoverFrame({
    anchor: asked.anchor,
    measure: [brief],
    onDismiss,
    whenAnchorGone: 'dismiss'
  });

  useEffect(() => {
    let live = true;
    setBrief('pending');
    void load(asked.room)
      .then((answer) => {
        if (live) setBrief(answer);
      })
      .catch((error: unknown) => {
        // A query that failed still has to land: 'pending' for ever is a panel
        // stuck saying "looking…", so it resolves to the same terminal state a
        // room the realm does not hold reaches.
        if (!live) return;
        setBrief(null);
        console.error(`[room] brief for ${asked.room}: ${errorMessage(error)}`);
      });
    return () => {
      live = false;
    };
  }, [asked, load]);

  const room = brief === 'pending' || brief === null ? null : brief;

  return portalAt(
    <div
      className="surface popover room-peek"
      data-over-dialog={asked.overDialog === true ? 'true' : undefined}
      role="dialog"
      aria-label={t('cards.roomPeek.ariaLabel', { roomName: room?.name ?? asked.room })}
      onPointerEnter={onPointerEnter}
      /*
       * **A panel somebody has taken hold of does not answer the linger.**
       * `settled` is the caller's word for *clicked*, and pinning happens
       * afterwards on a control inside here — so the caller cannot see it, and
       * a hovered panel that was pinned and then left was unmounted 220ms
       * later. Same for a drag: `onGrab` listens at the window, and a hand that
       * outruns the panel fires `pointerleave` on the way.
       *
       * Reported rather than suppressed, because the caller owns the timer:
       * withholding the event is the whole of *this panel is being kept*.
       */
      onPointerLeave={
        frame.pinned || frame.props['data-moving'] === 'true' ? undefined : onPointerLeave
      }
      {...frame.props}
    >
      <PopoverHead
        onClose={onDismiss}
        onGrab={frame.onGrab}
        onPin={frame.togglePin}
        pinned={frame.pinned}
      >
        {t('cards.roomPeek.where', { room: asked.room })}
      </PopoverHead>

      {/* The name is what the panel is opened to read, so it is the largest
          thing on it and stays put while the facts below scroll. */}
      <div className="peek-band">
        <div className="peek-name">{room?.name ?? t('cards.roomPeek.pendingName')}</div>
        {room !== null && <RoomGlance brief={room} />}
      </div>

      <div className="popover-body">
        {brief === 'pending' ? (
          <div className="empty">{t('cards.roomPeek.pending')}</div>
        ) : brief === null ? (
          <div className="empty">{t('cards.roomPeek.unknownRoom')}</div>
        ) : (
          <RoomFacts brief={brief} inspect={inspect} peek={peek} standing={standing} />
        )}
      </div>
      {/*
       * The actions, below the facts: what the reader does *about* a room
       * comes after reading what is in it. A row of its own under the
       * scrolling body: inside it, a room with many ways out
       * (Great Pyramid, five exits with obstacle chips) pushed Walk, Run and
       * Plan route past the panel's clip (Ray, 2026-12-19).
       */}
      {asked.act !== null && (
        <div className="peek-actions">
          {asked.also.map((also) => (
            <button
              key={also.label}
              onClick={also.run}
              onMouseDown={keepFocus}
              title={also.hint}
              type="button"
            >
              {also.label}
            </button>
          ))}
          <button
            className="primary"
            onClick={asked.act.run}
            onMouseDown={keepFocus}
            title={asked.act.hint}
            type="button"
          >
            {asked.act.label}
          </button>
        </div>
      )}
      <PopoverSizer onReset={frame.onSizeReset} onSize={frame.onSize} />
    </div>,
    asked.anchor
  );
}

/**
 * The room's standing facts as chips under its name: the place it holds, how
 * dark it is, whether it is a lair and how many ways lead out. Each is read
 * in full in its own section below; this row says what there is to read.
 */
function RoomGlance({ brief }: { brief: RoomBrief }) {
  /*
   * The realm's own light level, said as the phrase the server would print,
   * because −25 and −999 are both dark and only one of them is worth a torch.
   */
  const dark = brief.light === undefined ? null : lightPhrase(brief.light);
  return (
    <div className="chip-row peek-glance">
      {brief.place !== undefined && (
        <span className="chip info" title={t('cards.roomPeek.placeLabel')}>
          <Icon name="flag" size={12} />
          {brief.place.name} · {shopKindLabel(brief.place.kind)}
        </span>
      )}
      {dark !== null && (
        <span className="chip warn" title={t('cards.roomPeek.lightLabel')}>
          <Icon name="moon" size={12} />
          {dark}
        </span>
      )}
      {brief.lair !== undefined && (
        <span className="chip bad" title={t('cards.room.lair.aside')}>
          <Icon name="sword" size={12} />
          {t('cards.roomPeek.lairChip', { count: brief.lair.mobs.length })}
        </span>
      )}
      {/* None is the realm recording none, which the section below says in
          words; a chip reading 0 would sit above a room left by a phrase. */}
      {brief.exits.length > 0 && (
        <span className="chip">
          <Icon name="door" size={12} />
          {brief.exits.length === 1
            ? t('cards.roomPeek.exitsCount.one')
            : t('cards.roomPeek.exitsCount.many', { count: brief.exits.length })}
        </span>
      )}
    </div>
  );
}

/** One group of the panel under its heading, the icon saying which at a glance. */
type PeekKind = 'npc' | 'placed' | 'exits' | 'lair' | 'answers';

const PEEK_ICON: Record<PeekKind, IconName> = {
  npc: 'user',
  placed: 'bag',
  exits: 'door',
  lair: 'sword',
  answers: 'broadcast'
};

function PeekSection({
  kind,
  heading,
  title,
  children
}: {
  kind: PeekKind;
  heading: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <section className="peek-section" data-peek={kind}>
      <h3 className="peek-heading" title={title}>
        <Icon name={PEEK_ICON[kind]} size={12} />
        {heading}
      </h3>
      {children}
    </section>
  );
}

/**
 * A destination's name as a street and the part of it, where the realm writes
 * it that way (`Guild Street, Southern End`): the street is what a reader
 * scans the tiles for. A name with no comma is all street.
 */
function streetAndPart(name: string): [string, string | null] {
  const at = name.indexOf(', ');
  return at < 0 ? [name, null] : [name.slice(0, at), name.slice(at + 2)];
}

/**
 * Everything the realm records about the room, a section per kind of fact.
 *
 * The lair's rows are `LairList`'s, drawn identically on the Room card's own
 * face, so the lair is a list under its own heading like the rest.
 */
function RoomFacts({
  brief,
  standing,
  inspect,
  peek
}: { brief: RoomBrief; standing: Standing } & Pick<RoomQuickViewProps, 'inspect' | 'peek'>) {
  return (
    <div className="peek-facts">
      {brief.npc !== undefined && (
        <PeekSection heading={t('cards.roomPeek.livesHereLabel')} kind="npc">
          {/* With the realm's own row. `Rooms.NPC` *is* a row number, so
              this is the one monster on the panel whose number is never in
              question — the lair's are `LairList`'s. */}
          <div className="peek-pills">
            <span className="peek-pill">
              <EntityName inspect={inspect} name={brief.npc.name} />
              <EntityNumber of={{ id: brief.npc.id }} />
            </span>
          </div>
        </PeekSection>
      )}
      {/*
       * The spell the realm casts on whoever stands here. Written into the
       * realm file since format 13 — 13,603 of Paradigm's rooms carry one,
       * and a room that heals you and a room that drowns you are the same
       * column. Drawn as the Room card draws it (`RoomSpellRows`).
       */}
      {(brief.spell !== undefined || brief.passage !== undefined) && (
        <section className="peek-section">
          <dl className="readout peek-spell">
            <RoomSpellRows
              hazard={brief.hazard}
              passage={brief.passage}
              spell={brief.spell ?? null}
              stoppedBy={brief.stoppedBy}
            />
          </dl>
        </section>
      )}
      {/* What the realm furnishes it with and puts back every night,
          format 42. The ones nobody can pick up are drawn quiet, since the
          raft is the thing a reader came for and the sign beside it is
          scenery. */}
      {brief.placed !== undefined && (
        <PeekSection
          heading={t('cards.roomPeek.placedLabel')}
          kind="placed"
          title={t('cards.roomPeek.placedHint')}
        >
          <div className="peek-pills">
            {brief.placed.map((item) => (
              <span
                className={`peek-pill${item.fixed === true ? ' quiet' : ''}`}
                key={item.id}
                title={item.fixed === true ? t('cards.room.fixedTitle') : undefined}
              >
                <EntityName inspect={inspect} name={item.name} />
                <EntityNumber of={{ id: item.id }} />
              </span>
            ))}
          </div>
        </PeekSection>
      )}
      <PeekSection heading={t('cards.roomPeek.exitsLabel')} kind="exits">
        {brief.exits.length === 0 ? (
          <span className="quiet">{t('cards.roomPeek.noExits')}</span>
        ) : (
          /*
           * One way out is one tile. Two of one name, `northeast Sandbar
           * northwest Sandbar`, ran together into a sentence when they were
           * inline. Two tiles a row: one per row made a junction's four exits
           * a panel twice as tall as the lair below them. A way with something
           * in it takes the whole row, so its chip has room beside the name.
           */
          <ul className="peek-exits">
            {brief.exits.map((exit) => {
              const [street, part] = streetAndPart(exit.name ?? exit.to);
              return (
                <li
                  className={`peek-exit${exit.obstacle === undefined ? '' : ' wide'}`}
                  key={exit.direction}
                >
                  <span
                    className="peek-exit-way"
                    title={DIRECTION_NAME[exit.direction as Direction] ?? exit.direction}
                  >
                    {exit.direction}
                  </span>
                  <RoomName className="peek-exit-to" open={peek} room={exit.to} title={null}>
                    <span className="peek-exit-street">{street}</span>
                    {part !== null && <span className="peek-exit-part">{part}</span>}
                  </RoomName>
                  {exit.obstacle !== undefined && (
                    <span className="chip warn" title={exit.obstacle.detail}>
                      {exit.obstacle.label}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </PeekSection>
      {/*
       * What spawns here, in the words the Room card's own face uses, because
       * it is the same readout. A monster opens the realm's answer, which
       * replaces this panel (user, 2026-11-02): the room is one hover away.
       */}
      {brief.lair !== undefined && (
        <PeekSection heading={t('cards.room.tabs.lair')} kind="lair">
          <LairList inspect={inspect} lair={brief.lair} standing={standing} />
        </PeekSection>
      )}
      {/*
       * The words the room answers to — a portal, a lever, a phrase that takes
       * you somewhere the exit table does not. Their phrases only: what each
       * one wants is the Room card's own face, and this is a glance.
       */}
      {brief.commands !== undefined && (
        <PeekSection heading={t('cards.roomPeek.answersHeading')} kind="answers">
          <ul className="peek-answers">
            {brief.commands.map((answer, index) => (
              // The realm repeats a phrase across two commands in one room, so
              // the place in the list is the key — `keyOf`'s own rule.
              <li key={`${answer.say[0] ?? ''}-${index}`}>
                <span className="step-command">{answer.say[0]}</span>
                {answer.to !== undefined && <span className="quiet"> → {answer.to}</span>}
              </li>
            ))}
          </ul>
        </PeekSection>
      )}
    </div>
  );
}
