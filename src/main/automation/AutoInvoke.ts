/**
 * Using a chosen carried item for the blessing it casts (`use <item>`), when
 * that blessing is not up. The realm's reading (unlimited items, spells with a
 * duration, a weapon or armour only while worn) is `renewingBlessing`, shared
 * with the Spells page's list. On top of it: only the items Auto Choose
 * Blessings picked (`ChosenItems`), else those in `invokeWith`; only when the
 * spell's mana is there (an item cast costs it, `MA=21` to `MA=13` on the
 * wire); never over a blessing up that its cast would take off; never in a
 * fight or while a token that negates is next (`NegateDue`); one cast a round
 * (`CastGate`). The server's answer to a `use` is read (`invokeAnswer.ts`): a
 * failed roll or spent round is tried again, a refusal holds the item and is
 * said. A bless weapon or bless armour in the pack is put on for the `use` and
 * what it took the place of put back (`useFromPackSteps`), watched by
 * `SwapBack`. See
 * `mudengine-automation` › parts/recovery.md, *A weapon that blesses is
 * chosen, and pays the spell's mana*.
 */
import type { SafetyDecision } from '../../shared/automation';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import type { SpellsConfig } from '../../shared/config';
import { NO_NEGATE_DUE, type NegateDue } from '../../shared/cashRun';
import { takesOff } from '../../shared/blessingeffects';
import type { BlessingsDue } from '../../shared/blessings';
import { isEquipCommand } from '../../shared/gear';
import { bareName, sameItem } from '../../shared/items';
import {
  renewingBlessing,
  chosenToInvoke,
  NO_CHOSEN_ITEMS,
  type BlessingRealm,
  type ChosenItems
} from '../../shared/invoke';
import {
  gatedCast,
  OPEN_CAST_GATE,
  sameSpell,
  spellIsUp,
  stamped,
  type CastGate
} from '../../shared/spellcraft';
import { useFromPackSteps, type WornReads } from '../../shared/wornForUse';
import type { WorldSpell } from '../../shared/world';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { taken, type CommandQueue, type Intent } from './CommandQueue';
import { answerOf, holdFor, stillHeld, type InvokeHold, type UseOut } from './invokeAnswer';
import type { ChargeLedger } from './ItemCharges';
import { canPayFor } from './mana';
import type { SessionModule } from './Module';
import { PartySpellHold } from './PartySpellHold';
import { SwapBack, type AwaitedWeapon, type SwapBackEvents } from './SwapBack';

/** What this needs of the realm, injected as functions. */
export interface InvokeSources extends BlessingRealm, WornReads, BlessingsDue {
  /**
   * A spell by name, for the buff list, which carries words, not ids.
   *
   * Both sides of *is this buff already up* are resolved to the realm's own
   * id before they are compared, which is the reading `Blessings.sameSpell`
   * settled on and for its reason: the server prints a spell's whole name
   * where a configuration may hold a short one.
   */
  spellNamed(name: string): WorldSpell | null;
  /** The uses left on a charged item, and a look to learn them (`ItemCharges`, todo 44). */
  charges: Pick<ChargeLedger, 'usesLeft' | 'lookOnce' | 'used'>;
  /** A fight running, asked for or still swinging, on the state at the send (`fightHere`). */
  fightHere(): boolean;
  /** Whether a swap for `item` may start now: only in the off-round (`BlessRound.swapGoes`). */
  swapGoes(item: string): boolean;
}

/** Where a refusal to use an item is said, and a fighting weapon not put back. */
export interface AutoInvokeEvents extends SwapBackEvents {
  decided?(decision: SafetyDecision): void;
}

/** The coalesce keys of a swap's commands, by which the queue says one is still waiting. */
const SWAP_KEY = 'invoke-swap:';
/** The same for armour worn from the pack, which a fight wanting the hand leaves alone. */
const WORN_KEY = 'invoke-worn:';

/** What a chosen item would give now, and whether it is put on from the pack first. */
interface Offer {
  spell: WorldSpell;
  several: boolean;
  swap: boolean;
  /** A weapon by the realm's word: wielded rather than worn. */
  weapon: boolean;
}

/** The two settings this reads: the switch and the items it may use. */
type InvokeSettings = Pick<SpellsConfig, 'invokeItems' | 'invokeWith'>;

