/**
 * Keeping a room's ward up off a carried item (todo 105, 2026-09-21).
 *
 * The desert between the Ornate Tent and the Small Pyramid is sixty-four
 * rooms each way, every one of them casting a spell the realm says is stopped
 * by another spell (`SpellHazard.avoidedBySpell`, 711 *waterskin*), and the
 * only thing that casts that spell is using a waterskin (`Items.Abil-n =
 * CastsSp`, three uses, six hundred ticks). The plan buys the skins; nothing
 * used one. This does: before a step into a room whose spell a carried item's
 * spell would stop, and again whenever that spell lapses while standing in
 * one, `use <item>` goes out ahead of the step in the walk's own band.
 *
 * ## The clock is the client's own, and it says so
 *
 * A `use` prints the item's sentence — *You take a swig of water from your
 * waterskin.* — and no `You feel …` frame, so the tracker records no buff and
 * `Blessings` never sees it. The spell is taken as up for the realm's stated
 * duration from the moment the use went out, a tick every three seconds —
 * `EffectSpellTickTime`, the clock `SpellEffectManager.Tick` counts
 * `DurationLeft` down on (docs/greatermud/combat.md) — so a waterskin's six
 * hundred ticks are thirty minutes, and six minutes on orohost, which runs
 * five times as fast (`GameSpeed.Scale` divides every timed event,
 * 2026-10-06; `effectSeconds`). When the room's harm lands (*You suffer
 * in the desert heat…*, spell 712's cast message), the ward is down whatever
 * that clock says, and the item is used at once. A dive through the oasis pool took it off 18 minutes
 * into the thirty (2026-10-04). The router prices on none of this clock;
 * it counts a ward a carried item casts as up while this module is on
 * (`using`), since the use goes out before the step into the room.
 *
 * On by default (`automation.health.useWards`, todo 02: the realm's own half
 * of the *when to use an item* rules, beside the player's own). A use spends
 * a charge; the desert spends 13 hit points a tick.
 * See `mudengine-automation` § *A room's ward is kept up off the pack*.
 */
