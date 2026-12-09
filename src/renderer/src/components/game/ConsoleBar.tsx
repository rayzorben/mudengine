/**
 * The game view console's title bar (todo 140): where it docks when open, how
 * opaque its ground is, and that Esc goes back to the map. Shut, a badge on
 * the thumbnail says a click or Enter opens it. Both sit over the console's own
 * box, which `useGameView` places through `.app`'s properties. The bar moves
 * the open console and the thumbnail's grip the shut one (`useConsoleGrab`).
 */
import { memo } from 'react';

import { GAME_DOCKS } from '@shared/gameMap';
import { dockLabel } from '../../lib/gameDock';
import type { GameConsoleControls } from '../../hooks/useGameView';
import { useConsoleGrab } from '../../hooks/useConsoleGrab';
import { t } from '../../lib/i18n';

type ConsoleBarProps = Omit<GameConsoleControls, 'shutConsole'> & {
  /** Says a move in this character's activity log. */
  record(change: string): void;
};

function ConsoleBar({
  open,
  dock,
  setDock,
  opacity,
  setOpacity,
  moveTo,
  openConsole,
  record
}: ConsoleBarProps) {
  const grabOpen = useConsoleGrab('open', { moveTo, openConsole }, record);
  const grabShut = useConsoleGrab('shut', { moveTo, openConsole }, record);
  if (!open)
    return (
      <div className="gv-console-grip" onPointerDown={grabShut}>
        <div aria-hidden="true" className="gv-console-badge">
          {t('game.console.badge')} <span>{t('game.console.badgeHint')}</span>
        </div>
      </div>
    );
  return (
    <div className="gv-console-bar" data-owns-keys="true" onPointerDown={grabOpen}>
      <b>{t('game.console.title')}</b>
      <div aria-label={t('game.console.dockAria')} className="gv-segments" role="group">
        {GAME_DOCKS.map((one) => (
          <button
            aria-pressed={one === dock}
            key={one}
            onClick={() => {
              record(`console (open): docked ${one}, where that dock puts it`);
              setDock(one);
            }}
            type="button"
          >
            {dockLabel(one)}
          </button>
        ))}
      </div>
      <label>
        {t('game.console.opacity')}
        <input
          max={100}
          min={20}
          onChange={(event) => setOpacity(Number(event.currentTarget.value))}
          step={5}
          type="range"
          value={opacity}
        />
      </label>
      <span className="gv-grow" />
      <span>
        <kbd>esc</kbd> {t('game.console.back')}
      </span>
    </div>
  );
}

export default memo(ConsoleBar);
