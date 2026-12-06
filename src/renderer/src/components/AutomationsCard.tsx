import { memo, useCallback, useState } from 'react';

import BentoCard, { type CardChrome } from './BentoCard';
import HouseReportView from './HouseReportView';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { SessionId } from '@shared/ipc';
import type { DigStatus, DigView, SortStatus, SortView, TaskId, TaskView } from '@shared/tasks';

export interface AutomationsCardProps extends CardChrome {
  session: SessionId;
  tasks: readonly TaskView[];
}

/** A task's state in words, and the chip's tone. */
interface StatusChip {
  words: string;
  tone: 'on' | 'warn' | 'off' | 'info';
}

/** The dig's state in words, and the chip's tone. */
function digStatus(status: DigStatus): StatusChip {
  switch (status) {
    case 'off':
      return { words: t('cards.automations.dig.status.off'), tone: 'off' };
    case 'counting':
      return { words: t('cards.automations.dig.status.counting'), tone: 'info' };
    case 'digging':
      return { words: t('cards.automations.dig.status.digging'), tone: 'on' };
    case 'fighting':
      return { words: t('cards.automations.dig.status.fighting'), tone: 'info' };
    case 'unfought':
      return { words: t('cards.automations.dig.status.unfought'), tone: 'warn' };
    case 'resting':
      return { words: t('cards.automations.dig.status.resting'), tone: 'info' };
    case 'climbing':
      return { words: t('cards.automations.dig.status.climbing'), tone: 'info' };
    case 'unswitched':
      return { words: t('cards.automations.dig.status.unswitched'), tone: 'warn' };
    case 'no-ground':
      return { words: t('cards.automations.dig.status.noGround'), tone: 'warn' };
    case 'done':
      return { words: t('cards.automations.dig.status.done'), tone: 'off' };
    case 'refused':
      return { words: t('cards.automations.dig.status.refused'), tone: 'warn' };
    default: {
      const never: never = status;
      return never;
    }
  }
}

/** The sort's state in words, and the chip's tone. */
function sortStatus(status: SortStatus): StatusChip {
  switch (status) {
    case 'off':
      return { words: t('cards.automations.sort.status.off'), tone: 'off' };
    case 'walking':
      return { words: t('cards.automations.sort.status.walking'), tone: 'info' };
    case 'searching':
      return { words: t('cards.automations.sort.status.searching'), tone: 'info' };
    case 'dropping':
      return { words: t('cards.automations.sort.status.dropping'), tone: 'on' };
    case 'taking':
      return { words: t('cards.automations.sort.status.taking'), tone: 'on' };
    case 'dumping':
      return { words: t('cards.automations.sort.status.dumping'), tone: 'warn' };
    default: {
      const never: never = status;
      return never;
    }
  }
}

type OnSwitch = (id: TaskId, on: boolean) => void;

interface TaskHeadProps {
  task: TaskView;
  name: string;
  status: StatusChip;
  onSwitch: OnSwitch;
}

interface TaskRowProps {
  task: TaskView;
  session: SessionId;
  onSwitch: OnSwitch;
}

interface SortRowProps {
  sort: SortView;
  session: SessionId;
  onSwitch: OnSwitch;
}

/** One task's row: its name, where it stands, its switch and its figures. */
function TaskRow({ task, session, onSwitch }: TaskRowProps) {
  switch (task.id) {
    case 'treasure-dig':
      return <DigRow dig={task} onSwitch={onSwitch} />;
    case 'house-sort':
      return <SortRow onSwitch={onSwitch} session={session} sort={task} />;
    default: {
      const never: never = task;
      return never;
    }
  }
}

