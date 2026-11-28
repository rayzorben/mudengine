/**
 * What the Hunting card hands the slide-out slot when one of its two panels
 * is opened: the selected spot, or the rated character's sheet and gear.
 * Declared here because the card asks for a panel and `SlideOuts` draws it.
 */
import type { PopoverAnchor } from './popover';
import type { CharacterState } from '@shared/character';
import type { SessionId } from '@shared/ipc';
import type { RoomId } from '@shared/world';

/** What the selected spot's buttons do for the character on the tab. */
export interface HuntActs {
  /** Starts a loop on the shelf by its name. */
  startLoop(name: string): void;
  /** Opens the route panel on a room. */
  walkTo(map: number, room: number): void;
  /** Opens the loop builder with these rooms picked and this name offered. */
  createLoop(rooms: readonly RoomId[], name: string): void;
}

export type HuntPanel = 'spot' | 'sheet';

export interface HuntAsked {
  /** The character whose card asked, and so whose planner the panel reads. */
  readonly session: SessionId;
  readonly panel: HuntPanel;
  readonly anchor: PopoverAnchor;
  /** Null on a pinned float, which acts for nobody. */
  readonly acts: HuntActs | null;
  /** The sheet panel opens with the paste dialog up: a character was just added. */
  readonly paste?: boolean;
}

/** The slot's half the card is handed: which panel is open, and the opener. */
export interface HuntPanelSlot {
  readonly asked: HuntAsked | null;
  select(asked: HuntAsked): void;
}

/**
 * Where a panel hangs: beside the card that opened it. The card itself is the
 * anchor, so a press anywhere on the card (another row, the find field, a
 * filter) leaves the panel open, and the list scrolling under it does too.
 */
export function huntAnchor(control: HTMLElement): PopoverAnchor {
  return control.closest<HTMLElement>('.card') ?? control;
}

/**
 * What of the tab's character moves the planner: main reads its sheet, its
 * worn gear and the rooms it can reach, so a change in any is a reason to ask
 * again. The room itself is left out: a step changes none of them.
 */
export function huntStamp(
  character: Pick<CharacterState, 'name' | 'progress' | 'room' | 'vitals' | 'inventory'>
): string {
  const worn = character.inventory.items
    .filter((item) => item.equipped)
    .map((item) => item.name)
    .join(',');
  return [
    character.name,
    character.progress.level,
    character.room.map === null ? 'unplaced' : 'placed',
    character.vitals.hpMax,
    worn
  ].join('|');
}
