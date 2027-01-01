/**
 * Desktop smoke, rail: cards that roll up, and the rail rearranging.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import {
  boxOf,
  capture,
  cardArrived,
  cdp,
  check,
  drag,
  evaluate,
  gone,
  painted,
  paletteReady,
  readUntil,
  shown,
  sleep,
  stable,
  waitFor
} from './harness.mjs';

// -------------------------------------- assert: a card rolls up to its heading
//
// todo 00: "only show its header with its name and relevant information".
//
// Geometry, not words, because nothing about the text changes when this
// regresses: a card that went on drawing its body at full height while the
// toggle reported itself rolled would satisfy every check written on labels.
// The positive control is the roll *down* at the end -- a card that failed to
// draw its body at all would pass "the body is gone" perfectly.
{
  check(
    (await evaluate(
      `[...document.querySelectorAll('.rail .card')].every((c) => !!c.querySelector('[data-action=\"roll\"]'))`
    )) === true,
    'every card on the rail carries the roll toggle in its heading'
  );

  const roomShape = async () =>
    JSON.parse(
      await evaluate(`
        (() => {
          const card = document.querySelector('.room-card');
          if (!card) return 'null';
          const body = card.querySelector('.body');
          const head = card.querySelector('header h2');
          return JSON.stringify({
            height: Math.round(card.getBoundingClientRect().height),
            body: body ? Math.round(body.getBoundingClientRect().height) : -1,
            heading: head ? head.innerText.replace(/\\s+/g, ' ').trim() : '',
            rolled: card.getAttribute('data-rolled') === 'true',
            // The one control that must never fold: a rolled card whose close
            // had gone behind a kebab drawn off its own bottom edge would be a
            // card nobody could put away.
            close: !!card.querySelector('.card-close')
          });
        })()
      `)
    );

  const whole = await roomShape();
  check(
    whole !== null && whole.body > 0 && whole.rolled === false,
    'the Room card is drawn whole to begin with',
    JSON.stringify(whole)
  );
  const pressRoll = async () =>
    await evaluate(`
      (() => {
        const roll = document.querySelector('.room-card [data-action=\"roll\"]');
        if (!roll) return false;
        roll.click();
        return true;
      })()
    `);
  check(await pressRoll(), 'and the toggle in its heading can be pressed');
  const rolled = await readUntil(roomShape, (rolled) => rolled !== null && rolled.rolled === true);
  if (rolled !== null && whole !== null) {
    check(rolled.rolled === true, 'the card says it is rolled', JSON.stringify(rolled));
    check(rolled.body <= 0, 'and its body is no longer drawn', JSON.stringify(rolled));
    check(
      rolled.height < whole.height,
      'and the card itself is shorter than it was',
      `${rolled.height} < ${whole.height}`
    );
    // "its name and relevant information": the heading is the whole point of
    // rolling a card up rather than putting it away.
    check(
      rolled.heading.length > 0 && rolled.heading === whole.heading,
      'while its name stays on screen',
      `${JSON.stringify(rolled.heading)} vs ${JSON.stringify(whole.heading)}`
    );
    check(rolled.close, 'and it can still be put away', JSON.stringify(rolled));
  }

  /*
   * Scrolled into view before the shutter, because a capture named for a thing
   * it does not show is worse than none: the first run of this put the rolled
   * card below the fold and the picture showed three ordinary cards. The
   * assertions above are geometric and passed either way -- which is the exact
   * shape the pack's own `looked like a form` capture exists to catch.
   *
   * **And scrolled back**, which the first attempt at this did not do: the rail
   * is a scroller and every drag below here measures the cards in it, so a
   * harness that leaves it halfway down changes what those drags are aimed at.
   * It cost three failures and a crash a hundred checks later, which is the
   * "leave the rail as it was found" rule this file already keeps twice.
   */
  const railTop = Number(
    await evaluate(`
      (() => {
        const rail = document.querySelector('.rail');
        const card = document.querySelector('.room-card');
        const was = rail ? rail.scrollTop : 0;
        if (card) card.scrollIntoView({ block: 'center' });
        return String(was);
      })()
    `)
  );
  await painted();
  await capture('smoke-card-rolled.png', 'the Room card rolled up to its heading');
  await evaluate(`
    (() => {
      const rail = document.querySelector('.rail');
      if (rail) rail.scrollTop = ${Number.isFinite(railTop) ? railTop : 0};
      return true;
    })()
  `);
  // The card being rolled is the state this presses out of, and `pressRoll` is
  // an **action**: a probe that pressed it would toggle it twice and leave it
  // exactly where it started.
  await waitFor(async () => (await roomShape())?.rolled === true);

  check(await pressRoll(), 'the toggle presses back the other way');
  const again = await readUntil(
    () => roomShape(),
    (again) => again !== null && again.rolled === false && again.body > 0
  );
  if (again !== null && whole !== null) {
    check(
      again.rolled === false && again.body > 0 && again.height === whole.height,
      'and the whole card comes back at the height it had',
      JSON.stringify(again)
    );
  }
}

// ------------------------- assert: a card with its own scroll region rolls too
//
// todo 00, 2026-09-06: the check above rolls the **Room** card, whose shown
// face is a readout, so its body carries no `.paned` -- and `.card >
// .body.paned` is the rule that beat `display: none` on source order at equal
// specificity. Every paned card on the rail therefore went on drawing a sliver
// of its body under the heading (the Reference card, in the report's
// screenshot) while this file reported the feature working.
//
// Found by *kind*, not by name: which cards ship on the rail is a layout
// decision that has already moved twice, and a check pinned to `.reference-card`
// would go quiet the day Reference moved to `DEFAULT_AWAY` rather than failing.
{
  const panedId = await evaluate(`
    (() => {
      const body = document.querySelector('.rail .card > .body.paned');
      const card = body ? body.closest('.card') : null;
      return card ? card.getAttribute('data-card') || '' : '';
    })()
  `);
  check(panedId.length > 0, 'the rail has a card that keeps its own scroll region', panedId);

  if (panedId.length > 0) {
    const sel = `.rail .card[data-card=${JSON.stringify(panedId)}]`;
    const shape = async () =>
      JSON.parse(
        await evaluate(`
          (() => {
            const card = document.querySelector(${JSON.stringify(sel)});
            if (!card) return 'null';
            const body = card.querySelector('.body');
            return JSON.stringify({
              body: body ? Math.round(body.getBoundingClientRect().height) : -1,
              paned: body ? body.classList.contains('paned') : false,
              rolled: card.getAttribute('data-rolled') === 'true'
            });
          })()
        `)
      );
    const press = async () =>
      await evaluate(`
        (() => {
          const roll = document.querySelector(${JSON.stringify(`${sel} [data-action="roll"]`)});
          if (!roll) return false;
          roll.click();
          return true;
        })()
      `);

    // The positive control: it is paned, and it is drawn, before anything is
    // pressed. Without it "the body is gone" passes for a card that never drew
    // one -- the same trap the Room card's own roll check records.
    const open = await shape();
    check(
      open !== null && open.paned === true && open.body > 0 && open.rolled === false,
      'and it is drawn whole, with its own scroller, to begin with',
      JSON.stringify(open)
    );

    check(await press(), 'its heading toggle can be pressed');
    const shut = await readUntil(
      () => shape(),
      (shut) => shut !== null && shut.rolled === true && shut.body <= 0
    );
    check(
      shut !== null && shut.rolled === true && shut.body <= 0,
      'and a paned body is not drawn either -- no sliver under the heading',
      JSON.stringify(shut)
    );

    // Left as it was found: every drag below here measures the cards in the
    // rail, and a card left rolled changes what those drags are aimed at.
    check(await press(), 'and it rolls back down');
    const back = await readUntil(
      () => shape(),
      (back) => back !== null && back.rolled === false && back.body > 0
    );
    check(
      back !== null && back.rolled === false && back.body > 0,
      'with its body back',
      JSON.stringify(back)
    );
  }
}

/**
 * The gap the client opens where a drop would land — `drag`'s wait, named.
 *
 * The drop target is drawn before it is committed (`useCardDrag`: "releasing
 * never does something the player was not already looking at"), so the gap in
 * a lane *is* the statement that releasing now lands there. Waiting on it is
 * what the docked strips need: they mount mid-gesture, and a lane that was not
 * there when the last move measured cannot be dropped into.
 */
const gapIn = (selector) => async () =>
  evaluate(`!!document.querySelector(${JSON.stringify(`${selector} > .rail-slot`)})`);

/**
 * And the other drop: no lane has opened a gap, so releasing floats the card.
 *
 * The ghost is the positive control. *No gap anywhere* is true before the
 * gesture starts as well as during it, so on its own it would be a wait that
 * returns instantly and proves nothing; the ghost is only drawn once the drag
 * is live and the card is not already a float.
 */
const willFloat = async () =>
  evaluate(`!!document.querySelector('.drag-ghost') && !document.querySelector('.rail-slot')`);

