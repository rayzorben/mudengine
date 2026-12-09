/**
 * Where the game view's HUD pieces stand (user, 2026-12-08): each can be
 * dragged from its own place, and one let go past the window's edge opens in
 * a window of its own, as a card does (`lib/cardWindow.ts`). A piece keeps
 * its place as a shift in px from where `game.css` puts it, so a piece the
 * player never moved follows the window's size as before. Pure, so the suite
 * holds it; see `mudengine-ui` › `parts/game.md`, *Pieces move*.
 */
import { readScreenBox, readWholeNumbers, type ScreenBox } from './cardWindow';
import { t } from './i18n';
import { clamp } from './workspaceBox';

/** Every piece of the HUD that can be moved, in the order the view draws them. */
export const HUD_PIECES = [
  'player',
  'legend',
  'autos',
  'target',
  'party',
  'commands',
  'zoom',
  'character',
  'pack',
  'talkFeed',
  'talkPanel'
] as const;

export type HudPiece = (typeof HUD_PIECES)[number];

/** How far a piece stands from its own place, in px. */
export interface HudShift {
  dx: number;
  dy: number;
}

export const NO_SHIFT: HudShift = { dx: 0, dy: 0 };

/** A moved piece: where it stands in the view, and its own window's box while it is out. */
export interface HudPlace {
  shift: HudShift;
  outside: ScreenBox | null;
}

export type HudPlaces = Readonly<Partial<Record<HudPiece, HudPlace>>>;

const isPiece = (value: string): value is HudPiece =>
  (HUD_PIECES as readonly string[]).includes(value);

/** Stored places, keeping each piece that reads and dropping anything else. Parsed: it comes out of `localStorage`. */
export function readHudPlaces(value: unknown): HudPlaces {
  if (typeof value !== 'object' || value === null) return {};
  const out: Partial<Record<HudPiece, HudPlace>> = {};
  for (const [piece, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isPiece(piece) || typeof raw !== 'object' || raw === null) continue;
    const { shift, outside } = raw as Record<string, unknown>;
    const read = readWholeNumbers(shift, ['dx', 'dy']);
    if (read !== null) out[piece] = { shift: read, outside: readScreenBox(outside) };
  }
  return out;
}

/** The places with one piece's changed, a piece back at its own place and in the view dropped. */
export function withPlace(places: HudPlaces, piece: HudPiece, place: HudPlace): HudPlaces {
  const { [piece]: _was, ...rest } = places;
  const home = place.outside === null && place.shift.dx === 0 && place.shift.dy === 0;
  return home ? rest : { ...rest, [piece]: place };
}

/** A box on screen, in client px. */
export interface DrawnBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The shift that leaves at least `keep` px of a piece in a `width` by
 * `height` window (`tuning.hudKeepInView`), from the piece's box drawn at
 * `drawnAt`.
 */
export function keptInView(
  drawn: DrawnBox,
  drawnAt: HudShift,
  wanted: HudShift,
  view: { width: number; height: number; keep: number }
): HudShift {
  const homeLeft = drawn.left - drawnAt.dx;
  const homeTop = drawn.top - drawnAt.dy;
  const keepX = Math.min(view.keep, drawn.width);
  const keepY = Math.min(view.keep, drawn.height);
  return {
    dx: Math.round(clamp(wanted.dx, keepX - drawn.width - homeLeft, view.width - keepX - homeLeft)),
    dy: Math.round(clamp(wanted.dy, keepY - drawn.height - homeTop, view.height - keepY - homeTop))
  };
}

/** What the activity log says of a piece moved in the view. */
export function describeShift(shift: HudShift): string {
  if (shift.dx === 0 && shift.dy === 0) return 'back in its place';
  const signed = (value: number): string => (value < 0 ? `${value}` : `+${value}`);
  return `moved ${signed(shift.dx)},${signed(shift.dy)} px from its place`;
}

/** What each piece is called, in its own window's title and the activity log. */
export function hudLabel(piece: HudPiece): string {
  switch (piece) {
    case 'player':
      return t('game.hud.player');
    case 'legend':
      return t('game.hud.legend');
    case 'autos':
      return t('game.hud.autos');
    case 'target':
      return t('game.hud.target');
    case 'party':
      return t('game.hud.party');
    case 'commands':
      return t('game.hud.commands');
    case 'zoom':
      return t('game.hud.zoom');
    case 'character':
      return t('game.hud.character');
    case 'pack':
      return t('game.hud.pack');
    case 'talkFeed':
      return t('game.hud.talkFeed');
    case 'talkPanel':
      return t('game.hud.talkPanel');
    default: {
      const never: never = piece;
      return never;
    }
  }
}
