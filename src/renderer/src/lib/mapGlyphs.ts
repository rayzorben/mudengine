/**
 * The exit compass's glyphs, as path data in a 24-unit box: one per kind of
 * place a room's corner badge names, and one per kind of obstacle a
 * corridor's chip names. Stroked, never filled, so each reads at a few pixels
 * in the theme's hue.
 */
import type { RequirementKind } from '@shared/world';
import type { PlaceGlyph } from './compass';

export type GlyphName =
  | PlaceGlyph
  | 'door'
  | 'key'
  | 'coin'
  | 'say'
  | 'bag'
  | 'hidden'
  | 'lock'
  | 'spell'
  | 'level'
  | 'clock'
  | 'unknown'
  | 'up'
  | 'down'
  | 'crown'
  | 'skull';

export const GLYPHS: Record<GlyphName, string> = {
  lair: 'M5 4.5l11 11M19 4.5L8 15.5M13.5 18l4.5-4.5M10.5 18L6 13.5M17 17l3 3M7 17l-3 3',
  shop: 'M5 8.5h14l-1.4 11.5H6.4zM9 8.5V7a3 3 0 0 1 6 0v1.5',
  bank: 'M3 9.5L12 4l9 5.5zM5.5 11v6.5M10 11v6.5M14 11v6.5M18.5 11v6.5M3 20h18',
  temple: 'M12 4.5v15M6 10h12',
  tavern: 'M5 8h10v11.5H5zM15 11h3v5h-3M7.5 4.5v1.5M10 3.8v2.2M12.5 4.5v1.5',
  trainer: 'M12 3.5l7 8h-4v8.5H9v-8.5H5z',
  inn: 'M3 19V6.5M3 15h18v4M21 15v-2.5a3 3 0 0 0-3-3h-7.5V15M5.5 11.8h2.6',
  door: 'M6 21V4h12v17M3 21h18M14.5 12.5h.1',
  key: 'M4 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0M12 12h9M18 12v3.5M21 12v2.5',
  coin: 'M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 7.5v9M9.5 9.5h4a1.8 1.8 0 0 1 0 3.5h-3a1.8 1.8 0 0 0 0 3.5h4',
  say: 'M4 5h16v11H10l-5 4v-4H4z',
  bag: 'M5 8.5h14l-1.4 11.5H6.4zM9 8.5V7a3 3 0 0 1 6 0v1.5M9 13h6',
  hidden:
    'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM9.4 12a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0M4 20L20 4',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  spell: 'M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z',
  level: 'M6 14l6-6 6 6M6 19h12',
  clock: 'M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 7v5l3 2',
  unknown: 'M9 9a3 3 0 1 1 4 2.8c-.7.3-1 .9-1 1.6V15M12 18.5h.1',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  crown: 'M3.5 18.5h17l-1.5-10-4.3 4L12 5.5l-2.7 7-4.3-4z',
  skull:
    'M12 3.5a7.5 7.5 0 0 0-7.5 7.5c0 2.6 1.3 4.3 3 5.2v3.3h9v-3.3c1.7-.9 3-2.6 3-5.2A7.5 7.5 0 0 0 12 3.5zM9 11h.1M15 11h.1M10.5 19.5v-2M13.5 19.5v-2'
};

/** The glyph a corridor's chip wears for what stands in it. A trap is its own triangle. */
export function obstacleGlyph(kind: Exclude<RequirementKind, 'trap'>): GlyphName {
  switch (kind) {
    case 'door':
      return 'door';
    case 'key':
      return 'key';
    case 'level':
      return 'level';
    case 'toll':
      return 'coin';
    case 'text':
      return 'say';
    case 'item':
      return 'bag';
    case 'hidden':
      return 'hidden';
    case 'cast':
    case 'spell':
    case 'room-spell':
      return 'spell';
    case 'timed':
      return 'clock';
    case 'unknown':
      return 'unknown';
    case 'class':
    case 'race':
    case 'alignment':
    case 'ability':
      return 'lock';
    default: {
      const never: never = kind;
      return never;
    }
  }
}
