/**
 * When each effect on this character ends, for the time left on the `st` sheet
 * (`SheetTimers`): the moment its sentence was printed, and the length the world
 * database gives the spell at the level it was cast at. `effectCasts.ts` says
 * which spells it can be; where none of those fits, the sentence alone does if
 * every spell printing it lasts the same (`You are blind and dizzy!` is one).
 * Measured on themajorbbs and OmniverseBBS to 2026-12-31: the beholder's hold
 * 11 to 15s of 15, the black gem 57 to 61s of 60, way of the bear 134 to 135s
 * of 135 at level 42.
 *
 * The clock is the longest it can run: the first effect tick falls anywhere in
 * its three seconds, so an effect ends up to one tick before it.
 */
import { tuning } from '../app/tuning';
import type { BuffLeft } from '../parse/effects';
import type { WorldGraph } from '../world/WorldGraph';
import {
  commandCasts,
  landingOf,
  mobCasts,
  playerCast,
  type CommandWorld,
  type Landing,
  type NamedCast,
  type PossibleCast
} from './effectCasts';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import { effectSeconds, scaledDuration } from '../../shared/menace';
import { effectKey, spellKey, type SpellLore } from '../../shared/spell-messages';
import { holdsMovement } from '../../shared/spellcraft';
import type { WorldSpell } from '../../shared/world';

export interface EffectClockSources {
  readonly tracker: {
    readonly current: Pick<
      CharacterState,
      'phase' | 'room' | 'name' | 'progress' | 'party' | 'inventory' | 'spellbook'
    >;
    /** Whether the lines being printed are the `st` sheet's. */
    readonly sheetOpen: boolean;
  };
  readonly world:
    (CommandWorld & Pick<WorldGraph, 'mobAsPrinted' | 'spellById' | 'searchSpells'>) | undefined;
  readonly spellLore: Pick<SpellLore, 'match'>;
  /** The session's figure for the realm's speed (`RealmSpeed`). */
  speed(): number;
}

interface Clock {
  spell: string;
  /** Every spell its sentence begins, by key, for the ending. */
  begins: ReadonlySet<string>;
  endsBy: number;
}

/** What a command or a cast line may have put on the character, until its sentence or the window's end. */
interface Act {
  at: number;
  casts: readonly PossibleCast[];
  named: NamedCast | null;
}

/** A length in ticks, and the spells of that length; null where a level it grows by is unknown. */
type Lengths = Map<number | null, Set<string>>;

export class EffectClocks {
  /** By the effect's sentence, which `st` prints again word for word. */
  private readonly clocks = new Map<string, Clock>();
  /** The landing the last printed line was: a monster's effect prints its sentence straight after it. */
  private landing: Landing | null = null;
  /** Recent commands and players' casts: a prompt can come between one and its sentence. */
  private acts: Act[] = [];
  private byName: ReadonlyMap<string, readonly WorldSpell[]> | null = null;

  constructor(private readonly sources: EffectClockSources) {}

  /** A command as it goes out, read where the character stands: `touch gem` moves it. */
  sent(command: string, at: number): void {
    const { world, tracker } = this.sources;
    if (world === undefined) return;
    const casts = commandCasts(command, tracker.current, world);
    if (casts.length > 0) this.note({ at, casts, named: null });
  }

  /** Every printed line, in order. */
  heard(block: Block): void {
    const { current, sheetOpen } = this.sources.tracker;
    // Out of the realm, whether an effect runs on is unknown: the clocks go with the buffs.
    if (current.phase !== 'in-game') return this.forget();
    const text = block.text.trim();
    if (text.length === 0) return;
    const landing = this.landing;
    this.landing = sheetOpen ? null : landingOf(block);
    if (sheetOpen) return;
    const named = playerCast(block, current, (name) => this.mobNamed(name) !== undefined);
    if (named !== null) this.note({ at: block.at, casts: [], named });
    const hit = this.sources.spellLore.match(text);
    if (hit === null) return;
    for (const [key, clock] of this.clocks) {
      if (hit.stops.some((name) => clock.begins.has(spellKey(name)))) this.clocks.delete(key);
    }
    if (hit.starts.length > 0) this.start(text, hit.starts, landing, block.at);
  }

  /** The time left on the effect a line of the open sheet restates; null where none is known. */
  left(line: string, at: number): BuffLeft | null {
    if (!this.sources.tracker.sheetOpen) return null;
    const clock = this.clocks.get(effectKey(line));
    if (clock === undefined) return null;
    const seconds = (clock.endsBy - at) / 1000;
    return seconds > 0 ? { spell: clock.spell, seconds } : null;
  }

  private forget(): void {
    this.clocks.clear();
    this.landing = null;
    this.acts = [];
  }

  private note(act: Act): void {
    this.acts = [...this.actsAt(act.at), act];
  }

  private actsAt(at: number): Act[] {
    return this.acts.filter((act) => at - act.at <= tuning().spells.onsetWindowMs);
  }

