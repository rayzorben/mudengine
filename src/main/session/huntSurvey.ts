/**
 * Where a character should hunt: every lair place and shelf loop the
 * simulator rated (`HuntRater`, the Hunting grounds card's own figures) that
 * the character can walk to, as the spots `AutoHunt` and an extension read.
 * What play taught is laid over the simulator's hour: the realm's speed, what
 * its kills pay, a party's shares, monsters left alone, and the rates
 * measured where the character hunted (`withMeasured`).
 * See `mudengine-world` › `parts/hunting.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { joinedMembers, standingOf, type CharacterState } from '../../shared/character';
import { expectedCopper } from '../../shared/coins';
import { ownPartOfRated } from '../../shared/company';
import type { AutomationConfig } from '../../shared/config';
import type { MobEntity } from '../../shared/entities';
import { index, type HuntData, type HuntLair } from '../../shared/huntData';
import {
  atSpeed,
  cashFloor,
  compareSpots,
  lapClock,
  NO_EXCLUSIONS,
  NO_FLOOR,
  orderRing,
  refillsOnEntry,
  respawnSeconds,
  withMeasured,
  type GatedGround,
  type HuntExclusions,
  type HuntingAdvice,
  type HuntingRoom,
  type HuntingSpot,
  type KillPay,
  type MeasuredRate,
  type SpotEstimate,
  type SpotMob,
  type SurveyAsk
} from '../../shared/hunting';
import type { HuntLairReason } from '../../shared/huntLair';
import type { HuntLoopResult, HuntPricedLair } from '../../shared/huntLoop';
import { lairKey, lapInReach, loopKey, REAL_SHARE } from '../../shared/huntSpots';
import type { KillExpLore } from '../../shared/lore';
import { weighRoom, type MenacePlayer } from '../../shared/menace';
import { fightable } from '../../shared/mobs';
import { huntableOf, standingKey } from '../../shared/mobRules';
import type { RealmFamily } from '../../shared/realm';
import { mobKey, roomAddress, type RoomId, type WorldRoom } from '../../shared/world';
import type { WorldGraph } from '../world/WorldGraph';
import { GROUNDS, type GroundWorld } from './huntGrounds';
import type { HuntRater, HuntRating, HuntUnrated } from './huntRater';

export type SurveyWorld = Pick<WorldGraph, 'byId' | 'size'> & GroundWorld;

/** What the survey reads of its session. */
export interface SurveyParts {
  readonly world: SurveyWorld | undefined;
  readonly rater: HuntRater;
  readonly kills: Pick<KillExpLore, 'killExpFor'>;
  config(): Pick<AutomationConfig, 'hunting' | 'combat'>;
  family(): RealmFamily | null;
  /** How many times faster than the server's own clocks the realm runs (`RealmSpeed`). */
  speed(): number;
  /** What hunting each spot paid this character (`Belongings.huntRates`). */
  rates(): ReadonlyMap<string, MeasuredRate>;
  /** What the realm's kills pay over the database, and how many ways one splits (`killExpScale`, `killShare`). */
  pay(state: CharacterState): KillPay;
  /** The rooms within `steps` of `from` for the character as it stands (`Navigation.withinNow`). */
  within(from: RoomId, steps: number, state?: CharacterState): ReadonlyMap<RoomId, number>;
  /** With a level ready, the rooms still reached once it is trained; null with none ready. */
  afterTraining(
    state: CharacterState,
    reach: ReadonlyMap<RoomId, number>
  ): ReadonlyMap<RoomId, number> | null;
  /** The grounds behind a level gate (`GatedGrounds.around`). */
  shut(
    state: CharacterState,
    from: RoomId,
    radius: number | null,
    reach: ReadonlyMap<RoomId, number>
  ): GatedGround[];
  /** The character as a monster's blows read it (`menacePlayerOf`). */
  player(state: CharacterState): MenacePlayer;
}

/** Why a place is left out of the survey, as `HuntExclusions` counts it. */
type Left = keyof HuntExclusions;

/** What a place's monsters are to this character whatever it is rated: who is fought, their coin, their blows on bare skin. */
interface PlaceFacts {
  readonly left: Extract<Left, 'evil' | 'leftAlone'> | null;
  /** By `mobKey`: the copper a kill is expected to carry, null where the world file states no coins. */
  readonly copper: ReadonlyMap<string, number | null>;
  /** By `mobKey`: a round's damage to the character with nothing on, null where it cannot be priced. */
  readonly naked: ReadonlyMap<string, number | null>;
}

