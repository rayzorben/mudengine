/**
 * A fight the server says is on in which this character never swings. Soul's
 * `aa scythe skeleton` was answered `*Combat Engaged*` and no blow of his
 * followed for 90 rounds, until the player typed an attack (OCI MajorBBS,
 * 2027-01-02 16:04:11 to 16:11:28). That attack printed no `*Combat Off*`
 * first, as a switch there does, so the server had ended the fight unsaid.
 * See `mudengine-automation` › `parts/combat.md` › *An attack that never
 * swings is sent again*.
 */
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import { RoundBeat } from './RoundBeat';
import { isYou } from './RoundCount';

export class SilentFight {
  private readonly beat: RoundBeat;
  /** The rounds opened since this character's last blow, the one running included. */
  private rounds = 0;

  /** `speed`: the realm's (`RealmSpeed`). */
  constructor(speed: () => number) {
    this.beat = new RoundBeat(speed);
  }

  /**
   * One line. True where a round opens behind `tuning.combat.silentRounds`
   * whole rounds with no blow of this character's, and the count starts again.
   */
  heard(block: Pick<Block, 'type' | 'at' | 'groups'>): boolean {
    // Monsters' blows alone open a round: a party member's cast lands between them.
    const theirs = block.type === 'mob-hits' || block.type === 'mob-misses';
    const opens = theirs && this.beat.onBlock(block);
    // A party member's hit is a `user-hits` too, and is not this character's blow.
    const own =
      block.type === 'user-misses' ||
      (block.type === 'user-hits' && isYou(block.groups['attacker']));
    if (own || block.type === 'combat-status') {
      this.rounds = 0;
      return false;
    }
    if (!opens) return false;
    this.rounds += 1;
    if (this.rounds <= tuning().combat.silentRounds) return false;
    this.rounds = 0;
    return true;
  }

  reset(): void {
    this.rounds = 0;
    this.beat.reset();
  }
}
