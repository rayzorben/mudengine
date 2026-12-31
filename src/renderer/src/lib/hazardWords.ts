/** How a room spell with no share of health is said: on a step's chip, and on the head's (`RoomHazardKind`). */
import type { RoomHazardKind } from '@shared/hazardKind';
import { t } from './i18n';

interface HazardWords {
  /** The chip's class: a room that moves the character is a wall, the rest a discouragement. */
  chip: 'chip bad' | 'chip warn';
  step: string;
  /** What the step's word means, on hover. */
  title: string;
  /** Beside the spell's name at the head. */
  head: string;
}

export function hazardKindWords(kind: RoomHazardKind): HazardWords {
  switch (kind) {
    case 'moves':
      return {
        chip: 'chip bad',
        step: t('cards.route.stepMoves'),
        title: t('cards.route.stepMovesTitle'),
        head: t('cards.route.hazardMoves')
      };
    case 'unread':
      return {
        chip: 'chip warn',
        step: t('cards.route.stepUnread'),
        title: t('cards.route.stepUnreadTitle'),
        head: t('cards.route.hazardUnread')
      };
    case 'summons':
      return {
        chip: 'chip warn',
        step: t('cards.route.stepSummons'),
        title: t('cards.route.stepSummonsTitle'),
        head: t('cards.route.hazardSummons')
      };
    default: {
      const never: never = kind;
      return never;
    }
  }
}
