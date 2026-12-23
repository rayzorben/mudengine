/**
 * `@light` from a party member in the dark (the user, 2026-12-04). A light
 * spell this character knows is cast and what it makes handed over
 * (illuminate's light ball), or one already carried unlit is. With no such
 * spell, or mana short of it, the weakest light carried beyond one that stays
 * goes (`spareLight`). Acted and not answered: the light is the answer. The
 * server says whether the member is in the room, since a sneaking member is
 * not listed in it. The cast's own line has no capture, so `give` goes out
 * behind it as `light` does in `AutoLight`, and a cast that fails is cast
 * again. One cast at a time; another member's ask waits for it.
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import {
  handsOver,
  hasManaFor,
  knownCastLights,
  type CastLight,
  type HandedLight
} from '../../shared/castLight';
import { joinedTheParty, type CharacterState } from '../../shared/character';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { sameItem } from '../../shared/items';
import {
  carriedLights,
  lightIsUsable,
  spareLight,
  type CarriedLight,
  type SpareLight
} from '../../shared/light';
import { playerKey } from '../../shared/players';
import { castWord } from '../../shared/spellcraft';
import type { CommandQueue, Priority } from './CommandQueue';
import type { SessionModule } from './Module';

export interface LightGiverEvents {
  notice?: NoticeSink;
  /** The realm's spells that hand over a light (`world/castLights.ts`). */
  castLights?(): readonly CastLight[];
}

const LIGHT: DecisionKind = 'remote-light';

/**
 * Above the walk's band, as a look is: the give lands in the room the member
 * is standing in. In `probe` a leader's next step went between `illu` and the
 * give, and Rayzor's give reached the next room before Yang did (MajorBBS,
 * 2026-12-23). The cast and `remove` ride with it so nothing jumps them.
 */
const HAND_OVER: Priority = 'look';

/** A cast under way for a member, with the `give` queued behind it. */
interface Casting {
  from: string;
  cast: HandedLight;
  command: string;
  /** Casts sent. */
  tries: number;
  /** Whether the cast last sent has gone out and not failed. */
  out: boolean;
  /** The last cast failed, so the `give` behind it has nothing to hand over. */
  missed: boolean;
  /** When a cast that failed is sent again, or null. */
  againAt: number | null;
  /** Past this the cast is over: handed over, or never sent. */
  until: number;
}

export class LightGiver implements SessionModule {
  private casting: Casting | null = null;
  /** Members who asked while a cast was under way for another, in order. */
  private waiting: string[] = [];

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    private readonly events: LightGiverEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  /**
   * A granted `@light`. Membership is asked here as well as by the grant,
   * because a player `allow` passes somebody who is not in the party
   * (`AutoHeal.request`).
   */
  asked(from: string, state: CharacterState): void {
    if (!joinedTheParty(state, from)) {
      this.say(t('automation.remotes.lightNotMember', { from }));
      return;
    }
    if (this.casting !== null) {
      this.wait(from, this.casting);
      return;
    }
    const lights = carriedLights(state.inventory.items);
    const cast = this.castFor(state);
    if (cast !== null && hasManaFor(cast, state)) {
      // One the spell made earlier goes first: this character can make another.
      const made = lights.find(
        (light) => !light.lit && lightIsUsable(light) && sameItem(light.name, cast.item)
      );
      if (made === undefined) this.start(from, cast, state);
      else this.handOver(made, from);
      return;
    }
    if (cast !== null) {
      const short = { from, spell: cast.spell, mana: cast.mana ?? '?' };
      this.say(t('automation.remotes.lightCastMana', short));
    }
    if (state.inventory.listedAt === null) {
      this.say(t('automation.remotes.lightUnlisted', { from }));
      return;
    }
    const spare = spareLight(lights);
    if (spare.kind === 'give') this.handOver(spare.light, from);
    else this.say(refusalFor(spare.reason, from, lights));
  }

  /** `You attempt to cast illuminate, but fail.`, and MajorMUD's `You just gave light ball to Yang.` */
  onBlock(block: Block): void {
    const casting = this.casting;
    if (casting === null || !casting.out) return;
    if (block.type === 'user-gives') {
      const { item, target } = block.groups;
      if (item === undefined || target === undefined) return;
      if (sameItem(item, casting.cast.item) && playerKey(target) === playerKey(casting.from)) {
        this.casting = null;
      }
      return;
    }
    if (block.type !== 'spell-failed' && block.type !== 'spell-refused') return;
    // `You have already cast a spell this round!` names no spell; inside the cast's window it is taken as this one's.
    const spell = block.groups['spell'];
    if (spell !== undefined && spell.toLowerCase() !== casting.cast.spell.toLowerCase()) return;
    casting.out = false;
    casting.missed = true;
    const words = { from: casting.from, spell: casting.cast.spell, count: casting.tries };
    if (casting.tries >= tuning().light.giveCastTries) {
      this.say(t('automation.remotes.lightCastGaveUp', words));
      this.casting = null;
      return;
    }
    casting.againAt = this.now() + tuning().light.expiresMs;
    this.say(t('automation.remotes.lightCastMissed', words));
  }