/** A lair place the character can walk to, with what the survey decided about it. */
interface Placed {
  readonly r: HuntPricedLair;
  /** Its rooms in reach, nearest first. */
  readonly rooms: readonly HuntingRoom[];
  readonly closes: boolean;
  readonly left: Left | null;
  readonly trivial: boolean;
  /** Copper one cleared room is expected to carry; null where a monster's coins are unknown. */
  readonly copperPerLair: number | null;
}

/** The rows of a priced lair that hold a real share of its spawns, the commonest first. */
function realRows(r: HuntPricedLair): HuntPricedLair['rows'][number][] {
  return r.rows.filter((row) => row.share > REAL_SHARE).sort((a, b) => b.share - a.share);
}

/** What the simulator's reason leaves a place out as; null for a place that is listed. */
function leftFor(reason: HuntLairReason): Extract<Left, 'unsurvivable' | 'dangerous'> | null {
  switch (reason) {
    case 'deadly':
      return 'unsurvivable';
    case 'too dangerous':
      return 'dangerous';
    case '':
    case 'immune':
    case 'no damage':
    case 'out of mana':
      return null;
    default:
      return reason satisfies never;
  }
}

function unratedWords(why: HuntUnrated): string {
  switch (why) {
    case 'no-world':
      return t('session.hunt.noRealmData');
    case 'old-world':
      return t('session.hunt.unrated.oldWorld');
    case 'sheet-unread':
      return t('session.hunt.unrated.sheetUnread');
    case 'failed':
      return t('session.hunt.unrated.failed');
    default:
      return why satisfies never;
  }
}

/** Rows weighed for what the realm pays over the simulator's exp: a kill's exp there, and how much of the hour it is. */
interface PaidRow {
  readonly name: string;
  readonly exp: number;
  readonly weight: number;
}

/**
 * What these rows pay on this realm over what the simulator counted, as one
 * factor: a monster a solo kill has priced at that figure, every other at the
 * realm's scale, each weighed by its part of the exp.
 */
export function paidOver(
  rows: readonly PaidRow[],
  kills: Pick<KillExpLore, 'killExpFor'>,
  scale: number
): number {
  let counted = 0;
  let paid = 0;
  for (const row of rows) {
    counted += row.weight * row.exp;
    paid += row.weight * (kills.killExpFor(row.name) ?? row.exp * scale);
  }
  return counted > 0 ? paid / counted : scale;
}

const paidRows = (r: HuntPricedLair, weight = 1): PaidRow[] =>
  r.rows.map((row) => ({ name: row.mob.name, exp: row.exp, weight: weight * row.share }));

/**
 * Whether a room is beneath the character: its worst monster, for as long as
 * it lives, over as many as the room holds, could not take `share` of the
 * bar off it with nothing on. Decided only where every monster's blows on
 * bare skin are priced and the bar is known.
 */
export function beneath(
  rows: ReadonlyArray<{ readonly name: string; readonly rtk: number }>,
  naked: ReadonlyMap<string, number | null>,
  numMobs: number,
  hpMax: number | null,
  share: number
): boolean {
  if (hpMax === null || hpMax <= 0 || rows.length === 0) return false;
  let worst = 0;
  for (const row of rows) {
    const perRound = naked.get(mobKey(row.name)) ?? null;
    if (perRound === null || !Number.isFinite(row.rtk)) return false;
    worst = Math.max(worst, perRound * Math.max(1, row.rtk));
  }
  return worst * Math.max(1, Math.round(numMobs)) < share * hpMax;
}

export class HuntSurvey {
  /** Each place's facts, while the data, the stance rows and the character's bare skin hold. */
  private kept: { key: string; data: HuntData; places: Map<string, PlaceFacts> } | null = null;

  constructor(private readonly parts: SurveyParts) {}

