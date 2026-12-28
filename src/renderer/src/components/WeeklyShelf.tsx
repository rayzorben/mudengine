import { memo, useEffect, useState } from 'react';

import Icon, { type IconName } from './Icon';
import RunAlong from './RunAlong';
import StepBar from './viz/StepBar';
import { useRunPress } from '../hooks/useRunPress';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { QuestRunProgress } from '@shared/quests';
import { DAY_MS, errorMessage } from '@shared/values';
import {
  offerNamed,
  weeklyDay,
  weeklyOpen,
  weeklyOwed,
  weeklyReady,
  type WeeklyBook,
  type WeeklyOffer,
  type WeeklyPlan,
  type WeeklyQuest,
  type WeeklyTask
} from '@shared/weeklies';
import { weeklyStepWords } from '@shared/weeklyWords';

/**
 * The Adventurer's Board's weekly quests, over the quest book: each one this
 * character has with its tasks counted, the board's others with what they pay,
 * and a plan and a run for either. They are here until their end date and are
 * in no world database, so they are a shelf of their own rather than rows of
 * the book. What the counts rest on is `@shared/weeklies`.
 */
export interface WeeklyPort {
  /** The steps the quest still needs, from where the character stands. */
  plan(name: string): Promise<WeeklyPlan | null>;
  run(name: string, party: readonly string[]): Promise<string | null>;
}

interface WeeklyShelfProps {
  book: WeeklyBook;
  port: WeeklyPort;
  run: QuestRunProgress | null;
  onStop: (() => void) | null;
  party: readonly string[];
  /** The room a plan is asked from, held while a walk is under way. */
  ground: string | null;
}

/** A tile's look: `ready` is everything done and the reward to be taken. */
type Standing = 'ready' | 'open' | 'offer' | 'later' | 'claimed';

const GLYPH: Readonly<Record<Standing, IconName>> = {
  ready: 'sparkle',
  open: 'sword',
  offer: 'plus',
  later: 'stopwatch',
  claimed: 'check'
};

/** Which of the book's tile tones each wears. */
const TONE: Readonly<Record<Standing, string>> = {
  ready: 'ready',
  open: 'open',
  offer: 'open',
  later: 'later',
  claimed: 'done'
};

const TASK_GLYPH: Readonly<Record<WeeklyTask['act']['kind'], IconName>> = {
  ask: 'user',
  kill: 'sword',
  different: 'sword',
  any: 'sword',
  other: 'search'
};

function WeeklyShelf(props: WeeklyShelfProps): React.JSX.Element | null {
  const { book, ...rest } = props;
  const later = book.offers.filter((offer) => offer.starts !== null);
  // A reward waiting to be taken comes first.
  const running = book.quests
    .filter((quest) => !quest.claimed)
    .sort((a, b) => Number(weeklyReady(b)) - Number(weeklyReady(a)));
  const claimed = book.quests.filter((quest) => quest.claimed);
  const offers = weeklyOpen(book);
  const count = running.length + claimed.length + offers.length + later.length;
  if (count === 0 && !book.seen) return null;
  return (
    <section
      aria-label={t('cards.weekly.head')}
      className="quest-shelf weekly-shelf"
      data-group="open"
    >
      <h3 className="quest-shelf-head" title={t('cards.weekly.headTitle')}>
        {t('cards.weekly.head')}
        <span className="table-group-count">{count}</span>
      </h3>
      {book.offers.length === 0 && <p className="quiet-note">{t('cards.weekly.unread')}</p>}
      <ul className="tile-grid">
        {running.map((quest) => (
          <WeeklyTile
            {...rest}
            key={quest.name}
            level={offerNamed(book, quest.name)?.level ?? null}
            quest={quest}
            standing={weeklyReady(quest) ? 'ready' : 'open'}
            {...factsOf(quest)}
          />
        ))}
        {offers.map((offer) => (
          <WeeklyTile
            {...rest}
            key={offer.name}
            standing="offer"
            {...factsOf(offer)}
            level={offer.level}
          />
        ))}
        {later.map((offer) => (
          <WeeklyTile
            {...rest}
            key={offer.name}
            standing="later"
            {...factsOf(offer)}
            level={offer.level}
          />
        ))}
        {claimed.map((quest) => (
          <WeeklyTile
            {...rest}
            key={quest.name}
            level={null}
            standing="claimed"
            {...factsOf(quest)}
          />
        ))}
      </ul>
    </section>
  );
}

