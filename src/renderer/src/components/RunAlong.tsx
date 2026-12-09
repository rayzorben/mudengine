import { useState } from 'react';

import Icon from './Icon';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';

/**
 * Which party members a quest run takes along, asked when a leader presses
 * Run it (Ray, 2026-12-09). Every member starts picked. A picked member is
 * asked whether they carry what each step takes and is told each ask
 * (`QuestParty` in main). Drawn by the plan's head and a quest tile.
 */
export default function RunAlong({
  party,
  onGo,
  onCancel
}: {
  party: readonly string[];
  onGo(along: readonly string[]): void;
  onCancel(): void;
}): React.JSX.Element {
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set());
  const along = party.filter((who) => !left.has(who));
  const toggle = (who: string): void =>
    setLeft((now) => {
      const next = new Set(now);
      if (!next.delete(who)) next.add(who);
      return next;
    });
  return (
    <div className="quest-run-along" role="group" aria-label={t('cards.quests.along.head')}>
      <p className="quest-run-along-head">
        <Icon name="users" />
        {t('cards.quests.along.head')}
      </p>
      <div className="quest-run-along-members">
        {party.map((who) => (
          <button
            aria-pressed={!left.has(who)}
            className="chip pick"
            key={who}
            onClick={() => toggle(who)}
            onMouseDown={keepFocus}
            type="button"
          >
            {who}
          </button>
        ))}
      </div>
      <p className="quiet-note">{t('cards.quests.along.note')}</p>
      <div className="quest-run-along-actions">
        <button
          className="quest-plan-btn quest-plan-run"
          onClick={() => onGo(along)}
          onMouseDown={keepFocus}
          type="button"
        >
          {along.length === 0
            ? t('cards.quests.along.runAlone')
            : along.length === 1
              ? t('cards.quests.along.run.one')
              : t('cards.quests.along.run.many', { count: along.length })}
        </button>
        <button className="quest-plan-btn" onClick={onCancel} onMouseDown={keepFocus} type="button">
          {t('cards.quests.along.cancel')}
        </button>
      </div>
    </div>
  );
}
