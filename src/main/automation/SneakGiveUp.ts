/**
 * Stops sneaking while the pack holds an item that takes most of the roll
 * away (`heaviestStealthLoss`: a log raft is Stealth -125), once the server
 * has refused `tuning.stealth.giveUpTries` `sn`s in a row. The user,
 * 2026-12-12, after Cretin bought a log raft and sent 520 refused `sn`s in
 * four and a half minutes. With PerfectStealth `sn` never rolls, so nothing
 * is counted.
 * The walk's step, `AutoStealth` and a typed move all ask `gaveUp`.
 * `mudengine-automation` › `parts/walking.md`.
 */
import { holdsPerfectStealth } from '../../shared/abilities';
import type { Block } from '../../shared/blocks';
import { packRows, type CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { heaviestStealthLoss, type StealthLoss, type StealthRow } from '../../shared/stealthLoss';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SessionModule } from './Module';

export class SneakGiveUp implements SessionModule {
  /** Refused `sn`s in a row while `countedFor` was in the pack. */
  private refusals = 0;
  /** The item the refusals were counted under; another item starts again. */
  private countedFor: string | null = null;

  constructor(
    /** The realm's item rows, for a name and its Stealth; none counts nothing. */
    private readonly realm: { item(id: number): StealthRow | undefined } | undefined,
    private readonly tracker: { readonly current: CharacterState },
    private readonly notice?: NoticeSink
  ) {}

  /** A new connection: nothing counted carries over. */
  reset(): void {
    this.forget();
  }

  /** Counts the answers to `sn`, whoever sent it. */
  onBlock(block: Block): void {
    // The bare attempt may have been taken, so the count starts again.
    if (block.type === 'user-sneak-initiate') this.refusals = 0;
    if (block.type !== 'user-sneak-failed') return;
    const loss = this.lossFor(this.tracker.current);
    if (loss === null) return this.forget();
    if (loss.name !== this.countedFor) this.forget();
    this.countedFor = loss.name;
    this.refusals += 1;
    const tries = tuning().stealth.giveUpTries;
    if (this.refusals !== tries) return;
    this.notice?.(
      t('automation.stealth.giveUp', { item: loss.name, stealth: loss.stealth, tries }),
      'hide-sneak'
    );
  }

  /**
   * Whether sneaking is given up for this state. The item leaving the pack
   * ends it, and the count with it, so the item picked up again gets its
   * tries again.
   */
  gaveUp(state: CharacterState): boolean {
    const item = this.countedFor;
    if (item === null) return false;
    const spent = this.refusals >= tuning().stealth.giveUpTries;
    if (this.lossFor(state)?.name === item) return spent;
    this.forget();
    if (spent) this.notice?.(t('automation.stealth.giveUpEnded', { item }), 'hide-sneak');
    return false;
  }

  private lossFor(state: CharacterState): StealthLoss | null {
    if (holdsPerfectStealth(state.abilities) === true) return null;
    const rows = packRows(state.inventory);
    const item = (id: number): StealthRow | undefined => this.realm?.item(id);
    return heaviestStealthLoss(rows, item, tuning().stealth.heavyLoss);
  }

  private forget(): void {
    this.refusals = 0;
    this.countedFor = null;
  }
}