  /**
   * The survey for `as`. `radius` null is everywhere the exits reach;
   * `measure` names a spot whose ring is ordered wherever it ranks.
   */
  grounds(
    radius: number | null,
    measure: string | null,
    {
      as: state,
      beneath: keepBeneath = false,
      gated = false,
      gatedGrounds = true,
      page = 0,
      measure: asked = []
    }: SurveyAsk & {
      as: CharacterState;
    }
  ): HuntingAdvice {
    const { world } = this.parts;
    const speed = this.parts.speed();
    const family = this.parts.family();
    const answer = (over: Partial<HuntingAdvice>): HuntingAdvice => ({
      from: null,
      radius,
      swept: 0,
      spots: [],
      unmeasured: [],
      gated: [],
      excluded: { ...NO_EXCLUSIONS },
      assumptions: { family, constants: { speed }, party: null },
      floor: NO_FLOOR,
      pace: null,
      pay: null,
      pending: false,
      refusal: null,
      ...over
    });
    if (!world || world.size === 0) return answer({ refusal: t('session.hunt.noRealmData') });
    const from = roomAddress(state.room);
    const start = from === null ? undefined : world.byId(from);
    if (from === null || !start) return answer({ refusal: t('session.hunt.unknownRoom') });
    const rating = this.parts.rater.rated(state);
    switch (rating.kind) {
      case 'pending':
        // One, for a reader that waits on `unsimulated`: the whole rating is still to come.
        return answer({ pending: true, excluded: { ...NO_EXCLUSIONS, unsimulated: 1 } });
      case 'none':
        return answer({ refusal: unratedWords(rating.why) });
      case 'rated':
        return this.rated(rating, world, { id: from, name: start.name }, state, answer, {
          radius,
          measure,
          keepBeneath,
          gated,
          gatedGrounds,
          page,
          asked
        });
      default:
        return rating satisfies never;
    }
  }

