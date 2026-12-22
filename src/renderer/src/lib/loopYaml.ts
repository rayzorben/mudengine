/*
 * The loop builder's YAML view (issue 11): the loop as the text of its file,
 * read back through `readLoop` with every problem placed where it is, and
 * what may be typed at the caret. The editor itself is
 * `components/LoopYamlEditor.tsx`; this is the part a test can hold.
 */
import { isMap, isSeq, parseDocument, stringify, type Node } from 'yaml';

import { t } from './i18n';
import { LOOP_LIMITS } from '@shared/drafts';
import { LOOP_KEYS, loopRecord, readLoop, REST_HERE, STOP_KEYS, type Loop } from '@shared/loops';
import type {
  LoopProblem,
  LoopProblemCode,
  ProblemPath,
  ProblemSeverity
} from '@shared/loopProblems';

/** The loop as its file states it, the room first in each stop so a stop reads by where it is. */
export function loopYaml(loop: Loop): string {
  const record = loopRecord(loop);
  const stops = (record['stops'] as unknown[]).map((stop) => {
    if (typeof stop === 'string') return stop;
    const { room, ...rest } = stop as Record<string, unknown>;
    return { room, ...rest };
  });
  return stringify({ ...record, stops }, { lineWidth: 0 });
}

/**
 * Whether the text's loop is another loop than the one the builder holds, compared
 * as written: the reader fills a category the builder never states. The text the
 * builder wrote says the loop it holds, and drawing it back replaced the clicks with
 * the planner's stops (Soul, 2026-12-22).
 */
export function saysAnotherLoop(read: Loop, held: Loop | null): boolean {
  return held === null || loopYaml(read) !== loopYaml(held);
}

export interface YamlProblem {
  from: number;
  to: number;
  severity: ProblemSeverity;
  message: string;
  /** A replacement for the text at `from`..`to`, when the reader offered one. */
  fix?: string;
}

/** The text read: the loop when it reads cleanly enough to draw, and every problem by place. */
export function readLoopYaml(text: string): { loop: Loop | null; problems: YamlProblem[] } {
  const document = parseDocument(text, { prettyErrors: false });
  const syntax = document.errors.map((error): YamlProblem => ({
    from: error.pos[0],
    to: Math.max(error.pos[1], error.pos[0] + 1),
    severity: 'error',
    message: t('cards.builder.yaml.syntax', { reason: error.message.split('\n')[0] ?? '' })
  }));
  if (syntax.length > 0) return { loop: null, problems: syntax };
  const { loop, problems } = readLoop(document.toJS(), LOOP_LIMITS);
  return {
    loop: problems.some((problem) => problem.severity === 'error') ? null : loop,
    problems: problems.map((problem) => placed(document.contents, text, problem))
  };
}

function placed(root: unknown, text: string, problem: LoopProblem): YamlProblem {
  const [from, to] = rangeOf(root, problem.path) ?? [0, Math.min(text.length, 1)];
  return {
    from,
    to: Math.max(to, from + 1),
    severity: problem.severity,
    message: problemText(problem),
    ...(problem.fix === undefined ? {} : { fix: problem.fix })
  };
}

/** Where the node at `path` sits, or the nearest one above it that the file has. */
function rangeOf(root: unknown, path: ProblemPath): [number, number] | null {
  let node: unknown = root;
  let found: [number, number] | null = spanOf(root);
  for (const step of path) {
    let next: unknown;
    if (isMap(node)) {
      const pair = node.items.find(
        (item) => (item.key as { value?: unknown } | null)?.value === step
      );
      next = pair?.value ?? pair?.key;
    } else if (isSeq(node) && typeof step === 'number') {
      next = node.items[step];
    }
    const span = spanOf(next);
    if (span === null) break;
    node = next;
    found = span;
  }
  return found;
}

function spanOf(node: unknown): [number, number] | null {
  const range = (node as Node | null | undefined)?.range;
  return range === undefined || range === null ? null : [range[0], range[1]];
}

