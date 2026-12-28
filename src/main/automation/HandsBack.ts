/**
 * The weapon and off-hand item going back after the monster a weapon was
 * wielded for is gone, from the first send until the pack shows them on. It is done only on
 * the server's `You are now holding` or `You are now wearing`; with no answer
 * it is sent again, and after the last try it is said to have failed. Until
 * then no fight opens (`EquipmentManager.owedBack`): Soul's put-back went in
 * one burst with the next `aa`, the server answered neither `wear`, and the
 * scythe stayed in hand (OCI, 2026-12-28 22:01:24 UTC). The sending is
 * `EquipmentManager`'s. See `mudengine-automation` › `parts/gear.md`.
 */
import { tuning } from '../app/tuning';
import type { CarriedItem } from '../../shared/character';
import { wornNamed } from '../../shared/gear';
import type { WieldReason } from '../../shared/reach';

/** What goes back: the weapon that was in hand, the off-hand item a two-hander took off, and why they came off. */
export interface OwedBack {
  weapon: string | null;
  item: string | null;
  why: WieldReason;
}

/** What the pack says of a put-back on its way: on, to send again, or given up; `off` is what is still not on. */
export type BackStep =
  | { kind: 'landed'; owed: OwedBack }
  | { kind: 'again'; owed: OwedBack; off: readonly string[] }
  | { kind: 'failed'; owed: OwedBack; off: readonly string[]; tries: number };

interface Sent {
  owed: OwedBack;
  at: number;
  tries: number;
}

export class HandsBack {
  private sent: Sent | null = null;

  constructor(private readonly now: () => number) {}

  /** The put-back went for the first time. */
  start(owed: OwedBack): void {
    this.sent = { owed, at: this.now(), tries: 1 };
  }

  /** The put-back on its way and not yet shown on, or null. */
  get owed(): OwedBack | null {
    return this.sent?.owed ?? null;
  }

  /**
   * Read off each change of the pack; null while the answer is still awaited,
   * or nothing is on its way. `again` counts no try until `resent` says it went.
   */
  check(items: readonly CarriedItem[]): BackStep | null {
    const sent = this.sent;
    if (sent === null) return null;
    const { owed } = sent;
    const off = owedNames(owed).filter((name) => !wornNamed(items, name));
    if (off.length === 0) {
      this.sent = null;
      return { kind: 'landed', owed };
    }
    const { putBackRetryMs, putBackTries } = tuning().combat;
    if (this.now() - sent.at < putBackRetryMs) return null;
    if (sent.tries >= putBackTries) {
      this.sent = null;
      return { kind: 'failed', owed, off, tries: sent.tries };
    }
    return { kind: 'again', owed, off };
  }

  /** The `again` went out: one more try, and the wait starts over. */
  resent(): void {
    if (this.sent !== null)
      this.sent = { ...this.sent, at: this.now(), tries: this.sent.tries + 1 };
  }

  reset(): void {
    this.sent = null;
  }
}

/** The names a put-back holds, weapon first. */
export function owedNames(owed: OwedBack): string[] {
  return [owed.weapon, owed.item].filter((name): name is string => name !== null);
}
