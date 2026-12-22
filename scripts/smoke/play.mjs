/**
 * Desktop smoke, play: the way in and out, the party, the fight, running away, the tally and the loop builder.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { copyOf as copy, isCopy } from '../../src/main/app/copyMatch.ts';
import { escapeRegExp } from '../../src/shared/regex.ts';
import {
  PROFILES_DIR,
  SESSION,
  capture,
  cardArrived,
  cdp,
  check,
  clickOn,
  copyRx,
  copyRxAny,
  copyShape,
  copyWhole,
  evaluate,
  focusPath,
  gone,
  hostSays,
  lapGoing,
  liveSockets,
  painted,
  peekAnswered,
  readUntil,
  received,
  sentSince,
  shown,
  valued,
  waitFor
} from './harness.mjs';

// --------------------------------------- assert: the way in is beside the way out
//
// The settings screen was reachable by a chord and by a palette entry, and the
// first person to look for it found neither. The rail is where somebody already
// is when they want to add or edit a character -- their characters are in it --
// so the two ways in live there: a `+` at the head, and a menu per tab.
{
  check(
    await evaluate(`!!document.querySelector('.tab-rail .new-character')`),
    'the rail carries a button for making a character'
  );

  /*
   * At the *head*, not trailing the last tab as a browser's does. A trailing
   * button moves every time a character is added or removed, and this rail
   * scrolls -- the trailing position is the one that scrolls out of sight.
   */
  check(
    await evaluate(`
      (() => {
        const rail = document.querySelector('.tab-rail');
        const plus = rail?.querySelector('.new-character');
        const tab = rail?.querySelector('.tab');
        if (!plus || !tab) return false;
        const a = plus.getBoundingClientRect();
        const b = tab.getBoundingClientRect();
        // Stacked either way down a side; only the top rail runs across.
        return rail.dataset.side === 'top' ? a.left < b.left : a.top < b.top;
      })()
    `),
    'ahead of the first tab, where it does not move as characters come and go'
  );

  // The kebab is gone: its two entries are a button each now. The pencil is
  // always drawn, like the card grips — an affordance you have to find by
  // hovering is one most people never find, and it is the way to a
  // character's own settings.
  check(
    await evaluate(`
      [...document.querySelectorAll('.tab-rail .tab')].every((tab) => {
        const edit = tab.querySelector('.tab-controls .edit');
        return !!edit && Number(getComputedStyle(edit).opacity) > 0;
      })
    `),
    'every tab wears its edit pencil without being hovered'
  );

  // Close is the destructive half, so it hides until the pointer is in the tab.
  check(
    await evaluate(`
      [...document.querySelectorAll('.tab-rail .tab')].every((tab) => {
        const close = tab.querySelector('.tab-controls .close');
        return !!close && Number(getComputedStyle(close).opacity) === 0;
      })
    `),
    'and hides its close button until the tab is pointed at'
  );

  /*
   * The controls line up *between* tabs: dial, bar, pencil, close is one row,
   * so the row sits at the same offset inside every tab. Measured from each
   * tab's own right edge, because that is the invariant in both orientations
   * — on the top rail a tab's width flexes with its name, and on the left
   * rail the tabs are equal-width blocks; either way the distance from the
   * tab's edge to its dial must not differ between tabs, which is exactly
   * what four absolutely-positioned `right:` offsets could quietly break.
   */
  check(
    await evaluate(`
      (() => {
        const offsets = [...document.querySelectorAll('.tab-rail .tab')].map((tab) => {
          const dial = tab.querySelector('.tab-controls .dial');
          if (!dial) return null;
          return Math.round(tab.getBoundingClientRect().right - dial.getBoundingClientRect().left);
        });
        return offsets.length > 1 && offsets.every((x) => x !== null && x === offsets[0]);
      })()
    `),
    'and the controls row sits at one offset inside every tab'
  );

  /*
   * The realm is the row's right edge, and the status sits inside it.
   *
   * Measured rather than read off the markup, for the reason the controls row
   * above is: nothing about the *words* changes when this breaks, so only
   * geometry catches it coming back. The realm is an address — the same word on
   * every tab of the same realm, which makes a column the eye runs down and
   * finds nothing in — and the status is what changes, so it belongs beside
   * that column rather than on it.
   */
  const tabEdge = await evaluate(`
      (() => {
        const tabs = [...document.querySelectorAll('.tab-rail .tab')];
        const measured = tabs
          .map((tab) => {
            const who = tab.querySelector('.who');
            const on = tab.querySelector('.who .on');
            const name = tab.querySelector('.who .name');
            if (!who || !on || !name) return null;
            const mark = tab.querySelector('.who .mark');
            return {
              // How far the realm's right edge is from the row's. Small and
              // equal across tabs is what "right-aligned" means here.
              inset: Math.round(who.getBoundingClientRect().right - on.getBoundingClientRect().right),
              // The realm starts after the name ends, and after the status
              // where there is one.
              afterName: on.getBoundingClientRect().left >= name.getBoundingClientRect().right,
              afterMark: mark === null
                ? true
                : on.getBoundingClientRect().left >= mark.getBoundingClientRect().right
            };
          })
          .filter((entry) => entry !== null);
        if (measured.length === 0) return 'no tab states a realm';
        if (!measured.every((m) => m.afterName)) return 'the realm is not past the name';
        if (!measured.every((m) => m.afterMark)) return 'the status is not inside the realm';
        if (!measured.every((m) => m.inset <= 2)) {
          return 'the realm is not on the edge: ' + JSON.stringify(measured.map((m) => m.inset));
        }
        return 'ok';
      })()
    `);
  check(
    tabEdge === 'ok',
    "the realm sits on each tab's right edge with the status inside it",
    String(tabEdge)
  );

  /*
   * Dial and hang up, from the tab that says who it is.
   *
   * Until this existed the only way back into the realm was a palette command
   * naming *the character on screen*, and the rail exists because three of four
   * characters are not on screen.
   */
  check(
    await evaluate(`
      [...document.querySelectorAll('.tab-rail .tab')].every((tab) => {
        const dial = tab.querySelector('.dial');
        return !!dial && !!dial.querySelector('svg') && Number(getComputedStyle(dial).opacity) > 0;
      })
    `),
    'every tab wears a dial button, drawn without being hovered'
  );

  // It states the *action*, not the state: the phase is already on the tab in
  // words and in colour, and a button repeating it offers no way to act.
  check(
    await evaluate(`
      (() => {
        const tab = [...document.querySelectorAll('.tab-rail .tab')]
          .find((t) => t.dataset.phase === 'connected');
        const label = tab?.querySelector('.dial')?.getAttribute('aria-label') ?? '';
        return ${copyRx('tabs.tab.dialDisconnectAria')}.test(label);
      })()
    `),
    'and offers to disconnect the character that is in the realm'
  );

  /*
   * The one control in the rail that carries its colour at rest. Everything
   * else on a tab reports a *condition* and is tonal; this is an action, and
   * the two actions are not interchangeable — one puts a character into the
   * realm and the other takes it out. It went in as a quiet grey glyph and was
   * missed, which for the way back into the realm is the whole feature lost.
   */
  check(
    await evaluate(`
      (() => {
        const tab = [...document.querySelectorAll('.tab-rail .tab')]
          .find((t) => t.dataset.phase === 'connected');
        const dial = tab?.querySelector('.dial');
        if (!dial) return null;
        const style = getComputedStyle(dial);
        return JSON.stringify({
          colour: style.color,
          danger: getComputedStyle(document.documentElement).getPropertyValue('--danger').trim(),
          opacity: Number(style.opacity)
        });
      })()
    `).then((raw) => {
      if (raw === null) return false;
      const { colour, opacity } = JSON.parse(raw);
      // Red, and drawn at full strength rather than the pencil's half.
      const [r, g, b] = (colour.match(/\d+/g) ?? []).map(Number);
      return opacity === 1 && r > g + 40 && r > b + 40;
    }),
    'the stop button is red and drawn at full strength'
  );

  /*
   * The point of the whole thing: this character's own settings, not the
   * screen's idea of where it was left. The *second* character's pencil, so
   * "edit this one" is proven rather than "edit whichever the screen happened
   * to open on".
   */
  check(
    await evaluate(`
      (() => {
        const tab = [...document.querySelectorAll('.tab-rail .tab')]
          .find((t) => t.querySelector('.name')?.innerText === 'Second Character');
        const edit = tab?.querySelector('.edit');
        if (!edit) return false;
        edit.click();
        return true;
      })()
    `),
    'the pencil is clicked on its own tab'
  );
  await waitFor(async () => await evaluate(`!!document.querySelector('.settings')`));
  check(await evaluate(`!!document.querySelector('.settings')`), 'and opens the settings screen');
  check(
    (await evaluate(
      `document.querySelector('.settings-nav-chosen .settings-name')?.innerText?.trim()`
    )) === 'Second Character',
    'on the character whose pencil it came from'
  );

  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await gone('.settings');

  // And the `+` opens an empty one rather than whichever character was last
  // edited -- which is the one thing it exists to do.
  // The gear sits left of it now, and shares the class, so this names the one
  // that makes a character rather than taking whichever comes first.
  await evaluate(
    `(document.querySelector('.tab-rail .new-character:not(.rail-settings)').click(), true)`
  );
  // Blank by what the form draws, not by the picker's words: a character being
  // made is the only one with an empty file-name field, and names no realm.
  const onBlank = `(
    !!document.querySelector('.settings-nav-chosen') &&
    !document.querySelector('.settings-nav-chosen .hint') &&
    document.querySelector('.settings-form label[data-field="id"] input')?.value === ''
  )`;
  await waitFor(async () => await evaluate(onBlank));
  check(await evaluate(onBlank), 'the + opens settings on a blank character');
  check(
    (await evaluate(`document.querySelector('.settings-form input')?.value`)) === '',
    'with nothing carried over from the character edited a moment ago'
  );

  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await waitFor(async () => (await focusPath()) === 'terminal');
  await waitFor(async () => (await focusPath()) === 'terminal');
  check((await focusPath()) === 'terminal', 'and closing it returns to the game');
}