  /** A second landing starts the effect over, so the clock before it goes either way. */
  private start(sentence: string, starts: readonly string[], landing: Landing | null, at: number) {
    const key = effectKey(sentence);
    const begins = new Set(starts.map(spellKey));
    // A monster the line names, whose own casts fit, before anything this character did.
    const fromMob = this.ofNamedMob(begins, landing);
    const acted = fromMob ?? this.ofActs(begins, at);
    /*
     * With neither a landing nor an act before it, the sentence of a hold is a
     * held step refused, and restarts nothing. Any other effect's is a landing on
     * a line the client cannot read, unless a clock on it already runs.
     */
    if (landing === null && acted === null) {
      const running = this.clocks.get(key);
      if (running !== undefined && running.endsBy > at) return;
      if (this.printing(begins).some(holdsMovement)) return;
    }
    this.clocks.delete(key);
    const lengths = acted ?? this.ofLanding(begins, landing);
    // Two lengths for one sentence, and nothing says which was cast.
    const [only, ...others] = lengths ?? [];
    if (only === undefined || others.length > 0) return;
    const [ticks, spells] = only;
    if (ticks === null || ticks <= 0) return;
    const endsBy = at + effectSeconds(ticks, this.sources.speed()) * 1000;
    this.clocks.set(key, { spell: [...spells].join(' / '), begins, endsBy });
  }

  /** The lengths of what this character's commands and players' casts put on it; null for none. */
  private ofActs(begins: ReadonlySet<string>, at: number): Lengths | null {
    const lengths: Lengths = new Map();
    this.acts = this.actsAt(at).filter((act) => {
      const { named, casts } = act;
      const rows = named !== null && begins.has(named.spell) ? this.called(named.spell) : [];
      for (const spell of rows)
        this.add(lengths, spell, { spell: spell.id, level: named?.level ?? null, by: 'player' });
      const met = this.addCasts(lengths, casts, begins, null);
      // One act answers one sentence of its spell.
      return !met && rows.length === 0;
    });
    return lengths.size === 0 ? null : lengths;
  }

  /**
   * The lengths by the landing line, its own spells first: a monster's cast, else
   * any spell of the sentence. The message table can link a line to other spells
   * than this realm does (`exudes a strange, overpowering aura.`, themajorbbs), so
   * where none of the line's fits they are set aside.
   */
  private ofLanding(begins: ReadonlySet<string>, landing: Landing | null): Lengths | null {
    for (const ids of landing?.ids ? [landing.ids, null] : [null]) {
      const lengths = this.ofMobs(begins, landing, ids) ?? this.ofSentence(begins, ids);
      if (lengths !== null) return lengths;
    }
    return null;
  }

  private ofNamedMob(begins: ReadonlySet<string>, landing: Landing | null): Lengths | null {
    if (landing === null || landing.names.length === 0) return null;
    return this.ofMobs(begins, landing, landing.ids) ?? this.ofMobs(begins, landing, null);
  }

  /** The lengths of the spells the landing's monsters cast; null where none of them is the sentence's. */
  private ofMobs(
    begins: ReadonlySet<string>,
    landing: Landing | null,
    ids: ReadonlySet<number> | null
  ): Lengths | null {
    if (landing === null) return null;
    // The monster the line names; every monster in the room where it names nobody.
    const here = this.sources.tracker.current.room.occupants.map((who) => who.name);
    const names = landing.names.length > 0 ? landing.names : here;
    const lengths: Lengths = new Map();
    for (const name of names) {
      const mob = this.mobNamed(name);
      if (mob !== undefined) this.addCasts(lengths, mobCasts(mob), begins, ids);
    }
    return lengths.size === 0 ? null : lengths;
  }

  /** The lengths of every spell the sentence begins, cast by anybody; null for none. */
  private ofSentence(begins: ReadonlySet<string>, ids: ReadonlySet<number> | null): Lengths | null {
    const lengths: Lengths = new Map();
    for (const spell of this.printing(begins)) {
      if (ids !== null && !ids.has(spell.id)) continue;
      this.add(lengths, spell, { spell: spell.id, level: null, by: 'player' });
    }
    return lengths.size === 0 ? null : lengths;
  }

  private addCasts(
    lengths: Lengths,
    casts: readonly PossibleCast[],
    begins: ReadonlySet<string>,
    ids: ReadonlySet<number> | null
  ): boolean {
    let met = false;
    for (const cast of casts) {
      const spell = this.sources.world?.spellById(cast.spell) ?? null;
      if (spell === null || !begins.has(spellKey(spell.name))) continue;
      if (ids !== null && !ids.has(cast.spell)) continue;
      this.add(lengths, spell, cast);
      met = true;
    }
    return met;
  }

  private add(lengths: Lengths, spell: WorldSpell, cast: PossibleCast): void {
    const grows = (spell.durationGrowth?.[1] ?? 0) !== 0;
    const ticks =
      cast.level === null && grows ? null : scaledDuration(spell, cast.level ?? 0, cast.by);
    lengths.set(ticks, (lengths.get(ticks) ?? new Set()).add(spell.name));
  }

  /** The lasting spells the sentence begins. */
  private printing(begins: ReadonlySet<string>): WorldSpell[] {
    return [...begins].flatMap((name) => this.called(name));
  }

  /** Every row of the name with a duration: one without is an instant spell of the same name. */
  private called(name: string): readonly WorldSpell[] {
    if (this.byName === null) {
      const lasting = (this.sources.world?.searchSpells('', Infinity) ?? []).filter(
        (spell) => (spell.duration ?? 0) > 0
      );
      const byName = new Map<string, WorldSpell[]>();
      for (const spell of lasting) {
        const key = spellKey(spell.name);
        byName.set(key, [...(byName.get(key) ?? []), spell]);
      }
      this.byName = byName;
    }
    return this.byName.get(name) ?? [];
  }

  private mobNamed(name: string) {
    return this.sources.world?.mobAsPrinted(name);
  }
}