/** A row's first line: the task's name, the chip saying where it stands, and its switch. */
function TaskHead({ task, name, status, onSwitch }: TaskHeadProps) {
  return (
    <div className="task-head">
      <span className="task-name">{name}</span>
      <span className={`chip ${status.tone}`} data-status={task.status}>
        {status.words}
      </span>
      <button
        aria-pressed={task.on}
        className="chip pick task-switch"
        data-action="switch-task"
        onClick={() => onSwitch(task.id, !task.on)}
        onMouseDown={keepFocus}
        title={task.on ? t('cards.automations.switchOff') : t('cards.automations.switchOn')}
        type="button"
      >
        {task.on ? t('cards.automations.on') : t('cards.automations.off')}
      </button>
    </div>
  );
}

function SortRow({ sort, session, onSwitch }: SortRowProps) {
  const [reporting, setReporting] = useState(false);
  return (
    <section className="task-row" data-task={sort.id}>
      <TaskHead
        name={t('cards.automations.sort.name')}
        onSwitch={onSwitch}
        status={sortStatus(sort.status)}
        task={sort}
      />
      <p className="task-about">{t('cards.automations.sort.about')}</p>
      <button
        aria-expanded={reporting}
        aria-pressed={reporting}
        className="chip pick house-report-toggle"
        data-action="house-report"
        onClick={() => setReporting((was) => !was)}
        onMouseDown={keepFocus}
        type="button"
      >
        {t('cards.automations.report.toggle')}
      </button>
      {reporting ? (
        <HouseReportView session={session} stamp={`${sort.status}:${sort.lap}:${sort.moved}`} />
      ) : null}
      {sort.on ? (
        <div className="readout-box">
          <dl className="readout columns">
            <dt>{t('cards.automations.sort.lap')}</dt>
            <dd>{sort.lap}</dd>
            <dt>{t('cards.automations.sort.moved')}</dt>
            <dd>{sort.moved}</dd>
            <dt>{t('cards.automations.sort.carried')}</dt>
            <dd>{sort.carried}</dd>
          </dl>
        </div>
      ) : null}
    </section>
  );
}

function DigRow({ dig, onSwitch }: { dig: DigView; onSwitch: OnSwitch }) {
  const unknown = t('cards.automations.unknown');
  return (
    <section className="task-row" data-task={dig.id}>
      <TaskHead
        name={t('cards.automations.dig.name')}
        onSwitch={onSwitch}
        status={digStatus(dig.status)}
        task={dig}
      />
      <p className="task-about">{t('cards.automations.dig.about')}</p>
      {dig.detail === null ? null : <p className="task-detail">{dig.detail}</p>}
      <div className="readout-box">
        <dl className="readout columns">
          <dt>{t('cards.automations.dig.spades')}</dt>
          <dd>{dig.spades === null ? unknown : dig.spades}</dd>
          <dt>{t('cards.automations.dig.dug')}</dt>
          <dd>{dig.dug}</dd>
          <dt>{t('cards.automations.dig.falls')}</dt>
          <dd>{dig.falls}</dd>
          <dt>{t('cards.automations.dig.finds')}</dt>
          <dd className="span">
            {dig.finds.length === 0 ? t('cards.automations.dig.noFinds') : dig.finds.join(', ')}
          </dd>
        </dl>
      </div>
    </section>
  );
}

/**
 * The automations a player switches on and off for this character (the
 * treasure dig, the ganghouse sort). A switch asks main, which turns the master switch on
 * if it was off and says why if it would not switch; the answer is drawn under
 * the rows until the next press.
 */
function AutomationsCard({ session, tasks, ...chrome }: AutomationsCardProps) {
  const [refusal, setRefusal] = useState<string | null>(null);
  const onSwitch = useCallback(
    (id: TaskId, on: boolean) => {
      setRefusal(null);
      void window.mudengine.setTask(session, id, on).then(setRefusal);
    },
    [session]
  );
  return (
    <BentoCard {...chrome} className="automations-card" title={t('cards.automations.title')}>
      {tasks.map((task) => (
        <TaskRow key={task.id} onSwitch={onSwitch} session={session} task={task} />
      ))}
      {refusal === null ? null : (
        <p className="task-detail" role="status">
          {refusal}
        </p>
      )}
    </BentoCard>
  );
}

export default memo(AutomationsCard);
