/**
 * The ways to a room, as a rail of cards down the route panel's left side:
 * one each, tinted by how survivable walking it is, its steps the largest
 * figure, then how many more that is than the fewest, its chance of coming
 * through, what its lairs cost and what it gets or crosses. The card of the
 * way on screen is pressed and says so; pressing another puts that way on
 * screen. Nothing is walked by a card. See `mudengine-ui` › `parts/map.md`,
 * *The ways are a rail of cards*.
 */
import Icon, { type IconName } from './Icon';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { percent } from '../lib/outlook';
import { GRADE_TONE, shareGrade } from '../lib/route';
import { wayName, type Way } from '../lib/routeViews';
import type { WayCard } from '../lib/routeWays';

interface RouteWaysProps {
  cards: readonly WayCard[];
  /** The way on screen. */
  chosen: Way;
  onChoose(way: Way): void;
  /** Why no way goes round what the plan crosses (`roundRefusal`); null where one does. */
  noRound: readonly string[] | null;
  /** Whether main is still planning the other ways, which land as more cards. */
  planning: boolean;
  /** Why the other ways could not be planned; null where they could, or are still being. */
  failed: string | null;
}

interface WayChip {
  key: string;
  tone: 'bad' | 'warn' | 'off';
  words: string;
  icon?: IconName;
  title?: string;
}

/**
 * A card's chips: what keeps the character off it, the room that kills or its
 * worst lair, its lairs, then what it gets, spends and crosses.
 */
function chipsOf({ facts, gets, uses, through, throughAt, closedBy }: WayCard): WayChip[] {
  const chips: WayChip[] = (closedBy ?? []).map((words, index) => ({
    key: `closed-${index}`,
    tone: 'bad',
    icon: 'alertOctagon',
    words
  }));
  const grade = shareGrade(facts.worst, facts.deadly);
  if (facts.deadly) chips.push({ key: 'worst', tone: 'bad', words: t('cards.route.stepDeadly') });
  else if (facts.worst !== null)
    chips.push({
      key: 'worst',
      tone: (grade === null ? undefined : GRADE_TONE[grade]) ?? 'off',
      words: t('cards.route.ways.worst', { percent: Math.round(facts.worst * 100) })
    });
  if (facts.lairs > 0)
    chips.push({
      key: 'lairs',
      tone: 'off',
      words:
        facts.lairs === 1
          ? t('cards.route.legs.lairOne')
          : t('cards.route.legs.lairMany', { count: facts.lairs })
    });
  // A lair nobody weighed is said as that, never as no lairs.
  if (facts.unweighed > 0)
    chips.push({
      key: 'unweighed',
      tone: 'off',
      icon: 'help',
      words:
        facts.unweighed === 1
          ? t('cards.route.keptOut.unweighed.one')
          : t('cards.route.keptOut.unweighed.many', { count: facts.unweighed })
    });
  if (facts.lairs === 0 && facts.unweighed === 0)
    chips.push({ key: 'lairs', tone: 'off', words: t('cards.route.keptOut.noLairs') });
  if (gets !== null)
    chips.push({
      key: 'gets',
      tone: 'warn',
      icon: 'key',
      words: t('cards.route.fetch.title', { itemName: gets })
    });
  if (uses !== null)
    chips.push({
      key: 'uses',
      tone: 'off',
      icon: 'bolt',
      words: t('cards.route.ways.uses', { itemList: uses })
    });
  if (through.length > 0)
    chips.push({
      key: 'through',
      tone: 'bad',
      icon: 'alertTriangle',
      words: t('cards.route.keptOut.through', { wordList: through.join(', ') }),
      // The room each way in leaves, so a crossing at an unexpected vortex is in view (todo 806).
      title: t('cards.route.keptOut.crossesAt', {
        roomList: throughAt.map((room) => room ?? t('cards.route.keptOut.hereRoom')).join(', ')
      })
    });
  return chips;
}

export default function RouteWays({
  cards,
  chosen,
  onChoose,
  noRound,
  planning,
  failed
}: RouteWaysProps) {
  if (cards.length === 0) return null;
  // *Fewest steps* is said only where another card takes more.
  const differ = cards.some((card) => card.more > 0);
  return (
    <div aria-label={t('cards.route.ways.ask')} className="route-ways" role="group">
      <span className="route-choice-ask">{t('cards.route.ways.ask')}</span>
      {cards.map((card) => {
        const on = card.way === chosen;
        const steps = card.route.steps.length;
        const closed = card.closedBy !== null;
        return (
          <button
            aria-pressed={on}
            className="route-way route-way-card"
            data-level={closed ? 'closed' : (card.level ?? 'unread')}
            data-way={card.way}
            key={card.way}
            onClick={() => onChoose(card.way)}
            onMouseDown={keepFocus}
            title={on ? undefined : t('cards.route.otherWayTooltip')}
            type="button"
          >
            <span className="route-way-name">{wayName(card.way)}</span>
            <span className="route-way-steps">
              <strong>{steps}</strong>{' '}
              {steps === 1 ? t('cards.route.ways.steps.one') : t('cards.route.ways.steps.many')}
              {!closed && (card.more > 0 || differ) && (
                <span className="route-way-cost">
                  {card.more === 0
                    ? t('cards.route.ways.fewest')
                    : card.more === 1
                      ? t('cards.route.ways.more.one')
                      : t('cards.route.ways.more.many', { count: card.more })}
                </span>
              )}
            </span>
            {/* A way nothing walks has no chance to show; it says so instead. */}
            {closed ? (
              <span className="route-way-closed">{t('cards.route.ways.closed')}</span>
            ) : (
              // The chance of coming through, as the bar every card is tinted by.
              <span className="route-way-odds">
                <span aria-hidden="true" className="route-way-meter">
                  {card.survives !== null && (
                    <span style={{ inlineSize: `${percent(card.survives)}%` }} />
                  )}
                </span>
                {card.survives === null
                  ? t('cards.route.ways.survivesUnread')
                  : t('cards.route.ways.survives', { percent: percent(card.survives) })}
              </span>
            )}
            <span className="route-way-chips">
              {chipsOf(card).map((chip) => (
                <span className={`chip ${chip.tone}`} key={chip.key} title={chip.title}>
                  {chip.icon !== undefined && <Icon name={chip.icon} />}
                  {chip.words}
                </span>
              ))}
            </span>
            {on && (
              <span className="route-way-going">
                <Icon name={closed ? 'eye' : 'check'} />
                {closed ? t('cards.route.ways.shown') : t('cards.route.ways.going')}
              </span>
            )}
          </button>
        );
      })}
      {/* The other ways land as more cards; said only once the wait is long enough to see. */}
      {planning && (
        <span className="route-planning route-ways-planning" role="status">
          <span aria-hidden="true" className="dot planning" />
          {t('cards.route.ways.planning')}
        </span>
      )}
      {failed !== null && (
        <span className="route-ways-failed" role="status">
          {t('cards.route.ways.failed', { reason: failed })}
        </span>
      )}
      {noRound !== null && (
        <div className="route-no-round">
          <strong>{t('cards.route.keptOut.noRound')}</strong>
          {noRound.length > 0 && <span>{noRound.join('; ')}</span>}
        </div>
      )}
    </div>
  );
}
