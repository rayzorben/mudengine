import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';

import BentoCard, { type CardChrome, type CardTab } from './BentoCard';
import { useRememberedChoice } from '../hooks/useRemembered';
import CardTable, { type Column } from './CardTable';
import type { CharacterState } from '@shared/character';
import { experienceOf } from '@shared/experience';
import {
  BLOW_KINDS,
  DEFAULT_STATS_GRAPH,
  DEFAULT_STATS_HOURS,
  damageDealt,
  critShare,
  binSpan,
  levelIn,
  historySeries,
  historyStart,
  zoomedStatsWindow,
  hitsDealt,
  mean,
  perRound,
  onlineFor,
  ratePerHour,
  share,
  statsScope,
  swings,
  turnedAside,
  type BlowKind,
  type BlowTally,
  type CombatTally,
  type StatsGraph
} from '@shared/tally';
import type { SessionId } from '@shared/ipc';
import { useCardSize } from '../hooks/useCardSize';
import { useNow } from '../hooks/useNow';
import { statsHoursChange } from '../lib/cards';
import { clockMinutes } from '../lib/clock';
import { t } from '../lib/i18n';
import { compact, rate, statsExpRate } from '../lib/rates';
import { useWheelStep } from '../hooks/useWheelStep';
import Icon from './Icon';
import { tuning } from '../lib/tuning';
import { duration, figure, percent } from '../lib/stats';
import TimeFace, { timeCopyText } from './TimeFace';
import VitalRanges, { vitalRows, vitalSpan, vitalText } from './VitalRanges';
import LevelMeter, { levelPercent, levelReading } from './LevelMeter';
import Kpi from './viz/Kpi';
import Ring from './viz/Ring';
import SplitBar, { type SplitPart } from './viz/SplitBar';
import type { VizTone } from './viz/tones';

export interface StatsCardProps extends CardChrome {
  character: CharacterState;
  /** Which character's card this is, for its table to remember its own sort. */
  session: SessionId;
  /**
   * The reading every figure is a difference from, or null for the whole
   * session. Owned by the window's views (`useSessionViews`) rather than by
   * this card — see `onReset`.
   */
  baseline: CombatTally | null;
  /** Re-base to the totals as they stand now. */
  onReset(): void;
}

/** `12 – 48`, or a dash while nothing has landed. */
function span(blows: BlowTally): string {
  if (blows.least === null || blows.most === null) return '—';
  return blows.least === blows.most
    ? String(blows.least)
    : t('cards.stats.span', { least: blows.least, most: blows.most });
}

/** A quiet `avg 4.4`, or nothing where nothing has landed. */
function average(damage: number, hits: number): string | null {
  const value = mean(damage, hits);
  return value === null ? null : t('cards.stats.avg', { mean: figure(value, 1) });
}

/** One row of the accuracy table: a kind of blow, or the summary under them. */
interface Row {
  key: string;
  label: string;
  hits: number;
  /** Null where the wire cannot say how many attempts a kind took. See below. */
  accuracy: number | null;
  blows: BlowTally;
}

/*
 * MegaMUD's own words for the rows of its accuracy box — `Crit:`, `Cast:`,
 * `Miss:` — read out of `MegaRes.dll`, because the point of this card is that
 * somebody coming from that client recognises it without translating. `BS:` is
 * the one spelled out: the realm's own command table calls it `Backstab`, and
 * `docs/terminology.md` puts the realm's word above MegaMUD's.
 */
const KIND_LABEL: Record<BlowKind, string> = {
  melee: t('cards.stats.kind.melee'),
  critical: t('cards.stats.kind.crit'),
  backstab: t('cards.stats.kind.backstab'),
  spell: t('cards.stats.kind.cast'),
  proc: t('cards.stats.kind.proc')
};

/** Each kind of blow's colour in the damage split, the same on every drawing of it. */
const KIND_TONE: Record<BlowKind, VizTone> = {
  melee: 'accent',
  critical: 'warn',
  backstab: 'bad',
  spell: 'd',
  proc: 'b'
};

