/**
 * Everyone walking a way carries what stops its room spells before the walk
 * starts (todo 20261021-1200-01). Before a route or a lap the leader asks
 * each joined member (`PartyStoppers`); a member with none is bought one with
 * the leader's own copy where the purse and the banks cover it (`Supplies`)
 * and handed it at the counter, carried from then on; else the member is
 * asked their wealth and told `@do buy <item>` there, and asked again. A
 * member short refuses the walk naming who and what (the user, 2026-10-21);
 * a member silent past `remotes.stopperReplyMs` is walked on with, said (the
 * user, 2026-12-09). An `optional` want, the desert's, never refuses it. A `{no}`
 * is asked again at the next walk (issue 27).
 * One want at a time, then the walk is asked for again (`retry`). An item an
 * exit asks of everyone is bought the same way (`PartyKeys`). `mudengine-automation` › `parts/remotes.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { wayQuestion, type CarryQuestion, type PartyStoppers } from '../automation/PartyStoppers';
import type { SafetyDecision } from '../../shared/automation';
import type { Block } from '../../shared/blocks';
import { partyMembers, packRows, type CharacterState } from '../../shared/character';
import { chargedInCopper, coveredBy } from '../../shared/coins';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { BOUGHT_ROW, type SupplyItem } from '../../shared/packConfig';
import { playerKey } from '../../shared/players';
import { carriedCount } from '../../shared/supplies';
import { coinWords, roomAddress, type RoomId } from '../../shared/world';
import {
  ownStoppers,
  stopperHeld,
  type StoppingItems,
  type WayStopper
} from '../world/navigation/stoppers';
import type { StopperCounter } from './RoomHazards';

/**
 * What everyone walking a way carries one of: the question each member is
 * asked, named for the notices by what asks it (a room's spell, an exit),
 * and the items this character's own wards add (`WayStopper.ownItems`).
 */
export type OutfitWant = CarryQuestion & StoppingItems & Pick<WayStopper, 'optional'>;

/** A room spell's stopper as a want. */
export function stopperWant(stopper: WayStopper): OutfitWant {
  const { optional } = stopper;
  return { ...wayQuestion(stopper), ...(optional === undefined ? {} : { optional }) };
}

/** What `consider` decided: the walk may go, this has the character, or the walk is refused. */
export type OutfitVerdict =
  { kind: 'go' } | { kind: 'held'; said: string } | { kind: 'refused'; why: string };

/** What a caller that has asked the members itself adds (`PartyKeys`). */
export interface OutfitAsk {
  /** Each `{no}` has just been said and stands, rather than being asked again. */
  answered: boolean;
  /** Called after any refusal, one this had the character for included; never for a job let go. */
  failed(): void;
}

/** A counter whose item is asked for rather than bought. */
export type AskedCounter = StopperCounter & Required<Pick<StopperCounter, 'asked'>>;

export interface StopperOutfitParts {
  stoppers: Pick<
    PartyStoppers,
    'settle' | 'askAgainWhoLacked' | 'askWealth' | 'purseOf' | 'forget' | 'gave' | 'sweep'
  >;
  /** The nearest counter selling any of these items from where the character stands, or null. */
  counterFor(items: readonly number[]): StopperCounter | null;
  /** What one costs at that counter in copper before charm; null where unsaid. */
  priceAt(name: string, room: RoomId): number | null;
  /** A supply errand for the row; its refusal, or null once walking (`Supplies.fetch`). */
  fetch(row: SupplyItem, state: CharacterState): string | null;
  /** The same for an item a person hands over, `copies` in the pack (`ItemErrand.collect`). */
  askFor(counter: AskedCounter, copies: number, state: CharacterState): string | null;
  fetching(): boolean;
  /** `give <item> to <who>`; whether the queue took it. */
  give(item: string, who: string, stillWanted: () => boolean): boolean;
  /** The room printed again, to list whether `who` stands in it. */
  look(who: string, stillWanted: () => boolean, onSent: () => void): void;
  /** `@do <command>` to a member; whether the queue took it. */
  tellDo(who: string, command: string): boolean;
  /** Walks the character to the counter as an errand's leg; a refusal, or null. */
  walkTo(room: RoomId): string | null;
  walking(): boolean;
  notice: NoticeSink;
  decided(decision: SafetyDecision): void;
}

