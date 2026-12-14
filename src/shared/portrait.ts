/**
 * A character's portrait from the art server (todo 20261019-0931-01): the
 * facts a request carries, what comes back, the port main draws through, and
 * what the character panel is told. The facts are the game's own words only:
 * the server refuses anything else, and takes no prompt text.
 */
import type { LookStat } from './lookBands';

export interface PortraitGear {
  /** The slot as the listing printed it: `Weapon Hand`. */
  slot: string;
  item: string;
}

/**
 * Field names as the art server takes them; `class` is the server's word. Each stat goes twice:
 * the look's phrase, and the number from `st`. The server places the number in one of seven steps
 * between the lowest and highest any race can have, and draws from the step even where the phrase
 * says otherwise. The phrases stop at 100 or 110, so 110 and 137 strength read alike.
 */
export type PortraitFacts = {
  race: string;
  class: string;
  gender?: string;
  hair?: string;
  eyes?: string;
  stats: Record<LookStat, number>;
  gear: PortraitGear[];
} & Record<LookStat, string>;

export type PortraitResult =
  | { kind: 'picture'; bytes: Uint8Array; type: 'image/webp' | 'image/png' }
  /** The server said no (any status below 500 but 429), and why; not asked again this session. */
  | { kind: 'refused'; reason: string }
  /**
   * No answer, a broken one, the server down or with a full queue (a 5xx): asked again on the
   * next entry. The reason is ours or its.
   */
  | { kind: 'unreachable'; reason: string }
  /**
   * Over one of the server's limits (a 429): no new drawing of this kind is asked of it, for any
   * character, until `until`, the time it named or `tuning.art.limitedMs`.
   */
  | { kind: 'limited'; reason: string; until: number }
  /** This build carries no build secret, so it cannot register. */
  | { kind: 'unavailable' };

/**
 * Whose portrait is asked for. It goes beside the facts, never in them: the art server keeps it
 * only to name the picture in its gallery. It draws from the facts alone, and they alone are the key.
 */
export interface PortraitAsker {
  name: string;
  realm: string | null;
}

/** What main draws portraits through; a fake server answers it in tests. */
export interface PortraitSource {
  portraitOf(
    facts: PortraitFacts,
    cancelled: () => boolean,
    asker: PortraitAsker | null
  ): Promise<PortraitResult>;
}

/**
 * A living portrait's stages after the drawn one (todo 20261209-1200-01): a film still
 * (photographic, `image/webp`), then an idle loop made from it (`video/mp4`), then an attack and
 * a cast clip (`video/mp4`, todo 20261212-0111-01), each played once over the loop when
 * the character swings or casts. The server keys them on the portrait's facts with each stat as
 * low, mid or high, so many portraits share one. A class that casts nothing has no cast clip.
 */
export type LivingStage = 'film' | 'idle' | ActionClip;

/** The one-shot clips: each starts and ends in the loop's own pose, so it cuts in at any frame. */
export type ActionClip = 'attack' | 'cast';

export const ACTION_CLIPS: readonly ActionClip[] = ['attack', 'cast'];

/**
 * The character's own swing or cast, the n-th this session, for the portrait to play its clip
 * once. Only told while that clip is made.
 */
export interface PortraitAction {
  kind: ActionClip;
  n: number;
}

export type LivingResult =
  | Exclude<PortraitResult, { kind: 'picture' }>
  | { kind: 'picture'; bytes: Uint8Array; type: 'image/webp' }
  | { kind: 'loop'; bytes: Uint8Array; type: 'video/mp4' };

/** What main asks for a drawn portrait's living stages through; asked with the portrait's facts. */
export interface LivingSource {
  livingOf(
    facts: PortraitFacts,
    stage: LivingStage,
    cancelled: () => boolean,
    asker: PortraitAsker | null
  ): Promise<LivingResult>;
}

/** Why the panel shows what it shows. */
export type PortraitStatus =
  | { kind: 'drawn' }
  /** `art.enabled` is off. */
  | { kind: 'off' }
  | { kind: 'unavailable' }
  /** Race, class, stats, gear or the look at this character not read yet. */
  | { kind: 'incomplete' }
  /** Asked, and the server is drawing it. */
  | { kind: 'waiting' }
  /** New facts, and this character had a new portrait drawn less than an hour ago: asked at `until`. */
  | { kind: 'held'; until: number }
  /** New facts, and the server's limit holds new portraits: asked at `until`. */
  | { kind: 'limited'; reason: string; until: number }
  | { kind: 'refused'; reason: string }
  | { kind: 'unreachable'; reason: string };

/**
 * The last portrait drawn for this character and why it is what it is. The
 * picture is what an `<img>` loads: a `data:` URL in a desktop window, and in
 * a browser tab the address it is served from (`host/web/pictures.ts`). Once
 * the film still is drawn it is the picture; the loop is the idle loop made
 * from it, what a `<video>` plays, or null until it is made. `attack` and `cast` are the clips
 * made from the same still, played once each over the loop at the newest `action`.
 */
export interface PortraitView {
  picture: string | null;
  loop: string | null;
  attack: string | null;
  cast: string | null;
  action: PortraitAction | null;
  status: PortraitStatus;
}

/** What plays over the picture: the loop, its clips and the newest action. */
export type PortraitLiving = Pick<PortraitView, 'loop' | 'attack' | 'cast' | 'action'>;

/** What changed: the status, and the rest only when each is new. */
export type PortraitChange = {
  status: PortraitStatus;
  picture?: string | null;
  loop?: string | null;
  attack?: string | null;
  cast?: string | null;
  action?: PortraitAction | null;
};

/** The view after a change. */
export function withChange(view: PortraitView, change: PortraitChange): PortraitView {
  return {
    picture: change.picture === undefined ? view.picture : change.picture,
    loop: change.loop === undefined ? view.loop : change.loop,
    attack: change.attack === undefined ? view.attack : change.attack,
    cast: change.cast === undefined ? view.cast : change.cast,
    action: change.action === undefined ? view.action : change.action,
    status: change.status
  };
}

/** How a PNG picture crosses to main for the clipboard, the one type every clipboard takes. */
export const PNG_DATA_URL = 'data:image/png;base64,';

export const NO_PORTRAIT: PortraitView = {
  picture: null,
  loop: null,
  attack: null,
  cast: null,
  action: null,
  status: { kind: 'incomplete' }
};