  private rated(
    rating: Extract<HuntRating, { kind: 'rated' }>,
    world: SurveyWorld,
    from: { id: RoomId; name: string },
    state: CharacterState,
    answer: (over: Partial<HuntingAdvice>) => HuntingAdvice,
    ask: {
      radius: number | null;
      measure: string | null;
      keepBeneath: boolean;
      gated: boolean;
      gatedGrounds: boolean;
      page: number;
      asked: readonly string[];
    }
  ): HuntingAdvice {
    const speed = this.parts.speed();
    const family = this.parts.family();
    const {
      maxSpots,
      maxLoopRooms,
      clusterRadius,
      trivialShare: bareShare,
      measuredForgetMs,
      measuredMinutesLeast,
      paceLeast,
      paceMost,
      measuredLevels
    } = tuning().hunting;
    const { hunting } = this.parts.config();
    const reach = this.parts.within(from.id, ask.radius ?? Number.POSITIVE_INFINITY, state);
    const afterTraining = this.parts.afterTraining(state, reach);
    const pay = this.parts.pay(state);
    // The simulator's figure is one rated member's part; this character's is the party's over everyone paid.
    const shared = ownPartOfRated(rating.rated.length, pay.share);
    const facts = this.factsFor(rating.data, world, state);
    const bar = state.vitals.hpMax;
    const trivialShare = bareShare * (1 - hunting.trivialLevelMargin);
    const clocks = atSpeed(tuning().hunting, speed);
    const excluded = { ...NO_EXCLUSIONS };
    const roomOf = (id: RoomId): HuntingRoom[] => {
      const steps = reach.get(id);
      const room = steps === undefined ? undefined : world.byId(id);
      return room === undefined || steps === undefined
        ? []
        : [{ id, map: room.map, room: room.room, name: room.name, steps }];
    };
    const mobsOf = (r: HuntPricedLair): SpotMob[] =>
      realRows(r).map((row) => ({
        name: row.mob.name,
        experience: Math.floor(
          (this.parts.kills.killExpFor(row.mob.name) ?? row.exp * pay.scale) / pay.share
        ),
        perRound: row.dmg.avg
      }));

    const places = new Map<string, Placed>();
    const survey: HuntingSpot[] = [];
    /** A place's spot with its ring ordered, for the spots the reader is handed to walk. */
    const ringed = new Map<string, () => HuntingSpot>();
    for (const r of rating.evaluated.lairs) {
      const lair = r.lair;
      const rooms = lair.rs.flatMap(roomOf).sort((a, b) => a.steps - b.steps);
      if (rooms.length === 0) continue;
      const fact = facts(lair);
      const closes = afterTraining !== null && !rooms.some((room) => afterTraining.has(room.id));
      const real = realRows(r);
      const trivial = beneath(
        real.map((row) => ({ name: row.mob.name, rtk: row.rtk })),
        fact.naked,
        r.numMobs,
        bar,
        trivialShare
      );
      const left: Left | null =
        closes && !ask.gated
          ? 'gated'
          : (fact.left ?? leftFor(r.reason) ?? (trivial && !ask.keepBeneath ? 'beneath' : null));
      let copper: number | null = 0;
      for (const row of real) {
        const each = fact.copper.get(mobKey(row.mob.name)) ?? null;
        copper = copper === null || each === null ? null : copper + row.share * each;
      }
      const placed: Placed = {
        r,
        rooms,
        closes,
        left,
        trivial,
        copperPerLair: copper === null ? null : copper * r.numMobs
      };
      places.set(lair.g, placed);
      if (left !== null) {
        excluded[left] += 1;
        continue;
      }
      const pace = 'cycle' in r && r.expPerHour > 0 && r.lairsPerHour > 0 ? r : null;
      const perLair = pace === null ? null : 3600 / pace.lairsPerHour;
      const modelPerHour =
        pace === null
          ? null
          : pace.expPerHour * speed * shared * paidOver(paidRows(r), this.parts.kills, pay.scale);
      const estimate: SpotEstimate = {
        expPerHour: modelPerHour,
        copperPerHour:
          pace === null || placed.copperPerLair === null
            ? null
            : placed.copperPerLair * pace.lairsPerHour * speed,
        roundsPerKill: pace?.rtk ?? null,
        cycleSeconds: perLair === null ? null : perLair / speed,
        combatSeconds: pace === null ? null : pace.attackSecs / speed,
        restSeconds: pace === null ? null : (pace.restPerLair + pace.medPerLair) / speed,
        waitSeconds:
          pace === null || perLair === null ? null : Math.max(0, perLair - pace.cycle) / speed,
        trivial
      };
      const oneRoom = lair.via !== undefined;
      const most = oneRoom ? 1 : maxLoopRooms;
      const respawn = respawnSeconds(lair.delay, family, clocks);
      const refills = !oneRoom && refillsOnEntry(lair.delay, family);
      const timedRooms = (walk: readonly HuntingRoom[]): HuntingRoom[] =>
        walk.map((room) => {
          const clock = lapClock(respawn, refills, walk.length);
          return clock === null ? room : { ...room, respawnSeconds: clock };
        });
      const spot = (walk: HuntingRoom[]): HuntingSpot => ({
        key: lairKey(lair.g),
        via: lair.via ?? 'lair',
        mobs: mobsOf(r),
        respawnSeconds: respawn,
        rooms: walk,
        walk,
        roomCount: rooms.length,
        ...(closes ? { closesWithTraining: true as const } : {}),
        estimate
      });
      survey.push(spot(timedRooms(rooms.slice(0, most))));
      ringed.set(lairKey(lair.g), () => {
        const candidates = rooms.slice(0, most);
        if (candidates.length <= 1) return spot(timedRooms(candidates));
        const sweeps = new Map(
          candidates.map((room) => [room.id, this.parts.within(room.id, clusterRadius)])
        );
        const { order } = orderRing(
          candidates,
          (a, b) => sweeps.get(a)?.get(b) ?? sweeps.get(b)?.get(a) ?? null
        );
        // As many rooms as the hour the simulator priced clears, where the refill is what bounds it.
        const needed =
          pace !== null && Number.isFinite(pace.supply) && pace.supply > 0
            ? Math.ceil((lair.rs.length * pace.lairsPerHour) / pace.supply)
            : order.length;
        return spot(timedRooms(order.slice(0, Math.min(order.length, Math.max(1, needed)))));
      });
    }

    const lapOf = new Map(rating.laps.map((lap) => [lap.name, lap]));
    for (const l of rating.evaluated.loops) {
      const shelf = lapOf.get(l.loop.name);
      const walked = Object.keys(l.loop.groups).map((g) => places.get(g));
      // A loop with no planned lap, or walking no lair, is no spot.
      if (shelf === undefined || walked.length === 0) continue;
      // In reach when every room of its lap is: a lap between two lairs in reach may cross a room that is not.
      if (!lapInReach(shelf.lap.rooms, reach)) continue;
      if (!walked.every((placed): placed is Placed => placed !== undefined)) continue;
      const closes = walked.some((placed) => placed.closes);
      const trivial = walked.every((placed) => placed.trivial);
      const left: Left | null =
        closes && !ask.gated
          ? 'gated'
          : walked.every((placed) => placed.left === 'evil')
            ? 'evil'
            : walked.some((placed) => placed.left === 'leftAlone')
              ? 'leftAlone'
              : ((l.blocked === null ? null : leftFor(l.blocked.reason)) ??
                (trivial && !ask.keepBeneath ? 'beneath' : null));
      if (left !== null) {
        excluded[left] += 1;
        continue;
      }
      survey.push(
        this.loopSpot(l, shelf.loop, shelf.lap.rooms, {
          roomOf,
          mobsOf,
          places,
          pay,
          shared,
          closes,
          trivial
        })
      );
    }

    const use = {
      level: state.progress.level,
      share: pay.share,
      now: Date.now(),
      forgetMs: measuredForgetMs,
      minutesLeast: measuredMinutesLeast,
      paceLeast,
      paceMost,
      levelsAcross: measuredLevels
    };
    const { spots: paced, pace } = withMeasured(survey, this.parts.rates(), use);
    // Cut on exp alone; the cash floor orders only the spots handed back to walk (todo 71).
    paced.sort((a, b) => compareSpots(a, b));
    // An extension's ask: a page that is not a whole number is the first.
    const first = (Number.isInteger(ask.page) && ask.page > 0 ? ask.page : 0) * maxSpots;
    const rest = [...paced.slice(0, first), ...paced.slice(first + maxSpots)];
    // On the first page, every spot measured at this level and every one the asker names, wherever it ranks.
    const wanted = new Set(ask.asked);
    const extra = rest.filter(
      (spot) =>
        spot.key === ask.measure ||
        (first === 0 && (wanted.has(spot.key) || spot.estimate.measured !== undefined))
    );
    const taken = new Set(extra);
    const known = [...paced.slice(first, first + maxSpots), ...extra].map((spot) => {
      const ring = ringed.get(spot.key)?.();
      return ring === undefined ? spot : { ...spot, rooms: ring.rooms, walk: ring.walk };
    });
    const floor = cashFloor(known, hunting.cashPerHour, hunting.cashExpShare);
    known.sort((a, b) => compareSpots(a, b, floor));
    const mates = joinedMembers(state).length;
    return answer({
      from,
      swept: reach.size,
      spots: known,
      unmeasured: rest.filter((spot) => !taken.has(spot)),
      gated: ask.gatedGrounds ? this.parts.shut(state, from.id, ask.radius, reach) : [],
      excluded,
      assumptions: {
        family,
        constants: { speed },
        party: mates === 0 ? null : { rated: rating.rated.slice(1), unrated: [...rating.unrated] }
      },
      floor,
      pace,
      pay
    });
  }

