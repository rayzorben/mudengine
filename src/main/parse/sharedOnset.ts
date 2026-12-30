/**
 * Which spell an onset sentence is, where the realm gives one sentence to
 * several: `You feel fast!` is seven hastes and `mirrored shield`, which
 * blinds, so a haste on Cretin was read as blindness and answered with
 * `@blind` eight times (Paradigm, OCI 2026-12-25).
 */
import type { Block } from '../../shared/blocks';
import type { Afflictions } from '../../shared/character';
import { isRoomLine } from '../../shared/messages';
import { tuning } from '../app/tuning';

/**
 * The spells the last landing line belongs to. The server prints it just before
 * the onset: `A cool wind blows around you!` is message 567, which only `black
 * wind` and `wind of haste` print, and only the second starts `You feel fast!`.
 */
export class LandingLine {
  private last: { spells: ReadonlySet<number>; at: number } | null = null;

  /**
   * A `realm-message` block: kept where its row is a spell's and the line is the
   * target's (role 2). The room's line is a spell landing on somebody else.
   */
  read(groups: Block['groups'], at: number): void {
    const spells = groups['spells'];
    if (spells !== undefined && groups['role'] === '2' && !isRoomLine(groups))
      this.last = { spells: new Set(spells.split('|').map(Number)), at };
  }

  forget(): void {
    this.last = null;
  }

  /**
   * The candidates the landing line also belongs to; all of them where it
   * settles nothing. One landing line answers one onset.
   */
  narrow(
    candidates: readonly string[],
    idOf: (name: string) => number | undefined,
    at: number
  ): readonly string[] {
    const landed = this.last;
    if (landed === null || at - landed.at > tuning().spells.onsetWindowMs) return candidates;
    const both = candidates.filter((name) => {
      const id = idOf(name);
      return id !== undefined && landed.spells.has(id);
    });
    if (both.length === 0) return candidates;
    this.last = null;
    return both;
  }
}

/**
 * The conditions a shared sentence turns on, given what each of its spells
 * does: all of them where more of the spells harm than do not, else none.
 * `You feel ill.` is 24 poisons and one spell that is not on Paradigm; `You feel unlucky!`
 * is four curses and one that blinds and holds. A condition left out here is
 * still read off the server's own word for it (`You are blind.`, a fumble).
 */
export function sharedConditions(
  each: ReadonlyArray<ReadonlyArray<keyof Afflictions>>
): ReadonlySet<keyof Afflictions> {
  const harmful = each.filter((conditions) => conditions.length > 0);
  return new Set(harmful.length * 2 > each.length ? harmful.flat() : []);
}
