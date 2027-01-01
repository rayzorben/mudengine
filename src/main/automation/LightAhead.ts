/**
 * Buying a light before the dark (todo 11, the user's ask 2026-10-01).
 *
 * Before a lap, the lap's dark steps (`darkWay`, the realm's level against
 * this character's sight) are weighed against the inventory and the realm's
 * lights (`planLight`); short of one, the item trip buys it at the counter
 * with the least walk for its burn (`lightCounter`) and the lap waits. A
 * route or a trainer's trip buys nothing (the user, 2026-11-13): light is for
 * looping, and a route goes on through the dark. Only rooms too dark to read
 * and not past lighting are bought for; a dim one under `lightDimRooms` is
 * said once, never shopped for. Every reason it is not bought is said. See
 * `mudengine-automation` › *A light is bought before the dark*.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import { castable, castAsCarried, knownCastLights, type CastLight } from '../../shared/castLight';
import { carriedLights, type CarriedLight } from '../../shared/light';
import {
  darkWay,
  lightCounter,
  lightsToCarry,
  planLight,
  type DarkWay,
  type LightAheadPlan,
  type RealmLight
} from '../../shared/lightPlan';
import type { Loop } from '../../shared/loops';
import { carriedCount } from '../../shared/supplies';
import type { BuyingPlace, RouteStep } from '../../shared/world';
import type { Wanted } from './ItemErrand';
import { MoveOwed } from './MoveOwed';

export interface LightPlanner {
  /** The realm's lights a shop stocks, with their reach and uses. */
  lights(): readonly RealmLight[];
  /** The realm's spells that hand over a light or are one (`world/castLights.ts`). */
  castLights(): readonly CastLight[];
  /** The counters stocking any of `items`, nearest first. */
  counters(items: readonly number[]): ReadonlyArray<BuyingPlace & { item: number }>;
  /** The steps of one lap of `loop`, stop to stop, as its legs are planned. */
  lapSteps(loop: Loop): readonly RouteStep[];
  /** Fetch `items`. Its refusal, or null once under way. */
  collect(items: readonly Wanted[]): string | null;
  /** Whether the item trip is already fetching something. */
  collecting(): boolean;
  /** Whether a trip for the supplies list has the character. */
  shopping(): boolean;
  /** Whether a move is unanswered, so the room on the books is the one being left. */
  moveInFlight(): boolean;
  /** The lap running, or null: a stopped one walks nothing and buys nothing. */
  lap(): Loop | null;
}

export interface LightAheadEvents {
  notice?: NoticeSink;
  decided?(decision: SafetyDecision): void;
}

/** What to buy and the sentence that says why, said once the item trip answers. */
interface LightFetch {
  items: Wanted[];
  said: string;
}

const ACTION = 'buy light';

export class LightAhead {
  /** The last dim-rooms sentence said, so a lap after lap does not repeat it. */
  private dimSaid: string | null = null;
  /** A lap started with a move unanswered, looked at once it is (`settle`). */
  private readonly owed: MoveOwed<Loop>;
  /** A lap whose start set off shopping, looked at once that is done: it may have bought the light. */
  private afterShop: Loop | null = null;