  /** A rated shelf loop as a spot: run as it is filed, its lap's lair rooms the rooms it is fought in. */
  private loopSpot(
    l: HuntLoopResult,
    loop: NonNullable<HuntingSpot['loop']>,
    lap: readonly RoomId[],
    with_: {
      roomOf(id: RoomId): HuntingRoom[];
      mobsOf(r: HuntPricedLair): SpotMob[];
      places: ReadonlyMap<string, Placed>;
      pay: KillPay;
      shared: number;
      closes: boolean;
      trivial: boolean;
    }
  ): HuntingSpot {
    const speed = this.parts.speed();
    const { places, pay } = with_;
    const lairRooms = new Set(
      Object.keys(l.loop.groups).flatMap((g) => places.get(g)?.r.lair.rs ?? [])
    );
    const seen = new Set<RoomId>();
    const inLapOrder = lap.flatMap((id) => {
      if (!lairRooms.has(id) || seen.has(id)) return [];
      seen.add(id);
      return with_.roomOf(id);
    });
    // Started from the lap's lair room nearest the character, the lap's order kept from there.
    let nearest = 0;
    inLapOrder.forEach((room, at) => {
      if (room.steps < (inLapOrder[nearest]?.steps ?? Number.POSITIVE_INFINITY)) nearest = at;
    });
    const walk = [...inLapOrder.slice(nearest), ...inLapOrder.slice(0, nearest)];
    // The places fought, the one fought most each lap first.
    const parts = [...l.parts].sort((a, b) => b.n - a.n);
    const laps = 'lap' in l && l.blocked === null && l.expPerHour > 0 && l.lap > 0 ? l : null;
    const perLair = laps === null || !(laps.lairsPerLap > 0) ? null : laps.lap / laps.lairsPerLap;
    const fights = parts.reduce((sum, part) => sum + part.n, 0);
    let copperPerLap: number | null = 0;
    for (const part of parts) {
      const each = places.get(part.lair.g)?.copperPerLair ?? null;
      copperPerLap = copperPerLap === null || each === null ? null : copperPerLap + each * part.n;
    }
    const names = new Set<string>();
    const mobs = parts
      .flatMap((part) => with_.mobsOf(part.r))
      .filter((mob) => !names.has(mob.name) && names.add(mob.name) !== undefined);
    const paid = paidOver(
      parts.flatMap((part) => paidRows(part.r, part.n * part.r.numMobs)),
      this.parts.kills,
      pay.scale
    );
    const estimate: SpotEstimate = {
      expPerHour: laps === null ? null : laps.expPerHour * speed * with_.shared * paid,
      // Each place's rooms found full as often as the lap's lairs are, over the lap.
      copperPerHour:
        laps === null || copperPerLap === null || !(fights > 0)
          ? null
          : ((copperPerLap * laps.lairsPerLap) / fights) * (3600 / laps.lap) * speed,
      roundsPerKill: parts[0] === undefined ? null : parts[0].r.rtk,
      cycleSeconds: perLair === null ? null : perLair / speed,
      combatSeconds: laps === null || perLair === null ? null : (laps.attack * perLair) / speed,
      restSeconds:
        laps === null || perLair === null ? null : ((laps.rest + laps.mana) * perLair) / speed,
      waitSeconds: perLair === null ? null : 0,
      trivial: with_.trivial
    };
    return {
      key: loopKey(l.loop.name),
      via: 'loop',
      mobs,
      respawnSeconds: null,
      rooms: walk,
      walk,
      roomCount: walk.length,
      loop,
      ...(with_.closes ? { closesWithTraining: true as const } : {}),
      estimate
    };
  }