export class AutoInvoke implements SessionModule {
  /** When each item's `use` last went out, so one in flight is not repeated. */
  private readonly sentAt = new Map<string, number>();
  /** The `use` the server has not answered yet, and when it went. */
  private out: { use: UseOut; at: number } | null = null;
  /** Items a refusal holds, by the pack's spelling. */
  private readonly held = new Map<string, InvokeHold>();
  /** Charged items said to be at none left, so the refusal is said once until the uses come back. */
  private readonly saidSpent = new Set<string>();
  private enabled = false;
  private chosen: readonly string[] = [];
  /** Since when each item has waited for a blessing about to be cast that takes its own off. */
  private readonly waitingSince = new Map<string, number>();
  private readonly swapBack: SwapBack;
  /** The spell of the swap last asked for; read only while one is under way (`swapUnderWay`). */
  private swapping: WorldSpell | null = null;

  constructor(
    spells: InvokeSettings,
    enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly sources: InvokeSources,
    private readonly gate: CastGate = OPEN_CAST_GATE,
    private readonly now: () => number = () => Date.now(),
    private readonly picked: ChosenItems = NO_CHOSEN_ITEMS,
    private readonly events: AutoInvokeEvents = {},
    private readonly negate: NegateDue = NO_NEGATE_DUE
  ) {
    this.swapBack = new SwapBack(events, now);
    this.configure(spells, enabled);
  }

  configure(spells: InvokeSettings, enabled: boolean): void {
    // `invokeItems` switches the hand list only: an item Auto Choose Blessings
    // picked is used without it, or the choice it names would go unused.
    this.enabled = enabled;
    this.chosen = spells.invokeItems ? spells.invokeWith : [];
  }

  reset(): void {
    this.sentAt.clear();
    this.held.clear();
    this.saidSpent.clear();
    this.partyHold.reset();
    this.waitingSince.clear();
    this.out = null;
    this.swapBack.reset();
  }

  /**
   * The server's answer to the outstanding `use`. Read only while it is
   * outstanding, for as long as the retry floor treats it as in flight, since
   * no sentence but the equipped one names the item.
   */
  onBlock(block: Block, before: CharacterState): void {
    const out = this.out;
    if (out === null) return;
    if (this.now() - out.at >= tuning().spells.blessRetryMs) {
      this.out = null;
      return;
    }
    const { use } = out;
    const answer = answerOf(
      block,
      use,
      (printed) => sameSpell(printed, use.spell, before.spellbook, this.sources.spellNamed),
      (printed) => sameItem(printed, use.item)
    );
    if (answer === null) return;
    this.out = null;
    if (answer === 'landed') {
      this.sources.charges.used(use.item);
      return;
    }
    // Tried again next round: the cast gate paces it, not the retry floor.
    this.sentAt.delete(use.item);
    const hold = holdFor(answer, before);
    if (hold === null) return;
    // A charged item at none left is held by the ledger's count, which the cleanup refills.
    const today = hold.answer === 'used-up' && this.charged(use.item);
    if (today) this.saidSpent.add(use.item);
    else this.held.set(use.item, hold);
    this.events.decided?.({
      at: this.now(),
      action: 'use',
      because: use.item,
      acted: false,
      refused: today ? t('automation.invoke.usedUpToday', { item: use.item }) : refusalOf(hold, use)
    });
  }