/*
 * The toolbar, which is the one card whose shipped home is a *strip*.
 *
 * Checked here rather than left to the unit tests because the failure this
 * guards against is not one a unit test can see: the tab rail shipped complete
 * and tested and then did not appear, because the layout the client actually
 * loaded put it somewhere else. A card nobody can find is a card that was
 * never built, and this one ships in a lane nothing else uses.
 *
 * The press is the other half. Every button sets one boolean through the
 * profile store, which pushes the change before it writes the character's own
 * YAML, with the fallback poll an hour away; its failure mode (the button
 * springs back) looks exactly like a broken control.
 */
{
  const toolbar = await evaluate(`
    (() => {
      const card = document.querySelector('.dock-above [data-card="toolbar"]');
      if (!card) return JSON.stringify({ found: false });
      const box = card.getBoundingClientRect();
      return JSON.stringify({
        found: true,
        height: Math.round(box.height),
        keys: card.querySelectorAll('.toolbar-key:not(.toolbar-more)').length,
        picker: !!card.querySelector('.toolbar-more')
      });
    })()
  `);
  const bar = JSON.parse(toolbar);
  check(bar.found === true, 'the toolbar ships docked above the console', toolbar);
  // One icon high, whatever the strip has been dragged to: a toolbar with
  // empty space under it is not a taller toolbar.
  check(bar.height > 0 && bar.height < 80, 'and is one row high, not a card', toolbar);
  check(bar.keys > 0 && bar.picker === true, 'with buttons on it and a way to pick more', toolbar);

  /*
   * Press one and watch it stay pressed.
   *
   * **Retaliate When Attacked**, by name and never "whichever one is lit":
   * the dial is a toggle on this row too, and a check that pressed the first
   * lit button would disconnect the character every run. It is also the right
   * switch to test with — on by default within auto-combat, so the press turns something
   * *off*, which cannot be confused with a control that does nothing because
   * the value already was what it asked for.
   *
   * Found by the switch's id, never its words: those are the dictionary's
   * (`toolbar.retaliate`) to reword.
   */
  const KEY = '.dock-above [data-card="toolbar"] .toolbar-key[data-button="retaliate"]';
  const litBefore = await evaluate(`
    (() => {
      const key = document.querySelector(${JSON.stringify(KEY)});
      return key ? String(key.getAttribute('aria-pressed')) : 'gone';
    })()
  `);
  check(litBefore === 'true', 'a switch the character has on is drawn lit', litBefore);
  await evaluate(`(document.querySelector(${JSON.stringify(KEY)}).click(), true)`);
  /*
   * The press goes through `SettingsEditor` to the profile store, which owns
   * the value and the file: the one source of truth for whether this
   * character fights on its own, pushed back to the button with no poll.
   */
  const litAfter = await readUntil(
    () =>
      evaluate(`
    (() => {
      const key = document.querySelector(${JSON.stringify(KEY)});
      return key ? String(key.getAttribute('aria-pressed')) : 'gone';
    })()
  `),
    (litAfter) => litAfter === 'false'
  );
  check(litAfter === 'false', 'and pressing it turns it off and it stays off', litAfter);
  // Put it back, so nothing below this point inherits a character that has
  // stopped hitting back.
  await evaluate(`(document.querySelector(${JSON.stringify(KEY)}).click(), true)`);
  /*
   * Back on, and the button says so rather than a second and a half saying it
   * for us: the profile store's change is what lights it, which is exactly
   * what the picture below is of.
   */
  await readUntil(
    () =>
      evaluate(`
        (() => {
          const key = document.querySelector(${JSON.stringify(KEY)});
          return key ? String(key.getAttribute('aria-pressed')) : 'gone';
        })()
      `),
    (lit) => lit === 'true'
  );
  await painted();
  await capture('smoke-toolbar.png', 'the toolbar docked above the console');
}

/*
 * The three bands across the top of the window are one band.
 *
 * The rail head (the gear and *New character*), the toolbar strip over the
 * console, and the chips offering the put-away cards back. They are three
 * separate components in three grid areas, so nothing but geometry can say
 * whether they agree -- and they did not: the head was its content's height,
 * the chips were a chip's, and the toolbar was a control plus a full card's
 * padding either side, half again as tall as either.
 *
 * The *height* is the claim that holds whichever edge the tab rail takes.
 * Whether the three also start on the same line depends on that edge -- with
 * the rail across the top it is a row of its own, above the other two -- so
 * the shared-line check belongs with the placement checks further down, which
 * drive the rail onto a side. Read off the real boxes, with a positive control
 * first: all three must be *found* and non-empty, or a band that failed to
 * render would satisfy "the heights agree" perfectly.
 */
const bandBoxes = async () =>
  JSON.parse(
    await evaluate(`
      (() => {
        const box = (selector) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { top: Math.round(b.top), bottom: Math.round(b.bottom),
                   height: Math.round(b.height) };
        };
        return JSON.stringify({
          head: box('.tab-rail .rail-head'),
          toolbar: box('.dock-above [data-card="toolbar"]'),
          chips: box('.card-picker .chip')
        });
      })()
    `)
  );

/** One device pixel of tolerance for sub-pixel layout; more is a drift. */
const agree = (rows, pick) => Math.max(...rows.map(pick)) - Math.min(...rows.map(pick)) <= 1;

{
  const bands = await bandBoxes();
  const rows = [bands.head, bands.toolbar, bands.chips];
  const drawn = rows.every((row) => row !== null && row.height > 0);
  check(
    drawn,
    'the rail head, the toolbar and the put-away chips are all drawn',
    JSON.stringify(bands)
  );
  if (drawn) {
    check(
      agree(rows, (r) => r.height),
      'and are all one band tall',
      JSON.stringify(bands)
    );
  }
}