/* Literal calls, which is what the i18n coverage test reads. */
const PROBLEM_TEXT: Record<LoopProblemCode, (detail: Record<string, string | number>) => string> = {
  notLoop: () => t('cards.builder.problem.notLoop'),
  name: () => t('cards.builder.problem.name'),
  stops: () => t('cards.builder.problem.stops'),
  unknownKey: (d) => t('cards.builder.problem.unknownKey', d),
  boolean: (d) => t('cards.builder.problem.boolean', d),
  text: (d) => t('cards.builder.problem.text', d),
  stopShape: () => t('cards.builder.problem.stopShape'),
  room: () => t('cards.builder.problem.room'),
  linger: (d) => t('cards.builder.problem.linger', d),
  every: () => t('cards.builder.problem.every'),
  stay: () => t('cards.builder.problem.stay'),
  stayNoClock: () => t('cards.builder.problem.stayNoClock'),
  rest: () => t('cards.builder.problem.rest'),
  attack: () => t('cards.builder.problem.attack'),
  restatesDefault: (d) => t('cards.builder.problem.restatesDefault', d),
  stopBefore: () => t('cards.builder.problem.stopBefore'),
  stash: () => t('cards.builder.problem.stash'),
  stashEmpty: () => t('cards.builder.problem.stashEmpty'),
  stashNothing: () => t('cards.builder.problem.stashNothing'),
  stashLair: () => t('cards.builder.problem.stashLair'),
  commands: () => t('cards.builder.problem.commands'),
  commandMoves: (d) => t('cards.builder.problem.commandMoves', d),
  avoid: () => t('cards.builder.problem.avoid'),
  avoidStop: (d) => t('cards.builder.problem.avoidStop', d),
  throughStop: (d) => t('cards.builder.problem.throughStop', d),
  avoidWalked: () => t('cards.builder.problem.avoidWalked'),
  arriveAfter: () => t('cards.builder.problem.arriveAfter'),
  passThrough: () => t('cards.builder.problem.passThrough'),
  passBelow: () => t('cards.builder.problem.passBelow'),
  supplies: () => t('cards.builder.problem.supplies'),
  sameRoom: (d) => t('cards.builder.problem.sameRoom', d),
  roomSeveral: () => t('cards.builder.problem.roomSeveral'),
  roomNone: () => t('cards.builder.problem.roomNone'),
  itemNone: () => t('cards.builder.problem.itemNone')
};

export function problemText(problem: LoopProblem): string {
  return PROBLEM_TEXT[problem.code]({ ...problem.detail });
}

/* What each key does, shown beside it as it is offered. */
const KEY_INFO: Record<(typeof LOOP_KEYS)[number] | (typeof STOP_KEYS)[number], () => string> = {
  name: () => t('cards.builder.yaml.key.name'),
  category: () => t('cards.builder.yaml.key.category'),
  pathFile: () => t('cards.builder.yaml.key.pathFile'),
  bounce: () => t('cards.builder.yaml.key.bounce'),
  prefer: () => t('cards.builder.yaml.key.prefer'),
  stops: () => t('cards.builder.yaml.key.stops'),
  avoid: () => t('cards.builder.yaml.key.avoid'),
  arriveAfter: () => t('cards.builder.yaml.key.arriveAfter'),
  passThrough: () => t('cards.builder.yaml.key.passThrough'),
  passBelow: () => t('cards.builder.yaml.key.passBelow'),
  runToBosses: () => t('cards.builder.yaml.key.runToBosses'),
  byRefill: () => t('cards.builder.yaml.key.byRefill'),
  supplies: () => t('cards.builder.yaml.key.supplies'),
  room: () => t('cards.builder.yaml.key.room'),
  linger: () => t('cards.builder.yaml.key.linger'),
  every: () => t('cards.builder.yaml.key.every'),
  stay: () => t('cards.builder.yaml.key.stay'),
  rest: () => t('cards.builder.flags.restFullTitle'),
  stash: () => t('cards.builder.flags.stashTitle'),
  attack: () => t('cards.builder.flags.noAttackTitle'),
  stopBefore: () => t('cards.builder.flags.stopBeforeTitle'),
  commands: () => t('cards.builder.commandsTitle')
};

