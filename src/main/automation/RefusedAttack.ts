/**
 * The attacks the server said no to. An answer that changed nothing cannot
 * be met by sending the same command straight back: it is held for the wait an
 * attack has (`AutoCombat.engageCooldown`). See `mudengine-automation` ›
 * `parts/combat.md` › *The wait for an attack's answer ends when the server
 * says no*.
 */
export interface Refused {
  /** The monster, by `mobKey`. */
  key: string;
  command: string;
  /** The weapon in hand: another one makes it another attack. */
  hand: string | null;
  at: number;
}

const attackId = ({ key, command, hand }: Refused): string => JSON.stringify([key, command, hand]);

/** Whether `attack` is in `kept` inside `wait`; what has outlived it goes. */
function within(kept: Map<string, number>, attack: Refused, wait: number): boolean {
  for (const [id, at] of kept) if (attack.at - at >= wait) kept.delete(id);
  return kept.has(attackId(attack));
}

export class RefusedAttack {
  /** When each attack was held, by `attackId`; older than the wait is dropped. */
  private readonly held = new Map<string, number>();
  /** When each attack last found nothing, by `attackId`; older than the wait is dropped. */
  private readonly missed = new Map<string, number>();

  /** The server refused this attack outright. */
  refuse(attack: Refused): void {
    this.held.set(attackId(attack), attack.at);
  }

  /**
   * `Your command had no effect.`: the command's name found nothing here. The
   * first may be a monster that died as it went out, and one of its name still
   * standing is owed its attack at once. The same answer again within `wait`
   * is a name the server will not match, and the attack is held: true. Soul
   * sent `aa The angry stone giant shaman` 140 times in 14 seconds (OCI
   * MajorBBS, 2027-01-02), the room read again and the shaman listed each time.
   */
  foundNothing(attack: Refused, wait: number): boolean {
    const again = within(this.missed, attack, wait);
    this.missed.set(attackId(attack), attack.at);
    if (again) this.refuse(attack);
    return again;
  }

  /** Whether this attack is still held. */
  holds(attack: Refused, wait: number): boolean {
    return within(this.held, attack, wait);
  }

  /** `*Combat Engaged*`: the server matched a name, so what found nothing before it is settled. */
  engaged(): void {
    this.missed.clear();
  }

  reset(): void {
    this.held.clear();
    this.missed.clear();
  }
}
