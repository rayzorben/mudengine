/**
 * What the Bosses card says of a boss: its standing, its line and its figure.
 * The standing itself is `readBoss` (`src/shared/bosses.ts`).
 */
import { ago } from './players';
import { dayAndTime } from './clock';
import { t } from './i18n';
import type { VizTone } from '../components/viz/tones';
import type { GlyphName } from './mapGlyphs';
import type { BossEvent, BossReading, BossStanding, Boss } from '@shared/bosses';
import { clockText } from '@shared/clockText';
import { flagsRunning, type ChargeSource, type PersonalSpawns } from '@shared/personalSpawns';
import { isOwnName } from '@shared/players';

export interface StandingFace {
  /** On its filter chip. */
  chip: string;
  /** Over its group. */
  title: string;
  /** A crown for one that can be fought, a skull for one that is dead. */
  glyph: GlyphName;
  tone: VizTone;
}

export function standingFace(standing: BossStanding): StandingFace {
  switch (standing) {
    case 'alive':
      return {
        chip: t('cards.bosses.standing.alive.chip'),
        title: t('cards.bosses.standing.alive.title'),
        glyph: 'crown',
        tone: 'ok'
      };
    case 'down':
      return {
        chip: t('cards.bosses.standing.down.chip'),
        title: t('cards.bosses.standing.down.title'),
        glyph: 'skull',
        tone: 'accent'
      };
    case 'gone':
      return {
        chip: t('cards.bosses.standing.gone.chip'),
        title: t('cards.bosses.standing.gone.title'),
        glyph: 'skull',
        tone: 'warn'
      };
    case 'up':
      return {
        chip: t('cards.bosses.standing.up.chip'),
        title: t('cards.bosses.standing.up.title'),
        glyph: 'crown',
        tone: 'warn'
      };
    default: {
      const never: never = standing;
      return never;
    }
  }
}

/** What happened, and who did it: `Killed by you`, `Seen`. */
export function eventText(event: BossEvent, self: string | null): string {
  switch (event.kind) {
    case 'seen':
      return t('cards.bosses.event.seen');
    case 'gone':
      return t('cards.bosses.event.gone');
    case 'killed':
      if (event.by === null) return t('cards.bosses.event.killed');
      return isOwnName(self, event.by)
        ? t('cards.bosses.event.killedByYou')
        : t('cards.bosses.event.killedBy', { name: properName(event.by) });
    default: {
      const never: never = event.kind;
      return never;
    }
  }
}

/** The fight log keeps a killer in lower case; the server spells every player with a capital. */
function properName(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The newest of each kind on record, newest first: `Killed by you 36m ago · Seen 1h ago`. */
export function historyText(boss: Boss, self: string | null, now: number): string {
  const said = new Set<BossEvent['kind']>();
  return boss.events
    .filter((event) => !said.has(event.kind) && said.add(event.kind))
    .map((event) =>
      t('cards.bosses.eventAgo', { event: eventText(event, self), ago: ago(event.at, now) })
    )
    .join(' · ');
}

/** A boss's one figure, and what it means under it. */
export function bossFigure(reading: BossReading, now: number): { figure: string; note: string } {
  const { standing, due, seen } = reading;
  if (standing === 'alive' && seen !== null) {
    return { figure: ago(seen.at, now), note: dayAndTime(seen.at, now) };
  }
  if (due === null) return { figure: t('cards.bosses.up'), note: t('cards.bosses.noKill') };
  if (standing === 'up') {
    return {
      figure: t('cards.bosses.up'),
      note: t('cards.bosses.upSince', { time: dayAndTime(due, now) })
    };
  }
  return {
    figure: clockText((due - now) / 1000),
    note: standing === 'gone' ? t('cards.bosses.atLatest') : dayAndTime(due, now)
  };
}

/** What earns a summon charge. */
export function chargeLabel(source: ChargeSource): string {
  switch (source) {
    case 'Exp':
      return t('cards.bosses.charges.source.exp');
    case 'Kills':
      return t('cards.bosses.charges.source.kills');
    case 'Unique monsters':
      return t('cards.bosses.charges.source.unique');
    case 'Next timed charge in':
      return t('cards.bosses.charges.source.timed');
    default: {
      const never: never = source;
      return never;
    }
  }
}

/** The flags and charges as clipboard lines, a line each; none on a realm without them. */
export function spawnsText(spawns: PersonalSpawns | null, now: number): string[] {
  const flags = flagsRunning(spawns, now).map(({ name, until }) =>
    t('cards.bosses.flagged.copyRow', { name, clock: clockText((until - now) / 1000) })
  );
  const charges = spawns?.charges ?? null;
  return charges === null
    ? flags
    : [...flags, t('cards.bosses.charges.copyRow', { ...charges.available })];
}

/** How the realm brings it into the game. */
export function placingText(boss: Boss): string {
  switch (boss.placing) {
    case 'room':
      return t('cards.bosses.placing.room');
    case 'command':
      return t('cards.bosses.placing.command', { say: boss.say ?? '' });
    case 'lair':
      return t('cards.bosses.placing.lair');
    case 'unknown':
      return t('cards.bosses.placing.unknown');
    default: {
      const never: never = boss.placing;
      return never;
    }
  }
}