/* The values a key takes that are worth offering. */
const KEY_VALUES: Partial<Record<string, readonly string[]>> = {
  rest: REST_HERE,
  attack: ['false'],
  stopBefore: ['true'],
  stay: ['true'],
  bounce: ['true'],
  prefer: ['true'],
  byRefill: ['true'],
  stash: ['true']
};

export interface YamlOffer {
  label: string;
  /** The text put in; the label when absent. */
  apply?: string;
  info?: string;
  kind: 'key' | 'value';
}

/**
 * What may be typed at `at`: a key at the start of a line or inside a stop's
 * `{ }`, a value after a key's colon, rooms after `room:` or in a list under
 * `avoid:`, items in a stop's `stash: [ ]`. Null where nothing is offered.
 */
export function offersAt(
  text: string,
  at: number,
  known: { rooms: readonly string[]; items: readonly string[] }
): { from: number; offers: YamlOffer[] } | null {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const before = text.slice(lineStart, at);
  const keyOf = (scope: 'loop' | 'stop', from: number): { from: number; offers: YamlOffer[] } => ({
    from,
    offers: (scope === 'loop' ? LOOP_KEYS : STOP_KEYS)
      .filter((key) => key !== 'category')
      .map((key) => ({ label: key, apply: `${key}: `, info: KEY_INFO[key](), kind: 'key' }))
  });

  // Inside a stash list: items.
  const stashList = /stash:\s*\[([^\]]*?)([^,[\]]*)$/.exec(before);
  if (stashList !== null) {
    return {
      from: at - (stashList[2] ?? '').trimStart().length,
      offers: known.items.map((item) => ({ label: item, kind: 'value' }))
    };
  }
  // A value after `key:`, in a block or in a flow map.
  const value = /(?:^|[{,]\s*|^\s*-\s+|^\s+)([A-Za-z]+):\s*['"]?([^,{}'"]*)$/.exec(before);
  if (value !== null) {
    const key = value[1] ?? '';
    const typed = value[2] ?? '';
    const from = at - typed.length;
    if (key === 'room') return { from, offers: rooms(known.rooms) };
    const values = KEY_VALUES[key];
    return values === undefined
      ? null
      : { from, offers: values.map((label) => ({ label, kind: 'value' })) };
  }
  // A room in a list under `stops:`, `avoid:` or `passThrough:`, written bare.
  const listed = /^\s*-\s+['"]?([^:{}'"]*)$/.exec(before);
  if (listed !== null && /^\s+-/.test(before)) {
    const typed = listed[1] ?? '';
    const parent = parentKey(text, lineStart);
    if (parent === 'avoid' || parent === 'passThrough' || parent === 'stops') {
      return { from: at - typed.length, offers: rooms(known.rooms) };
    }
  }
  // A key: in a flow map, or at a line's start.
  const flowKey = /[{,]\s*([A-Za-z]*)$/.exec(before);
  if (flowKey !== null) return keyOf('stop', at - (flowKey[1] ?? '').length);
  const blockKey = /^(\s*)(-\s+)?([A-Za-z]*)$/.exec(before);
  if (blockKey !== null) {
    const indent = (blockKey[1] ?? '').length;
    return keyOf(
      indent === 0 && blockKey[2] === undefined ? 'loop' : 'stop',
      at - (blockKey[3] ?? '').length
    );
  }
  return null;
}

function rooms(names: readonly string[]): YamlOffer[] {
  return names.map((name) => ({
    label: name,
    apply: `'${name.replace(/'/g, "''")}'`,
    kind: 'value'
  }));
}

/** The top-level key a list item at `lineStart` sits under. */
function parentKey(text: string, lineStart: number): string | null {
  const above = text.slice(0, lineStart).split('\n').reverse();
  for (const line of above) {
    const top = /^([A-Za-z]+):/.exec(line);
    if (top !== null) return top[1] ?? null;
  }
  return null;
}
