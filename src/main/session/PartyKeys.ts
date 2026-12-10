/**
 * Everyone walking a way carries what its `Item:` exits ask for (the user,
 * 2026-12-10): Festus bought his own climbing harness and led Brackle and
 * Squirrelsp to an exit that dropped both. Before a route or a lap the leader
 * asks each joined member (`PartyStoppers`); a member silent past
 * `remotes.stopperReplyMs` is walked on with, said. A member who answers no
 * stops the walk before it starts, and the player chooses on the Navigation
 * card: get each of them one (`StopperOutfit`), or walk another way
 * (`GoingRound`). Nothing is bought until they choose. A member who said no
 * is asked again at the next walk. `mudengine-automation` › `parts/remotes.md`.
 */
import { t } from '../app/i18n';
import type { PartyStoppers } from '../automation/PartyStoppers';
import type { SafetyDecision } from '../../shared/automation';
import { ledMembers, type CharacterState } from '../../shared/character';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import type { PartyShort, PartyShortChoice } from '../../shared/walk';
import type { KeyedExit, WayKey } from '../world/navigation/partyKeys';
import type { OutfitVerdict, OutfitWant } from './StopperOutfit';

/** What `consider` decided: the walk may go, or it waits on the members' answers or the player's. */
export type KeysVerdict = { kind: 'go' } | { kind: 'held'; said: string };

export interface PartyKeysParts {
  stoppers: Pick<PartyStoppers, 'settle' | 'drop' | 'sweep'>;
  /**
   * The player's Get: each member without one is bought the item and handed
   * it, and `retry` is called once they carry it (`StopperOutfit.consider`).
   */
  getFor(want: OutfitWant, state: CharacterState, retry: () => void): OutfitVerdict['kind'];
  /** The player's Walk Another Way: the owed route goes round these exits (`GoingRound`); false where none is owed. */
  goRound(exits: readonly KeyedExit[]): boolean;
  notice: NoticeSink;
  decided(decision: SafetyDecision): void;
}

interface Job {
  /** The items still to settle, the first being asked. */
  keys: WayKey[];
  anotherWay: boolean;
  /** Whether a member had to be asked, so the walk is asked for again once they answer. */
  held: boolean;
  /** The items whose silent members were said to be walked on with, said once a walk. */
  readonly silentSaid: Set<number>;
  retry(): void;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'asking'; job: Job; said: number | null }
  | { kind: 'short'; job: Job; key: WayKey; shortfall: PartyShort };

const ACTION = 'party keys';
const KIND: DecisionKind = 'party-stoppers';

/** An exit's item as the question put to a member, and the want the outfit buys for. */
export function keyWant(key: WayKey): OutfitWant {
  return {
    key: `item:${key.item.id}`,
    name: t('automation.partyKeys.exit', { into: key.exits[0].into }),
    items: [key.item]
  };
}

export class PartyKeys {
  private phase: Phase = { kind: 'idle' };
  /** Who answered no, per item: asked again at the next walk, since they may have got one since. */
  private readonly lacked = new Map<number, string[]>();

  constructor(
    private readonly parts: PartyKeysParts,
    private readonly now: () => number = Date.now
  ) {}

  /** The walk waiting on the player's choice, for the card; null otherwise. */
  get shortfall(): PartyShort | null {
    return this.phase.kind === 'short' ? this.phase.shortfall : null;
  }

  /** Whether the members are being asked, or the player is. */
  get holding(): boolean {
    return this.phase.kind !== 'idle';
  }

  /**
   * Before a walk whose exits ask for `keys`: `go` where nobody is led, no
   * exit asks for anything, or every member carries one or stayed silent;
   * `held`, said, while a member is asked or the player chooses. `retry`
   * asks for the walk again once every member has answered and none lacks
   * one, or once the player has chosen (`answer`). `anotherWay` is whether
   * the walk can be planned round the exits.
   */
  consider(
    keys: readonly WayKey[],
    state: CharacterState,
    anotherWay: boolean,
    retry: () => void
  ): KeysVerdict {
    // A walk asked for replaces whatever the last one waited on.
    this.phase = { kind: 'idle' };
    if (keys.length === 0 || ledMembers(state).length === 0) return { kind: 'go' };
    for (const key of keys) {
      for (const who of this.lacked.get(key.item.id) ?? []) {
        this.parts.stoppers.drop(who, keyWant(key).key);
      }
      this.lacked.delete(key.item.id);
    }
    const job: Job = { keys: [...keys], anotherWay, held: false, silentSaid: new Set(), retry };
    const said = this.decide(job, state);
    return said === null ? { kind: 'go' } : { kind: 'held', said };
  }