/*
 * The tab rail takes either side, and the card rail takes the other.
 *
 * `ui.tabs: right` is not a rotation of the rail -- it mirrors the whole
 * workspace, and the two halves of that are easy to get separately wrong. The
 * grid areas can swap while the *handles* do not, which is what happens when a
 * splitter's grid area is keyed on which way it grows its pane rather than on
 * which pane it belongs to: both rails land on the right sides and each is
 * resized by the other's handle.
 *
 * Driven through the palette because that is the surface a person reaches for,
 * and it is one command in all three states. The rail is put back across the
 * top at the end, which is what the options file for this run asks for and what
 * every check below here was written against.
 */
{
  const side = () => evaluate(`document.querySelector('.workspace')?.dataset.tabs ?? ''`);
  /** Opens the palette, types `query` and presses the row `id`. */
  const pressCommand = async (query, id) => {
    await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
    await paletteReady();
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(query)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    // The row listed; the click below is a gesture and stays outside the wait.
    const row = `.palette li[data-command="${id}"]`;
    await waitFor(async () => evaluate(`!!document.querySelector('${row}')`));
    return evaluate(`
      (() => {
        const row = document.querySelector('${row}');
        if (!row) return false;
        row.click();
        return true;
      })()
    `);
  };
  const cycleTabs = async () => {
    const was = await side();
    const next = { left: 'top', top: 'right', right: 'left' }[was] ?? 'left';
    const clicked = await pressCommand('tabs', `tabside:${next}`);
    /*
     * The side changes at once; the grid then *animates* its column tracks and
     * the console re-fits, which goes out over NAWS. So: wait for the thing
     * that changed, then for the boxes to stop moving. Measuring during the
     * transition reads a rail half way across the window.
     */
    await readUntil(side, (now) => now !== was);
    await stable(layout);
    return String(clicked) === 'true';
  };

  /** Where each pane and each handle actually is, in one read. */
  const layout = async () =>
    JSON.parse(
      await evaluate(`
        (() => {
          const box = (selector) => {
            const el = document.querySelector(selector);
            if (!el) return null;
            const b = el.getBoundingClientRect();
            return { left: Math.round(b.left), right: Math.round(b.right),
                     width: Math.round(b.width) };
          };
          return JSON.stringify({
            side: document.querySelector('.tab-rail')?.dataset.side ?? null,
            railSide: document.querySelector('.workspace')?.dataset.railSide ?? null,
            tabs: box('.workspace > .tab-rail'),
            rail: box('.workspace > .rail'),
            tabSplit: box('.splitter[data-pane="tabs"]'),
            railSplit: box('.splitter[data-pane="rail"]'),
            console: box('.terminal-stack')
          });
        })()
      `)
    );

  const placed = (l) =>
    l.tabs !== null &&
    l.rail !== null &&
    l.console !== null &&
    l.tabs.width > 0 &&
    l.rail.width > 0;

  // top -> right. The cards keep their own side (`ui.cards`, right): the tab
  // rail takes the window's edge and the cards sit between it and the console,
  // each rail's own handle in its own gap.
  check(await cycleTabs(), 'the palette offers one command for where the tabs go');
  const mirrored = await layout();
  check(
    mirrored.side === 'right' && mirrored.railSide === 'right',
    'and it puts the tabs on the right with the cards staying on the right',
    JSON.stringify(mirrored)
  );
  check(placed(mirrored), 'both rails are drawn and have width', JSON.stringify(mirrored));
  if (placed(mirrored)) {
    check(
      mirrored.rail.left >= mirrored.console.right && mirrored.tabs.left >= mirrored.rail.right,
      'the console stays left, then the cards, then the tabs at the edge',
      JSON.stringify(mirrored)
    );
    /*
     * The half a swapped grid area alone would not catch. Each handle has to
     * be in the gap beside its own pane, or dragging it resizes nothing it is
     * next to (todo 09).
     */
    check(
      mirrored.tabSplit !== null &&
        mirrored.tabSplit.left >= mirrored.rail.right &&
        mirrored.tabSplit.right <= mirrored.tabs.left &&
        mirrored.railSplit !== null &&
        mirrored.railSplit.left >= mirrored.console.right &&
        mirrored.railSplit.right <= mirrored.rail.left,
      'and each handle sits in the gap beside its own pane',
      JSON.stringify(mirrored)
    );
  }

  // right -> left. The shipped arrangement, and the one the three top bands
  // can be measured against: across the top the head is a row of its own.
  check(await cycleTabs(), 'pressing it again brings the tabs back to the left');
  const sided = await layout();
  check(
    sided.side === 'left' && sided.railSide === 'right',
    'with the cards back on the right',
    JSON.stringify(sided)
  );
  if (placed(sided)) {
    check(
      sided.tabs.right <= sided.console.left && sided.rail.left >= sided.console.right,
      'the console sits between them the other way round',
      JSON.stringify(sided)
    );
  }

  // The cards on their own: with the tabs left, the cards go left too and sit
  // between the tabs and the console. Pressed again, they come back.
  const swapCards = async () => {
    const was = (await layout()).railSide;
    const clicked = await pressCommand('cards', 'cardside');
    await readUntil(
      async () => (await layout()).railSide,
      (now) => now !== was
    );
    await stable(layout);
    return String(clicked) === 'true';
  };
  check(await swapCards(), 'the palette moves the cards to the other side on their own');
  const sameSide = await layout();
  check(
    sameSide.side === 'left' && sameSide.railSide === 'left',
    'and the tabs stay where they were',
    JSON.stringify(sameSide)
  );
  if (placed(sameSide)) {
    check(
      sameSide.tabSplit !== null &&
        sameSide.railSplit !== null &&
        sameSide.tabs.right <= sameSide.tabSplit.left &&
        sameSide.tabSplit.right <= sameSide.rail.left &&
        sameSide.rail.right <= sameSide.railSplit.left &&
        sameSide.railSplit.right <= sameSide.console.left,
      'the tabs take the edge, then the cards, then the console, each handle in its own gap',
      JSON.stringify(sameSide)
    );
  }
  check(await swapCards(), 'pressing it again puts the cards back on the right');
  {
    // Measured with the rail at its top, where its head is drawn.
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    const beside = await bandBoxes();
    const three = [beside.head, beside.toolbar, beside.chips];
    const all = three.every((row) => row !== null && row.height > 0);
    check(
      all,
      'the head, the toolbar and the chips are all drawn beside each other',
      JSON.stringify(beside)
    );
    if (all) {
      check(
        agree(three, (r) => r.top),
        'and the three bands start on one line',
        JSON.stringify(beside)
      );
      check(
        agree(three, (r) => r.bottom),
        'and end on it',
        JSON.stringify(beside)
      );
    }
  }
  await capture('smoke-tabs-left.png', 'the tab rail down the left, cards on the right');

  /*
   * Auto-hide (`ui.tabsAutoHide`): the rail is clipped to a column at the
   * window's edge holding the mark and each tab's circle, opens over the
   * console when the pointer is on the column and closes when it leaves, and
   * the console never moves while it does. Open or closed is read by what the
   * pointer would hit just past the column, since the clip is the hit area.
   */
  {
    const hiding = () => evaluate(`document.querySelector('.workspace')?.dataset.tabsHide ?? ''`);
    const shown = () =>
      evaluate(`(() => {
        const rail = document.querySelector('.workspace > .tab-rail');
        const tab = rail?.querySelector('.tab');
        const stack = document.querySelector('.terminal-stack');
        if (!tab || !stack) return 'none';
        const t = tab.getBoundingClientRect();
        const hit = document.elementFromPoint(
          stack.getBoundingClientRect().left + 30,
          t.top + t.height / 2
        );
        return rail.contains(hit) ? 'visible' : 'hidden';
      })()`);
    const circles = async () =>
      JSON.parse(
        String(
          await evaluate(`JSON.stringify((() => {
            const box = (el) => {
              const b = el.getBoundingClientRect();
              return { left: b.left, top: b.top, width: b.width, height: b.height,
                       x: b.left + b.width / 2, y: b.top + b.height / 2 };
            };
            const mark = document.querySelector('.tab-rail .rail-head > .app-mark');
            return {
              mark: mark ? box(mark) : null,
              tabs: [...document.querySelectorAll('.tab-rail .tab')].map((tab) => {
                const circle = tab.querySelector('.tab-face > .char-badge');
                const name = tab.querySelector('.tab-face .column-name');
                return { tab: box(tab), circle: circle ? box(circle) : null,
                         name: name ? { ...box(name), text: name.innerText
                                                               } : null
                       };
              })
            };
          })())`)
        )
      );
    const pointAt = (x, y) =>
      cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, pointerType: 'mouse' });
    check(
      String(await pressCommand('hide', 'tabsautohide')) === 'true',
      'the palette offers auto-hide for the tabs down a side'
    );
    check((await readUntil(hiding, (now) => now === 'true')) === 'true', 'and it turns on');
    const tucked = await stable(layout);
    check(
      (await readUntil(shown, (now) => now === 'hidden')) === 'hidden' &&
        tucked.console.left < (sided.console?.left ?? 0),
      'the tabs close to a column of circles and the console takes their track',
      JSON.stringify(tucked)
    );
    const closed = await circles();
    const inColumn = (b) => b !== null && b.left >= tucked.tabs.left && b.x < tucked.console.left;
    check(
      closed.tabs.length > 0 && closed.tabs.every((entry) => inColumn(entry.circle)),
      'and the column holds the circle of every tab',
      JSON.stringify({ closed, console: tucked.console })
    );
    check(
      inColumn(closed.mark) &&
        closed.mark.top + closed.mark.height <= closed.tabs[0].circle.top &&
        closed.mark.width <= closed.tabs[0].circle.width,
      'with the mark above them, no wider than a picture',
      JSON.stringify(closed)
    );
    check(
      [closed.mark, ...closed.tabs.map((entry) => entry.circle)].every(
        (b) => b !== null && Math.abs(b.x - closed.tabs[0].circle.x) <= 1
      ) && closed.tabs[0].circle.left - tucked.tabs.left <= 12,
      "and the mark and every circle on one line at the window's edge",
      JSON.stringify(closed)
    );
    check(
      closed.tabs.every(
        (entry) =>
          entry.circle !== null &&
          entry.circle.top >= entry.tab.top &&
          Math.abs(
            entry.circle.top - entry.tab.top - (closed.tabs[0].circle.top - closed.tabs[0].tab.top)
          ) <= 0.5 &&
          Math.abs(entry.tab.height - closed.tabs[0].tab.height) <= 0.5
      ),
      'each circle at one place in its tab, and every tab one height, so they step evenly',
      JSON.stringify(closed.tabs)
    );
    check(
      closed.tabs.every(
        (entry) =>
          entry.name !== null &&
          entry.name.text !== '' &&
          // Its middle: the box starts higher, where the picture begins to fade.
          entry.name.y >= entry.circle.y &&
          entry.name.top + entry.name.height <= entry.tab.top + entry.tab.height + 0.5
      ),
      "and each character's name is on its circle's lower half, inside its tab",
      JSON.stringify(closed.tabs)
    );
    /*
     * Each tab is a tile (`.side-tab::before`). The clip would cut the open
     * rail's tile in half, so closed it is as wide as the picture's cell. It
     * changes in step with the clip's close, which waits `--delay-tabs-hide`,
     * so this waits for it before reading the drawing. A pseudo-element has no
     * rect: its box is the tab's rect less its computed `left` and `right`.
     */
    // A `color-mix` at 0% computes as `color(srgb 0 0 0 / 0)`, not `rgba(...)`.
    const unseen = (colour) => /^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(colour);
    const tileDrawing = () =>
      evaluate(`JSON.stringify((() => {
        const edges = (el) => {
          const b = el.getBoundingClientRect();
          return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
        };
        const rail = document.querySelector('.tab-rail');
        return {
          open: getComputedStyle(rail).getPropertyValue('--rail-open').trim(),
          scroller: edges(rail.querySelector('.tabs')),
          heads: [...rail.querySelectorAll('.tab-group-short > span')].map(edges),
          tiles: [...rail.querySelectorAll('.side-tab')].map((tab) => {
            const drawn = getComputedStyle(tab, '::before');
            const box = edges(tab);
            return {
              background: drawn.backgroundColor,
              tab: box,
              tile: {
                ...box,
                left: box.left + Number.parseFloat(drawn.left),
                right: box.right - Number.parseFloat(drawn.right)
              },
              words: [...tab.querySelectorAll('.char-badge, .column-only > *')].map(edges)
            };
          })
        };
      })())`).then((text) => JSON.parse(String(text)));
    const inside = (inner, outer) =>
      inner.left >= outer.left &&
      inner.right <= outer.right &&
      inner.top >= outer.top &&
      inner.bottom <= outer.bottom;
    const small = await readUntil(tileDrawing, (now) => now.open === '0');
    check(
      small.open === '0' &&
        small.tiles.length > 0 &&
        small.tiles.every(
          ({ background, tile }) =>
            !unseen(background) &&
            tile.left >= small.scroller.left - 0.5 &&
            tile.right <= tucked.console.left + 0.5
        ),
      'and each tab is a tile inside the column',
      JSON.stringify(small)
    );
    // Names and badges ran onto the borders at the column's old width (Ray, 2026-12-28).
    check(
      small.tiles.every(
        ({ tile, words }) => words.length > 1 && words.every((w) => inside(w, tile))
      ),
      "and the picture and every word over it are inside the tile's edges",
      JSON.stringify(small.tiles)
    );
    check(
      small.heads.length > 0 &&
        small.heads.every(
          (head) => head.left >= small.tiles[0].tile.left && head.right <= small.tiles[0].tile.right
        ),
      "and a BBS's name is no wider than the tiles under it",
      JSON.stringify(small.heads)
    );
    // The clip is wider than a picture's cell, so what is beside the cell must not be drawn.
    const besideColumn = () =>
      evaluate(
        `[...new Set([...document.querySelectorAll('.tab-rail :is(.side-text, .rail-head > .app-mark ~ *)')].map((el) => getComputedStyle(el).opacity))].join()`
      );
    const besideClosed = await besideColumn();
    check(
      besideClosed === '0',
      'and nothing beside the circles is drawn at the edge of the column',
      String(besideClosed)
    );
    await capture('smoke-tabs-hidden.png', 'the tab rail hidden down to its column of circles');
    const middle = Math.round(
      Number(
        await evaluate(`document.querySelector('.terminal-stack').getBoundingClientRect().top`)
      ) + 100
    );
    const columnX = Math.round(closed.tabs[0].circle.x);
    await pointAt(columnX, middle);
    const out = await readUntil(shown, (now) => now === 'visible');
    const over = await stable(layout);
    check(out === 'visible', 'the pointer on the column brings the tabs out', String(out));
    check(
      over.tabs !== null && over.tabs.right > tucked.console.left + 100,
      'over the console',
      JSON.stringify(over)
    );
    const opened = await circles();
    check(
      opened.tabs.every(
        (entry, i) =>
          entry.circle !== null &&
          entry.circle.y > entry.tab.top &&
          entry.circle.y < entry.tab.top + entry.tab.height &&
          Math.abs(entry.circle.x - closed.tabs[i].circle.x) <= 1 &&
          Math.abs(entry.circle.y - closed.tabs[i].circle.y) <= 1
      ),
      'and each circle stays where it was, level with its own tab',
      JSON.stringify({ closed: closed.tabs, opened: opened.tabs })
    );
    /*
     * The pointer on a tab brings its keys out in the words' place, so no row
     * grows and none below it moves (Ray, 2026-12-27).
     */
    const pointed = opened.tabs[0];
    await pointAt(Math.round(pointed.circle.x), Math.round(pointed.circle.y));
    const keysOut = () =>
      evaluate(
        `[...document.querySelectorAll('.tab-rail .side-tab:hover .tab-controls > button')].filter((key) => key.offsetWidth > 0).length`
      );
    const keyCount = await readUntil(keysOut, (now) => Number(now) > 1);
    const held = await circles();
    check(
      Number(keyCount) > 1 &&
        held.tabs.every(
          (entry, i) =>
            Math.abs(entry.circle.y - closed.tabs[i].circle.y) <= 0.5 &&
            Math.abs(entry.tab.height - closed.tabs[i].tab.height) <= 0.5
        ),
      "and a tab's keys come out under the pointer with no tab moved",
      JSON.stringify({ keys: keyCount, closed: closed.tabs, held: held.tabs })
    );
    const wide = await readUntil(tileDrawing, (now) => now.open === '1');
    check(
      wide.open === '1' &&
        wide.tiles.every(
          ({ tab, tile }) =>
            Math.abs(tile.left - tab.left) <= 0.5 && Math.abs(tile.right - tab.right) <= 0.5
        ),
      'and opened, a tile is as wide as its tab',
      JSON.stringify(wide)
    );
    const besideOpen = await besideColumn();
    check(besideOpen === '1', 'and the rows beside the circles are drawn', String(besideOpen));
    check(
      over.console.left === tucked.console.left && over.console.width === tucked.console.width,
      'and the console keeps its place and width',
      JSON.stringify({ tucked: tucked.console, over: over.console })
    );
    // Past the flyout's far edge: it lies over the console's left half.
    await pointAt(tucked.console.left + tucked.console.width - 10, middle);
    check(
      over.tabs.left + over.tabs.width < tucked.console.left + tucked.console.width - 10,
      'and leaves the far side of the console uncovered',
      JSON.stringify({ tabs: over.tabs, console: tucked.console })
    );
    check(
      (await readUntil(shown, (now) => now === 'hidden')) === 'hidden',
      'the pointer leaving puts them away again'
    );

    /*
     * A circle is a handle (the user, 2026-11-18): the grip is outside the
     * column, so the circle is what is dragged there. A press that does not
     * travel is still the click that shows a character.
     */
    {
      const railIds = () =>
        evaluate(
          `[...document.querySelectorAll('.tab-rail .tab[data-session]')].map((tab) => tab.dataset.session).join('|')`
        );
      const showing = () =>
        evaluate(
          `document.querySelector('.tab-rail .tab[data-active="true"]')?.dataset.session ?? ''`
        );
      const [upper, lower] = closed.tabs;
      const above = { x: upper.circle.x, y: upper.tab.top + 2 };
      const before = String(await railIds());
      const shownBefore = String(await showing());
      const [head, next, ...rest] = before.split('|');
      const swapped = [next, head, ...rest].join('|');
      await drag(lower.circle, above, gapIn('.tab-rail .tabs'));
      const after = await readUntil(railIds, (now) => now === swapped);
      check(
        after === swapped,
        'a circle dragged up the hidden column moves its character up the rail',
        JSON.stringify({ before, after })
      );
      check(
        String(await showing()) === shownBefore,
        'and the release shows no other character',
        String(await showing())
      );
      await drag(lower.circle, above, gapIn('.tab-rail .tabs'));
      check(
        (await readUntil(railIds, (now) => now === before)) === before,
        'and dragged again it goes back',
        String(await railIds())
      );
      const other = shownBefore === head ? next : head;
      const circleOf = (id) => (id === head ? upper.circle : lower.circle);
      // Dropped back on its own tab: the release lands on the tab, and the
      // click that follows it must not show the character. The click is
      // counted ahead of the client's own listener, and waited for.
      await evaluate(
        `window.__circleClicks = 0; window.addEventListener('click', () => { window.__circleClicks += 1; }, { capture: true, once: true }); 1`
      );
      let lifted = false;
      await drag(
        circleOf(other),
        { x: circleOf(other).x, y: circleOf(other).y + 10 },
        async () =>
          (lifted ||= Boolean(await evaluate(`!!document.querySelector('.tab[data-dragging]')`)))
      );
      const clicked = await readUntil(
        () => evaluate(`window.__circleClicks`),
        (count) => count === 1
      );
      check(
        lifted && clicked === 1,
        'a circle dragged and dropped on its own tab is followed by a click',
        JSON.stringify({ lifted, clicked })
      );
      check(
        String(await showing()) === shownBefore && String(await railIds()) === before,
        'which moves nothing and shows no other character',
        JSON.stringify({ showing: await showing(), order: await railIds() })
      );
      await drag(circleOf(other), circleOf(other));
      check(
        (await readUntil(showing, (now) => now === other)) === other,
        'a press on a circle that does not travel shows that character',
        String(await showing())
      );
      await drag(circleOf(shownBefore), circleOf(shownBefore));
      check(
        (await readUntil(showing, (now) => now === shownBefore)) === shownBefore,
        'and a press on the first one shows it again',
        String(await showing())
      );
      await pointAt(tucked.console.left + tucked.console.width - 10, middle);
      await readUntil(shown, (now) => now === 'hidden');
    }
    check(
      String(await pressCommand('hide', 'tabsautohide')) === 'true' &&
        (await readUntil(hiding, (now) => now === '')) === '',
      'and the palette turns auto-hide off'
    );
    await stable(layout);
  }

  // left -> top, which is what the options file for this run asks for and what
  // everything below was written against.
  check(await cycleTabs(), 'and again puts them back across the top');
  const restored = await layout();
  check(
    restored.side === 'top',
    'the rail is back where the options file put it',
    JSON.stringify(restored)
  );
}

