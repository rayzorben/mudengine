/*
 * The panel a click on a stop's pin opens over the loop builder's map (Ray,
 * 2026-12-22, plan C): on stop 1 it closes the loop, on any stop it walks
 * that room through again as the next stop or removes it, and it holds the
 * stop's option tiles, so stash and rest are set where the stop is clicked.
 * A click on a stop never changes the loop by itself. See `mudengine-ui` ›
 * `parts/map.md`.
 */
import Icon from './Icon';
import { StopFlagTiles } from './LoopBuilderParts';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { StopOptions } from '@shared/loops';
import type { RoomId } from '@shared/world';

export interface LoopStopPanelProps {
  room: RoomId;
  name: string;
  /** The stop's place from 1, its first place where the room is a stop twice. */
  place: number;
  /** Whether the lap goes round to stop 1 now; offered on stop 1 while it does not. */
  closed: boolean;
  /** Whether the room can be walked through again as the next stop (`againAsNext`). */
  mayRepeat: boolean;
  options: StopOptions | undefined;
  onCloseLoop(): void;
  onRepeat(): void;
  onRemove(): void;
  onOptions(next: StopOptions): void;
  onDismiss(): void;
}

export default function LoopStopPanel({
  room,
  name,
  place,
  closed,
  mayRepeat,
  options,
  onCloseLoop,
  onRepeat,
  onRemove,
  onOptions,
  onDismiss
}: LoopStopPanelProps) {
  return (
    <div
      aria-label={t('cards.builder.panel.label', { place, room: name })}
      className="builder-stop-panel"
      role="dialog"
    >
      <div className="builder-stop-panel-head">
        <span className="builder-index" data-first={place === 1 ? 'true' : undefined}>
          {place}
        </span>
        <span className="builder-stop-panel-name">{name}</span>
        <span className="chip off">{room}</span>
        <button
          aria-label={t('cards.builder.panel.dismiss')}
          className="quiet builder-remove"
          onClick={onDismiss}
          onMouseDown={keepFocus}
          title={t('cards.builder.panel.dismiss')}
          type="button"
        >
          <Icon name="close" />
        </button>
      </div>
      {place === 1 &&
        (closed ? (
          <div className="builder-stop-panel-said" data-shape="loop">
            <Icon name="loop" /> {t('cards.builder.panel.closed')}
          </div>
        ) : (
          <button
            className="builder-stop-panel-act"
            data-act="close"
            onClick={onCloseLoop}
            onMouseDown={keepFocus}
            type="button"
          >
            <Icon name="loop" /> {t('cards.builder.panel.closeLoop')}
          </button>
        ))}
      {mayRepeat && (
        <button
          className="builder-stop-panel-act"
          data-act="repeat"
          onClick={onRepeat}
          onMouseDown={keepFocus}
          type="button"
        >
          <Icon name="plus" /> {t('cards.builder.panel.repeat')}
        </button>
      )}
      <button
        className="builder-stop-panel-act"
        data-act="remove"
        onClick={onRemove}
        onMouseDown={keepFocus}
        type="button"
      >
        <Icon name="trash" /> {t('cards.builder.panel.remove')}
      </button>
      <StopFlagTiles onChange={onOptions} options={options} />
    </div>
  );
}
