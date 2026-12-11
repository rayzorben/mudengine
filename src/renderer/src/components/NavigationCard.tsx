import { memo, useEffect, useMemo, useState, type CSSProperties } from 'react';

import BentoCard, { type CardAction, type CardChrome, type CardTab } from './BentoCard';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { checkedExp, type CharacterState } from '@shared/character';
import { expRateSince, loopIsResting, type LoopProgress } from '@shared/loops';
import { expectedFromWords } from '@shared/hunting';
import type { RoundTiming } from '@shared/roundTiming';
import { compact } from '../lib/rates';
import Icon from './Icon';
import Kpi from './viz/Kpi';
import LoadLines from './LoadLines';
import LoopTiles from './LoopTiles';
import Select from './Select';
import LapRing from './viz/LapRing';
import Ring from './viz/Ring';
import { movementOf, navigationFace } from '@shared/movement';
import {
  isAfflictionHold,
  waitingForParty,
  walkIsResting,
  type AfflictionHold,
  type PartyShort,
  type PartyShortChoice,
  type WalkProgress
} from '@shared/walk';
import { tuning } from '../lib/tuning';

export interface NavigationCardProps extends CardChrome {
  walk: WalkProgress;
  loop: LoopProgress;
  character: CharacterState;
  /** The measured round and step, for what the load costs the loop (`LoadLines`). */
  rounds: RoundTiming | null;
  /**
   * The character's own loops, to pick one to run. Null on a pinned float,
   * whose list belongs to the shown character: with nothing to pick from the
   * card offers no picker, and its controls still address its own character.
   */
  loops: ReadonlyArray<{ name: string; stops: number }> | null;
  /**
   * Opens the route panel on a room the walk names — the map's own control.
   * Null on a pinned float, whose route panel belongs to the shown character:
   * with nothing to open, the names stay text rather than becoming a control
   * bound to nowhere.
   */
  onChoose: ((map: number, room: number) => void) | null;
  /**
   * Play. The argument is what the picker says: a lap by name, or null for the
   * resume entry, which means *pick back up whatever is stopped*. Main decides
   * which of the two that is; see `SessionManager.startMoving`.
   */
  onStart(loop: string | null): void;
  /** Stop, whichever of the two is running. The place is kept. */
  onStop(): void;
  /** Stop waiting for the party behind a portal and walk on (todo 849). */
  onWalkOn(): void;
  /** The answer to a party member without an item an exit asks of everyone (`WalkProgress.partyShort`). */
  onPartyShort(choice: PartyShortChoice): void;
  onReverseLoop(): void;
}

/**
 * Where the character is going — **one face, because it is doing one thing**.
 *
 * Two cards until 2026-08-31, then one card with two faces, and one face since
 * 2026-09-11. The faces were the last of the old shape: `ROUTE` and `LOOP` were
 * both drawn whatever the character was doing, each with transport controls of
 * its own, so *stop* meant one thing on one crumb and another on the other and
 * the card never said plainly which of them was happening.
 *
 * A player has three words for this and the card now uses them: **routing**,
 * **looping**, **stopped**. `navigationFace` (`src/shared/movement.ts`) answers
 * which, and the card draws that one and no other — looping hides the route,
 * routing hides the lap, and neither says *Not currently moving*. A loop's legs
 * between stops are drawn as the lap, since a card reporting them as routes
 * would report the client's own footwork; the walk out to the first stop is
 * drawn as routing, because until then there is no lap to report.
 *
 * The transport is the movement's: play or stop in the heading beside the
 * chip naming the state they change, with reverse beside them on a bounce loop
 * (todo 05). There is no pause: a stop keeps its place, and pressing play
 * picks it back up from wherever the character has got to.
 *
 * The picker is **what play will move** — whatever is stopped, then the laps —
 * so there is one control and one meaning wherever the card is, and a lap is
 * still one press away from a route that ended at a shut door.
 */
