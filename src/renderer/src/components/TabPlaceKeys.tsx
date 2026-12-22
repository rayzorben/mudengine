/**
 * The keys on a tab that move its character: a window of its own and beside
 * the console showing, or the one way back from either (2026-12-21). Drawn on
 * every tab so the move can be found without the palette, as the pencil is.
 */
import type { MouseEvent } from 'react';

import Icon, { type IconName } from './Icon';
import type { TabPlaces } from '../hooks/useTabPlaces';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { tuning } from '../lib/tuning';
import type { SessionSummary } from '@shared/ipc';

interface Key {
  readonly icon: IconName;
  readonly label: string;
  readonly kind: 'ownWindow' | 'beside' | 'back';
  readonly disabled?: boolean;
  run(): void;
}

/**
 * The keys, two slots on every tab in a window that has a window key, so the
 * controls row keeps one length down the rail; `null` is a slot left empty.
 */
function keysFor(session: SessionSummary, places: TabPlaces): (Key | null)[] {
  const { id, name: characterName } = session;
  const ownWindow: Key = {
    icon: 'popout',
    label: t('tabs.place.ownWindow', { characterName }),
    kind: 'ownWindow',
    run: () => places.popOut(id)
  };
  const place = places.placeOf(id);
  switch (place) {
    case 'ownWindow':
      return [
        {
          icon: 'popin',
          label: t('tabs.place.backToMain', { characterName }),
          kind: 'back',
          run: () => places.popIn(id)
        }
      ];
    case 'beside':
      return [
        ...(places.canPopOut ? [ownWindow] : []),
        {
          icon: 'popin',
          label: t('tabs.place.unBeside', { characterName }),
          kind: 'back',
          run: () => places.unBeside(id)
        }
      ];
    case 'tab':
      return [
        ...(places.canPopOut ? [ownWindow] : []),
        ...(places.shown(id)
          ? [null]
          : [
              {
                icon: 'columns' as const,
                label: places.besideRoom
                  ? t('tabs.place.beside', { characterName })
                  : t('tabs.place.besideFull', { count: tuning().maxPanes }),
                kind: 'beside' as const,
                disabled: !places.besideRoom,
                run: () => places.beside(id)
              }
            ])
      ];
    default: {
      const unreachable: never = place;
      return unreachable;
    }
  }
}

export default function TabPlaceKeys({
  session,
  places
}: {
  session: SessionSummary;
  places: TabPlaces;
}) {
  return (
    <>
      {keysFor(session, places).map((key) =>
        key === null ? (
          <span aria-hidden="true" className="place" data-place-key="none" key="none" />
        ) : (
          <button
            aria-label={key.label}
            className="place"
            data-place-key={key.kind}
            disabled={key.disabled}
            key={key.kind}
            onClick={(event: MouseEvent) => {
              // The tab underneath would otherwise select the character as well.
              event.stopPropagation();
              key.run();
            }}
            onMouseDown={keepFocus}
            title={key.label}
            type="button"
          >
            <Icon name={key.icon} />
          </button>
        )
      )}
    </>
  );
}