interface Job {
  /** The spells still to settle, the first being worked. */
  way: OutfitWant[];
  /** Whether this character is outfitted too (a lap; a route's own copy is the plan's). */
  self: boolean;
  /** Whether this took the character at all; only then is the walk asked for again. */
  held: boolean;
  /** The wants whose silent members were said to be walked on with, by key, said once a walk. */
  readonly silentSaid: Set<string>;
  /** The wants whose members on another client were said to be walked on with (`unasked`). */
  readonly unaskedSaid: Set<string>;
  /** The `optional` wants somebody goes without, by key, which the walk asked for again skips. */
  readonly wentWithout: Set<string>;
  /** Asks for the walk again once everyone carries one. */
  retry(): void;
  /** `OutfitAsk.failed`. */
  failed?: () => void;
}

interface Buying {
  stopper: OutfitWant;
  counter: StopperCounter;
  /** Whether one of the copies is this character's own. */
  self: boolean;
  /** The members to hand a copy to, in order. */
  lacking: string[];
  /** The pack's copies once bought: what it held plus one each. */
  copies: number;
}

/** Waiting for a member to stand here (`seek`). */
interface Awaiting {
  since: number;
  /** When the room was last printed again to look for them; unset before the first look. */
  lookedAt?: number;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'asking'; job: Job; said: string | null }
  | { kind: 'buying'; job: Job; buy: Buying }
  | ({ kind: 'handing'; job: Job; buy: Buying; given: string | null } & Awaiting)
  | { kind: 'purses'; job: Job; buy: Buying; price: number }
  | ({
      kind: 'member-buying';
      job: Job;
      buy: Buying;
      who: string;
      rest: string[];
      told: number | null;
    } & Awaiting)
  | { kind: 'confirming'; job: Job; stopper: OutfitWant };

const ACTION = 'outfit party';
const KIND: DecisionKind = 'party-stoppers';

export class StopperOutfit {
  private phase: Phase = { kind: 'idle' };
  /** The last job's `wentWithout`, while its walk is asked for again (`done`): asking anew would never end. */
  private skipping: ReadonlySet<string> = new Set();

  constructor(
    private readonly parts: StopperOutfitParts,
    private readonly now: () => number = Date.now
  ) {}

  get busy(): boolean {
    return this.phase.kind !== 'idle';
  }

  /**
   * Before a walk over `way`: `go` where everyone carries what it wants, or
   * nothing is wanted; `held` where this takes the character, said, and
   * calls `retry` once everyone does; `refused`, said and traced, with
   * `retry` never called. `self` outfits this character as well. `ask` is a
   * caller's that has asked the members itself.
   */
  consider(
    way: readonly OutfitWant[],
    state: CharacterState,
    self: boolean,
    retry: () => void,
    ask?: OutfitAsk
  ): OutfitVerdict {
    const wants = way.filter((want) => !this.skipping.has(want.key));
    if (wants.length === 0) return { kind: 'go' };
    if (this.busy) {
      const why = t('automation.stoppers.busy');
      // A caller that answers `failed` is not handed the reason, so it is said here.
      if (ask !== undefined) this.sayRefused(why);
      ask?.failed();
      return { kind: 'refused', why };
    }
    if (ask?.answered !== true)
      for (const want of wants) this.parts.stoppers.askAgainWhoLacked(want.key);
    const job: Job = {
      way: wants,
      self,
      held: false,
      silentSaid: new Set(),
      unaskedSaid: new Set(),
      wentWithout: new Set(this.skipping),
      retry,
      ...(ask === undefined ? {} : { failed: ask.failed })
    };
    const said = this.decide(job, state);
    if (said === null) return { kind: 'go' };
    return this.busy ? { kind: 'held', said } : { kind: 'refused', why: said };
  }

  onCharacter(state: CharacterState): void {
    if (state.phase !== 'in-game') {
      this.abandon(t('automation.stoppers.abandonedLeftRealm'));
      return;
    }
    const phase = this.phase;
    switch (phase.kind) {
      case 'idle':
        return;
      case 'asking':
      case 'confirming':
        this.decide(phase.job, state);
        return;
      case 'buying':
        this.bought(phase.job, phase.buy, state);
        return;
      case 'handing':
        this.hand(phase, state);
        return;
      case 'purses':
        this.purses(phase, state);
        return;
      case 'member-buying':
        this.memberBuys(phase, state);
        return;
      default: {
        const never: never = phase;
        return never;
      }
    }
  }

