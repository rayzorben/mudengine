/**
 * `@abil`: what GreaterMUD's `abil` listing says ability ids sum to, sent
 * back with the quest step that set a quest counter to its rank (the user,
 * 2026-10-31): `@abil 126` answers `{GoodQuest(126) - 5 (ask Commander Markus
 * letter)}`. Bare, every quest counter the listing names. Asked fresh each
 * time, since a counter moves only on the server and no sentence reports it;
 * one id by `abil <id>`, which prints that id alone (Ray, 2026-12-22). The
 * asking, sharing and giving up are `ListingAsk`'s. See
 * `mudengine-automation` › `parts/remotes.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { listedAbilityName } from '../../shared/abilities';
import type { Block } from '../../shared/blocks';
import { abilityAsk } from '../../shared/castUntil';
import { listedSum, type AbilitySums, type CharacterState } from '../../shared/character';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { planAct, questNextRank, type Quest, type QuestStep } from '../../shared/quests';
import { formatAbilities, type ToldAbility } from '../../shared/remotes';
import type { CommandQueue } from './CommandQueue';
import { ListingAsk, type ListingAsker } from './ListingAsk';
import { actWords } from './questActWords';

const ANSWER: DecisionKind = 'remote-answer';

export interface AbilitiesRemoteEvents {
  notice?: NoticeSink;
  /** Sends `body` to `to` on the channel `prefix` names, as every answer goes. */
  reply(to: string, body: string, prefix: string): void;
  /** The realm's quests, for the step behind a counter's rank; null where no world is loaded. */
  quests(): readonly Quest[] | null;
}

interface Asker extends ListingAsker {
  /** The ids asked about; empty asks for every quest counter listed. */
  ids: readonly number[];
}

export class AbilitiesRemote {
  /** A bare ask, or several ids: the whole `abil` list. */
  private readonly whole: ListingAsk<Asker>;
  /** One id: `abil <id>`, by id. */
  private readonly single = new Map<number, ListingAsk<Asker>>();

  constructor(
    private readonly queue: Pick<CommandQueue, 'offer'>,
    private readonly events: AbilitiesRemoteEvents,
    private readonly now: () => number = Date.now
  ) {
    this.whole = this.listingBy('abil');
  }

  /** `from` asked `@abil` about `ids` on `prefix`'s channel. */
  ask(from: string, prefix: string, ids: readonly number[]): void {
    // Which ids are quest counters is the world's to say; without one a bare ask has no answer.
    if (ids.length === 0 && this.events.quests() === null) {
      this.events.notice?.(t('automation.remotes.abilNoQuests', { from }), ANSWER);
      return;
    }
    const [only] = ids;
    (ids.length === 1 && only !== undefined ? this.singleFor(only) : this.whole).ask({
      from,
      prefix,
      ids
    });
  }

  /**
   * The `abil` list has just been applied: answered off it when it came after
   * the send, a one-id ask as well. Called after the tracker has read it,
   * never from `onBlock`, which sees the state before the block: there the
   * listing on hand was the one before the ask, and the answer waited for a
   * second `abil` and then gave that one's figures (Rayzor asking Brakkle,
   * 2026-11-08).
   */
  onListing(state: CharacterState): void {
    const abilities = state.abilities;
    if (abilities === null) return;
    for (const listing of [this.whole, ...this.single.values()]) {
      this.answerFrom(listing, abilities, abilities.at);
    }
  }

  /** `abil <id>` has just stated `id`'s total, at `at`, and the tracker has applied it. */
  onTotal(state: CharacterState, id: number, at: number): void {
    const listing = this.single.get(id);
    if (listing !== undefined && state.abilities !== null) {
      this.answerFrom(listing, state.abilities, at);
    }
  }

  /**
   * Gives up at the deadline when no listing has answered. A realm that
   * answers `abil <id>` by source (`granted:`, `worn:`, Paradigm on OCI)
   * states no sum, so its askers are moved to the whole list.
   */
  onBlock(block: Block): void {
    this.whole.expire(block.at);
    for (const listing of this.single.values()) listing.expire(block.at);
    if (block.type !== 'user-ability-row') return;
    const id = Number(block.groups['id']);
    const listing = this.single.get(id);
    const sent = listing?.sent ?? null;
    if (listing === undefined || sent === null || block.at < sent) return;
    listing.answer((asker) => {
      this.events.notice?.(t('automation.remotes.abilBySource', { from: asker.from, id }), ANSWER);
      this.whole.ask(asker);
    });
  }

  reset(): void {
    this.whole.reset();
    for (const listing of this.single.values()) listing.reset();
  }

  private singleFor(id: number): ListingAsk<Asker> {
    const known = this.single.get(id);
    if (known !== undefined) return known;
    const listing = this.listingBy(abilityAsk(id));
    this.single.set(id, listing);
    return listing;
  }

  private listingBy(command: string): ListingAsk<Asker> {
    return new ListingAsk(
      this.queue,
      { remote: 'abil', words: [command], listing: () => t('automation.remotes.listingAbil') },
      this.events.notice,
      this.now
    );
  }

  /** Answers `listing`'s askers off `abilities`, read at `at`, when that came after the send. */
  private answerFrom(listing: ListingAsk<Asker>, abilities: AbilitySums, at: number): void {
    const sent = listing.sent;
    if (!listing.owed || sent === null || at < sent) return;
    const quests = this.events.quests() ?? [];
    const { telepathMax } = tuning().remotes;
    listing.answer(({ from, prefix, ids }) => {
      const asked = ids.length > 0 ? ids : questCounters(abilities, quests);
      const told = asked.map((id) => tell(id, abilities, quests));
      this.events.reply(from, formatAbilities(told, telepathMax - prefix.length), prefix);
    });
  }
}

/** One id as the listing states it, named, with the steps that set it and the next rank. */
function tell(id: number, listing: AbilitySums, quests: readonly Quest[]): ToldAbility {
  const value = listedSum(listing, id);
  const quest = quests.find((each) => each.id === id);
  return {
    id,
    name: listedAbilityName(id, listing),
    value,
    setBy: setBy(quest, value),
    next: nextOf(quest, value, id in listing.sums)
  };
}

/** Every listed id the realm counts a quest with, in id order. */
function questCounters(listing: AbilitySums, quests: readonly Quest[]): number[] {
  const counters = new Set(quests.map((quest) => quest.id));
  return Object.keys(listing.sums)
    .map(Number)
    .filter((id) => counters.has(id))
    .sort((a, b) => a - b);
}

/**
 * The steps of `quest` that advance its counter to `value`, in the quest
 * book's words. Several where the realm writes several ways to the same rank;
 * none for rank 0, an unknown rank, or an id no quest counts.
 */
function setBy(quest: Quest | undefined, value: number | null): string[] {
  if (quest === undefined || value === null || value === 0) return [];
  return said(quest.steps.filter((step) => step.to === value));
}

/**
 * The rank after `value` and the steps that reach it, by the quest book's own
 * reckoning (`questNextRank`), or `done` past its last. `held` is whether the
 * listing names the id: a counter granted at zero is a different standing
 * from one never granted (`stepDone`).
 */
function nextOf(
  quest: Quest | undefined,
  value: number | null,
  held: boolean
): ToldAbility['next'] {
  if (quest === undefined || value === null) return null;
  const next = questNextRank(quest, { rank: value, held });
  return next === null ? 'done' : { rank: next.rank, steps: said(next.acts) };
}

/** Each step as the quest book words its act, once per wording. */
function said(steps: readonly QuestStep[]): string[] {
  return [...new Set(steps.map((step) => actWords(planAct(step), step.block)))];
}
