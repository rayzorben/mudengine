/**
 * Helpers for the AutoCombat tests.
 */
import { afterEach, beforeEach, vi } from 'vitest';
import { AutoCombat, type AutoCombatEvents, type OpeningGuard } from '../AutoCombat';
import type { EngageDecision } from '../../../shared/automation';
import type { DecisionKind } from '../../../shared/decisionSettings';
import { CommandQueue } from '../CommandQueue';
import {
  DEFAULT_CONFIG,
  type AutomationConfig,
  type CombatConfig,
  type SpellsConfig
} from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  type Adventurer,
  type CharacterState,
  type RoomOccupant
} from '../../../shared/character';
import { classifyOccupant, type AlignmentCost, type MobDisposition } from '../../../shared/mobs';
import type { Block } from '../../../shared/blocks';
import type { MobEntity } from '../../../shared/entities';
import type { RealmFamily } from '../../../shared/realm';
import type { MobAttack } from '../../../shared/world';
import type { AttackSpellLore } from '../../../shared/lore';
import type { ProwessClass } from '../../../shared/prowess';

export const PLAYED = (): string => 'orohost:2427';

export const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  // No pacing in the way: these tests are about what is *proposed*, and the
  // queue's own pacing has its own tests.
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

export const combat = (over: Partial<CombatConfig> = {}): CombatConfig => ({
  ...DEFAULT_CONFIG.automation.combat,
  ...over
});

/** One monster the realm data can place. */
export function mob(
  name: string,
  disposition: MobDisposition,
  over: { uncertain?: boolean; costly?: AlignmentCost } = {}
): RoomOccupant {
  return classifyOccupant(name, {
    players: new Set<string>(),
    mob: () => ({
      disposition,
      uncertain: over.uncertain ?? false,
      costly: over.costly ?? 'never'
    })
  });
}

/** One blow a monster can land: a full-chance slot, a round's energy. */
export const bite = (min: number, max: number, accuracy = 45): MobAttack => ({
  kind: 'melee',
  chance: 1,
  accuracy,
  min,
  max,
  energy: 1000
});

/** One hostile monster the realm can weigh: placed, with a fighting profile. */
export function fighter(
  name: string,
  hp: number,
  attacks: MobAttack[],
  over: Partial<MobEntity> = {}
): RoomOccupant {
  const entity: MobEntity = {
    name,
    rawName: name,
    source: 'hybrid',
    charmed: false,
    disposition: 'hostile',
    uncertain: false,
    costly: 'never',
    hp,
    profiles: [{ attacks, casts: [] }],
    ...over
  };
  return { ...mob(name, 'hostile'), mob: entity };
}

/** One occupant nothing can place beyond what the name looks like. */
export function unplaced(name: string): RoomOccupant {
  return classifyOccupant(name, { players: new Set<string>(), mob: () => undefined });
}

export function player(name: string): RoomOccupant {
  return classifyOccupant(name, {
    players: new Set([name.toLowerCase()]),
    mob: () => undefined
  });
}

export const who = (name: string, alignment: Adventurer['alignment']): Adventurer => ({
  name,
  alignment,
  title: null,
  flags: null,
  gang: null,
  provisional: false
});

/** A character standing in a room, in the realm. */
export function state(over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Vaelor',
    ...over,
    room: { ...base.room, name: 'A Road', ...(over.room ?? {}) }
  };
}

export function block(type: string, groups: Record<string, string> = {}): Block {
  return { seq: 1, at: 0, type, domain: 'combat', groups, text: '', confidence: 1 } as Block;
}

export let sent: string[];
/** The decision each sent command carries (todo 119). */
export let kinds: Array<DecisionKind | undefined>;
export let notices: string[];
/** The decision each notice carries, by its sentence. */
export let noticeKinds: Map<string, DecisionKind | undefined>;
export let decisions: EngageDecision[];
export let queue: CommandQueue;
/** On the ground, as `Grounded.down` answers it (todo 760). */
export let down: boolean;
/** The realm's speed (`RealmSpeed`). */
export let speed: number;

export function make(
  config: CombatConfig,
  enabled = true,
  spells?: SpellsConfig,
  realmClass?: () => ProwessClass & { family: RealmFamily | null },
  /** Whether the class can get into the shadows; undefined is unknown (todo 28). */
  canHide?: () => boolean | null,
  /** What the realm's wire taught about its attack spells (todo 820). */
  spellLore?: AttackSpellLore,
  /** What opening a fight is weighed against (`OpeningGuard`). */
  guard?: OpeningGuard,
  /** Further events, such as the weapon reach (todo 46). */
  extra: Partial<AutoCombatEvents> = {}
): AutoCombat {
  return new AutoCombat(
    config,
    enabled,
    queue,
    {
      notice: (m, kind) => {
        notices.push(m);
        noticeKinds.set(m, kind);
      },
      decided: (decision) => decisions.push(decision),
      ...(canHide === undefined ? {} : { canHide }),
      onTheGround: () => down,
      realmSpeed: () => speed,
      combatOn: () => true,
      moveOnly: () => false,
      weaponAwaited: () => null,
      owedBack: () => null,
      underway: () => false,
      ...extra
    },
    spells ?? DEFAULT_CONFIG.automation.spells,
    undefined,
    realmClass,
    spellLore,
    undefined,
    guard ?? null
  );
}

/** Built with the session's auto-combat switch answering `on` (`SessionSwitches`). */
export function switched(config: CombatConfig, on: () => boolean): AutoCombat {
  return make(config, true, undefined, undefined, undefined, undefined, undefined, {
    combatOn: on
  });
}

/** Built with a route or a loop under way, where Max and Min Monsters in Room count (issue 31). */
export function walking(
  config: CombatConfig,
  underway: () => boolean = () => true,
  spells?: SpellsConfig
): AutoCombat {
  return make(config, true, spells, undefined, undefined, undefined, undefined, { underway });
}

/** Built with auto-combat switched off for the session. */
export const switchedOff = (config: CombatConfig): AutoCombat => switched(config, () => false);

/** The refusals, as `target — reason` so a test reads like the card does. */
export function refusals(): string[] {
  return decisions
    .filter((decision) => !decision.acted)
    .map((decision) => `${decision.target} — ${decision.refused ?? ''}`);
}

/** Runs the queue's pacing forward so whatever was proposed reaches `sent`. */
export function drain(): void {
  vi.advanceTimersByTime(500);
}

/** The hooks every AutoCombat test file runs under. */
export function useAutoCombatHarness(): void {
  beforeEach(() => {
    vi.useFakeTimers();
    down = false;
    speed = 1;
    sent = [];
    kinds = [];
    notices = [];
    noticeKinds = new Map();
    decisions = [];
    queue = new CommandQueue(automation, {
      send: (command, intent) => {
        sent.push(command);
        kinds.push(intent.decision);
      }
    });
  });
  afterEach(() => {
    queue.dispose();
    vi.useRealTimers();
  });
}

/** Replaces `down` for the rest of a test; a test file cannot assign an import. */
export function setDown(value: typeof down): void {
  down = value;
}

/** Replaces `sent` for the rest of a test; a test file cannot assign an import. */
export function setSent(value: typeof sent): void {
  sent = value;
}

/** Replaces `notices` for the rest of a test; a test file cannot assign an import. */
export function setNotices(value: typeof notices): void {
  notices = value;
}

/** Replaces `queue` for the rest of a test; a test file cannot assign an import. */
export function setQueue(value: typeof queue): void {
  queue = value;
}

/** Replaces `speed` for the rest of a test; a test file cannot assign an import. */
export function setSpeed(value: typeof speed): void {
  speed = value;
}
