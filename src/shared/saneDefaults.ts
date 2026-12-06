/**
 * Sane defaults: the shipped tree of settings a character starts from, by
 * race, class and level (`resources/config/sane-defaults.yaml`).
 *
 * A node says who it is for and the settings it gives. For one character the
 * matching nodes apply in a fixed order, later winning: everyone, race, class,
 * race and class together; inside each, the higher level. Where a node sits in
 * the file decides nothing, so two nodes that could both be last are a fault.
 * Pure: the file is read in main, the result is written by `SettingsEditor`.
 */
import type { AutomationConfig } from './config';
import { unknownWrites, type LayerWrite } from './extensions';
import { isRecord, sameJson, valueAt } from './values';

/**
 * A character file's `saneDefaults: pending`: written when the character is
 * made, read as `Profile.awaitsSaneDefaults`, taken out by the first write.
 */
export const SANE_DEFAULTS_KEY = 'saneDefaults';
export const SANE_DEFAULTS_PENDING = 'pending';

/** One node of the tree, with its `when` spelled out. */
export interface SaneNode {
  /** Lower-cased, as `resolve` compares; empty is every race. */
  races: readonly string[];
  /** Lower-cased; empty is every class. */
  classes: readonly string[];
  /** From this level up; 0 is any level. */
  level: number;
  writes: readonly LayerWrite[];
}

/** The tree as read, or what is wrong with it: a tree with a fault gives nobody anything. */
export type SaneDefaults =
  { ok: true; nodes: readonly SaneNode[] } | { ok: false; faults: string[] };

/** Who the defaults are resolved for. Each is null until the stat sheet has said it. */
export interface SaneSubject {
  race: string | null;
  className: string | null;
  level: number | null;
}

/** One setting the defaults would change: the value in force and the one proposed. */
export interface SaneChange {
  /** Under `automation`, dotted as the options file nests it: `health.restBelow`. */
  path: string;
  now: unknown;
  proposed: unknown;
}

/**
 * What Compare Recommended Settings has to show for one character: who the tree was
 * resolved for and each setting it would change, or why it has nothing. `sheet`
 * is a race, class or level not read yet; `tree` is a shipped file that would
 * not load; `file` is a character with no file to write to.
 */
export type SaneOffer =
  | ({ known: true; changes: SaneChange[] } & KnownSubject)
  | { known: false; why: 'sheet' | 'tree' | 'file' };

const lower = (name: string): string => name.trim().toLowerCase();

/** The write for one setting, by its path. */
const writeAt = (writes: readonly LayerWrite[], path: readonly string[]): LayerWrite | undefined =>
  writes.find(([at]) => at.join('.') === path.join('.'));

/** The paths a window sent to keep: a list of names and nothing else, or null. */
export function asSanePaths(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((path) => typeof path === 'string')
    ? (value as string[])
    : null;
}

function namesOf(value: unknown): string[] | null {
  if (value === undefined) return [];
  const list = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(list) || list.some((n) => typeof n !== 'string' || n.trim() === ''))
    return null;
  return (list as string[]).map(lower);
}

/** Everyone 0, a race 1, a class 2, a race and a class 3: the order nodes apply in. */
const rankOf = (node: SaneNode): number =>
  (node.classes.length > 0 ? 2 : 0) + (node.races.length > 0 ? 1 : 0);

const meet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === 0 || b.length === 0 || a.some((n) => b.includes(n));

/** A value of the kind the setting already holds: a setting's kind is the client's, never the tree's. */
export function sameKind(shipped: unknown, value: unknown): boolean {
  if (Array.isArray(shipped))
    return Array.isArray(value) && value.every((v) => typeof v === 'string');
  return typeof shipped === typeof value && !Array.isArray(value) && value !== null;
}

function nodeOf(
  raw: unknown,
  at: number,
  shipped: AutomationConfig,
  faults: string[]
): SaneNode | null {
  const where = `node ${at + 1}`;
  if (!isRecord(raw) || !isRecord(raw['set'])) {
    faults.push(`${where} has no "set"`);
    return null;
  }
  const when = raw['when'] ?? {};
  if (!isRecord(when)) {
    faults.push(`${where}: "when" is not a map`);
    return null;
  }
  const races = namesOf(when['race']);
  const classes = namesOf(when['class']);
  const level = when['level'] ?? 0;
  if (races === null || classes === null) faults.push(`${where}: a race or class is not a name`);
  if (typeof level !== 'number' || !Number.isInteger(level) || level < 0)
    faults.push(`${where}: "level" is not a whole number`);
  const writes: LayerWrite[] = Object.entries(raw['set']).map(([path, value]) => [
    path.split('.'),
    value
  ]);
  for (const [path] of unknownWrites(shipped, writes))
    faults.push(`${where}: ${path.join('.')} is not a setting`);
  for (const [path, value] of writes) {
    const held = valueAt(shipped, path);
    if (held !== undefined && !sameKind(held, value))
      faults.push(`${where}: ${path.join('.')} is not the kind of value the setting holds`);
  }
  if (races === null || classes === null || typeof level !== 'number') return null;
  return { races, classes, level, writes };
}