  /**
   * On a quiet wire, a question left unanswered past `remotes.stopperReplyMs`
   * lapses without waiting for a status line: a member who never granted
   * `@have` sends nothing back, and nothing else may print. A member waited
   * for is looked for, given up on and asked again by the same clock.
   */
  onClock(state: CharacterState): void {
    if (state.phase !== 'in-game') return;
    const { kind } = this.phase;
    if (kind === 'asking') this.parts.stoppers.sweep(this.now());
    // Not `buying`: the errand lets go before the pack lists the copy.
    if (kind !== 'buying' && kind !== 'purses') this.onCharacter(state);
  }

  /** `You give <item> to <who>.` confirms a hand-over. */
  onBlock(block: Block): void {
    const phase = this.phase;
    if (phase.kind !== 'handing' || phase.given === null || block.type !== 'user-gives') return;
    const target = block.groups['target'];
    if (target === undefined || playerKey(target) !== playerKey(phase.given)) return;
    // `You give 20 gold to Killa.` is a give too, and hands over no raft.
    const item = block.groups['item']?.toLowerCase();
    if (item !== phase.buy.counter.item.name.toLowerCase()) return;
    this.parts.stoppers.gave(phase.given, phase.buy.counter.item.id);
    this.parts.notice(
      t('automation.stoppers.handed', { who: phase.given, item: phase.buy.counter.item.name }),
      KIND
    );
    const lacking = phase.buy.lacking.filter((who) => playerKey(who) !== playerKey(phase.given!));
    this.phase = {
      kind: 'handing',
      job: phase.job,
      buy: { ...phase.buy, lacking },
      given: null,
      since: this.now()
    };
  }

  /** Nothing more is done, said where something was under way. */
  abandon(reason: string): void {
    if (!this.busy) return;
    this.phase = { kind: 'idle' };
    this.parts.notice(t('automation.stoppers.abandoned', { reason }), KIND);
  }

  reset(): void {
    this.phase = { kind: 'idle' };
  }

