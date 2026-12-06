/** The words for each way every map can draw (`ui.mapStyle`), for the setting. */
import type { MapStyle } from '@shared/config';
import { t } from './i18n';

export const MAP_STYLE_LABEL: Record<MapStyle, string> = {
  compass: t('cards.map.style.compass'),
  classic: t('cards.map.style.classic')
};