  /**
   * Considers the pack against the buffs that are up, and asks for at most one.
   *
   * One per state change, deliberately: two `use` commands in a breath is two
   * rounds spent, and the second buff is still there to ask for on the next
   * status line.
   */
  consider(state: CharacterState): void {
    // Watched with the switch off too: a swap started before it went off still
    // has to end with the fighting weapon in hand.
    this.swapBack.check(state);
    if (!this.enabled) return;
    // A `use` spends the round like a cast. Blessing is what you do before a
    // fight, not during one.
    if (state.inCombat) return;
    // A cash run's token is next, and its negate magic would take the blessing off.
    if (this.negate.negateDue) return;
    // An unlisted pack is not an empty one — the router and `AutoKeys` refuse
    // on the same silence, and this refuses on it too rather than asking for
    // items nobody has read.
    if (state.inventory.listedAt === null) return;
    // One swap at a time: the hand is not settled until it ends.
    if (this.swapBack.pending) return;

    const now = this.now();
    const chosen = this.chosenNow();
    if (chosen.length === 0) return;
    for (const carried of state.inventory.items) {
      const name = bareName(carried.name);
      if (!chosenToInvoke(chosen, name)) continue;
      const hold = this.held.get(name);
      if (hold !== undefined && stillHeld(hold, state)) continue;
      this.held.delete(name);
      const found = this.offer(name, carried.equipped, state);
      if (found === null) continue;
      const { spell } = found;
      if (this.partyHold.holds(state, spell, name)) continue;

      /*
       * The same retry floor a blessing's own recast uses. A `use` the server
       * swallowed, refused, or answered with a sentence this client does not
       * read must not be re-sent on every status line — and the buff landing
       * is what actually stops it, since the spell's onset is in the message
       * table and reaches `state.buffs`.
       */
      if (this.usedLately(name, now)) continue;

      if (found.swap) {
        if (this.swap(name, found, state, now)) return;
        continue;
      }
      this.queue.enqueue({
        // The item's own name, as the pack listed it: `use` reads everything
        // before the last word as the item, and the last word as an exit —
        // which is why nothing is appended here (see `Walker`'s key rung).
        command: `use ${name}`,
        priority: 'probe',
        coalesceKey: `invoke:${name}`,
        decision: 'invoke-item',
        expiresAt: now + tuning().spells.buffExpiresMs,
        reason: t('automation.invoke.reason', { item: name, spell: spell.name }),
        // Spent when the `use` leaves, so one held for the round is proposed
        // again rather than waiting out `blessRetryMs`.
        // The refusal is read here (`onBlock`): an item of several spells is refused for each after the first.
        ...gatedCast(this.gate, spell.name, () => this.used(name, found), 'own')
      });
      return;
    }
  }

  /**
   * The spells `consider` is about to use a chosen item for, and that of a
   * swap under way until its last command has gone and the weapon is back.
   * A walk in the dark waits for one that gives light (`walk/LightBlessing.ts`).
   * A reading only: nothing is asked for, said or forgotten here.
   */
  due(state: CharacterState): readonly WorldSpell[] {
    if (this.swapping !== null && this.swapUnderWay) return [this.swapping];
    if (!this.enabled || this.negate.negateDue || state.inventory.listedAt === null) return [];
    const chosen = this.chosenNow();
    if (chosen.length === 0) return [];
    const now = this.now();
    return state.inventory.items.flatMap((carried) => {
      const name = bareName(carried.name);
      if (!chosenToInvoke(chosen, name) || this.usedLately(name, now)) return [];
      const hold = this.held.get(name);
      if (hold !== undefined && stillHeld(hold, state)) return [];
      const blessing = renewingBlessing(name, this.sources);
      if (blessing === null || !this.worthUsing(blessing.spell, state)) return [];
      if (blessing.capacity.kind === 'charged' && this.sources.charges.usesLeft(name) === 0)
        return [];
      if (this.takenOffNext(blessing.spell, state) && this.waits(name, now)) return [];
      return [blessing.spell];
    });
  }

  /** Auto Choose Blessings' items where it has chosen; the hand list otherwise. */
  private chosenNow(): readonly string[] {
    return this.picked.chosenItems() ?? this.chosen;
  }

  /** Whether `name`'s `use` went out within the retry floor. */
  private usedLately(name: string, now: number): boolean {
    return now - (this.sentAt.get(name) ?? 0) < tuning().spells.blessRetryMs;
  }

  /** A swap's commands still queued, or its weapon not yet back in hand. */
  private get swapUnderWay(): boolean {
    return (
      this.swapBack.pending ||
      this.queue.queued(
        ({ coalesceKey: key }) =>
          key !== undefined && (key.startsWith(SWAP_KEY) || key.startsWith(WORN_KEY))
      )
    );
  }

  /**
   * The weapon hand is wanted for a fight (`EquipmentManager.wieldFor`): a
   * weapon swap's commands still queued are dropped, and the weapon it would
   * have put back is returned for that module to put back after the fight;
   * null where no weapon swap had started. Armour worn from the pack is left
   * to finish.
   */
  yieldHand(): string | null {
    // `WORN_KEY` commands are not cancelled: the hand is not theirs.
    this.queue.cancel((intent) => intent.coalesceKey?.startsWith(SWAP_KEY) === true);
    return this.swapBack.handOver();
  }

  /** The two-hander on its way back into the hand after an off-hand item's `use`, or null. */
  weaponAwaited(state: CharacterState): AwaitedWeapon | null {
    return this.swapBack.awaited(state);
  }