/** A split's figures as the legend prints them. */
const asFigure = (value: number): string => figure(value);
const asShare = (_: number, of: number): string => percent(of);

/**
 * A split's parts, held while the figures they are made of hold, so the
 * memoised `SplitBar` redraws when a figure moves rather than on every push.
 * The labels and tones are fixed per key.
 */
function useSplit(parts: readonly SplitPart[]): readonly SplitPart[] {
  const key = parts.map((part) => `${part.key}:${part.value}`).join(',');
  return useMemo(() => parts, [key]);
}

/**
 * A share drawn as a ring with its whole percent in the middle and its name
 * under it: how often a swing landed, a sneak held, a blow was a crit. Null
 * is a dashed ring and a dash.
 */
function ShareRing({ fraction, word }: { fraction: number | null; word: string }) {
  const arcs = useMemo(() => [{ fraction, tone: 'accent' as const }], [fraction]);
  const figureOf =
    fraction === null ? '—' : t('cards.stats.percent', { value: Math.round(fraction * 100) });
  return (
    <span className="stats-hit">
      <Ring arcs={arcs} label={`${word} ${figureOf}`}>
        {figureOf}
      </Ring>
      <span className="stats-hit-word">{word}</span>
    </span>
  );
}

/**
 * How the swings went, drawn: a ring of the share that landed, and the damage
 * dealt cut by kind of blow. The kinds are the ones this session has used, as
 * the table's rows are, so a reset never takes a part out from under the eye.
 */
function BlowsDrawn({ shown, tally }: { shown: CombatTally; tally: CombatTally }) {
  const total = swings(shown);
  const landed = share(total - shown.missed, total);
  const parts = useSplit(
    BLOW_KINDS.filter((kind) => tally.dealt[kind].hits > 0).map((kind) => ({
      key: kind,
      label: KIND_LABEL[kind],
      value: shown.dealt[kind].damage,
      tone: KIND_TONE[kind]
    }))
  );
  if (swings(tally) === 0 && parts.length === 0) return null;
  return (
    <div className="stats-blows">
      <ShareRing fraction={landed} word={t('cards.stats.hitTag')} />
      <div className="stats-blows-split">
        <span className="stats-head">{t('cards.stats.damageByKind')}</span>
        <SplitBar format={asShare} label={t('cards.stats.damageByKind')} parts={parts} />
      </div>
    </div>
  );
}

/**
 * How this character has been fighting, added up.
 *
 * The MegaMUD Stats window's question, answered from the stream — and after
 * 2026-09-02 it answers rather more of it, because the objection that had kept
 * four of its rows out dissolved. The old reasoning was *a row that would be a
 * confident zero for every character on this realm is worse than no row*. It
 * still holds; what changed is that **a row is now drawn only once the thing it
 * counts has happened**, so a class that cannot cast, backstab or sneak never
 * sees those rows at all and the rows can exist for the classes that can.
 *
 * Three of MegaMUD's rows came in on that reasoning, each with a wire frame
 * behind it rather than an inference:
 *
 * - **`BS`** — `You surprise <verb> <target> for N damage!`, five captures
 *   (001, 008, 009, 011, 013, 022), every one of them following a typed `bs`.
 *   This file used to say no frame for it existed in the corpus. It did; the
 *   claim had never been checked against a grep.
 * - **`Dodge`** — `but you dodge!` and its three variants, 362 lines. They were
 *   all being counted as unexplained turns, which threw away the one thing
 *   about them that is a fact about the *character*.
 * - **`Sneak`** — `Attempting to sneak...`, with the refusal glued to the
 *   attempt on the failures, so both halves of a real success rate are on the
 *   wire.
 *
 * What is still deliberately **not** here:
 *
 * - **No proc, off-hand, Pre / Main / Aux / Multi row.** Those are names
 *   MegaMUD gave to *its own* attack script's rungs, not things the server
 *   says. The wire says a spell landed and for how much, and that is one row.
 * - **"Deflected", not "dodged", for the rest.** The server prints `The
 *   lashworm lunges at you!` and says nothing about why it did no damage.
 *   Calling *that* a dodge would be a claim read off a sentence that makes
 *   none — which is exactly why the dodges it does state are counted apart.
 * - **No time slice the client cannot state.** `Attacking` is the server's
 *   `*Combat Engaged*`, `Resting` and `Meditating` the prompt's own suffixes,
 *   and `Moving` a route being walked; what none covers is `Other`, never
 *   split by guessing (the `Time` face, `TimeFace`).
 * - **No coin banked or sold, and no item count.** MegaMUD's `Deposit/Sold`
 *   and `Stashed` are totals of what *it* did, and this client is not the only
 *   thing spending a purse. Its `Items` column has no frame at all: the server
 *   confirms a coin pick-up (`You picked up 17 copper farthings`) and says
 *   **nothing** when an item is taken — grepped across all 220 captures,
 *   2026-09-02, and the only `You get …` line in any of them is `You get back
 *   on your feet.` The pack changing is an inference, not a statement, and
 *   this card states. `Coins collected` counts the server's own sentence and
 *   nothing else.
 *
 * Nothing here sends, and nothing here decides. Same rule as the Reference
 * card: this is a readout of what already happened.
 */
