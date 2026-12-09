import { useState } from 'react';

import Icon from './Icon';
import type { Closing } from './LayoutTile';
import PaneTiles from './PaneTiles';
import PlacementTiles from './PlacementTiles';
import Popup from './Popup';
import SavedLayouts from './SavedLayouts';
import type { DeskSwitch } from '../hooks/useDeskLayout';
import type { PaneArrangement } from '../hooks/usePanes';
import type { TabPlacement } from '../hooks/useTabPlacement';
import type { RailLayoutsApi } from '../lib/cardLayouts';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { SessionSummary } from '@shared/ipc';

export interface LayoutPanelProps {
  /** Auto layout and its undo, and the saved card layouts. */
  layouts: RailLayoutsApi;
  /** Whether the console is a card on this window's grid (the card desktop), and the switch. */
  desktop: Pick<DeskSwitch, 'kind' | 'toggle'>;
  placement: TabPlacement;
  panes: PaneArrangement;
  /** This window's characters, in rail order. */
  sessions: readonly SessionSummary[];
}

/**
 * Everything that arranges this window behind one chip at the head of the
 * card rail (user, 2026-12-09, mockup B): who is on screen and how the panes
 * run, a character moved to a window of its own, where the tabs and cards
 * sit, the card desktop, auto layout, and the saved card layouts. Each choice
 * is drawn as the window it makes. The chip names the saved layout the cards
 * stand in, if one.
 */
export default function LayoutPanel({
  layouts: { auto, named, files },
  desktop,
  placement,
  panes,
  sessions
}: LayoutPanelProps) {
  const api = window.mudengine;
  const [open, setOpen] = useState<HTMLElement | null>(null);
  // Measured as the panel opens, since a split's width is read off the terminal.
  const [across, setAcross] = useState<number | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const done = (): void => setOpen(null);

  const toggle = (chip: HTMLElement): void => {
    if (open !== null) {
      done();
      return;
    }
    setAcross(panes.columnsIfSplit(Math.max(2, panes.panes.length)));
    setRefusal(null);
    setOpen(chip);
  };

  const popOut = (): void => {
    setRefusal(null);
    void api.popOut(panes.session).then((refused) => {
      if (refused === null) done();
      else setRefusal(refused);
    });
  };

  const act: Closing = (work) => () => {
    work();
    done();
  };

  return (
    <div className="layout-menu">
      <button
        aria-expanded={open !== null}
        aria-haspopup="dialog"
        className="chip"
        data-action="layout-panel"
        // The chip is the way out as well as the way in (`CardPicker`).
        onClick={(event) => toggle(event.currentTarget)}
        onMouseDown={keepFocus}
        title={t('cards.layout.tooltip')}
        type="button"
      >
        <Icon name="layout" />
        <span>{named.shown ?? t('cards.layout.label')}</span>
        <Icon name={open !== null ? 'chevronUp' : 'chevronDown'} />
      </button>

      {open !== null && (
        <Popup
          at={open}
          className="picker-menu layout-panel"
          label={t('cards.layout.label')}
          onDismiss={done}
          role="dialog"
        >
          <header className="layout-head">
            <h2>{t('cards.layout.label')}</h2>
            <button
              className="layout-action"
              data-action="auto-layout"
              onClick={act(auto.run)}
              onMouseDown={keepFocus}
              title={t('cards.autoLayout.tooltip')}
              type="button"
            >
              <Icon name="sparkle" />
              <span>{t('cards.autoLayout.label')}</span>
            </button>
            {auto.canUndo && (
              <button
                className="layout-action"
                data-action="undo-auto-layout"
                onClick={act(auto.undo)}
                onMouseDown={keepFocus}
                title={t('cards.autoLayout.undoTooltip')}
                type="button"
              >
                <Icon name="undo" />
                <span>{t('cards.autoLayout.undo')}</span>
              </button>
            )}
          </header>

          <PaneTiles
            across={across}
            act={act}
            arrange={panes}
            popOut={popOut}
            sessions={sessions}
            windows={api.host !== 'web'}
          />
          {refusal !== null && (
            <p className="layouts-said" data-tone="error" role="status">
              {refusal}
            </p>
          )}
          <PlacementTiles act={act} desktop={desktop} placement={placement} />
          <SavedLayouts act={act} files={files} named={named} />
        </Popup>
      )}
    </div>
  );
}
