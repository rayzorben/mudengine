/**
 * When each effect a monster put on this character ends, for the time left on
 * the `st` sheet (`SheetTimers`). The world database has it: the line before the
 * effect's own sentence names the monster (`An eyestalk of the beholder gazes
 * at you!`), its attack states the level it casts at, and the spell's row the
 * length at that level. Measured on themajorbbs, 2026-12-27: the beholder's
 * hold 11 to 15s of 15, slow 61 to 63s of 63, fear 109 to 111s of 111.
 *
 * The clock is the longest it can run: the first effect tick falls anywhere in
 * its three seconds, so an effect ends up to one tick before it.
 */
import type { WorldGraph } from '../world/WorldGraph';
import type { BuffLeft } from '../parse/effects';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import { effectSeconds, scaledDuration, spellSlots } from '../../shared/menace';
import { isRoomLine } from '../../shared/messages';
import { effectKey, spellKey, type SpellLore } from '../../shared/spell-messages';
import type { WorldMob } from '../../shared/world';

export interface MobCastSources {
  readonly tracker: {
    readonly current: Pick<CharacterState, 'phase' | 'room'>;
    /** Whether the lines being printed are the `st` sheet's. */
    readonly sheetOpen: boolean;
  };
  readonly world: Pick<WorldGraph, 'mobAsPrinted' | 'spellById'> | undefined;
  readonly spellLore: Pick<SpellLore, 'match'>;
  /** The session's figure for the realm's speed (`RealmSpeed`). */
  speed(): number;
}

/** What a landing line says about the cast: whose it is, and which rows print the line. */
interface Landing {
  /** The names the line prints; none where it names nobody (`You are knocked off your feet…`). */
  names: readonly string[];
  /** The spells whose landing line it is; null where the line does not say. */
  ids: ReadonlySet<number> | null;
}

interface Clock {
  spell: string;
  /** Every spell its sentence begins, by key, for the ending. */
  begins: ReadonlySet<string>;
  endsBy: number;
}

/** A line that can be a spell landing on this character; null for every other line. */
function landingOf(block: Block): Landing | null {
  const g = block.groups;
  const named = (name: string | undefined): string[] => (name === undefined ? [] : [name]);
  switch (block.type) {
    case 'realm-message':
    case 'user-hits':
      // Role 2 is the target's own line; the room's is a spell on somebody else.
      if (g['role'] !== '2' || isRoomLine(g)) return null;
      return {
        names: g['fills']?.split('|') ?? named(g['attacker']),
        ids: g['spells'] === undefined ? null : new Set(g['spells'].split('|').map(Number))
      };
    // A gaze (`An eyestalk of the beholder gazes at you!`) has the shape of a miss, and is
    // read as one; the effect's sentence straight after it says it landed.
    case 'mob-misses':
    case 'mob-hits':
      return { names: named(g['attacker']), ids: null };
    case 'spell-cast':
      return g['target']?.toLowerCase() === 'you' ? { names: named(g['caster']), ids: null } : null;
    default:
      return null;
  }
}

/**
 * Every spell a monster can put on the character and the level its length grows
 * by: an attack's own, and 0 for the rest. A cast between rounds runs its base
 * length whatever level its row states (MajorMUD, captures to 2026-12-27: Leo
 * the Quick's flash 15s, the shard creature's zaps 3s, the dark priest's curse
 * 120s), and the server casts a blow's hit spell at 0.
 */
function castsOf(mob: WorldMob): Array<{ spell: number; level: number }> {
  const profiles = mob.profiles ?? [];
  const attacks = profiles.flatMap((row) => spellSlots({ ...row, casts: [] }, () => 1));
  const flat = profiles.flatMap((row) => row.casts.map((cast) => cast.spell));
  if (mob.deathSpell !== undefined) flat.push(mob.deathSpell);
  return [...attacks, ...flat.map((spell) => ({ spell, level: 0 }))];
}

export class MobCastClocks {
  /** By the effect's sentence, which `st` prints again word for word. */
  private readonly clocks = new Map<string, Clock>();
  /** The landing the last printed line was: the effect's sentence comes straight after it. */
  private landing: Landing | null = null;

  constructor(private readonly sources: MobCastSources) {}

  /** Every printed line, in order. */
  heard(block: Block): void {
    const { current, sheetOpen } = this.sources.tracker;
    // Out of the realm, whether an effect runs on is unknown: the clocks go with the buffs.
    if (current.phase !== 'in-game') return this.forget();
    const text = block.text.trim();
    if (text.length === 0) return;
    const landing = this.landing;
    this.landing = sheetOpen ? null : landingOf(block);
    if (sheetOpen || (landing === null && this.clocks.size === 0)) return;
    const hit = this.sources.spellLore.match(text);
    if (hit === null) return;
    for (const [key, clock] of this.clocks) {
      if (hit.stops.some((name) => clock.begins.has(spellKey(name)))) this.clocks.delete(key);
    }
    // With no landing before it, the sentence is a held step refused, and restarts nothing. A
    // landing on a line the client cannot read looks the same, and keeps the first one's clock.
    if (landing !== null && hit.starts.length > 0) this.start(text, hit.starts, landing, block.at);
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
  }

  /** A second landing starts the effect over, so the clock before it goes either way. */
  private start(sentence: string, starts: readonly string[], landing: Landing, at: number): void {
    const key = effectKey(sentence);
    this.clocks.delete(key);
    const begins = new Set(starts.map(spellKey));
    const lengths = new Map<number, string>();
    for (const mob of this.casters(landing)) {
      for (const { spell: id, level } of castsOf(mob)) {
        const spell = this.sources.world?.spellById(id) ?? null;
        if (spell === null || !begins.has(spellKey(spell.name))) continue;
        if (landing.ids !== null && !landing.ids.has(id)) continue;
        lengths.set(scaledDuration(spell, level, 'mob'), spell.name);
      }
    }
    // Two lengths for one sentence, and nothing says which was cast.
    const [only, ...others] = lengths;
    if (only === undefined || others.length > 0 || only[0] <= 0) return;
    const endsBy = at + effectSeconds(only[0], this.sources.speed()) * 1000;
    this.clocks.set(key, { spell: only[1], begins, endsBy });
  }

  /** The monster the line names; every monster in the room where it names nobody. */
  private casters(landing: Landing): WorldMob[] {
    const here = this.sources.tracker.current.room.occupants.map((who) => who.name);
    const names = landing.names.length > 0 ? landing.names : here;
    return names.flatMap((name) => this.sources.world?.mobAsPrinted(name) ?? []);
  }
}
