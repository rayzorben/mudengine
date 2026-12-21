/*
 * One of this client's own loop files (`name:` and `stops:`, as the loop
 * builder saves them) read for the builder's import, beside MegaMUD's path
 * files (`megamudImport.ts`). The stops come back as picks to draw, with the
 * wait, regen and stay each one states, so a loop handed from one player to
 * another keeps its clocks. Nothing is written.
 */
import { parse } from 'yaml';

import {
  asLoops,
  readStop,
  type Loop,
  type MegamudPath,
  type StopTimings
} from '../../shared/loops';
import { roomId, type RoomId } from '../../shared/world';
import { readMegamudPath } from './megamudImport';
import type { RoomIndex } from './RoomIndex';
import type { Traveller, WorldGraph } from './WorldGraph';

/** Whether a chosen file is a loop file of this client's, by its name. */
export function isLoopFile(file: string): boolean {
  return /\.ya?ml$/i.test(file);
}

/** One file the builder's import was handed: a loop file by its name, else a MegaMUD path. */
export function readImportedLoop(
  world: WorldGraph,
  file: string,
  text: string,
  traveller: Traveller
): MegamudPath {
  return isLoopFile(file)
    ? readLoopFile(world, file, text)
    : readMegamudPath(world, file, text, traveller);
}

export function readLoopFile(
  world: Pick<RoomIndex, 'byId'>,
  file: string,
  text: string
): MegamudPath {
  let stated: unknown;
  try {
    stated = parse(text);
  } catch {
    // Not YAML at all is the same answer as YAML that states no loop.
    return { ok: false, file, reason: 'header' };
  }
  const loop = asLoops([stated])[0];
  if (loop === undefined) return { ok: false, file, reason: 'header' };
  return loopPath(world, file, loop);
}

/**
 * A loop already read, as picks for the builder to draw: an imported file's,
 * or one of the character's own opened to edit (`Invoke.openLoop`).
 */
export function loopPath(world: Pick<RoomIndex, 'byId'>, file: string, loop: Loop): MegamudPath {
  if (loop.stops.length < 2) return { ok: false, file, reason: 'tiny' };

  const picks: RoomId[] = [];
  const timing: StopTimings = {
    lingers: {},
    regens: {},
    stay: null,
    options: {},
    beside: {
      ...(loop.avoid === undefined ? {} : { avoid: loop.avoid }),
      ...(loop.pathFile === undefined ? {} : { pathFile: loop.pathFile }),
      ...(loop.arriveAfter === undefined ? {} : { arriveAfter: loop.arriveAfter }),
      ...(loop.passThrough === undefined ? {} : { passThrough: loop.passThrough }),
      ...(loop.passBelow === undefined ? {} : { passBelow: loop.passBelow }),
      ...(loop.runToBosses === true ? { runToBosses: true } : {}),
      ...(loop.byRefill === true ? { byRefill: true } : {}),
      ...(loop.supplies === undefined ? {} : { supplies: loop.supplies })
    }
  };
  for (const stop of loop.stops) {
    // A stop named without its `map/room` may be one of several rooms; the builder's own files always state it.
    const at = readStop(stop.room).at;
    const id = at === null ? null : roomId(at.map, at.room);
    if (id === null || world.byId(id) === undefined) return { ok: false, file, reason: 'start' };
    picks.push(id);
    if (stop.linger !== undefined) timing.lingers[id] = stop.linger;
    if (stop.every !== undefined) timing.regens[id] = stop.every;
    if (stop.stay) timing.stay = id;
    const { room: _room, linger: _linger, every: _every, stay: _stay, ...options } = stop;
    if (Object.keys(options).length > 0) timing.options[id] = options;
  }
  const closed = loop.bounce !== true;
  const first = picks[0];
  // A ring ends where it began; the builder draws that as a closing pick.
  if (closed && first !== undefined) picks.push(first);
  return { ok: true, file, name: loop.name, picks, closed, unread: 0, timing };
}