// ------------------------------------------------------ assert: the party
//
// The party roster is the only place another character's health is visible, and
// it costs one command rather than a second connection. For a client whose
// whole point is running several characters that makes it the most valuable
// listing on this server -- and it went unread until a probe with two accounts
// went looking for it.
{
  check(await evaluate(`!!document.querySelector('.party-card')`), 'the Party card appears');

  const members = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.party-list li')].map((li) => ({
        name: li.querySelector('.party-name')?.innerText.trim() ?? '',
        leader: li.querySelector('.party-name')?.dataset.leader ?? '',
        klass: li.querySelector('.party-class')?.innerText.trim() ?? '',
        health: li.querySelector('.party-meter.hp')?.innerText.trim() ?? '',
        healthSaid: li.querySelector('.party-meter.hp')?.getAttribute('aria-label') ?? '',
        level: li.querySelector('.party-meter.hp')?.dataset.level ?? '',
        mana: li.querySelector('.party-meter.mana')?.innerText.trim() ?? '',
        activity: li.querySelector('.party-activity')?.innerText.trim() ?? '',
        // The rank is the heading the row is under, not a word at the end of
        // it: the card is arranged by formation now, so the group is where the
        // fact lives.
        rank: li.closest('.party-rank-group')?.dataset.rank ?? '',
        rankHead: li.closest('.party-rank-group')?.querySelector('.party-rank-head')?.innerText.trim() ?? '',
        first: li === li.closest('.party-list')?.firstElementChild
      })))
    `)
  );
  /* A resting member used to take the whole party with it: its row matched
     nothing, two members became one, and one member is not a party. */
  check(members.length === 3, 'and lists everyone in it', JSON.stringify(members));
  check(
    members.some(
      (m) =>
        m.name.startsWith('Soul') &&
        copyRx('cards.party.ofMax', { current: '1,774', max: '4,434' }).test(m.health)
    ),
    'with the one fact a second connection would otherwise be needed for',
    JSON.stringify(members)
  );
  check(
    members.some(
      (m) =>
        m.klass === 'Paladin' && m.rank === 'back' && isCopy(m.rankHead, 'cards.party.groups.back')
    ),
    'and their class and where they stand, under a heading naming the rank',
    JSON.stringify(members)
  );
  /* Mana is the other half of "can they still act", and the roster is the only
     place it is visible either. */
  check(
    members.some(
      (m) =>
        m.name.startsWith('Soul') &&
        copyRx('cards.party.ofMax', { current: '320', max: '516' }).test(m.mana)
    ),
    'and the mana a caster has left',
    JSON.stringify(members)
  );
  /* A member sitting down is one that will not answer a heal or a step. */
  check(
    members.some((m) => m.name.startsWith('Soul') && /resting/i.test(m.activity)),
    'and says who is resting, in words',
    JSON.stringify(members)
  );
  /*
   * The figures are Soul's `@health` answer, 1774/4434: the listing states 40%
   * and the pair agrees with it, so the card draws the pair. Localised, so
   * `4,434` and not `4434`.
   */
  check(
    members.some(
      (m) =>
        m.name.startsWith('Soul') &&
        !/%/.test(m.health) &&
        copyRx('cards.party.ofMax', { current: '1,774', max: '4,434' }).test(m.health)
    ),
    'and, once that member answered @health, the figure over the maximum',
    JSON.stringify(members.map((m) => m.health))
  );
  // Party ships floating; its row is measured on the rail, so it is docked,
  // by its Dock button, since a dragged float stays a float (2026-12-08).
  await evaluate(`(document.querySelector('.workspace > .rail').scrollTop = 0, true)`);
  await shown('[data-card-float="party"] .card-action[data-action="dock"]');
  await evaluate(
    `document.querySelector('[data-card-float="party"] .card-action[data-action="dock"]')?.click()`
  );
  check(
    await shown('.rail .party-card'),
    'the Party card, floating as shipped, docks onto the rail by its Dock button'
  );
  // A number, not a box: a missing rail reads as NaN and fails the checks by
  // name rather than throwing out of the harness.
  const railWidth = async () =>
    Number(
      await evaluate(
        `document.querySelector('.workspace > .rail')?.getBoundingClientRect().width ?? NaN`
      )
    );
  /** Soul's row on the Party card: the member with the widest health pill. */
  const SOUL_ROW = `[...document.querySelectorAll('.party-list li')]
    .find((el) => (el.querySelector('.party-name')?.innerText ?? '').startsWith('Soul'))`;
  /** The boxes whose widths the floor and wide checks hold: the rail, and the Party card's query container. */
  const RAIL = '.workspace > .rail';
  const PARTY_SCROLLER = '.party-card .scroller';
  /**
   * Runs `measure` with the width of `selector` in its hands (`setWidth`
   * takes a CSS length, `''` gives it back), then gives the box its own
   * width back and checks the box went back, whatever the measurement threw.
   */
  const holdingWidth = async (selector, label, measure) => {
    const widthOf = async () =>
      Number(
        await evaluate(
          `document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().width ?? NaN`
        )
      );
    const before = await widthOf();
    const setWidth = (width) =>
      evaluate(`(() => {
        const box = document.querySelector(${JSON.stringify(selector)});
        box.style.width = ${JSON.stringify(width)};
        box.style.maxWidth = ${JSON.stringify(width === '' ? '' : 'none')};
        return true;
      })()`);
    try {
      return await measure(setWidth);
    } finally {
      await setWidth('');
      const after = await readUntil(widthOf, (after) => Math.abs(after - before) < 2);
      check(
        Math.abs(after - before) < 2,
        `and its width is put back after ${label}`,
        `${before} -> ${after}`
      );
    }
  };

  /*
   * Measured at the rail's floor, where the row is narrowest: the meter with
   * the longer value must still sit inside its row, and the value must not be
   * cut -- a `4,434` clipped to `4,4` is a wrong maximum stated confidently.
   * The card's CSS shortens with an ellipsis rather than clipping, so the
   * assertion is that at the floor nothing needs shortening at all.
   */
  await holdingWidth(RAIL, 'the floor', async (setWidth) => {
    /*
     * The narrowest a card on the rail can be is one column,
     * `--rail-column-min`: the rail is held to that for the measurement, and
     * every card on it stretches to it.
     */
    const least = Number(
      await evaluate(
        `parseFloat(getComputedStyle(document.querySelector('${RAIL}')).getPropertyValue('--rail-column-min'))`
      )
    );
    await setWidth(`${least}px`);
    const floor = await readUntil(railWidth, (floor) => floor <= least + 2);
    check(floor <= least + 2, 'the rail is one column wide for the measurement', `${floor}`);
    const fit = JSON.parse(
      await evaluate(`
        (() => {
          const li = ${SOUL_ROW};
          const meters = li?.querySelector('.party-meters');
          const meter = li?.querySelector('.party-meter.hp');
          const value = li?.querySelector('.party-meter.hp .party-meter-value');
          if (!meters || !meter || !value) return 'null';
          return JSON.stringify({
            rowWidth: meters.clientWidth,
            meterWidth: meter.scrollWidth,
            meterRight: meter.getBoundingClientRect().right,
            rowRight: meters.getBoundingClientRect().right,
            valueShown: value.clientWidth,
            valueNeeds: value.scrollWidth,
            text: value.innerText
          });
        })()
      `)
    );
    check(fit !== null, 'and Soul has a health meter to measure', String(fit));
    check(
      fit !== null && fit.meterWidth <= fit.rowWidth && fit.meterRight <= fit.rowRight + 0.5,
      'the meter sits inside its row at the floor',
      JSON.stringify(fit)
    );
    check(
      fit !== null && fit.valueNeeds <= fit.valueShown,
      'and the maximum is shown whole, not shortened',
      JSON.stringify(fit)
    );
  });
  /*
   * On a wide card each member is one line (todo 20261104-2009-01): the rank,
   * name, class and both meters side by side, the maximum still whole. At
   * the narrowest card that draws one line, the narrowest whole one-line row
   * is measured from the cells' own widths: the widest rank, name and class,
   * both meters at their least, and the widest fight cell's pills and Follow.
   * A breakpoint below that fails here.
   */
  /*
   * A member's fight, so the wide card is measured with a real pill and
   * Follow: Brakkle fighting `dark goblin archer`, the monster in the user's
   * screenshot of 2026-11-04. The pill is fresh for `fightingFreshMs`, longer
   * than this block.
   */
  liveSockets[0]?.write(
    Buffer.from('\x1b[0;31mBrakkle slashes dark goblin archer for 12 damage!\x1b[0m\r\n', 'latin1')
  );
  const pillShown = await readUntil(
    () => evaluate(`!!document.querySelector('.party-card .party-fighting')`),
    (shown) => shown === true
  );
  check(pillShown, 'a member seen fighting has a fight pill on the Party card');
  await holdingWidth(PARTY_SCROLLER, 'the wide card', async () => {
    /*
     * The smoke finds the breakpoint by searching the card's scroller, the
     * query's container, for the narrowest width at which Soul's meters are
     * cells of the row (`display: contents`, the one-line layout), in the
     * page so each step is one frame. The scroller is sized itself because a
     * wide rail adds columns rather than widening a docked card.
     */
    const flip = JSON.parse(
      await evaluate(`
        (async () => {
          const scroller = document.querySelector('${PARTY_SCROLLER}');
          if (!scroller) return 'null';
          scroller.style.maxWidth = 'none';
          const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const oneLine = async (width) => {
            scroller.style.width = width + 'px';
            await frame();
            const meters = (${SOUL_ROW})?.querySelector('.party-meters');
            return meters !== undefined && meters !== null && getComputedStyle(meters).display === 'contents';
          };
          let low = Math.ceil(scroller.clientWidth);
          let high = 2000;
          if (await oneLine(low)) return JSON.stringify({ found: false, why: 'one line already at ' + low });
          if (!(await oneLine(high))) return JSON.stringify({ found: false, why: 'never one line by ' + high });
          while (high - low > 1) {
            const mid = Math.floor((low + high) / 2);
            if (await oneLine(mid)) high = mid;
            else low = mid;
          }
          await oneLine(high);
          const style = getComputedStyle(scroller);
          const content =
            scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return JSON.stringify({ found: true, card: scroller.clientWidth, content, boxSizing: style.boxSizing });
        })()
      `)
    );
    check(
      flip !== null && flip.found,
      'the Party card turns to one line per member when it is widened',
      JSON.stringify(flip)
    );
    const breakpoint = flip?.found ? flip.card : NaN;
    const line = JSON.parse(
      await evaluate(`
        (() => {
          const li = ${SOUL_ROW};
          const name = li?.querySelector('.party-name');
          const meter = li?.querySelector('.party-meter.hp');
          const value = li?.querySelector('.party-meter.hp .party-meter-value');
          const head = li?.closest('.party-rank-group')?.querySelector('.party-rank-head');
          const roster = document.querySelector('.party-roster');
          if (!li || !name || !meter || !value || !head || !roster) return 'null';
          const box = (el) => el.getBoundingClientRect();
          const mid = (el) => (box(el).top + box(el).bottom) / 2;
          const widest = (selector) =>
            Math.max(0, ...[...roster.querySelectorAll(selector)].map((el) => el.scrollWidth));
          const rosterStyle = getComputedStyle(roster);
          const gap = parseFloat(rosterStyle.columnGap) || 0;
          const least = (name) => parseFloat(rosterStyle.getPropertyValue(name));
          // The real pill and Follow on Brakkle's row (fed above): each whole, with the cell's gap.
          const usualPill = () => {
            const row = [...roster.querySelectorAll('.party-list li')].find((el) =>
              (el.querySelector('.party-name')?.innerText ?? '').startsWith('Brakkle')
            );
            const pill = row?.querySelector('.party-fighting');
            const follow = row?.querySelector('.party-follow');
            if (!pill || !follow) return NaN;
            const text = pill.querySelector('.lookup, span');
            const cellGap = parseFloat(getComputedStyle(pill.parentElement).columnGap) || 0;
            // The pill as drawn, less its shortened text, plus the text whole.
            return Math.ceil(
              pill.offsetWidth - text.clientWidth + text.scrollWidth + follow.offsetWidth + cellGap
            );
          };
          // A fight cell's need: its pills whole and Follow, with the cell's own gaps.
          const fight = Math.max(0, ...[...roster.querySelectorAll('.party-fight')].map((cell) => {
            const kids = [...cell.children];
            const cellGap = parseFloat(getComputedStyle(cell).columnGap) || 0;
            return kids.reduce((sum, kid) => sum + kid.scrollWidth, 0) + cellGap * Math.max(0, kids.length - 1);
          }));
          const pad = document.querySelector('${PARTY_SCROLLER}').clientWidth - roster.clientWidth;
          return JSON.stringify({
            nameMid: mid(name),
            meterMid: mid(meter),
            headMid: mid(head),
            meterLeft: box(meter).left,
            nameRight: box(name).right,
            headRight: box(head).right,
            nameLeft: box(name).left,
            valueShown: value.clientWidth,
            valueNeeds: value.scrollWidth,
            fightRoom: Math.min(...[...roster.querySelectorAll('.party-fight')].map((cell) => cell.clientWidth)),
            pill: usualPill(),
            least: Math.ceil(
              widest('.party-rank-head') + widest('.party-name') + widest('.party-class') +
                least('--party-hp-min') +
                least('--party-mana-min') +
                fight + 5 * gap + pad
            )
          });
        })()
      `)
    );
    check(line !== null, 'and Soul has a row to measure on the wide card', String(line));
    check(
      line !== null &&
        Math.abs(line.nameMid - line.meterMid) < 4 &&
        Math.abs(line.nameMid - line.headMid) < 4 &&
        line.meterLeft > line.nameRight &&
        line.headRight <= line.nameLeft,
      'a wide card puts the rank, the name and the health meter on one line',
      JSON.stringify(line)
    );
    check(
      line !== null && line.valueNeeds <= line.valueShown,
      'and the maximum is shown whole on one line',
      JSON.stringify(line)
    );
    check(
      line !== null && line.least <= breakpoint,
      'and the breakpoint is no narrower than the narrowest whole one-line row',
      JSON.stringify({ ...line, flip })
    );
    check(
      line !== null && line.pill <= line.fightRoom,
      'and every fight cell has room for a usual pill and Follow',
      JSON.stringify(line)
    );
  });
  /*
   * Whoever this character follows is drawn first, however the listing came --
   * and *within its own group*, because the card is arranged by formation: a
   * back-rank leader is at the head of the Back group, not lifted out of the
   * formation the card exists to show.
   */
  check(
    members.some((m) => m.name.startsWith('Soul') && m.leader === 'true' && m.first === true),
    'and puts the head of the party at the top of its rank',
    JSON.stringify(members)
  );

  /* §6: the level is a word as well as a hue, on the card somebody decides
     whether to heal off. */
  check(
    members.some(
      (m) =>
        m.level === 'caution' &&
        new RegExp(`\\s${escapeRegExp(copy('cards.vitals.level.caution'))}\\b`, 'i').test(
          m.healthSaid
        )
    ),
    'and says in words that somebody is hurt',
    JSON.stringify(members)
  );

  // The badge reports the number somebody acts on, not the number of members.
  check(
    copyRxAny('cards.party.badge.together', 'cards.party.badge.hurt').test(
      await evaluate(`document.querySelector('.party-card .badge')?.innerText ?? ''`)
    ),
    'and the badge reports something actionable'
  );

  /*
   * The reason the roster matters at all: three of four characters are
   * unattended, and the one being watched is not usually the one that is dying.
   */
  const partyAlerts = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.alert-list tbody tr')].map((li) => ({
        level: li.dataset.level,
        channel: li.querySelector('.alert-channel')?.innerText ?? '',
        text: li.querySelector('.alert-text')?.innerText ?? ''
      })).filter((a) => a.channel === 'party'))
    `)
  );
  check(
    partyAlerts.some((alert) => /Soul/.test(alert.text)),
    'and somebody in the party getting hurt is worth interrupting for',
    JSON.stringify(partyAlerts)
  );
}

