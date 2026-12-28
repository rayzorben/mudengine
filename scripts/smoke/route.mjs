/**
 * Desktop smoke, route: the whole route, without the mouse.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { copyOf as copy, isCopy } from '../../src/main/app/copyMatch.ts';
import {
  PROFILES_DIR,
  SESSION,
  capture,
  cdp,
  check,
  closeRoutePanel,
  copyRx,
  copyShape,
  copyWhole,
  dropdown,
  evaluate,
  fightVolley,
  gone,
  hostSays,
  lapGoing,
  liveSockets,
  openLegs,
  painted,
  paletteReady,
  peekAnswered,
  readUntil,
  received,
  shown,
  sleep,
  waitFor
} from './harness.mjs';

// ------------------------------------ assert: the whole route, without the mouse
//
// Ctrl-K, route, Enter, a name, Enter, Enter — and the character is moving. The
// last Enter used to do nothing at all: the panel showed the plan, the field
// kept the caret, and the only way on was to click "Walk it".
//
// This does not skip the review the panel exists for. The plan is drawn before
// the second Enter, so walking is still a separate keystroke on a route the
// player can see.
{
  const press = async (key, code, vk, modifiers = 0) => {
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: vk,
      modifiers
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: vk,
      modifiers
    });
  };
  const type = async (selector, text) => {
    await evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(text)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.focus();
        return true;
      })()
    `);
  };

  await press('k', 'KeyK', 75, 2);
  // The field, waited for: the palette is a mount, and a value set on a
  // field that is not there yet is typed into nothing.
  await paletteReady();
  await type('.palette input', copy('palette.navigate.routeLabel'));
  await waitFor(
    async () =>
      (await evaluate(
        `document.querySelector('.palette li[data-active="true"]')?.dataset.command ?? ''`
      )) === 'route'
  );
  check(
    (await evaluate(
      `document.querySelector('.palette li[data-active="true"]')?.dataset.command ?? ''`
    )) === 'route',
    'typing "route" into the palette highlights the route command'
  );

  await press('Enter', 'Enter', 13);
  await waitFor(async () => await evaluate(`!!document.querySelector('.route-panel')`));
  check(
    await evaluate(`!!document.querySelector('.route-panel')`),
    'and Enter opens the route panel'
  );
  /*
   * The same field takes the pair the Room card's badge shows.
   *
   * `1/2150` is what a player reads off the badge, and typing it here used to
   * be a *name* search -- a substring query over 55,806 room names, which finds
   * nothing and says "No room by that name" about something that was never a
   * name. All three separators, because all three are what people type.
   */
  {
    /*
     * The listing, with how much of it is a room rather than a message: the
     * empty row carries no button, and telling the two apart is what lets a
     * wait say *the search answered* without reading the copy back.
     */
    const listing = async () =>
      JSON.parse(
        await evaluate(`
          JSON.stringify({
            rows: [...document.querySelectorAll('.route-matches li')].map((li) =>
              li.innerText.replace(/\\s+/g, ' ').trim()
            ),
            listed: document.querySelectorAll('.route-matches li button').length
          })
        `)
      );

    /**
     * Types a query and reads the listing it settles on, `holds` being the
     * listing the check below asserts.
     *
     * **The wait is the caller's**, because the panel passes *through* the
     * answer to some of these: a reference is parsed the moment it is typed,
     * so `1/999999` reads "the realm has no room" before the search has run
     * as well as after, and a wait on "no longer the hint" would return
     * halfway. What each query is waiting for is what it is being asked.
     *
     * And the field is emptied *behind* each query rather than in front of the
     * next one, waited for against the listing just read: three of these
     * queries name the same room, so a listing left standing from the one
     * before answers the next one without the field having been read at all.
     */
    const roomsFor = async (typed, holds) => {
      await type('.route-panel input', typed);
      const found = await readUntil(listing, holds);
      await evaluate(`
        (() => {
          const el = document.querySelector('.route-panel input');
          const set = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value'
          ).set;
          set.call(el, '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()
      `);
      await readUntil(listing, (now) => JSON.stringify(now) !== JSON.stringify(found));
      return found.rows;
    };

    for (const typed of ['1/2141', '1,2141', '1 2141']) {
      const found = await roomsFor(
        typed,
        (seen) => seen.listed === 1 && /1\/2141/.test(seen.rows[0] ?? '')
      );
      check(
        found.length === 1 && /1\/2141/.test(found[0]),
        `typing ${JSON.stringify(typed)} finds exactly the room it names`,
        JSON.stringify(found)
      );
    }

    /*
     * Two numbers are already a unique key, so there is no candidate ladder to
     * fall back to -- and no name search either. A reference that misses is a
     * room the realm does not have, and saying "no room by that name" about it
     * would blame the wrong thing and have somebody retype it.
     */
    const missing = await roomsFor(
      '1/999999',
      (seen) => seen.listed === 0 && /999999/.test(seen.rows[0] ?? '')
    );
    check(
      missing.length === 1 &&
        copyRx('cards.route.noRoomByReference', { roomRef: '1/999999' }).test(missing[0]),
      'and a reference the realm has no room for says so, rather than blaming the name',
      JSON.stringify(missing)
    );

    // A bare number names no map, so it stays a name search -- room names can
    // be numbers, and reading one as a map would send somebody somewhere else.
    const bare = await roomsFor('2141', (seen) => seen.listed > 0);
    check(
      bare.every((row) => !copyRx('cards.route.noRoomByReference').test(row)),
      'while a bare number is still a name search',
      JSON.stringify(bare.slice(0, 3))
    );
  }

  /*
   * Somewhere the character is not. Plain "Newhaven" matches the room it is
   * standing in, and a plan of no steps is correctly unwalkable — which would
   * make the assertion below pass for the wrong reason.
   */
  await type('.route-panel input', 'Newhaven, D');
  /*
   * The row the list has made active, waited for: Enter takes *that*, and a
   * list that has not caught up with the field either has no active row or
   * still holds the query before. The listing was left cleared behind the
   * reference queries above, so a row with a button in it is this search's.
   */
  await waitFor(async () =>
    evaluate(`!!document.querySelector('.route-matches li[data-active="true"] button')`)
  );
  /*
   * Every room listed says how many steps away it is (`shared/stepsAway.ts`,
   * read off `data-steps`), and the rooms not walked to before run best match
   * first (`shared/nameMatch.ts`): a name holding what was typed is never
   * under a looser match.
   */
  {
    const listed = JSON.parse(
      await evaluate(`
        JSON.stringify(
          [...document.querySelectorAll('.route-matches li:not(.room-matches-group)')].map((li) => ({
            visited: li.dataset.visited === 'true',
            steps: li.querySelector('.steps-away')?.dataset.steps ?? null,
            typed: li.innerText.toLowerCase().includes('newhaven, d')
          }))
        )
      `)
    );
    const others = listed.filter((row) => !row.visited).map((row) => row.typed);
    check(
      listed.length > 0 && listed.every((row) => row.steps !== null),
      'every room a search lists says how many steps away it is',
      JSON.stringify(listed.slice(0, 5))
    );
    check(
      listed[0]?.typed === true &&
        others.every((typed, index) => index === 0 || others[index - 1] || !typed),
      'and the rooms not walked to before are listed best match first',
      JSON.stringify(listed.slice(0, 8))
    );
    await capture('smoke-route-matches.png', 'the rooms a search lists, best match first');
  }
  await press('Enter', 'Enter', 13);
  const plan = await readUntil(
    () =>
      evaluate(
        // Without the buttons, whose chances are percentages (todo 23).
        `(() => { const head = document.querySelector('.route-panel .route-summary'); if (!head) return null; const presses = head.querySelector('.route-presses')?.innerText ?? ''; return head.innerText.replace(presses, '').replace(/\\s+/g, ' '); })()`
      ),
    (plan) => plan !== null
  );
  check(plan !== null, 'a name and Enter plans a route to the highlighted room', plan);
  check(
    typeof plan === 'string' && copyShape('cards.map.preview.steps.many', '[1-9]\\d*').test(plan),
    'and the plan has steps to walk',
    plan
  );
  check(
    // One number, the steps: the router's cost is what it sorted by, not a figure.
    typeof plan === 'string' && (plan.match(/\d+/g) ?? []).length === 1,
    'and says how far without pricing it',
    plan
  );
  /*
   * The way opens in the view `ui.routeView` names, Legs as shipped, with the
   * toggle at the end of the head. Line and Forecast draw it; back on Legs,
   * every leg is opened, so the rows the checks below read are drawn as the
   * whole list drew them.
   */
  const views = await evaluate(
    `[...document.querySelectorAll('.route-panel .route-view-toggle button')].map((b) => b.dataset.view + ':' + b.getAttribute('aria-pressed')).join(' ')`
  );
  check(
    views === 'legs:true line:false forecast:false',
    'the way opens in Legs, with a toggle to Line and Forecast',
    views
  );
  check(
    (await evaluate(`document.querySelectorAll('.route-panel .route-legs .route-leg').length`)) > 0,
    'and Legs lists the way by area'
  );
  // A picture of each, for the geometry no assertion here catches.
  await painted();
  await capture('smoke-route-legs.png', 'the route panel in Legs');
  for (const [view, drawn] of [
    ['line', '.route-lines .route-lane[data-shown="true"]'],
    ['forecast', '.route-forecast .route-forecast-walk']
  ]) {
    await evaluate(
      `document.querySelector('.route-view-toggle button[data-view="${view}"]').click()`
    );
    check(
      await readUntil(
        () => evaluate(`!!document.querySelector('.route-panel ${drawn}')`),
        (seen) => seen
      ),
      `and ${view} draws the way`
    );
    await painted();
    await capture(`smoke-route-${view}.png`, `the route panel in ${view}`);
  }
  await evaluate(`document.querySelector('.route-view-toggle button[data-view="legs"]').click()`);
  await openLegs();

  /*
   * *Run it* and *Walk it* are one choice made two ways, so they sit on one
   * line: the head wraps around the box holding them, never between them.
   * Measured off the laid-out boxes rather than asserted on the markup, which
   * is what a flex container's wrapping actually decides, and `found` is the
   * positive control -- two rects missing would make equal tops vacuous.
   */
  const presses = JSON.parse(
    await evaluate(`
    (() => {
      const run = document.querySelector('.route-panel .route-summary .route-run');
      const walk = document.querySelector('.route-panel .route-summary button.primary');
      const found = [run, walk].filter((press) => press !== null).length;
      if (found < 2) return JSON.stringify({ found, sameLine: null });
      return JSON.stringify({
        found,
        sameLine:
          Math.abs(run.getBoundingClientRect().top - walk.getBoundingClientRect().top) < 1
      });
    })()
  `)
  );
  check(
    presses.found === 2 && presses.sameLine === true,
    'and Run it and Walk it are on one row',
    JSON.stringify(presses)
  );

  /*
   * The map of the way, under the head: the whole of it, start to end, in
   * pages (Ray, 2026-12-23). Asserted on the rooms drawn rather than on the
   * frame, because an empty `<svg>` would satisfy the frame.
   */
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.route-panel .route-map .map-room')`)
  );
  const thereMap = JSON.parse(
    await evaluate(`
      JSON.stringify({
        frame: !!document.querySelector('.route-panel .route-map'),
        rooms: document.querySelectorAll('.route-panel .route-map .map-room').length,
        // The picture's own SVG, named: the legend beside it is svgs too, and a
        // selector that took whichever came first would pass on a key.
        label: document.querySelector('.route-panel .route-map .route-box')?.getAttribute('aria-label') ?? null,
        // Panned and zoomed like every other map, and keyed like every other
        // map: this strip drew the picture fitted and bare until 2026-09-14.
        // (No backticks in here -- this is inside a template literal.)
        window: document.querySelectorAll('.route-panel .route-map .map-view').length,
        legend: document.querySelectorAll('.route-panel .route-map .map-legend').length
      })
    `)
  );
  check(
    thereMap.frame && thereMap.rooms > 0,
    'and the panel draws the way on a map',
    JSON.stringify(thereMap)
  );
  check(
    thereMap.window === 1 && thereMap.legend === 1,
    'through the same window every other map is drawn through, legend and all',
    JSON.stringify(thereMap)
  );
  /*
   * From the first room to the last: page 1 holds the room the character
   * stands in, and paging on to the last page brings the ring round the room
   * the route ends in into view.
   */
  const wayInView = () =>
    evaluate(`
      JSON.stringify((() => {
        const box = document.querySelector('.route-map .map-view').getBoundingClientRect();
        const holds = (node) => {
          if (!node) return false;
          const at = node.getBoundingClientRect();
          const x = at.x + at.width / 2, y = at.y + at.height / 2;
          return x > box.x && x < box.right && y > box.y && y < box.bottom;
        };
        const next = document.querySelector('.route-map .route-map-next');
        return {
          start: holds(document.querySelector('.route-map .route-tag[data-kind="start"] circle')),
          end: holds(document.querySelector('.route-map .route-tag[data-kind="end"] circle')),
          more: !!next && !next.disabled
        };
      })())
    `).then(JSON.parse);
  const firstPage = await wayInView();
  check(
    firstPage.start,
    'the first page of the way holds the room it starts in',
    JSON.stringify(firstPage)
  );
  let lastPage = firstPage;
  for (let pages = 0; lastPage.more && pages < 60; pages += 1) {
    await evaluate(`document.querySelector('.route-map .route-map-next').click()`);
    await painted();
    lastPage = await wayInView();
  }
  check(
    lastPage.end && !lastPage.more,
    'and paging on arrives at the room it ends in',
    JSON.stringify(lastPage)
  );
  await capture('smoke-route-map.png', 'the last page of the way in the route panel');

  /*
   * Stopping short at a room on the way.
   *
   * The room somebody wants is often *on* the route rather than at the end of
   * it, and the plan already lists every one — so a step's name is a control
   * and picking one offers `Walk here`, which walks the prefix.
   *
   * Asserted on the geometry as well as on the button existing, because the
   * failure this guards is a layout one: the button appears inside a row of a
   * scrolling list, and a row that changed height when it was picked would
   * move every row under it out from under the hand reaching for the button.
   * `Walk here` is deliberately never clicked here — walking would take the
   * character somewhere the checks after this one do not expect.
   */
  /*
   * The height is measured *before* the click and read back after, and the
   * click and the reading are two `evaluate`s with a wait between them:
   * React renders on a later task, so a DOM read in the same synchronous block
   * as the click reports the state before it — which is a check that fails for
   * a reason that has nothing to do with what it is testing.
   */
  const heightBefore = await evaluate(`
    (() => {
      const row = document.querySelector('.route-steps li.step');
      return row ? String(row.getBoundingClientRect().height) : 'none';
    })()
  `);
  const clicked = await evaluate(`
    (() => {
      const name = document.querySelector('.route-steps li.step button.step-name');
      if (!name) return 'the step name is not a control';
      name.click();
      return 'clicked';
    })()
  `);
  check(clicked === 'clicked', 'a step’s room name is a control', clicked);
  // The pick itself, which is what every check below reads off the row.
  await readUntil(
    () => evaluate(`document.querySelectorAll('.route-steps li.step[data-picked="true"]').length`),
    (picked) => Number(picked) === 1
  );
  const pickStep = await evaluate(`
    (() => {
      const row = document.querySelector('.route-steps li.step');
      if (!row) return JSON.stringify({ error: 'no steps' });
      const name = row.querySelector('button.step-name');
      return JSON.stringify({
        picked: row.getAttribute('data-picked'),
        walkHere: !!row.querySelector('.step-walk'),
        pressed: name ? name.getAttribute('aria-pressed') : null,
        height: row.getBoundingClientRect().height,
        others: document.querySelectorAll('.route-steps li.step[data-picked="true"]').length
      });
    })()
  `);
  const picked = JSON.parse(pickStep);
  picked.grew = Math.round(picked.height - Number(heightBefore));
  check(picked.picked === 'true' && picked.walkHere, 'clicking a step offers Walk here', pickStep);
  check(picked.pressed === 'true', 'and the step says it is the one picked', pickStep);
  check(picked.others === 1, 'and it is the only one picked', pickStep);
  check(picked.grew === 0, 'and the row does not change height when it is picked', pickStep);

  // Toggling off, because a selection nothing can clear is a mode.
  await evaluate(`document.querySelector('.route-steps li.step button.step-name').click()`);
  const unpick = await readUntil(
    () => evaluate(`document.querySelectorAll('.route-steps li.step[data-picked="true"]').length`),
    (unpick) => Number(unpick) === 0
  );
  check(Number(unpick) === 0, 'and clicking it again puts it back', unpick);

  /*
   * Walking up to a room without entering it (todo 03).
   *
   * The tick beside `Walk it` drops the last step from what the press hands
   * main: a doorway to wait in for a party, rather than the boss room itself.
   *
   * Asserted on the list as well as on the toggle, because the toggle is at
   * the top of a list that scrolls — by the time the reader is down among the
   * steps it is off the screen, so the step that will not be walked has to
   * say so where the reader is, and it has to be its own row rather than
   * folded into a run of rooms that *will* be walked. Never actually walked
   * here: the checks below drive this same panel.
   *
   * The toggle names no room: *entering* can only mean the destination, and
   * the head states that one line above. So what is asserted is the pair —
   * the toggle offered and held off, and the head naming somewhere — rather
   * than the toggle repeating the head's words.
   */
  const stopOffer = JSON.parse(
    await evaluate(`
    (() => {
      const toggle = document.querySelector('.route-panel .route-stop');
      const head = document.querySelector('.route-panel .route-head strong');
      return JSON.stringify({
        offered: toggle !== null,
        held: toggle === null ? null : toggle.getAttribute('aria-pressed'),
        text: toggle === null ? '' : toggle.innerText.replace(/\\s+/g, ' ').trim().toLowerCase(),
        destination: head === null ? '' : head.innerText.trim().toLowerCase(),
        skipped: document.querySelectorAll('.route-steps li[data-skipped="true"]').length
      });
    })()
  `)
  );
  check(
    stopOffer.offered &&
      stopOffer.held === 'false' &&
      stopOffer.destination.length > 0 &&
      copyRx('cards.route.stopShort').test(stopOffer.text),
    'the route panel offers to stop before entering the room the way ends in',
    JSON.stringify(stopOffer)
  );
  check(
    stopOffer.skipped === 0,
    'and drops nothing from the plan until it is ticked',
    JSON.stringify(stopOffer)
  );

  await evaluate(`document.querySelector('.route-panel .route-stop').click()`);
  await readUntil(
    () => evaluate(`document.querySelectorAll('.route-steps li[data-skipped="true"]').length`),
    (count) => Number(count) === 1
  );
  const stopped = JSON.parse(
    await evaluate(`
    (() => {
      const rows = document.querySelectorAll('.route-steps > li');
      const last = rows.length === 0 ? null : rows[rows.length - 1];
      const toggle = document.querySelector('.route-panel .route-stop');
      return JSON.stringify({
        skipped: document.querySelectorAll('.route-steps li[data-skipped="true"]').length,
        lastSkipped: last === null ? null : last.getAttribute('data-skipped'),
        lastIsStep: last === null ? null : last.classList.contains('step'),
        // The toggle is a chip now, so the only thing that says which way
        // it is held is aria-pressed -- read here against the false above.
        held: toggle === null ? null : toggle.getAttribute('aria-pressed')
      });
    })()
  `)
  );
  check(
    stopped.skipped === 1 &&
      stopped.lastSkipped === 'true' &&
      stopped.lastIsStep === true &&
      stopped.held === 'true',
    'and ticking it drops the last step, on a row of its own rather than folded into a run',
    JSON.stringify(stopped)
  );

  // Back off again, because what the checks below read has to be the whole plan.
  await evaluate(`document.querySelector('.route-panel .route-stop').click()`);
  const unstop = await readUntil(
    () => evaluate(`document.querySelectorAll('.route-steps li[data-skipped="true"]').length`),
    (count) => Number(count) === 0
  );
  check(Number(unstop) === 0, 'and unticking it puts the step back', unstop);

  /*
   * And pointing at a room on the plan says what is in it.
   *
   * *Four lairs on the way, one is expected to kill you* is a summary, and
   * before walking it the reader has to be able to look at each -- which is
   * the panel the map opens, from the same query, with this list's own action:
   * walk only as far as that room.
   *
   * Dispatched as `pointerover`, not `pointerenter`: React derives enter and
   * leave from over and out at its own root, so a raw `pointerenter` on the
   * element reaches no handler at all. `relatedTarget` is outside the row, or
   * React reads it as a move *within* the element and fires nothing.
   */
  await evaluate(`
    (() => {
      const name = document.querySelector('.route-steps li.step button.step-name');
      name.dispatchEvent(
        new PointerEvent('pointerover', {
          bubbles: true,
          cancelable: true,
          relatedTarget: document.body
        })
      );
      return true;
    })()
  `);
  await peekAnswered();
  const planPeek = await evaluate(`
    (() => {
      const panel = document.querySelector('.room-peek');
      if (panel === null) return null;
      const step = document.querySelector('.route-steps li.step button.step-name');
      return {
        heading: panel.querySelector('.peek-name')?.innerText ?? '',
        step: step.innerText.trim(),
        walk: panel.querySelector('.peek-actions button.primary')?.innerText ?? ''
      };
    })()
  `);
  check(
    planPeek !== null && planPeek.heading.toLowerCase() === planPeek.step.toLowerCase(),
    'pointing at a room on the plan opens the realm’s answer about that room',
    JSON.stringify(planPeek)
  );
  check(
    planPeek !== null && copyRx('cards.roomPeek.walkHereButton').test(planPeek.walk),
    'and its action is to walk only that far, which is what picking the step means',
    JSON.stringify(planPeek)
  );
  await capture('smoke-room-peek.png', 'the realm’s answer about a room on the plan');
  // Away again, without walking anywhere: the checks below drive this panel.
  await evaluate(`document.querySelector('.room-peek .card-close')?.click()`);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.room-peek')`)));
  check(
    !(await evaluate(`!!document.querySelector('.room-peek')`)),
    'and the close glyph puts it away'
  );
  // The pointer leaves the step, as a real one has to before it reaches the
  // close glyph: until it does the page holds it over that row.
  await evaluate(`
    (() => {
      const name = document.querySelector('.route-steps li.step button.step-name');
      name.dispatchEvent(
        new PointerEvent('pointerout', {
          bubbles: true,
          cancelable: true,
          relatedTarget: document.body
        })
      );
      return true;
    })()
  `);

  /*
   * And the map under the head is the Map card's map, quick view included.
   *
   * There is one picture, drawn on every surface; a room that answered for itself on the card and stayed mute
   * on the plan was them drifting apart. Clicked, as on the card: a click
   * settles the panel.
   * The action follows the room -- the destination is the last step, so it
   * says *walk here*; a neighbour the plan does not pass through says *walk
   * to*, the card's own action, so nothing drawn is a room that cannot be
   * gone to.
   */
  /** Click one room on the plan's map, wait for its panel, read it, put it away. */
  const peekOnPlan = async (which) => {
    const clicked = await evaluate(`
      (() => {
        const rooms = [...document.querySelectorAll('.route-map .map-room')];
        const end = document.querySelector('.route-panel .route-head .chip.off').innerText.trim();
        const room = rooms.find((node) =>
          ${
            which === 'destination'
              ? `node.getAttribute('data-room') === end`
              : `node.getAttribute('data-room') !== end && node.getAttribute('data-kind') !== 'here'`
          }
        );
        if (room === undefined) return null;
        room.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return room.getAttribute('data-room');
      })()
    `);
    if (clicked === null) return null;
    await peekAnswered();
    /*
     * Read once the panel is the clicked room's. A panel already answered
     * for another room makes `peekAnswered` true at once, and this then read
     * that room: the step pointed at above, in four gates of seven on
     * 2026-12-25.
     */
    const named = copyWhole('cards.roomPeek.where', { room: clicked });
    const read = await readUntil(
      () =>
        evaluate(`
          (() => {
            const panel = document.querySelector('.room-peek');
            if (panel === null) return null;
            const steps = [...document.querySelectorAll('.route-steps li.step button.step-name')]
              .map((step) => step.innerText.trim().toLowerCase());
            const heading = panel.querySelector('.peek-name')?.innerText ?? '';
            return {
              badge: panel.querySelector('.popover-head h2')?.innerText ?? '',
              heading,
              onPlan: steps.includes(heading.trim().toLowerCase()),
              walk: panel.querySelector('.peek-actions button.primary')?.innerText ?? ''
            };
          })()
        `),
      (state) =>
        state !== null &&
        named.test(state.badge.trim()) &&
        !copyWhole('cards.roomPeek.pendingName').test(state.heading.trim())
    );
    await evaluate(`document.querySelector('.room-peek .card-close')?.click()`);
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.room-peek')`)));
    return read == null ? null : { ...read, clicked };
  };
  const planDestination = await peekOnPlan('destination');
  const planNeighbour = await peekOnPlan('neighbour');
  check(
    planDestination !== null &&
      copyWhole('cards.roomPeek.where', { room: planDestination.clicked }).test(
        planDestination.badge.trim()
      ),
    'a room on the plan’s own map opens the same panel the Map card opens',
    JSON.stringify(planDestination)
  );
  check(
    planDestination !== null && copyRx('cards.roomPeek.walkHereButton').test(planDestination.walk),
    'and the destination offers to walk here, being the last step',
    JSON.stringify(planDestination)
  );
  check(
    planNeighbour !== null &&
      (planNeighbour.onPlan
        ? copyRx('cards.roomPeek.walkHereButton').test(planNeighbour.walk)
        : copyRx('cards.roomPeek.walkToButton').test(planNeighbour.walk)),
    'and a neighbour offers what fits it: walk here on the plan, plan route off it',
    JSON.stringify(planNeighbour)
  );

  /*
   * The one that was broken. Before the fix the panel simply sat there: the
   * list was empty so the navigation hook ignored Enter, and the form had
   * nothing to submit.
   */
  const beforeWalk = await evaluate(`
    (() => {
      const open = !!document.querySelector('.route-panel');
      const refused = !!document.querySelector('.route-refused');
      return { open, refused };
    })()
  `);
  await press('Enter', 'Enter', 13);
  /*
   * The scripted party has this character following Soul, so the walk is asked
   * about first (`FollowerPrompt`), over the route panel and with the caret on
   * the answer that starts nothing.
   */
  const followerAsk = `document.querySelector('[aria-labelledby="follower-prompt-title"]')`;
  await waitFor(async () => evaluate(`!!${followerAsk}?.contains(document.activeElement)`));
  const asked = JSON.parse(
    await evaluate(`
      (() => {
        const ask = ${followerAsk};
        if (!ask) return JSON.stringify({ found: false });
        const box = ask.getBoundingClientRect();
        const over = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return JSON.stringify({
          found: true,
          onTop: ask.contains(over),
          caret: document.activeElement?.innerText ?? '',
          panel: !!document.querySelector('.route-panel')
        });
      })()
    `)
  );
  check(
    asked.found && asked.onTop && asked.panel && isCopy(asked.caret, 'movement.followerStay'),
    'a walk started on a party follower asks first, over the route panel',
    JSON.stringify(asked)
  );
  // Going is agreed to here, and for every loop and route the rest of the run starts.
  await evaluate(`
    (() => {
      const go = () => ${followerAsk}?.querySelector('.reset-actions button:last-child')?.click();
      new MutationObserver(go).observe(document.body, { childList: true, subtree: true });
      go();
    })()
  `);
  /*
   * Either outcome, waited for: the panel closing and a refusal appearing are
   * the two things a second Enter can do, and doing neither is the regression
   * this section exists for. The wait times out into exactly that reading
   * rather than into a hung run, so the check below still says what happened.
   */
  await waitFor(async () =>
    evaluate(
      `!document.querySelector('.route-panel') || !!document.querySelector('.route-refused')`
    )
  );
  const afterWalk = await evaluate(`
    (() => {
      const open = !!document.querySelector('.route-panel');
      const refused = document.querySelector('.route-refused')?.innerText ?? null;
      return { open, refused };
    })()
  `);
  // Either it started walking — the panel closes and the caret goes back to the
  // terminal — or it said why not. Doing nothing is the regression.
  check(
    !afterWalk.open || afterWalk.refused !== null,
    'and a second Enter walks it, rather than doing nothing',
    `before ${JSON.stringify(beforeWalk)} after ${JSON.stringify(afterWalk)}`
  );
  /*
   * A refusal leaves the panel standing. Whether this walk is refused depends
   * on a move from above still being unanswered.
   */
  if (afterWalk.open) {
    check(await closeRoutePanel(), 'and a refused walk leaves a panel that closes');
  }
  /*
   * And the caret is back in the terminal. Typing is what stops a walk, so
   * the hand that started one has to be able to type at once.
   */
  if (!afterWalk.open) {
    const caret = await readUntil(
      () => evaluate(`!!document.activeElement?.closest('.xterm')`),
      (inTerminal) => inTerminal === true
    );
    check(
      caret === true,
      'and starting it hands the caret back to the terminal',
      await evaluate(`document.activeElement?.className ?? 'none'`)
    );
  }

  /*
   * And now a route really is being walked, which is the one moment the
   * Navigation card is the *route's*: named for it in the heading, with the
   * destination as a control rather than as text.
   *
   * A room the character is not in opens in the route panel, as a room clicked
   * on the map does -- the same `chooseOnMap`, so the two cannot drift apart.
   * Asserted here rather than under the lap further down: a lap hides the leg
   * it is walking, because the route is the mechanism and not the thing
   * happening.
   */
  if (!afterWalk.open) {
    // Waited for: the panel closes as the walk is asked for, and the card
    // turns only when main's first walk push reaches it. Read once, this
    // failed whenever the smoke ran after the gate's heavier steps.
    const routeHead = await readUntil(
      () => evaluate(`document.querySelector('.navigation-card')?.dataset.face ?? ''`),
      (face) => face === 'route'
    );
    check(
      routeHead === 'route',
      'walking a route names the Navigation card for it',
      String(routeHead)
    );
    const heading = await evaluate(`
      (() => {
        const button = document.querySelector('.navigation-card .walk-destination button.lookup');
        if (!button) return '';
        button.click();
        return button.innerText.trim();
      })()
    `);
    check(
      String(heading).length > 0,
      'and names where it is going as a control',
      String(routeHead)
    );
    const panelText = await readUntil(
      () =>
        evaluate(`document.querySelector('.route-panel')?.innerText.replace(/\\s+/g, ' ') ?? ''`),
      (panelText) => panelText.includes(String(heading))
    );
    check(
      String(heading).length > 0 && panelText.includes(String(heading)),
      'and pressing it opens the route panel on that room',
      `${String(heading)} -- ${JSON.stringify(panelText)}`
    );
    /*
     * Alt G is *Walk it* from the keyboard. Waited for the plan first, since
     * the chord is bound only while there is one to walk; then any of the
     * three answers a press can have, and doing nothing is the failure.
     */
    await waitFor(async () => evaluate(`!!document.querySelector('.route-panel .route-run')`));
    await press('g', 'KeyG', 71, 1);
    await waitFor(async () =>
      evaluate(
        `!document.querySelector('.route-panel') || !!document.querySelector('.route-refused, .route-redrawn')`
      )
    );
    const altWalk = await evaluate(`
      (() => ({
        open: !!document.querySelector('.route-panel'),
        answered: !!document.querySelector('.route-refused, .route-redrawn')
      }))()
    `);
    check(
      !altWalk.open || altWalk.answered,
      'and Alt G walks the plan on screen, as Walk it does',
      JSON.stringify(altWalk)
    );
    if (altWalk.open) {
      check(await closeRoutePanel(), 'and a refused Alt G leaves a panel that closes');
    }
  }

  // Leave nothing running, and put the caret back where it lives.
  await evaluate(`(window.mudengine.stopMoving('${SESSION}'), true)`);
  /*
   * Both effects, waited for: the transport turning from stop into play is the
   * walk having actually ended rather than the message having merely been
   * sent, and no panel is left standing above it. Read off the transport and
   * not the heading — a *stopped* route is still drawn as a route, so a
   * heading that stops saying ROUTE is a thing that never happens.
   */
  await waitFor(async () =>
    evaluate(`
      (() => {
        if (document.querySelector('.route-panel')) return false;
        const controls = [...document.querySelectorAll('.navigation-card > header .card-heading-action')]
          .map((b) => b.dataset.action);
        return controls.includes('play') && !controls.includes('stop');
      })()
    `)
  );

  /*
   * And answer the step the walk already sent.
   *
   * Stopping a walk cannot un-send the command in flight -- the protocol has no
   * cancel, which is the whole reason the queue exists -- so the tracker is
   * left holding an unanswered move. A real server always answers one; this
   * fixture does not unless it is told to, and an unanswered move sits in the
   * expectation queue until *some* room block arrives and is matched against a
   * direction typed twenty checks earlier. Which is exactly the failure the
   * queue exists to make impossible, arriving through the harness instead: the
   * discovery test below recorded its new room against `se` rather than against
   * the command that actually reached it.
   *
   * `There is no exit in that direction!` is the honest answer here, and the
   * one that consumes a move without moving anybody.
   */
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[0;31mThere is no exit in that direction!\x1b[0m\r\n' +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
          'latin1'
        )
      ),
    /no exit in that direction/,
    { prompt: true }
  );
  // A loop is the palette command, the runner, the walker and the Navigation
  // card in one gesture: running "Loop: Smoke loop" must put a real step on the
  // socket and the loop's name on the card, and stopping it must stop both.
  // Sampled before the gesture: the step can reach the wire faster than the
  // evaluates that follow the click, and a snapshot taken after it misses it.
  /*
   * The picker is what play will move, and it is on the card whatever the
   * character was last doing.
   *
   * A walk was stopped a few lines above, so the card is the route's -- and
   * the picker is still there, with the stopped route first and every lap
   * under it. That is the whole of why it is one control: without it a route
   * that ended at a shut door left the card with no way to start anything.
   */
  {
    const rows = await dropdown.listed('.navigation-card .loop-card-picker');
    const offered = rows === null ? 'no picker' : rows.map((row) => row.value).join('|');
    check(
      /^\|/.test(String(offered)) && /Smoke loop/.test(String(offered)),
      'the stopped route is what play would move, with the loops under it',
      String(offered)
    );
  }
  /*
   * The loop face's picker opens when it is clicked.
   *
   * It did not while it was a native `<select>` carrying `keepFocus` on
   * `mousedown` like every other control in the rail: every loop was in the
   * list and clicking it showed none of them, which reads as a card that has
   * lost its loops rather than as a control refusing the caret.
   *
   * It is the client's dropdown now, so the assertion is the effect: a click
   * on it draws its list.
   */
  {
    const rows = await dropdown.listed('.loop-card-picker');
    check(
      rows !== null,
      'the loop picker is left free to open its own popup',
      rows === null ? 'no list' : 'ok'
    );
    /* And it really is holding every loop, not merely the one on show: the
       closed control draws the chosen option and nothing else. */
    const options = (rows ?? []).map((row) => row.value);
    check(
      Array.isArray(options) && options.includes('Smoke loop'),
      'and holds the character’s loops as its options',
      JSON.stringify(options)
    );
  }

  /*
   * The fixture's fight has run since the opening volley, and a loop started
   * mid-fight now waits it out rather than stepping out of the room
   * (`LoopRunner`'s fighting wait, captured live 2026-09-01) — the walker
   * likewise refuses to start a walk in combat. So the server ends the fight
   * here, before the loop is asked to walk, and the fixture re-engages it
   * after these checks: everything later about combat reads the fight as
   * still running.
   */
  for (const socket of liveSockets) {
    socket.write(
      Buffer.from('\x1b[0;36m*Combat Off*\x1b[0m\r\n\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n', 'latin1')
    );
    /*
     * **And the room empties**, which the fight ending does not say on its own.
     *
     * A lap fights whatever the auto-combat switch says (todo 03,
     * 2026-09-06): the loop is chosen for what lives on it. This room still
     * lists the orc rogue the opening volley put in it, so the lap's first act
     * became `a orc rogue` rather than a step — correct, and not what the
     * check below is about. A listing is authoritative and replaces what is
     * there, so the same room reprinted with no `Also here:` line is the
     * server saying the fight's monsters are gone, which is the state the
     * fixture was implicitly assuming all along.
     */
    socket.write(
      Buffer.from(
        '\x1b[1;36mNewhaven, Village Entrance\x1b[0m\r\n' +
          '\x1b[0;32mObvious exits: \x1b[1;33mnorth\x1b[0;32m, \x1b[1;33msouth\x1b[0m\r\n' +
          '\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n',
        'latin1'
      )
    );
  }
  /*
   * Both of them landed **in the client's own state**, which is the effect and
   * not the bytes: the lap started below waits a fight out rather than stepping
   * out of the room, so a loop asked to walk before the tracker has read
   * `*Combat Off*` stands there and every check under it says it is not
   * walking. A wait on the framed line is too early — the line is read, and
   * what decides is what the tracker made of it — and the fixed 700ms this
   * replaces was the same bet with no reading behind it at all.
   */
  await readUntil(
    () => evaluate(`window.mudengine.getCharacter('${SESSION}')`),
    (state) =>
      state?.combat?.engaged === false &&
      !/orc rogue/.test(JSON.stringify(state?.room?.occupants ?? []))
  );

  const beforeLoop = received.length;
  await press('k', 'KeyK', 75, 2);
  await paletteReady();
  await type('.palette input', 'loop');
  const row = await readUntil(
    () =>
      evaluate(`
    (() => {
      const li = document.querySelector('.palette li[data-command="loop:Smoke loop"]');
      if (li) li.click();
      return !!li;
    })()
  `),
    (row) => row
  );
  check(row, 'the palette offers the loop the character configured');
  if (!row) {
    // Leave nothing half-open for the checks that follow: a palette left up
    // with 'loop' in its filter starves every later palette gesture.
    await press('Escape', 'Escape', 27);
    await gone('.palette');
  }
  /*
   * The card *become* the lap's, waited for: starting a loop is a message to
   * main and a push back, and every check below reads what the card says.
   *
   * Off the heading, and not off the card's text: the picker lists every lap
   * the character has, by name, so `Smoke loop` is in the card while it is
   * still the route's — a wait on that answers before the click has done
   * anything and the first of these checks then reads a card saying ROUTE.
   */
  await waitFor(async () =>
    evaluate(`/loop/i.test(document.querySelector('.navigation-card h2')?.innerText ?? '')`)
  );
  /*
   * Starting a loop makes the Navigation card the loop's, and nothing else's.
   *
   * The card draws **one** face -- what the character is doing, in the player's
   * own three words -- so this is the whole feature in one assertion: the only
   * crumb there is says Loop, and there is no Route face beside it describing
   * the lap's own footwork.
   */
  const faces = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.navigation-card');
        if (!card) return JSON.stringify({ found: false });
        return JSON.stringify({
          found: true,
          face: card.dataset.face ?? '',
          heading: card.querySelector('h2')?.innerText.trim() ?? '',
          crumbs: [...card.querySelectorAll('.crumb')].map((c) => c.innerText.trim())
        });
      })()
    `)
  );
  // One face, named in the heading: a lone crumb would read as a tab that does
  // nothing, and `NAVIGATION` over it would leave the card's one question --
  // routing, looping or stopped -- unanswered.
  check(
    faces.found &&
      faces.face === 'loop' &&
      isCopy(faces.heading, 'cards.navigation.loop.title') &&
      faces.crumbs.length === 0,
    'starting a loop makes the card the loop, and only the loop',
    JSON.stringify(faces)
  );
  const loopCard = await evaluate(
    `document.querySelector('.navigation-card')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  check(/Smoke loop/.test(loopCard), 'and the card names the running loop', loopCard);

  /*
   * And the lap as a progression: what is behind, what it is walking to, and
   * what is still owed.
   *
   * The emphasis runs the other way from the reading order — `done` quietest,
   * `now` loudest, `left` in between — because the reader does not care what
   * they have done and cares most about what is next. Asserted as *marks and
   * their colours*, since the grammar is stated once in the stylesheet and any
   * card that adopts it has to read the same way.
   */
  const lap = JSON.parse(
    await evaluate(`
      (() => {
        const list = document.querySelector('.navigation-card .progression');
        if (!list) return JSON.stringify({ found: false });
        const rows = [...list.children].map((li) => ({
          state: li.dataset.progress,
          colour: getComputedStyle(li).color,
          marker: getComputedStyle(li, '::before').content
        }));
        const accent = getComputedStyle(document.documentElement)
          .getPropertyValue('--accent')
          .trim();
        return JSON.stringify({ found: true, rows, accent, count: rows.length });
      })()
    `)
  );
  check(
    lap.found && lap.count > 0,
    'the Loop face lists the lap it is walking',
    JSON.stringify(lap)
  );
  check(
    lap.rows?.every((row) => ['done', 'now', 'left'].includes(row.state)),
    'and every stop says which of the three it is',
    JSON.stringify(lap.rows)
  );
  check(
    lap.rows?.filter((row) => row.state === 'now').length <= 1,
    'with exactly one of them the one being walked to',
    JSON.stringify(lap.rows?.map((row) => row.state))
  );
  /*
   * The one loud row, and the quiet one, proved by their own paint rather than
   * by their class: a stylesheet that stopped applying would still leave the
   * attributes in place.
   */
  const nowRow = lap.rows?.find((row) => row.state === 'now');
  const leftRow = lap.rows?.find((row) => row.state === 'left');
  check(
    nowRow === undefined || nowRow.colour !== leftRow?.colour,
    'and it is painted differently from what is still to come',
    JSON.stringify({ now: nowRow, left: leftRow })
  );
  check(
    nowRow === undefined || /▸/.test(String(nowRow.marker)),
    'and carries the bearing mark, which nothing else on the list does',
    JSON.stringify(nowRow)
  );

  /*
   * And a picture of it, for the reason the pack's own screenshot exists:
   * geometry is the one thing no assertion here catches, and this card is all
   * new geometry — two crumbs in the heading, and a bar where the loop's stop
   * used to be a row of text.
   */
  await evaluate(`
    (() => {
      const card = document.querySelector('.navigation-card');
      if (card) card.scrollIntoView({ block: 'center' });
      return !!card;
    })()
  `);
  await painted();
  await capture('smoke-navigation.png', 'the Navigation card, running a loop');
  /*
   * The transport, which is the movement's rather than the lap's: one stop,
   * in the heading beside the chip (todo 05), and no skip. No pause -- a stop
   * keeps the lap's place, so play is the resume and a third word for the
   * same state was a distinction nobody could hold.
   */
  const running = await evaluate(
    `[...document.querySelectorAll('.navigation-card > header .card-heading-action')].map((b) => b.dataset.action).join(',')`
  );
  check(
    /stop/.test(String(running)) &&
      !/skip/.test(String(running)) &&
      !/pause/.test(String(running)) &&
      !/play/.test(String(running)),
    'with stop in the heading, and no pause, play or skip beside it',
    String(running)
  );
  const stepped = await readUntil(
    async () => received.slice(beforeLoop),
    // `received` holds what the socket got, which is not always a string.
    (stepped) => stepped.some((line) => /^(n|s)$/.test(String(line).trim()))
  );
  check(
    stepped.some((line) => /^(n|s)$/.test(String(line).trim())),
    'and the first step of the loop reached the wire',
    JSON.stringify(stepped)
  );

  /*
   * The map draws where the character is going, over the map of where it is.
   *
   * The leg being walked is a line along the corridors it walks, and the
   * stops the lap still owes are rings -- a loop is a list of places, so its
   * legs are drawn only as they are planned. Asserted here because this is the
   * one moment in the run when a route and a lap are both live: the loop is
   * running, its first leg is on the wire, and the fixture has not answered
   * the room, so nothing has been walked off the route yet.
   */
  /*
   * Read the moment it is drawn, not a moment later: the fixture never answers
   * the move, so the walker gives up on it after its own deadline
   * (`tuning.walk.stepTimeoutMs`) and the leg goes with it. The quest-book
   * tour that once stood between the loop starting and this read (2026-09-07)
   * put the read at that deadline, and the checks passed or failed by which
   * push the renderer had applied last. So this polls for the effect from the
   * step going out, bounded well inside the deadline, and keeps the last
   * reading for the refusal to name.
   */
  let trail = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    trail = await evaluate(`
    (() => {
      const plan = document.querySelector('.map-card .map-plan');
      if (plan === null) return null;
      const ring = plan.querySelector('.map-stop');
      const halo = plan.querySelector('.map-onroute');
      return {
        legs: plan.querySelectorAll('.map-trail line').length,
        onRoute: plan.querySelectorAll('.map-onroute').length,
        stops: plan.querySelectorAll('.map-stop').length,
        // What actually won, not merely what was drawn. Both marks sit inside
        // a room's group beside its shape, and the shape's own fill and edge
        // used to outrank them -- a lap stop on a shop came out amber, which
        // is the hue that already means "shop".
        ringFill: ring && getComputedStyle(ring).fill,
        ringStroke: ring && getComputedStyle(ring).stroke,
        ringDashes: ring && getComputedStyle(ring).strokeDasharray,
        haloStroke: halo && getComputedStyle(halo).stroke,
        shapeStroke: getComputedStyle(
          plan.querySelector('.map-room:not([data-kind="here"]) > .map-shape')
        ).stroke
      };
    })()
  `);
    if (trail !== null && trail.legs > 0 && trail.onRoute > 0) break;
    await sleep(100);
  }
  check(
    trail !== null && trail.legs > 0 && trail.onRoute > 0,
    'the map draws the leg the loop is walking',
    JSON.stringify(trail)
  );
  check(
    trail !== null && trail.stops > 0,
    'and rings the stops the lap still owes',
    JSON.stringify(trail)
  );
  /*
   * Shape carries the difference and hue reinforces it (§6), so both have to
   * survive the cascade: the lap's ring is hollow and dashed where the `you`
   * ring is solid, and neither it nor the route's halo wears the edge an
   * ordinary room wears.
   */
  check(
    trail !== null &&
      trail.ringFill === 'none' &&
      trail.ringStroke !== trail.shapeStroke &&
      /\d/.test(String(trail.ringDashes)) &&
      trail.haloStroke === 'none',
    'and draws both marks in their own colours rather than the room’s',
    JSON.stringify(trail)
  );
  /*
   * And there is still no Route face beside it: a loop's legs are the
   * mechanism, not the thing happening, and the card reports what the player
   * would say the character is doing.
   */
  const soleFace = await evaluate(`
    (() => {
      const card = document.querySelector('.navigation-card');
      if (!card) return 'no card';
      const tabs = [...card.querySelectorAll('.crumb[data-tab]')].map((c) => c.dataset.tab);
      return [card.dataset.face ?? '', ...tabs].join(',');
    })()
  `);
  check(
    String(soleFace).split(',')[0] === 'loop' && !String(soleFace).split(',').includes('route'),
    'and the lap never draws a Route face beside it',
    String(soleFace)
  );

  /*
   * ------------------------------------------------- assert: the quest book
   *
   * The realm has no Quests table; this book is assembled from the scripts its
   * NPCs run (`indexQuests.ts`), so the thing worth proving end to end is that
   * the derivation survives the conversion, the IPC and the card — a book that
   * is empty here is a chain that broke somewhere along it.
   *
   * Brought out of the palette, which is also the check that a put-away card
   * is reachable at all: a card nobody can find does not exist.
   */
  await evaluate(`document.querySelector('.route-panel .route-search button')?.click()`);
  await gone('.route-panel');
  await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, ${JSON.stringify(copy('cards.quests.title'))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const openedQuests = await readUntil(
    () =>
      evaluate(`
    (() => {
      const row = document.querySelector('.palette li[data-command="card:quests"]');
      if (!row) return 'no palette entry';
      // The row itself, as every other palette check here does. A row carries
      // its own pin control, so a querySelector for a button finds THAT --
      // which pins the command and never runs it, and the check then passes
      // while nothing has happened. No backticks in here: this is inside a
      // template literal and one would end it.
      row.click();
      return 'clicked';
    })()
  `),
    (openedQuests) => openedQuests === 'clicked'
  );
  check(openedQuests === 'clicked', 'the Quest Book is reachable from the palette', openedQuests);
  // The book itself, assembled in main and pushed: a card drawn before its rows
  // have arrived is what the check below would otherwise read as an empty realm.
  await shown('.quest-card .quest-tile');

  const book = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.quest-card');
        if (!card) return JSON.stringify({ error: 'no card' });
        // The quests, not the shelves' heads, which are rows of the same body.
        const rows = [...card.querySelectorAll('.quest-tile')];
        return JSON.stringify({
          rows: rows.length,
          shelves: [...card.querySelectorAll('.quest-shelf-head')].map((th) =>
            th.innerText.replace(/\s+/g, ' ').trim()
          ),
          first: rows[0]?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
          facets: [...card.querySelectorAll('.table-facets .chip')].map((c) => c.innerText.trim())
        });
      })()
    `)
  );
  check(book.rows > 0, 'the realm’s quests are assembled and listed', JSON.stringify(book));
  check(
    Array.isArray(book.facets) && book.facets.length > 0,
    'and they can be cut by who each is for',
    JSON.stringify(book.facets)
  );
  // Shelved in the card's own order, with a head naming each shelf that has a
  // row on it; a book with rows and no head is one whose order says nothing.
  check(
    Array.isArray(book.shelves) && book.shelves.length > 0,
    'and they are shelved under a head that says why they are in that order',
    JSON.stringify(book.shelves)
  );

  /*
   * Hiding is the whole of what this card lets a player record, because the
   * counters are server-side and no command prints one — so it is the one
   * behaviour worth driving rather than reading.
   */
  const hidQuest = await evaluate(`
    (() => {
      const before = document.querySelectorAll('.quest-card .quest-tile').length;
      const hide = document.querySelector('.quest-card .quest-tile-hide');
      if (!hide) return JSON.stringify({ error: 'no hide control' });
      hide.click();
      return JSON.stringify({ before });
    })()
  `);
  const afterHide = await readUntil(
    () => evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`),
    (afterHide) => Number(afterHide) === JSON.parse(hidQuest).before - 1
  );
  check(
    Number(afterHide) === JSON.parse(hidQuest).before - 1,
    'hiding a quest takes it out of the book',
    `${hidQuest} -> ${afterHide}`
  );

  /*
   * And it can be brought back, or hiding would be a one-way door. Keyed on
   * the action's own id rather than on an English label, which is what the
   * rest of this file does and what keeps a reworded button from failing a
   * check about behaviour.
   */
  await evaluate(
    `document.querySelector('.quest-card [data-action="show-hidden"]')?.click() ?? null`
  );
  const restored = await readUntil(
    () => evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`),
    (restored) => Number(restored) === JSON.parse(hidQuest).before
  );
  check(
    Number(restored) === JSON.parse(hidQuest).before,
    'and the hidden ones can be brought back',
    `${restored} of ${JSON.parse(hidQuest).before}`
  );
  /*
   * ------------------------------------- assert: the track under the table
   *
   * A quest is a counter and its steps advance it, so opening one draws a
   * track: a node per step down a connecting line. Driven rather than read,
   * because the two things worth proving about it are both behaviours.
   */
  const openedQuest = JSON.parse(
    await evaluate(`
      (() => {
        const name = document.querySelector('.quest-card .quest-tile-name');
        if (!name) return JSON.stringify({ error: 'no quest to open' });
        const label = name.innerText.trim();
        name.click();
        return JSON.stringify({ label });
      })()
    `)
  );
  await shown('.quest-card .quest-track .quest-node');
  const track = JSON.parse(
    await evaluate(`
      (() => {
        const el = document.querySelector('.quest-card .quest-track');
        if (!el) return JSON.stringify({ error: 'no track' });
        return JSON.stringify({
          heading: el.querySelector('h4')?.innerText.trim() ?? '',
          steps: el.querySelectorAll('.quest-step').length,
          nodes: el.querySelectorAll('.quest-node').length,
          done: el.querySelectorAll('.quest-step[data-state="done"]').length,
          next: el.querySelectorAll('.quest-step[data-state="next"]').length,
          marked: document.querySelectorAll('.quest-card .quest-tile[data-open="true"]').length
        });
      })()
    `)
  );
  check(
    track.steps > 0 && track.nodes === track.steps,
    'a quest opens into a track with a node on every step',
    JSON.stringify(track)
  );
  /*
   * Case-folded, because `innerText` reports what is **rendered** and the
   * heading is `text-transform: uppercase`. Comparing it raw failed the gate
   * on `SMASH` vs `Smash` — a check about which quest the track belongs to,
   * failing on a CSS property that has nothing to do with the question.
   */
  check(
    track.heading.toLowerCase() === openedQuest.label.toLowerCase() && track.marked === 1,
    'and the track names the quest, whose row is marked',
    JSON.stringify({ ...track, asked: openedQuest.label })
  );
  /*
   * The counters are server-side and no command prints one, so nothing here is
   * ever inferred: until the player says otherwise every step is outstanding
   * and exactly one is next. A book that opened with steps already greyed
   * would be the client guessing in the reassuring direction.
   */
  check(
    track.done === 0 && track.next === 1,
    'and nothing is done until the player says it is',
    JSON.stringify(track)
  );

  await evaluate(`document.querySelector('.quest-card .quest-node')?.click() ?? null`);
  await shown('.quest-card .quest-step[data-state="done"]');
  const marked = JSON.parse(
    await evaluate(`
      (() => JSON.stringify({
        done: document.querySelectorAll('.quest-card .quest-step[data-state="done"]').length,
        folded: document.querySelectorAll('.quest-card .quest-done-fold .quest-step[data-state="done"]').length,
        foldOpen: document.querySelector('.quest-card .quest-done-fold > details')?.open ?? null,
        clear: !!document.querySelector('.quest-card .quest-track-head button')
      }))()
    `)
  );
  check(
    marked.done >= 1 && marked.clear,
    'marking a step greys it, and says how to take it back',
    JSON.stringify(marked)
  );
  check(
    marked.folded === marked.done && marked.foldOpen === false,
    'and folds it into the closed done row at the top of the steps',
    JSON.stringify(marked)
  );
  await evaluate(`document.querySelector('.quest-card .quest-track-head button')?.click() ?? null`);
  await waitFor(
    async () =>
      Number(
        await evaluate(
          `document.querySelectorAll('.quest-card .quest-step[data-state="done"]').length`
        )
      ) === 0
  );
  check(
    Number(
      await evaluate(
        `document.querySelectorAll('.quest-card .quest-step[data-state="done"]').length`
      )
    ) === 0,
    'and taking it back puts every step back',
    'cleared'
  );

  /*
   * The track is a detail *of a row*, and a filter that hides the row has to
   * close it. It did not: opening a quest and then muting the facet it is in
   * left its steps on screen under a table that no longer listed it -- a panel
   * with nothing visible to say where it came from. The find field is the same
   * code path and one gesture, so it is what drives it here.
   *
   * The positive control is above: the checks that the track was there at all
   * with a node on every step. Without them "no track" passes just as well for
   * a track that never rendered.
   */
  await evaluate(`
    (() => {
      const el = document.querySelector('.quest-card .table-find input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'zzzz-no-such-quest');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await gone('.quest-card .quest-tile');
  const orphaned = JSON.parse(
    await evaluate(`
      (() => JSON.stringify({
        rows: document.querySelectorAll('.quest-card .quest-tile').length,
        track: !!document.querySelector('.quest-card .quest-track')
      }))()
    `)
  );
  check(
    orphaned.rows === 0 && !orphaned.track,
    'filtering the opened quest away closes its track',
    JSON.stringify(orphaned)
  );
  await evaluate(`
    (() => {
      const el = document.querySelector('.quest-card .table-find input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () =>
      Number(await evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`)) ===
      JSON.parse(hidQuest).before
  );
  check(
    Number(await evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`)) ===
      JSON.parse(hidQuest).before,
    'and clearing the filter brings the book back',
    'restored'
  );

  /*
   * ------------------------------------- the realm counts the quest itself
   *
   * Until 2026-09-07 this card said in as many words that a quest counter
   * could not be known: it is a server-side ability, no command printed one,
   * and a book that guessed would guess in the reassuring direction. `abil`
   * prints every one of them on GreaterMUD, so the progress on this card is
   * now a *fact* wherever a listing has been read, and this is the only place
   * the whole chain -- wire, tracker, IPC, card -- is driven end to end.
   *
   * The find field narrows to the quest the listing names, so the check does
   * not depend on which row happens to sort first.
   */
  const findQuest = async (query) => {
    await evaluate(`
      (() => {
        const el = document.querySelector('.quest-card .table-find input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(query)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    // The table narrowed to the quest named, which is what the row below is
    // read off: the find field is debounced, so the row standing here a moment
    // ago is the one the query before left.
    await readUntil(
      () => evaluate(`document.querySelector('.quest-card .quest-tile')?.innerText ?? ''`),
      (row) => row.toLowerCase().includes(query.toLowerCase())
    );
    /*
     * Opened, and only if it is not open already -- the same click closes it,
     * and this is called twice against the same quest so that the reading
     * before the listing and the reading after it are of one row.
     */
    await evaluate(`
      (() => {
        const row = document.querySelector('.quest-card .quest-tile');
        if (!row) return false;
        if (row.getAttribute('data-open') !== 'true') row.querySelector('.quest-tile-name')?.click();
        return true;
      })()
    `);
    await shown('.quest-card .quest-track');
    return JSON.parse(
      await evaluate(`
        (() => {
          const track = document.querySelector('.quest-card .quest-track');
          return JSON.stringify({
            open: !!track,
            name: track?.querySelector('h4')?.innerText.trim() ?? null,
            steps: track ? track.querySelectorAll('.quest-step').length : 0,
            nodes: track ? track.querySelectorAll('.quest-node').length : 0,
            buttons: track ? track.querySelectorAll('button.quest-node').length : 0,
            done: track ? track.querySelectorAll('.quest-step[data-state="done"]').length : 0,
            head: track?.querySelector('.quest-track-head')?.innerText.trim() ?? '',
            /*
             * Measured, not counted. The name column clips with an ellipsis
             * and the chip is the last thing on the line, so a chip that is in
             * the DOM can still be entirely outside the cell it belongs to --
             * which a node count cannot see. The check is that it has a box,
             * and that the box is inside its own cell's.
             */
            chips: (() => {
              const chip = document.querySelector('.quest-card .quest-tile-count');
              if (!chip) return null;
              const cell = chip.closest('.quest-tile');
              const c = chip.getBoundingClientRect();
              const t = cell.getBoundingClientRect();
              return {
                width: Math.round(c.width),
                text: chip.innerText.trim(),
                inside: c.left >= t.left - 1 && c.right <= t.right + 1
              };
            })()
          });
        })()
      `)
    );
  };

  /*
   * The positive control, and it is the one that matters: with nothing read
   * off the wire the same quest is drawn as untouched and every node is a
   * control. Without it, "the realm's count is showing" would pass just as
   * well for a card that had stopped drawing nodes at all.
   */
  const beforeAbil = await findQuest('GoodQuest');
  check(
    beforeAbil.open && beforeAbil.done === 0 && beforeAbil.buttons === beforeAbil.nodes,
    'before any listing the quest is unstarted and every node is a control',
    JSON.stringify(beforeAbil)
  );

  await evaluate(`(window.mudengine.input('${SESSION}', 'abil\\r'), true)`);
  const afterAbil = await readUntil(
    () => findQuest('GoodQuest'),
    (afterAbil) => afterAbil.done > 0
  );
  check(
    afterAbil.done > 0,
    'an `abil` listing moves the quest book to where the realm says the character is',
    JSON.stringify(afterAbil)
  );
  /*
   * And the nodes stop being controls. A click would write a preference the
   * next listing overrules, which is a control bound to nowhere -- worse than
   * none. The head says where the number came from instead, because the
   * realm's count and a note the player left themselves are different kinds
   * of claim about the same quest.
   */
  check(
    afterAbil.buttons === 0 && afterAbil.nodes === afterAbil.steps,
    'and the nodes become the realm’s own figures rather than controls',
    JSON.stringify(afterAbil)
  );
  check(
    copyRx('cards.quests.progress.realm').test(afterAbil.head),
    'and the track says the count is the realm’s, not the player’s',
    JSON.stringify(afterAbil.head)
  );
  /*
   * On the row too, so *which chains am I part-way through* is answered
   * without opening thirty-nine tracks -- and **drawn**, not merely present.
   * The name column clips with an ellipsis and the chip sits at the end of the
   * line, so this asserts it has a width and that it is inside its own cell.
   */
  check(
    afterAbil.chips !== null &&
      afterAbil.chips.width > 0 &&
      afterAbil.chips.inside &&
      /^\d+\/\d+$/.test(afterAbil.chips.text),
    'and the row carries the figure, drawn inside its own column',
    JSON.stringify(afterAbil.chips)
  );

  /*
   * ------------------------------- a step you kill for, and its reward's name
   *
   * Reported live 2026-09-15 against the Phoenix chain, which is why the check
   * names it: its second step's flag is handed over by the **dread mystic's
   * death spell**, and until the traversal rooted at `Monsters.DeathSpell` the
   * book drew that step as a rank and a `yellowed note` with nothing about
   * where either came from. And `yellowed note` is an item -- with a weight, a
   * price and a row number -- that this one card printed as plain text.
   *
   * Driven end to end because both halves cross a boundary the unit tests
   * cannot: the first is the conversion reaching the card through IPC, and the
   * second is a click opening the panel the name belongs to.
   */
  await findQuest('PhoenixQuest');
  const phoenix = JSON.parse(
    await evaluate(`
      (() => {
        const track = document.querySelector('.quest-card .quest-track');
        if (!track) return JSON.stringify({ error: 'no track' });
        const kill = track.querySelector('.quest-kill');
        const gives = [...track.querySelectorAll('.quest-give button.lookup')];
        return JSON.stringify({
          killSaid: kill?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
          killIsControl: !!kill?.querySelector('button.lookup'),
          // The place beside it, which is what makes the fight somewhere you
          // can be sent rather than a name with no map reference.
          killWhere: kill?.closest('.quest-step')?.querySelector('.quest-where')?.innerText.trim() ?? null,
          rewards: gives.map((b) => b.innerText.trim())
        });
      })()
    `)
  );
  check(
    /dread mystic/i.test(String(phoenix.killSaid)) && phoenix.killIsControl,
    'a step a monster’s death hands over says what to kill, and names it as a control',
    JSON.stringify(phoenix)
  );
  check(
    Array.isArray(phoenix.rewards) && phoenix.rewards.some((name) => /yellowed note/i.test(name)),
    'and what it gives you is a name you can open, not text',
    JSON.stringify(phoenix.rewards)
  );
  /*
   * And the click actually reaches the realm. The control existing and the
   * panel opening on it are different claims, and it is the second one the
   * report was about.
   */
  await evaluate(`
    (() => {
      const give = [...document.querySelectorAll('.quest-give button.lookup')]
        .find((b) => /yellowed note/i.test(b.innerText));
      if (!give) return false;
      give.click();
      return true;
    })()
  `);
  await shown('.reference-popover');
  const gaveDetail = await evaluate(
    `document.querySelector('.reference-popover')?.innerText ?? ''`
  );
  check(
    /yellowed note/i.test(String(gaveDetail)),
    'and clicking it opens the realm’s answer about that item',
    String(gaveDetail).replace(/\s+/g, ' ').slice(0, 120)
  );
  // Escape, which is this panel's own way out: it has no close control, it
  // never takes the caret, and the caret lives in the terminal.
  for (const type of ['keyDown', 'keyUp']) {
    await cdp('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
  }
  await gone('.reference-popover');

  /*
   * ------------------------------------ the source line of a quest item
   *
   * Reported 2026-09-15 (todo 02): the book said *golden egg -- kill
   * necromancer in Amethyst Cave*, and the monster and the room in that line
   * are an entity and a place, both plain text on the card sending the player
   * to them. And the step's own demands sit **above** the counter's arrow
   * rather than below it, which is the realm's own order (`checkability`
   * before `giveability`). What the way into the cave wants is the navigation
   * engine's plan, drawn when the step is planned.
   */
  const wayIn = JSON.parse(
    await evaluate(`
      (() => {
        const track = document.querySelector('.quest-card .quest-track');
        if (!track) return JSON.stringify({ error: 'no track' });
        const egg = [...track.querySelectorAll('.quest-items > li')]
          .find((li) => /golden egg/i.test(li.innerText));
        if (!egg) return JSON.stringify({ error: 'no golden egg row' });
        const step = egg.closest('.quest-step');
        // Where this item's own row sits among the step's parts.
        const order = [...step.querySelector('.quest-what').children];
        const items = order.findIndex((el) => el.contains(egg));
        const flag = order.findIndex((el) => el.querySelector('.quest-flag'));
        return JSON.stringify({
          // The two controls in the source line, which were text.
          killer: [...egg.querySelectorAll('button.lookup')].map((b) => b.innerText.trim()),
          where: [...egg.querySelectorAll('button.quest-where')].map((b) => b.innerText.trim()),
          itemsAt: items,
          flagAt: flag
        });
      })()
    `)
  );
  check(
    Array.isArray(wayIn.killer) && wayIn.killer.some((name) => /necromancer/i.test(name)),
    'and the monster it is taken off is a control, not text',
    JSON.stringify(wayIn.killer)
  );
  check(
    Array.isArray(wayIn.where) && wayIn.where.some((name) => /amethyst cave/i.test(name)),
    'and the room it is in is a walk, not text',
    JSON.stringify(wayIn.where)
  );
  check(
    wayIn.itemsAt >= 0 && wayIn.flagAt >= 0 && wayIn.itemsAt < wayIn.flagAt,
    'and what the step demands is drawn before what it moves the counter to',
    JSON.stringify({ itemsAt: wayIn.itemsAt, flagAt: wayIn.flagAt })
  );

  /*
   * ------------------------------------------- what is already in the pack
   *
   * The one thing a quest book cannot answer from the realm alone, driven end
   * to end because every link in it is a boundary: the `i` listing above, the
   * name-to-row join the tracker makes, `Inventory.rows` over IPC, and the
   * row's own tick. The pack holds `cave roots` and none of the other three
   * sundries the components step asks for, so the check has its own control —
   * a card that ticked everything or nothing would fail one half of it.
   */
  const ticks = JSON.parse(
    await evaluate(`
      (() => {
        const rows = [...document.querySelectorAll('.quest-card .quest-items li')];
        return JSON.stringify({
          rows: rows.length,
          held: rows
            .filter((li) => li.dataset.held === 'true')
            .map((li) => li.innerText.replace(/\\s+/g, ' ').trim()),
          missing: rows.filter((li) => li.dataset.held === 'false').length,
          unanswered: rows.filter((li) => li.dataset.held === undefined).length
        });
      })()
    `)
  );
  check(
    ticks.held.some((name) => /cave roots/i.test(String(name))) &&
      ticks.missing > 0 &&
      ticks.unanswered === 0,
    'the quest book ticks what the pack already holds, and only that',
    JSON.stringify(ticks)
  );

  /*
   * And the picture of it, with the ticked row scrolled to: the assertion
   * above is about the DOM, and a tick that is drawn in the wrong column or
   * under the fold passes it either way.
   */
  await evaluate(`
    (() => {
      const row = document.querySelector('.quest-card .quest-items li[data-held="true"]');
      if (row) row.scrollIntoView({ block: 'center' });
      return !!row;
    })()
  `);
  await painted();
  await capture('smoke-quest-items.png', 'a step’s items, ticked against the pack');

  /*
   * ------------------------------------------- assert: the plan to a step
   *
   * Plan it on a step draws the steps still to do to reach it — what each
   * gathers and how, where it happens, whether the way exists — in the track's
   * place, and the way back is a control. Read as rows under a head rather
   * than as a figure: the fake host places its character, so the plan is
   * priced here, and a fixture that stopped placing it would answer unpriced
   * — both are honest answers and neither is the check.
   */
  const askedPlan = JSON.parse(
    await evaluate(`
      (() => {
        const control = document.querySelector(
          '.quest-card .quest-step:not([data-state="done"]) .quest-plan-btn'
        );
        if (!control) return JSON.stringify({ error: 'no plan control' });
        control.click();
        return JSON.stringify({ clicked: true });
      })()
    `)
  );
  check(
    askedPlan.clicked === true,
    'a step still to do offers to plan the way to it',
    JSON.stringify(askedPlan)
  );
  await shown('.quest-card .quest-plan-head');
  const planned = JSON.parse(
    await readUntil(
      () =>
        evaluate(`
          (() => JSON.stringify({
            rows: document.querySelectorAll('.quest-card .quest-plan > li').length,
            loading: !!document.querySelector('.quest-card .quest-plan-loading'),
            head: document.querySelector('.quest-card .quest-plan-head')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''
          }))()
        `),
      (answer) => !JSON.parse(answer).loading
    )
  );
  check(
    planned.rows > 0 && planned.head.length > 0,
    'and the plan is steps under a head that says where it starts',
    JSON.stringify(planned)
  );
  // And a picture of it, for the reason the book's own exists: the assertion
  // is about the DOM, and a plan drawn as rooms would pass it either way.
  await painted();
  await capture('smoke-quest-plan.png', 'the plan to a quest step, as steps');
  await evaluate(`document.querySelector('.quest-card .quest-plan-back')?.click() ?? null`);
  await gone('.quest-card .quest-plan-head');
  await shown('.quest-card .quest-steps');

  await evaluate(`
    (() => {
      const el = document.querySelector('.quest-card .table-find input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  // The book unnarrowed, so the picture below is of the book and not of one row.
  await readUntil(
    () => evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`),
    (rows) => Number(rows) > 1
  );

  // Opened again, so the picture below shows the track and not just the table.
  await evaluate(`document.querySelector('.quest-card .quest-tile-name')?.click() ?? null`);
  await shown('.quest-card .quest-track');

  /*
   * Into view before the picture. The rail scrolls, and a card brought out at
   * the foot of it is in the DOM and off the bottom of the screenshot -- which
   * is a picture that proves nothing while every assertion above it passes.
   */
  await evaluate(`
    (() => {
      const card = document.querySelector('.quest-card');
      if (card) card.scrollIntoView({ block: 'center' });
      // And the table from its top: the ticked row was scrolled into the
      // middle of it a moment ago, and a picture of the book that starts
      // under its first shelf's head is a picture of an unexplained order.
      const table = document.querySelector('.quest-card .table-scroller');
      if (table) table.scrollTop = 0;
      return !!card;
    })()
  `);
  await painted();
  await capture('smoke-quests.png', 'the realm’s quest book');

  /*
   * And put it back where it was found.
   *
   * This card ships put away, and a check that leaves it on the rail changes
   * what every check after it is looking at -- which is exactly what happened
   * the first time this ran: the reference panel's own assertion and the card
   * drag below it both failed, for a card neither of them had heard of.
   */
  await evaluate(`document.querySelector('.quest-card [data-action="close"]')?.click() ?? null`);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.quest-card')`)));
  check(
    !(await evaluate(`!!document.querySelector('.quest-card')`)),
    'and the book goes back where it was found'
  );
  const card = await evaluate(
    `document.querySelector('.navigation-card')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  const cardFace = await evaluate(`document.querySelector('.navigation-card')?.dataset.face ?? ''`);
  // The card is the lap's and says nothing about the leg it is walking: the
  // route is the mechanism, and reporting the mechanism is reporting the
  // client's own footwork.
  check(
    cardFace === 'loop' && /Smoke loop/.test(String(card)),
    'and the card reports the lap rather than the leg under it',
    card
  );
  /*
   * One stop, through the one channel there is. `move:stop` does not need to
   * be told which of a route and a lap it is stopping -- that is the whole
   * reason it replaced `loop:stop` and `walk:stop`.
   */
  await evaluate(`(window.mudengine.stopMoving('${SESSION}'), true)`);
  /*
   * Stopping turns stop into play: a stop keeps the lap's place, so play is
   * what picks it back up.
   */
  const controls = await readUntil(
    () =>
      evaluate(
        `[...document.querySelectorAll('.navigation-card > header .card-heading-action')].map((b) => b.dataset.action).join(',')`
      ),
    (controls) => !/stop/.test(String(controls)) && /play/.test(String(controls))
  );
  check(
    !/stop/.test(String(controls)) && /play/.test(String(controls)),
    'and stopping the lap leaves the play that picks it back up',
    String(controls)
  );
  /*
   * And the card is still the lap's, with the lap named as what play would
   * move: a stop keeps what it stopped, which is what makes it a pause that
   * may or may not be permanent.
   */
  const afterStop = await evaluate(`
    (() => {
      const card = document.querySelector('.navigation-card');
      if (!card) return 'no card';
      const picker = card.querySelector('.loop-card-picker');
      return JSON.stringify({
        face: card.dataset.face ?? '',
        crumbs: [...card.querySelectorAll('.crumb')].map((c) => c.innerText.trim()),
        chosen: picker ? picker.querySelector('.select-label')?.textContent.trim() ?? '' : 'no picker'
      });
    })()
  `);
  const stoppedLap = String(afterStop).startsWith('{') ? JSON.parse(afterStop) : null;
  check(
    stoppedLap !== null &&
      stoppedLap.face === 'loop' &&
      copyRx('cards.navigation.resumeLoopOption').test(stoppedLap.chosen),
    'with the stopped lap named as the thing play would resume',
    String(afterStop)
  );

  /*
   * And the map keeps the leg it was walking until the next route or lap is
   * planned (the user, 2026-12-07: a stopped way is walked the rest by hand),
   * while the lap's stop rings go with the lap.
   */
  const trailGone = await evaluate(`
    (() => {
      const plan = document.querySelector('.map-card .map-plan');
      if (plan === null) return null;
      return {
        rooms: plan.querySelectorAll('.map-room').length,
        legs: plan.querySelectorAll('.map-trail line').length,
        onRoute: plan.querySelectorAll('.map-onroute').length,
        stops: plan.querySelectorAll('.map-stop').length
      };
    })()
  `);
  check(
    trailGone !== null && trailGone.rooms > 0 && trailGone.onRoute > 0 && trailGone.stops === 0,
    "and the map keeps the stopped leg's line, without the lap's stops",
    JSON.stringify(trailGone)
  );

  /*
   * The palette follows the loop set while the client is running.
   *
   * Both halves separately, because they can pass for different reasons: an
   * *added* loop that never appears and a *removed* one that lingers are the
   * two faces of one stale `useMemo`, and a check that only added would go on
   * passing while every deleted loop stayed on the list for ever.
   *
   * A **character's own** loop rather than a global one, deliberately -- it is
   * the scope that was actually broken twice over. `setExtras` returns without
   * emitting when the servers and the global loops are unchanged, so a profile
   * loop never bumped `loadedAt` and the fetch was never re-asked; and even once
   * asked, the command list was built by a memo that did not depend on it.
   */
  {
    const added = path.join(PROFILES_DIR, 'smoke', 'loops', 'added-loop.yaml');
    const offered = async (name) => {
      await press('k', 'KeyK', 75, 2);
      await paletteReady();
      await type('.palette input', 'loop');
      /*
       * The palette settled on the query. *Loop: Smoke loop* is in it whatever
       * this call is asking about, so it is the positive control for a reading
       * of `false` — without it, a listing the filter has not reached yet says
       * *not offered* about every loop there is.
       */
      await waitFor(async () =>
        evaluate(`!!document.querySelector('.palette li[data-command="loop:Smoke loop"]')`)
      );
      const seen = await evaluate(`
        !!document.querySelector(${JSON.stringify(`.palette li[data-command="loop:${name}"]`)})
      `);
      await press('Escape', 'Escape', 27);
      await gone('.palette');
      return seen;
    };

    fs.writeFileSync(
      added,
      [
        'name: Added loop',
        'stops:',
        // Two, because one stop is a place to stand rather than a loop and
        // `asLoops` drops it -- which is what this fixture got wrong first.
        "  - 'Newhaven, Weapons Shop 1/2141'",
        "  - 'Newhaven, Armour Shop 1/2142'",
        ''
      ].join('\n'),
      'utf8'
    );
    // The loop store's directory watch, then the profile store's resolve:
    // two hops rather than one.
    await waitFor(async () => await offered('Added loop'));
    check(await offered('Added loop'), 'a loop added while the client runs reaches the palette');

    fs.rmSync(added, { force: true });
    await waitFor(async () => !(await offered('Added loop')));
    check(
      !(await offered('Added loop')),
      'and a loop removed while it runs leaves it, rather than lingering stale'
    );
    check(await offered('Smoke loop'), 'without taking the character’s other loops with it');
  }

  /*
   * The fight, back on — the same volley the opener sent, so the Combat card,
   * the retreat window and the party checks below read the state they were
   * written against.
   */
  await hostSays(() => {
    for (const socket of liveSockets) socket.write(fightVolley());
  }, /The giant rat bites you/);

  /*
   * The Loops modal: where a loop is *found*, as against the card that drives
   * the one running.
   *
   * Driven from the chord rather than from the palette, because the chord is
   * the half nothing else covers -- a binding that stops reaching the window
   * fails silently and looks exactly like a modal that was never built. Every
   * assertion is separate: the groups being collapsed, a search opening the
   * one that matches, and Escape handing the caret back are three different
   * ways for this to be broken and one check would pass on two of them.
   */
  {
    const modal = () => evaluate(`!!document.querySelector('.loops-modal')`);

    // Ctrl+L, which is what a player presses. Free in the client's own table
    // and claimed by nothing on this realm.
    await press('l', 'KeyL', 76, 2);
    await waitFor(async () => await modal());
    check(await modal(), 'Ctrl+L opens the Loops modal from the game');

    /*
     * Collapsed. Fifty-seven areas with four hundred loops under them is a
     * wall; the headings are the map, and a modal that opened expanded would
     * be the wall again.
     */
    const headings = await evaluate(
      `document.querySelectorAll('.loops-modal .palette-group-label').length`
    );
    check(headings > 0, 'with the areas drawn as headings', String(headings));
    check(
      (await evaluate(
        `document.querySelectorAll(
           '.loops-modal .palette-group-label[data-section="area"]'
         ).length`
      )) > 0,
      'and the areas among them',
      String(headings)
    );

    /*
     * The one section this run can prove, and it is a positive control for
     * every other: `Smoke loop` was started further up, so `Last walked` is
     * above the areas and **open**, holding exactly that row.
     *
     * The other two sections cannot be asserted here — they turn on the
     * character standing in a room some shipped loop names, which the fake
     * host does not put it in. Asserting only their absence would be the
     * negative-without-a-control shape this file already warns about, so the
     * start/waypoint ranking is proved in `lib/__tests__/loops.test.ts`, where
     * the room can be stated outright.
     */
    const sections = await evaluate(`
      [...document.querySelectorAll('.loops-modal .palette-group-label')]
        .map((li) => li.getAttribute('data-section'))
    `);
    check(
      Array.isArray(sections) && sections[0] === 'recent',
      'with the loop this character last walked above every area',
      JSON.stringify(sections?.slice(0, 4))
    );
    const opened = await evaluate(`
      [...document.querySelectorAll('.loops-modal li[role="option"]')]
        .map((row) => row.innerText.replace(/\\s+/g, ' '))
    `);
    check(
      Array.isArray(opened) && opened.length > 0 && opened.every((row) => /Smoke loop/.test(row)),
      'open, and holding only it — the areas below stay shut, so the shelf is a map not a wall',
      JSON.stringify(opened)
    );

    /* The shelf as it opens: the recent loop, then fifty-seven shut headings.
       Captured because this is the state somebody meets first. */
    await capture('smoke-loops-collapsed.png', 'the Loops modal as it opens');

    /* Typing opens exactly what it finds: a collapsed group hiding a match
       would be a search that lies. */
    await type('.loops-modal input', 'smoke');
    const found = await readUntil(
      () =>
        evaluate(`
      [...document.querySelectorAll('.loops-modal li[role="option"]')]
        .map((row) => row.innerText.replace(/\\s+/g, ' '))
    `),
      (found) => Array.isArray(found) && found.some((row) => /Smoke loop/.test(row))
    );
    check(
      Array.isArray(found) && found.some((row) => /Smoke loop/.test(row)),
      'and a search opens the group holding what it matched',
      JSON.stringify(found)
    );
    /* The character already walks this one, and the row says so. */
    check(
      await evaluate(`!!document.querySelector('.loops-modal li[role="option"] .chip')`),
      'and marks a loop the character already walks'
    );

    /* A pick starts the loop and saves nothing; the modal has no place to keep
       it (user, 2026-12-07). Where a loop is kept is chosen when it is saved
       from the loop builder. */
    check(
      await evaluate(
        `!!document.querySelector('.loops-modal') && !document.querySelector('.loops-modal .chip.toggle')`
      ),
      'the modal offers nowhere to keep a chosen loop'
    );

    /*
     * Captured, for the reason the pack's own screenshot exists: every
     * assertion above passed the whole time the inventory looked like a form,
     * because nothing about the words changes when the geometry is wrong.
     */
    await capture('smoke-loops.png', 'the Loops modal');

    /*
     * Choosing the character's own hand-written loop actually walks it.
     *
     * This is the case that was broken: `loop:list` reports such a loop as a
     * name and a stop *count*, and the first version invented `{ room: '' }`
     * stops so every row could carry a whole loop. `asLoops` drops an empty
     * room, so it parsed to nothing and main refused the player's own valid
     * loop as one "the client cannot file" — a false claim about their data,
     * and a loop that did not walk. A held row is chosen by name now.
     *
     * Asserted through the console rather than the wire: the loop's first step
     * is a route the fake host never answers, and this check is about the
     * refusal *not* happening.
     */
    await press('Enter', 'Enter', 13);
    /*
     * Off the loop, the pick opens the route panel on the stop the lap joins,
     * and its press starts the loop; standing on a stop, the lap starts at
     * once. Either is waited for, then the panel's own press is used.
     */
    const joinPress = `document.querySelector('.route-panel button.primary[data-joins]')`;
    await waitFor(async () =>
      evaluate(
        `!!${joinPress} || ${lapGoing}.test(document.querySelector('.navigation-card')?.innerText ?? '')`
      )
    );
    if (await evaluate(`!!${joinPress}`)) {
      check(
        (await evaluate(`${joinPress}.dataset.joins`)) === 'Smoke loop',
        'a loop picked off its stops shows the way to it first, with a press that starts it'
      );
      // The panel takes the caret a frame after it opens; Enter before then is the game's.
      await waitFor(async () => evaluate(`!!document.activeElement?.closest('.route-panel')`));
      await press('Enter', 'Enter', 13);
    }
    /*
     * The card naming the loop *running*, which is the reading every check
     * below is of. The name alone was already there: the lap stopped earlier
     * in this run left `Smoke loop … Ended — you asked it to` on the card, so
     * a wait for the name passed before the new start landed and read the
     * old state (2026-09-18). A refusal still times out and fails both.
     */
    await waitFor(async () =>
      evaluate(
        `(() => { const text = document.querySelector('.navigation-card')?.innerText ?? ''; return /Smoke loop/.test(text) && ${lapGoing}.test(text); })()`
      )
    );
    /*
     * The Navigation card is the positive control, and the stronger one: it names
     * the loop the runner is actually holding, so it says the loop *started*
     * rather than merely that no refusal was printed. A check that only
     * asserted the absence of the refusal would pass just as well if the row
     * had done nothing at all.
     */
    const afterChoice = await evaluate(
      `document.querySelector('.navigation-card')?.innerText.replace(/\\s+/g, ' ') ?? ''`
    );
    check(
      /Smoke loop/.test(String(afterChoice)),
      'choosing the character’s own loop starts it rather than refusing it as unfilable',
      String(afterChoice)
    );
    check(
      lapGoing.test(String(afterChoice)),
      'and the card reports it as a loop that is actually running',
      String(afterChoice)
    );
    await evaluate(`(window.mudengine.stopMoving('${SESSION}'), true)`);
    // Stopped, as the card reports it: the three words are the lap's own state.
    await waitFor(async () =>
      evaluate(`!${lapGoing}.test(document.querySelector('.navigation-card')?.innerText ?? '')`)
    );
    /*
     * Answer the step the loop's first leg already sent.
     *
     * Stopping cannot un-send the command in flight -- the protocol has no
     * cancel, which is the whole reason the queue exists -- so the tracker is
     * left holding an unanswered move, and the *next* room block to arrive
     * would be matched against a direction sent here. That is how this check
     * broke the Combat card's fixture twenty checks later. `There is no exit
     * in that direction!` consumes a move without moving anybody, which is the
     * same settling the route and loop checks above already do.
     */
    await hostSays(
      () =>
        liveSockets[0]?.write(
          Buffer.from(
            '\x1b[0;31mThere is no exit in that direction!\x1b[0m\r\n' +
              '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
            'latin1'
          )
        ),
      /no exit in that direction/,
      { prompt: true }
    );

    /* Re-opened for the checks below, which are about the surface rather than
       about what choosing a row does. */
    await press('l', 'KeyL', 76, 2);
    await waitFor(modal);

    /* Escape belongs to whatever holds the caret, and it hands it back to the
       game in one press rather than two. */
    await press('Escape', 'Escape', 27);
    await waitFor(async () => !(await modal()));
    check(!(await modal()), 'Escape puts the modal away');
    check(
      await evaluate(
        `!!document.activeElement?.closest('.terminal-cell') ||
         document.activeElement === document.body`
      ),
      'and hands the keyboard back to the game'
    );
  }
  // Settle the move the step left in flight, exactly as the route check does.
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[0;31mThere is no exit in that direction!\x1b[0m\r\n' +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
          'latin1'
        )
      ),
    /no exit in that direction/,
    { prompt: true }
  );
}