  /**
   * The first spell of the way: who lacks a stopper for it, and what to do
   * about them. Returns what was said where this takes the character.
   */
  private decide(job: Job, state: CharacterState): string | null {
    const stopper = job.way[0];
    if (stopper === undefined) return this.done(job);
    const carrying = packRows(state.inventory);
    const selfLacks = job.self && !stopperHeld(stopper, carrying);
    // Ward items are asked of members on this client, who answer by their own wards.
    const leading = state.party.following === null && ownStoppers(stopper).length > 0;
    const members = leading ? partyMembers(state) : [];
    const { asking, answers, unasked } = this.parts.stoppers.settle(stopper, members);
    const stopping = ownStoppers(stopper)
      .map((item) => item.name)
      .join(', ');
    if (asking.length > 0) {
      const said = this.phase.kind === 'asking' ? this.phase.said : null;
      job.held = true;
      this.phase = { kind: 'asking', job, said: said ?? stopper.key };
      const line = t('automation.stoppers.asking', {
        who: asking.join(', '),
        spell: stopper.name,
        items: stopping
      });
      if (said !== stopper.key) this.parts.notice(line, KIND);
      return line;
    }
    const silent = members.filter((who) => answers.get(who)?.kind === 'silent');
    // A member who never answered is walked on with; only a `{no}` is bought for.
    if (silent.length > 0 && !job.silentSaid.has(stopper.key)) {
      job.silentSaid.add(stopper.key);
      this.parts.notice(
        t('automation.stoppers.walkingOnSilent', {
          who: silent.join(', '),
          spell: stopper.name,
          items: stopping
        }),
        KIND
      );
    }
    // Only a ward stops it, and another client is never told to use one.
    if (unasked.length > 0 && !job.unaskedSaid.has(stopper.key)) {
      job.unaskedSaid.add(stopper.key);
      this.parts.notice(
        t('automation.stoppers.walkingOnUnasked', {
          who: unasked.join(', '),
          spell: stopper.name,
          items: stopping
        }),
        KIND
      );
    }
    const lacks = members.flatMap((who) => {
      const answer = answers.get(who);
      return answer?.kind === 'lacks' ? [{ who, wards: answer.wards }] : [];
    });
    const short = this.boughtFor(job, stopper, lacks);
    const lacking = short.map((each) => each.who);
    // One copy for everybody: a ward item only where it stops the spell for every member short.
    const wanted = short.every((each) => each.wards) ? ownStoppers(stopper) : stopper.items;
    const items = wanted.map((item) => item.name).join(', ');
    if (this.phase.kind === 'confirming' && (selfLacks || lacking.length > 0)) {
      return this.fallShort(
        job,
        state,
        t('automation.stoppers.refusalStillLacks', {
          who: [...(selfLacks ? [t('automation.stoppers.self')] : []), ...lacking].join(', '),
          items,
          spell: stopper.name
        })
      );
    }
    if (!selfLacks && lacking.length === 0) {
      this.phase = { kind: 'idle' };
      return this.decide({ ...job, way: job.way.slice(1) }, state);
    }
    const counter = this.parts.counterFor(wanted.map((item) => item.id));
    if (counter === null) {
      return this.fallShort(
        job,
        state,
        t('automation.stoppers.refusalNoCounter', { items, spell: stopper.name })
      );
    }
    const { asked } = counter;
    const quoted = asked?.price ?? this.parts.priceAt(counter.item.name, counter.room);
    if (quoted === null) {
      return this.fallShort(
        job,
        state,
        t('automation.stoppers.refusalUnpriced', { item: counter.item.name, shop: counter.shop })
      );
    }
    const price = asked?.price ?? chargedInCopper(quoted, state.progress.charm);
    // A copy past this character's own is handed over first: one bought for a member who was not there.
    const held = carriedCount(state, counter.item.name);
    const spare = Math.max(0, held - 1);
    const bought = (selfLacks ? 1 : 0) + Math.max(0, lacking.length - spare);
    const buy: Buying = { stopper, counter, self: selfLacks, lacking, copies: held + bought };
    if (bought === 0) return this.handSpares(job, buy, state);
    const owed = price * bought;
    // Nobody draws from a bank for a person's price (`ItemErrand`), so the purse alone pays it.
    const banks = asked === undefined ? state.banks : [];
    if (coveredBy(owed, state.inventory.wealth, banks) === true) {
      return this.buy(job, buy, owed, state);
    }
    // A member is told `@do buy`, which gets nothing from a person.
    if (selfLacks || asked !== undefined) {
      const words = { item: counter.item.name, price: coinWords(owed) };
      return this.fallShort(
        job,
        state,
        asked === undefined
          ? t('automation.stoppers.refusalPurse', words)
          : t('automation.stoppers.refusalPurseAsked', words)
      );
    }
    // The leader cannot pay for them: each member is asked what they carry in coin.
    for (const who of lacking) this.parts.stoppers.askWealth(who);
    job.held = true;
    this.phase = { kind: 'purses', job, buy, price };
    const line = t('automation.stoppers.askingWealth', {
      who: lacking.join(', '),
      item: counter.item.name,
      price: coinWords(price)
    });
    this.parts.notice(line, KIND);
    return line;
  }

  /**
   * Those of `lacks` something can be bought for: all of them, but for an
   * `optional` want only the ones a ward item helps. The rest are named once
   * and walked on with, since no counter sells what would stop it for them.
   */
  private boughtFor(
    job: Job,
    stopper: OutfitWant,
    lacks: ReadonlyArray<{ who: string; wards: boolean }>
  ): ReadonlyArray<{ who: string; wards: boolean }> {
    if (stopper.optional !== true) return lacks;
    const helpless = lacks.filter((each) => !each.wards).map((each) => each.who);
    if (helpless.length > 0 && !job.wentWithout.has(stopper.key)) {
      job.wentWithout.add(stopper.key);
      const items = stopper.items.map((item) => item.name).join(', ');
      const words = { who: helpless.join(', '), spell: stopper.name, items };
      this.parts.notice(t('automation.stoppers.walkingOnUnsold', words), KIND);
    }
    return lacks.filter((each) => each.wards);
  }

  /** The pack holds a spare for everyone short: nothing is bought, and each is handed one. */
  private handSpares(job: Job, buy: Buying, state: CharacterState): string {
    job.held = true;
    const line = t('automation.stoppers.handingSpare', {
      who: buy.lacking.join(', '),
      item: buy.counter.item.name
    });
    this.parts.notice(line, KIND);
    this.phase = { kind: 'handing', job, buy, given: null, since: this.now() };
    this.hand(this.phase, state);
    return line;
  }

