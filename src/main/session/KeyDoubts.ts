/**
 * The key rows a shared name on the ring was tried as and refused. `iron key`
 * is three rows in the shipped realm (the troll's, Inquisitor Fulgore's, the
 * inquisitor's), so a ring listing one may hold the row a door wants; the walk
 * tries it, and `Your command had no effect.` rules that row out until the
 * keys change. Without this the router would plan the same door again every
 * lap. `mudengine-world` › parts/routing.md.
 */
import type { CharacterState } from '../../shared/character';

export class KeyDoubts {
  /** The keys the refusals were heard against, and the rows refused. */
  private ring = '';
  private readonly refused = new Set<number>();

  /** The candidate rows still open for these keys: `Inventory.maybeRows` less the refused. */
  open(state: CharacterState): number[] {
    const { maybeRows } = state.inventory;
    if (this.ringOf(state) !== this.ring || this.refused.size === 0) return maybeRows;
    return maybeRows.filter((id) => !this.refused.has(id));
  }

  /**
   * The server refused the door of row `keyId` to the key called `name`. True
   * when that rules the row out: only for a candidate, and only while the ring
   * holds one key of that name, since with two the server tried one of them
   * and nothing says which.
   */
  refuse(state: CharacterState, keyId: number, name: string): boolean {
    const { keys, maybeRows } = state.inventory;
    const copies = keys.filter((key) => key.toLowerCase() === name.toLowerCase()).length;
    if (!maybeRows.includes(keyId) || copies !== 1) return false;
    const ring = this.ringOf(state);
    if (ring !== this.ring) {
      this.ring = ring;
      this.refused.clear();
    }
    this.refused.add(keyId);
    return true;
  }

  private ringOf(state: CharacterState): string {
    return state.inventory.keys.join('\n');
  }
}