const factsOf = (entry: WeeklyQuest | WeeklyOffer) => ({
  name: entry.name,
  giver: entry.giver,
  reward: entry.reward,
  ends: entry.ends,
  starts: 'starts' in entry ? entry.starts : null
});

/** The day it ends or starts, and how far off that is; the server states no hour. */
function dayWords(
  ends: string | null,
  starts: string | null
): { words: string; near: boolean } | null {
  if (starts !== null) return { words: t('cards.weekly.starts', { day: starts }), near: false };
  if (ends === null) return null;
  const now = Date.now();
  const day = weeklyDay(ends, now);
  if (day === null) return { words: t('cards.weekly.ends', { day: ends }), near: false };
  const local = new Date(now);
  const today = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate());
  const left = Math.round((day - today) / DAY_MS);
  const words =
    left < 0
      ? t('cards.weekly.ended', { day: ends })
      : left === 0
        ? t('cards.weekly.endsToday', { day: ends })
        : left === 1
          ? t('cards.weekly.endsIn.one', { day: ends, count: left })
          : t('cards.weekly.endsIn.many', { day: ends, count: left });
  return { words, near: left <= 1 };
}

interface WeeklyTileProps extends Omit<WeeklyShelfProps, 'book'> {
  name: string;
  giver: string | null;
  reward: string | null;
  ends: string | null;
  starts: string | null;
  level: number | null;
  standing: Standing;
  /** The quest itself, once it is started. */
  quest?: WeeklyQuest;
}

function WeeklyTile({
  name,
  giver,
  reward,
  ends,
  starts,
  level,
  standing,
  quest,
  port,
  run,
  onStop,
  party,
  ground
}: WeeklyTileProps): React.JSX.Element {
  const mine = run !== null && run.name === name && run.block === null && run.status !== 'idle';
  const press = useRunPress((along) => port.run(name, along), run, mine, party);
  const [open, setOpen] = useState(false);
  const { plan, failed } = useWeeklyPlan(port, open ? name : null, ground, quest);
  const day = standing === 'claimed' ? null : dayWords(ends, starts);
  const canRun = standing === 'ready' || standing === 'open' || standing === 'offer';
  const done = quest === undefined ? 0 : quest.tasks.length - weeklyOwed(quest).length;
  return (
    <li className="quest-tile tile weekly-tile" data-state={TONE[standing]}>
      <header className="quest-tile-head">
        <span aria-hidden="true" className="quest-tile-glyph">
          <Icon name={GLYPH[standing]} />
        </span>
        <span className="weekly-name" title={name}>
          {name}
        </span>
      </header>

      {standing !== 'claimed' && (
        <p className="weekly-meta">
          {giver !== null && (
            <span className="weekly-giver">
              <Icon name="user" />
              {giver}
            </span>
          )}
          {day !== null && (
            <span className={day.near ? 'chip warn' : 'chip quiet'}>{day.words}</span>
          )}
        </p>
      )}
      {level !== null && (
        <p className="quest-tile-why from-medium">{t('cards.weekly.level', { level })}</p>
      )}

      {quest !== undefined && quest.tasks.length > 0 && (
        <>
          <div className="quest-tile-progress">
            <StepBar done={done} total={quest.tasks.length} />
            <span className="quest-tile-count">
              {done}/{quest.tasks.length}
            </span>
          </div>
          <ul className="weekly-tasks from-medium">
            {quest.tasks.map((task) => (
              <TaskRow key={task.text} task={task} />
            ))}
          </ul>
        </>
      )}
      {standing === 'ready' && giver !== null && (
        <p className="weekly-ready">{t('cards.weekly.ready', { giver })}</p>
      )}

      {canRun && (
        <div className="quest-tile-next">
          <button
            aria-expanded={open}
            className="quest-plan-btn"
            onClick={() => setOpen((now) => !now)}
            onMouseDown={keepFocus}
            title={t('cards.weekly.planTitle')}
            type="button"
          >
            {t('cards.quests.plan.button')}
          </button>
          {press.running ? (
            <button
              className="quest-plan-btn"
              disabled={onStop === null}
              onClick={() => onStop?.()}
              onMouseDown={keepFocus}
              title={t('terminal.questRun.stopTitle')}
              type="button"
            >
              <Icon name="stop" size={12} />
              {t('terminal.questRun.stop')}
            </button>
          ) : (
            <button
              className="quest-plan-btn quest-plan-run"
              disabled={press.starting}
              onClick={press.press}
              onMouseDown={keepFocus}
              title={t('cards.weekly.runTitle')}
              type="button"
            >
              {press.starting ? t('cards.quests.plan.runStarting') : t('cards.quests.plan.run')}
            </button>
          )}
        </div>
      )}
      {press.choosing && <RunAlong onCancel={press.cancel} onGo={press.go} party={party} />}
      {press.refused !== null && (
        <p className="quiet-note">{t('cards.quests.plan.runRefused', { reason: press.refused })}</p>
      )}
      {mine && run.status === 'stopped' && run.reason !== null && (
        <p className="quiet-note">{run.reason}</p>
      )}
      {open && canRun && <PlanSteps failed={failed} plan={plan} />}

      {reward !== null && (
        <footer className="quest-tile-pays">
          <span className="chip quiet cased weekly-reward">
            <Icon name="coins" />
            {reward}
          </span>
        </footer>
      )}
    </li>
  );
}