  /** The leader's errand for every copy wanted, the walk owed back through `retry`. */
  private buy(job: Job, buy: Buying, owed: number, state: CharacterState): string | null {
    const { counter, copies, lacking } = buy;
    const row: SupplyItem = {
      name: counter.item.name,
      min: copies,
      max: copies,
      shop: counter.shop,
      at: counter.at,
      ...BOUGHT_ROW
    };
    const refused =
      counter.asked === undefined
        ? this.parts.fetch(row, state)
        : this.parts.askFor({ ...counter, asked: counter.asked }, copies, state);
    if (refused !== null) {
      return this.fallShort(
        job,
        state,
        t('automation.stoppers.refusalErrand', { item: counter.item.name, why: refused })
      );
    }
    job.held = true;
    this.phase = { kind: 'buying', job, buy };
    const line = t('automation.stoppers.buying', {
      count: copies - carriedCount(state, counter.item.name),
      item: counter.item.name,
      shop: counter.shop,
      price: coinWords(owed),
      who: [...lacking, ...(buy.self ? [t('automation.stoppers.self')] : [])].join(', ')
    });
    this.parts.notice(line, KIND);
    return line;
  }

  /** The errand over: every copy in the pack, then each member is handed one. */
  private bought(job: Job, buy: Buying, state: CharacterState): void {
    if (this.parts.fetching()) return;
    if (carriedCount(state, buy.counter.item.name) < buy.copies) {
      this.fallShort(
        job,
        state,
        t('automation.stoppers.refusalNotBought', { item: buy.counter.item.name })
      );
      return;
    }
    this.phase = { kind: 'handing', job, buy, given: null, since: this.now() };
    this.hand(this.phase, state);
  }

  /**
   * The room printed again for a member not listed in it, every
   * `remotes.memberLookMs`. A follower comes in after the leader's room has
   * printed, and stock MajorMUD announces neither that nor somebody sneaking
   * in, so Soul stood at the Pier unlisted until the hand-over ran out
   * (Rayzor, OCI, 2026-12-27 19:58:49).
   */
  private seek(phase: Phase & Awaiting, who: string): void {
    const { lookedAt } = phase;
    if (lookedAt !== undefined && this.now() - lookedAt < tuning().remotes.memberLookMs) return;
    this.parts.look(
      who,
      () => this.phase === phase,
      () => (phase.lookedAt = this.now())
    );
  }

  /** One member at a time: handed a copy once they stand here, confirmed by the server's echo. */
  private hand(phase: Extract<Phase, { kind: 'handing' }>, state: CharacterState): void {
    const { job, buy, given, since } = phase;
    const who = buy.lacking[0];
    if (who === undefined) {
      this.phase = { kind: 'confirming', job, stopper: buy.stopper };
      this.decide(job, state);
      return;
    }
    const item = buy.counter.item.name;
    // Before the wait is measured: the listing that shows them may be the first line in a while.
    const here = standsHere(state, who);
    if (given === null && here) {
      const handed: Phase = { ...phase, given: who, since: this.now() };
      // Set first: the give may go out, and ask whether it is still wanted, before `give` returns.
      this.phase = handed;
      if (this.parts.give(item, who, () => this.phase === handed)) return;
      this.phase = phase;
    }
    if (this.now() - since > tuning().remotes.replyMs) {
      this.fallShort(
        job,
        state,
        given === null
          ? t('automation.stoppers.refusalNotHere', { who, item })
          : t('automation.stoppers.refusalNotTaken', { who, item })
      );
      return;
    }
    if (given === null && !here) this.seek(phase, who);
  }

