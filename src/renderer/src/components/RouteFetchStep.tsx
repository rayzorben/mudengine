/**
 * Getting an item, drawn as a step of the way in the route panel: what is
 * fetched, where, a switch that is on until the reader turns it off, and for
 * a room spell the items that would do, to pick one. A fetch the way needs
 * (`FetchStop.required`) has its switch on and held. The state is the
 * panel's (`FetchChoices`). See `mudengine-ui` › `parts/map.md`, *Getting an
 * item is a step of the way*.
 */
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import {
  fetchOn,
  fetchPick,
  type FetchChoice,
  type FetchChoices,
  type FetchStop
} from '../lib/routeFetch';

interface RouteFetchStepProps {
  stop: FetchStop;
  choices: FetchChoices;
  onSwitch(stop: FetchStop, on: boolean): void;
  onPick(stop: FetchStop, item: number): void;
}

/** Where the plan gets the item, and after how much of the way. */
function plannedWords(stop: FetchStop): string | null {
  const planned = stop.planned;
  if (planned === null) return null;
  const { roomName } = planned;
  const how =
    planned.how === 'kill'
      ? t('cards.route.fetch.kill', { monster: planned.monster, roomName })
      : planned.how === 'buy'
        ? t('cards.route.fetch.buy', { roomName })
        : t('cards.route.fetch.ask', { roomName });
  const after =
    planned.after === 0
      ? null
      : planned.after === 1
        ? t('cards.route.fetch.after.one')
        : t('cards.route.fetch.after.many', { count: planned.after });
  return after === null ? how : `${how} · ${after}`;
}

/** The counter that sells an item and how far off it is; null where main named none. */
function counterWords(choice: FetchChoice): string | null {
  const counter = choice.counter;
  if (counter === undefined) return null;
  const away =
    counter.moves === 1
      ? t('cards.route.fetch.away.one')
      : t('cards.route.fetch.away.many', { count: counter.moves });
  return `${t('cards.route.fetch.counter', { shop: counter.shop, roomName: counter.roomName })} · ${away}`;
}

export default function RouteFetchStep({ stop, choices, onSwitch, onPick }: RouteFetchStepProps) {
  const on = fetchOn(stop, choices);
  const picked = fetchPick(stop, choices);
  const choosing = stop.choices.length > 1;
  // The plan's own words for the item it fetches; a counter's for another that would do.
  const whereOf = (choice: FetchChoice): string | null =>
    choice.id === stop.item.id
      ? (plannedWords(stop) ?? counterWords(choice))
      : counterWords(choice);
  const where = whereOf(picked);
  return (
    <div className="route-fetch-step" data-item={picked.id} data-on={on ? 'true' : 'false'}>
      <div className="route-fetch-head">
        <span className="route-fetch-title">
          {choosing && stop.spell !== null
            ? t('cards.route.fetch.titleFor', { spellName: stop.spell })
            : t('cards.route.fetch.title', { itemName: picked.name })}
        </span>
        <input
          aria-label={t('cards.route.fetch.switchAria', { itemName: picked.name })}
          checked={on}
          className="switch"
          disabled={stop.required}
          onChange={(event) => onSwitch(stop, event.target.checked)}
          onMouseDown={keepFocus}
          title={stop.required ? t('cards.route.collectRequiredTooltip') : undefined}
          type="checkbox"
        />
      </div>
      {!on ? (
        <div className="route-fetch-where">{t('cards.route.fetch.skipped')}</div>
      ) : choosing ? (
        <div
          aria-label={t('cards.route.fetch.choicesAria', { spellName: stop.spell ?? '' })}
          className="route-fetch-picks"
          role="radiogroup"
        >
          {stop.choices.map((choice) => {
            const words = whereOf(choice);
            return (
              <button
                aria-checked={choice.id === picked.id}
                className="route-fetch-pick"
                data-item={choice.id}
                key={choice.id}
                onClick={() => onPick(stop, choice.id)}
                onMouseDown={keepFocus}
                role="radio"
                type="button"
              >
                <span>{choice.name}</span>
                {words !== null && <span className="route-fetch-where">{words}</span>}
              </button>
            );
          })}
        </div>
      ) : (
        where !== null && <div className="route-fetch-where">{where}</div>
      )}
    </div>
  );
}