  /**
   * The `use` went: the retry floor starts and its answer is read. Returns
   * what undoes both, for a `use` the server threw away unread.
   */
  private used(name: string, found: Offer): () => void {
    const floor = stamped(this.sentAt, name, this.now());
    const out = {
      use: { item: name, spell: found.spell.name, several: found.several },
      at: this.now()
    };
    this.out = out;
    return () => {
      floor();
      if (this.out === out) this.out = null;
    };
  }

  /**
   * A bless weapon in the pack: wielded, used, and the fighting weapon (and a
   * two-hander's off-hand) put back. Bless armour in the pack: worn, used,
   * and what was in its slot, or the two-hander it needed off, put back on. In
   * one band so nothing of this module's comes between. It starts only in the
   * off-round. The rest are dropped with a first that is (a fight, the
   * off-round over, the round's cast spent, expired); once the first has gone
   * they all follow, the `use` included, fight or not. A `use` the server
   * refuses for the round's cast is asked again next round (`onBlock`).
   * False where there is nothing to swap.
   */
  private swap(name: string, found: Offer, state: CharacterState, now: number): boolean {
    // A fight running or asked for (`aa` unanswered) is a fight: never swap into one.
    if (this.sources.fightHere()) return false;
    // Another module's `wear` or `remove` waiting (a gear set, a reach weapon
    // going back): the hand this would put back is not settled yet.
    if (this.queue.queued((intent) => isEquipCommand(intent.command))) return false;
    const plan = useFromPackSteps(name, found.weapon, state.inventory.items, this.sources);
    if (plan === null) return false;
    const { commands, useAt, putBack, hand } = plan;
    const spell = found.spell.name;
    const expiresAt = now + tuning().spells.buffExpiresMs;
    const key = hand === 'wields' ? SWAP_KEY : WORN_KEY;
    const reason = found.weapon
      ? t('automation.invoke.swapReason', { item: name, spell })
      : putBack === null
        ? t('automation.invoke.wearReason', { item: name, spell })
        : t('automation.invoke.wearBackReason', { item: name, spell, back: putBack });
    const wanted = (): boolean =>
      !this.sources.fightHere() && this.sources.swapGoes(name) && this.gate.mayCast(spell);
    let started = false;
    const last = commands.length - 1;
    const stepKey = (index: number, command: string): string => `${key}${index}:${command}`;
    const firstKey = stepKey(0, commands[0] ?? '');
    /*
     * The first command can wait behind a full window (an `i` and a step in
     * flight), and what follows it stays queued for as long as it will still
     * go. Every step asks this while it waits, the first included, so one
     * that lapses between the queue's expiry pass and this one takes the
     * rest with it: the queue asks the later steps before the first.
     */
    const firstWillGo = (): boolean =>
      this.queue.queued((intent) => intent.coalesceKey === firstKey) && wanted();
    /*
     * Once the first has gone neither a fight nor the gate is asked again. The
     * gate says no in the middle of a chunk (`CastRound.mayCast`), which the
     * queue takes as no for good: the cross went on and off with no `use`
     * between, twice in a minute, and no light (Festus, 2026-12-24 17:16:05).
     */
    const goes = (): boolean => started || firstWillGo();
    const steps = commands.map((command, index): Intent => {
      const step = {
        command,
        priority: 'probe' as const,
        coalesceKey: stepKey(index, command),
        decision: 'invoke-item' as const,
        reason
      };
      const backSent = (): void => {
        if (index === last) this.swapBack.backSent();
      };
      if (index === 0)
        return {
          ...step,
          expiresAt,
          stillWanted: firstWillGo,
          onSent: () => {
            started = true;
            this.sentAt.set(name, this.now());
            this.swapBack.begun();
            backSent();
          }
        };
      if (index === useAt) {
        const cast = gatedCast(this.gate, spell, () => this.used(name, found), 'own');
        return {
          ...step,
          ...cast,
          stillWanted: goes,
          onSent: () => {
            cast.onSent();
            backSent();
          }
        };
      }
      return { ...step, stillWanted: goes, onSent: backSent };
    });
    const [first, ...rest] = steps;
    if (first === undefined) return false;
    this.swapping = found.spell;
    // Armed before the offer: the queue may send the first command at once.
    // Nothing to put back (an empty hand or slot): the bless item stays on.
    if (putBack !== null)
      this.swapBack.queued(name, putBack, plan.kept, hand, () =>
        this.queue.queued((intent) => intent.coalesceKey?.startsWith(key) === true)
      );
    const offered = this.queue.offer(first);
    // Refused at the door (switched off, held): nothing of the swap goes.
    if (!taken(offered)) {
      this.swapBack.reset();
      return false;
    }
    for (const step of rest) this.queue.enqueue(step);
    return true;
  }