/*
 * Three faces: the card, with what decides an evening (the level meter, the
 * rates and the damage), *Time*, with where the hours went and what each kill
 * cost, and *More*, with what qualifies it. The face is remembered per
 * character, as the Self card's is.
 */
const FACE_IDS = ['stats', 'time', 'more'] as const;
const MORE_ROWS: ReadonlySet<string> = new Set([
  'deflected',
  'dodged',
  'sneak',
  'coins',
  'income',
  'crit'
]);

/**
 * The rate over the window, one bar or point per bin, the scope's own rate
 * ruled across it. Drawn from the whole tally (`historySeries`), so a reset
 * leaves the graph standing; a bin before the first sample is left blank
 * rather than drawn as a rate of nothing.
 */
function RateGraph({
  tally,
  hours,
  graph,
  now,
  current,
  onZoom
}: {
  tally: CombatTally;
  hours: number;
  graph: StatsGraph;
  now: number;
  current: number | null;
  /** Sets the window, or null where the card has no settings to keep it in. */
  onZoom: ((hours: number) => void) | null;
}) {
  const series = historySeries(tally, now, hours, tuning().statsGraphBins);
  const known = series.filter((value): value is number => value !== null);
  /*
   * The bin under the pointer, kept with the window it was read in: a zoom
   * redraws the bins under a pointer that has not moved, and a window with
   * nothing measured has no bins to leave.
   */
  const [pointed, setPointed] = useState<{ hours: number; index: number } | null>(null);
  const hovered =
    pointed !== null && pointed.hours === hours && known.length > 0 ? pointed.index : null;
  const shorter = zoomedStatsWindow(hours, -1);
  const longer = zoomedStatsWindow(hours, 1);

  // The wheel zooms the window, rolled away for a shorter one.
  const surface = useRef<HTMLDivElement | null>(null);
  useWheelStep(
    surface,
    onZoom === null
      ? null
      : {
          can: (by) => zoomedStatsWindow(hours, by) !== hours,
          take: (by) => onZoom(zoomedStatsWindow(hours, by))
        }
  );

  const from = historyStart(now, hours);
  const reading = (index: number): string => {
    const { start, end } = binSpan(from, now, series.length, index);
    const value = series[index] ?? null;
    const span = { from: clockMinutes(start), to: clockMinutes(end) };
    return value === null
      ? t('cards.stats.graphBinEmpty', span)
      : t('cards.stats.graphBin', {
          ...span,
          rate: t('cards.stats.ratePerHour', { value: figure(value) })
        });
  };
  const head = (
    <div className="stats-graph-head">
      <span>{t('cards.stats.graphLabel', { hours })}</span>
      {onZoom !== null && (
        <span className="stats-zoom">
          <button
            aria-label={t('cards.stats.zoomIn')}
            className="quiet"
            disabled={shorter === hours}
            onClick={() => onZoom(shorter)}
            title={t('cards.stats.zoomIn')}
            type="button"
          >
            <Icon name="plus" />
          </button>
          <button
            aria-label={t('cards.stats.zoomOut')}
            className="quiet"
            disabled={longer === hours}
            onClick={() => onZoom(longer)}
            title={t('cards.stats.zoomOut')}
            type="button"
          >
            <Icon name="minus" />
          </button>
        </span>
      )}
      {hovered !== null && hovered < series.length ? (
        <span className="stats-graph-reading">{reading(hovered)}</span>
      ) : (
        current !== null && <span>{t('cards.stats.graphNow', { rate: rate(current) })}</span>
      )}
    </div>
  );
  if (known.length === 0) {
    return (
      <div className="stats-graph" ref={surface}>
        {head}
        <span className="hint">{t('cards.stats.graphEmpty')}</span>
      </div>
    );
  }
  const top = Math.max(...known, current ?? 0, 1);
  const height = 36;
  const width = 100;
  const step = width / series.length;
  const y = (value: number): number => height - 2 - (value / top) * (height - 4);
  const centre = (index: number): number => index * step + step / 2;
  const points = series
    .map((value, index) => (value === null ? null : `${centre(index)},${y(value)}`))
    .filter((point): point is string => point !== null)
    .join(' ');
  return (
    <div className="stats-graph" ref={surface}>
      {head}
      <svg
        aria-hidden="true"
        onMouseLeave={() => setPointed(null)}
        preserveAspectRatio="none"
        viewBox={`0 0 ${width} ${height}`}
      >
        {graph === 'bars' ? (
          series.map((value, index) =>
            value === null ? null : (
              <rect
                className="bar"
                data-hovered={index === hovered || undefined}
                height={height - y(value)}
                key={index}
                width={Math.max(0.2, step - 0.6)}
                x={index * step + 0.3}
                y={y(value)}
              />
            )
          )
        ) : (
          <>
            <polyline className="line" points={points} />
            {hovered !== null && (series[hovered] ?? null) !== null && (
              <line className="mark" x1={centre(hovered)} x2={centre(hovered)} y1={0} y2={height} />
            )}
          </>
        )}
        {current !== null && (
          <line className="now" x1={0} x2={width} y1={y(current)} y2={y(current)} />
        )}
        {/* A whole-height strip per bin, so a short bar is as easy to point at as a tall one. */}
        {series.map((_, index) => (
          <rect
            className="bin"
            height={height}
            key={index}
            onMouseEnter={() => setPointed({ hours, index })}
            width={step}
            x={index * step}
            y={0}
          />
        ))}
      </svg>
    </div>
  );
}