  /** Each member's purse, once answered: enough, and the leader walks them to the counter. */
  private purses(phase: Extract<Phase, { kind: 'purses' }>, state: CharacterState): void {
    const { job, buy, price } = phase;
    const item = buy.counter.item.name;
    const purses = buy.lacking.map((who) => ({ who, purse: this.parts.stoppers.purseOf(who) }));
    if (purses.some(({ purse }) => purse === undefined)) return;
    const silent = purses.filter(({ purse }) => purse === null).map(({ who }) => who);
    if (silent.length > 0) {
      this.fallShort(
        job,
        state,
        t('automation.stoppers.refusalWealthSilent', { who: silent.join(', '), item })
      );
      return;
    }
    const short = purses.filter(
      ({ purse }) => purse !== null && purse !== undefined && purse < price
    );
    if (short.length > 0) {
      this.fallShort(
        job,
        state,
        t('automation.stoppers.refusalMemberPurse', {
          who: short.map(({ who, purse }) => `${who} (${coinWords(purse!)})`).join(', '),
          item,
          price: coinWords(price)
        })
      );
      return;
    }
    const [who, ...rest] = buy.lacking;
    if (who === undefined) return;
    this.phase = { kind: 'member-buying', job, buy, who, rest, told: null, since: this.now() };
    this.parts.notice(
      t('automation.stoppers.membersBuy', {
        who: buy.lacking.join(', '),
        item,
        shop: buy.counter.shop
      }),
      KIND
    );
    this.memberBuys(this.phase, state);
  }

  /** At the counter with the member, `@do buy <item>`; then they are asked again. */
  private memberBuys(
    phase: Extract<Phase, { kind: 'member-buying' }>,
    state: CharacterState
  ): void {
    const { job, buy, who, rest, told, since } = phase;
    const item = buy.counter.item.name;
    if (told !== null) {
      if (this.now() - told < tuning().supplies.buyTimeoutMs) return;
      // The buy's answer went to them, not here: they are asked again, and the answer decides.
      this.parts.stoppers.forget(who);
      const next = rest[0];
      this.phase =
        next === undefined
          ? { kind: 'confirming', job, stopper: buy.stopper }
          : {
              kind: 'member-buying',
              job,
              buy,
              who: next,
              rest: rest.slice(1),
              told: null,
              since: this.now()
            };
      return;
    }
    const atCounter = roomAddress(state.room) === buy.counter.room;
    const here = atCounter && standsHere(state, who);
    if (here && this.parts.tellDo(who, `buy ${item}`)) {
      this.phase = { ...phase, told: this.now() };
      this.parts.notice(t('automation.stoppers.toldToBuy', { who, item }), KIND);
      return;
    }
    if (this.now() - since > tuning().walk.errandAskMs) {
      this.fallShort(job, state, t('automation.stoppers.refusalNotHere', { who, item }));
      return;
    }
    if (!atCounter) {
      if (this.parts.walking()) return;
      const refused = this.parts.walkTo(buy.counter.room);
      if (refused !== null)
        this.fallShort(job, state, t('automation.stoppers.refusalErrand', { item, why: refused }));
      return;
    }
    if (!here) this.seek(phase, who);
  }

  /** Everyone carries one. A walk this took over is asked for again; one it never held goes on itself. */
  private done(job: Job): null {
    this.phase = { kind: 'idle' };
    if (!job.held) return null;
    // Who goes without has been said, and what they lack.
    if (job.wentWithout.size === 0) this.parts.notice(t('automation.stoppers.settled'), KIND);
    this.skipping = job.wentWithout;
    try {
      job.retry();
    } finally {
      this.skipping = new Set();
    }
    return null;
  }

  /**
   * Somebody goes short of the want being worked: the walk is refused, or for
   * an `optional` want walked on, said.
   */
  private fallShort(job: Job, state: CharacterState, why: string): string | null {
    const want = job.way[0];
    if (want?.optional !== true) return this.refuse(job, why);
    job.wentWithout.add(want.key);
    this.parts.notice(t('automation.stoppers.walkingWithout', { why }), KIND);
    this.phase = { kind: 'idle' };
    return this.decide({ ...job, way: job.way.slice(1) }, state);
  }

  private refuse(job: Job, why: string): string {
    this.phase = { kind: 'idle' };
    this.sayRefused(why);
    job.failed?.();
    return why;
  }

  private sayRefused(why: string): void {
    this.parts.notice(t('automation.stoppers.refused', { why }), KIND);
    this.parts.decided({
      at: this.now(),
      action: ACTION,
      because: t('automation.stoppers.because'),
      acted: false,
      refused: why
    });
  }
}

/** Whether a member is listed among the room's occupants. */
function standsHere(state: CharacterState, who: string): boolean {
  const key = playerKey(who);
  return state.room.occupants.some((each) => playerKey(each.name) === key);
}
