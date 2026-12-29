/**
 * Whether the fighting weapon is back in hand after a bless weapon was wielded
 * from the pack for its `use` (todo 42), or the armour back on after bless
 * armour took its slot, and saying so when it is not. The swap-back can fail
 * (the item dropped or stolen, `You may not wear that item!`), and a
 * character must never fight on in the bless item without the player
 * knowing. Reads the pack's worn items only; `AutoInvoke` arms it.
 */
import type { CharacterState } from '../../shared/character';
import { heldWeapon } from '../../shared/hands';
import { sameItem } from '../../shared/items';
import type { HandUse } from '../../shared/wornForUse';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { NoticeSink } from '../../shared/decisionSettings';

export interface SwapBackEvents {
  notice?: NoticeSink;
}

/** A two-hander on its way back into the hand, and the item it came off for. */
export interface AwaitedWeapon {
  back: string;
  bless: string;
}

interface Armed {
  bless: string;
  /**
   * What goes back on: the weapon that was in hand, else the off-hand a
   * two-hander took off, else the armour that was in the bless armour's slot.
   */
  back: string;
  /** Everything the swap takes off or could take off, all worn again when it has settled. */
  kept: readonly string[];
  /** What the swap does with the weapon hand, which a fight may ask for. */
  hand: HandUse;
  /** Whether any of the swap's commands still waits in the queue. */
  inQueue: () => boolean;
  /** Whether the swap's first command went out, taking `back` out of hand. */
  begun: boolean;
  /** When the swap's last command went out; null until it has. */
  backSentAt: number | null;
}

export class SwapBack {
  private armed: Armed | null = null;

  constructor(
    private readonly events: SwapBackEvents,
    private readonly now: () => number
  ) {}

  /** A swap is under way: nothing else is wielded until it settles. */
  get pending(): boolean {
    return this.armed !== null;
  }

  /** A swap was queued, so no second one is queued behind it. */
  queued(
    bless: string,
    back: string,
    kept: readonly string[],
    hand: HandUse,
    inQueue: () => boolean
  ): void {
    this.armed = { bless, back, kept, hand, inQueue, begun: false, backSentAt: null };
  }

  /** The swap's first command went out. */
  begun(): void {
    if (this.armed !== null) this.armed = { ...this.armed, begun: true };
  }

  /** The swap's last command went out. */
  backSent(): void {
    if (this.armed !== null) this.armed = { ...this.armed, backSentAt: this.now() };
  }

  /**
   * The character left the realm. The commands putting `back` on went with the queue,
   * so a swap that had begun is said.
   */
  reset(): void {
    const armed = this.armed;
    this.armed = null;
    if (armed?.begun !== true) return;
    this.events.notice?.(
      t('automation.invoke.swapCutOff', { back: armed.back, item: armed.bless }),
      'swap-back-check'
    );
  }

  /**
   * The two-hander an off-hand item needed off, from its `remove` until
   * `state` has it back or the watch gives up; else null. Read off the state
   * handed in, since auto-combat asks before `check` has seen the line that
   * put the weapon back, and the next line can be a round away.
   */
  awaited(state: CharacterState): AwaitedWeapon | null {
    const armed = this.armed;
    return armed?.hand === 'empties' && armed.begun && this.onItsWay(armed, state)
      ? { back: armed.back, bless: armed.bless }
      : null;
  }

  /**
   * Ends a weapon swap's watch, giving the weapon to put back where the
   * swap's first command went. A swap that wields nothing stays: its own
   * commands have to take the item off before the weapon can go back.
   */
  handOver(): string | null {
    const armed = this.armed;
    if (armed !== null && armed.hand !== 'wields') return null;
    this.armed = null;
    return armed?.begun === true ? armed.back : null;
  }

  /**
   * On every state change. Ended by the queue, never by a clock of its own:
   * forgotten when nothing of a swap whose first command never went is still
   * queued, settled when all of `kept` is worn after the last command went. Said
   * once when the commands putting `back` were dropped from the queue, or
   * `swapBackMs` passes after they went with `back` not in hand.
   */
  check(state: CharacterState): void {
    const armed = this.armed;
    if (armed === null || state.inventory.listedAt === null) return;
    if (!armed.begun) {
      // The first command was dropped (a fight, the round's cast spent,
      // expired): nothing left the hand, so there is nothing to put back.
      if (!armed.inQueue()) this.armed = null;
      return;
    }
    if (this.onItsWay(armed, state)) return;
    this.armed = null;
    const off = leftOff(armed, state);
    if (armed.backSentAt !== null && off === undefined) return;
    const held = heldWeapon(state.inventory.items);
    const missing = off ?? armed.back;
    this.events.notice?.(
      armed.hand !== 'keeps' && missing === armed.back
        ? t('automation.invoke.notPutBack', {
            weapon: missing,
            held: held?.name ?? t('automation.invoke.emptyHand'),
            item: armed.bless
          })
        : t('automation.invoke.notWornBack', { back: missing, item: armed.bless }),
      'swap-back-check'
    );
  }

  /** Whether what a begun swap took off is still coming: its commands queued, or sent and not worn yet. */
  private onItsWay(armed: Armed, state: CharacterState): boolean {
    // Behind whatever a fight queued first.
    if (armed.backSentAt === null) return armed.inQueue();
    if (leftOff(armed, state) === undefined) return false;
    return this.now() - armed.backSentAt < tuning().spells.swapBackMs;
  }
}

/** The first of what the swap took off that `state` does not have worn; undefined once all is. */
function leftOff(armed: Armed, state: CharacterState): string | undefined {
  return armed.kept.find(
    (name) => !state.inventory.items.some((item) => item.equipped && sameItem(item.name, name))
  );
}
