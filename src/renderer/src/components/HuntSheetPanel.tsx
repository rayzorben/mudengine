import { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';

import HuntEditDialog from './HuntEditDialog';
import HuntGearDialog from './HuntGearDialog';
import HuntPasteDialog from './HuntPasteDialog';
import PopoverHead, { PopoverSizer } from './PopoverHead';
import Kpi from './viz/Kpi';
import { useHuntPlan } from '../hooks/useHuntPlan';
import { usePopoverFrame } from '../hooks/usePopoverFrame';
import { keepFocus } from '../lib/focus';
import type { HuntAsked } from '../lib/huntPanels';
import type { SearchState } from '../lib/huntPlanState';
import type { HuntApi, HuntPlanStore } from '../lib/huntPlanStore';
import { activeGear } from '../lib/huntRated';
import type { HuntView } from '../lib/huntView';
import { fmt, slotWord, whoLine } from '../lib/huntWords';
import { t } from '../lib/i18n';
import { SLOTS } from '@shared/huntCharacter';
import { index, type HuntData } from '@shared/huntData';

type Dialog = 'paste' | 'edit' | 'gear';

/** What of the tab's character the game has not said yet, and what it wears that the data lacks. */
function Unread({ view }: { view: HuntView }) {
  const self = view.state.realm?.self ?? null;
  if (!view.rated.self) return null;
  if (self === null) return <p className="hunt-stop">{t('cards.hunting.sheet.unread')}</p>;
  const read = new Set(self.found.map((one) => one.kind));
  return (
    <>
      {!read.has('worn') && <p className="quiet-note">{t('cards.hunting.sheet.noInventory')}</p>}
      {!read.has('attack') && <p className="quiet-note">{t('cards.hunting.sheet.noAttack')}</p>}
      {self.missing.length > 0 && (
        <p className="quiet-note">
          {t('cards.hunting.sheet.missing', { names: self.missing.join(', ') })}
        </p>
      )}
    </>
  );
}

/** How the search of every lair stands, in a line. */
function searchLine(search: SearchState, data: HuntData): string | null {
  const lairName = (g: string): string => data.lairs.find((one) => one.g === g)?.name ?? g;
  switch (search.state) {
    case 'idle':
      return null;
    case 'running':
      return search.lair === null
        ? t('cards.hunting.search.starting', { of: search.of })
        : t('cards.hunting.search.running', {
            done: search.done,
            of: search.of,
            lair: lairName(search.lair)
          });
    case 'found':
      return t('cards.hunting.search.found', {
        pool: search.pool,
        best: search.finals.map((one) => `${lairName(one.lair)} ${fmt(one.score)}`).join('; ')
      });
    case 'nothing':
      return t('cards.hunting.search.nothing');
    case 'failed':
      return t('cards.hunting.search.failed');
    case 'stopped':
      return t('cards.hunting.search.stopped');
    default: {
      const unhandled: never = search;
      return String(unhandled);
    }
  }
}

/** What is worn in the open gear set, the set picked, and the two ways to better gear. */
function Gear({
  store,
  view,
  data,
  onGear
}: {
  store: HuntPlanStore;
  view: HuntView;
  data: HuntData;
  onGear(): void;
}) {
  const { rated, state } = view;
  const gear = activeGear(rated);
  const items = index(data).item;
  const worn = SLOTS.flatMap((slot) => {
    const item = items.get(gear[slot.id] ?? 0);
    return item === undefined ? [] : [{ slot: slot.id, item }];
  });
  const running = state.search.state === 'running';
  const line = searchLine(state.search, data);
  return (
    <section className="hunt-gear">
      <div className="hunt-form-row">
        <h3>{t('cards.hunting.sheet.gear')}</h3>
        <label>
          {t('cards.hunting.sheet.set')}
          <select
            onChange={(event) => {
              const active = Number(event.target.value) || 0;
              store.editRated((record) => ({ ...record, active }));
            }}
            value={rated.active}
          >
            {rated.sets.map((set, at) => (
              <option key={`${at}:${set.name}`} value={at}>
                {set.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {worn.length === 0 ? (
        <p className="quiet-note">{t('cards.hunting.sheet.nothingWorn')}</p>
      ) : (
        <dl className="readout">
          {worn.map(({ slot, item }) => (
            <div className="hunt-worn" key={slot}>
              <dt>{slotWord(slot)}</dt>
              <dd>{item.name}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="loop-controls">
        <button
          className="quiet"
          data-action="hunt-gear"
          disabled={rated.char === null}
          onClick={onGear}
          type="button"
        >
          {t('cards.hunting.sheet.changeGear')}
        </button>
        {running ? (
          <button
            className="quiet"
            data-action="hunt-search-stop"
            onClick={() => store.stopSearch()}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('cards.hunting.search.stop')}
          </button>
        ) : (
          <button
            className="quiet"
            data-action="hunt-search"
            disabled={view.list === null}
            onClick={() => void store.searchBest()}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('cards.hunting.search.start')}
          </button>
        )}
      </div>
      {line !== null && (
        <p className="quiet-note" data-search={state.search.state} role="status">
          {line}
        </p>
      )}
    </section>
  );
}

export interface HuntSheetPanelProps {
  asked: HuntAsked;
  api: HuntApi;
  onDismiss(): void;
  returnFocus(): void;
}

/**
 * The rated character's sheet and gear, beside the Hunting card: who it is,
 * the figures the simulator prices it on, what it wears, and the dialogs that
 * change any of it. The character on the tab is read from the game, so it has
 * no paste and a line says what has not been read yet.
 */
export default function HuntSheetPanel({
  asked,
  api,
  onDismiss,
  returnFocus
}: HuntSheetPanelProps) {
  const { store, view } = useHuntPlan(api, asked.session);
  const { rated, data, sheet, state } = view;
  const [dialog, setDialog] = useState<Dialog | null>(asked.paste === true ? 'paste' : null);
  const closeDialog = useCallback(() => {
    setDialog(null);
    returnFocus();
  }, [returnFocus]);
  const openGear = useCallback(() => setDialog('gear'), []);
  const escape = useCallback(() => {
    onDismiss();
    returnFocus();
  }, [onDismiss, returnFocus]);
  const frame = usePopoverFrame({
    anchor: asked.anchor,
    measure: [rated.name, sheet, rated.active, state.search],
    // A dialog over the panel owns Escape while it is open.
    menuOpen: dialog !== null,
    onDismiss,
    onEscape: escape
  });
  const char = rated.char;
  return createPortal(
    <div
      aria-label={t('cards.hunting.sheet.ariaLabel', { name: rated.name })}
      className="surface popover hunt-sheet-panel"
      role="dialog"
      {...frame.props}
    >
      <PopoverHead
        onClose={onDismiss}
        onGrab={frame.onGrab}
        onPin={frame.togglePin}
        pinned={frame.pinned}
      >
        {rated.name}
      </PopoverHead>
      <div className="popover-body hunt-sheet">
        {data !== null && char !== null && <p>{whoLine(data, char)}</p>}
        <p className="quiet-note">
          {rated.self ? t('cards.hunting.sheet.fromGame') : t('cards.hunting.sheet.fromSaved')}
        </p>
        <Unread view={view} />
        {rated.guessed && <p className="hunt-stop">{t('cards.hunting.status.blank')}</p>}
        {sheet !== null && !rated.guessed && (
          <div className="kpis">
            <Kpi label={t('cards.hunting.compare.hits')} value={sheet.hp} />
            <Kpi label={t('cards.hunting.compare.armour')} value={`${sheet.ac}/${sheet.dr}`} />
            {sheet.maxMana > 0 ? (
              <Kpi label={t('cards.hunting.compare.mana')} value={sheet.maxMana} />
            ) : (
              <Kpi label={t('cards.hunting.compare.accuracy')} value={sheet.accuracy} />
            )}
          </div>
        )}
        <div className="loop-controls">
          {!rated.self && (
            <button
              className="quiet"
              data-action="hunt-paste"
              onClick={() => setDialog('paste')}
              type="button"
            >
              {t('cards.hunting.paste.title')}
            </button>
          )}
          <button
            className="quiet"
            data-action="hunt-edit"
            disabled={char === null || sheet === null}
            onClick={() => setDialog('edit')}
            type="button"
          >
            {t('cards.hunting.sheet.edit')}
          </button>
        </div>
        {data !== null && <Gear data={data} onGear={openGear} store={store} view={view} />}
        {data !== null && (
          <p className="quiet-note">
            {t('cards.hunting.sheet.stamp', {
              lairs: data.lairs.length,
              monsters: data.monsters.length,
              items: data.items.length
            })}
          </p>
        )}
      </div>
      <PopoverSizer onReset={frame.onSizeReset} onSize={frame.onSize} />
      {dialog === 'paste' && data !== null && (
        <HuntPasteDialog data={data} onClose={closeDialog} store={store} />
      )}
      {dialog === 'edit' && data !== null && char !== null && sheet !== null && (
        <HuntEditDialog
          char={char}
          data={data}
          onClose={closeDialog}
          sheet={sheet}
          store={store}
          view={view}
        />
      )}
      {dialog === 'gear' && data !== null && char !== null && (
        <HuntGearDialog char={char} data={data} onClose={closeDialog} store={store} view={view} />
      )}
    </div>,
    document.body
  );
}
