/**
 * The route panel's Legs view: the way on screen split by area (`areasOf`),
 * one line each of what it holds and its worst lair on the right. A leg opens
 * to its rooms, drawn by `RouteSteps`. See `mudengine-ui` › `parts/map.md`,
 * *The route panel has three views*.
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import RouteSteps, { type RouteStepsProps } from './RouteSteps';
import { keepFocus } from '../lib/focus';
import { GRADE_TONE, shareGrade } from '../lib/route';
import { t } from '../lib/i18n';
import { areasBetween, factsOf, type StretchFacts } from '../lib/routeViews';
import { DIRECTION_NAME, type Route } from '@shared/world';

interface RouteLegsProps {
  /** The way on screen. */
  shown: Route;
  /** What a leg's rooms are drawn with, less the stretch. */
  steps: Omit<RouteStepsProps, 'steps' | 'from' | 'to'>;
  /** What the way stops for, each a row of its own between the legs either side of it. */
  stops: readonly LegStop[];
}

/** A row the way stops at: drawn after `after` of its steps, where a leg ends for it. */
export interface LegStop {
  key: number;
  after: number;
  row: ReactNode;
}

/** The leg's one line: lairs, those nobody weighed, room spells, then each gate by its chip's word. */
function factLine(facts: StretchFacts): string {
  const parts = [
    facts.lairs === 0
      ? null
      : facts.lairs === 1
        ? t('cards.route.legs.lairOne')
        : t('cards.route.legs.lairMany', { count: facts.lairs }),
    facts.unweighed === 0
      ? null
      : facts.unweighed === 1
        ? t('cards.route.keptOut.unweighed.one')
        : t('cards.route.keptOut.unweighed.many', { count: facts.unweighed }),
    facts.spells === 0
      ? null
      : facts.spells === 1
        ? t('cards.route.legs.spellOne')
        : t('cards.route.legs.spellMany', { count: facts.spells }),
    ...facts.gates
  ];
  const said = parts.filter((part) => part !== null);
  return said.length === 0 ? t('cards.route.legs.nothing') : said.join(' · ');
}

export default function RouteLegs({ shown, steps, stops }: RouteLegsProps) {
  const areas = useMemo(
    () =>
      areasBetween(
        shown.steps,
        stops.map((stop) => stop.after)
      ),
    [shown, stops]
  );
  const stopRows = (after: number): ReactNode =>
    stops
      .filter((stop) => stop.after === after)
      .map((stop) => (
        <li className="route-leg route-leg-stop" key={`stop-${stop.key}`}>
          {stop.row}
        </li>
      ));
  /** Legs opened to their rooms, by first step; a new way on screen closes them. */
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  useEffect(() => setOpen(new Set()), [shown]);
  return (
    <ol className="route-legs">
      {areas.map((area) => {
        const legSteps = shown.steps.slice(area.from, area.to + 1);
        const facts = factsOf(legSteps);
        const opened = open.has(area.from);
        const grade = shareGrade(facts.worst, facts.deadly);
        const risk = grade === null ? undefined : GRADE_TONE[grade];
        return (
          <Fragment key={area.from}>
            {stopRows(area.from)}
            <li className="route-leg" data-open={opened ? 'true' : 'false'}>
              <button
                aria-expanded={opened}
                className="lookup route-leg-head"
                onClick={() =>
                  setOpen((current) => {
                    const next = new Set(current);
                    if (next.has(area.from)) next.delete(area.from);
                    else next.add(area.from);
                    return next;
                  })
                }
                onMouseDown={keepFocus}
                type="button"
              >
                <span className="route-leg-name">{area.name}</span>
                <span className="route-leg-size">
                  {legSteps.length === 1
                    ? t('cards.route.legs.roomOne')
                    : t('cards.route.legs.roomMany', { count: legSteps.length })}
                  {facts.heading !== null && ` · ${DIRECTION_NAME[facts.heading]}`}
                </span>
                <span className="route-leg-risk" data-tone={risk}>
                  {facts.deadly
                    ? t('cards.route.stepDeadly')
                    : facts.worst === null
                      ? ''
                      : t('cards.route.legs.worst', { percent: Math.round(facts.worst * 100) })}
                </span>
                <span className="route-leg-facts">{factLine(facts)}</span>
              </button>
              {opened && (
                <RouteSteps {...steps} from={area.from} steps={shown.steps} to={area.to} />
              )}
            </li>
          </Fragment>
        );
      })}
      {stopRows(shown.steps.length)}
    </ol>
  );
}