import type { CommandQueue } from './CommandQueue';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { abilityHurts } from '../../shared/abilities';
import type { Priority } from '../../shared/automation';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import type { HealthConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { bareName } from '../../shared/items';
import { effectSeconds } from '../../shared/menace';
import {
  hazardAvoided,
  hazardFor,
  hazardStoppers,
  nameAnswersTo,
  roomAddress,
  type RoomId,
  type SpellHazard,
  type WorldItem,
  type WorldSpell
} from '../../shared/world';
import type { SessionModule } from './Module';

export interface WardSources {
  /** The room's own spell and what it does, or null where it casts nothing the reader could follow. */
  hazardAt(room: RoomId): { spell: WorldSpell; hazard: SpellHazard } | null;
  /** The items whose use casts this spell, off the realm's item table. */
  itemsCasting(spell: number): readonly WorldItem[];
  spellById(id: number): WorldSpell | null;
  /** The spells the server has stated up with a countdown still running. */
  spellsUp(state: CharacterState): readonly number[];
  /** How many times faster than the server's clocks the realm runs (`RealmSpeed`); the effect tick is three seconds over it. */
  realmSpeed(): number;
}

export interface WardEvents {
  notice?: NoticeSink;
}

export class Wards implements SessionModule {
  /** When each ward this module used lapses, by spell, on the client's own clock. */
  private readonly until = new Map<number, number>();
  /** When each ward was last asked for, so a use the server swallowed is not repeated per line. */
  private readonly askedAt = new Map<number, number>();
  /** Hazards already said to want a ward nothing carried casts, once each. */
  private readonly saidNothing = new Set<number>();
  /** Hazards already said to be walked into with a carried ward unused, Use Wards being off, once each. */
  private readonly saidUnused = new Set<number>();
  /** On for a quest run whatever the switch says: the plan bought the wards to be used. */
  private lent = false;

  constructor(
    private config: HealthConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly sources: WardSources,
    private readonly events: WardEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(config: HealthConfig, enabled: boolean): void {
    // The player turning the switch off by hand ends the lend, as it ends a
    // combat lease: a reload saying otherwise is their edit and wins.
    if (this.lent && this.config.useWards && !config.useWards) {
      this.lent = false;
      this.events.notice?.(t('automation.wards.lendEnded'), 'ward-use');
    }
    this.config = config;
    this.enabled = enabled;
  }

  reset(): void {
    this.until.clear();
    this.askedAt.clear();
    this.saidNothing.clear();
    this.saidUnused.clear();
    this.lent = false;
  }

  /**
   * A death strips every effect without a word (`Player.Killed` →
   * `RemoveSpellAbilities`, Player.cs:1406), so a ward this clock still has
   * up is gone.
   */
  died(): void {
    this.until.clear();
    this.askedAt.clear();
  }

  /**
   * Wards lent for a quest run whose plan bought them, as auto-combat is lent
   * for a route: session-scoped, never written to the file, said both ways
   * where the switch is off. See `mudengine-automation` › *A quest's plan is
   * carried step by step*.
   */
  lend(on: boolean): void {
    if (on !== this.lent && !this.config.useWards) {
      // Two literal calls: the dictionary's readers are found by the key.
      if (on) this.events.notice?.(t('automation.wards.lentForRun'), 'ward-use');
      else this.events.notice?.(t('automation.wards.returnedAfterRun'), 'ward-use');
    }
    this.lent = on;
  }

  /**
   * Whether a carried ward is used before the step into its room: what lets
   * the router count it as up (`Errands.roomHazard`).
   */
  using(): boolean {
    return this.enabled && (this.config.useWards || this.lent);
  }

  /**
   * A move is about to go into `to`: the ward for it goes out first, in the
   * move's own band (the walk's, or `user` for a line the player sent).
   * Whether a use was queued.
   */
  beforeStep(to: RoomId, state: CharacterState, band: Priority = 'movement'): boolean {
    return this.keep(to, state, band);
  }

  /** Whether `beforeStep` into `to` would use something now. Asks and says nothing. */
  owed(to: RoomId, state: CharacterState): boolean {
    return this.using() && this.choose(to, state)?.carried !== undefined;
  }

  /** Standing in a warded room while the spell lapses: used again. */
  onCharacter(state: CharacterState, here: RoomId | null): void {
    if (here === null) return;
    // Not while a move is in flight or a fight is running: the step's own
    // `beforeStep` asks again, and a round spent here mid-fight is a round.
    if (state.inCombat || state.combat.attackers.length > 0) return;
    this.keep(here, state, 'probe');
  }

  /**
   * The server printed a spell landing that names no caster and hurts, on the
   * line its row has for whoever cast it: the room's own spell got through,
   * so its ward is down whatever this clock says. Used at once, in a fight
   * too, at a heal's band: a tick of the desert costs more than a round.
   */
  onBlock(block: Block, state: CharacterState): void {
    const here = roomAddress(state.room);
    if (block.type !== 'realm-message' || here === null) return;
    // A line naming a caster is another's spell.
    if (block.groups['fills'] !== undefined) return;
    /*
     * The room casts its harm through the character, so the line is the
     * caster's own, line 1 (`You suffer in the desert heat... you need water,
     * soon!`, row 2015; the sinkhole's row 2025 is too). The target's line,
     * line 2, is somebody else's spell: `You are poisoned!` (row 592, spell
     * 299's) answering a poisoned `rest` in the desert was read as the heat
     * and spent two skins 33 seconds apart, seven minutes into a thirty-minute
     * ward (Cretin, OCI, 2026-12-09).
     */
    // Role 1 of a trap's row is the trap going off, not the room's spell.
    if (block.groups['role'] !== '1' || block.groups['kind'] === 'trap') return;
    const landed = (block.groups['spells'] ?? '').split('|').map(Number);
    const hurts = landed.some((id) => {
      const spell = this.sources.spellById(id);
      return (spell?.abilities ?? []).some(([ability, value]) =>
        abilityHurts(ability, value, spell?.power)
      );
    });
    if (!hurts) return;
    const found = this.sources.hazardAt(here);
    if (found === null) return;
    const atLevel = hazardFor(found.hazard, { level: state.progress.level });
    for (const id of hazardStoppers(atLevel, 'wards')) this.until.delete(id);
    this.keep(here, state, 'combat');
  }

  /** Whether this module's own clock says the spell is still up. */
  private upByClock(spell: number, now: number): boolean {
    const lapses = this.until.get(spell);
    return lapses !== undefined && lapses > now;
  }

  /**
   * What the room wants of the pack now: the ward to use and the carried item
   * that casts it, the wards alone where nothing carried casts one, or null
   * where nothing is wanted or a use was asked for inside the retry floor.
   */
  private choose(
    room: RoomId,
    state: CharacterState
  ): { cast: WorldSpell; spells: number[]; ward?: number; carried?: string } | null {
    // An unlisted pack is not an empty one: nothing is used off a listing
    // nobody has read, and nothing is refused on its account either.
    if (state.inventory.listedAt === null) return null;
    const found = this.sources.hazardAt(room);
    if (found === null) return null;
    const { spell: cast } = found;
    // Only a ward that takes something off at this character's level is worth a use.
    const hazard = hazardFor(found.hazard, { level: state.progress.level });
    const spells = hazardStoppers(hazard, 'wards');
    if (spells.length === 0) return null;
    // Carrying what stops it outright — the wristband — wants no ward at all.
    if (hazardAvoided(hazard, state.inventory.rows)) return null;
    const now = this.now();
    const stated = this.sources.spellsUp(state);
    if (spells.some((id) => stated.includes(id) || this.upByClock(id, now))) return null;

    for (const id of spells) {
      for (const item of this.sources.itemsCasting(id)) {
        const carried = state.inventory.items.find((each) =>
          nameAnswersTo(bareName(each.name), bareName(item.name))
        );
        if (carried === undefined) continue;
        /*
         * The same retry floor a blessing's own recast uses. A `use` the
         * server refused, or answered with a sentence this client does not
         * read, must not go out again on every status line — and one that
         * took has the clock below to say so.
         */
        const asked = this.askedAt.get(id) ?? 0;
        if (now - asked < tuning().spells.blessRetryMs) return null;
        return { cast, spells, ward: id, carried: bareName(carried.name) };
      }
    }
    return { cast, spells };
  }

  /** Uses what `choose` names, in `priority`'s band. Whether a use was queued. */
  private keep(room: RoomId, state: CharacterState, priority: Priority): boolean {
    if (!this.enabled) return false;
    const chosen = this.choose(room, state);
    if (chosen === null) return false;
    const { cast, spells, ward: id, carried: name } = chosen;
    if (!this.using()) {
      // The way was planned counting the item as the player's to use (`RouteHazard.wardHeld`).
      if (name === undefined || this.saidUnused.has(cast.id)) return false;
      this.saidUnused.add(cast.id);
      this.events.notice?.(
        t('automation.wards.notUsed', { item: name, hazard: cast.name }),
        'ward-use'
      );
      return false;
    }
    if (id !== undefined && name !== undefined) {
      const now = this.now();
      this.askedAt.set(id, now);
      const ward = this.sources.spellById(id);
      const lasts = ward?.duration;
      const queued = this.queue.enqueue({
        // The item's own name as the pack listed it: `use` reads everything
        // before the last word as the item, so nothing is appended.
        command: `use ${name}`,
        priority,
        coalesceKey: `ward:${id}`,
        decision: 'ward-use',
        expiresAt: now + tuning().spells.buffExpiresMs,
        reason: t('automation.wards.reason', {
          item: name,
          spell: ward?.name ?? String(id),
          hazard: cast.name
        }),
        onSent: () => {
          if (lasts !== undefined && lasts > 0) {
            this.until.set(id, this.now() + effectSeconds(lasts, this.sources.realmSpeed()) * 1000);
          }
        }
      });
      this.events.notice?.(
        t('automation.wards.using', {
          item: name,
          spell: ward?.name ?? String(id),
          hazard: cast.name
        }),
        'ward-use'
      );
      return queued;
    }
    // Nothing carried casts any of them: said once per hazard, because the
    // plan's supply row is the answer and this cannot buy one.
    if (this.saidNothing.has(cast.id)) return false;
    this.saidNothing.add(cast.id);
    this.events.notice?.(
      t('automation.wards.nothingCarried', {
        hazard: cast.name,
        spells: spells.map((id) => this.sources.spellById(id)?.name ?? String(id)).join(', ')
      }),
      'ward-use'
    );
    return false;
  }
}