function NavigationCard({
  walk,
  loop,
  character,
  rounds,
  loops,
  onChoose,
  onStart,
  onStop,
  onWalkOn,
  onPartyShort,
  onReverseLoop,
  ...chrome
}: NavigationCardProps) {
  const movement = movementOf(walk, loop);
  // A lap walking out to its loop is drawn as the route there (`navigationFace`).
  const face = navigationFace(walk, loop);
  const running = loop.status === 'running';
  const live = face === 'loop';
  const walking = walk.status === 'walking';

  /*
   * A one-second tick while a loop runs or a route is walked, since the
   * loop's run time and the time to arrival both move between pushes. It
   * stops with the movement, so a character standing still shows no clock
   * counting.
   */
  const ticking = running || walking;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), tuning().clockTickMs);
    return () => window.clearInterval(id);
  }, [ticking]);

  /*
   * Held by value: the card redraws on every tick, the steps far less often.
   * No route is no share and a dash, never `0 left`; the arc is the accent
   * only while the walk is walking.
   */
  const through = walk.total > 0 ? Math.min(1, walk.done / walk.total) : null;
  const left = walk.total > 0 ? Math.max(0, walk.total - walk.done) : null;
  // The centre counts to the next stop where the walk has one, else to the destination.
  const stopLeft = walk.stop?.left ?? null;
  const walkArcs = useMemo(
    () => [
      { fraction: through, tone: walking ? ('accent' as const) : ('quiet' as const), level: null }
    ],
    [through, walking]
  );
  const walkCentre = useMemo(
    () => (
      <>
        <span className="nav-ring-figure">{stopLeft ?? left ?? '—'}</span>
        <span className="nav-ring-tag">
          {stopLeft === null
            ? t('cards.navigation.route.leftTag')
            : t('cards.navigation.route.nextTag')}
        </span>
      </>
    ),
    [left, stopLeft]
  );
  const lapCentre = useMemo(() => `${loop.stop}/${loop.stops}`, [loop.stop, loop.stops]);
  const walkLabel = t('cards.navigation.route.meterLabel', { done: walk.done, total: walk.total });

  /*
   * **The picker is what play will move**, which is one control and one
   * meaning: whatever is stopped first, then every lap this character has
   * written down.
   *
   * The resume entry carries an empty value rather than a name, so *pick it
   * back up* never has to be told apart from *start the lap that happens to be
   * called that* — main is asked with `null` and answers from what it actually
   * stopped (`SessionManager.startMoving`). It is also what keeps a lap
   * reachable from a stopped route: without it, a route that ended at a shut
   * door left the card with no way to start anything, and a lap only reachable
   * from the palette is a lap somebody stops using.
   *
   * Shown only while nothing is moving — it is what play would start, and
   * while something is moving play is not offered.
   */
  const resumeLabel = !movement.resumable
    ? null
    : movement.kind === 'loop'
      ? t('cards.navigation.resumeLoopOption', { loopName: loop.name ?? '—' })
      : t('cards.navigation.resumeRouteOption', { destination: walk.destination ?? '—' });
  const options: Array<{ value: string; label: string }> = [
    ...(resumeLabel === null ? [] : [{ value: '', label: resumeLabel }]),
    ...(loops ?? []).map((entry) => ({ value: entry.name, label: entry.name }))
  ];
  const [picked, setPicked] = useState('');
  const choice = options.some((option) => option.value === picked)
    ? picked
    : (options[0]?.value ?? '');
  /*
   * `loops === null` is a pinned float, whose list belongs to the character on
   * screen rather than to this one — so it offers no picker at all, not a
   * one-entry one. `options.length > 0` alone drew exactly that: the resume
   * entry with nothing to choose between, a control that could only ever do
   * what the play button beside it already does.
   */
  const canPick = !movement.onTrack && loops !== null && options.length > 0;

  /*
   * The two figures a lap earns, and both are only true **while it runs**: a
   * stopped lap has not been running for another minute, and experience the
   * character won fighting by hand afterwards is not experience the lap made.
   */
  const ranFor = loop.startedAt !== null && running ? now - loop.startedAt : null;
  // Both against the checked figure, as the anchors are (`checkedExp`).
  const exp = checkedExp(character);
  const made = loop.expAtStart !== null && exp !== null && running ? exp - loop.expAtStart : null;
  // What the run pays an hour, beside what the hunt expected of it (todo 127).
  const measured = running
    ? (expRateSince(loop.rateFrom, exp, now, loop.rateGraceMs)?.perHour ?? null)
    : null;

  /*
   * A room the character is not in is a control: the destination, the step's
   * room, every room ahead and every stop of the lap open in the route panel,
   * where the realm's facts about a room elsewhere are stated. `button.lookup`,
   * the same control a name in a row is, so it reads as clickable without
   * becoming a chip. Two things keep a name as text, both because a control
   * bound to nowhere is worse than none: a room whose id did not parse, and a
   * card on a pinned float, whose route panel is the shown character's.
   */
  const place = (name: string, room: { map: number; room: number } | null) => {
    if (room === null || onChoose === null) return name;
    const label = t('cards.navigation.route.roomTooltip', { roomName: name });
    return (
      <button
        aria-label={label}
        className="lookup"
        onClick={() => onChoose(room.map, room.room)}
        onMouseDown={keepFocus}
        title={label}
        type="button"
      >
        {name}
      </button>
    );
  };

  /*
   * The transport, which is the movement's and not the lap's.
   *
   * **Play or stop, never both** — a character is going or it is not, and a row
   * carrying one live control and one dead one spends a slot saying what the
   * live one already says. There is no pause: stopping keeps the lap's place
   * and the route's destination, so play is the resume, and a third word for
   * the same state was a distinction the player had to hold and the client
   * could not keep.
   *
   * Drawn in the heading, beside the chip saying `running` or `stopped`, so
   * the state and the control that changes it are read together and the body
   * starts with where the character is going. Reverse is the lap's own and is
   * drawn only on a bounce loop, since a plain one runs its list one way and
   * `nextStop` ignores the direction.
   */
  // On track, not moving: a party wait or an errand the client walks on from keeps Stop.
  const controls: CardAction[] = [];
  if (movement.onTrack) {
    controls.push({
      id: 'stop',
      label: t('cards.navigation.actions.stop'),
      icon: 'stop',
      run: onStop
    });
  } else if (movement.resumable || canPick) {
    controls.push({
      id: 'play',
      label:
        choice === '' ? t('cards.navigation.actions.resume') : t('cards.navigation.actions.play'),
      icon: 'play',
      // The empty value is the resume entry: main is asked with `null` and
      // answers from what it actually stopped.
      run: () => onStart(choice === '' ? null : choice)
    });
  }
  // Beside Stop while the walk waits for the party: walk on without the ones not coming.
  if (waitingForParty(walk)) {
    controls.push({
      id: 'walk-on',
      label: t('cards.navigation.actions.walkOn'),
      icon: 'skip',
      run: onWalkOn
    });
  }
  // Beside Stop while the walk waits on the player: a member lacks an item an exit asks of everyone.
  if (walk.partyShort !== null) {
    controls.push({
      id: 'party-get',
      label: t('cards.navigation.actions.getForParty', { item: walk.partyShort.item }),
      icon: 'download',
      run: () => onPartyShort('get')
    });
    if (walk.partyShort.anotherWay) {
      controls.push({
        id: 'party-another-way',
        label: t('cards.navigation.actions.anotherWay'),
        icon: 'route',
        run: () => onPartyShort('another-way')
      });
    }
  }
  if (live && loop.bounce) {
    controls.push({
      id: 'reverse',
      label: t('cards.navigation.loop.actions.reverse'),
      icon: 'reverse',
      run: onReverseLoop
    });
  }

  const picker = (
    <div className="walk-destination">
      {/*
        The picker's list takes the caret while it is open, since it is worked
        with the arrow keys, and the caret goes back to the game when the list
        closes, chosen from or not.
      */}
      <Select
        ariaLabel={t('cards.navigation.loop.pickerLabel')}
        className="loop-card-picker"
        onChange={setPicked}
        onClosed={chrome.returnFocus}
        options={options}
        value={choice}
      />
    </div>
  );

  /*
   * The route, on its own: where the walk is going and how far through it is.
   *
   * The reason matters more than the progress. A walk ends on a shut door, a
   * room the route did not predict, a fight, or the player taking the wheel,
   * and "it stopped and I do not know why" is the state a decision trace
   * exists to prevent; so the reason stays on screen after the walk ends.
   *
   * Nothing here stops anything: the heading holds the movement's one play and
   * one stop.
   */
  const arriving =
    walking && walk.arrivalAt !== null && walk.hold === null
      ? duration(walk.arrivalAt - now)
      : null;
  const routeFace = (
    <>
      {canPick && picker}
      {/* Steps confirmed, not steps sent: a ring that filled on send would
          show progress through a route the character may not be walking. */}
      <div className="nav-hero">
        <Ring arcs={walkArcs} label={walkLabel}>
          {walkCentre}
        </Ring>
        <div className="nav-hero-text">
          <div className="walk-destination">
            <span className="walk-name" title={walk.destination ?? undefined}>
              {walk.destination === null ? '—' : place(walk.destination, walk.destinationRoom)}
            </span>
          </div>
          <span className="nav-hero-line">{walkLabel}</span>
          {walk.stop !== null && (
            <span className="nav-hero-line">
              {walk.stop.left === 1
                ? t('cards.navigation.route.nextLine.one', { what: walk.stop.what })
                : t('cards.navigation.route.nextLine.many', {
                    what: walk.stop.what,
                    count: walk.stop.left
                  })}{' '}
              {place(walk.stop.name, walk.stop.room)}
            </span>
          )}
          {/* Small, the arrival is a line here; from medium it is a tile. */}
          {arriving !== null && (
            <span className="nav-hero-line only-small">
              {t('cards.navigation.route.arrivingLine', { duration: arriving })}
            </span>
          )}
        </div>
      </div>

      {/*
        What is being sent, where it leads, and when the walk is expected to
        end: the arrival the walker projected at the last confirmed step
        (`WalkProgress.arrivalAt`), not shown while the walk holds, since the
        chip says why it is standing and a countdown stuck at zero under a
        fight would read as a broken clock.
      */}
      {walking && walk.step && (
        <div className="kpis nav-kpis from-medium">
          <Kpi
            label={t('cards.navigation.route.sendingLabel')}
            value={<span className="step-command">{walk.step.command}</span>}
          />
          <Kpi
            label={t('cards.navigation.route.towardLabel')}
            value={place(walk.step.name, walk.step.to)}
          />
          {arriving !== null && (
            <Kpi label={t('cards.navigation.route.arrivingLabel')} value={arriving} />
          )}
          {walk.step.note !== null && (
            <Kpi
              label={t('cards.navigation.route.gatedLabel')}
              tone="warn"
              value={walk.step.note}
            />
          )}
        </div>
      )}

      {/*
        What is left, the half a player acts on, in the shared progression
        grammar: each step's command beside the room it enters. A stopped way
        stays listed until the next is planned, so it can be typed by hand.
      */}
      {walk.ahead.length > 0 && (
        <div className="progression-scroller from-medium">
          <ol aria-label={t('cards.navigation.route.stepsLabel')} className="progression nav-steps">
            {walk.ahead.map(({ command, name, room }, index) => (
              <li data-progress={index === 0 ? 'now' : 'left'} key={`${name}-${index}`}>
                <kbd className="step-command">{command}</kbd>
                <span className="step-name">{place(name, room)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* A reason only exists on a walk that has *stopped*, so it is labelled
          as the outcome it is; drawn bare it read as a live condition. */}
      {walk.reason !== null && (
        <div className="walk-reason">
          {t('cards.navigation.route.endedReason', { reason: walk.reason })}
        </div>
      )}
    </>
  );

  const stopLabel = t('cards.navigation.loop.meterLabel', {
    stop: loop.stop,
    stops: loop.stops,
    stopName: loop.stopName ?? '—'
  });
  // Ahead of what the hunt expected of it, or behind: the rate tile's tone.
  const pace =
    measured === null || loop.expected === null
      ? undefined
      : measured >= loop.expected.perHour
        ? ('ok' as const)
        : ('warn' as const);

  /*
   * The loop: which one, how far round it, and what it has bought.
   *
   * Laid out as the route face is, a ring and the name beside it, because they
   * answer the same question. `stop` is the stop the loop is *at or heading
   * for*, so the ring reads full on the last one and starts again at the next
   * lap. Every figure is a difference between two numbers the client has, and
   * none is a `0` standing in for unknown.
   */
  const loopFace = (
    <>
      <div className="nav-hero">
        {loop.stops > 0 && (
          <LapRing at={live ? loop.stop : 0} label={stopLabel} stops={loop.stops}>
            {lapCentre}
          </LapRing>
        )}
        <div className="nav-hero-text">
          {canPick ? (
            picker
          ) : (
            <div className="walk-destination">
              <span className="walk-name" title={loop.name ?? undefined}>
                {loop.name ?? '—'}
              </span>
            </div>
          )}
          {loop.stopName !== null && (
            <span className="nav-hero-line nav-stop" title={stopLabel}>
              {loop.stopName}
            </span>
          )}
          {loop.status !== 'idle' && (
            <span className="nav-hero-line">
              {loop.laps === 1
                ? t('cards.navigation.loop.lapsLine.one')
                : t('cards.navigation.loop.lapsLine.many', { laps: loop.laps })}
              {loop.bounce && live && (
                <>
                  {' · '}
                  {loop.forward
                    ? t('cards.navigation.loop.directionForward')
                    : t('cards.navigation.loop.directionBackward')}
                </>
              )}
            </span>
          )}
          {/* A lap standing on a clock says which and how long, since the chip beside it reads running or fighting. */}
          {running && loop.wait !== null && (
            <span className="nav-hero-line">
              {loop.wait.kind === 'stay'
                ? t('cards.navigation.loop.staying', {
                    stop: loop.wait.stop,
                    left: duration(Math.max(0, loop.wait.until - now))
                  })
                : t('cards.navigation.loop.awaitingRegen', {
                    left: duration(Math.max(0, loop.wait.until - now))
                  })}
            </span>
          )}
        </div>
      </div>

      {/* What the run pays, only while it runs: a stopped lap has not been
          running for another minute, and experience won by hand afterwards is
          not experience the lap made. */}
      {running && (
        <div className="kpis nav-kpis from-medium">
          <Kpi
            hint={t('cards.vitals.rateUnit')}
            label={t('cards.navigation.loop.rateLabel')}
            tone={pace}
            value={measured === null ? null : compact(measured)}
          />
          {loop.expected !== null && (
            <Kpi
              hint={
                <span title={expectedFromWords(loop.expected.from, t)}>
                  {t('cards.vitals.rateUnit')}
                </span>
              }
              label={t('cards.navigation.loop.expectedLabel')}
              value={compact(loop.expected.perHour)}
            />
          )}
          <Kpi
            hint={t('cards.vitals.expUnit')}
            label={t('cards.navigation.loop.madeLabel')}
            value={made === null ? null : made.toLocaleString()}
          />
          <Kpi
            label={t('cards.navigation.loop.runningForLabel')}
            value={ranFor === null ? null : duration(ranFor)}
          />
        </div>
      )}
      {running && (
        <LoadLines inventory={character.inventory} legSteps={loop.legSteps} rounds={rounds} />
      )}

      {/*
        The lap, all of it: the stops behind, the one being walked to, and the
        ones still owed. Every stop the player wrote, including the ones no
        room could be found for.
      */}
      {loop.everyStop.length > 0 && (
        <div className="progression-scroller from-medium">
          <ol className="progression">
            {loop.everyStop.map(({ name, room }, index) => (
              <li
                data-progress={
                  !live || loop.stop === 0
                    ? 'left'
                    : index < loop.stop - 1
                      ? 'done'
                      : index === loop.stop - 1
                        ? 'now'
                        : 'left'
                }
                key={`${name}-${index}`}
              >
                <span className="step-name">{place(name, room)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {loop.status === 'stopped' && loop.reason !== null && (
        <div className="walk-reason">
          {t('cards.navigation.loop.endedLine', { reason: loop.reason })}
        </div>
      )}
    </>
  );

  /*
   * Nothing is being walked and nothing is remembered, which is a state worth
   * saying out loud rather than an empty card: *Not currently moving.* The
   * picker is here too, with play in the heading, because this is exactly the
   * moment somebody with a dozen laps written down wants one.
   */
  const idleFace = (
    <>
      {canPick && picker}
      <div className="nav-idle">
        <Icon name="route" />
        <span className="walk-reason">{t('cards.navigation.idle.nothing')}</span>
      </div>
      {canPick && (
        <div className="from-medium">
          <LoopTiles chosen={choice} loops={loops} onChoose={setPicked} />
        </div>
      )}
    </>
  );

  /*
   * **One face, named for what is happening.** The label is the card's own
   * title where nothing is, which is the rule every card whose first face is
   * the card follows.
   */
  const tabs: CardTab[] =
    face === 'route'
      ? [
          {
            id: 'route',
            label: t('cards.navigation.route.title'),
            content: routeFace,
            copyText: () =>
              [
                walk.destination ?? '—',
                t('cards.navigation.route.meterLabel', { done: walk.done, total: walk.total }),
                // The same words the face shows: copying a card must never put
                // something the reader cannot see on the clipboard.
                walk.reason === null
                  ? ''
                  : t('cards.navigation.route.endedReason', { reason: walk.reason })
              ]
                .filter((line) => line.length > 0)
                .join('\n')
          }
        ]
      : face === 'loop'
        ? [
            {
              id: 'loop',
              label: t('cards.navigation.loop.title'),
              content: loopFace,
              copyText: () =>
                [
                  loop.name ?? '',
                  loop.stops > 0
                    ? t('cards.navigation.loop.meterLabel', {
                        stop: loop.stop,
                        stops: loop.stops,
                        stopName: loop.stopName ?? ''
                      })
                    : '',
                  `${t('cards.navigation.loop.lapsLabel')}: ${loop.laps}`
                ]
                  .filter((line) => line.length > 0)
                  .join('\n')
            }
          ]
        : [
            {
              id: 'idle',
              label: t('cards.navigation.title'),
              content: idleFace,
              copyText: () => t('cards.navigation.idle.nothing')
            }
          ];

  return (
    <BentoCard
      {...chrome}
      badge={
        walk.partyShort !== null
          ? shortChip(walk.partyShort)
          : face === 'loop'
            ? loopChip(loop)
            : face === 'route'
              ? walkChip(walk)
              : null
      }
      className="navigation-card"
      headingActions={controls}
      tabs={tabs}
      title={t('cards.navigation.title')}
    />
  );
}

/**
 * The walk waits on the player: a member lacks an item an exit asks of
 * everyone. `warn`, with the shut door: only the person can decide it.
 */
function shortChip(short: PartyShort) {
  return (
    <span
      className="chip warn"
      title={t('cards.navigation.route.badgePartyShortTitle', {
        who: short.who.join(', '),
        item: short.item,
        into: short.into
      })}
    >
      {t('cards.navigation.route.badgePartyShort', { item: short.item })}
    </span>
  );
}

/** How far through the route, or how it ended. */
function walkChip(walk: WalkProgress) {
  /*
   * A hold outranks the step count, for the reason the loop's chip already
   * records: a route standing still at `3/29` reads as a walk in progress that
   * has stopped making progress, which is what a broken client looks like.
   * `info` and not `warn`, and the same word the loop uses for the same state
   * — this is the client waiting for the character to be fit to travel, not
   * something the player asked for or anything having gone wrong.
   */
  if (
    walk.status === 'walking' &&
    // `resting` is a rest this client asked for a beat ago and is waiting to
    // land, which is the same word in the same register as the other two: the
    // client waiting for the character to be fit to travel (todo 14).
    walkIsResting(walk.hold)
  ) {
    return <span className="chip info">{t('cards.navigation.loop.statusResting')}</span>;
  }
  /*
   * And the same for a fight, in the same words the loop uses — a route waits
   * one out and walks on rather than ending (`Holds.holdForFight`), and this
   * chip is the *only* place it is stated: the console is deliberately silent
   * about it, because a line per wandering monster is the chrome talking over
   * the `*Combat Engaged*` the server has already printed in the room.
   */
  if (walk.status === 'walking' && walk.hold === 'fight') {
    return <span className="chip bad">{t('cards.navigation.loop.statusFighting')}</span>;
  }
  // Leading, standing while a member still fights here (todo 20261023-1951-01).
  if (walk.status === 'walking' && walk.hold === 'partyFight') {
    return <span className="chip bad">{t('cards.navigation.route.badgePartyFighting')}</span>;
  }
  /*
   * Waiting out what the server said is on the character. `warn`, unlike the
   * two holds above: a condition is something somebody may want to come and
   * cure, where resting and fighting are the lap going as planned.
   */
  if (walk.status === 'walking' && isAfflictionHold(walk.hold)) {
    return <span className="chip warn">{afflictionStatus(walk.hold)}</span>;
  }
  /*
   * A shut door the ladder could not get past this round. `warn`, with the
   * afflictions rather than with resting and fighting: the walk is waiting for
   * something nothing in this client is working on, and whether to go round it
   * is a decision only the person can make.
   */
  if (walk.status === 'walking' && walk.hold === 'barrier') {
    return <span className="chip warn">{t('cards.navigation.route.badgeBlocked')}</span>;
  }
  /*
   * Looking for a hidden exit the realm says is there. `info` rather than
   * `warn` — the client *is* working on this one, and it has no ceiling, so a
   * warning that could stand for an hour would stop meaning anything.
   */
  if (walk.status === 'walking' && walk.hold === 'searching') {
    return <span className="chip info">{t('cards.navigation.route.badgeSearching')}</span>;
  }
  /*
   * Too dark to read the room, while the light that fixes it is on its way.
   * `info` with the search rather than `warn` with the door: this is the
   * client doing something about it, and it is bounded.
   */
  if (walk.status === 'walking' && walk.hold === 'dark') {
    return <span className="chip info">{t('cards.navigation.route.badgeDark')}</span>;
  }
  // Leading, on the far side of a portal until the party rejoins (todo 839); bounded, so `info`.
  if (waitingForParty(walk)) {
    return <span className="chip info">{t('cards.navigation.route.badgeRegrouping')}</span>;
  }
  if (walk.status === 'walking') {
    /*
     * The whole journey, and drawn as one (todo 03): `done` and `total` are
     * the journey's own figures rather than the plan being walked, since a
     * route redrawn at the first monster reported `2 of 15` about a
     * ninety-five step walk. The fill is the same fraction as a strip along
     * the chip's foot — no element of its own, as the settings fields' bar is
     * not one either — so the number and the picture cannot disagree.
     */
    const through = walk.total > 0 ? Math.min(1, walk.done / walk.total) : 0;
    return (
      <span
        className="chip walk-through"
        style={{ '--through': `${Math.round(through * 100)}%` } as CSSProperties}
        title={t('cards.navigation.route.badgeThroughTitle', {
          done: walk.done,
          total: walk.total
        })}
      >
        {walk.done}/{walk.total}
      </span>
    );
  }
  if (walk.status === 'arrived') {
    return <span className="chip ok">{t('cards.navigation.route.badgeArrived')}</span>;
  }
  if (walk.status === 'stopped') {
    return <span className="chip warn">{t('cards.navigation.route.badgeStopped')}</span>;
  }
  // Idle: nothing has been walked, and a chip saying so is chrome.
  return null;
}

/**
 * The loop's status as a tonal chip, in words as well as hue.
 *
 * Each branch is a literal `t()` call rather than a key built from the status
 * word, because the coverage test reads the literal after `t(` and a dynamic
 * key is one it cannot see.
 *
 * `resting` and `fighting` are *holds* a running loop can be in — the client
 * waiting for the character to be fit to walk on, rather than anything the
 * player asked for, which is what `stopped` means. Since the dwell countdown
 * went, this chip is the only place a hold is stated, which is where it
 * belonged: the row that used to carry it said `Leaving in — fighting here
 * first` beside a chip already reading `FIGHTING`.
 */
function loopChip(loop: LoopProgress) {
  // The connection went under the lap and the character is not yet back in
  // the realm and placed. `info` like the other holds the client imposes, and
  // the same word the tab wears for the closed socket, because it is the same
  // fact: a green `running` chip on a lap whose character is offline is the
  // thing every hold on this card exists to prevent.
  if (loop.status === 'running' && loop.hold === 'offline') {
    return <span className="chip info">{t('cards.navigation.loop.statusOffline')}</span>;
  }
  if (loop.status === 'running' && loop.hold === 'fight') {
    return <span className="chip bad">{t('cards.navigation.loop.statusFighting')}</span>;
  }
  if (loop.status === 'running' && loopIsResting(loop.hold)) {
    return <span className="chip info">{t('cards.navigation.loop.statusResting')}</span>;
  }
  // Ran away and standing still until the fight is over and the health is
  // back. `info` like `resting`, because it is the same kind of hold — the
  // client waiting for the character to be fit to walk on — and not `warn`,
  // which is what `paused` wears and means the player asked.
  if (loop.status === 'running' && loop.hold === 'retreated') {
    return <span className="chip info">{t('cards.navigation.loop.statusRetreated')}</span>;
  }
  // Standing still while the character goes shopping. `info` like the two
  // above and for their reason: the lap is held by the client, not by the
  // player, and a green `running` chip on a lap that is not moving is the
  // thing every hold on this card exists to prevent.
  if (loop.status === 'running' && loop.hold === 'errand') {
    return <span className="chip info">{t('cards.navigation.loop.statusErrand')}</span>;
  }
  // Waiting out a stated affliction before the next leg; `warn` for the
  // reason the walk's own chip gives — a condition may want curing.
  if (loop.status === 'running' && isAfflictionHold(loop.hold)) {
    return <span className="chip warn">{afflictionStatus(loop.hold)}</span>;
  }
  if (loop.status === 'running') {
    return <span className="chip on">{t('cards.navigation.loop.statusRunning')}</span>;
  }
  if (loop.status === 'stopped') {
    return <span className="chip">{t('cards.navigation.loop.statusStopped')}</span>;
  }
  return null;
}

/** The condition a walk or a lap is waiting out, as both chips name it. */
function afflictionStatus(hold: AfflictionHold): string {
  switch (hold) {
    case 'blind':
      return t('cards.navigation.loop.statusBlind');
    case 'held':
      return t('cards.navigation.loop.statusHeld');
    case 'poisoned':
      return t('cards.navigation.loop.statusPoisoned');
    case 'confused':
      return t('cards.navigation.loop.statusConfused');
    case 'afraid':
      return t('cards.navigation.loop.statusAfraid');
    default: {
      const unreachable: never = hold;
      return unreachable;
    }
  }
}

/** `1h 02m` past an hour, `5m 12s` under it. Digits, so it stays in code. */
function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export default memo(NavigationCard);