// ------------------------------------------------ assert: what fight this is
//
// `inCombat` was a boolean, which answers "am I fighting" and nothing else. The
// two things anybody wants under pressure are what am I hitting and what is
// hitting me, and those differ the moment a second monster joins in.
{
  check(await evaluate(`!!document.querySelector('.combat-card')`), 'the Combat card appears');

  const fight = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.combat-card');
        if (!card) return JSON.stringify({});
        const rows = [...card.querySelectorAll('dt')].map((dt) => [
          dt.innerText.trim(),
          dt.nextElementSibling?.innerText.trim() ?? ''
        ]);
        const meter = card.querySelector('.target-meter');
        return JSON.stringify({
          rows: Object.fromEntries(rows),
          badge: card.querySelector('.badge')?.innerText ?? '',
          target: card.querySelector('.combat-name .name')?.innerText.trim() ?? '',
          provenance: card.querySelector('.combat-name .hint')?.innerText.trim() ?? '',
          meter: meter?.querySelector('.meter-label')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
          state: meter?.querySelector('.meter-state')?.innerText.trim() ?? '',
          level: meter?.dataset.level ?? '',
          // The split line's own geometry, which is the only thing that proves
          // the damage overlay was actually laid over the depleted part of the
          // track rather than merely rendered somewhere.
          line: card.querySelector('.damage-line')?.getAttribute('style') ?? '',
          mine: card.querySelector('.damage-key.mine')?.innerText.trim() ?? '',
          others: card.querySelector('.damage-key.others')?.innerText.trim() ?? ''
        });
      })()
    `)
  );
  check(/orc rogue/.test(fight.target ?? ''), 'and names what is being hit', JSON.stringify(fight));

  /*
   * The bar, drawn against the *shipped world data*.
   *
   * The server never states a monster's health — not in a status line, not on a
   * hit, not on a death — so this number can only have come from the monster
   * index in `resources/world/paradigm.jsonl.gz`. An orc rogue has 30 there and the
   * fixture hits it for 12, so `18/30` is the whole path in one assertion:
   * world file read, index loaded, name matched through the article, damage
   * subtracted, and the result rendered in a built app. A packaged build that
   * cannot find its resources fails here rather than at somebody's first fight.
   */
  check(
    /18\/30/.test(fight.meter ?? ''),
    'and draws its health against what the world data says it has',
    JSON.stringify(fight)
  );
  check(
    copyRxAny('cards.combat.provenance.worldData', 'cards.combat.provenance.worldDataRange').test(
      fight.provenance ?? ''
    ),
    'and says where that number came from rather than implying it',
    JSON.stringify(fight)
  );
  /*
   * 18/30 is 60%, which falls in the realm's own `heavily wounded` band — the
   * amber threshold is drawn from that boundary rather than from one picked to
   * look right. The label carries the same `low` the Vitals meters use, because
   * one scale read under pressure beats two.
   */
  check(
    fight.level === 'caution' && isCopy(fight.state, 'cards.vitals.level.caution'),
    'and states the condition in a word as well as a hue',
    JSON.stringify(fight)
  );
  /*
   * The damage overlay starts where the fill ends. Nobody else has hit the orc
   * rogue in this fixture, so there is no second share and no marker between
   * them — a circle at the end of a bar marks nothing.
   */
  check(
    /left:\s*60%/.test(fight.line ?? ''),
    'and lays the damage line over exactly the ground the fill gave up',
    JSON.stringify(fight)
  );
  check(
    copyRx('cards.combat.damage.mine', { damage: 12 }).test(fight.mine ?? '') &&
      fight.others === '',
    'and counts this character’s damage, with no legend for a colour nobody used',
    JSON.stringify(fight)
  );

  /*
   * A picture of the card itself, scrolled to the top of the rail where it
   * lives. The bar is the one part of this feature whose correctness is partly
   * a matter of looking at it — the fill, the damage line over it and the
   * marker between the two shares all have to line up — and a JSON assertion
   * about a percentage cannot say whether they do.
   */
  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
  await painted();
  await capture('smoke-combat.png', 'the Combat card');
  /* Being fought by two things is a different fact from fighting one, and it is
     the one that decides whether to keep swinging. */
  // The row by its heading's words as the dictionary has them, whatever they are.
  const onYouRow =
    Object.entries(fight.rows ?? {}).find(([head]) =>
      isCopy(head, 'cards.combat.readout.onYou')
    )?.[1] ?? '';
  check(
    /orc rogue/.test(onYouRow) && /giant rat/.test(onYouRow),
    'and everything that is hitting back',
    JSON.stringify(fight)
  );
  check(
    copyRx('cards.combat.badge.onYou', { count: 2 }).test(fight.badge ?? ''),
    'and the badge reports the number that decides something',
    JSON.stringify(fight)
  );

  /*
   * One condition on the Vitals badge, most urgent first. Combat outranks
   * everything, which is why sneaking is checked after the fight ends below.
   */
  check(
    copyRx('cards.vitals.badge.combat').test(
      await evaluate(`document.querySelector('.vitals-card .badge')?.innerText ?? ''`)
    ),
    'and Vitals says combat, which outranks everything else it could say'
  );

  /*
   * A picture of the rail with everything on it, scrolled to the bottom.
   *
   * The top of the rail is already in `smoke-screenshot.png`; the cards added
   * since all live below the fold, and a screenshot that never shows them is a
   * screenshot that cannot catch them looking wrong.
   */
  await evaluate(`
    (() => {
      const rail = document.querySelector('.rail');
      if (rail) rail.scrollTop = rail.scrollHeight;
      return !!rail;
    })()
  `);
  await painted();
  await capture('smoke-rail.png', 'the rest of the rail');
  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
}

// -------------------------------------------- assert: running away, for real
//
// A safety feature that sends a command on its own, driven through the whole
// client rather than only in a unit test: the failure nobody would notice is it
// quietly not firing.
//
// **After the Combat card's section**, and the order is the point: a confirmed
// move leaves the fight's participants behind (`CharacterTracker` clears
// `attackers` and `target` on one), so a character that has run away has
// nothing left for a Combat card to name. This sat before it, which was
// harmless only while the escape sent a word that moved nobody.
//
// **This check used to be `/\bflee\b/` and it passed for four phases.** It was
// asserting that a word reached the server, which it did; what it could not see
// was that the server had no such command and answered `Your command had no
// effect.` every time. A harness that watches for a token rather than for an
// effect grades the client on its intentions. So what is asserted now is that
// the escape sent one of the exits **this room printed** -- the fixture's
// `Obvious exits: north, south` -- because a direction is the only thing that
// can actually move a character out of a fight.
{
  /*
   * Driven here rather than left to the fixture's standing health, and then
   * answered -- which is what a server does and this host used not to.
   *
   * The character is put under `belowHealth` for the length of this section and
   * put back afterwards, so the escape is one bounded episode instead of a move
   * every three seconds for the rest of the run. The move is answered with the
   * room again: this one-room host's honest reply, and
   * `Trail.rememberTheWayBack` writes nothing down for a move whose
   * two ends are the same room.
   */
  /*
   * On a lap, because only a character the client is taking somewhere runs
   * (todo 03, 2026-09-23): standing still, it stays and says so. The fight
   * from the Combat section is still on, and a lap waits a fight out, so the
   * lap starts without a step and the escape is the only move this section
   * sends. The Navigation card naming it running is the positive control.
   *
   * And out of the party first: the fixture has followed Soul since the
   * roster at the top, and a follower leaves running to its leader
   * (2026-09-29).
   */
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from('\x1b[0;36mYou are no longer following Soul.\x1b[0m\r\n', 'latin1')
      ),
    /You are no longer following Soul/
  );
  const lapStarted = await evaluate(`window.mudengine.startLoop('${SESSION}', 'Smoke loop')`);
  await waitFor(async () =>
    evaluate(
      `(() => { const text = document.querySelector('.navigation-card')?.innerText ?? ''; return /Smoke loop/.test(text) && ${lapGoing}.test(text); })()`
    )
  );
  check(
    lapStarted === null,
    'a lap is running for the escape to run on',
    JSON.stringify(lapStarted)
  );
  const chunksBefore = received.length;
  const bytesBefore = Buffer.concat(received).length;
  liveSockets[0]?.write(Buffer.from('\x1b[1;32m[HP=20/MA=50]:\x1b[0m\x1b[79D\x1b[K', 'latin1'));
  // The client acting on it: *something* goes out. Which command it was is the
  // check's business, and a wait for the right one would decide the answer.
  await sentSince(bytesBefore, (sent) => sent.length > 0);
  const escaped = Buffer.concat(received.slice(chunksBefore)).toString('latin1');

  /*
   * The room the move landed in -- **a different one**, which is the only
   * honest answer and the only one the client will accept.
   *
   * Reprinting the room the character is standing in was tried first and the
   * tracker refused it, correctly: a reprint of the current room is not the
   * answer to a move, and the server sends those unasked. The step stayed
   * outstanding and the *next* room block -- Hidden Hollow, four sections
   * later -- was read as its arrival, which filed `1/2140 n -> Hidden Hollow`
   * into the permanent discovery record in place of `climb cliff`. So the
   * fixture moves the character north into 1/2141, which the shipped realm
   * agrees is there, and then puts it back.
   */
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[1;36mNewhaven, Weapons Shop\x1b[0m\r\n' +
            '    Racks of blades along one wall.\r\n' +
            '\x1b[0;32mObvious exits: \x1b[1;33msouth\x1b[0m\r\n' +
            '\x1b[1;32m[HP=20/MA=50]:\x1b[0m\x1b[79D\x1b[K',
          'latin1'
        )
      ),
    /Newhaven, Weapons Shop/,
    { prompt: true }
  );
  // And back where every section after this one expects it, with the health
  // above the threshold again so the escape is this one bounded episode.
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[1;36mNewhaven, Village Entrance\x1b[0m\r\n' +
            '    A dusty path leads away from the gates.\r\n' +
            '\x1b[0;35mAlso here: Nathaniel.\x1b[0m\r\n' +
            '\x1b[0;32mObvious exits: \x1b[1;33mnorth\x1b[0;32m, \x1b[1;33msouth\x1b[0m\r\n' +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m\x1b[79D\x1b[K',
          'latin1'
        )
      ),
    /Also here: Nathaniel/,
    { prompt: true }
  );
  // The lap was only somewhere for the escape to run from: stopped before it
  // plans a leg, as every other section leaves the character.
  await evaluate(`(window.mudengine.stopMoving('${SESSION}'), true)`);
  await waitFor(async () =>
    evaluate(`!${lapGoing}.test(document.querySelector('.navigation-card')?.innerText ?? '')`)
  );

  /*
   * And it is answerable. "Why did the bot run?" has to be readable from the
   * trace -- a command in the sent log says *what* was sent and this says why.
   */
  const decisions = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.automation-card');
        if (!card) return '[]';
        const headings = [...card.querySelectorAll('.trace-heading')];
        const safety = headings.find((h) => ${copyRx('cards.automation.headings.safety')}.test(h.innerText));
        if (!safety) return '[]';
        return JSON.stringify([...safety.nextElementSibling.querySelectorAll('.row')].map((r) => ({
          action: r.querySelector('.trace-command')?.innerText ?? '',
          why: r.querySelector('.trace-reason')?.innerText ?? ''
        })));
      })()
    `)
  );
  // Which stage is empty, when the rows are: the card, its headings, or the
  // safety section itself. `[]` alone cannot say.
  const traceShape = await evaluate(`
    (() => {
      const card = document.querySelector('.automation-card');
      if (!card) return 'no automation card';
      const headings = [...card.querySelectorAll('.trace-heading')].map((h) => h.innerText.trim());
      return 'headings: ' + JSON.stringify(headings);
    })()
  `);
  check(
    decisions.some((entry) => /retreat/i.test(entry.action)),
    'and the trace says it was the client that decided to',
    `${JSON.stringify(decisions)} — ${traceShape}`
  );
  check(
    decisions.some((entry) => copyShape('session.safety.whyHealth', '\\d+%').test(entry.why)),
    'and why it decided to',
    `${JSON.stringify(decisions)} — ${traceShape}`
  );
  /*
   * And which way out, and how it knew. The reason reads
   * `health at 24% — n (printed)`: the direction it sent and the rung of
   * `Travel.wayOut` that answered. Both halves matter -- the direction
   * is the thing that moves the character, and the rung is what lets somebody
   * reading the console tell *retracing the way we came* from *taking the only
   * exit listed*.
   */
  const chosen = decisions.find((entry) => /retreat/i.test(entry.action))?.why ?? '';
  const wayOut = /—\s*([nsewud]|ne|nw|se|sw)\s*\((retrace|doubles-back|known|printed)\)/.exec(
    chosen
  );
  check(
    wayOut !== null,
    'and the trace names the exit it took and how it knew that exit',
    `${JSON.stringify(chosen)} — ${traceShape}`
  );
  if (wayOut !== null) {
    /*
     * The fixture's room prints `Obvious exits: north, south` and nothing else,
     * so any other direction is the client inventing one.
     */
    check(
      wayOut[1] === 'n' || wayOut[1] === 's',
      'and it is one of the two exits this room actually printed',
      wayOut[0]
    );
    /*
     * And the byte left the client, in the window the health was down. This is
     * the half the old `/\bflee\b/` check was standing in for: a decision
     * recorded and never sent is the same evening for the character as no
     * decision at all.
     */
    check(
      new RegExp(`(^|\r|\n)${wayOut[1]}\r\n`).test(escaped),
      'and the server got it, as a move rather than as a word',
      `${wayOut[1]} — ${JSON.stringify(escaped.slice(0, 120))}`
    );
  }
}

// ------------------------------- assert: what the fighting added up to
//
// The Combat Stats card, on the rail as shipped, now that this run has a
// real fight behind it — damage dealt, damage taken and a kill.
//
// Two things are asserted and only one of them is about words. **The second
// figure on a row is a column of its own**: `Damage dealt  133 avg 10.2` used
// to be one cell with the average appended inside it, so every average and
// share started at whatever x the figure before it happened to end at. A grid
// can only align what it is given as separate cells, and nothing about the text
// changes when that regresses — which is why this is geometry.
{
  check(
    await evaluate(`!!document.querySelector('.rail .stats-card')`),
    'the Combat Stats card is on the rail as shipped'
  );

  const readout = JSON.parse(
    await evaluate(`
      (() => {
        const list = document.querySelector('.stats-card .readout');
        if (!list) return JSON.stringify([]);
        return JSON.stringify([...list.children].map((cell) => {
          const box = cell.getBoundingClientRect();
          return {
            tag: cell.tagName,
            second: cell.classList.contains('second'),
            text: cell.innerText.trim(),
            left: Math.round(box.left),
            top: Math.round(box.top)
          };
        }));
      })()
    `)
  );
  check(readout.length > 0, 'and states the figures as a readout', String(readout.length));

  /*
   * One label column, one figure column, one second-figure column — and every
   * cell of a kind starting at one x. Three sets rather than one, because the
   * whole complaint was that the third *had* no column of its own.
   */
  const statsX = (kind) => [
    ...new Set(readout.filter((cell) => kind(cell)).map((cell) => cell.left))
  ];
  const labelX = statsX((c) => c.tag === 'DT');
  const valueX = statsX((c) => c.tag === 'DD' && !c.second);
  const secondX = statsX((c) => c.tag === 'DD' && c.second);
  check(labelX.length === 1, 'every label starts at one x', JSON.stringify(labelX));
  check(valueX.length === 1, 'and every figure starts at one x', JSON.stringify(valueX));
  check(
    secondX.length <= 1,
    'and every second figure starts at one x of its own',
    JSON.stringify(secondX)
  );
  /*
   * And it is a *third* column rather than more of the second: an average that
   * still began where its figure ended would satisfy the check above by
   * accident on a card whose figures happened to be the same width.
   */
  check(
    secondX.length === 0 || (valueX[0] !== undefined && secondX[0] > valueX[0]),
    'and after the figure it qualifies rather than inside it',
    JSON.stringify({ valueX, secondX })
  );
  /*
   * `dt { grid-column: 1 }` is what keeps a row with no second figure from
   * letting the next label auto-place into the empty third cell. Without it the
   * readout zig-zags, and the way that shows is two labels sharing a row.
   */
  const labelsPerRow = new Map();
  for (const cell of readout) {
    if (cell.tag !== 'DT') continue;
    labelsPerRow.set(cell.top, (labelsPerRow.get(cell.top) ?? 0) + 1);
  }
  check(
    [...labelsPerRow.values()].every((count) => count === 1),
    'and one label to a row, whether or not the row above carried two figures',
    JSON.stringify([...labelsPerRow.entries()])
  );

  /*
   * Every rate is a **figure**, not a dash.
   *
   * The regression this exists for (todo 01): the rates were read off a
   * rolling window of readings taken at most once a minute, and a reading
   * arriving inside that minute replaced the last one — so with one mark in
   * the array the anchor advanced with every block and the gap never reached
   * a minute. During a fight, where something is counted every few seconds,
   * `Exp. rate`, `Kill rate` and `Income rate` therefore read `—` for ever.
   * Every geometry check above passed for the whole time that was true, which
   * is why this one reads a row's *value*.
   *
   * Keyed on the row's own id rather than on an English label, and the
   * positive control is built in: with no scope the readout is replaced by an
   * empty state and these cells do not exist at all, so a missing cell fails
   * rather than passing as "no dash".
   */
  const rates = JSON.parse(
    await evaluate(`
      JSON.stringify(['exp-rate', 'kill-rate'].map((key) => {
        const cell = document.querySelector('.stats-card .readout dd[data-row="' + key + '"]');
        return [key, cell ? cell.innerText.trim() : null];
      }))
    `)
  );
  check(
    rates.length === 2 && rates.every(([, text]) => typeof text === 'string' && text !== '\u2014'),
    'every rate on the card is a figure once the scope has measured any time',
    JSON.stringify(rates)
  );

  /*
   * A row is drawn once the thing it counts has happened. This character has
   * dealt damage and taken it, and has cast nothing and backstabbed nothing —
   * so the accuracy table holds the kinds that happened and none of the rest.
   */
  const kinds = JSON.parse(
    await evaluate(`
      JSON.stringify(
        [...document.querySelectorAll('.stats-card .card-table tbody tr td:first-child')]
          .map((cell) => cell.innerText.trim())
      )
    `)
  );
  check(
    kinds.length > 0,
    'the accuracy table lists what has actually landed',
    JSON.stringify(kinds)
  );
  check(
    !kinds.includes(copy('cards.stats.kind.backstab')) &&
      !kinds.includes(copy('cards.stats.kind.cast')),
    'and draws no row for a kind this character has never used',
    JSON.stringify(kinds)
  );

  await evaluate(`
    (() => {
      const card = document.querySelector('.stats-card');
      if (card) card.scrollIntoView({ block: 'center' });
      return !!card;
    })()
  `);
  await painted();
  await capture('smoke-stats.png', 'the Combat Stats card, whose figures share three columns');
  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
}

// ------------------------------------------------ assert: the loop builder
//
// A loop drawn by clicking rooms on the map, planned by the same router a walk
// uses and saved as the fewest waypoints whose routes reproduce it. Opened
// here from the Map card's own action column — one of its three ways in, the
// palette and the toolbar being the others — and asserted on what the picture
// and the list say after each click, and then on the file the save writes.
//
// The second room is chosen from the realm data rather than "any room but
// here": the map joins rooms by exit, and a neighbour behind a door the
// character cannot force would plan a blocked leg and fail the client for
// being right about the door.

/*
 * Where the character is, and a neighbour joined to it by a plain exit —
 * off the same realm data the map is drawn from, through the preload.
 */
const joinedRooms = async () =>
  JSON.parse(
    await evaluate(`
      (async () => {
        const character = await window.mudengine.getCharacter('${SESSION}');
        const here = character.room;
        if (here.map === null || here.number === null) return JSON.stringify(null);
        const map = await window.mudengine.localMap('${SESSION}', here.map, here.number, { window: { minX: -2, maxX: 2, minY: -2, maxY: 2 }, held: null });
        const centre = map.cells.find((cell) => cell.id === map.centre);
        if (!centre) return JSON.stringify(null);
        const step = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0], ne: [1, -1], nw: [-1, -1], se: [1, 1], sw: [-1, 1] };
        for (const direction of centre.exits) {
          const move = step[direction];
          if (!move) continue;
          if (centre.blocked && centre.blocked[direction]) continue;
          const next = map.cells.find(
            (cell) => cell.gx === centre.gx + move[0] && cell.gy === centre.gy + move[1]
          );
          if (next) return JSON.stringify({ here: centre.id, next: next.id });
        }
        return JSON.stringify(null);
      })()
    `)
  );

// ─── The Map card finds a room without a start ───────────────────────────────
//
// One field (user, 2026-12-06): a room's number typed and picked moves the map
// to it and plans nothing; the route is a press on the room found, from the
// character's room, and Center on my room lets all of it go.
{
  const finder = () =>
    evaluate(`
      (() => {
        const card = document.querySelector('.map-card');
        if (!card) return null;
        const found = card.querySelector('.map-found');
        return {
          fields: card.querySelectorAll('.map-finder-fields input').length,
          rows: card.querySelectorAll('.room-field-matches li button').length,
          reads: card.querySelector('.room-field-reads')?.innerText.trim() ?? null,
          found: found ? found.getAttribute('data-room') : null,
          fromHere: card.querySelector('.map-found [data-route="here"]')?.getAttribute('aria-pressed') ?? null,
          pager: card.querySelectorAll('.map-legs').length,
          notes: card.querySelectorAll('.map-finder-note').length
        };
      })()
    `);
  const press = (selector) => clickOn(`.map-card ${selector}`);
  const rooms = await joinedRooms();
  check(rooms !== null, 'the Map card has a neighbouring room to find', JSON.stringify(rooms));
  if (rooms !== null) {
    check(await press('[data-action="find"]'), 'the Map card has a find glyph');
    let state = await readUntil(finder, (state) => state !== null && state.fields === 1);
    check(
      state !== null && state.fields === 1,
      'which opens one field, with no start to fill in',
      JSON.stringify(state)
    );
    await evaluate(`
      (() => {
        const input = document.querySelector('.map-card .map-finder-fields input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, ${JSON.stringify(rooms.next)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    state = await readUntil(finder, (state) => state !== null && state.rows === 1);
    check(
      state !== null &&
        state.rows === 1 &&
        state.reads !== null &&
        state.reads.includes(rooms.next),
      'a map and room number typed in it is that room alone, and the field says it read a number',
      JSON.stringify(state)
    );
    await capture('smoke-map-find.png', 'the Map card finding a room by its number');
    await press('.room-field-matches li button');
    state = await readUntil(finder, (state) => state !== null && state.found === rooms.next);
    check(
      state !== null && state.found === rooms.next && state.fields === 0 && state.notes === 0,
      'picking it puts the room found in the field’s place, and nothing is being planned',
      JSON.stringify(state)
    );
    const held = await waitFor(() => evaluate(`!!document.querySelector('.map-card .map-held')`));
    check(held, 'and the map is held on it, said by the badge');
    // The hold above is the control: the pick was taken, and no plan came with it.
    state = await finder();
    check(
      state !== null && state.pager === 0 && state.notes === 0 && state.fromHere === 'false',
      'with no route planned, since none was asked for',
      JSON.stringify(state)
    );
    await capture('smoke-map-found.png', 'the room found, with its route presses');
    check(
      await press('.map-found [data-route="here"]'),
      'the room found offers a route from my room'
    );
    state = await readUntil(finder, (state) => state !== null && state.pager === 1);
    check(
      state !== null && state.pager === 1 && state.fromHere === 'true',
      'and that press plans the route and pages it',
      JSON.stringify(state)
    );
    await press('[data-action="find"]');
    state = await readUntil(
      finder,
      (state) => state !== null && state.fields === 1 && state.found === null
    );
    check(
      state !== null && state.fields === 1 && state.found === null && state.pager === 0,
      'the find glyph pressed once more lets the room go and opens the field again',
      JSON.stringify(state)
    );
    check(await press('[data-action="locate"]'), 'Center on my room is in the action column');
    state = await readUntil(finder, (state) => state !== null && state.fields === 0);
    check(
      state !== null && state.found === null && state.pager === 0 && state.fields === 0,
      'and it folds the field, with no room found and no route left',
      JSON.stringify(state)
    );
  }
}

{
  const builder = () =>
    evaluate(`
      (() => {
        const card = document.querySelector('.loop-builder-card');
        if (!card) return null;
        const plan = card.querySelector('.map-plan');
        const save = card.querySelector('.builder-foot .primary');
        return {
          floating: !!card.closest('.float'),
          // The legend comes with the window, so a map drawn without one is a
          // picture with a private vocabulary. (No backticks: template literal.)
          legend: card.querySelectorAll('.map-box > .map-legend').length,
          rooms: plan ? plan.querySelectorAll('.map-room').length : 0,
          start: plan ? plan.querySelectorAll('.builder-pin[data-first]').length : 0,
          picks: plan ? plan.querySelectorAll('.builder-pin:not([data-first])').length : 0,
          legs: plan ? plan.querySelectorAll('.builder-way line').length : 0,
          waypoints: card.querySelectorAll('.builder-waypoints > li').length,
          selected: card.querySelectorAll('.builder-waypoints > li[data-selected]').length,
          // The map's lanes, not the legend's key for them.
          home: plan
            ? plan.querySelectorAll('.builder-way:not(.key) [data-home] line').length
            : 0,
          ringed: plan ? plan.querySelectorAll('.builder-pin[data-closed]').length : 0,
          closing: card.querySelector('.builder-closing')?.getAttribute('data-shape') ?? null,
          panel: card.querySelector('.builder-stop-panel')?.getAttribute('aria-label') ?? null,
          closeOffered: !!card.querySelector('.builder-stop-panel [data-act="close"]'),
          badges: card.querySelectorAll('.builder-flag-badges > [data-flag]').length,
          save: save ? save.innerText.trim() : null,
          saveEnabled: !!save && !save.disabled,
          status: card.querySelector('.builder-status')?.innerText.trim() ?? null
        };
      })()
    `);
  const clickRoom = (id) =>
    evaluate(`
      (() => {
        const room = document.querySelector(
          '.loop-builder-card .map-room[data-room=' + ${JSON.stringify(JSON.stringify(id))} + ']'
        );
        if (!room) return false;
        room.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return true;
      })()
    `);
  // By the dictionary key its title is under: the words are the dictionary's.
  const tool = (key) =>
    evaluate(`
      (() => {
        const button = [...document.querySelectorAll('.loop-builder-card .builder-tools button')]
          .find((b) => b.getAttribute('title') === ${JSON.stringify(copy(key))});
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()
    `);

  const opened = await evaluate(`
    (() => {
      const action = document.querySelector('.map-card [data-action="build"]');
      if (!action) return false;
      action.click();
      return true;
    })()
  `);
  check(opened, 'the Map card offers to build a loop from its action column');
  // The map drawn in it, not merely the card mounted: the float appears first
  // and the realm around the character arrives with the next push, and the
  // second check below is of that.
  let state = await readUntil(
    builder,
    (state) => state !== null && state.floating && state.rooms > 0
  );
  check(
    state !== null && state.floating,
    'and the builder comes out as a float over the console',
    JSON.stringify(state)
  );
  check(
    state !== null && state.rooms > 0 && state.start === 0 && state.waypoints === 0,
    'drawn around the character with nothing picked',
    JSON.stringify(state)
  );
  check(
    state !== null && state.legend === 1,
    'with the legend the window brings, keyed for the builder’s own marks',
    JSON.stringify(state)
  );
  check(
    state !== null && state.save !== null && !state.saveEnabled,
    'and nothing to save yet',
    JSON.stringify(state)
  );

  /*
   * And the picture in it is the picture everywhere else: a pointer at rest on
   * a room opens the realm's answer about that room.
   *
   * The report that produced the parity pass (2026-09-14). The builder's map
   * was the one map in the client that stayed mute under the pointer, and a
   * lair is the whole reason a room is worth putting in a lap. A real mouse
   * move, not a synthetic event: the dwell hangs off the pointer entering the
   * room, and React synthesises `onPointerEnter` from `pointerover`.
   *
   * The **same** panel the Map card opens, button and all: what the builder
   * decides is what a click means, and nothing else. It was shipped with no
   * button for a day and that was two panels wearing one name -- asserted here
   * so the next surface to draw a map cannot quietly grow a third.
   */
  // The card can still be arriving, so the room is measured once it has come
  // to rest.
  check(await cardArrived('.loop-builder-card'), 'the builder’s card comes to rest');
  const restOn = JSON.parse(
    await evaluate(`
      JSON.stringify((() => {
        const view = document.querySelector('.loop-builder-card .map-view');
        if (view === null) return null;
        const box = view.getBoundingClientRect();
        // A room the window is actually showing: the SVG clips at its box but
        // the rooms outside it still have boxes, and a pointer sent to one of
        // those would be a pointer sent nowhere.
        const room = [...document.querySelectorAll('.loop-builder-card .map-room')].find((node) => {
          const at = node.getBoundingClientRect();
          return at.left >= box.left && at.right <= box.right &&
                 at.top >= box.top && at.bottom <= box.bottom;
        });
        if (room === undefined) return null;
        const at = room.getBoundingClientRect();
        return {
          id: room.getAttribute('data-room'),
          x: at.left + at.width / 2,
          y: at.top + at.height / 2
        };
      })())
    `)
  );
  check(
    restOn !== null,
    'the builder’s map draws a room the window is showing',
    JSON.stringify(restOn)
  );
  await cdp('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: restOn.x,
    y: restOn.y,
    buttons: 0,
    pointerType: 'mouse'
  });
  await peekAnswered();
  const builderPeek = JSON.parse(
    await evaluate(`
      JSON.stringify((() => {
        const panel = document.querySelector('.room-peek');
        if (panel === null) return null;
        return {
          badge: panel.querySelector('.popover-head h2')?.innerText ?? '',
          heading: panel.querySelector('.peek-name')?.innerText ?? '',
          exits: panel.querySelectorAll('[data-peek="exits"]').length,
          actions: panel.querySelectorAll('.peek-actions button').length,
          walk: panel.querySelector('.peek-actions button.primary')?.innerText ?? ''
        };
      })())
    `)
  );
  check(
    builderPeek !== null &&
      copyWhole('cards.roomPeek.where', { room: restOn.id }).test(builderPeek.badge.trim()),
    'a pointer resting on a room of the builder’s map opens the realm’s answer about it',
    JSON.stringify(builderPeek)
  );
  check(
    builderPeek !== null && builderPeek.heading.length > 0 && builderPeek.exits === 1,
    'and states its name and the ways out of it, as it does on the Map card',
    JSON.stringify(builderPeek)
  );
  check(
    builderPeek !== null &&
      builderPeek.actions === 3 &&
      copyRx('cards.roomPeek.walkToButton').test(builderPeek.walk),
    'and carries the same one action the Map card’s panel carries',
    JSON.stringify(builderPeek)
  );
  /*
   * And nothing else opens on the same rest. The room's `<title>` said *Route
   * to {name}* -- a browser tooltip making a claim no click on any map makes
   * now, drawn over the panel that answers the same question properly.
   */
  check(
    (await evaluate(`document.querySelectorAll('.loop-builder-card .map-room > title').length`)) ===
      0,
    'and no second, smaller answer opens over it',
    'a room still carries a <title>'
  );
  // Off the room again, so nothing below reads a panel this check left
  // standing. Hovered, not settled, so the linger is what puts it away.
  await cdp('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: 4,
    y: 4,
    buttons: 0,
    pointerType: 'mouse'
  });
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.room-peek')`)));
  check(
    !(await evaluate(`!!document.querySelector('.room-peek')`)),
    'and it goes when the pointer leaves, because nothing settled it'
  );

  const rooms = await joinedRooms();
  check(
    rooms !== null,
    'the character stands somewhere with a plainly joined neighbour to route to',
    JSON.stringify(rooms)
  );

  // The first click is the start.
  check(await clickRoom(rooms.here), 'the room the character stands in can be clicked');
  state = await readUntil(
    builder,
    (state) => state !== null && state.start === 1 && state.waypoints === 1
  );
  check(
    state !== null && state.start === 1 && state.waypoints === 1,
    'the first room clicked is the start, ringed, and the list names it',
    JSON.stringify(state)
  );
  check(state !== null && !state.saveEnabled, 'and a start alone saves nothing');

  // The next click routes there: the way is drawn and both rooms are listed.
  check(await clickRoom(rooms.next), 'a neighbouring room can be clicked');
  state = await readUntil(
    builder,
    (state) =>
      state !== null &&
      state.start === 1 &&
      state.picks >= 1 &&
      state.legs > 0 &&
      state.waypoints === 2
  );
  check(
    state !== null &&
      state.start === 1 &&
      state.picks >= 1 &&
      state.legs > 0 &&
      state.waypoints === 2,
    'the next room is routed to: a pick ring, the way drawn along the corridor, two waypoints',
    JSON.stringify(state)
  );
  check(
    state !== null && state.save === copy('cards.builder.saveLoop') && state.saveEnabled,
    'two stops save as a loop, the switch’s default',
    JSON.stringify(state)
  );
  // The shape is the switch's, never a click on the start (Ray, 2026-12-22).
  const shapeTo = (shape) =>
    evaluate(`
      (() => {
        const button = document.querySelector(
          '.loop-builder-card .builder-tools [data-shape=${JSON.stringify(shape)}]'
        );
        if (!button) return false;
        button.click();
        return true;
      })()
    `);
  check(await shapeTo('bounce'), 'the builder offers There and Back on its switch');
  state = await readUntil(
    builder,
    (state) => state !== null && state.save === copy('cards.builder.saveRoute') && state.saveEnabled
  );
  check(
    state !== null && state.save === copy('cards.builder.saveRoute') && state.saveEnabled,
    'and switched to it, the same two stops save as a route',
    JSON.stringify(state)
  );
  check(await shapeTo('loop'), 'and Loop switches it back');
  state = await readUntil(
    builder,
    (state) => state !== null && state.save === copy('cards.builder.saveLoop')
  );
  check(
    state !== null && state.save === copy('cards.builder.saveLoop'),
    'to a loop again',
    JSON.stringify(state)
  );

  // Undo takes the pick back; redo brings it back.
  check(await tool('cards.builder.undo'), 'undo is offered once there is something to undo');
  state = await readUntil(
    builder,
    (state) => state !== null && state.waypoints === 1 && state.picks === 0
  );
  check(
    state !== null && state.waypoints === 1 && state.picks === 0,
    'undo takes the last pick back',
    JSON.stringify(state)
  );
  check(await tool('cards.builder.redo'), 'and redo is offered after it');
  state = await readUntil(builder, (state) => state !== null && state.waypoints === 2);
  check(
    state !== null && state.waypoints === 2,
    'redo brings the pick back',
    JSON.stringify(state)
  );

  // Start over keeps the start and nothing else, as a step undo can take back.
  check(
    await tool('cards.builder.startOver'),
    'start over is offered once there is a way to take back'
  );
  state = await readUntil(
    builder,
    (state) => state !== null && state.waypoints === 1 && state.start === 1 && state.picks === 0
  );
  check(
    state !== null && state.waypoints === 1 && state.start === 1 && state.picks === 0,
    'start over leaves the start room picked and nothing else',
    JSON.stringify(state)
  );
  check(await tool('cards.builder.undo'), 'and it is one step of history');
  state = await readUntil(builder, (state) => state !== null && state.waypoints === 2);
  check(state !== null && state.waypoints === 2, 'undo puts the way back', JSON.stringify(state));

  /*
   * Ray's clicks (2026-12-22): room, room, then back to the beginning. On
   * There and Back, a click on the start closes the loop: the switch goes to
   * Loop, the way home is drawn as its own lane, the start's pin is ringed,
   * the list's last row says the lap goes round, and the start's panel opens
   * over the map saying so. No stop is added.
   */
  // A stop's panel by its place: the label's words up to the room's name.
  const panelOf = (state, place) =>
    state !== null &&
    state.panel !== null &&
    state.panel.startsWith(copy('cards.builder.panel.label', { place, room: '' }).trim());
  check(await shapeTo('bounce'), 'There and Back is set before the start is clicked again');
  await readUntil(
    builder,
    (state) => state !== null && state.save === copy('cards.builder.saveRoute')
  );
  check(await clickRoom(rooms.here), 'the start is still on the picture and can be clicked again');
  state = await readUntil(
    builder,
    (state) =>
      state !== null &&
      state.save === copy('cards.builder.saveLoop') &&
      state.home > 0 &&
      panelOf(state, 1)
  );
  check(
    state !== null &&
      state.waypoints === 2 &&
      state.save === copy('cards.builder.saveLoop') &&
      state.saveEnabled &&
      state.home > 0 &&
      state.ringed === 1 &&
      state.closing === 'loop' &&
      panelOf(state, 1) &&
      !state.closeOffered &&
      state.status === copy('cards.builder.closedLoop'),
    'clicking the start again closes the loop: Loop on, the way home drawn, the pin ringed, the panel open, no stop added',
    JSON.stringify(state)
  );

  // The start's options from its panel on the map: a stash point that rests to full.
  const tileIn = (scope, flag) =>
    evaluate(`
      (() => {
        const tile = document.querySelector('.loop-builder-card ${scope} [data-flag="${flag}"]');
        if (!tile) return false;
        tile.click();
        return true;
      })()
    `);
  check(await tileIn('.builder-stop-panel', 'stash'), 'the stop panel carries Stash point');
  check(await tileIn('.builder-stop-panel', 'restFull'), 'and Rest to full here');
  check(
    await waitFor(() =>
      evaluate(
        `document.querySelectorAll('.loop-builder-card .builder-stop-panel .builder-flag[aria-pressed="true"]').length === 2`
      )
    ),
    'and both turn on, each saying On'
  );

  // Another stop's pin opens its panel, with no close on it, and its row opens in the list.
  check(await clickRoom(rooms.next), 'the second stop can be clicked on the map');
  state = await readUntil(builder, (state) => panelOf(state, 2));
  check(
    panelOf(state, 2) &&
      state.waypoints === 2 &&
      !state.closeOffered &&
      state.selected === 1 &&
      state.badges === 2,
    'a later stop opens its own panel, offers no close, and stop 1 shows its two options as icons',
    JSON.stringify(state)
  );

  // A stop's option tiles in the list: the second stop made a stash point (issue 11).
  check(
    await tileIn('.builder-waypoints > li[data-selected] .builder-flags', 'stash'),
    'the open stop carries its option tiles'
  );
  check(
    await waitFor(() =>
      evaluate(
        `document.querySelectorAll('.loop-builder-card .builder-flags [data-flag="stash"][aria-pressed="true"]').length === 1`
      )
    ),
    'and the stash point tile turns on for that stop'
  );

  // Save it to the character, under a name typed into the field.
  const NAME = 'Smoke builder loop';
  await evaluate(`
    (() => {
      const el = document.querySelector('.loop-builder-card .builder-foot input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, ${JSON.stringify(NAME)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await valued('.loop-builder-card .builder-foot input', NAME);
  await evaluate(
    `(document.querySelector('.loop-builder-card .builder-foot .primary').click(), true)`
  );
  state = await readUntil(
    builder,
    (state) =>
      state !== null && state.status !== null && copyRx('cards.builder.saved').test(state.status)
  );
  check(
    state !== null && state.status !== null && copyRx('cards.builder.saved').test(state.status),
    'saving says so on the card',
    JSON.stringify(state)
  );
  const built = path.join(PROFILES_DIR, 'smoke', 'loops', 'smoke-builder-loop.yaml');
  check(fs.existsSync(built), 'and the loop is on disk in the character’s own directory', built);
  const builtBody = fs.existsSync(built) ? fs.readFileSync(built, 'utf8') : '';
  check(
    builtBody.includes(NAME) && (builtBody.match(/\d+\/\d+/g) ?? []).length >= 2,
    'naming every stop with its coordinates behind it',
    builtBody
  );
  const listed = await evaluate(
    `window.mudengine.listLoops('${SESSION}').then((loops) => JSON.stringify(loops.map((l) => l.name)))`
  );
  check(
    JSON.parse(listed).includes(NAME),
    'and the character’s own loop list has it without a restart',
    listed
  );
  check(
    (builtBody.match(/stash: true/g) ?? []).length === 2,
    'and the file states both stops made stash points',
    builtBody
  );
  check(/rest: full/.test(builtBody), 'and the start resting to full', builtBody);
  check(!/bounce/.test(builtBody), 'and saved as a loop that goes round', builtBody);
  const offered = await evaluate(
    `window.mudengine.editableLoops('${SESSION}').then((loops) => JSON.stringify(loops.filter((l) => l.scope === 'profile').map((l) => l.loop.name)))`
  );
  check(
    JSON.parse(offered).includes(NAME),
    'and the builder offers it to open again as the character’s own',
    offered
  );
  await capture('smoke-builder.png', 'the loop builder, a two-room loop drawn and saved');

  // Put the card away, and the file with it, so nothing later sits under a
  // float or counts a loop this section wrote.
  await evaluate(
    `(document.querySelector('.loop-builder-card [data-action="close"]')?.click(), true)`
  );
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.loop-builder-card')`)));
  check(
    !(await evaluate(`!!document.querySelector('.loop-builder-card')`)),
    'the builder closes from its own action column'
  );
  fs.rmSync(built, { force: true });
  // The client having noticed the file go, rather than a guess at how long its
  // watcher takes: the next section counts what a character has, and a loop
  // this one wrote and deleted would be counted in it.
  await readUntil(
    () => evaluate(`window.mudengine.listLoops('${SESSION}')`),
    (loops) => Array.isArray(loops) && !loops.some((loop) => loop?.name === NAME)
  );
}