/** Two nodes that would both be last for somebody, on one setting, with different values. */
function tiesIn(nodes: readonly SaneNode[]): string[] {
  const faults: string[] = [];
  nodes.forEach((a, i) => {
    for (let j = 0; j < i; j++) {
      const b = nodes[j]!;
      if (rankOf(a) !== rankOf(b) || a.level !== b.level) continue;
      if (!meet(a.races, b.races) || !meet(a.classes, b.classes)) continue;
      for (const [path, value] of a.writes) {
        const other = writeAt(b.writes, path);
        if (other !== undefined && !sameJson(other[1], value))
          faults.push(
            `nodes ${j + 1} and ${i + 1} both set ${path.join('.')} for the same character`
          );
      }
    }
  });
  return faults;
}

/**
 * The tree from the parsed file, checked against the settings the client has
 * (`shipped` is `DEFAULT_CONFIG.automation`), or every fault found in it.
 */
export function asSaneDefaults(raw: unknown, shipped: AutomationConfig): SaneDefaults {
  if (!Array.isArray(raw)) return { ok: false, faults: ['the file is not a list of nodes'] };
  const faults: string[] = [];
  const nodes = raw
    .map((node, at) => nodeOf(node, at, shipped, faults))
    .filter((node): node is SaneNode => node !== null);
  faults.push(...tiesIn(nodes));
  return faults.length > 0 ? { ok: false, faults } : { ok: true, nodes };
}

/** A subject whose stat sheet has been read, named as the realm prints it. */
export interface KnownSubject {
  race: string;
  className: string;
  level: number;
}

/** The subject with nothing unknown, or null: an unread sheet is given no defaults. */
export function knownSubject(who: SaneSubject): KnownSubject | null {
  if (who.race === null || who.className === null || who.level === null) return null;
  return { race: who.race, className: who.className, level: who.level };
}

/**
 * The settings the tree gives this character, one write a setting, or null
 * while its race, class or level is unknown.
 */
export function saneWrites(nodes: readonly SaneNode[], who: SaneSubject): LayerWrite[] | null {
  const subject = knownSubject(who);
  if (subject === null) return null;
  const race = lower(subject.race);
  const className = lower(subject.className);
  const hits = nodes
    .map((node, at) => ({ node, at }))
    .filter(
      ({ node }) =>
        (node.races.length === 0 || node.races.includes(race)) &&
        (node.classes.length === 0 || node.classes.includes(className)) &&
        subject.level >= node.level
    )
    .sort((a, b) => rankOf(a.node) - rankOf(b.node) || a.node.level - b.node.level || a.at - b.at);
  const out = new Map<string, LayerWrite>();
  for (const { node } of hits) for (const write of node.writes) out.set(write[0].join('.'), write);
  return [...out.values()];
}

/** The writes that would change something: each with the value in force beside it. */
export function saneChanges(config: AutomationConfig, writes: readonly LayerWrite[]): SaneChange[] {
  return writes
    .map(([path, proposed]) => ({ path: path.join('.'), now: valueAt(config, path), proposed }))
    .filter((change) => !sameJson(change.now, change.proposed));
}

/**
 * What reaching `level` from `from` changes in the tree's answer: the writes
 * at the new level that differ from the old level's. Empty when the level
 * brings nothing new, or the character is not known well enough to say.
 */
export function saneWritesGained(
  nodes: readonly SaneNode[],
  who: SaneSubject,
  from: number
): LayerWrite[] {
  const after = saneWrites(nodes, who);
  const before = saneWrites(nodes, { ...who, level: from });
  if (after === null || before === null) return [];
  return after.filter(([path, value]) => !sameJson(writeAt(before, path)?.[1], value));
}

/** The writes a list of dotted paths names, in the tree's order: what a window chose to keep. */
export function chosenWrites(
  writes: readonly LayerWrite[],
  paths: readonly string[]
): LayerWrite[] {
  return writes.filter(([path]) => paths.includes(path.join('.')));
}