function StatsCard({ baseline, character, onReset, session, ...chrome }: StatsCardProps) {
  const { tally, progress } = character;
  const [face, chooseFace] = useRememberedChoice(session, 'stats-tab', FACE_IDS, FACE_IDS[0]);
  const hours = chrome.settings?.value.statsHours ?? DEFAULT_STATS_HOURS;
  const graph = chrome.settings?.value.statsGraph ?? DEFAULT_STATS_GRAPH;
  // A zoom is the gear's window setting, so the card opens where it was left.
  const changeSettings = chrome.settings?.onChange;
  const zoomTo = useMemo(
    () =>
      changeSettings === undefined
        ? null
        : (to: number): void => changeSettings(statsHoursChange(to)),
    [changeSettings]
  );

  /**
   * The Reset control, as a *baseline*: main keeps one monotonic total and a
   * copy of it taken at the last reset (`StatsBaseline`), and every figure is
   * read as the difference, so the untouched totals are still there. The
   * button, a lap beginning and a party member's `@reset` all write that one
   * copy in main, whether or not this card is mounted. `@exp` reads the same
   * scope (`statsScope`).
   */
  const shown = statsScope(tally, baseline);

  // One clock for the card, so every number on it is taken at the same
  // instant, and the time online and the rates move between fights, when
  // nothing else redraws the card.
  const now = useNow();
  const total = swings(shown);
  const dealt = damageDealt(shown);
  const landed = hitsDealt(shown);
  const incoming = shown.taken.hits + turnedAside(shown);
  /*
   * Every rate is read over the **scope's own clock** — the time this
   * character has stood in the realm since the scope began, the same stretch
   * the duration badge at the top of this card draws. So `Exp. made 66` over
   * `0:00:40` is a rate the reader can check against the two rows above it,
   * and pressing Reset re-bases all three in one act. In the realm, not since
   * `since`: the tally outlives the socket and the launch, and a night spent
   * disconnected is not an hour the character earned nothing in.
   */
  const elapsed = onlineFor(shown, now);
  const expRate = statsExpRate(tally, baseline, now);
  // What is still owed, from the table as well as the realm's summary.
  const { standing, owed } = experienceOf(progress);
  const levelInMs = levelIn(owed.value, expRate);
  const size = useCardSize();
  const vitals = vitalRows(shown.vitals, character.vitals, now);

  /*
   * **Which rows exist is read from the session, not from the reset.**
   *
   * Every figure on the card is `shown` — the difference since the button was
   * pressed — but the *shape* of the card comes from `tally`, the whole
   * session. Otherwise pressing Reset would empty the card and then have rows
   * reappear one at a time as each thing happened again, which is a card
   * changing height under the pointer for no reason the reader can see. A
   * character that has backstabbed once this session keeps its Backstab row,
   * reading zero, for as long as the session lasts.
   */
  const everHappened = (count: number): boolean => count > 0;

  const rows: Row[] = [
    ...BLOW_KINDS.filter((kind) => everHappened(tally.dealt[kind].hits)).map((kind) => ({
      key: kind,
      label: KIND_LABEL[kind],
      hits: shown.dealt[kind].hits,
      /*
       * A share of every swing, which is what MegaMUD's own window showed —
       * and it is only meaningful for the kinds a *swing* can become. A
       * spell that fails is refused in its own sentence, never counted as a
       * miss, so a spell's share of the swings would be a number over the
       * wrong denominator. A weapon's proc is the same objection from the
       * other side: it rides on a swing that is already in the denominator,
       * so its share of them would count one round twice.
       */
      accuracy: kind === 'spell' || kind === 'proc' ? null : share(shown.dealt[kind].hits, total),
      blows: shown.dealt[kind]
    })),
    ...(everHappened(tally.missed)
      ? [
          {
            key: 'missed',
            label: t('cards.stats.kind.miss'),
            hits: shown.missed,
            accuracy: share(shown.missed, total),
            blows: { hits: shown.missed, damage: 0, least: null, most: null }
          }
        ]
      : [])
  ];

  const columns: Column<Row>[] = [
    { id: 'kind', label: t('cards.stats.column.kind'), value: (row) => row.label },
    {
      id: 'count',
      label: t('cards.stats.column.count'),
      numeric: true,
      value: (row) => row.hits
    },
    {
      id: 'accuracy',
      label: t('cards.stats.column.share'),
      numeric: true,
      value: (row) => row.accuracy ?? -1,
      cell: (row) => percent(row.accuracy)
    },
    {
      id: 'span',
      label: t('cards.stats.column.span'),
      numeric: true,
      value: (row) => row.blows.most ?? -1,
      cell: (row) => span(row.blows)
    },
    {
      id: 'mean',
      label: t('cards.stats.column.mean'),
      numeric: true,
      value: (row) => mean(row.blows.damage, row.blows.hits) ?? -1,
      cell: (row) => figure(mean(row.blows.damage, row.blows.hits), 1)
    }
  ];

  /*
   * The readout, as data.
   *
   * Every row is a label, a figure and — where there is one — a **second
   * figure in its own column**. It used to be a label and a value with the
   * second figure appended inside it, so `133 avg 10.2` and `9 69.2%` were two
   * numbers running into each other and nothing on the card lined up but the
   * labels. A grid can only align what it is given as separate cells, so the
   * rows are declared here and drawn as three columns below.
   *
   * `when` is the visibility rule above: a row whose subject has never
   * happened this session is not drawn. The five that are always drawn are the
   * session's own facts — how much experience, how fast, how many kills, how
   * fast, and how much of the time was spent fighting — and a zero is a real
   * answer to every one of them.
   */
  const readout: { key: string; label: string; value: string; second?: string; when?: boolean }[] =
    [
      { key: 'exp', label: t('cards.stats.expMadeLabel'), value: figure(shown.experience) },
      {
        key: 'need',
        // Which level, where the table can say: `Exp needed` on its own could
        // only ever mean the next one, and the next one is often already paid.
        label:
          standing?.next == null
            ? t('cards.stats.expNeededLabel')
            : t('cards.stats.expNeededToLevel', { level: standing.next }),
        value: figure(owed.value),
        // Marked where the figure is this client's arithmetic rather than the
        // realm's, in the column the readout already has for a second figure.
        second: owed.derived ? t('cards.vitals.workedOut') : undefined
      },
      { key: 'exp-rate', label: t('cards.stats.expRateLabel'), value: rate(expRate) },
      {
        key: 'level-in',
        label: t('cards.stats.willLevelLabel'),
        value: duration(levelInMs)
      },
      { key: 'killed', label: t('cards.stats.killedLabel'), value: figure(shown.kills) },
      {
        key: 'kill-rate',
        label: t('cards.stats.killRateLabel'),
        value: rate(ratePerHour(shown.kills, elapsed, tuning().rateFloorMs))
      },
      {
        key: 'dealt',
        label: t('cards.stats.dealtLabel'),
        value: figure(dealt),
        second: average(dealt, landed) ?? undefined,
        when: everHappened(hitsDealt(tally))
      },
      {
        key: 'per-round',
        label: t('cards.stats.perRoundLabel'),
        value: figure(perRound(shown, now, tuning().combatRoundMs), 1),
        when: everHappened(hitsDealt(tally))
      },
      {
        key: 'taken',
        label: t('cards.stats.takenLabel'),
        value: figure(shown.taken.damage),
        second: average(shown.taken.damage, shown.taken.hits) ?? undefined,
        when: everHappened(tally.taken.hits)
      },
      // HP and mana over the scope: least to most, and the mean over time.
      ...vitals.map((row) => ({
        key: row.key,
        label: row.label,
        value: vitalSpan(row),
        second: t('cards.stats.avg', { mean: figure(row.mean, 1) })
      })),
      {
        key: 'deflected',
        label: t('cards.stats.deflectedLabel'),
        value: figure(shown.turned),
        second: percent(share(shown.turned, incoming)),
        when: everHappened(tally.turned)
      },
      {
        key: 'dodged',
        label: t('cards.stats.dodgedLabel'),
        value: figure(shown.dodged),
        second: percent(share(shown.dodged, incoming)),
        when: everHappened(tally.dodged)
      },
      {
        key: 'sneak',
        label: t('cards.stats.sneakLabel'),
        value: figure(shown.sneakTried),
        // The share that worked, not the share that failed: MegaMUD's own row
        // reads as a skill, and a skill is stated by how often it holds.
        second: percent(share(shown.sneakTried - shown.sneakFailed, shown.sneakTried)),
        when: everHappened(tally.sneakTried)
      },
      {
        key: 'coins',
        label: t('cards.stats.coinsLabel'),
        value: figure(shown.coins),
        when: everHappened(tally.coins)
      },
      {
        key: 'income',
        label: t('cards.stats.incomeRateLabel'),
        value: rate(ratePerHour(shown.coins, elapsed, tuning().rateFloorMs)),
        when: everHappened(tally.coins)
      },
      {
        key: 'crit',
        label: t('cards.stats.critRateLabel'),
        value: percent(critShare(shown)),
        second: t('cards.stats.critsOfHits', {
          crits: figure(shown.dealt.critical.hits),
          landed: figure(swings(shown) - shown.missed)
        }),
        when: everHappened(tally.dealt.critical.hits)
      }
    ].filter((row) => row.when !== false);

  const level = levelReading(progress, shown.experience);
  const mainRows = readout.filter((row) => !MORE_ROWS.has(row.key));
  const moreRows = readout.filter((row) => MORE_ROWS.has(row.key));
  const exchange = share(dealt, dealt + shown.taken.damage);
  const exchangeParts = useSplit([
    { key: 'dealt', label: t('cards.stats.dealtLabel'), value: dealt, tone: 'ok' },
    { key: 'taken', label: t('cards.stats.takenLabel'), value: shown.taken.damage, tone: 'bad' }
  ]);
  const incomingParts = useSplit([
    { key: 'hit', label: t('cards.stats.incomingHit'), value: shown.taken.hits, tone: 'bad' },
    {
      key: 'deflected',
      label: t('cards.stats.deflectedLabel'),
      value: shown.turned,
      tone: 'accent'
    },
    { key: 'dodged', label: t('cards.stats.dodgedLabel'), value: shown.dodged, tone: 'ok' }
  ]);

  const rowLines = (list: typeof readout): string[] =>
    list.map((row) =>
      row.second === undefined
        ? `${row.label}: ${row.value}`
        : `${row.label}: ${row.value} · ${row.second}`
    );
  const copyMain = useCallback((): string => {
    return [
      ...(level === null
        ? []
        : [
            t('cards.stats.levelFigure', {
              percent: levelPercent(level),
              next: level.next
            })
          ]),
      ...rowLines(mainRows),
      ...rows.map(
        (row) => `${row.label}: ${row.hits} · ${percent(row.accuracy)} · ${span(row.blows)}`
      )
    ].join('\n');
  }, [level, mainRows, rows]);
  const copyMore = useCallback((): string => {
    return [
      ...rowLines(moreRows),
      ...vitals.map(vitalText),
      ...(exchange === null
        ? []
        : [
            `${t('cards.stats.exchangeLabel')}: ${t('cards.stats.exchangeFigure', {
              dealt: figure(dealt),
              taken: figure(shown.taken.damage)
            })}`
          ])
    ].join('\n');
  }, [moreRows, vitals, exchange, dealt, shown.taken.damage]);

  const copyTime = useCallback((): string => timeCopyText(shown, Date.now()), [shown]);

  const graphOf = (
    <RateGraph
      current={expRate}
      graph={graph}
      hours={hours}
      now={now}
      onZoom={zoomTo}
      tally={tally}
    />
  );

  const empty = shown.since === null ? <div className="empty">{t('cards.stats.empty')}</div> : null;
  const pairs = (list: typeof readout): React.JSX.Element[] =>
    list.map((row) => (
      <Pair id={row.key} key={row.key} label={row.label} second={row.second} value={row.value} />
    ));

  const tabs: CardTab[] = [
    {
      id: 'stats',
      label: t('cards.stats.title'),
      paned: true,
      copyText: copyMain,
      content: (
        <div className="scroller">
          {empty ?? (
            <>
              {level !== null && <LevelMeter reading={level} />}
              {/* Small, the face is the level meter, the rate and when the
                  level comes, and the graph; the readout says both from
                  medium up, so the tiles give way to it (`lib/cardSize.ts`). */}
              <div className="kpis stats-glance only-small">
                <Kpi
                  hint={t('cards.vitals.rateUnit')}
                  label={t('cards.stats.expRateLabel')}
                  tone="accent"
                  value={expRate === null ? null : compact(expRate)}
                />
                <Kpi
                  label={t('cards.stats.willLevelLabel')}
                  value={levelInMs === null ? null : duration(levelInMs)}
                />
              </div>
              {size === 'small' && graphOf}
              {/*
                One `<dl>` for the face, and the table under it rather than
                between two of them: a `.readout` sizes its label column from
                its own children. Three columns: an average, a share or a rate
                is a *second figure* with a track of its own (`.readout.paired`),
                and `dt` is pinned to column one so a row with no second figure
                still starts a new row. Wide, the drawings sit beside it.
              */}
              <div className="stats-detail from-medium">
                <div className="stats-detail-grid">
                  <dl className="readout paired">{pairs(mainRows)}</dl>
                  <div className="stats-drawn">
                    {size !== 'small' && graphOf}
                    <BlowsDrawn shown={shown} tally={tally} />
                  </div>
                </div>
              </div>
              <div className="from-medium">
                <CardTable
                  caption={t('cards.stats.tableCaption')}
                  className="stats-table"
                  columns={columns}
                  empty={t('cards.stats.noSwings')}
                  keyOf={(row) => row.key}
                  name="stats"
                  rows={rows}
                  session={session}
                />
              </div>
            </>
          )}
        </div>
      )
    },
    {
      id: 'time',
      label: t('cards.stats.faceTime'),
      paned: true,
      copyText: copyTime,
      content: (
        <div className="scroller">
          {empty ?? <TimeFace now={now} session={session} shown={shown} />}
        </div>
      )
    },
    {
      id: 'more',
      label: t('cards.stats.faceMore'),
      paned: true,
      copyText: copyMore,
      content: (
        <div className="scroller">
          {empty ?? (
            <>
              {/* Small, the two splits: what was dealt against what was
                  taken, and how the blows aimed at you went. */}
              {exchange !== null && (
                <div className="stats-split">
                  <span className="stats-head">{t('cards.stats.exchangeLabel')}</span>
                  <SplitBar
                    format={asFigure}
                    label={t('cards.stats.exchangeFigure', {
                      dealt: figure(dealt),
                      taken: figure(shown.taken.damage)
                    })}
                    parts={exchangeParts}
                  />
                </div>
              )}
              {incoming > 0 && (
                <div className="stats-split">
                  <span className="stats-head">{t('cards.stats.incomingLabel')}</span>
                  <SplitBar
                    format={asShare}
                    label={t('cards.stats.incomingLabel')}
                    parts={incomingParts}
                  />
                </div>
              )}
              <VitalRanges rows={vitals} />
              {/* The shares that are a skill, once the thing has happened. */}
              {(everHappened(tally.sneakTried) || everHappened(tally.dealt.critical.hits)) && (
                <div className="stats-rings from-medium">
                  {everHappened(tally.sneakTried) && (
                    <ShareRing
                      fraction={share(shown.sneakTried - shown.sneakFailed, shown.sneakTried)}
                      word={t('cards.stats.sneakLabel')}
                    />
                  )}
                  {everHappened(tally.dealt.critical.hits) && (
                    <ShareRing fraction={critShare(shown)} word={t('cards.stats.critRateLabel')} />
                  )}
                </div>
              )}
              <dl className="readout paired from-medium">{pairs(moreRows)}</dl>
            </>
          )}
        </div>
      )
    }
  ];

  return (
    <BentoCard
      {...chrome}
      actions={[
        {
          id: 'reset',
          label: t('cards.stats.resetAction'),
          name: t('cards.stats.resetName'),
          icon: 'reset',
          // Nothing is lost by it — main's totals are untouched — so it is not
          // toned as danger. What it costs is the reading, and that comes back
          // by resetting again on a fresh baseline.
          run: onReset
        }
      ]}
      active={face}
      badge={
        shown.since === null ? (
          <span className="chip off">{t('cards.stats.badge.nothingYet')}</span>
        ) : (
          <span className="chip off">{duration(elapsed)}</span>
        )
      }
      className="stats-card"
      onActive={chooseFace}
      paned
      tabs={tabs}
      title={t('cards.stats.title')}
    />
  );
}

function Pair({
  id,
  label,
  value,
  second
}: {
  /**
   * The row's key, on the figure cell.
   *
   * So a harness can read one row without matching an English label — the
   * `data-action="more"` rule, applied to a readout. Every geometry check on
   * this card passed for the whole time its three rates read `—`, which is
   * what a check keyed on a row's *value* is for.
   */
  id: string;
  label: string;
  value: ReactNode;
  second?: string;
}): React.JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd data-row={id}>{value}</dd>
      {second !== undefined && <dd className="second">{second}</dd>}
    </>
  );
}

export default memo(StatsCard);