  /**
   * A failed cast is sent again once its round is over, a cast nothing
   * answered is over, and the next member waiting is served.
   */
  onCharacter(state: CharacterState): void {
    this.settle(state);
    if (this.casting !== null) return;
    const next = this.waiting.shift();
    if (next !== undefined) this.asked(next, state);
  }

  reset(): void {
    this.casting = null;
    this.waiting = [];
  }

  private settle(state: CharacterState): void {
    const casting = this.casting;
    if (casting === null) return;
    const now = this.now();
    if (casting.againAt === null) {
      if (now >= casting.until) this.casting = null;
      return;
    }
    if (now < casting.againAt) return;
    casting.againAt = null;
    if (hasManaFor(casting.cast, state)) {
      this.send(casting);
      return;
    }
    const short = { from: casting.from, spell: casting.cast.spell, mana: casting.cast.mana ?? '?' };
    this.say(t('automation.remotes.lightCastMana', short));
    this.casting = null;
  }

  /** An ask while a cast is under way: said, and kept for after it unless it is the same member's. */
  private wait(from: string, casting: Casting): void {
    const words = { from, spell: casting.cast.spell, other: casting.from };
    if (playerKey(from) === playerKey(casting.from)) {
      this.say(t('automation.remotes.lightAlreadyCasting', words));
      return;
    }
    if (!this.waiting.some((who) => playerKey(who) === playerKey(from))) this.waiting.push(from);
    this.say(t('automation.remotes.lightWaiting', words));
  }

  /**
   * The light spell this character knows that makes the weakest light to hand
   * over, or null. A spell that lights only its caster (starlight) gives a
   * member nothing.
   */
  private castFor(state: CharacterState): HandedLight | null {
    const known = knownCastLights(state.spellbook, this.events.castLights?.() ?? []);
    return known.filter(handsOver).sort((a, b) => a.reach - b.reach)[0] ?? null;
  }

  private start(from: string, cast: HandedLight, state: CharacterState): void {
    const command = castWord(cast.spell, state.spellbook, () => cast.short);
    const casting: Casting = {
      from,
      cast,
      command,
      tries: 0,
      out: false,
      missed: false,
      againAt: null,
      until: 0
    };
    this.casting = casting;
    this.say(t('automation.remotes.lightCasting', { from, spell: cast.spell, item: cast.item }));
    this.send(casting);
  }

  /** The cast, and `give` for what it makes behind it. */
  private send(casting: Casting): void {
    const { from, cast } = casting;
    const expiresAt = this.now() + tuning().remotes.replyMs;
    casting.until = expiresAt;
    casting.missed = false;
    const taken = this.queue.enqueue({
      command: casting.command,
      priority: HAND_OVER,
      coalesceKey: 'remote-light:cast',
      expiresAt,
      onSent: () => {
        casting.tries += 1;
        casting.out = true;
        // A failure is printed inside the round; past it the light has gone over.
        casting.until = this.now() + tuning().light.expiresMs;
      },
      reason: t('automation.remotes.reasonLightCast', { from, spell: cast.spell, item: cast.item }),
      decision: LIGHT
    });
    if (!taken || !this.give(cast.item, from, () => !casting.missed)) {
      this.say(t('automation.remotes.lightNotSent', { from }));
      this.casting = null;
    }
  }

  /** A carried light handed over, taken out of the readied slot first where it is lit. */
  private handOver(light: CarriedLight, from: string): void {
    const freed =
      !light.lit ||
      this.queue.enqueue({
        command: `remove ${light.name}`,
        priority: HAND_OVER,
        coalesceKey: 'remote-light:remove',
        expiresAt: this.now() + tuning().remotes.replyMs,
        reason: t('automation.remotes.reasonLightRemove', { from, item: light.name }),
        decision: LIGHT
      });
    const said =
      freed && this.give(light.name, from)
        ? t('automation.remotes.lightGiving', { from, item: light.name })
        : t('automation.remotes.lightNotSent', { from });
    this.say(said);
  }

  /** `give <item> to <who>`; whether the queue took it. */
  private give(item: string, from: string, stillWanted?: () => boolean): boolean {
    return this.queue.enqueue({
      command: `give ${item} to ${from}`,
      priority: HAND_OVER,
      coalesceKey: `remote-light:give:${playerKey(from)}`,
      expiresAt: this.now() + tuning().remotes.replyMs,
      ...(stillWanted === undefined ? {} : { stillWanted }),
      reason: t('automation.remotes.reasonLightGive', { from, item }),
      decision: LIGHT
    });
  }

  private say(message: string): void {
    this.events.notice?.(message, LIGHT);
  }
}

function refusalFor(
  reason: Extract<SpareLight, { kind: 'none' }>['reason'],
  from: string,
  lights: readonly CarriedLight[]
): string {
  const items = lights.map((light) => light.name).join(', ');
  switch (reason) {
    case 'nothing carried':
      return t('automation.remotes.lightNothingCarried', { from });
    case 'nothing usable':
      return t('automation.remotes.lightNothingUsable', { from, items });
    case 'nothing measured':
      return t('automation.remotes.lightNothingMeasured', { from, items });
    case 'the last one':
      return t('automation.remotes.lightLastOne', { from, items });
  }
}