  private readonly partyHold = new PartySpellHold((item) =>
    this.events.decided?.({
      at: this.now(),
      action: 'use',
      because: item,
      acted: false,
      refused: t('automation.invoke.partyHeld', { item })
    })
  );

  /** A charged item at none left, said once until its uses come back. */
  private saySpent(item: string): void {
    if (this.saidSpent.has(item)) return;
    this.saidSpent.add(item);
    this.events.decided?.({
      at: this.now(),
      action: 'use',
      because: item,
      acted: false,
      refused: t('automation.invoke.usedUpToday', { item })
    });
  }

  /** Whether the realm gives `item` a count of uses rather than for ever. */
  private charged(item: string): boolean {
    return renewingBlessing(item, this.sources)?.capacity.kind === 'charged';
  }

  /**
   * The buff this chosen item would give now, or null when it would give
   * none worth asking for: the realm's reading first, then the hand, the
   * mana, and the buffs that are up. A weapon or armour in the pack is
   * offered as a swap.
   */
  private offer(name: string, equipped: boolean, state: CharacterState): Offer | null {
    const blessing = renewingBlessing(name, this.sources);
    if (blessing === null) return null;
    if (blessing.capacity.kind === 'charged') {
      const left = this.sources.charges.usesLeft(name);
      if (left === 0) {
        this.saySpent(name);
        return null;
      }
      this.saidSpent.delete(name);
      if (left === null)
        this.sources.charges.lookOnce(name, t('automation.invoke.lookReason', { item: name }));
    }
    const swap = blessing.mustBeEquipped && !equipped;
    const { spell, several, weapon } = blessing;
    if (!this.worthUsing(spell, state)) return null;
    if (!this.takenOffNext(spell, state)) {
      this.waitingSince.delete(name);
      return { spell, several, swap, weapon };
    }
    const now = this.now();
    if (!this.waitingSince.has(name)) this.waitingSince.set(name, now);
    return this.waits(name, now) ? null : { spell, several, swap, weapon };
  }

  /** Whether `spell` can be paid for, is not up, and takes no blessing off that is. */
  private worthUsing(spell: WorldSpell, state: CharacterState): boolean {
    if (!canPayFor(state, spell.mana ?? null)) return false;
    // Already up, under its own name or any the establishing sentence could
    // have meant (`sameSpell`: the server prints the whole name).
    if (spellIsUp(state.buffs, spell.name, state.spellbook, this.sources.spellNamed)) return false;
    // A blessing up that this one's cast would take off (`RemovesSpell`): the one up stays.
    return !state.buffs.some((buff) => {
      const up = this.sources.spellNamed(buff.spell);
      return up !== null && up.id !== spell.id && takesOff(spell, up);
    });
  }

  /**
   * The other way round the item is used: zeal's cast takes off the engraved
   * warhorn's blast, and the blast cast after zeal stays up beside it until
   * zeal is cast again (`Spell.cs`, source; Festus, 2026-11-18: held while
   * zeal was up, the warhorn was never used). It waits only while such a
   * blessing is about to be cast, and no longer than one retry window
   * (`waits`), so a row that never comes up does not hold the item.
   */
  private takenOffNext(spell: WorldSpell, state: CharacterState): boolean {
    return this.sources.selfDue(state).some((row) => {
      const cast = this.sources.spellNamed(row);
      return cast !== null && cast.id !== spell.id && takesOff(cast, spell);
    });
  }

  /** Whether `name` still waits for the blessing that takes its own off. */
  private waits(name: string, now: number): boolean {
    return now - (this.waitingSince.get(name) ?? now) < tuning().spells.blessRetryMs;
  }
}

/** What a refusal is said as, on the Spells page and in the notice. */
function refusalOf(hold: InvokeHold, use: UseOut): string {
  const params = { item: use.item, spell: use.spell };
  switch (hold.answer) {
    case 'short-of-mana':
      return t('automation.invoke.shortOfMana', params);
    case 'not-equipped':
      return t('automation.invoke.notEquipped', params);
    case 'used-up':
      return t('automation.invoke.usedUp', params);
    default: {
      const unreachable: never = hold;
      return unreachable;
    }
  }
}
