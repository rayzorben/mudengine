import Icon from './Icon';
import LayoutTile, { type Closing, type TileState } from './LayoutTile';
import type { PaneArrangement } from '../hooks/usePanes';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { characterNameOf } from '../lib/roster';
import { CONSOLE_COLUMNS as MIN_COLUMNS, type PaneFlow } from '../lib/splitter';
import { tuning } from '../lib/tuning';
import type { SessionSummary } from '@shared/ipc';

export interface PaneTilesProps {
  arrange: PaneArrangement;
  /** This window's characters, in rail order. */
  sessions: readonly SessionSummary[];
  /** Columns each pane would get side by side, measured as the panel opened; null unmeasured. */
  across: number | null;
  /** Whether this host can open a second window. */
  windows: boolean;
  /** Move the shown character to a new window. */
  popOut(): void;
  act: Closing;
}

/**
 * The Layout panel's first row: the shown character alone, beside another
 * side by side or stacked, or moved to a window of its own; then who is in
 * the panes, to add one or close this one.
 */
export default function PaneTiles({
  arrange,
  sessions,
  across,
  windows,
  popOut,
  act
}: PaneTilesProps) {
  const { panes, flow, session } = arrange;
  const characterName = characterNameOf(sessions, session);
  const split = panes.length > 1;
  const offScreen = sessions.filter((entry) => !panes.includes(entry.id));
  const room = panes.length < tuning().maxPanes;
  const narrow = across !== null && across < MIN_COLUMNS;

  // Split already: turn it. Alone: bring the first character not on screen in beside.
  const arrangeAs = (next: PaneFlow) =>
    act(() => {
      if (split) arrange.turnPanes(next);
      else if (offScreen[0] !== undefined) arrange.split(next, offScreen[0].id);
    });
  const stateOf = (next: PaneFlow): TileState =>
    split && flow === next ? 'on' : !split && offScreen.length === 0 ? 'blocked' : 'off';
  const columnsState = stateOf('columns');

  return (
    <section className="layout-section" data-section="panes">
      <h3>{t('cards.layout.characters')}</h3>
      <div className="layout-tiles" data-count={windows ? 4 : 3}>
        <LayoutTile
          action="pane-one"
          label={t('cards.layout.one')}
          onPick={act(arrange.onlyPane)}
          picture="one"
          state={split ? 'off' : 'on'}
          sub={t('cards.layout.oneSub', { characterName })}
          title={t('cards.layout.oneTooltip', { characterName })}
        />
        <LayoutTile
          action="pane-columns"
          label={t('cards.layout.sideBySide')}
          onPick={arrangeAs('columns')}
          picture="columns"
          state={narrow && columnsState === 'off' ? 'blocked' : columnsState}
          sub={
            across === null
              ? undefined
              : narrow
                ? t('cards.layout.tooNarrow', { columns: across, minColumns: MIN_COLUMNS })
                : t('cards.layout.columnsEach', { columns: across })
          }
          title={t('cards.layout.sideBySideTooltip', { minColumns: MIN_COLUMNS })}
        />
        <LayoutTile
          action="pane-rows"
          label={t('cards.layout.stacked')}
          onPick={arrangeAs('rows')}
          picture="rows"
          state={stateOf('rows')}
          sub={t('cards.layout.stackedSub')}
          title={t('cards.layout.stackedTooltip')}
        />
        {windows && (
          <LayoutTile
            action="pop-out"
            label={t('cards.layout.newWindow')}
            onPick={popOut}
            picture="window"
            state={sessions.length > 1 ? 'off' : 'blocked'}
            sub={
              sessions.length > 1
                ? t('cards.layout.newWindowSub', { characterName })
                : t('palette.character.popoutOnlyHint')
            }
            title={t('cards.layout.newWindowTooltip', { characterName })}
          />
        )}
      </div>

      {sessions.length > 1 && (
        <div className="layout-row">
          <span className="layout-row-label">{t('cards.layout.onScreen')}</span>
          {sessions.map((entry) => {
            const shown = panes.includes(entry.id);
            return (
              <button
                aria-pressed={shown}
                className="layout-who"
                data-action="pane-add"
                data-session={entry.id}
                disabled={shown || !room}
                key={entry.id}
                onClick={act(() => arrange.addPane(entry.id))}
                onMouseDown={keepFocus}
                title={
                  shown
                    ? t('cards.layout.inPaneTooltip', { characterName: entry.name })
                    : room
                      ? t('cards.layout.addTooltip', { characterName: entry.name })
                      : t('cards.layout.fullTooltip', { maxPanes: tuning().maxPanes })
                }
                type="button"
              >
                <span className="layout-who-mark" data-accent={entry.accent} />
                <span>{entry.name}</span>
              </button>
            );
          })}
          {split && (
            <button
              className="layout-action"
              data-action="pane-close"
              onClick={act(arrange.closePane)}
              onMouseDown={keepFocus}
              title={t('cards.layout.closePaneTooltip', { characterName })}
              type="button"
            >
              <Icon name="close" />
              <span>{t('cards.layout.closePane')}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
