/**
 * Leading, the members here a trap ahead would leave too hurt. The leader's
 * step takes them through the same trap, and the rest before it was measured
 * on the leader's bar alone (2026-12-28: Yang rested to 336 for a 200-damage
 * trap and took Rayzor, 111 of 200, through it to -61). Each is held to the
 * leader's own rule, `trapFloor` over their maximum. A member whose maximum
 * nobody has stated holds nothing. `party.waitMinutes` ends the wait only for
 * a member the trap cannot kill. `ParWhileWaiting` keeps their bars read. See
 * `mudengine-automation` › parts/walking.md.
 */
import { joinedMembers, standingHere, type CharacterState } from '../../../shared/character';
import type { AutomationConfig } from '../../../shared/config';
import { joinNames } from '../../../shared/values';
import { trapFloor } from '../../../shared/walk';
import type { RouteStep } from '../../../shared/world';
import { t } from '../../app/i18n';
import { wayOf, type WalkerEvents } from './ports';

/** A member short of the trap's floor, as the party list and their `@health` left their bar. */
interface ShortMember {
  readonly name: string;
  readonly hp: number;
  readonly hpMax: number;
}

/** The wait at one way: since when, whom it was last said for, and whether it was given up. */
interface TrapWait {
  readonly way: string;
  readonly stepName: string;
  readonly since: number;
  said: string;
  gaveUp: boolean;
}

export class TrapMembers {
  private wait: TrapWait | null = null;

  constructor(
    private readonly events: Pick<WalkerEvents, 'notice'>,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Whether a member is waited for now. */
  get waiting(): boolean {
    return this.wait !== null && !this.wait.gaveUp;
  }

  /** Whether the step waits for a member's health before its trap of up to `damage`. */
  holds(step: RouteStep, damage: number, state: CharacterState, config: AutomationConfig): boolean {
    const short = shortOf(damage, state, config.health.restBeforeTraps);
    if (short.length === 0) {
      if (this.wait !== null && !this.wait.gaveUp) {
        const { said: who, stepName } = this.wait;
        this.say(t('automation.walk.trapPartyResumed', { who, stepName }));
      }
      this.clear();
      return false;
    }
    const way = wayOf(step);
    if (this.wait?.way !== way)
      this.wait = { way, stepName: step.name, since: this.now(), said: '', gaveUp: false };
    const { wait } = this;
    const stepName = step.name;
    const minutes = config.party.waitMinutes;
    const spent = minutes > 0 && this.now() - wait.since >= minutes * 60_000;
    const waited = spent ? short.filter(({ hp }) => hp <= damage) : short;
    if (waited.length === 0) {
      if (!wait.gaveUp) {
        const who = figures(short);
        this.say(t('automation.walk.trapPartyGaveUp', { who, stepName, damage, minutes }));
      }
      wait.gaveUp = true;
      wait.said = ''; // begun again for a member now killable, it is said again
      return false;
    }
    wait.gaveUp = false;
    // Said when the wait begins, and again when somebody joins or leaves it.
    const names = joinNames(waited.map(({ name }) => name));
    if (wait.said !== names) {
      wait.said = names;
      this.say(t('automation.walk.trapPartyHolding', { who: figures(waited), stepName, damage }));
    }
    return true;
  }

  /** No trap ahead to wait at, or the walk is another one. */
  clear(): void {
    this.wait = null;
  }

  private say(message: string): void {
    this.events.notice?.(message, 'walk-trap-rest');
  }
}

function figures(members: readonly ShortMember[]): string {
  return joinNames(members.map(({ name, hp, hpMax }) => `${name} (${hp}/${hpMax})`));
}

function shortOf(damage: number, state: CharacterState, share: number): ShortMember[] {
  if (state.party.following !== null) return [];
  const here = standingHere(state);
  return joinedMembers(state).flatMap(({ name, vitals }) => {
    if (vitals === null || vitals.hpMax <= 0 || !here.has(name.toLowerCase())) return [];
    const { hp, hpMax } = vitals;
    return hp < trapFloor(damage, hpMax, share * hpMax) ? [{ name, hp, hpMax }] : [];
  });
}