  constructor(
    private readonly config: () => AutomationConfig,
    private readonly planner: LightPlanner,
    private readonly events: LightAheadEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {
    this.owed = new MoveOwed(() => planner.moveInFlight(), now);
  }

  /**
   * A lap just started: buy the light its rooms want, the lap held while the
   * shop is walked to. With its first step unanswered (`sys go rhud`, 2026-12-13)
   * the room on the books is the one being left, so the counter would be
   * chosen from there and the walk to it refused: it is asked again by
   * `settle` on the state that answers the move.
   */
  beforeLap(loop: Loop, state: CharacterState): void {
    this.owed.take();
    this.afterShop = null;
    // The item trip's own lap round a lair: it is the trip, and has nothing to spare.
    if (this.planner.collecting()) return;
    if (this.planner.shopping()) {
      this.afterShop = loop;
      this.events.notice?.(
        t('automation.lightAhead.keptForShop', { loop: loop.name }),
        'light-buy'
      );
      return;
    }
    if (this.planner.moveInFlight()) {
      this.owed.keep(loop);
      this.events.notice?.(
        t('automation.lightAhead.keptForMove', { loop: loop.name }),
        'light-buy'
      );
      return;
    }
    // With no light to buy the lap is not planned: a long loop's legs are 16 searches.
    if (!this.buys()) return;
    const fetch = this.plan(this.planner.lapSteps(loop), state);
    if (fetch === null) return;
    const refused = this.planner.collect(fetch.items);
    if (refused === null) this.say(fetch.said, true);
    else this.say(t('automation.lightAhead.refusalCollect', { why: refused }), false);
  }

  /**
   * Each state, before the lap sends its next step: the light kept for a move
   * is looked at once the move is answered, while that lap still runs (by
   * name: a lap read again from its file is a new object). Past the item
   * trip's handover window, the move is given up and the client says so.
   */
  settle(state: CharacterState): void {
    const kept = this.afterShop ?? this.owed.kept;
    if (kept === null) return;
    if (this.planner.lap()?.name !== kept.name) {
      this.owed.take();
      this.afterShop = null;
      const why = t('automation.lightAhead.lapEnded');
      this.say(t('automation.lightAhead.refusalCollect', { why }), false);
      return;
    }
    if (this.afterShop !== null) {
      if (!this.planner.shopping()) this.beforeLap(kept, state);
      return;
    }
    const settled = this.owed.settle();
    switch (settled.kind) {
      case 'none':
      case 'waiting':
        return;
      case 'answered':
        this.beforeLap(settled.kept, state);
        return;
      case 'expired': {
        const why = t('automation.walk.refusalMoveInFlight');
        this.say(t('automation.lightAhead.refusalCollect', { why }), false);
        return;
      }
      default: {
        const unhandled: never = settled;
        return unhandled;
      }
    }
  }

  /** Whether a light is bought ahead at all: automation on, with Auto-Light and its buying on. */
  private buys(): boolean {
    const { enabled, movement } = this.config();
    return enabled && movement.provideLight && movement.buyLight;
  }

  /** The light this lap wants bought, or null: said where one is wanted and none can be had. */
  private plan(steps: readonly RouteStep[], state: CharacterState): LightFetch | null {
    if (!this.buys()) return null;
    const vision = state.sight?.vision ?? 0;
    // A dimly lit room is described whole, so only rooms too dark to read are
    // bought for. Buying for dim ones sent a character 1,816 steps for a
    // 200-reach lamp when the 175 one it carried already read them. A room
    // past lighting is left out: the Frozen Cavern drop at −375 sent a
    // character carrying a 175 brass lamp 2,561 steps for a mirrored lantern.
    const way = darkWay(steps, vision, false, tuning().light.ignoreDarkerThan);
    if (way === null) return this.noteDim(steps, vision, state);
    const dark = way.reaches.length;
    // Unread is not empty: the light may be in it, so nothing is bought on a guess.
    if (state.inventory.listedAt === null) {
      return this.refuse(t('automation.lightAhead.refusalUnlisted', { dark }));
    }
    const answer = planLight(way, this.lightsHeld(state), this.planner.lights());
    switch (answer.kind) {
      case 'carried':
        return this.noteDim(steps, vision, state);
      case 'none':
        return this.refuse(
          answer.reason === 'nothing sold'
            ? t('automation.lightAhead.refusalNothingSold', { dark })
            : t('automation.lightAhead.refusalNothingReaches', { dark })
        );
      case 'buy':
        break;
      default: {
        const unhandled: never = answer;
        return unhandled;
      }
    }
    const place = lightCounter(
      this.planner.counters(answer.lights.map((light) => light.id)),
      answer.lights
    );
    const light = answer.lights.find((each) => each.id === place?.item);
    if (place === undefined || light === undefined) {
      const items = answer.lights.map((each) => each.name).join(', ');
      return this.refuse(t('automation.lightAhead.refusalNoShop', { dark, items }));
    }
    const count = lightsToCarry(
      way.span,
      tuning().hunting.stepMs,
      light.uses,
      this.config().movement.carryLights
    );
    const item: Wanted = {
      id: light.id,
      name: light.name,
      count: carriedCount(state, light.name) + count,
      dark: true
    };
    const said = this.buyingSentence(answer, way, light.name, count);
    return { items: [item], said };
  }

  /** Why `item` ×`count` is bought: nothing usable carried, or what is carried falls short. */
  private buyingSentence(
    answer: Extract<LightAheadPlan, { kind: 'buy' }>,
    way: DarkWay,
    item: string,
    count: number
  ): string {
    const dark = way.reaches.length;
    const { brightest, unlit, want } = answer;
    if (brightest === null) {
      return unlit === 0
        ? t('automation.lightAhead.buying', { dark, item, count })
        : t('automation.lightAhead.buyingShort', { dark, item, count, unlit });
    }
    const short = {
      dark,
      carried: brightest.name,
      reach: brightest.reach,
      want,
      item,
      count
    };
    return unlit === 0
      ? t('automation.lightAhead.buyingBrighter', short)
      : t('automation.lightAhead.buyingBrighterShort', { ...short, unlit });
  }

  /**
   * Under `lightDimRooms`, say once which rooms on the way stay dimly lit with
   * what is carried and what would light them; nothing is bought for that.
   */
  private noteDim(steps: readonly RouteStep[], vision: number, state: CharacterState): null {
    if (!this.config().movement.lightDimRooms || state.inventory.listedAt === null) return null;
    const dim = darkWay(steps, vision, true, tuning().light.ignoreDarkerThan);
    if (dim === null) return null;
    const answer = planLight(dim, this.lightsHeld(state), this.planner.lights());
    if (answer.kind !== 'buy') return null;
    const items = answer.lights.map((light) => light.name).join(', ');
    const sentence =
      answer.unlit === 0
        ? t('automation.lightAhead.dimOnly', { dim: dim.reaches.length, items })
        : t('automation.lightAhead.dimOnlyShort', {
            dim: dim.reaches.length,
            items,
            unlit: answer.unlit
          });
    if (sentence === this.dimSaid) return null;
    this.dimSaid = sentence;
    return this.refuse(sentence);
  }

  /**
   * The lights in the pack, and the ones a spell this character knows would
   * make: `AutoLight` casts illuminate or starlight at the dark step, so no
   * torch is bought for a way that light reads. A starlight already up is in
   * the sight the way was weighed by, and is not counted again here.
   */
  private lightsHeld(state: CharacterState): CarriedLight[] {
    const known = knownCastLights(state.spellbook, this.planner.castLights());
    const cast = castable(known, state.buffs);
    return [...carriedLights(state.inventory.items), ...cast.map(castAsCarried)];
  }

  private refuse(why: string): null {
    this.say(why, false);
    return null;
  }

  private say(sentence: string, acted: boolean): void {
    this.events.notice?.(sentence, 'light-buy');
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: t('automation.lightAhead.because'),
      acted,
      ...(acted ? {} : { refused: sentence })
    });
  }
}
