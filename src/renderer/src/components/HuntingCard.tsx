import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import BentoCard, { type CardChrome, type CardTab } from './BentoCard';
import HuntFilters from './HuntFilters';
import HuntNotesDialog from './HuntNotesDialog';
import HuntRatedFor from './HuntRatedFor';
import HuntSpotList from './HuntSpotList';
import { useHuntPlan } from '../hooks/useHuntPlan';
import { huntAnchor, type HuntActs, type HuntPanelSlot } from '../lib/huntPanels';
import type { HuntApi } from '../lib/huntPlanStore';
import { spotTitle, type SpotRow } from '../lib/huntRows';
import type { HuntView } from '../lib/huntView';
import { fmt } from '../lib/huntWords';
import { t } from '../lib/i18n';
import { HUNT_KINDS, type HuntKind } from '@shared/huntSaved';
import type { SessionId } from '@shared/ipc';
import type { RoomId } from '@shared/world';

/**
 * Where to hunt: every loop on the shelf, every lair of the realm and every
 * monster it keeps in one room, priced
 * by the hunting simulator for one character in the gear it wears, best
 * first. The card rates the character on the tab, or a saved character
 * picked under "Rated for". A spot chosen opens beside the card as a
 * slide-out (`HuntSpotPanel`); the chip opens the rated character's sheet and
 * gear (`HuntSheetPanel`). The state is the planner's store (`useHuntPlan`),
 * which those two panels read as well.
 */
export interface HuntingCardProps extends CardChrome {
  session: SessionId;
  api: HuntApi;
  /** The tab's character's name, and what of it main's answer depends on (`huntStamp`). */
  selfName: string | null;
  selfStamp: string;
  /** The slide-out slot's hunting half: the panel open, and the opener. */
  panel: HuntPanelSlot;
  /** Starts a loop on the shelf by name. */
  startLoop(name: string): void;
  /** Opens the route panel on a room; null on a pinned float, which then offers no action. */
  chooseOnMap: ((map: number, room: number) => void) | null;
  /** Opens the loop builder on these rooms; null on a pinned float. */
  createLoop: ((rooms: readonly RoomId[], name: string) => void) | null;
}

const isKind = (id: string): id is HuntKind => HUNT_KINDS.some((kind) => kind === id);

/** What the card says in place of rows, or above them, about where the figures stand. */
function StatusNote({ view }: { view: HuntView }) {
  const { state, rated, data } = view;
  if (state.realm === null)
    return <p className="quiet-note">{t('cards.hunting.status.loading')}</p>;
  if (data === null) return <p className="quiet-note">{t('cards.hunting.status.noData')}</p>;
  if (rated.char === null) {
    return <p className="quiet-note">{t('cards.hunting.status.noSheet')}</p>;
  }
  if (rated.guessed) return <p className="quiet-note">{t('cards.hunting.status.blank')}</p>;
  return (
    <>
      {state.realm.planning && <p className="quiet-note">{t('cards.hunting.status.planning')}</p>}
      {state.realm.unreached === null && (
        <p className="quiet-note">{t('cards.hunting.gate.unknown')}</p>
      )}
      {state.pricing && (
        <p className="quiet-note" data-status="pricing">
          {t('cards.hunting.status.pricing', { name: rated.name })}
        </p>
      )}
      {state.pricingFailed && (
        <p className="quiet-note">{t('cards.hunting.status.pricingFailed')}</p>
      )}
      {state.saveRefused && <p className="quiet-note">{t('cards.hunting.status.saveRefused')}</p>}
    </>
  );
}

function copyTextOf(view: HuntView): string {
  const rows = view.list?.rows.slice(0, view.state.limit) ?? [];
  return rows
    .map((row) =>
      t('cards.hunting.copyRow', {
        name: spotTitle(row),
        exp: row.exp > 0 ? fmt(row.exp) : '0'
      })
    )
    .join('\n');
}

function HuntingCard({
  session,
  api,
  selfName,
  selfStamp,
  panel,
  startLoop,
  chooseOnMap,
  createLoop,
  ...chrome
}: HuntingCardProps) {
  const { store, view } = useHuntPlan(api, session);
  useEffect(() => store.noteSelf(selfName, selfStamp), [store, selfName, selfStamp]);
  const [notes, setNotes] = useState(false);
  const { returnFocus } = chrome;

  const acts = useMemo(
    (): HuntActs | null =>
      chooseOnMap === null || createLoop === null
        ? null
        : { startLoop, walkTo: chooseOnMap, createLoop },
    [startLoop, chooseOnMap, createLoop]
  );
  const { select } = panel;
  const openSpot = useCallback(
    (row: SpotRow, control: HTMLElement) => {
      store.choose(row.kind === 'loop' ? { loop: row.loop.name } : { lair: row.lair.g });
      select({ session, panel: 'spot', anchor: huntAnchor(control), acts });
    },
    [store, select, session, acts]
  );
  const openSheet = useCallback(
    (control: HTMLElement, paste: boolean) =>
      select({ session, panel: 'sheet', anchor: huntAnchor(control), acts, paste }),
    [select, session, acts]
  );
  const openNotes = useCallback(() => setNotes(true), []);
  const closeNotes = useCallback(() => {
    setNotes(false);
    returnFocus?.();
  }, [returnFocus]);
  const setKind = useCallback(
    (id: string) => {
      if (isKind(id)) store.setKind(id);
    },
    [store]
  );
  const copyText = useCallback(() => copyTextOf(store.getView()), [store]);

  const mine = panel.asked !== null && panel.asked.session === session ? panel.asked.panel : null;
  const openKey = mine === 'spot' ? (view.selected?.key ?? null) : null;
  const body = (
    <>
      <HuntRatedFor
        onSheet={openSheet}
        returnFocus={returnFocus}
        sheetOpen={mine === 'sheet'}
        store={store}
        view={view}
      />
      <HuntFilters
        filter={view.state.saved.filter}
        kind={view.kind}
        query={view.state.query}
        returnFocus={returnFocus}
        sort={view.state.saved.sort}
        store={store}
      />
      <StatusNote view={view} />
      <HuntSpotList
        onOpen={openSpot}
        openKey={openKey}
        returnFocus={returnFocus}
        session={session}
        store={store}
        view={view}
      />
    </>
  );
  // One body under every crumb: the kind is what the rows are, never a second layout.
  const tabs: CardTab[] = [
    { id: 'loops', label: t('cards.hunting.kind.loops'), content: body, paned: true },
    { id: 'lairs', label: t('cards.hunting.kind.lairs'), content: body, paned: true },
    { id: 'singles', label: t('cards.hunting.kind.singles'), content: body, paned: true }
  ];
  const actions = useMemo(
    () => [
      {
        id: 'notes',
        icon: 'help' as const,
        label: t('cards.hunting.notes.open'),
        name: t('cards.hunting.notes.openName'),
        run: openNotes
      }
    ],
    [openNotes]
  );

  return (
    <>
      <BentoCard
        {...chrome}
        actions={actions}
        active={view.kind}
        className="hunting"
        copyText={copyText}
        onActive={setKind}
        tabs={tabs}
        title={t('cards.hunting.title')}
      />
      {notes && <HuntNotesDialog onClose={closeNotes} />}
    </>
  );
}

export default memo(HuntingCard);