{
  const railOrder = async () =>
    JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.rail [data-card]')].map((c) => c.dataset.card))`
      )
    );

  /*
   * The rail is a grid of square cells (todo 09): every card stands on whole
   * cells, where it was put, and no two share one. Read off the laid-out
   * boxes against the grid's own corner, so what is asserted is what is on
   * screen, not what the layout says it drew.
   */
  const grid = async () =>
    JSON.parse(
      await evaluate(`
        (() => {
          const grid = document.querySelector('.rail-grid');
          if (!grid) return 'null';
          const style = getComputedStyle(grid);
          const cell = parseFloat(style.getPropertyValue('--grid-cell'));
          const g = grid.getBoundingClientRect();
          const rail = grid.parentElement;
          const cards = [...grid.querySelectorAll(':scope > .rail-cell')].map((c) => {
            const b = c.getBoundingClientRect();
            return {
              id: c.dataset.railCard,
              size: c.querySelector(':scope > .card')?.dataset.cardSize ?? null,
              x: (b.left - g.left) / cell,
              y: (b.top - g.top) / cell,
              w: b.width / cell,
              h: b.height / cell
            };
          });
          return JSON.stringify({
            cell,
            left: g.left,
            top: g.top,
            // Half the last cards' gap may run past the grid (\`cellsAcross\`).
            columns: Math.floor(
              (grid.clientWidth + parseFloat(style.getPropertyValue('--gap')) / 2) / cell
            ),
            // What the rail drew against: behind \`columns\` until its observer has run.
            drawnFor: Number(grid.style.getPropertyValue('--rail-columns')),
            scroll: rail.scrollTop,
            sideways: rail.scrollWidth - rail.clientWidth,
            cards
          });
        })()
      `)
    );
  const cellsOf = (shape, id) => shape?.cards.find((card) => card.id === id) ?? null;
  const onCells = (cards) =>
    cards.every((c) => [c.x, c.y, c.w, c.h].every((n) => Math.abs(n - Math.round(n)) < 0.02));
  const apart = (cards) =>
    cards.every((a, i) =>
      cards.every(
        (b, j) =>
          i === j ||
          a.x + a.w <= b.x + 0.02 ||
          b.x + b.w <= a.x + 0.02 ||
          a.y + a.h <= b.y + 0.02 ||
          b.y + b.h <= a.y + 0.02
      )
    );
  /** This character's stored arrangement, never the per-client widths beside it. */
  const storedLayout = async () =>
    JSON.parse(
      await evaluate(`
        (() => {
          const key = Object.keys(window.localStorage).find(
            (k) => k.startsWith('mudengine.layout.') && k !== 'mudengine.layout.widths'
          );
          return key ? window.localStorage.getItem(key) : 'null';
        })()
      `)
    );
  /** A press and release on a grip, twice: the double-click that resets it. */
  const doubleClick = async (at) => {
    for (const clickCount of [1, 2]) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp('Input.dispatchMouseEvent', {
          type,
          x: Math.round(at.x),
          y: Math.round(at.y),
          button: 'left',
          buttons: type === 'mousePressed' ? 1 : 0,
          clickCount,
          pointerType: 'mouse'
        });
      }
    }
  };

  /*
   * Back to the top of the rail first: the Talk card's reply box scrolled it
   * to the bottom a moment ago, and a pointer cannot reach a card above the
   * viewport. A player scrolls back up; so does this.
   *
   * And a window wide enough for the rail to stand its two columns: the
   * smoke window stacks it, where side by side cannot be shown. Taller, for
   * the cards' corners clear of the status rail; no taller than about this,
   * where the emulated view outgrows the window and a press lands off the
   * mark. Put back at the end of this block.
   */
  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
  const tall = Math.max(await evaluate(`window.innerHeight`), 1900);
  await cdp('Emulation.setDeviceMetricsOverride', {
    width: 1800,
    height: tall,
    deviceScaleFactor: 1,
    mobile: false
  });
  const settled = (now) => now !== null && now.drawnFor === now.columns;
  const laid = await readUntil(grid, (now) => settled(now) && now.columns >= 102);
  check(
    laid !== null && laid.cards.length >= 3,
    'the rail has cards to arrange',
    JSON.stringify(laid)
  );
  check(
    onCells(laid?.cards ?? []),
    'every card on the rail stands on whole grid cells',
    JSON.stringify(laid)
  );
  check(apart(laid?.cards ?? []), 'and no two share a cell', JSON.stringify(laid));
  check((laid?.sideways ?? 1) <= 0, 'and the rail never scrolls sideways', JSON.stringify(laid));

  const before = await railOrder();
  /*
   * The first two cards, in reading order, that stand side by side sharing
   * rows: the grip and the handles below are tried on them. The rail stands
   * in two columns (todo 06), so which two depends on what is on it.
   */
  const [first, second] = (() => {
    const cards = before.map((id) => cellsOf(laid, id)).filter(Boolean);
    for (const a of cards) {
      const b = cards.find(
        (c) => Math.abs(a.x + a.w - c.x) < 0.02 && a.y < c.y + c.h && c.y < a.y + a.h
      );
      if (b) return [a.id, b.id];
    }
    return before;
  })();
  check(
    first !== second &&
      cellsOf(laid, second)?.x === cellsOf(laid, first)?.x + cellsOf(laid, first)?.w,
    'with room for two, cards stand side by side',
    JSON.stringify({ first, second, laid })
  );
  // The lowest card but the pair: the one dragged, at the rail's foot.
  const third = [...(laid?.cards ?? [])]
    .filter((c) => c.id !== first && c.id !== second)
    .sort((a, b) => b.y + b.h - (a.y + a.h))[0]?.id;
  const firstCells = cellsOf(laid, first);

  /*
   * A card dragged across the grid lands in the cells it was dropped on.
   * Held rather than released at first: mid-drag the grid draws the landing
   * box at the card's own size and the ghost is the card's own shape (todo
   * 03), and both exist only while the pointer is down.
   */
  {
    /*
     * At the rail's foot, where two columns in proportion leave free cells
     * (todo 06): the first cells in view, top row first, that the lowest card
     * can stand in other than its own, clear of the rail's edges, where a
     * held card scrolls it.
     */
    await evaluate(
      `(() => { const r = document.querySelector('.rail'); r.scrollTop = r.scrollHeight; return true; })()`
    );
    const shape = await stable(grid);
    const rail = await boxOf('.rail');
    const card = await boxOf(`.rail [data-card="${third}"]`);
    const grip = await boxOf(`.rail [data-card="${third}"] .card-grip`);
    const thirdCells = cellsOf(shape, third);
    const others = shape.cards.filter((c) => c.id !== third);
    const top = Math.ceil((rail.top - shape.top) / shape.cell) + 4;
    const last = Math.floor((rail.bottom - shape.top) / shape.cell) - 6;
    let want = null;
    for (let y = Math.max(0, top); thirdCells && !want && y <= last; y += 1) {
      for (let x = 0; !want && x + thirdCells.w <= shape.columns + 0.02; x += 1) {
        const box = { x, y, w: thirdCells.w, h: thirdCells.h };
        const own = Math.abs(x - thirdCells.x) < 0.02 && Math.abs(y - thirdCells.y) < 0.02;
        if (!own && apart([...others, box])) want = { x, y };
      }
    }
    check(
      want !== null,
      'there are free cells in view to drop a card on',
      JSON.stringify({ third, top, last, shape })
    );
    want ??= { x: thirdCells?.x ?? 0, y: thirdCells?.y ?? 0 };
    // Held where it was grabbed, at most a row (two cells) under its top: `gridTarget`'s hold.
    const to = {
      x: shape.left + want.x * shape.cell + (grip.x - card.left),
      y: shape.top + want.y * shape.cell + Math.min(grip.y - card.top, 2 * shape.cell)
    };
    await cdp('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: Math.round(grip.x),
      y: Math.round(grip.y),
      button: 'left',
      buttons: 1,
      clickCount: 1,
      pointerType: 'mouse'
    });
    for (let step = 1; step <= 6; step += 1) {
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(grip.x + ((to.x - grip.x) * step) / 6),
        y: Math.round(grip.y + ((to.y - grip.y) * step) / 6),
        button: 'left',
        buttons: 1,
        pointerType: 'mouse'
      });
      await sleep(25);
    }
    await shown('.rail-grid > .rail-slot');
    await shown('.drag-ghost');
    const held = JSON.parse(
      await evaluate(`
        (() => {
          const slot = document.querySelector('.rail-grid > .rail-slot');
          const ghost = document.querySelector('.drag-ghost');
          const box = (el) => el.getBoundingClientRect();
          const grid = document.querySelector('.rail-grid');
          const cell = parseFloat(getComputedStyle(grid).getPropertyValue('--grid-cell'));
          return JSON.stringify({
            slot: slot ? { w: Math.round(box(slot).width), h: Math.round(box(slot).height) } : null,
            at: slot
              ? {
                  x: (box(slot).left - box(grid).left) / cell,
                  y: (box(slot).top - box(grid).top) / cell,
                  columns: grid.style.getPropertyValue('--rail-columns')
                }
              : null,
            ghost: ghost ? { w: Math.round(box(ghost).width), h: Math.round(box(ghost).height) } : null
          });
        })()
      `)
    );
    check(
      held.slot !== null &&
        Math.abs(held.slot.w - card.width) <= 2 &&
        Math.abs(held.slot.h - card.height) <= 2,
      'mid-drag, the grid draws the landing box at the dragged card’s own size',
      JSON.stringify({ held, card: { w: Math.round(card.width), h: Math.round(card.height) } })
    );
    check(
      held.ghost !== null &&
        Math.abs(held.ghost.w - card.width) <= 2 &&
        Math.abs(held.ghost.h - card.height) <= 2,
      'and the ghost following the pointer is the card’s own shape',
      JSON.stringify({ held, card: { w: Math.round(card.width), h: Math.round(card.height) } })
    );
    await cdp('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: Math.round(to.x),
      y: Math.round(to.y),
      button: 'left',
      buttons: 0,
      clickCount: 1,
      pointerType: 'mouse'
    });
    await gone('.rail-grid > .rail-slot');
    check(
      !(await evaluate(`!!document.querySelector('.rail-grid > .rail-slot, .drag-ghost')`)),
      'and both go with the drop'
    );
    const moved = await readUntil(
      grid,
      (now) => cellsOf(now, third)?.x === want.x && cellsOf(now, third)?.y === want.y
    );
    check(
      cellsOf(moved, third)?.x === want.x && cellsOf(moved, third)?.y === want.y,
      'a card dragged across the grid lands in the cells it was dropped on',
      JSON.stringify({
        want,
        held: held.at,
        got: cellsOf(moved, third),
        before: shape,
        after: moved
      })
    );
    const spots = (await storedLayout())?.spots ?? {};
    check(
      spots[third]?.x === want.x && spots[third]?.y === want.y,
      'and where it stands is remembered for this character, in cells',
      JSON.stringify(spots[third])
    );
  }

  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);

  /*
   * The corner grip moves whole cells: three in and two up shrinks the card
   * by exactly that, and the size is kept in cells. Dragged back out past the
   * card beside it, it stops at that card. A double-click puts it back at
   * its shipped size.
   */
  {
    const grip = await boxOf(
      `.rail [data-rail-card="${first}"] > .resize-frame > .resize-handle[data-edge="se"]`
    );
    const cell = laid.cell;
    const beside = cellsOf(await grid(), second);
    await drag(grip, { x: grip.x - 3 * cell, y: grip.y - 2 * cell });
    const shrunk = await readUntil(grid, (now) => cellsOf(now, first)?.w === firstCells.w - 3);
    const shrunkCells = cellsOf(shrunk, first);
    check(
      shrunkCells?.w === firstCells.w - 3 && shrunkCells?.h === firstCells.h - 2,
      'dragging a rail card’s corner grip resizes it by whole grid cells',
      JSON.stringify({ before: firstCells, after: shrunkCells })
    );
    const sizes = (await storedLayout())?.sizes ?? {};
    check(
      sizes[first]?.w === shrunkCells?.w && sizes[first]?.h === shrunkCells?.h,
      'and the size is remembered in cells, not pixels',
      JSON.stringify(sizes[first])
    );
    const again = await boxOf(
      `.rail [data-rail-card="${first}"] > .resize-frame > .resize-handle[data-edge="se"]`
    );
    await drag(again, { x: again.x + 8 * cell, y: again.y });
    const blocked = await readUntil(grid, (now) => cellsOf(now, first)?.w === firstCells.w);
    check(
      beside?.x === firstCells.x + firstCells.w &&
        cellsOf(blocked, first)?.w === firstCells.w &&
        apart(blocked?.cards ?? []),
      'and grown towards the card beside it, it stops at that card',
      JSON.stringify({ first: cellsOf(blocked, first), second: cellsOf(blocked, second) })
    );
    await doubleClick(
      await boxOf(
        `.rail [data-rail-card="${first}"] > .resize-frame > .resize-handle[data-edge="se"]`
      )
    );
    const reset = await readUntil(grid, (now) => cellsOf(now, first)?.h === firstCells.h);
    // A layout kept at another rail width is rounded at that width and again at
    // this one, so the card may have stood a cell off its shipped width. A card
    // at its shipped size has none written down (`keepSize`).
    const kept = (await storedLayout())?.sizes;
    check(
      cellsOf(reset, first)?.h === firstCells.h && kept !== undefined && !(first in kept),
      'and a double-click on the grip puts the card back at its shipped size',
      JSON.stringify({ before: firstCells, after: cellsOf(reset, first), kept: kept?.[first] })
    );
  }

  /*
   * A card resizes from every corner and side (todo 01). Its top-left corner
   * moves its spot as well as its size and keeps its far sides where they
   * were; its left side, dragged into the card beside it, stops at that card;
   * its top side, dragged up, moves the spot back up. No two cards share a
   * cell at any point.
   */
  {
    const handle = (id, edge) =>
      boxOf(`.rail [data-rail-card="${id}"] > .resize-frame > .resize-handle[data-edge="${edge}"]`);
    const cell = laid.cell;
    const start = cellsOf(await grid(), second);
    const besideFirst = cellsOf(await grid(), first);
    const nw = await handle(second, 'nw');
    await drag(nw, { x: nw.x + 2 * cell, y: nw.y + 2 * cell });
    const cornered = await readUntil(grid, (now) => cellsOf(now, second)?.x === start.x + 2);
    const corner = cellsOf(cornered, second);
    check(
      corner?.x === start.x + 2 &&
        corner?.y === start.y + 2 &&
        corner?.x + corner?.w === start.x + start.w &&
        corner?.y + corner?.h === start.y + start.h &&
        apart(cornered?.cards ?? []),
      'dragging a rail card’s top-left corner moves its spot and keeps its far sides',
      JSON.stringify({ start, now: corner })
    );
    const stored = await storedLayout();
    check(
      stored?.spots?.[second]?.x === corner?.x &&
        stored?.spots?.[second]?.y === corner?.y &&
        stored?.sizes?.[second]?.w === corner?.w,
      'and the new spot and size are remembered in cells',
      JSON.stringify({ spot: stored?.spots?.[second], size: stored?.sizes?.[second] })
    );
    const w = await handle(second, 'w');
    await drag(w, { x: w.x - 6 * cell, y: w.y });
    const edged = await readUntil(
      grid,
      (now) => cellsOf(now, second)?.x === besideFirst.x + besideFirst.w
    );
    const side = cellsOf(edged, second);
    check(
      side?.x === besideFirst.x + besideFirst.w &&
        side?.x + side?.w === start.x + start.w &&
        side?.y === corner?.y &&
        apart(edged?.cards ?? []),
      'and its left side, dragged into the card beside it, stops at that card',
      JSON.stringify({ first: besideFirst, second: side })
    );
    const n = await handle(second, 'n');
    await drag(n, { x: n.x, y: n.y - 2 * cell });
    const topped = await readUntil(grid, (now) => cellsOf(now, second)?.y === start.y);
    const top = cellsOf(topped, second);
    check(
      top?.y === start.y &&
        top?.h === start.h &&
        top?.x === side?.x &&
        top?.w === side?.w &&
        apart(topped?.cards ?? []),
      'and its top side, dragged up, moves the spot up and the width stays',
      JSON.stringify({ start, now: top })
    );
  }

  /* Dropped on another card, a card goes to the nearest free cells, never over it. */
  {
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    const shape = await stable(grid);
    const target = cellsOf(shape, first);
    const card = await boxOf(`.rail [data-card="${second}"]`);
    const grip = await boxOf(`.rail [data-card="${second}"] .card-grip`);
    const to = {
      x: shape.left + target.x * shape.cell + (grip.x - card.left),
      y: shape.top + target.y * shape.cell + (grip.y - card.top)
    };
    await drag(grip, to, async () =>
      evaluate(`!!document.querySelector('.rail-grid > .rail-slot')`)
    );
    const after = await readUntil(
      grid,
      (now) =>
        now !== null &&
        JSON.stringify(cellsOf(now, second)) !== JSON.stringify(cellsOf(shape, second))
    );
    check(
      apart(after?.cards ?? []) &&
        onCells(after?.cards ?? []) &&
        JSON.stringify(cellsOf(after, first)) === JSON.stringify(target),
      'a card dropped on another goes to the nearest free cells, and the other stays put',
      JSON.stringify({ first: cellsOf(after, first), second: cellsOf(after, second) })
    );
  }

  /*
   * The grid runs on below the cards: a drag held at the rail's foot scrolls
   * it, and the lowest card can be put lower than any card stood before.
   */
  {
    await evaluate(
      `(() => { const r = document.querySelector('.rail'); r.scrollTop = r.scrollHeight; return true; })()`
    );
    const shape = await stable(grid);
    const lowest = [...shape.cards].sort((a, b) => b.y + b.h - (a.y + a.h))[0];
    const bottom = lowest.y + lowest.h;
    const rail = await boxOf('.rail');
    const grip = await boxOf(`.rail [data-card="${lowest.id}"] .card-grip`);
    let scrolled = shape.scroll;
    await drag(grip, { x: grip.x, y: rail.bottom - 4 }, async () => {
      const now = await grid();
      scrolled = Math.max(scrolled, now.scroll);
      const slot = JSON.parse(
        await evaluate(`
          (() => {
            const slot = document.querySelector('.rail-grid > .rail-slot');
            const grid = document.querySelector('.rail-grid');
            if (!slot || !grid) return 'null';
            const cell = parseFloat(getComputedStyle(grid).getPropertyValue('--grid-cell'));
            return JSON.stringify((slot.getBoundingClientRect().bottom - grid.getBoundingClientRect().top) / cell);
          })()
        `)
      );
      return slot !== null && slot > bottom + 2;
    });
    const lower = await readUntil(grid, (now) => {
      const card = cellsOf(now, lowest.id);
      return card !== null && card.y + card.h > bottom;
    });
    const card = cellsOf(lower, lowest.id);
    check(
      scrolled > shape.scroll && card !== null && card.y + card.h > bottom,
      'held at the rail’s foot, a drag scrolls the grid on, and a card can be put lower than any stood',
      JSON.stringify({ bottom, got: card, scrolled, from: shape.scroll })
    );
    check(
      apart(lower?.cards ?? []),
      'still with no two cards sharing a cell',
      JSON.stringify(lower)
    );
  }

  /*
   * Auto layout (todo 01): every card sized to what it draws and packed from
   * the top, in view where they fit and stepped down a size before any is
   * left to scroll; the arrangement it replaced comes back on its undo.
   */
  {
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    /** The rail cards whose box runs past the bottom of the rail as it is on screen. */
    const pastView = async () =>
      JSON.parse(
        await evaluate(`
          (() => {
            const rail = document.querySelector('.rail');
            const bottom = rail.getBoundingClientRect().top + rail.clientTop + rail.clientHeight;
            return JSON.stringify(
              [...rail.querySelectorAll('.rail-grid > .rail-cell > .card')]
                .filter((card) => card.getBoundingClientRect().bottom > bottom + 0.5)
                .map((card) => ({
                  id: card.dataset.card,
                  size: card.dataset.cardSize ?? null,
                  rolled: card.dataset.rolled === 'true'
                }))
            );
          })()
        `)
      );
    const keyed = (shape) =>
      JSON.stringify(
        [...(shape?.cards ?? [])]
          .map(({ id, x, y, w, h }) => [
            id,
            Math.round(x),
            Math.round(y),
            Math.round(w),
            Math.round(h)
          ])
          .sort()
      );
    const beforeAuto = await stable(grid);
    // Auto layout and its undo are in the Layout panel, which closes after each.
    const inPanel = (action) =>
      evaluate(`(() => {
        if (!document.querySelector('.layout-panel')) {
          document.querySelector('.card-rail-head [data-action="layout-panel"]').click();
        }
        return true;
      })()`).then(() => shown(`.layout-panel [data-action="${action}"]`));
    const click = (action) =>
      evaluate(`(document.querySelector('.layout-panel [data-action="${action}"]').click(), true)`);
    await inPanel('auto-layout');
    await click('auto-layout');
    const auto = await stable(grid, 6, 80);
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    const past = await pastView();
    const undoShown = await inPanel('undo-auto-layout');
    // The panel is all new geometry, which no assertion here reads.
    await painted();
    await capture('smoke-layout-panel.png', 'the Layout panel');
    check(
      undoShown && onCells(auto?.cards ?? []) && apart(auto?.cards ?? []),
      'auto layout stands every card on whole cells, no two sharing one, and offers its undo',
      JSON.stringify(auto)
    );
    check(
      // Any card not rolled can step down to small, so only a small or a
      // rolled card is ever left past the fold.
      past.every((card) => card.size === 'small' || card.rolled),
      'and keeps every card in view, or steps a card down to small before leaving it to scroll',
      JSON.stringify({ past, auto })
    );
    await click('undo-auto-layout');
    const undone = await readUntil(grid, (now) => keyed(now) === keyed(beforeAuto));
    // Opened again, the panel offers auto layout and no undo.
    await inPanel('auto-layout');
    const undoGone = await gone('.layout-panel [data-action="undo-auto-layout"]');
    await evaluate(
      `(document.querySelector('.card-rail-head [data-action="layout-panel"]').click(), true)`
    );
    check(
      keyed(undone) === keyed(beforeAuto) && undoGone,
      'and its undo puts the rail back as it was',
      JSON.stringify({ before: beforeAuto, undone })
    );
  }

  /*
   * A narrower rail draws every card narrower where it stood (todo 06): the
   * window made forty cells narrower leaves each card on the rows it had,
   * the cards that met still meeting, none of them wider. Forty cells keeps
   * the rail over the width under which it stacks.
   */
  {
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    const wide = await stable(grid);
    await cdp('Emulation.setDeviceMetricsOverride', {
      width: 1800 - 40 * wide.cell,
      height: tall,
      deviceScaleFactor: 1,
      mobile: false
    });
    const narrower = await readUntil(
      grid,
      (now) => settled(now) && now.columns <= wide.columns - 30
    );
    const moved = (narrower?.cards ?? []).filter((card) => {
      const was = cellsOf(wide, card.id);
      return was === null || Math.round(card.y) !== Math.round(was.y) || card.w > was.w + 0.02;
    });
    check(
      narrower !== null && moved.length === 0 && apart(narrower.cards) && onCells(narrower.cards),
      'a rail made narrower draws every card narrower on the rows it had, still apart',
      JSON.stringify({ moved, wide, narrower })
    );
    // Side by side and sharing rows: the right edge of one is the left of the other.
    const met = (cards, a, b) => {
      const one = cellsOf(cards, a);
      const two = cellsOf(cards, b);
      return (
        one !== null &&
        two !== null &&
        Math.abs(one.x + one.w - two.x) < 0.02 &&
        one.y < two.y + two.h &&
        two.y < one.y + one.h
      );
    };
    const pairs = wide.cards.flatMap((a) =>
      wide.cards.filter((b) => met(wide, a.id, b.id)).map((b) => [a.id, b.id])
    );
    const parted = pairs.filter(([a, b]) => !met(narrower, a, b));
    check(
      pairs.length > 0 && parted.length === 0,
      'and the cards that stood side by side still meet',
      JSON.stringify({ pairs, parted })
    );
  }

  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
  await cdp('Emulation.clearDeviceMetricsOverride', {});
  const narrowed = await readUntil(
    grid,
    (now) =>
      settled(now) &&
      now.columns < laid.columns &&
      now.cards.every((c) => c.x + c.w <= now.columns) &&
      apart(now.cards)
  );
  check(
    apart(narrowed?.cards ?? []) &&
      (narrowed?.cards ?? []).every((c) => c.x + c.w <= narrowed.columns),
    'and on a narrower rail every card comes inside it, still apart',
    JSON.stringify(narrowed)
  );

  // Now off the rail entirely, onto the console.
  const lifting = await railOrder();
  // Party ships floating, so the float checked is the lifted card's own.
  const liftedFloat = `.float-layer [data-card-float="${lifting[0]}"]`;
  const handle = await boxOf(`.rail [data-card="${lifting[0]}"] .card-grip`);
  const console_ = await boxOf('.terminal-layers');
  await drag(handle, { x: console_.x, y: console_.y }, willFloat);

  check(
    await evaluate(`!!document.querySelector('${liftedFloat}')`),
    'a card dragged onto the console floats there'
  );
  check((await railOrder()).includes(lifting[0]) === false, 'and leaves the rail');

  /*
   * The console is eighty columns until the player drags its edge, and the
   * edge moves whole columns, up to a hundred and twenty (todo 09). Read from
   * the status rail's own `cols×rows` readout, which is the terminal's
   * measurement, once the track has settled.
   */
  {
    // The grid readout alone: the status rail's whole text runs the figure
    // beside it into this one (`41` then `80×43` read as `4180`).
    const columns = async () => {
      const text = await evaluate(
        `[...document.querySelectorAll('.status-rail .metric b')].map((b) => b.textContent).join(' ')`
      );
      const m = /(\d+)×(\d+)/.exec(String(text));
      return m ? Number(m[1]) : null;
    };
    const storedColumns = async () =>
      JSON.parse(await evaluate(`window.localStorage.getItem('mudengine.layout.widths') ?? 'null'`))
        ?.columns ?? null;
    const cols = await readUntil(columns, (cols) => cols === 80);
    check(
      cols === 80,
      'the console is eighty columns wide until the player says otherwise',
      `${cols}`
    );
    check(
      await evaluate(`!!document.querySelector('.splitter[data-pane="rail"]')`),
      'and its edge beside the card rail is a handle'
    );

    // Room for the console to grow into: the smoke window leaves the card
    // rail its one column and nothing for the console to take.
    const tall = await evaluate(`window.innerHeight`);
    await cdp('Emulation.setDeviceMetricsOverride', {
      width: 1800,
      height: tall,
      deviceScaleFactor: 1,
      mobile: false
    });
    await stable(async () => evaluate(`document.querySelector('.rail')?.clientWidth ?? 0`));
    const cell = await evaluate(`
      (() => {
        const screen = document.querySelector('.terminal-layer[data-focused="true"] .xterm-screen');
        return screen ? screen.getBoundingClientRect().width / ${cols} : 0;
      })()
    `);
    const edge = await boxOf('.splitter[data-pane="rail"]');
    const grows =
      (await evaluate(`document.querySelector('.workspace')?.dataset.railSide`)) === 'left'
        ? -1
        : 1;
    await drag(edge, { x: edge.x + grows * 10.4 * cell, y: edge.y });
    const ninety = await readUntil(columns, (now) => now === 90);
    check(ninety === 90, 'dragging the edge ten columns out holds ninety', `${ninety}`);
    check(
      (await storedColumns()) === 90,
      'and the width is remembered in columns, not pixels',
      JSON.stringify(await storedColumns())
    );
    const further = await boxOf('.splitter[data-pane="rail"]');
    await drag(further, { x: further.x + grows * 60 * cell, y: further.y });
    const most = await readUntil(columns, (now) => now === 120);
    check(most === 120, 'and never more than a hundred and twenty', `${most}`);
    await doubleClick(await boxOf('.splitter[data-pane="rail"]'));
    const back = await readUntil(columns, (now) => now === 80);
    check(back === 80, 'a double-click on the edge puts it back at eighty', `${back}`);
    await cdp('Emulation.clearDeviceMetricsOverride', {});
    await readUntil(columns, (now) => now === 80);
  }

  /*
   * Two alphas, from one slider.
   *
   * The console has to show through the card -- that is the only reason to put
   * one there -- and the numbers on top of it have to stay legible. So the fill
   * runs 25-100% and the text 60-100%, the text stays ahead of the fill wherever
   * the game shows through at all, and a card *dropped* over the console starts
   * at 90% rather than at the top. A single `opacity` on the card would fade
   * both by exactly as much.
   */
  const readAlphas = async () =>
    JSON.parse(
      await evaluate(`
      (() => {
        const card = document.querySelector('${liftedFloat} > .card');
        if (!card) return JSON.stringify({ error: 'no float' });
        const read = (colour) => {
          const tail = colour.slice(0, colour.lastIndexOf(')'));
          const cut = Math.max(tail.lastIndexOf('/'), tail.lastIndexOf(','));
          return cut === -1 ? 1 : Number(tail.slice(cut + 1).trim());
        };
        return JSON.stringify({
          card: Number(getComputedStyle(card).opacity),
          fill: read(getComputedStyle(card).backgroundColor),
          text: Number(getComputedStyle(card.querySelector('.body')).opacity),
          blur: getComputedStyle(card).backdropFilter,
          slider: Number(card.querySelector('.card-alpha')?.value ?? -1)
        });
      })()
    `)
    );
  await cardArrived(`${liftedFloat} > .card`);
  const alphas = await readAlphas();
  check(
    alphas.card === 1,
    'a floating card carries no blanket opacity of its own',
    JSON.stringify(alphas)
  );
  check(
    alphas.fill < 1,
    'the console shows through a card dropped over it',
    JSON.stringify(alphas)
  );
  check(
    alphas.text > alphas.fill,
    'and the readout on top of it stays well ahead of the fill',
    JSON.stringify(alphas)
  );
  /*
   * And the end of the slider is somewhere the player can get to (todo 04).
   * It shipped capped at 90% fill, which is a reason to *start* a float
   * see-through, not a reason to refuse the last of the travel: whether this
   * card on this monitor is worth the console behind it is the player's call,
   * and the slider is where they make it.
   */
  check(
    alphas.slider < 100,
    'and the slider it ships at has travel left in it',
    `${alphas.slider}`
  );
  // Through the prototype's own setter, or React's value tracker sees no
  // change and the `onChange` never fires -- the idiom every other field in
  // this harness is driven with.
  const dragAlphaTo = (value) =>
    evaluate(`
    (() => {
      const el = document.querySelector('${liftedFloat} > .card .card-alpha');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, '${value}');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await dragAlphaTo(100);
  await waitFor(async () => (await readAlphas()).fill === 1);
  const solid = await readAlphas();
  check(
    solid.fill === 1,
    'dragged to the top, a floating card can be made fully opaque',
    JSON.stringify(solid)
  );
  // Back where it was, so every check below measures the card the rest of this
  // run set up rather than the one this check made.
  await dragAlphaTo(alphas.slider);
  await waitFor(async () => (await readAlphas()).fill < 1);
  /*
   * The glass language blurs what is behind a surface, and behind this one is
   * the game. An 18px blur turns the console into an unreadable smear, which
   * defeats the only reason to float a card over it.
   */
  check(
    !/blur/.test(alphas.blur ?? ''),
    'and nothing behind it is blurred, because what is behind it is the game',
    JSON.stringify(alphas)
  );

  // A standing mark that says the card can be moved -- drawn always, not only
  // on hover: an affordance you have to find by hovering is one most people
  // never find.
  check(
    (await evaluate(
      `[...document.querySelectorAll('.rail .card > header')].every((h) => !!h.querySelector('.card-grip'))`
    )) === true,
    'every draggable card wears the same grab handle'
  );
  check(
    (await evaluate(
      `Number(getComputedStyle(document.querySelector('.rail .card-grip')).opacity) > 0`
    )) === true,
    'and it is visible without hovering'
  );

  // Geometry is stored as fractions of the workspace, never pixels: users run
  // display scaling and drag windows between monitors.
  const floats = await evaluate(`
    (() => {
      const key = Object.keys(window.localStorage).find((k) => k.startsWith('mudengine.layout.'));
      const layout = key ? JSON.parse(window.localStorage.getItem(key)) : { floats: [] };
      return JSON.stringify(layout.floats ?? []);
    })()
  `);
  const kept = JSON.parse(floats).find((float) => float.id === lifting[0]);
  check(
    kept !== undefined && kept.x <= 1 && kept.y <= 1 && kept.w <= 1,
    'and its place is remembered as a fraction of the workspace, not in pixels',
    floats
  );

  // The layer must not swallow clicks meant for the game.
  check(
    (await evaluate(`getComputedStyle(document.querySelector('.float-layer')).pointerEvents`)) ===
      'none',
    'the float layer itself is inert, so the console still takes the pointer'
  );

  // Worth looking at, not only asserting: this is the one change whose whole
  // point is what it looks like over a console full of text.
  await capture('smoke-float.png', 'a card floating over the console');

  /*
   * And the third placement: docked *to* the console rather than over it.
   *
   * The one a floating card cannot give, because it does not cover the game.
   * Horizontal, because rows are cheap and columns are not.
   */
  {
    const consoleBox = await boxOf('.terminal-layers');
    /*
     * The float's own grip, waited for rather than assumed: floating a card is
     * a layout change and the grip is measured, so reading its box in the same
     * turn as the float that produced it measures nothing. This is what the
     * fixed sleep above it used to cover, badly — it was too short on a loaded
     * machine and the drag then had no source (`{"from":null}`).
     */
    await waitFor(async () =>
      evaluate(`!!document.querySelector('${liftedFloat} > .card .card-grip')`)
    );
    /*
     * A float dragged onto the rail and let go there stays a float (user,
     * 2026-12-08). While it is held there the drag is seen running, which is
     * the control for the landing box and empty strips not being drawn.
     */
    await evaluate(`(document.querySelector('.workspace > .rail').scrollTop = 0, true)`);
    const floatGrip = await boxOf(`${liftedFloat} > .card .card-grip`);
    const gridAt = await boxOf('.rail-grid');
    let heldOverRail = null;
    await drag(floatGrip, { x: gridAt.x, y: gridAt.top + 6 }, async () => {
      heldOverRail = await evaluate(`({
        dragging: !!document.querySelector('.workspace[data-dragging]'),
        landing: !!document.querySelector('.rail-slot'),
        strips: document.querySelectorAll('.dock[data-empty]').length
      })`);
      return heldOverRail.dragging;
    });
    check(
      heldOverRail?.dragging === true && !heldOverRail.landing && heldOverRail.strips === 0,
      'a float held over the rail shows no landing box and opens no empty strip',
      JSON.stringify(heldOverRail)
    );
    await waitFor(async () => evaluate(`!document.querySelector('.workspace[data-dragging]')`));
    check(
      (await evaluate(`!!document.querySelector('${liftedFloat}')`)) &&
        !(await railOrder()).includes(lifting[0]),
      'and let go over the rail, it is still floating'
    );
    /*
     * So the strip is reached from the rail: the float's Dock button puts it
     * there first.
     */
    await evaluate(
      `document.querySelector('${liftedFloat} .card-action[data-action="dock"]')?.click()`
    );
    const railGrip = `.rail [data-card="${lifting[0]}"] .card-grip`;
    await shown(railGrip);
    const grip = await boxOf(railGrip);
    /*
     * The bottom edge of the console: the strip appears there mid-drag, which
     * is what gives the drop somewhere to land — and it appears *because* of
     * this drag, so the gesture has to wait for what it caused before letting
     * go. Held on a fixed schedule it landed on the console instead, and all
     * four checks below failed together: every `npm run gate` of 2026-09-11
     * and one standalone run in five before that.
     */
    await drag(grip, { x: consoleBox.x, y: consoleBox.bottom - 2 }, gapIn('.dock-below'));
    /*
     * The drop's own effect, polled rather than read in the turn the drag
     * ended in: docking moves the card into the strip, which is a layout
     * change, and the read above used to land before the commit. `readUntil`
     * hands back the last reading either way, so the check still reports what
     * was actually there rather than a timeout.
     */
    const docked = await readUntil(
      async () =>
        evaluate(`
          JSON.stringify([...document.querySelectorAll('.dock-below [data-card]')]
            .map((c) => c.dataset.card))
        `),
      (reading) => JSON.parse(reading).length === 1
    );
    check(
      JSON.parse(docked).length === 1,
      'a card dragged to the foot of the console docks below it',
      docked
    );
    check(!(await evaluate(`!!document.querySelector('${liftedFloat}')`)), 'and stops floating');
    /* Docking is an explicit request to keep it in view, so it is exempt from
       the group toggle it is no longer part of. */
    check(
      (await evaluate(`
        (() => {
          const card = document.querySelector('.dock-below .card');
          if (!card) return 'missing';
          const box = card.getBoundingClientRect();
          return box.height > 0 && box.width > 0 ? 'shown' : 'hidden';
        })()
      `)) === 'shown',
      'and is on screen'
    );
    await capture('smoke-dock.png', 'a card docked below the console');

    // Back over the console, so the float assertions below still have a float
    // to work with -- and so the strip is seen to disappear behind it.
    await shown('.dock-below .card-grip');
    const dockedGrip = await boxOf('.dock-below .card-grip');
    await drag(dockedGrip, { x: consoleBox.x, y: consoleBox.y }, willFloat);
    /* The float coming back is the positive control for the strip going. */
    const floating = await shown(liftedFloat);
    check(
      !(await evaluate(`!!document.querySelector('.dock-below')`)),
      'and the strip disappears once nothing is in it'
    );
    check(floating, 'and the card is floating again');
  }

  // And back. A card that can only be lifted off is a card someone loses. A
  // float is not dragged onto the rail (user, 2026-12-08); its Dock button
  // puts it there.
  await shown(`${liftedFloat} .card-action[data-action="dock"]`);
  await evaluate(
    `document.querySelector('${liftedFloat} .card-action[data-action="dock"]')?.click()`
  );
  check(
    await readUntil(
      async () => (await railOrder()).includes(lifting[0]),
      (found) => found
    ),
    'and its Dock button puts it back on the rail'
  );
  check(!(await evaluate(`!!document.querySelector('${liftedFloat}')`)), 'and it no longer floats');
}