  /** Each state: an answer may have come. */
  onCharacter(state: CharacterState): void {
    if (state.phase !== 'in-game') {
      this.reset();
      return;
    }
    if (this.phase.kind === 'asking') this.decide(this.phase.job, state);
  }

  /** Each second: a question lapses on a quiet wire (`PartyStoppers.sweep`). */
  onClock(state: CharacterState): void {
    if (this.phase.kind !== 'asking' || state.phase !== 'in-game') return;
    this.parts.stoppers.sweep(this.now());
    this.decide(this.phase.job, state);
  }

  /**
   * The player's answer on the Navigation card (`PartyShort`). `get` buys
   * each member without one the item and hands it over, then asks for the
   * walk again; `another-way` plans the walk again round every exit asking
   * for it. Said either way, and said where nothing waits on an answer or a
   * lap has no other way, which leaves the choice standing.
   */
  answer(choice: PartyShortChoice, state: CharacterState): void {
    const phase = this.phase;
    if (phase.kind !== 'short') {
      this.parts.notice(t('automation.partyKeys.nothingWaits'), KIND);
      return;
    }
    const { job, key, shortfall } = phase;
    const words = wordsOf(key, shortfall.who);
    switch (choice) {
      case 'get': {
        this.phase = { kind: 'idle' };
        this.parts.notice(t('automation.partyKeys.getting', words), KIND);
        // Everyone carrying one already, the walk is asked for again at once.
        if (this.parts.getFor(keyWant(key), state, job.retry) === 'go') job.retry();
        return;
      }
      case 'another-way': {
        if (!shortfall.anotherWay || !this.parts.goRound(key.exits)) {
          this.parts.notice(t('automation.partyKeys.noOtherWay', words), KIND);
          return;
        }
        this.phase = { kind: 'idle' };
        this.parts.notice(t('automation.partyKeys.goingRound', words), KIND);
        job.retry();
        return;
      }
      default: {
        const never: never = choice;
        return never;
      }
    }
  }

  /** The walk was stopped: nobody is waited for. Who said no is kept, to be asked again. */
  letGo(): void {
    this.phase = { kind: 'idle' };
  }

  reset(): void {
    this.phase = { kind: 'idle' };
    this.lacked.clear();
  }

  /** The first item of the way: who lacks one. Returns what was said where the walk does not go. */
  private decide(job: Job, state: CharacterState): string | null {
    const key = job.keys[0];
    if (key === undefined) return this.done(job);
    const members = ledMembers(state);
    const { asking, answers } = this.parts.stoppers.settle(keyWant(key), members);
    if (asking.length > 0) {
      const said = this.phase.kind === 'asking' ? this.phase.said : null;
      job.held = true;
      this.phase = { kind: 'asking', job, said: said ?? key.item.id };
      const line = t('automation.partyKeys.asking', wordsOf(key, asking));
      if (said !== key.item.id) this.parts.notice(line, KIND);
      return line;
    }
    const lacking = members.filter((who) => answers.get(who)?.kind === 'lacks');
    if (lacking.length > 0) return this.stop(job, key, lacking);
    const silent = members.filter((who) => answers.get(who)?.kind === 'silent');
    if (silent.length > 0 && !job.silentSaid.has(key.item.id)) {
      job.silentSaid.add(key.item.id);
      this.parts.notice(t('automation.partyKeys.walkingOnSilent', wordsOf(key, silent)), KIND);
    }
    this.phase = { kind: 'idle' };
    return this.decide({ ...job, keys: job.keys.slice(1) }, state);
  }

  /** A member carries none: the walk waits on the player, said and recorded. */
  private stop(job: Job, key: WayKey, who: string[]): string {
    this.lacked.set(key.item.id, who);
    const words = wordsOf(key, who);
    const shortfall: PartyShort = {
      who,
      item: words.item,
      into: words.into,
      anotherWay: job.anotherWay
    };
    this.phase = { kind: 'short', job, key, shortfall };
    const why = t('automation.partyKeys.short', words);
    const choose = job.anotherWay
      ? t('automation.partyKeys.choose', { why, item: words.item })
      : t('automation.partyKeys.chooseLap', { why, item: words.item });
    this.parts.notice(choose, KIND);
    this.parts.decided({
      at: this.now(),
      action: ACTION,
      because: t('automation.partyKeys.because'),
      acted: false,
      refused: why
    });
    return why;
  }

  /** Everyone carries one. A walk this held is asked for again; one it never held goes on itself. */
  private done(job: Job): null {
    this.phase = { kind: 'idle' };
    if (job.held) job.retry();
    return null;
  }
}

/** The members, the item and the room its first exit leads into, as every notice here names them. */
function wordsOf(key: WayKey, who: readonly string[]): { who: string; item: string; into: string } {
  return { who: who.join(', '), item: key.item.name, into: key.exits[0].into };
}
