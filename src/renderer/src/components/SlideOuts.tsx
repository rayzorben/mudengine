/**
 * The panels that hang off a name, drawn from the one slot `useSlideOuts`
 * keeps: at most one of the realm's answer about a name, the room quick view,
 * the Player flyout, the Gang flyout, the slot quick view and the Hunting
 * card's panels.
 *
 * Out of `App` (todo 732). The flyouts and the slot quick view are addressed at
 * the character whose listing was clicked, the other two at the one on screen. See
 * `mudengine-ui` › *A listing and the detail chosen from it: two cards, and a
 * flyout*.
 */
import type { AcquireItem } from '../lib/acquire';
import { useCallback } from 'react';

import GangFlyout from './GangFlyout';
import HuntSheetPanel from './HuntSheetPanel';
import HuntSpotPanel from './HuntSpotPanel';
import PaletteLookup from './PaletteLookup';
import PlayerFlyout from './PlayerFlyout';
import ReferencePopover, { type ReferencePopoverProps } from './ReferencePopover';
import RoomQuickView, { type RoomQuickViewProps } from './RoomQuickView';
import SlotQuickView from './SlotQuickView';
import { EMPTY_VIEW, type SessionView } from '../hooks/useSessionViews';
import { openRoomAt } from '../hooks/useRouteOpeners';
import type { SlideOutSlot } from '../hooks/useSlideOuts';
import type { HuntApi } from '../lib/huntPlanStore';
import { t } from '../lib/i18n';
import type { PopoverAnchor } from '../lib/popover';
import { standingOf, type CharacterState } from '@shared/character';
import type { RemotesConfig } from '@shared/config';
import type { IpcApi, SessionId } from '@shared/ipc';
import type { RemoteName } from '@shared/remotes';
import type { RoomId } from '@shared/world';
import { askLine } from '@shared/asking';
import { useShares } from '../hooks/useShares';

export interface SlideOutsProps {
  /** The slot, less the plan's opener: drawing, dismissing, and a way out's room peeked. */
  slot: Omit<SlideOutSlot, 'peekPlanned'>;
  /** Every character's facts, for a flyout addressed at one of them. */
  views: Readonly<Record<SessionId, SessionView>>;
  /** The character on screen, whose realm the reference and the quick view ask. */
  character: CharacterState;
  lookup: ReferencePopoverProps['lookup'];
  loadRoomBrief: RoomQuickViewProps['load'];
  supplies: ReferencePopoverProps['supplies'];
  /** *Acquire item* on a clicked item, for the shown character. */
  acquire: AcquireItem;
  /** A command through the shown character's queue: a monster's word asked from the reference. */
  ask(command: string): void;
  /** The route panel on a room: a shop in *Sold by* opens it. */
  chooseOnMap(map: number, room: number): void;
  /** One character's resolved `automation.remotes`. */
  remotesFor(session: SessionId): RemotesConfig;
  api: Pick<IpcApi, 'askRemote' | 'setRemoteGrant' | 'slotGear' | 'shares' | 'onShares'> & HuntApi;
  /** A sentence into one character's console. */
  say(session: SessionId, message: string): void;
  returnFocus(): void;
}