  /** Each place's facts, read once while the data, the stance rows and the character's bare skin hold. */
  private factsFor(
    data: HuntData,
    world: SurveyWorld,
    state: CharacterState
  ): (lair: HuntLair) => PlaceFacts {
    const { mobRules } = this.parts.config().combat;
    const standing = standingOf(state);
    const player = this.parts.player(state);
    // The same character with nothing on: every blow lands, at its full figure.
    const naked: MenacePlayer = {
      armourClass: 0,
      damageResist: 0,
      magicRes: player.magicRes,
      family: player.family
    };
    const key = [standingKey(mobRules, standing), naked.magicRes, naked.family].join('|');
    if (this.kept?.key !== key || this.kept.data !== data) {
      this.kept = { key, data, places: new Map() };
    }
    const { places } = this.kept;
    const named = index(data).mob;
    return (lair) => {
      const had = places.get(lair.g);
      if (had !== undefined) return had;
      const at = lair.rs[0] ?? null;
      const room: WorldRoom | undefined = at === null ? undefined : world.byId(at);
      const all: MobEntity[] =
        room === undefined
          ? []
          : GROUNDS[lair.via ?? 'lair'].entities(world, {
              room,
              at,
              came: lair.mobs.flatMap((n) => named.get(n)?.name ?? [])
            });
      // A monster that costs evil points to attack is never fought, so a place of nothing else is no place to hunt.
      const allowed = fightable(all);
      const left: PlaceFacts['left'] =
        all.length > 0 && allowed.length === 0
          ? 'evil'
          : allowed.length > 0 && huntableOf(allowed, mobRules, standing) === null
            ? 'leftAlone'
            : null;
      const bare = weighRoom(all, naked, tuning().menace);
      const fact: PlaceFacts = {
        left,
        copper: new Map(
          all.map((mob) => [
            mobKey(mob.name),
            mob.coins === undefined ? null : expectedCopper(mob.coins)
          ])
        ),
        naked: new Map(all.map((mob, at_) => [mobKey(mob.name), bare[at_]?.perRound ?? null]))
      };
      places.set(lair.g, fact);
      return fact;
    };
  }
}
