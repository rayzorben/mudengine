/**
 * Says when a death holds the saved gear, and lets it go when the allowance
 * (`movement.gearLockHours`) runs out with slots still waiting on the corpse
 * (todo 82). The hours run from the first command the player types after the
 * death, so none pass while nobody is there (the user, 2026-12-24). The locks
 * themselves are the tracker's (`shared/gearLocks.ts`); this reads them off
 * the state, decides, and asks the tracker to change them. Not under the
 * automation switch: it is bookkeeping, and sends nothing to the realm.
 */
import type { SessionModule } from './Module';
import { t } from '../app/i18n';
import type { CharacterState } from '../../shared/character';
import type { MovementConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { Loadout, WornSlot } from '../../shared/gear';
import {
  allowanceLeft,
  expiredSlots,
  lockedSlots,
  releaseSlots,
  slotWords,
  startLocks
} from '../../shared/gearLocks';

export interface GearLockEvents {
  notice?: NoticeSink;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export class GearLockWatch implements SessionModule {
  /** The locks last said (`lockKey`), so each hold is said once. */
  private said = new Set<string>();

  constructor(
    private config: MovementConfig,
    /** Changes the locks in the tracker; whether the saved gear moved. */
    private readonly amend: (change: (held: Loadout) => Loadout, at: number) => boolean,
    private readonly events: GearLockEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(config: MovementConfig): void {
    this.config = config;
  }

  reset(): void {
    this.said = new Set();
  }

  /** The player typed a command: the hours of every lock still waiting for one start here. */
  onTyped(state: CharacterState): void {
    if (state.phase !== 'in-game') return;
    const now = this.now();
    const waiting = startLocks(state.loadout, now);
    if (waiting === state.loadout) return;
    if (!this.amend((held) => startLocks(held, now), now)) return;
    this.said = new Set(lockedSlots(waiting).map(lockKey));
    this.say('started', waiting, now);
  }

  onCharacter(state: CharacterState): void {
    const held = lockedSlots(state.loadout);
    if (held.length === 0) return;
    const now = this.now();
    const expired = expiredSlots(state.loadout, now, this.allowance);
    if (expired.length > 0) {
      const slots = slotWords(expired);
      if (this.amend((loadout) => releaseSlots(loadout, slots), now) && this.allowance > 0) {
        this.events.notice?.(
          t('automation.gearLocks.released', { slots: slots.join(', ') }),
          'gear-lock-release'
        );
      }
      return;
    }
    const keys = held.map(lockKey);
    if (keys.every((key) => this.said.has(key))) return;
    // Only what holds now: a second death puts a slot back to waiting, and that is said again.
    this.said = new Set(keys);
    const left = allowanceLeft(state.loadout, now, this.allowance);
    this.say(left === null ? 'waiting' : 'held', state.loadout, now);
  }

  private get allowance(): number {
    return this.config.gearLockHours * HOUR_MS;
  }

  /** The slots a death holds, and how long for. */
  private say(which: 'waiting' | 'started' | 'held', loadout: Loadout, now: number): void {
    const slots = slotWords(lockedSlots(loadout)).join(', ');
    const hours = this.config.gearLockHours;
    const minutes = Math.ceil((allowanceLeft(loadout, now, this.allowance) ?? 0) / MINUTE_MS);
    const words = {
      waiting: () => t('automation.gearLocks.waiting', { slots, hours }),
      started: () => t('automation.gearLocks.started', { slots, hours }),
      held: () => t('automation.gearLocks.held', { slots, minutes })
    };
    this.events.notice?.(words[which](), 'gear-lock-release');
  }
}

/** One hold as it is said: the slot, its death, and when its hours began. */
function lockKey({ slot, locked }: WornSlot): string {
  return `${slot.toLowerCase()}@${locked?.at ?? ''}@${locked?.from ?? 'waiting'}`;
}