function TaskRow({ task }: { task: WeeklyTask }): React.JSX.Element {
  const counted = task.want > 1 || task.act.kind !== 'ask';
  return (
    <li className="weekly-task" data-done={task.done ? 'true' : 'false'}>
      <Icon name={task.done ? 'check' : TASK_GLYPH[task.act.kind]} />
      <span className="weekly-task-words">{task.text}</span>
      {counted && (
        <span
          className="quest-tile-count"
          title={task.done ? undefined : t('cards.weekly.countTitle')}
        >
          {task.have}/{task.want}
        </span>
      )}
      {counted && !task.done && task.want > 1 && <StepBar done={task.have} total={task.want} />}
    </li>
  );
}

function PlanSteps({
  plan,
  failed
}: {
  plan: WeeklyPlan | null;
  failed: string | null;
}): React.JSX.Element {
  if (failed !== null) return <p className="quiet-note">{failed}</p>;
  if (plan === null) return <p className="quiet-note">{t('cards.weekly.planning')}</p>;
  if (plan.refusal !== null) return <p className="quiet-note">{plan.refusal}</p>;
  return (
    <ol className="weekly-plan">
      {plan.steps.map((step, index) => (
        <li key={`${step.kind}:${step.task ?? ''}:${index}`}>
          <span className="weekly-plan-act">{weeklyStepWords(step, t)}</span>
          {step.at !== null && (
            <span className="weekly-plan-at">
              {step.moves === null
                ? step.at.place
                : t('cards.weekly.at', { place: step.at.place, moves: step.moves })}
            </span>
          )}
        </li>
      ))}
      {plan.left.map(({ task, why }) => (
        <li className="weekly-plan-left" key={task}>
          <span className="weekly-plan-act">{task}</span>
          <span className="weekly-plan-at">
            <Icon name="alertTriangle" />
            {why}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** The plan of an open tile, asked again as the room it starts from or the quest changes. */
function useWeeklyPlan(
  port: WeeklyPort,
  name: string | null,
  ground: string | null,
  quest: WeeklyQuest | undefined
): { plan: WeeklyPlan | null; failed: string | null } {
  const [plan, setPlan] = useState<WeeklyPlan | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Which tasks are owed and not how far along: a count moves on every kill.
  const owed =
    quest === undefined
      ? ''
      : weeklyOwed(quest)
          .map(({ text }) => text)
          .join('|');
  useEffect(() => {
    if (name === null) return;
    let stale = false;
    port
      .plan(name)
      .then((answer) => {
        if (stale) return;
        setPlan(answer);
        setFailed(null);
      })
      .catch((error: unknown) => {
        if (!stale) setFailed(errorMessage(error));
      });
    return () => {
      stale = true;
    };
  }, [port, name, ground, owed]);
  return { plan, failed };
}

/** What the shelf shows, for the card's copy. */
export function weeklyCopyText(book: WeeklyBook): string {
  const rows = [
    ...book.quests.map((quest) => ({ ...quest, tasks: quest.tasks })),
    ...book.offers
      .filter((offer) => !book.quests.some((quest) => quest.name === offer.name))
      .map((offer) => ({ ...offer, tasks: [] as WeeklyTask[] }))
  ];
  if (rows.length === 0) return '';
  return [
    t('cards.weekly.head'),
    ...rows.flatMap((row) => [
      [
        row.name,
        row.giver,
        dayWords(row.ends, 'starts' in row ? row.starts : null)?.words,
        row.reward
      ]
        .filter((part) => part !== null && part !== undefined)
        .join(' · '),
      ...row.tasks.map((task) => `  ${task.text}: ${task.have}/${task.want}`)
    ])
  ].join('\n');
}

export default memo(WeeklyShelf);