export default function SlideOuts({
  slot,
  views,
  character,
  lookup,
  loadRoomBrief,
  supplies,
  acquire,
  ask,
  chooseOnMap,
  remotesFor,
  api,
  say,
  returnFocus
}: SlideOutsProps) {
  const { asked, flyout, gangFlyout, peek, slotAsked, hunt, dismissAsked } = slot;
  const goToRoom = useCallback((room: string) => openRoomAt(room, chooseOnMap), [chooseOnMap]);
  const { peekRoom, selectPlayer } = slot;
  // The lookups ask the shown character's realm, so a player in one is the shown character's too.
  const shown = slot.rules.session;
  const onPlayer = useCallback(
    (name: string, anchor: PopoverAnchor) => selectPlayer(shown, name, anchor),
    [selectPlayer, shown]
  );
  const shares = useShares(api, flyout?.session ?? null);
  const peekExit = useCallback((room: RoomId, at: Element) => peekRoom(room, at, true), [peekRoom]);

  /**
   * One of the three questions put to a player, from the flyout hanging off
   * their name.
   *
   * Addressed at the character whose listing was clicked, not the shown one —
   * `PlayerAsked.session`, the rule every other control on that panel follows,
   * and the reason a pinned float can carry it at all. The refusal lands in
   * *that* character's console for the same reason the lap's does: a sentence
   * about a character belongs in front of the character it is about.
   *
   * This was three palette commands per person (todo 04): with a realm's
   * roster loaded, a hundred rows of *Ask X for their Y* stood between the
   * palette's own filter and every other command in the client. The palette
   * lists commands; who to ask is an argument, and an argument belongs beside
   * its subject.
   */
  const askPlayer = useCallback(
    (name: string, remote: RemoteName) => {
      const sid = flyout?.session ?? null;
      if (sid === null) return;
      void api.askRemote(sid, name, remote).then((sent) => {
        if (!sent) say(sid, t('cards.player.ask.refused', { name }));
      });
    },
    [api, flyout, say]
  );

  return (
    <>
      {/* The lookups chosen in the palette, side by side. */}
      {slot.row.lookups.map(({ id, asked: looked }) => (
        <PaletteLookup
          key={id}
          id={id}
          asked={looked}
          row={slot.row}
          level={character.progress.level}
          lookup={lookup}
          ask={character.phase === 'in-game' ? ask : null}
          chooseOnMap={chooseOnMap}
          onPlayer={onPlayer}
          realm={character.realm}
          supplies={supplies}
          rules={slot.rules}
          alertRules={slot.alertRules}
          onAcquire={acquire}
        />
      ))}

      {/*
        What the realm knows about a clicked name, beside the name. One at a
        time; the next click replaces it, Escape or a click elsewhere closes it.
      */}
      {asked !== null && (
        <ReferencePopover
          asked={asked}
          level={character.progress.level}
          lookup={lookup}
          // By the name clicked, the room's own spelling, which `ask` matches whole.
          onAsk={character.phase === 'in-game' ? (word) => ask(askLine(asked.name, word)) : null}
          onDismiss={dismissAsked}
          /*
            A shop in `Sold by` opens the route panel, and this panel goes with
            it: one thing open at a time is the rule both slide-outs already
            keep, and two panels hanging off one click is two things to put
            away with no way to say which Escape means.
          */
          onName={slot.inspect}
          onPlayer={onPlayer}
          onRoom={(map, room) => {
            dismissAsked();
            chooseOnMap(map, room);
          }}
          realm={character.realm}
          supplies={supplies}
          rules={slot.rules}
          alertRules={slot.alertRules}
          onAcquire={acquire}
        />
      )}

      {/*
        What the realm knows about a room nobody is standing in, beside the
        room. Opened by a pointer resting on a room on the map; the way there
        is a button on it, which is the affordance the room's bare click used
        to be.
      */}
      {peek !== null && (
        <RoomQuickView
          asked={peek}
          load={loadRoomBrief}
          standing={standingOf(character)}
          onDismiss={slot.dismissPeek}
          onPointerEnter={slot.holdPeek}
          onPointerLeave={slot.endPeek}
          inspect={slot.inspect}
          peek={peekExit}
        />
      )}

      {/*
        One other person, beside the listing they were clicked on. Drawn from the
        clicked character's own registry and permissions, which is why it takes a
        session rather than reading the shown character's.
      */}
      {flyout !== null && (
        <PlayerFlyout
          asked={flyout}
          character={(views[flyout.session] ?? EMPTY_VIEW).character}
          players={(views[flyout.session] ?? EMPTY_VIEW).players}
          inspect={slot.inspect}
          // The route panel is the shown character's, so only its own listing's flyout opens it.
          goToRoom={views[flyout.session]?.character === character ? goToRoom : null}
          onSelectSlot={(worn, anchor) => slot.selectSlot(flyout.session, worn, anchor)}
          onAsk={askPlayer}
          onDismiss={slot.dismissFlyout}
          onGrant={(name, grant) => void api.setRemoteGrant(flyout.session, name, grant)}
          onSelectGang={(gang, anchor) => slot.selectGang(flyout.session, gang, anchor)}
          remotes={remotesFor(flyout.session)}
          returnFocus={returnFocus}
          shares={shares}
        />
      )}

      {/*
        One gang, beside wherever its name was clicked, and read out of the same
        character's roster and registry. Every member's name is itself a control
        that opens the panel above on them: an entity carries through.
      */}
      {gangFlyout !== null && (
        <GangFlyout
          asked={gangFlyout}
          character={(views[gangFlyout.session] ?? EMPTY_VIEW).character}
          players={(views[gangFlyout.session] ?? EMPTY_VIEW).players}
          onDismiss={slot.dismissGangFlyout}
          onSelectPlayer={slot.selectPlayer}
          inspect={slot.inspect}
          returnFocus={returnFocus}
        />
      )}

      {/*
        What one slot takes that the clicked character can use, best first.
        Every name in it opens the realm's answer, as a name anywhere does.
      */}
      {slotAsked !== null && (
        <SlotQuickView
          asked={slotAsked}
          character={(views[slotAsked.session] ?? EMPTY_VIEW).character}
          inspect={slot.inspect}
          load={api.slotGear}
          onDismiss={slot.dismissSlot}
          returnFocus={returnFocus}
        />
      )}

      {/*
        The Hunting card's selected spot, or its rated character's sheet and
        gear, beside the card of the character that asked. Each reads that
        character's planner, as the card does.
      */}
      {hunt !== null && hunt.panel === 'spot' && (
        <HuntSpotPanel
          api={api}
          asked={hunt}
          inspect={slot.inspect}
          onDismiss={slot.dismissHunt}
          returnFocus={returnFocus}
        />
      )}
      {hunt !== null && hunt.panel === 'sheet' && (
        <HuntSheetPanel
          api={api}
          asked={hunt}
          // A character just added opens on its paste dialog, whatever the panel showed before.
          key={hunt.paste === true ? 'paste' : 'sheet'}
          onDismiss={slot.dismissHunt}
          returnFocus={returnFocus}
        />
      )}
    </>
  );
}
