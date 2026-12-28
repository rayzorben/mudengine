/**
 * One heal, blessing or cure a round (todo 823). The server gives a character
 * one cast's worth of magic energy a round and refills it on the room's tick,
 * in a fight or out of one; a second cast in the round is answered `You have
 * already cast a spell this round!` (`Player.InitiateSpell`, `Room.DoCombat`,
 * and captures/002 and 056 out of combat). The attack spell is exempt, as
 * `DoMagicRound` refills before casting it. A round begins at the blow that
 * opens it (`RoundBeat`); with no blows it is taken to have passed a round and
 * a margin after the cast. A cast the server refused gives its caster's own
 * clocks back, so it is proposed again when the next round opens. A cast
 * refused for fear gives the round back too, and `FearHold` keeps the next one
 * until the fear wears off. See `mudengine-automation` › parts/recovery.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { CHUNK_READ, type ChunkGate, type SafetyDecision } from '../../shared/automation';
import type { Block } from '../../shared/blocks';
import { castSettled, type CastGate } from '../../shared/spellcraft';
import type { SessionModule } from './Module';
import { FearHold, type FearHoldEnd } from './FearHold';
import { RoundBeat } from './RoundBeat';

export interface CastRoundEvents {
  /** A cast held for the next round, said once a round, and each cast the server refused. */
  decided?(decision: SafetyDecision): void;
}

export class CastRound implements CastGate, SessionModule {
  /** When this round's cast was spent, by us or as the server's refusal says; null for none yet. */
  private spentAt: number | null = null;
  /** What `spentAt` was before the last cast went; undefined once given back or reset. */
  private before: number | null | undefined = undefined;
  /** The last cast sent in this round and what gives its caster's clocks back; null once answered. */
  private last: { spell: string; refund: () => void } | null = null;
  private roundAt = 0;
  private readonly beat: RoundBeat;
  private readonly fear: FearHold;
  private saidHeld = false;
  private saidAfraid = false;

  constructor(
    private readonly events: CastRoundEvents = {},
    private readonly now: () => number = () => Date.now(),
    /** The session's figure for the realm's speed (`RealmSpeed`). */
    speed: () => number = () => 1,
    private readonly chunk: ChunkGate = CHUNK_READ
  ) {
    this.beat = new RoundBeat(speed);
    this.fear = new FearHold((why) => this.fearEnded(why), now);
  }

  onBlock(block: Block): void {
    const opens = this.beat.onBlock(block);
    if (opens) this.roundAt = block.at;
    /*
     * A cast that landed or failed was read and answered, and a refusal after
     * it is a later cast's. A round that opened answers it too: the refusal
     * comes on the cast's own echo (2026-12-11_02-14-18_rayzor, t=5172269:
     * `gdhe` and its refusal in one read, 1.8 s before the round's blows).
     */
    this.fear.onBlock(block, this.last !== null);
    if (block.type === 'afraid-refused' && this.last !== null) {
      // Refused before `InitiateSpell` takes the magic energy: the round is the character's again.
      const last = this.last;
      this.noteFumbled();
      last.refund();
      return;
    }
    if (opens || castSettled(block)) this.last = null;
    if (block.type === 'spell-refused') {
      // The server read that cast and refused it: the round is spent, and nothing gives it back.
      this.before = undefined;
      this.refused();
      this.spend();
    }
  }

  mayCast(spell: string): boolean {
    /*
     * Not from the middle of a chunk (Rayzor, 2026-11-16): the round's blows
     * come as one, the prompt repainted after each, and a heal sized on the
     * first prompt was `mahe` for 11 hp missing in a round that took 55. Every
     * caster is asked again on the chunk's last line, in `act()`'s order, so
     * no cure or blessing takes the round ahead of the heal. No decision is
     * reported, since the wait lasts only as long as the chunk takes to read.
     */
    if (!this.chunk.over()) return false;
    if (this.fear.holds()) {
      if (!this.saidAfraid) {
        this.saidAfraid = true;
        this.events.decided?.({
          at: this.now(),
          action: 'cast',
          because: spell,
          acted: false,
          refused: t('automation.castRound.afraid', { seconds: tuning().spells.fearProbeMs / 1000 })
        });
      }
      return false;
    }
    if (this.open()) return true;
    if (!this.saidHeld) {
      this.saidHeld = true;
      this.events.decided?.({
        at: this.now(),
        action: 'cast',
        because: spell,
        acted: false,
        refused: t('automation.castRound.held')
      });
    }
    return false;
  }

  /**
   * This round's cast is unspent, whatever the chunk: the run asks before the
   * heal does (`HealFirst`). Not while fear holds casts, so the run does not
   * wait on a heal that cannot go.
   */
  unspent(): boolean {
    return !this.fear.holds() && this.open();
  }

  /** A cast went that the server has not yet answered, landed, failed or refused. */
  get answering(): boolean {
    return this.last !== null;
  }

  noteCast(spell: string, refund: (() => void) | null): void {
    this.before = this.spentAt;
    this.last = refund === null ? null : { spell, refund };
    this.spend();
  }

  /**
   * A fumble is `ActionFigure.CheckConfusion` returning at the top of
   * `Player.HandleCommand`, before `InitiateSpell` takes the magic energy, so
   * the round is as it was before that cast went (todo 58).
   */
  noteFumbled(): void {
    this.last = null;
    if (this.before === undefined) return;
    this.spentAt = this.before;
    this.before = undefined;
  }

  reset(): void {
    this.spentAt = null;
    this.before = undefined;
    this.last = null;
    this.roundAt = 0;
    this.beat.reset();
    this.fear.reset();
    this.saidHeld = false;
    this.saidAfraid = false;
  }

  /**
   * The refusal answers the last cast sent (Rayzor, 2026-12-11): it was not
   * cast, so its caster's cooldown comes back and the cast is proposed again
   * when the next round opens. A refused `gdhe` kept `healCooldownMs` running
   * through the next round, where a cure for a party member took the cast at
   * 61% health.
   */
  private refused(): void {
    const last = this.last;
    if (last === null) return;
    this.last = null;
    last.refund();
    this.events.decided?.({
      at: this.now(),
      action: 'cast',
      because: last.spell,
      acted: false,
      refused: t('automation.castRound.refused')
    });
  }

  /** The fear hold ended, recorded with why, before the cast it lets through. */
  private fearEnded(why: FearHoldEnd): void {
    this.saidAfraid = false;
    this.events.decided?.({
      at: this.now(),
      action: 'cast',
      because:
        why === 'wore-off'
          ? t('automation.castRound.afraidOverWoreOff')
          : t('automation.castRound.afraidOverProbe'),
      acted: true
    });
  }

  private open(): boolean {
    if (this.spentAt === null || this.roundAt > this.spentAt) return true;
    const round = this.beat.roundMs + tuning().spells.castSlackMs;
    return this.now() - this.spentAt >= round;
  }

  private spend(): void {
    this.spentAt = this.now();
    this.saidHeld = false;
  }
}
