/**
 * A room command as the ways it opens (`WorldGraph.linkPortals`): one portal
 * to the room every try lands in, or one per chance landing, each carrying
 * the tries it is expected to take, a ship's passage's wait, and what a try can break
 * or passing takes (format 73). The command's own conditions and a roll
 * line's are one list, judged as any exit's are (`exitGates`). A room's own
 * spell is a way too (format 77), waited out standing in the room.
 */
import { tuning } from '../../app/tuning';
import {
  roomId,
  type CommandDraw,
  type CommandLanding,
  type Landing,
  type Requirement,
  type RoomCommand,
  type RoomId,
  type WorldRoom,
  type WorldSpell
} from '../../../shared/world';
import { hurts } from './stoppers';

export interface CommandWay {
  to: RoomId;
  requirement: Requirement;
}

/** What saying a command casts on the way to a room: a passage, a one-off hit (`WorldGraph.castWay`). */
export type CastWay = Pick<Requirement, 'corridor' | 'hit'>;

/** The realm's spells, for what a room's own does. */
interface SpellRealm {
  spellById(id: number): Pick<WorldSpell, 'hazard'> | null;
}

export function commandWays(command: RoomCommand, cast: (to: RoomId) => CastWay): CommandWay[] {
  const phrase = command.say[0]?.trim();
  if (!phrase) return [];
  const way = (
    to: RoomId,
    landing?: Pick<CommandLanding, 'chance' | 'draw' | 'gates' | 'waits'>,
    drawn?: Landing
  ): CommandWay => {
    const gates = [...(command.gates ?? []), ...(landing?.gates ?? [])];
    const tries = landing === undefined ? 1 : 1 / (landing.draw ?? landing.chance);
    // A `Text:` exit in everything but the table it came from: a different command.
    const requirement: Requirement = {
      kind: 'text',
      raw: phrase,
      commands: [...command.say],
      ...(gates.length === 0 ? {} : { gates }),
      ...cast(to),
      ...(tries > 1 ? { tries } : {}),
      ...(landing?.waits === undefined ? {} : { waits: landing.waits }),
      ...(command.breaks === undefined ? {} : { breaks: command.breaks }),
      ...(command.takes === undefined ? {} : { takes: command.takes }),
      ...(command.asks === undefined ? {} : { asks: command.asks }),
      // A draw is planned to, never through, as a scatter exit is (`Router.scatterCosts`).
      ...(drawn === undefined ? {} : { spellEffect: 'scatters' as const, landing: drawn })
    };
    return { to, requirement };
  };
  if (command.to !== undefined) return [way(command.to)];
  return [
    ...(command.landings ?? []).map((landing) => way(landing.to, landing)),
    ...(command.draws ?? []).map((draw) =>
      way(roomId(draw.landing.map, draw.landing.low), draw, draw.landing)
    )
  ];
}

/**
 * A room's own spell as the ways it opens (format 77): one portal per landing
 * or draw, waited out where the character stands (`room-spell`) for the
 * ticks it is expected to take, behind its line's gates. A way slower than
 * `world.spellWayTicks` is a hazard nobody waits for, and opens nothing. Nor
 * does a spell that wounds, or a landing an item in the pack stops: the ice
 * cavern's drop (spell 1144) takes 55 from whoever has no rope and grapple,
 * and Rayzor, carrying one, stood waiting for a fall that never came
 * (2026-12-24). Read off the whole spell, so the White Forest (1079), which
 * burns the good and only moves the neutral, opens none either.
 */
export function spellWays(room: WorldRoom, realm: SpellRealm): CommandWay[] {
  const ways = room.spellWays;
  if (ways === undefined || room.spell === undefined) return [];
  const hazard = realm.spellById(room.spell)?.hazard;
  if (hazard !== undefined && hurts(hazard)) return [];
  const here = roomId(room.map, room.room);
  const most = tuning().world.spellWayTicks;
  const way = (
    to: RoomId,
    landing: Pick<CommandLanding, 'chance' | 'draw' | 'gates'>,
    drawn?: CommandDraw['landing']
  ): CommandWay[] => {
    const ticks = Math.ceil(1 / (landing.draw ?? landing.chance));
    if (ticks > most || landing.gates?.some((gate) => gate.kind === 'lack') === true) return [];
    const requirement: Requirement = {
      kind: 'room-spell',
      raw: `Spell: ${room.spell}`,
      waits: { in: [here], ticks },
      ...(landing.gates === undefined ? {} : { gates: landing.gates }),
      ...(drawn === undefined ? {} : { spellEffect: 'scatters' as const, landing: drawn })
    };
    return [{ to, requirement }];
  };
  return [
    ...(ways.landings ?? []).flatMap((landing) => way(landing.to, landing)),
    ...(ways.draws ?? []).flatMap((draw) =>
      way(roomId(draw.landing.map, draw.landing.low), draw, draw.landing)
    )
  ];
}

/** Every way a room's commands and its own spell open (`WorldGraph.linkPortals`). */
export function roomWays(
  room: WorldRoom,
  realm: SpellRealm,
  cast: (command: RoomCommand, to: RoomId) => CastWay
): CommandWay[] {
  return [
    ...(room.commands ?? []).flatMap((command) => commandWays(command, (to) => cast(command, to))),
    ...spellWays(room, realm)
  ];
}
