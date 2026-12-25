/**
 * Desktop smoke, railCards: the optional rail cards.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import fs from 'node:fs';
import { copyOf as copy, isCopy, sentence } from '../../src/main/app/copyMatch.ts';
import { escapeRegExp } from '../../src/shared/regex.ts';
import { askLine } from '../../src/shared/asking.ts';
import { cardWindowName } from '../../src/shared/cardWindow.ts';
import {
  CASE_BLIND,
  SESSION,
  SNAP_DISTANCE,
  TALK_PICKER,
  capture,
  cdp,
  check,
  chosenBecomes,
  closeRoutePanel,
  copyRx,
  dropdown,
  evaluate,
  fightVolley,
  focusPath,
  gone,
  hostSays,
  liveSockets,
  log,
  luminanceOf,
  painted,
  paletteReady,
  readUntil,
  received,
  sentSince,
  shown,
  sleep,
  stable,
  valued,
  waitFor,
  wheelAt
} from './harness.mjs';

// ------------------------------------------- assert: the optional rail cards
//
// The rail ships as festus keeps it (todo 19): Map, Vitals, Combat, Combat
// Stats, Navigation and Talk, the party floating, the rest put away and
// brought back from the palette or the rail head. What belongs on a rail is
// one player's business, so the choice is remembered per character. The
// cards the checks below read that ship put away are put on the rail here.
{
  // By the card's id and the key its title is under; the words typed are
  // the palette's own, so the row is found by `data-command` alone.
  const openCard = async (id, titleKey) => {
    const label = copy('palette.layout.showCardLabel', { cardName: copy(titleKey) });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'k',
      code: 'KeyK',
      windowsVirtualKeyCode: 75,
      modifiers: 2
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'k',
      code: 'KeyK',
      windowsVirtualKeyCode: 75,
      modifiers: 2
    });
    await paletteReady();
    /*
     * Typed, not browsed. The palette opens on what internal.yaml pins, and the card toggles are deliberately not
     * pinned -- typing is how a person reaches them, so it is how the
     * harness does.
     */
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(label)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    // The row listed, waited for — and the click left outside the wait, which a
    // probe that clicks fires once per poll instead of once.
    await waitFor(async () =>
      evaluate(`
        document.querySelector('.palette li[data-command=${JSON.stringify(`card:${id}`)}]') !== null
      `)
    );
    const found = await evaluate(`
      (() => {
        const row = document.querySelector('.palette li[data-command=${JSON.stringify(`card:${id}`)}]');
        if (row) row.click();
        return !!row;
      })()
    `);
    /*
     * A missed row must not leave the palette open.
     *
     * Ctrl+K *toggles*, so an `openCard` that finds nothing leaves it up — and
     * the next call's Ctrl+K closes it again, finds nothing either, and every
     * `openCard` after that is inverted. One wrong label read as eleven
     * failures, none of them where the fault was. Closing here means a missed
     * row costs exactly the check it was for.
     */
    if (!found) {
      await cdp('Input.dispatchKeyEvent', {
        type: 'keyDown',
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
    }
    // Either way the palette is gone: chosen, it ran and closed; not chosen,
    // Escape put it away. A palette left standing starves the next gesture.
    await gone('.palette');
    return found;
  };

  check(
    await evaluate(`!!document.querySelector('.rail .conversation-card')`),
    'Talk is on the rail as shipped'
  );
  const shippedRail = JSON.parse(
    await evaluate(`JSON.stringify(
      [...document.querySelectorAll('.rail [data-rail-card]')].map((cell) => cell.dataset.railCard)
    )`)
  );
  check(
    ['map', 'vitals', 'combat', 'stats'].every((id) => shippedRail.includes(id)) &&
      ['self', 'room', 'notifications', 'realm', 'players', 'reference'].every(
        (id) => !shippedRail.includes(id)
      ),
    "and the rest of festus's rail with it, the other cards put away",
    JSON.stringify(shippedRail)
  );
  for (const [id, titleKey] of [
    ['room', 'cards.room.title'],
    ['self', 'cards.self.title'],
    ['notifications', 'cards.alerts.title'],
    ['realm', 'cards.realm.title'],
    ['players', 'cards.players.title']
  ]) {
    check(await openCard(id, titleKey), `the palette puts the put-away ${id} card on the rail`);
  }

  const said = (
    await evaluate(
      `document.querySelector('.conversation-log')?.innerText.replace(/\\s+/g, ' ') ?? ''`
    )
  ).trim();
  check(
    /anyone selling a rope/.test(said),
    'the conversation feed holds what was said, off the block stream',
    said.slice(0, 90)
  );
  check(/meet me at the docks/.test(said), 'across every channel, not just one', said.slice(0, 90));

  /*
   * The action strip overlays each card's right edge, so the heading and the
   * body end where it begins. The Talk card padded its own body and its lines
   * ran under the strip (Ray, 2026-12-15). Measured on every card drawn, on
   * the rail, docked or floating; the Talk card being among them is the
   * positive control.
   */
  const underStrip = JSON.parse(
    await evaluate(`JSON.stringify(
      [...document.querySelectorAll('.card')].flatMap((card) => {
        const side = card.querySelector(':scope > .card-side');
        if (!side || side.childElementCount === 0 || side.getClientRects().length === 0) return [];
        const edge = side.getBoundingClientRect().left;
        return [...card.querySelectorAll(':scope > header, :scope > .body')].map((part) => ({
          card: card.className,
          part: part.tagName === 'HEADER' ? 'header' : 'body',
          // The content box, where the text is drawn.
          over: Math.round(
            part.getBoundingClientRect().right - parseFloat(getComputedStyle(part).paddingRight) - edge
          )
        }));
      })
    )`)
  );
  check(
    underStrip.some((row) => row.card.includes('conversation-card') && row.part === 'body'),
    'the Talk card is among the cards measured against their action strip',
    JSON.stringify(underStrip.map((row) => row.card))
  );
  const overlaps = underStrip.filter((row) => row.over > 0);
  check(
    overlaps.length === 0,
    "no card's heading or body runs under its action strip",
    JSON.stringify(overlaps)
  );

  /*
   * The channels are the heading's **toggles** (todo 06), not its faces. A
   * face means exactly one is showing, so watching gossip *and* the gang meant
   * watching everything and *these two and not the rest* could not be said at
   * all. On is drawn and off is not, and there is no All over them (user,
   * 2026-11-03): no toggle is ever disabled by another.
   */
  const toggle = (word) => `
    (() => {
      const crumb = document.querySelector('.conversation-card .crumbs .crumb[data-filter="${word}"]');
      if (!crumb || crumb.disabled) return false;
      crumb.click();
      return true;
    })()
  `;
  const feed = () => evaluate(`document.querySelector('.conversation-log')?.innerText ?? ''`);
  check(
    (await evaluate(
      `document.querySelector('.conversation-card .crumbs')?.getAttribute('role')`
    )) === 'group',
    'the channel row is a group of toggles, not a tablist'
  );
  // The gossip toggle is the positive control: the row is drawn, so a missing
  // All and an enabled row are read off a row that is there.
  const row = JSON.parse(
    await evaluate(`JSON.stringify(
      [...document.querySelectorAll('.conversation-card .crumbs .crumb')].map((crumb) => ({
        id: crumb.dataset.filter,
        on: crumb.getAttribute('aria-pressed'),
        disabled: crumb.disabled
      }))
    )`)
  );
  check(
    row.some((crumb) => crumb.id === 'gossip' && crumb.on === 'true') &&
      !row.some((crumb) => crumb.id === 'talk'),
    'every channel that has spoken is on, and there is no All toggle',
    JSON.stringify(row)
  );
  check(
    row.length > 0 && row.every((crumb) => crumb.disabled === false),
    'with Mentions off, no toggle is disabled',
    JSON.stringify(row)
  );
  check(await evaluate(toggle('telepath')), 'a channel that has spoken earns a toggle');
  const muted = await readUntil(
    feed,
    (text) => !/meet me at the docks/.test(text) && /anyone selling a rope/.test(text)
  );
  check(
    !/meet me at the docks/.test(muted) && /anyone selling a rope/.test(muted),
    'turning one off takes that channel alone off the feed, and gossip stays',
    muted.slice(0, 120)
  );
  /*
   * Who arrived and who went, on a toggle of their own. These three are
   * `presence` blocks and stay that way -- the roster is maintained off the
   * same sentences -- so the card carries them by asking its own question
   * (`isTalkBlock`) rather than by re-domaining a fact to suit one reader.
   */
  check(await evaluate(toggle('realm')), 'the comings and goings earned a toggle too');
  const withoutRealm = await readUntil(
    feed,
    (text) => !/just entered/.test(text) && /anyone selling a rope/.test(text)
  );
  check(
    !/just entered/.test(withoutRealm) &&
      !/meet me at the docks/.test(withoutRealm) &&
      /anyone selling a rope/.test(withoutRealm),
    'and two off at once is two off, which a face could never say',
    withoutRealm.slice(0, 160)
  );
  // Left as the rest of this run expects to find it, and proved on the way.
  check(await evaluate(toggle('telepath')), 'telepath goes back on');
  check(await evaluate(toggle('realm')), 'and so does realm');
  const restored = await readUntil(
    feed,
    (text) => /just entered/.test(text) && /meet me at the docks/.test(text)
  );
  check(
    /just entered/.test(restored) && /meet me at the docks/.test(restored),
    'turning them back on draws both again'
  );

  // The find row is put away until the search glyph in the action column
  // asks for it — the row it used to hold now shows conversation.
  check(
    !(await evaluate(`!!document.querySelector('.conversation-card .table-find')`)),
    'the find row is put away until asked for'
  );
  await evaluate(`document.querySelector('.conversation-card [data-action="find"]')?.click()`);
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.conversation-card .table-find')`)
  );
  check(
    await evaluate(`!!document.querySelector('.conversation-card .table-find')`),
    'and the search glyph brings it out'
  );
  await evaluate(`document.querySelector('.conversation-card [data-action="find"]')?.click()`);
  await gone('.conversation-card .table-find');

  /*
   * Saying something back.
   *
   * The realm's own vocabulary, sent verbatim down the path a keystroke takes:
   * so the tracker sees the command, a walk stands down, the capture records it
   * and a password would be redacted. A second route to the socket would be a
   * second copy of all of that.
   */
  check(
    await evaluate(`!!document.querySelector('.conversation-say input')`),
    'the Talk card has somewhere to reply from'
  );

  // The filters and the reply box must not scroll away with the backlog: they
  // are reached for exactly when a feed is too busy to read.
  check(
    (await evaluate(`
      (() => {
        const body = document.querySelector('.conversation-card .body');
        const log = document.querySelector('.conversation-log');
        if (!body || !log) return 'missing';
        return getComputedStyle(body).overflowY === 'hidden' &&
          getComputedStyle(log).overflowY === 'auto'
          ? 'log'
          : getComputedStyle(body).overflowY + '/' + getComputedStyle(log).overflowY;
      })()
    `)) === 'log',
    'and it is the backlog that scrolls, not the card'
  );

  /*
   * Following the newest line, and letting go of it while somebody reads back.
   *
   * The two halves of one rule. A feed that yanks itself back down mid-sentence
   * answers the question somebody asked of the backlog by taking it away; a
   * feed that stops following for good leaves the card frozen on a conversation
   * from five minutes ago, which is the failure it exists to prevent. So the
   * hold is a hold and it expires, `view.talkFollowResumeMs` after the last
   * scroll.
   *
   * Only the real window can answer either: both are the box's own scroll
   * geometry against content the browser laid out, and neither figure exists
   * anywhere a unit test can reach.
   */
  {
    const geometry = `
      (() => {
        const log = document.querySelector('.conversation-log');
        if (!log) return null;
        return {
          top: Math.round(log.scrollTop),
          client: log.clientHeight,
          // One pixel of slack, as the card itself allows: these are
          // fractional on a display whose device pixel ratio is not whole.
          edge: log.scrollHeight - log.scrollTop - log.clientHeight <= 1,
          over: log.scrollHeight > log.clientHeight + 1,
          height: log.scrollHeight
        };
      })()
    `;

    // A backlog longer than the box, or there is no scrolling to hold and
    // every assertion below would pass by saying nothing.
    await evaluate(`(window.mudengine.input('${SESSION}', 'gos burst\\r'), true)`);
    await waitFor(async () => (await evaluate(geometry))?.over === true, 200);
    const filled = await evaluate(geometry);
    check(filled?.over === true, 'the conversation feed outgrows its box', JSON.stringify(filled));
    check(filled?.edge === true, 'and follows the newest line as it arrives');

    /*
     * And a box made shorter while it follows goes on following: the box's
     * size is not the reader (`mudengine-ui`, *The feed follows the newest
     * line*). Shortened with the card's own corner grip, as a player does it;
     * the shrink is observed before the edge is read, and the line before the
     * edge is asserted again.
     */
    const talkGrip = JSON.parse(
      await evaluate(`
        (() => {
          const el = document.querySelector('.rail-cell:has(> .conversation-card) > .resize-frame > .resize-handle[data-edge="se"]');
          if (!el) return 'null';
          const b = el.getBoundingClientRect();
          return JSON.stringify({ x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) });
        })()
      `)
    );
    check(talkGrip !== null, 'the Talk card has a corner grip to shorten it by');
    if (talkGrip !== null) {
      const press = { x: talkGrip.x, y: talkGrip.y, button: 'left', pointerType: 'mouse' };
      await cdp('Input.dispatchMouseEvent', {
        ...press,
        type: 'mousePressed',
        buttons: 1,
        clickCount: 1
      });
      for (let step = 1; step <= 6; step += 1) {
        await cdp('Input.dispatchMouseEvent', {
          ...press,
          type: 'mouseMoved',
          y: talkGrip.y - step * 10,
          buttons: 1
        });
        await sleep(25);
      }
      await cdp('Input.dispatchMouseEvent', {
        ...press,
        type: 'mouseReleased',
        y: talkGrip.y - 60,
        buttons: 0,
        clickCount: 1
      });
      const shorter = await readUntil(
        () => evaluate(geometry),
        (now) => now !== null && now.client < (filled?.client ?? 0) - 20
      );
      check(
        shorter !== null && shorter.client < (filled?.client ?? 0) - 20,
        'dragging the grip up makes the Talk feed shorter',
        `${filled?.client} -> ${shorter?.client}`
      );
      const kept = await readUntil(
        () => evaluate(geometry),
        (now) => now?.edge === true
      );
      check(
        kept?.edge === true,
        'and stays on the newest line without waiting for one',
        JSON.stringify(kept)
      );
      const before = await evaluate(geometry);
      await evaluate(`(window.mudengine.input('${SESSION}', 'gos burst\\r'), true)`);
      const grown = await readUntil(
        () => evaluate(geometry),
        (now) => now !== null && now.height > (before?.height ?? 0)
      );
      check(
        grown?.height > (before?.height ?? 0) && grown?.edge === true,
        'and a feed made shorter goes on following what is said next',
        JSON.stringify({ before, grown })
      );
      // Back at its own height, so the hold checks below read the box they expect.
      const moved =
        JSON.parse(
          await evaluate(`
          (() => {
            const el = document.querySelector('.rail-cell:has(> .conversation-card) > .resize-frame > .resize-handle[data-edge="se"]');
            if (!el) return 'null';
            const b = el.getBoundingClientRect();
            return JSON.stringify({ x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) });
          })()
        `)
        ) ?? talkGrip;
      for (const clickCount of [1, 2]) {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await cdp('Input.dispatchMouseEvent', {
            ...press,
            x: moved.x,
            y: moved.y,
            type,
            buttons: type === 'mousePressed' ? 1 : 0,
            clickCount
          });
        }
      }
      const restored = await readUntil(
        () => evaluate(geometry),
        (now) => now !== null && Math.abs(now.client - (filled?.client ?? 0)) <= 2
      );
      check(
        restored !== null &&
          restored !== undefined &&
          Math.abs(restored.client - (filled?.client ?? 0)) <= 2 &&
          restored.edge === true,
        'and a double-click on its grip puts it back, still on the newest line',
        `${shorter?.client} -> ${restored?.client} (was ${filled?.client})`
      );
    }

    /*
     * Scrolled up, then somebody says something. The trigger is *observed* --
     * the feed grew -- before the absence is asserted, so this is never a sleep
     * hoping nothing happened.
     *
     * A real wheel rather than assigning `scrollTop` (`wheelAt`): a scripted
     * write moves the box on the main thread and queues its event behind
     * nothing, which is the one ordering the card is *not* at risk from.
     */
    await wheelAt('.conversation-log', -240, 12);
    await waitFor(async () => (await evaluate(geometry))?.edge === false);
    const held = await evaluate(geometry);
    await evaluate(`(window.mudengine.input('${SESSION}', 'gos onemore\\r'), true)`);
    // Five seconds at most: the hold this reads under is eight in this run's home.
    await waitFor(async () => (await evaluate(geometry))?.height > (held?.height ?? 0), 100);
    const after = await evaluate(geometry);
    check(
      after?.height > (held?.height ?? 0) && after?.top === held?.top,
      'a line arriving while somebody reads back does not move the feed under them',
      JSON.stringify({ held, after })
    );

    /*
     * And while it is held, the way back is a button (todo 10).
     *
     * The console's own affordance in the card: a reader holding the box still
     * should never have to find the bottom of a scrollbar to catch up, and the
     * hold is forty-five seconds long now. Drawn only once something has been
     * said behind their back, which is what the line above just did.
     */
    check(
      await shown('.talk-jump'),
      'and a line said behind the reader offers the way back to the newest'
    );
    await evaluate(`(document.querySelector('.talk-jump')?.click(), true)`);
    await waitFor(async () => (await evaluate(geometry))?.edge === true, 60);
    check(
      (await evaluate(geometry))?.edge === true &&
        !(await evaluate(`!!document.querySelector('.talk-jump')`)),
      'and pressing it lands on the newest line and takes the offer away'
    );

    /*
     * And the hold expires on its own, `view.talkFollowResumeMs` after the
     * last scroll.
     *
     * The run's home sets the hold to eight seconds (`harness.mjs`); the
     * shipped forty-five (todo 10), waited out here, was the slowest single
     * check in the run. The reading above waits five seconds at most for its
     * line, so it ends inside the hold. The failure this covers is a card
     * that never follows again. Waited for, not slept through.
     */
    await wheelAt('.conversation-log', -240, 12);
    await waitFor(async () => (await evaluate(geometry))?.edge === false);
    await waitFor(async () => (await evaluate(geometry))?.edge === true, 1200, 50);
    check(
      (await evaluate(geometry))?.edge === true,
      'and the feed goes back to following once the reader has stopped scrolling'
    );
  }

  /*
   * What the box sends, which is what was typed (todo 03).
   *
   * This is the console's own line in a smaller box: nothing is added to it, so
   * `l` looks and a line that gossips says `gos` — which is the line the player
   * already knows how to write, and the one a client putting a word in front of
   * it would have them typing around.
   */
  const composerThere = await shown('.conversation-say input');
  check(
    composerThere && !(await evaluate(`!!document.querySelector(${JSON.stringify(TALK_PICKER)})`)),
    'the Talk box carries no channel until somebody asks for one'
  );

  {
    const before = Buffer.concat(received).length;
    await evaluate(`
      (() => {
        const input = document.querySelector('.conversation-say input');
        if (!input) return false;
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, 'anyone selling a rope');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued('.conversation-say input', 'anyone selling a rope');
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    const sent = await sentSince(before, (sent) => sent.includes('anyone selling a rope'));
    check(
      sent.includes('anyone selling a rope') && !sent.includes('gos anyone'),
      'and a line goes out as typed, with nothing in front of it',
      JSON.stringify(sent.slice(0, 60))
    );
  }

  {
    /* The other half of it: a command typed here is a command. */
    const before = Buffer.concat(received).length;
    await evaluate(`
      (() => {
        const input = document.querySelector('.conversation-say input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, 'l');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued('.conversation-say input', 'l');
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    const sent = await sentSince(before, (sent) => /(^|\r|\n)l\r/.test(sent));
    check(
      /(^|\r|\n)l\r/.test(sent) && !sent.includes('gos'),
      'so `l` looks in the room rather than being said to the realm',
      JSON.stringify(sent.slice(0, 40))
    );
  }

  {
    /*
     * And a semicolon makes one line several commands, a count in front of one
     * repeats it (todo 04). Paced by the prompt in main, and this host answers
     * few commands with one, so the wait is the queue reclaiming its credit.
     */
    const before = Buffer.concat(received).length;
    await evaluate(`
      (() => {
        const input = document.querySelector('.conversation-say input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, 'smile;2wave');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued('.conversation-say input', 'smile;2wave');
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    const waves = (sent) => (sent.match(/(^|\r|\n)wave\r/g) ?? []).length;
    const sent = await readUntil(
      async () => Buffer.concat(received).subarray(before).toString('latin1'),
      (sent) => waves(sent) === 2,
      200
    );
    check(
      /(^|\r|\n)smile\r/.test(sent) && waves(sent) === 2 && !sent.includes(';'),
      'a semicolon sends each command in turn, and 2wave waves twice',
      JSON.stringify(sent.slice(0, 60))
    );
  }

  /*
   * And the channel is where the option for it is: the card's own gear.
   *
   * Found by the setting it writes rather than by its place in the panel or
   * its words — a control that has to be counted to is a control nobody can
   * name, and the label is the dictionary's to reword.
   */
  await evaluate(
    `(document.querySelector('.conversation-card .card-action[data-action="settings"]')?.click(), true)`
  );
  await shown('.card-settings');
  const askedForChannels = await evaluate(`
    (() => {
      const panel = document.querySelector('.card-settings');
      if (!panel) return 'no panel';
      const box = panel.querySelector('.card-settings-check[data-setting="talkChannels"]');
      if (!box) return 'no option';
      const input = box.querySelector('input[type="checkbox"]');
      if (input.checked) return 'already on';
      input.click();
      return 'turned on';
    })()
  `);
  check(
    askedForChannels === 'turned on',
    'the channel is an option in the card gear, and it ships off',
    JSON.stringify(askedForChannels)
  );
  // The gear toggles: the click-away listens for `pointerdown`, which `.click()`
  // does not raise.
  await evaluate(
    `(document.querySelector('.conversation-card .card-action[data-action="settings"]')?.click(), true)`
  );
  const pickerCame = await shown(TALK_PICKER);
  check(pickerCame, 'and turning it on brings the picker out');
  /*
   * And the panel is shut behind it. Asserted rather than assumed: a popup left
   * standing is a portal over the workspace, and every gesture after this one
   * would be pressing on it instead of on the card it named.
   */
  check(await gone('.card-settings'), 'and the gear closes the panel it opened');

  /*
   * The channel, and the two things it has to do.
   *
   * The composer sends verbatim — the realm's vocabulary is the vocabulary —
   * which is right and is also why every line had to start with `gos`. Nobody
   * types `gos` forty times. So the box can carry a channel, and a line that
   * *does* start with one switches to it, so the next line goes there without
   * being told again.
   */
  check(
    (await dropdown.chosen(TALK_PICKER)) === 'gos',
    'the Talk card is pointed at a channel, and it is the one everybody is in'
  );

  /*
   * And the list it opens is painted from the theme, not by the browser.
   *
   * A native select's popup was the browser's: a dark client drew a white
   * dropdown once, because Chromium fell back to its own light menu chrome.
   * The list is the client's own surface now, in the document while it is
   * open, so its fill is read there: it has one, and it is the light or dark
   * the theme's appearance calls for. The fill is read through a canvas,
   * since a glass surface computes to a colour with an alpha.
   *
   * The run is on `light`. The dark half cannot be asserted from here without
   * driving the theme, and doing that mid-run disturbs the palette state every
   * later check reads.
   */
  await evaluate(`(document.querySelector(${JSON.stringify(TALK_PICKER)})?.click(), true)`);
  await shown('.select-menu [role="option"]');
  const optionPaint = await evaluate(`
    (() => {
      const list = document.querySelector('.select-menu');
      if (!list) return null;
      const root = document.documentElement;
      const pixel = document.createElement('canvas').getContext('2d');
      pixel.canvas.width = pixel.canvas.height = 1;
      pixel.fillStyle = getComputedStyle(list).backgroundColor;
      pixel.fillRect(0, 0, 1, 1);
      return {
        background: getComputedStyle(list).backgroundColor,
        rgba: [...pixel.getImageData(0, 0, 1, 1).data],
        colorScheme: getComputedStyle(root).colorScheme,
        appearance: root.dataset.appearance
      };
    })()
  `);
  // Closed by its own key, which hands the caret to the message box.
  await evaluate(`
    (document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    ), true)
  `);
  await gone('.select-menu');

  /* The list's fill as the canvas drew it; no alpha is a list with no surface of its own. */
  const rowRgb = (optionPaint?.rgba?.[3] ?? 0) > 0 ? optionPaint.rgba : null;
  const rowLuminance = rowRgb
    ? luminanceOf(
        '#' + [0, 1, 2].map((i) => Number(rowRgb[i]).toString(16).padStart(2, '0')).join('')
      )
    : NaN;

  check(
    Boolean(rowRgb),
    "the channel list has a surface of its own, so the popup is the theme's and not the browser's",
    JSON.stringify(optionPaint)
  );

  check(
    optionPaint?.appearance === 'light' ? rowLuminance > 0.5 : rowLuminance < 0.5,
    'and it is the surface this appearance calls for, not whichever one happens to be white',
    JSON.stringify({ ...optionPaint, rowLuminance })
  );

  check(
    optionPaint?.colorScheme === optionPaint?.appearance,
    'and the engine has been told which way to paint the popup it draws itself',
    JSON.stringify(optionPaint)
  );

  const plainSay = Buffer.concat(received).length;
  await evaluate(`
    (() => {
      const input = document.querySelector('.conversation-say input');
      if (!input) return false;
      input.focus();
      const set = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      ).set;
      set.call(input, 'anyone selling a rope');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await valued('.conversation-say input', 'anyone selling a rope');
  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  await sentSince(plainSay, (sent) => sent.includes('gos anyone selling'));
  check(
    Buffer.concat(received).subarray(plainSay).toString('latin1').includes('gos anyone selling'),
    'a line with no channel goes out on the one showing',
    JSON.stringify(Buffer.concat(received).subarray(plainSay).toString('latin1').slice(0, 60))
  );

  const switchSay = Buffer.concat(received).length;
  await evaluate(`
    (() => {
      const input = document.querySelector('.conversation-say input');
      input.focus();
      const set = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      ).set;
      set.call(input, 'auc halberd');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await valued('.conversation-say input', 'auc halberd');
  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  const switched = await sentSince(switchSay, (switched) => switched.includes('auc halberd'));
  check(
    switched.includes('auc halberd') && !switched.includes('gos auc'),
    'a line that names a channel goes as typed, not wrapped in the other one',
    JSON.stringify(switched.slice(0, 60))
  );
  check(
    (await dropdown.chosen(TALK_PICKER)) === 'auc',
    'and the picker moves, so the next line goes there without being told again'
  );

  /*
   * The four channels the realm names with punctuation instead of a word.
   *
   * None of them is in `Commands.cs`, so all four fell through the composer's
   * prefixing and went out as the literal text `gos .hi` — the sigil gossiped
   * to the realm rather than anything said to the room. Two are ordinary picker
   * entries; the two that address somebody are reached by typing the address,
   * and the picker then holds it so the reply needs no retyping.
   */
  for (const [typed, expected, showing] of [
    ['.hi there', '.hi there', '.'],
    ['"hi there', '"hi there', '"'],
    ['/soul hi there', '/soul hi there', '/soul']
  ]) {
    const before = Buffer.concat(received).length;
    await evaluate(`
      (() => {
        const input = document.querySelector('.conversation-say input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, ${JSON.stringify(typed)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued('.conversation-say input', typed);
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    const sent = await sentSince(before, (sent) => sent.includes(expected));
    check(
      sent.includes(expected) && !sent.includes(`gos ${expected}`),
      `\`${typed}\` goes out as itself, not wrapped in the channel showing`,
      JSON.stringify(sent.slice(0, 60))
    );
    check(
      (await dropdown.chosen(TALK_PICKER)) === showing,
      'and the picker follows it, like a channel word'
    );
  }

  /*
   * Up and Down walk what has been said, and Down past the newest empties the
   * box (todo 05).
   *
   * The three lines just sent are the history, newest first, so this is a
   * positive control with known contents rather than an assertion about an
   * empty list. Down four times from the oldest walks back out through all
   * three and then clears, which is the half a player uses to abandon a recall
   * without sending anything.
   */
  {
    /**
     * A key, and the box it left behind.
     *
     * `want` is what the recall should have put there, waited for. Without one
     * the wait is for the value to change at all and it is deliberately short:
     * the walk below ends on an Up that *should* change nothing, and a wait for
     * a change that never comes is the reading being asserted. The walk that
     * got there — every Up before it moved the box — is its own control.
     */
    const arrow = async (key, want) => {
      const code = key === 'ArrowUp' ? 38 : 40;
      const box = () =>
        evaluate(`document.querySelector('.conversation-say input')?.value ?? null`);
      const was = await box();
      await cdp('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key,
        code: key,
        windowsVirtualKeyCode: code
      });
      await cdp('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        code: key,
        windowsVirtualKeyCode: code
      });
      return want === undefined
        ? readUntil(box, (now) => now !== was, 8, 25)
        : readUntil(box, (now) => now === want);
    };
    await evaluate(`document.querySelector('.conversation-say input')?.focus() ?? null`);
    check(
      (await arrow('ArrowUp', '/soul hi there')) === '/soul hi there',
      'Up recalls the last line said'
    );
    check((await arrow('ArrowUp', '"hi there')) === '"hi there', 'and Up again the one before it');
    check((await arrow('ArrowUp', '.hi there')) === '.hi there', 'and again the one before that');
    check((await arrow('ArrowDown', '"hi there')) === '"hi there', 'Down walks forward again');
    check(
      (await arrow('ArrowDown', '/soul hi there')) === '/soul hi there',
      'and again, towards the newest'
    );
    check((await arrow('ArrowDown', '')) === '', 'and Down past the newest clears the box');

    /*
     * And Up stops at the oldest rather than wrapping round to the newest.
     * Walked rather than counted: earlier checks in this run have said things
     * from this box too, so how deep the history is here is not this
     * assertion's business — that it has a bottom, and that the bottom is a
     * line and not an empty box, is.
     */
    let last = null;
    let stopped = false;
    for (let step = 0; step < 45; step += 1) {
      const now = await arrow('ArrowUp');
      if (now === last) {
        stopped = true;
        break;
      }
      last = now;
    }
    check(
      stopped && typeof last === 'string' && last.length > 0,
      'and Up at the oldest line stays there rather than wrapping',
      JSON.stringify(last)
    );

    // Escape puts the box back and the caret in the game, as it does anywhere.
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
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
    // The caret back in the game, which is what Escape is being asserted to do
    // anywhere: the box emptying is the other half and is read below.
    await waitFor(async () => evaluate(`!!document.activeElement?.closest('.terminal-cell')`));
  }

  /*
   * The picker has to open. As a native select carrying `keepFocus` it could
   * be read and never changed, since that prevented the mousedown that raised
   * its popup. It is the client's dropdown now, so the assertion is the
   * effect: pressed, it draws its list with the channels in it.
   */
  check(
    ((await dropdown.listed(TALK_PICKER)) ?? []).some((row) => row.value === 'gos'),
    'a press on the channel picker is not swallowed, so the dropdown can drop down'
  );
  /*
   * The box scrolled out of the rail's view first, so a focus that scrolls has
   * somewhere to scroll to: at 1920x1080 the box is already in view, and the
   * check below passed with the scrolling focus put back (todo 19,
   * 2026-10-10).
   */
  const railFound = await evaluate(`document.querySelector('.rail')?.scrollTop ?? 0`);
  const boxHidden = await evaluate(`
    (() => {
      const rail = document.querySelector('.rail');
      const box = document.querySelector('.conversation-say input');
      if (!rail || !box) return false;
      const seen = rail.getBoundingClientRect();
      const at = box.getBoundingClientRect();
      const below = rail.scrollTop + (at.bottom - seen.top) + 40;
      const above = rail.scrollTop - (seen.bottom + 40 - at.top);
      rail.scrollTop = below <= rail.scrollHeight - rail.clientHeight ? below : Math.max(0, above);
      const now = box.getBoundingClientRect();
      return now.bottom <= seen.top || now.top >= seen.bottom;
    })()
  `);
  await painted();
  // Back to gossip, so the rest of this run sees the card as it was found.
  const railBefore = await evaluate(`document.querySelector('.rail')?.scrollTop ?? null`);
  await dropdown.choose(TALK_PICKER, 'gos');
  await chosenBecomes(TALK_PICKER, 'gos');
  /*
   * Picking a channel hands the caret to the box beside it without scrolling
   * the rail. The rail's scroll arrived a frame later and closed any popup
   * opened from a card in it, such as the settings panel opened next. Only a
   * rail that can scroll tests this.
   */
  await painted();
  const railAfter = await evaluate(`document.querySelector('.rail')?.scrollTop ?? null`);
  const railScrolls = await evaluate(
    `(() => { const rail = document.querySelector('.rail'); return !!rail && rail.scrollHeight > rail.clientHeight; })()`
  );
  check(
    boxHidden && railScrolls && railBefore !== null && railAfter === railBefore,
    'and picking a channel hands the caret over without scrolling the rail',
    `${railBefore} -> ${railAfter}, rail ${railScrolls ? 'scrolls' : 'cannot scroll'}, box ${boxHidden ? 'out of view' : 'in view'}`
  );
  await evaluate(
    `(() => { const rail = document.querySelector('.rail'); if (rail) rail.scrollTop = ${railFound}; })()`
  );
  await painted();

  /*
   * And the option goes back off, which is also the assertion that it is an
   * option: the picker is drawn from it and goes with it, rather than being
   * chrome that happens to be there.
   */
  await evaluate(
    `(document.querySelector('.conversation-card .card-action[data-action="settings"]')?.click(), true)`
  );
  await shown('.card-settings');
  await evaluate(`
    (() => {
      const panel = document.querySelector('.card-settings');
      const box = panel?.querySelector('.card-settings-check[data-setting="talkChannels"]');
      box?.querySelector('input[type="checkbox"]')?.click();
      return true;
    })()
  `);
  await evaluate(
    `(document.querySelector('.conversation-card .card-action[data-action="settings"]')?.click(), true)`
  );
  check(await gone(TALK_PICKER), 'and turning the option off takes the picker with it');
  check(await gone('.card-settings'), 'and the panel is shut behind it again');

  /*
   * A link somebody gossiped, followable.
   *
   * Split into runs of text and anchors rather than set as HTML: this text is
   * written by other players on a MUD, and `dangerouslySetInnerHTML` over it is
   * exactly the hole its name warns about. And only `http`/`https` — every
   * other scheme a URL can carry is a thing to hand the operating system only
   * when the person who typed it is the person running the client.
   */
  {
    const links = await evaluate(`
      JSON.stringify(
        [...document.querySelectorAll('.conversation-log a')].map((a) => a.getAttribute('href'))
      )
    `);
    check(
      /example\.test\/newhaven/.test(links),
      'a web address in what somebody said is followable',
      links
    );
    check(!/file:/.test(links), 'and a scheme that is not the web is left as text', links);
  }

  const beforeSay = Buffer.concat(received).length;
  await evaluate(`
    (() => {
      const input = document.querySelector('.conversation-say input');
      if (!input) return false;
      input.focus();
      const set = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      ).set;
      set.call(input, 'gos hello there');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(async () => (await focusPath()) === 'say');
  check((await focusPath()) === 'say', 'typing in it takes the caret, as a typed surface must');

  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });

  const onWire = await sentSince(beforeSay, (onWire) => onWire.includes('gos hello there'));
  check(
    onWire.includes('gos hello there'),
    'what was typed reached the server',
    JSON.stringify(onWire)
  );
  check(/gos hello there\r/.test(onWire), 'and was committed with a CR, like a typed line');
  check(
    (await evaluate(`document.querySelector('.conversation-say input').value`)) === '',
    'the box clears, ready for the next line'
  );
  /*
   * Enter deliberately does *not* hand the caret back: a conversation is more
   * than one line, and a reply box that ejects you after every send is one you
   * have to re-enter to answer.
   */
  check((await focusPath()) === 'say', 'and keeps the caret, because a conversation continues');

  // Escape is the way out, and it is the same key that leaves every other
  // surface. A held caret is a swallowed keystroke, and that can cost a
  // character.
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
  await waitFor(async () => (await focusPath()) !== 'say');
  check((await focusPath()) !== 'say', 'Escape gives the keyboard back to the game');

  await capture('smoke-talk.png', 'the Talk card, with somewhere to reply from');

  /*
   * The realm answers what a shop stocks, and what a spell costs, without
   * spending a command on either. Both come out of the shipped realm file —
   * a shop is a property of a *room*, and the realm database records which shop
   * each room holds, which is why `list` never has to be typed.
   */
  {
    /*
     * The shop is **on the room**, not a question the window asks.
     *
     * `shopHere` was an IPC channel until 2026-09-02, and this check called it
     * directly. The whole point of the entity work is that a card no longer
     * can: the tracker attaches the realm's shop the moment the room resolves,
     * so what proves it now is walking into one and reading the pushed state —
     * which is a stronger check than the old one, because it exercises the
     * path the card actually uses rather than a channel only this file called.
     *
     * The room walked into is read out of the shipped realm below; these two
     * are the standing claims about the index itself.
     */

    /*
     * The shop is a *face of the Room card*, not a card of its own.
     *
     * It was a card, and it appeared and disappeared from the rail as the
     * character walked in and out of shops -- which is the churn a fixed card
     * exists to prevent, applied to the rail itself. So the assertion is that
     * standing in one grows a second face on the Room card, that the face is
     * named for what the realm says the place *is*, and that copying the card
     * while it is shown puts the stock on the clipboard rather than the room:
     * a card with faces must never copy one of them while displaying another.
     *
     * The room is read out of the shipped realm data rather than written down
     * here -- a name and an exit list typed into this file would be a second
     * copy of the world, going stale the first time `build:world` ran.
     */
    const shopRoom = await evaluate(`
      (async () => {
        const map = await window.mudengine.localMap('${SESSION}', 1, 2141, { window: { minX: -1, maxX: 1, minY: -1, maxY: 1 }, held: null });
        const cell = map.cells.find((entry) => entry.id === '1/2141');
        if (!cell) return null;
        return {
          name: cell.name,
          exits: cell.exits,
          place: cell.place ?? null,
          // cell.place is the map's own word for what the realm records here,
          // and it is what says a shop is worth walking into. The shop's name
          // and its stock now arrive on the room itself, and are read off the
          // pushed state once the character is standing in it.
          // (No backticks in here: this comment is inside a template literal.)
          shop: cell.place !== null && cell.place !== undefined
        };
      })()
    `);
    check(
      shopRoom !== null && shopRoom.shop && shopRoom.exits.length > 0,
      'the shipped realm has a shop room to stand in',
      JSON.stringify(shopRoom)
    );
    if (shopRoom?.shop) {
      const WORD = {
        n: 'north',
        s: 'south',
        e: 'east',
        w: 'west',
        ne: 'northeast',
        nw: 'northwest',
        se: 'southeast',
        sw: 'southwest',
        u: 'up',
        d: 'down'
      };
      /*
       * A room in the order the game sends one, and *whole*: name, description,
       * items, occupants, exits. Restoring it after this check means sending
       * all of it -- a block missing the item and occupant lines does not leave
       * the previous room's behind, it clears them, and every later assertion
       * about what is on the floor at Newhaven would fail on a room this check
       * walked out of.
       */
      const enter = (name, exits, extra = '') =>
        Buffer.from(
          `\x1b[1;36m${name}\x1b[0m\r\n` +
            '    A shopfront, with a counter.\r\n' +
            extra +
            `\x1b[0;32mObvious exits: ${exits.map((d) => WORD[d] ?? d).join(', ')}\x1b[0m\r\n` +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
          'latin1'
        );
      await hostSays(
        () => liveSockets[0]?.write(enter(shopRoom.name, shopRoom.exits)),
        shopRoom.name,
        {
          prompt: true
        }
      );

      /*
       * Named for the kind, which is what made `WorldShop.kind` a fact with a
       * consumer: it was computed by `shopKind()` and read by nothing. A temple
       * reads TEMPLE and a bank BANK rather than all six reading SHOP.
       */
      const kinds = ['temple', 'tavern', 'bank', 'trainer', 'inn'];
      const wanted = copy(
        `cards.room.faces.${kinds.includes(shopRoom.place) ? shopRoom.place : 'shop'}`
      );
      /*
       * Polled for the face, not read once. A finished prompt is framed the
       * moment it arrives (2026-09-11), so the flushed line `hostSays` waits
       * for lands in the same tick as the room's pushes, and the card draws
       * them on its next coalesced flush (`chromeFlushMs`). Read before that,
       * the crumbs were the previous room's; the face is the effect under
       * test and is what this waits for.
       */
      const facesNow = async () =>
        JSON.parse(
          await evaluate(`
            JSON.stringify(
              [...document.querySelectorAll('.room-card .crumb')].map((c) => c.innerText.trim())
            )
          `)
        );
      const faces = await readUntil(facesNow, (list) =>
        list.some((face) => face.toLowerCase() === wanted.toLowerCase())
      );
      /*
       * **The shop arrived with the room.**
       *
       * This is the assertion the four deleted IPC channels were replaced by:
       * standing in a shop, the pushed `CharacterState` already carries the
       * realm's whole shop — its name and every line of its stock — because
       * `RoomTracker.attachRealm` joined it the moment the room resolved.
       * Nothing was asked for, and the card that draws it makes no round trip.
       */
      const roomShop = await evaluate(`
        (async () => {
          const here = await window.mudengine.getCharacter('${SESSION}');
          const shop = here?.room?.shop ?? null;
          return shop === null
            ? null
            : { name: shop.name ?? null, lines: shop.items?.length ?? 0,
                firstItem: shop.items?.[0]?.name ?? null,
                allNamed: (shop.items ?? []).every((i) => typeof i.name === 'string' && i.name) };
        })()
      `);
      check(
        roomShop !== null && roomShop.lines > 0,
        'the room the character is standing in carries the realm’s shop, with no command sent',
        JSON.stringify(roomShop)
      );
      check(
        roomShop?.allNamed === true,
        'and every line of its stock is named rather than numbered',
        JSON.stringify(roomShop)
      );
      check(
        faces.some((face) => face.toLowerCase() === wanted.toLowerCase()),
        `standing in a shop grows a ${wanted} face on the Room card`,
        JSON.stringify({ faces, place: shopRoom.place })
      );
      check(
        isCopy(faces[0], 'cards.room.title'),
        'and the Room face stays first, wearing the card’s own title',
        JSON.stringify(faces)
      );
      check(
        !(await evaluate(`!!document.querySelector('.shop-card')`)),
        'without a Shop card appearing beside it on the rail'
      );

      // Switch to the shop face and copy: the clipboard must follow the eye.
      await evaluate(`
        (() => {
          const face = document.querySelector('.room-card .crumb[data-tab="shop"]');
          if (face) face.click();
          return !!face;
        })()
      `);
      // The face *on screen* is what Copy copies, so the crumb going active is
      // the control for the clipboard reading below.
      await waitFor(async () =>
        evaluate(`
          document.querySelector('.room-card .crumb[data-tab="shop"]')?.dataset.active === 'true'
        `)
      );
      await evaluate(`
        (() => {
          const copy = document.querySelector('.room-card .card-side button[data-action="copy"]');
          if (copy) copy.click();
          return !!copy;
        })()
      `);
      const clip = await readUntil(
        () => evaluate(`window.mudengine.pasteText()`),
        (clip) =>
          typeof clip === 'string' &&
          roomShop?.firstItem != null &&
          clip.includes(roomShop.firstItem)
      );
      check(
        typeof clip === 'string' &&
          roomShop?.firstItem != null &&
          clip.includes(roomShop.firstItem),
        'and copying it takes the stock rather than the room it is in',
        JSON.stringify({ clip: String(clip).slice(0, 120), wanted: roomShop?.firstItem })
      );

      /*
       * The words a room answers, from the realm's own script table
       * (`Rooms.CMD` -> `TBInfo.Action`, see `src/main/world/roomScript.ts`).
       *
       * 1,077 rooms of the shipped realm carry one and some of the phrases move
       * you somewhere **no exit records** — which is the whole reason they are
       * drawn. Read out of the realm data rather than typed here, like the shop
       * room above: a phrase written into this file would be a second copy of
       * the world, stale the first time `build:world` ran.
       */
      const scripted = await evaluate(`
        (async () => {
          const map = await window.mudengine.localMap('${SESSION}', 3, 613, { window: { minX: -1, maxX: 1, minY: -1, maxY: 1 }, held: null });
          const cell = map.cells.find((entry) => entry.id === '3/613');
          if (!cell) return null;
          /*
           * The name has to be *unique in the realm*, or the client cannot
           * resolve the room a bare block names and the face never appears —
           * which is what the first attempt at this check hit: 31 rooms are
           * called Mossy Tunnel. The room arrives here with no move behind it,
           * so a unique name is the only signal the resolver has.
           */
          // Rooms of that name only: the search also answers MegaMUD's names (todo 144),
          // and 'Wastelands Vortex (Pillaged Museum)' is another room.
          const found = await window.mudengine.searchRooms('${SESSION}', cell.name);
          const same = found.filter((room) => room.name === cell.name);
          if (same.length !== 1) return { ambiguous: same.length, name: cell.name };
          // The realm's own script, off the room record. answersHere was an
          // IPC channel until 2026-09-02 and is now a field on the room the
          // tracker publishes. This is the *fixture*: what the face must show
          // is read back off the pushed state once the character is in it.
          // (No backticks in here: this comment is inside a template literal.)
          const answers = same[0]?.commands ?? [];
          if (answers.length === 0) return { name: cell.name, exits: cell.exits, say: null };
          return { name: cell.name, exits: cell.exits, say: answers[0].say[0], to: answers[0].to };
        })()
      `);
      check(
        scripted !== null && !!scripted.say && !!scripted.to,
        'the shipped realm has a room that answers a typed word',
        JSON.stringify(scripted)
      );
      if (scripted?.say) {
        await hostSays(
          () => liveSockets[0]?.write(enter(scripted.name, scripted.exits)),
          scripted.name,
          { prompt: true }
        );
        /*
         * And it arrived with the room, like the shop: the words a room
         * answers are on the pushed state rather than a question the card asks.
         */
        const onState = await evaluate(`
          (async () => {
            const here = await window.mudengine.getCharacter('${SESSION}');
            return (here?.room?.commands ?? []).length;
          })()
        `);
        check(
          typeof onState === 'number' && onState > 0,
          'and the room the character stands in carries them, with nothing asked for',
          String(onState)
        );
        /*
         * **On the face that is already on screen** (todo 11). A phrase behind
         * a crumb is a command nobody can find, and the room this was reported
         * from prints `Obvious exits: None` with one way out — `touch gem` —
         * so the card drew a dead end. Asserted before the crumb is clicked,
         * which is the whole point of it.
         */
        const onRoomFace = await readUntil(
          () =>
            evaluate(`
              (() => {
                // The face on screen is whichever crumb was last pressed -- the
                // shop's, a few checks above -- so the room's own face is asked
                // for first. That it has to be is the point: this row is on the
                // face somebody is looking at, not behind a crumb.
                const room = document.querySelector('.room-card .crumb[data-tab="room"]');
                if (room && room.getAttribute('aria-selected') !== 'true') room.click();
                const row = document.querySelector('.room-card .room-answers');
                if (!row) return '';
                const press = row.querySelector('button');
                return press ? press.innerText.trim() : 'no button';
              })()
            `),
          (found) => found.length > 0
        );
        check(
          onRoomFace === scripted.say,
          'and the phrase is a control on the room face itself, not only behind a crumb',
          JSON.stringify({ onRoomFace, want: scripted.say })
        );
        // Polled for the face, for the reason the shop face above is.
        const answerFace = await readUntil(
          () =>
            evaluate(`
              (() => {
                const face = document.querySelector('.room-card .crumb[data-tab="answers"]');
                if (!face) return null;
                face.click();
                return true;
              })()
            `),
          (found) => found === true
        );
        check(answerFace === true, 'and standing in it grows an Answers face on the Room card');
        const said = await readUntil(
          () =>
            evaluate(
              `document.querySelector('.room-card .answers')?.innerText?.replace(/\\s+/g, ' ') ?? ''`
            ),
          (said) => said.includes(scripted.say) && said.includes(scripted.to)
        );
        check(
          said.includes(scripted.say) && said.includes(scripted.to),
          'stating the phrase and where it leads',
          JSON.stringify({ said: said.slice(0, 160), want: scripted })
        );
        await capture('smoke-room-answers.png', 'the words a room answers');

        /*
         * **A teleport is a vortex on the Map card, and a press plans the way
         * to where it lands** (todo 147; user, 2026-10-15: you can't look
         * through a portal). The landing room is read off the realm data the
         * card draws from, like the phrase above. The vortex appearing is the
         * positive control for the press.
         */
        const portal = await evaluate(`
          (async () => {
            const map = await window.mudengine.localMap('${SESSION}', 3, 613, { window: { minX: -1, maxX: 1, minY: -1, maxY: 1 }, held: null });
            const cell = map.cells.find((entry) => entry.id === '3/613');
            const way = (cell?.away ?? []).find((entry) => entry.kind === 'teleport');
            return way === undefined ? null : { to: way.to, name: way.name };
          })()
        `);
        check(
          portal !== null && !!portal.name,
          'the room that answers a word has a teleport the map can draw',
          JSON.stringify(portal)
        );
        if (portal?.name) {
          const vortex = '.map-card .map-away[data-kind="teleport"][data-room="3/613"]';
          /*
           * The Map card is held here, and says so (`.map-held`, Not
           * Following): an earlier check's hand on the picture keeps it where
           * it was for `view.mapFinderIdleMs`, a minute, whatever room the
           * character is put in (user, 2026-12-06). My room is how a player
           * ends that hold. The Talk card's forty-five second wait used to
           * outlast it by accident (todo 20261215-2330-01; measured
           * 2026-12-25: the card drew map 6 and no character until the
           * minute was up).
           */
          check(
            await evaluate(`
              (() => {
                const mine = document.querySelector('.map-card .card-action[data-action="locate"]');
                mine?.click();
                return mine !== null;
              })()
            `),
            'the Map card held by an earlier hand offers the way back to the character’s room'
          );
          const drawn = await readUntil(
            () =>
              evaluate(`
                (() => {
                  const ways = document.querySelectorAll(${JSON.stringify(vortex)});
                  const card = document.querySelector('.map-card');
                  const svg = card?.querySelector('svg');
                  return {
                    vortices: ways.length,
                    room: !!card?.querySelector('[data-room="3/613"]'),
                    aways: card?.querySelectorAll('.map-away').length ?? null,
                    box: card ? Math.round(card.getBoundingClientRect().width) + 'x' + Math.round(card.getBoundingClientRect().height) : null,
                    viewBox: svg?.getAttribute('viewBox') ?? null
                  };
                })()
              `),
            (state) => state.vortices > 0,
            200
          );
          check(
            drawn?.vortices > 0,
            'standing in it, the Map card draws the teleport as a vortex beside the room',
            JSON.stringify(drawn)
          );
          // The key is a chip over the picture's corner (the shipped layout,
          // 2026-10-21); pressed, it lists every mark in a popup, and pressed
          // again it closes, so the vortex pressed below is not under it.
          const keyed = await readUntil(
            () =>
              evaluate(`
                (() => {
                  const chip = document.querySelector('.map-card .map-legend .map-key');
                  if (chip && !document.querySelector('.map-key-panel')) chip.click();
                  return {
                    chip: !!chip,
                    keyed: !!document.querySelector('.map-key-panel [data-kind="teleport"]')
                  };
                })()
              `),
            (state) => state.keyed,
            40
          );
          check(keyed?.keyed === true, 'and the legend keys the vortex', JSON.stringify(keyed));
          await evaluate(`document.querySelector('.map-card .map-legend .map-key')?.click()`);
          const closed = await readUntil(
            () => evaluate(`!document.querySelector('.map-key-panel')`),
            (gone) => gone === true,
            40
          );
          check(closed === true, 'and pressing the chip again closes the key');
          // No panel before the press, so the head polled below is the press's.
          const noPanel = !(await evaluate(`!!document.querySelector('.route-panel')`));
          check(noPanel, 'with no route panel open before the press');
          if (drawn?.vortices > 0 && noPanel) {
            await evaluate(`
              (() => {
                const way = document.querySelector(${JSON.stringify(vortex)});
                way.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                return true;
              })()
            `);
            const head = await readUntil(
              () =>
                evaluate(
                  `document.querySelector('.route-panel .route-head strong')?.innerText.trim() ?? null`
                ),
              (text) => typeof text === 'string' && text.includes(portal.name),
              200
            );
            check(
              typeof head === 'string' && head.includes(portal.name),
              'and pressing it opens the route panel on the room it lands in',
              JSON.stringify({ head, want: portal })
            );
            check(await closeRoutePanel(), 'and the route panel closes again');
          }
        }
      }

      /*
       * And the words the things *standing* in the room answer (todo 01).
       *
       * **The rank is what makes this one chip rather than a menu.** This
       * host's own `abil` answer states `GoodQuest(126) 4`, and the realm's
       * GoodQuest is eleven steps asked of six different people — so the
       * client must offer the word rank four opens and none of the three
       * behind it. The rank comes from the fixture above, the words come out
       * of the realm's own book, and neither is typed into this check.
       *
       * That is the whole of *if and only if the requirements are met*: a
       * client that drew every word a monster answers would put three dead
       * asks in front of the player, and one that gated on a listing it had
       * not read would draw nothing at all.
       */
      const askable = await evaluate(`
        (async () => {
          const book = await window.mudengine.questBook('${SESSION}');
          const quest = book.find((entry) => entry.id === 126);
          if (!quest) return null;
          const asked = (step) => step.who && step.say && step.say.length > 0;
          const open = quest.steps.find((step) => step.from === 4 && asked(step));
          if (!open) return null;
          // The ranks already behind this character, which must not be offered.
          const behind = quest.steps
            .filter((step) => asked(step) && step.to !== undefined && step.to <= 4)
            .map((step) => step.say[0]);
          return { who: open.who, say: open.say[0], behind };
        })()
      `);
      check(
        askable !== null && !!askable.who && !!askable.say && askable.behind.length > 0,
        'the shipped realm has a monster that answers a word, with earlier ranks behind it',
        JSON.stringify(askable)
      );
      if (askable) {
        await hostSays(
          () =>
            liveSockets[0]?.write(
              enter(
                'Newhaven, Village Entrance',
                ['n', 's'],
                // Magenta, which is what `room-also-here` expects: the rule
                // states `expectColour: [35]`, and an uncoloured line is not
                // the sentence the server sends.
                `\x1b[0;35mAlso here: ${askable.who}.\x1b[0m\r\n`
              )
            ),
          new RegExp(`Also here: ${escapeRegExp(askable.who)}`),
          { prompt: true }
        );
        /*
         * Polled, and on the room face, for the reasons the row above is. The
         * chip carries the realm's own verb and argument order, which is what
         * goes in the console: `ask <who> <word>`.
         */
        const offered = await readUntil(
          () =>
            evaluate(`
              (() => {
                const room = document.querySelector('.room-card .crumb[data-tab="room"]');
                if (room && room.getAttribute('aria-selected') !== 'true') room.click();
                const row = document.querySelector('.room-card .room-asks');
                if (!row) return '';
                return [...row.querySelectorAll('button')].map((b) => b.innerText.trim()).join(' | ');
              })()
            `),
          (found) => found.length > 0
        );
        check(
          offered === askLine(askable.who, askable.say),
          'and a monster standing in the room offers what it can be asked, as a control',
          JSON.stringify({ offered, want: askLine(askable.who, askable.say) })
        );
        check(
          askable.behind.every((word) => !offered.includes(word)),
          'and only the word this rank is for, not the ones already behind it',
          JSON.stringify({ offered, behind: askable.behind })
        );
        await capture('smoke-room-asks.png', 'what the things standing here answer');
      }

      /*
       * Put the character back where every later check expects it -- the whole
       * room, not only its name. The first attempt sent name and exits alone,
       * which restored the heading and left the floor and the occupants empty,
       * and three unrelated checks failed several thousand lines later.
       */
      await hostSays(
        () =>
          liveSockets[0]?.write(
            enter(
              'Newhaven, Village Entrance',
              ['n', 's'],
              '\x1b[0;36mYou notice newbie manual, grey robes here.\x1b[0m\r\n' +
                '\x1b[0;35mAlso here: Nathaniel.\x1b[0m\r\n'
            )
          ),
        /Also here: Nathaniel/,
        { prompt: true }
      );
      /*
       * The walk out of the room let go of the fight fought in it: a monster
       * that did not follow is left behind, and the orc rogue listed here
       * again starts from its own health (todo 20261018-1314-02). So the fight
       * the Combat card checks read is started again in the room it is back in.
       */
      await hostSays(() => liveSockets[0]?.write(fightVolley()), /The giant rat bites you/);
    }

    const looked = await evaluate(`window.mudengine.lookup('${SESSION}', 'heal')`);
    check(
      Array.isArray(looked?.spells) &&
        looked.spells.length > 0 &&
        looked.spells.every((spell) => spell.name),
      'and the reference lookup answers out of the same file',
      JSON.stringify(looked?.spells?.slice(0, 3).map((spell) => spell.name))
    );
  }

  // Reference ships put away with festus's layout, so it is asked for here.
  check(
    await openCard('reference', 'cards.reference.title'),
    'the palette offers the Reference card'
  );
  check(await evaluate(`!!document.querySelector('.reference-card')`), 'and puts it on the rail');
  await evaluate(`
    (() => {
      const field = document.querySelector('.reference-card input');
      if (!field) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(field, 'heal');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () =>
      await evaluate(`document.querySelectorAll('.reference-card .reference li').length > 0`)
  );
  check(
    await evaluate(`document.querySelectorAll('.reference-card .reference li').length > 0`),
    'and narrows to what was typed',
    await evaluate(`document.querySelector('.reference-card')?.innerText?.slice(0, 120) ?? ''`)
  );
  // Choosing a match shows the realm's whole answer, not another list.
  await evaluate(`
    (() => {
      const row = document.querySelector('.reference-card .reference li');
      if (row) row.click();
      return true;
    })()
  `);
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.reference-card .reference-detail')`)
  );
  check(
    await evaluate(`!!document.querySelector('.reference-card .reference-detail')`),
    'and choosing a match shows the detail',
    await evaluate(
      `document.querySelector('.reference-card .reference-detail')?.innerText?.slice(0, 120) ?? ''`
    )
  );
  /*
   * What an item *does* — realm format 12, `Items.Abil-n` / `AbilVal-n`.
   *
   * The realm's whole effect system, unread by this client until 2026-08-31.
   * `chainmail hauberk` states `Stealth -5, Dodge -6` in the shipped realm,
   * which is the sentence that decides whether a thief wears it — and it is
   * a *negative* on purpose: a check against a `+` bonus would pass while the
   * sign was being thrown away.
   */
  const detail = async (typed) => {
    await evaluate(`
      (() => {
        const field = document.querySelector('.reference-card input');
        if (!field) return false;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(field, ${JSON.stringify(typed)});
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    /*
     * The row this query produced, and then the answer to *that* row — both
     * named, because the list and the detail from the query before are still on
     * screen and satisfy *a row is there* and *an answer is there* perfectly.
     * Five of these run in a row, and four of them read the one before.
     */
    const names = new RegExp(escapeRegExp(typed), 'i');
    await readUntil(
      () => evaluate(`document.querySelector('.reference-card .reference li')?.innerText ?? ''`),
      (row) => names.test(row)
    );
    await evaluate(`
      (() => {
        const row = document.querySelector('.reference-card .reference li');
        if (row) row.click();
        return true;
      })()
    `);
    await readUntil(
      () =>
        evaluate(`document.querySelector('.reference-card .reference-detail')?.innerText ?? ''`),
      (detail) => names.test(detail)
    );
    return await evaluate(
      `document.querySelector('.reference-card .reference-detail')?.innerText?.replace(/\\s+/g, ' ') ?? ''`
    );
  };

  /** Turns the Reference card's monster to one of its tabs (`MobTabs`), and returns its text. */
  const mobTab = async (which) => {
    const scope = '.reference-card .reference-detail';
    await shown(`${scope} .item-faces [data-tab="${which}"]`);
    await evaluate(`document.querySelector('${scope} .item-faces [data-tab="${which}"]').click()`);
    await shown(`${scope} .mob-pane[data-tab="${which}"]`);
    return await evaluate(
      `document.querySelector('${scope}')?.innerText?.replace(/\\s+/g, ' ') ?? ''`
    );
  };

  /** Turns the item detail inside `scope` to one of its faces, and returns its text. */
  const itemFace = async (scope, which) => {
    await shown(`${scope} .item-faces [data-tab="${which}"]`);
    await evaluate(`document.querySelector('${scope} .item-faces [data-tab="${which}"]').click()`);
    await shown(`${scope} .readout[data-face="${which}"]`);
    return await evaluate(
      `document.querySelector('${scope} .reference-detail')?.innerText?.replace(/\\s+/g, ' ') ?? ''`
    );
  };

  /*
   * An item for a slot something is worn in, set beside what is worn there
   * (user, 2026-11-27): the padded vest the pack lists on the torso gets a card
   * of its own with every stat against the chainmail hauberk, Stealth
   * included, which the hauberk carries as an effect rather than a column.
   */
  {
    await detail('chainmail hauberk');
    await waitFor(
      async () =>
        await evaluate(
          `!!document.querySelector('.reference-card .reference-beside .beside-card table')`
        )
    );
    const worn = await evaluate(`
      (() => {
        const card = document.querySelector('.reference-card .reference-beside .beside-card');
        if (!card) return null;
        return {
          head: card.querySelector('h3')?.innerText.trim() ?? '',
          text: card.innerText.replace(/\\s+/g, ' ')
        };
      })()
    `);
    check(
      worn?.head === 'padded vest',
      'an item for a worn slot opens a card for the piece worn there',
      JSON.stringify(worn)
    );
    check(
      copyRx('cards.slotPeek.columnAc').test(worn?.text ?? '') && /stealth/i.test(worn?.text ?? ''),
      'and the card sets every stat beside the item, effects as well as armour',
      worn?.text?.slice(0, 200) ?? ''
    );
    await evaluate(
      `document.querySelector('.reference-card .reference-beside')?.scrollIntoView({ block: 'end' })`
    );
    await capture('smoke-beside-card.png', 'the worn piece beside an item on the Reference card');

    // And from the palette, the slide-out: the same piece, as a card beside it.
    await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
    await paletteReady();
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, 'chainmail hauberk');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await waitFor(async () =>
      evaluate(`document.querySelector('.palette li[data-command="lookup:item:0"]') !== null`)
    );
    await evaluate(
      `(document.querySelector('.palette li[data-command="lookup:item:0"]')?.click(), true)`
    );
    await waitFor(
      async () =>
        await evaluate(
          `!!document.querySelector('.reference-beside:not(.inline) .beside-card table')`
        )
    );
    const placed = await evaluate(`
      (() => {
        const panel = document.querySelector('.reference-popover')?.getBoundingClientRect();
        const beside = document.querySelector('.reference-beside:not(.inline)')?.getBoundingClientRect();
        if (!panel || !beside) return null;
        return { panel: [panel.left, panel.right], beside: [beside.left, beside.right] };
      })()
    `);
    check(
      placed !== null &&
        (placed.beside[0] >= placed.panel[1] || placed.beside[1] <= placed.panel[0]),
      'the slide-out draws the worn piece as a card beside itself',
      JSON.stringify(placed)
    );
    await capture('smoke-beside-panel.png', 'the worn-piece card beside the slide-out');
    for (const type of ['keyDown', 'keyUp']) {
      await cdp('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27
      });
    }
    await gone('.reference-popover');
  }

  /*
   * A shop that sells an item is a **place**, not a word (todo 02).
   *
   * `Sold by: General Store, Newhaven General Store, …` was the client printing
   * an entity as its string representation: the realm knows which room each of
   * those is in, and the only thing anybody wants to do with the answer is go
   * there. Driven end to end here because the join runs in main, crosses on the
   * lookup, and only pays off if the click actually opens the route panel —
   * three seams a unit test covers one of.
   *
   * `torch` is the reported case and the shipped realm places all six of its
   * shops in exactly one room each.
   */
  {
    await detail('torch');
    check(
      await evaluate(`!!document.querySelector('.reference-card .item-strip .chip')`),
      'an item leads with a strip of facts'
    );
    const torch = await itemFace('.reference-card', 'get');
    check(
      copyRx('cards.reference.item.soldByLabel').test(torch),
      'and its Get face names the shops that sell it',
      torch.slice(0, 200)
    );

    const shops = await evaluate(`
      (() => {
        const labels = [...document.querySelectorAll('.reference-card .reference-detail dt')];
        const label = labels.find((dt) => ${copyRx('cards.reference.item.soldByLabel')}.test(dt.innerText));
        const row = label && label.nextElementSibling;
        if (!row) return -1;
        return row.querySelectorAll('button.lookup').length;
      })()
    `);
    check(shops > 0, 'and every shop it can place is a control, not a word', String(shops));

    const opened = await evaluate(`
      (() => {
        const labels = [...document.querySelectorAll('.reference-card .reference-detail dt')];
        const label = labels.find((dt) => ${copyRx('cards.reference.item.soldByLabel')}.test(dt.innerText));
        const button = label && label.nextElementSibling &&
          label.nextElementSibling.querySelector('button.lookup');
        if (!button) return false;
        button.click();
        return true;
      })()
    `);
    check(opened, 'and it can be pressed');
    await waitFor(async () => await evaluate(`!!document.querySelector('.route-panel')`));
    check(
      await evaluate(`!!document.querySelector('.route-panel')`),
      'and pressing one opens the routing dialog on that room, where the walk is chosen'
    );
    /*
     * The head is *resolved*, which is the half a bare pair loses: the panel
     * states the realm's facts about the destination, and a shop that opened it
     * with a blank head would look like the realm had never heard of the place.
     */
    check(
      ((await evaluate(`document.querySelector('.route-panel')?.innerText ?? ''`)) || '').trim()
        .length > 0,
      'with the destination named rather than a blank head'
    );
    // Put it away: everything after this reads the card behind it.
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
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
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.route-panel')`)));
    check(
      !(await evaluate(`!!document.querySelector('.route-panel')`)),
      'and Escape puts the routing dialog away again'
    );
  }

  const hauberk = await detail('chainmail hauberk');
  check(
    copyRx('cards.reference.item.effectsLabel').test(hauberk) &&
      /Stealth/.test(hauberk) &&
      /-5/.test(hauberk),
    'an item states what it does, sign and all',
    hauberk.slice(0, 160)
  );

  /*
   * And what a monster takes and is worth. `giant rat` in the shipped realm is
   * `ac=5 dr=5 mr=30 xp=5 rgn=1 fol=100` — the last of which is the one with a
   * safety consequence, because an automatic retreat cannot escape something that
   * always follows.
   */
  const rat = await detail('giant rat');
  check(
    copyRx('cards.reference.mob.defenceLabel').test(rat) &&
      copyRx('cards.reference.mob.followsLabel').test(rat) &&
      /100%/.test(rat),
    'a monster states its defence and whether it follows you out',
    rat.slice(0, 220)
  );
  await capture('smoke-monster-card-fight.png', 'a monster card on its Fight tab');
  // Both are tiles since 2026-12-01; experience is on the Pays tab since 2026-12-14
  // and wears the race card's label.
  const ratPays = await mobTab('pays');
  check(
    copyRx('cards.reference.mob.regenLabel').test(rat) &&
      copyRx('cards.reference.race.expLabel').test(ratPays),
    'and its regeneration and experience value',
    `${rat.slice(0, 160)} | ${ratPays.slice(0, 160)}`
  );

  /*
   * And **where to find one**, which is the same join as the shop's, made from
   * the monster's side and driven end to end for the same reason: it is built
   * in main, crosses on the lookup, and only pays off if the click opens the
   * route panel.
   *
   * `wounded messenger` is the reported case — `Rooms.NPC` on 1/527, Temple
   * Healer, the row MMUD Explorer prints under *Spawns via* — and the realm
   * places it in exactly one room, which is what makes the name a control
   * rather than a disclosure.
   */
  {
    await detail('wounded messenger');
    const messenger = await mobTab('where');
    check(
      copyRx('cards.reference.mob.livesLabel').test(messenger) && /Temple Healer/.test(messenger),
      'a monster names the room the realm puts it in',
      messenger.slice(0, 260)
    );

    const opened = await evaluate(`
      (() => {
        const labels = [...document.querySelectorAll('.reference-card .reference-detail dt')];
        const label = labels.find((dt) => ${copyRx('cards.reference.mob.livesLabel')}.test(dt.innerText));
        const button = label && label.nextElementSibling &&
          label.nextElementSibling.querySelector('button.lookup');
        if (!button) return false;
        button.click();
        return true;
      })()
    `);
    check(opened, 'and the room is a control, not a word');
    const panel = await readUntil(
      () => evaluate(`document.querySelector('.route-panel')?.innerText ?? ''`),
      (panel) => /Temple Healer/.test(panel)
    );
    check(
      /Temple Healer/.test(panel),
      'and pressing it opens the routing dialog on that room, where the walk is chosen',
      panel.slice(0, 200)
    );
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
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
    await gone('.reference-popover');
  }

  /*
   * A monster the realm scatters is a **choice**, never a button that walks to
   * whichever of 168 rooms the file listed first. The name opens into the
   * addresses under it, and a positive control counts them: a group that failed
   * to open would satisfy "no button that guesses" perfectly.
   */
  {
    await detail('giant rat');
    const scattered = await mobTab('where');
    check(
      copyRx('cards.reference.mob.spawnsLabel').test(scattered),
      'a monster the realm scatters names the places it spawns in',
      scattered.slice(0, 260)
    );
    const before = await evaluate(
      `document.querySelectorAll('.reference-card .spawn-rooms button.lookup').length`
    );
    check(before === 0, 'with its rooms folded away until asked for', String(before));
    const opened = await evaluate(`
      (() => {
        const labels = [...document.querySelectorAll('.reference-card .reference-detail dt')];
        const label = labels.find((dt) => ${copyRx('cards.reference.mob.spawnsLabel')}.test(dt.innerText));
        const button = label && label.nextElementSibling &&
          label.nextElementSibling.querySelector('button.lookup[aria-expanded]');
        if (!button) return false;
        button.click();
        return true;
      })()
    `);
    check(opened, 'and a group of several rooms opens rather than walking to one of them');
    const after = await readUntil(
      () =>
        evaluate(`document.querySelectorAll('.reference-card .spawn-rooms button.lookup').length`),
      (after) => after > 0
    );
    check(after > 0, 'and each room under it is its own control', String(after));
  }

  await capture('smoke-reference-detail.png', 'the realm’s whole answer about a monster');

  // Put it away again: a check that leaves a card on the rail changes what
  // every later assertion about the rail sees.
  await evaluate(`
    (() => {
      const close = document.querySelector('.reference-card .card-close');
      if (close) close.click();
      return true;
    })()
  `);
  // The reference card going is the effect to wait on. `openCard` is an
  // *action* and must never be a probe: called twice, the second call finds the
  // card already open and answers no.
  await gone('.reference-card');

  check(await openCard('inventory', 'cards.inventory.title'), 'Inventory is offered too');
  check(
    await evaluate(`!!document.querySelector('.inventory-card')`),
    'and appears when asked for'
  );

  /*
   * What is carried stays true between `i` commands, from what the server
   * volunteers — the same reasoning as the realm roster and the room's
   * occupants, and free for the same reason.
   */
  check(
    /healing potion/i.test(
      await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`)
    ),
    'and something picked up since the last listing is in it',
    await evaluate(`document.querySelector('.inventory-card')?.innerText?.slice(0, 200) ?? ''`)
  );

  /*
   * The coins are counted per denomination, not collapsed into one number.
   *
   * They were matched by the tracker's own regex and then dropped, on the
   * reasoning that the listing's `Wealth:` line already said it — one number
   * where the listing gives five. The total stays beside them, because it is
   * the *server's* arithmetic: `Wealth:` is a normalised total in copper, which
   * this fixture's 2 199 807 is exactly.
   */
  {
    const purse = await evaluate(
      `document.querySelector('.inventory-card .purse')?.innerText.replace(/\\s+/g, ' ') ?? ''`
    );
    check(/\b2\b/.test(purse) && /\b353\b/.test(purse), 'the purse counts each coin', purse);
    check(/2,199,807/.test(purse), 'and says what the realm makes of them, separated', purse);
    /*
     * One tier for the whole row: `48 plat, 18 g` is two vocabularies, and the
     * row is one sentence. Which tier is *measured* — no pixel constant may
     * exist in this path — so the assertion is that whichever was picked was
     * picked for every denomination at once.
     */
    const names = purse.match(/\d+ ([a-z]+)/g)?.map((part) => part.split(' ')[1]) ?? [];
    const tiers = new Set(
      names.map((name) =>
        name.length === 1
          ? 'short'
          : ['runic', 'platinum', 'gold', 'silver', 'copper'].includes(name)
            ? 'full'
            : 'medium'
      )
    );
    check(
      names.length >= 4 && tiers.size === 1,
      'in one vocabulary, at whichever length fits',
      JSON.stringify({ names, tiers: [...tiers] })
    );
    // Zero is never drawn: the fixture has all five, so nothing here should be
    // a `0`, and a denomination the listing did not name would not appear.
    check(!/\b0 /.test(purse), 'and never draws a denomination it has none of', purse);
    // Printed rather than screenshotted: the card is one row on a scrolling
    // rail, and a shot named for it caught whatever the rail was showing.
    log(`purse: ${purse}`);
  }

  /*
   * The server wrapped that listing mid-item, which is what it does to any
   * inventory long enough. Everything after the fold used to be dropped in
   * silence, and the card showed a character wearing half its kit.
   */
  {
    const carried = await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`);
    const missing = ['padded helm', 'padded gloves', 'padded pants', 'quarterstaff'].filter(
      (item) => !carried.includes(item)
    );
    check(missing.length === 0, 'a wrapped inventory is read whole', missing.join(', '));
    /*
     * The fold ate a space: gluing the halves without one produces an item
     * nobody carries, and `padded gloves(Hands)` is exactly what that looks
     * like. The name and the slot are separate elements on the card, so this
     * asserts the pair rather than one string — the fold is proven by `Hands`
     * having landed against the gloves at all.
     */
    const gloves = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'padded gloves'
        );
        if (!row) return 'no such row';
        return \`\${row.dataset.equipped}|\${row.querySelector('.slot')?.innerText.trim() ?? ''}\`;
      })()
    `);
    check(
      gloves === 'true|Hands',
      'and the item the fold ran through is one item, worn where the listing said',
      gloves
    );
  }

  /*
   * A name clicked on a card opens the realm's answer *beside* the name, not
   * on the rail: a slide-out that is read and put away. The quarterstaff is
   * a weapon, so the detail leads with a weapon's own numbers — that is what
   * "each kind of item gets its own card" means in practice.
   */
  {
    const opened = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'quarterstaff'
        );
        const name = row?.querySelector('button.lookup');
        if (!name) return false;
        name.click();
        return true;
      })()
    `);
    check(opened, 'a carried item is a name that can be clicked');
    await shown('.reference-popover');
    // The whole panel, not only its detail: the name and the realm's word for
    // what kind of thing it is are the panel's *heading* now, beside the pin
    // and the close glyph, so the detail alone no longer says `weapon`.
    const detail = await evaluate(`document.querySelector('.reference-popover')?.innerText ?? ''`);
    check(
      detail.length > 0,
      'and clicking it opens the answer beside the name',
      detail.slice(0, 80)
    );
    check(
      copyRx('cards.reference.item.weapon.damageLabel').test(detail) && /weapon/i.test(detail),
      'which leads with what a weapon is: its damage',
      detail.slice(0, 120)
    );
    check(
      await evaluate(`!!document.querySelector('.reference-popover .reference-detail')`),
      'drawn by the same component the Reference card uses'
    );
    /*
     * The weapon hand holds nothing the pack names, so the card beside the
     * panel says so.
     */
    await waitFor(
      async () => await evaluate(`!!document.querySelector('.reference-beside:not(.inline)')`)
    );
    const besidePanel = await evaluate(`
      (() => {
        const panel = document.querySelector('.reference-popover')?.getBoundingClientRect();
        const beside = document.querySelector('.reference-beside:not(.inline)')?.getBoundingClientRect();
        if (!panel || !beside) return null;
        return { panel: [panel.left, panel.right], beside: [beside.left, beside.right], inline: !!document.querySelector('.reference-popover .reference-beside') };
      })()
    `);
    check(
      besidePanel !== null &&
        !besidePanel.inline &&
        (besidePanel.beside[0] >= besidePanel.panel[1] ||
          besidePanel.beside[1] <= besidePanel.panel[0]),
      'with nothing in the weapon hand, the card beside the slide-out says so',
      JSON.stringify(besidePanel)
    );
    /*
     * A panel that grows after it was placed stays inside the window (user,
     * 2026-12-02): a picture or a late row made an item's panel taller and
     * its foot went under the window's edge. A filler stands in for the
     * growth, tall enough that the panel only fits once it has moved up.
     */
    const grew = await evaluate(`
      (() => {
        const panel = document.querySelector('.reference-popover');
        if (!panel) return null;
        const before = panel.offsetHeight;
        const filler = document.createElement('div');
        filler.setAttribute('data-smoke-filler', '');
        filler.style.flex = '0 0 auto';
        filler.style.height = Math.max(0, window.innerHeight - 40 - before) + 'px';
        panel.style.maxHeight = 'none';
        panel.append(filler);
        const top = panel.getBoundingClientRect().top;
        const after = panel.offsetHeight;
        // Whether the foot went past the window, which is what the panel must undo.
        return { before, after, top, past: top + after > window.innerHeight };
      })()
    `);
    const inside = await waitFor(async () =>
      evaluate(`
        (() => {
          const box = document.querySelector('.reference-popover')?.getBoundingClientRect();
          return !!box && box.top >= 0 && box.bottom <= window.innerHeight;
        })()
      `)
    );
    check(
      grew !== null && grew.after > grew.before && grew.past && inside,
      'a slide-out that grows after it opened moves to stay inside the window',
      JSON.stringify(grew)
    );
    await evaluate(`
      (() => {
        const panel = document.querySelector('.reference-popover');
        panel?.querySelector('[data-smoke-filler]')?.remove();
        if (panel) panel.style.maxHeight = '';
        return true;
      })()
    `);
    /*
     * The panel's three switches (user, 2026-11-09): Auto-collect and Auto-buy
     * together draw the figures and the shop, each on its label's line.
     * Pictured, because the rows sliding off their labels is what a reader
     * sees first and a text check does not. Switched off again after.
     */
    const press = (which) =>
      evaluate(`(() => {
        const button = document.querySelector('.reference-popover [data-automation="${which}"]');
        button?.click();
        return !!button;
      })()`);
    await itemFace('.reference-popover', 'auto');
    check(
      (await evaluate(
        `document.querySelector('.reference-popover [data-automation="collect"]')?.getAttribute('aria-pressed') ?? 'missing'`
      )) === 'false',
      'the item panel offers Auto-collect, off for an item not kept'
    );
    await press('collect');
    await shown('.reference-popover .supply-count');
    check(await press('buy'), 'and Auto-buy beside it');
    await waitFor(
      async () =>
        (await evaluate(`document.querySelectorAll('.reference-popover .supply-count').length`)) ===
        2
    );
    const drift = await evaluate(`(() => {
      const labels = [...document.querySelectorAll('.reference-popover .readout > dt')];
      return Math.max(0, ...labels.slice(0, 3).map((label) => {
        const value = label.nextElementSibling;
        return value ? Math.abs(label.getBoundingClientRect().top - value.getBoundingClientRect().top) : 99;
      }));
    })()`);
    check(drift <= 4, 'and each switch row sits on its label', `${drift}px`);
    await capture('smoke-item-panel.png', 'the item panel with Auto-collect and Auto-buy on');
    await press('collect');
    await waitFor(
      async () => !(await evaluate(`!!document.querySelector('.reference-popover .supply-count')`))
    );
    check(
      !(await evaluate(`!!document.querySelector('.reference-card')`)) ||
        (await evaluate(`document.querySelectorAll('.reference-card').length`)) ===
          (await evaluate(`document.querySelectorAll('.rail .reference-card').length`)),
      'and no card was put on the rail to do it'
    );
    // Escape closes it, and the caret never left the game.
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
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
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.reference-popover')`)));
    check(
      !(await evaluate(`!!document.querySelector('.reference-popover')`)),
      'and Escape puts it away'
    );
    // The caret coming back, which the panel hands over as it goes rather than
    // in the turn it unmounted. Its control is the wait above: the panel was
    // there, and it is not now.
    await waitFor(async () => evaluate(`!!document.activeElement?.closest('.terminal-cell')`));
    check(
      await evaluate(`!!document.activeElement?.closest('.terminal-cell')`),
      'with the caret still in the terminal'
    );
  }

  /*
   * The console and the chrome are two surfaces, and the console printing is
   * not news in the chrome.
   *
   * Clicking `sandals` opened the realm's answer beside it, and the next line
   * the game printed took the answer away again. `ReferencePopover` dismissed
   * on any captured scroll, and a scroll listener has to be captured at the
   * window to hear a scrolling element at all — so every scroller in the
   * client arrived at that handler, the loudest of them being a pinned
   * terminal under xterm 5, which scrolled to the bottom on each write and
   * fired a real DOM event doing it (xterm 6 redraws and fires none). In a MUD
   * that is a panel nobody can read.
   *
   * Driven from the socket rather than from a synthetic event, because the
   * whole claim is about what real output does. The positive control is at the
   * bottom: a scroll of the pack's *own* scroller still closes it, so this
   * cannot pass by nothing dismissing anything ever again.
   */
  {
    const reopen = async () => {
      const opened = await evaluate(`
        (() => {
          const row = [...document.querySelectorAll('.carried tbody tr')].find(
            (li) => li.querySelector('.what')?.innerText.trim() === 'quarterstaff'
          );
          const name = row?.querySelector('button.lookup');
          if (!name) return false;
          name.click();
          return true;
        })()
      `);
      await shown('.reference-popover');
      return opened && (await evaluate(`!!document.querySelector('.reference-popover')`));
    };
    check(await reopen(), 'the answer opens again for the two-surface check');

    // At the live edge first: a console held back does not scroll on output,
    // and earlier checks leave it backscrolled. Its button going is the effect.
    await evaluate(`(document.querySelector('.jump-latest')?.click(), true)`);
    await gone('.jump-latest');

    // The trigger, observed: the game's eight lines framed, and a frame drawn after them.
    const torchlit = await hostSays(
      () =>
        liveSockets[0]?.write(
          Buffer.from(
            Array.from(
              { length: 8 },
              (_, i) => `\x1b[0;37mThe torchlight flickers. (two-surface ${i})\x1b[0m\r\n`
            ).join(''),
            'latin1'
          )
        ),
      /two-surface 7/
    );
    await painted();
    check(
      torchlit?.some((line) => /two-surface 7/.test(String(line.plain ?? ''))) === true,
      'the game prints eight lines, the output that used to close it',
      `sockets=${liveSockets.length}`
    );
    check(
      await evaluate(`!!document.querySelector('.reference-popover')`),
      'and the answer beside the item is still there afterwards'
    );
    check(
      await evaluate(`!!document.activeElement?.closest('.terminal-cell')`),
      'with the caret still in the terminal, which never went anywhere'
    );

    /*
     * The positive control. A scroll of the list the name sits in *does* move
     * the name, so it does close the panel — without this, the checks above
     * would pass just as well if the panel had stopped dismissing entirely.
     */
    const moved = await evaluate(`
      (() => {
        const scroller = document.querySelector('.inventory-card .scroller');
        if (!scroller) return false;
        scroller.dispatchEvent(new Event('scroll'));
        return true;
      })()
    `);
    check(moved, 'the pack has a scroller of its own to move the row with');
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.reference-popover')`)));
    check(
      !(await evaluate(`!!document.querySelector('.reference-popover')`)),
      'and scrolling that does put the answer away, because the name moved'
    );
  }

  /*
   * The panel is a thing you can arrange: as wide as the room beside the name,
   * moved, pinned, and resized.
   *
   * Every one of these is geometry, so nothing but geometry can check it — and
   * three of the four are gestures, so they are driven with real pointer events
   * for the reason the card drag already is: the whole risk in a gesture is the
   * hit-testing, and a check that calls the handler skips the only part that can
   * be wrong.
   */
  {
    /**
     * The smallest a panel may be dragged to, as `internal.yaml` ships it.
     *
     * From the template the smoke home copies, never restated: that file is a
     * scratchpad somebody edits to experiment, and a number written into this
     * harness would make an experiment somewhere else fail here.
     */
    const template = fs.readFileSync('resources/config/internal.yaml', 'utf8');
    const templateNumber = (key) =>
      Number(new RegExp(`^\\s*${key}:\\s*(\\d+)`, 'm').exec(template)?.[1]);
    const FLOOR = {
      width: templateNumber('popoverWidthMin'),
      height: templateNumber('popoverMinHeight')
    };
    const openPanel = async () => {
      const opened = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'quarterstaff'
        );
        const name = row?.querySelector('button.lookup');
        if (!name) return false;
        name.click();
        return true;
      })()
    `);
      await shown('.reference-popover');
      return opened && (await evaluate(`!!document.querySelector('.reference-popover')`));
    };
    const panelBox = async () =>
      JSON.parse(
        await evaluate(`
        (() => {
          const el = document.querySelector('.reference-popover');
          if (!el) return 'null';
          const b = el.getBoundingClientRect();
          return JSON.stringify({
            top: Math.round(b.top), left: Math.round(b.left),
            width: Math.round(b.width), height: Math.round(b.height),
            pinned: el.dataset.pinned === 'true'
          });
        })()
      `)
      );
    const gripBox = async (selector) =>
      JSON.parse(
        await evaluate(`
        (() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return 'null';
          const b = el.getBoundingClientRect();
          return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
        })()
      `)
      );
    const dragBy = async (from, dx, dy) => {
      const was = await panelBox();
      await cdp('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: from.x,
        y: from.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
        pointerType: 'mouse'
      });
      // Two moves, so the gesture is a drag rather than a jump: a single event
      // would pass even if the handler only ever read the last position.
      for (const step of [0.5, 1]) {
        await cdp('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: from.x + dx * step,
          y: from.y + dy * step,
          button: 'left',
          buttons: 1,
          pointerType: 'mouse'
        });
        await sleep(60);
      }
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: from.x + dx,
        y: from.y + dy,
        button: 'left',
        buttons: 0,
        clickCount: 1,
        pointerType: 'mouse'
      });
      /*
       * The box the drag moved, and then the box holding still. Every caller
       * reads it next and asserts *where* it ended up — moved onto a corner,
       * made bigger, shrunk back onto its floor — and the release is not the
       * last word on that: the panel is clamped into the window after it, which
       * moved the left edge eight pixels after the pointer had gone.
       */
      await readUntil(panelBox, (now) => JSON.stringify(now) !== JSON.stringify(was));
      await stable(panelBox, 3, 25);
    };

    check(await openPanel(), 'the answer opens again, to be arranged');
    /*
     * Where it settled, not where it mounted. The panel is placed against the
     * name it answers for, by an effect that measures after the first paint, so
     * a box read in the turn it appeared is eight pixels from the box it ends
     * up with — and the drag below is aimed by subtracting this from a target.
     */
    const first = await stable(panelBox);
    /*
     * Wider than the 300px it was fixed at, and never wider than the ceiling in
     * `internal.yaml`. The floor is the check that matters: a panel this narrow
     * turned a monster's sentence into a column one word wide and twenty lines
     * tall, and then scrolled the answer below its own fold.
     */
    check(
      first !== null && first.width > 300 && first.width <= 560,
      'and is drawn as wide as the room beside the name allows',
      JSON.stringify(first)
    );

    /*
     * Moved: take it by the grip in its heading and it follows the pointer.
     *
     * Dragged to a *place* rather than by an offset, and that place is the top
     * left of the window — so the move cannot be clamped by an edge, which
     * would otherwise make this pass or fail on wherever the pack happened to
     * put the panel; and the resize below then starts from a corner with the
     * whole window in front of it.
     */
    /*
     * Well inside the window on both axes rather than into its corner. The
     * client clamps a dragged panel a margin in from the box it floats over
     * (`popoverMargin`, and the box is not the window), so a corner target is
     * a target the panel is *right* to refuse — it landed eight pixels off and
     * this check called a drag that worked broken. What is being asserted is
     * that the grip moves the panel to where it was dragged, which a place
     * nothing clamps says better.
     */
    const TARGET = { top: 120, left: 160 };
    const grip = await gripBox('.reference-popover .popover-grip');
    check(grip !== null, 'the panel wears a grip in its heading', JSON.stringify(grip));
    if (grip !== null && first !== null) {
      const at = await stable(panelBox);
      await dragBy(
        await gripBox('.reference-popover .popover-grip'),
        TARGET.left - at.left,
        TARGET.top - at.top
      );
      const moved = await panelBox();
      /*
       * Within a few pixels rather than to the pixel, and the slack is a
       * measurement rather than a guess: **the panel settles up to eight
       * pixels right of where the pointer left it**, every time, on the left
       * axis only. A panel is placed by a coordinate the client stores and
       * measured here by the box it renders into, and the two are not the same
       * number while it is still being re-placed against its anchor. The claim
       * is that the grip takes the panel where it is dragged, which four
       * hundred pixels of travel says whichever end of eight it lands on; a
       * drag that did nothing, or went the wrong way, still fails.
       *
       * The eight is worth someone looking at — a panel grabbed and released
       * without moving walks right by it — but it is the client's, not this
       * harness's, and it is the same before and after todo 14.
       */
      check(
        moved !== null && Math.abs(moved.left - TARGET.left) <= 12,
        'dragging that grip moves the panel',
        JSON.stringify({ at, moved })
      );
      check(
        moved !== null && Math.abs(moved.top - TARGET.top) <= 12,
        'in both directions',
        JSON.stringify({ at, moved })
      );
      /*
       * And taking hold of it keeps it. A panel somebody has arranged that
       * vanished on the next click anywhere would throw the arrangement away —
       * the reason a card dragged off the rail is exempt from the group toggles.
       */
      check(
        moved !== null && moved.pinned === true,
        'and moving it pins it',
        JSON.stringify(moved)
      );
    }

    /*
     * Pinned, it survives a click on the console — the exact press that used to
     * put it away, and still does when it is not pinned (checked below, which is
     * this one's positive control).
     */
    await evaluate(`
    (() => {
      const cell = document.querySelector('.terminal-cell');
      if (!cell) return false;
      const b = cell.getBoundingClientRect();
      cell.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, clientX: b.left + 40, clientY: b.top + 40
      }));
      return true;
    })()
  `);
    await waitFor(async () => await evaluate(`!!document.querySelector('.reference-popover')`));
    check(
      await evaluate(`!!document.querySelector('.reference-popover')`),
      'a pinned panel stays open when you click elsewhere'
    );

    // Resized from the corner, with the floor from `internal.yaml` holding.
    const corner = await gripBox('.reference-popover .popover-sizer');
    const before = await panelBox();
    check(corner !== null, 'and wears a corner to resize it by', JSON.stringify(corner));
    if (corner !== null && before !== null) {
      await dragBy(corner, 60, 70);
      const bigger = await panelBox();
      check(
        bigger !== null && bigger.width >= before.width + 50 && bigger.height >= before.height + 50,
        'dragging that corner resizes it',
        JSON.stringify({ before, bigger })
      );
      // The floor: dragged far past it, it stops rather than disappearing.
      const again = await gripBox('.reference-popover .popover-sizer');
      if (again !== null) {
        await dragBy(again, -900, -900);
        const floored = await panelBox();
        /*
         * Read off the shipped template rather than restated here. The smoke
         * home copies that file, and it is also the one somebody hand-edits to
         * experiment — a floor written into this harness turns an experiment
         * with an unrelated key into a red gate in a file that has nothing to
         * do with what changed.
         */
        check(
          floored !== null && floored.width === FLOOR.width && floored.height === FLOOR.height,
          'and stops at the size the template calls the floor',
          JSON.stringify({ floored, FLOOR })
        );
      }
    }

    // Escape still puts a pinned panel away: pinning is not a panel you cannot
    // get rid of.
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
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
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.reference-popover')`)));
    check(
      !(await evaluate(`!!document.querySelector('.reference-popover')`)),
      'and Escape still puts a pinned panel away'
    );

    /*
     * The positive control for the pin. An *unpinned* panel must still go on a
     * click elsewhere, or every check above would pass just as well if the panel
     * had simply stopped dismissing.
     */
    check(await openPanel(), 'a fresh panel opens unpinned');
    check((await panelBox())?.pinned === false, 'and says so', JSON.stringify(await panelBox()));
    await evaluate(`
    (() => {
      const cell = document.querySelector('.terminal-cell');
      if (!cell) return false;
      const b = cell.getBoundingClientRect();
      cell.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, clientX: b.left + 40, clientY: b.top + 40
      }));
      return true;
    })()
  `);
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.reference-popover')`)));
    check(
      !(await evaluate(`!!document.querySelector('.reference-popover')`)),
      'and a click elsewhere still closes one that is not pinned'
    );
  }

  /*
   * Every card's controls live down its right edge: close at the top, the
   * settings gear directly under it, the pin where the card has one, then
   * copy and whatever the card itself offers. The button is enough here: the
   * clipboard is written in main. The Map card is a picture and has no copy
   * (the user's ask, 2026-09-27).
   */
  check(
    await evaluate(
      `[...document.querySelectorAll('.rail .card')].every((c) =>
        !!c.querySelector('.card-side .card-close') &&
        !!c.querySelector('.card-side .card-action[data-action="settings"]') &&
        (c.classList.contains('map-card') ||
          !!c.querySelector('.card-side .card-action[data-action="copy"]')))`
    ),
    'every card on the rail has close, settings and copy in its action column'
  );
  check(
    await evaluate(
      `!!document.querySelector('.rail .map-card') &&
        !document.querySelector('.rail .map-card .card-action[data-action="copy"]')`
    ),
    'the Map card has no copy in its action column'
  );

  /*
   * And the order is the same on every card, so a control is learned once.
   * Read off the buttons as laid out rather than off the array that built
   * them: the fold below can only be judged against what is actually drawn.
   */
  check(
    await evaluate(
      `[...document.querySelectorAll('.rail .card')].every((c) => {
        const ids = [...c.querySelectorAll('.card-side .card-action')]
          .map((b) => b.getAttribute('data-action'))
          .filter((id) => ['close', 'settings', 'pin', 'copy'].includes(id));
        const wanted = ['close', 'settings', 'pin', 'copy'].filter((id) => ids.includes(id));
        return ids.join(',') === wanted.join(',');
      })`
    ),
    'and they are in one order on every card: close, settings, pin, copy'
  );

  /*
   * **Nothing folds while it fits.** The count that used to decide this was
   * five, so a card with room for nine hid four behind a kebab — a control
   * that is not there at the moment it is reached for. It is measured now, and
   * a rail card is far taller than its handful of glyphs.
   *
   * The positive control matters more than the assertion: a column that failed
   * to render at all would satisfy "no kebab" perfectly, so the same pass
   * counts the glyphs that *are* drawn.
   */
  const columns = await evaluate(
    `JSON.stringify([...document.querySelectorAll('.rail .card')].map((c) => ({
      drawn: c.querySelectorAll('.card-side .card-action').length,
      folded: !!c.querySelector('.card-side .card-action[data-action="more"]')
    })))`
  );
  const sides = JSON.parse(String(columns ?? '[]'));
  check(
    sides.length > 0 && sides.every((side) => side.drawn >= 3 && !side.folded),
    'and no card folds its column into a kebab while its glyphs fit',
    JSON.stringify(sides)
  );

  /*
   * **And nothing is drawn that does not fit.** The docked toolbar is one band
   * tall, so its column has room for exactly one glyph, and the kebab was
   * drawn under it anyway, clipped in half by the card's own `overflow`
   * (todo 00, 2026-09-12, with the screenshot). A control clipped in half is a
   * control that is not there.
   *
   * Measured, not counted: the last glyph's own box against the card's, so
   * this cannot pass on a column that rendered nothing (`drawn` is the
   * positive control). The toolbar stays above the console (user,
   * 2026-11-02), so neither close, roll nor the grip is drawn on it.
   */
  const toolbarColumn = await evaluate(
    `JSON.stringify((() => {
      const card = document.querySelector('.dock .toolbar-card');
      if (!card) return null;
      const box = card.getBoundingClientRect();
      const glyphs = [...card.querySelectorAll('.card-side .card-action')];
      return {
        drawn: glyphs.length,
        close: glyphs.some((b) => b.classList.contains('card-close')),
        grip: card.querySelector('.card-grip') !== null,
        roll: card.querySelector('.card-roll') !== null,
        more: glyphs.some((b) => b.getAttribute('data-action') === 'more'),
        over: glyphs.filter((b) => b.getBoundingClientRect().bottom > box.bottom + 0.5).length
      };
    })())`
  );
  const toolbarSide = JSON.parse(String(toolbarColumn ?? 'null'));
  check(
    toolbarSide !== null &&
      toolbarSide.drawn >= 1 &&
      !toolbarSide.close &&
      !toolbarSide.grip &&
      !toolbarSide.roll &&
      toolbarSide.over === 0,
    'and the docked toolbar draws only the glyphs that fit inside it, with no close, grip or roll',
    JSON.stringify(toolbarSide)
  );

  /*
   * What a card is set to, opened from its own gear.
   *
   * The palettes offered are one half of the registry at a time, the client's
   * own half first, behind a Dark/Light switch; either half may be worn. The
   * checkbox is offered only for a card that can be empty. Both are asserted
   * on the Combat card, which is one of the five that can.
   */
  {
    await evaluate(
      `(document.querySelector('.combat-card .card-action[data-action="settings"]')?.click(), true)`
    );
    await shown('.card-settings');
    const panel = JSON.parse(
      await evaluate(`
        (() => {
          const p = document.querySelector('.card-settings');
          if (!p) return JSON.stringify({ open: false });
          return JSON.stringify({
            open: true,
            palettes: p.querySelectorAll('.palette-pick').length,
            active: p.querySelector('.palette-pick[data-active="true"]')?.innerText.trim() ?? '',
            check: !!p.querySelector('input[type="checkbox"]')
          });
        })()
      `)
    );
    check(panel.open === true, 'the gear opens the card settings panel', JSON.stringify(panel));
    /* Eight themes of the appearance in force, plus "follow the client". */
    check(
      panel.palettes >= 7,
      'and offers a palette per theme of the mode the client is in',
      JSON.stringify(panel)
    );
    check(
      isCopy(panel.active, 'cards.settings.followsClientShort'),
      'with the client theme the one in force until somebody chooses otherwise',
      JSON.stringify(panel)
    );
    check(
      panel.check === true,
      'and the hide-while-empty switch, because Combat is a card that can be empty',
      JSON.stringify(panel)
    );

    /*
     * The other half is one press away, and a palette from it is worn as
     * readily as one from the client's own half (todo 04, 2026-10-03).
     */
    const otherHalf = await evaluate(`
      (() => {
        const other = document.querySelector('.card-settings .palette-half:not([data-active="true"])');
        if (!other) return '';
        other.click();
        return other.getAttribute('data-half') ?? '';
      })()
    `);
    check(otherHalf.length > 0, 'the panel switches to the other half of the palettes');
    await waitFor(async () =>
      evaluate(
        `document.querySelector('.card-settings .palette-half[data-active="true"]')?.getAttribute('data-half') === ${JSON.stringify(otherHalf)}`
      )
    );

    /*
     * Choosing a palette repaints that card and no other. The whole point of a
     * per-card theme is that it is per card: a picker that wrote the root's
     * tokens would repaint the rail and nothing on screen would say why.
     */
    const painted = JSON.parse(
      await evaluate(`
        (() => {
          const picks = [...document.querySelectorAll('.card-settings .palette-pick')];
          const other = picks[2];
          if (!other) return JSON.stringify({ picked: false });
          other.click();
          return JSON.stringify({ picked: true });
        })()
      `)
    );
    check(painted.picked === true, 'a palette can be chosen from the panel');
    // The card wearing it, which is the whole of what a pick does and what
    // every reading below is of.
    await waitFor(async () =>
      evaluate(
        `(document.querySelector('.combat-card')?.getAttribute('data-card-theme') ?? '').length > 0`
      )
    );
    const scoped = JSON.parse(
      await evaluate(`
        (() => {
          const combat = document.querySelector('.combat-card');
          const vitals = document.querySelector('.vitals-card');
          return JSON.stringify({
            worn: combat?.getAttribute('data-card-theme') ?? '',
            scheme: combat ? getComputedStyle(combat).colorScheme : '',
            fill: combat ? getComputedStyle(combat).backgroundColor : '',
            others: vitals ? vitals.getAttribute('data-card-theme') : null,
            othersFill: vitals ? getComputedStyle(vitals).backgroundColor : ''
          });
        })()
      `)
    );
    check(
      scoped.worn.length > 0,
      'and the card says which palette it is wearing',
      JSON.stringify(scoped)
    );
    check(
      scoped.scheme === otherHalf,
      "and its controls are painted for the palette's half",
      JSON.stringify(scoped)
    );
    check(
      scoped.others === null,
      'while every other card on the rail is untouched',
      JSON.stringify(scoped)
    );
    /*
     * The fill is the check that earns its place. `--glass-fill` is *composed*
     * from `--ink-card`, and a custom property's `var()` is substituted where
     * it is declared — so a card that overrode `--ink-card` and nothing else
     * would keep the root's fill and repaint only its text. Nothing about the
     * markup says so; only the computed background does.
     */
    check(
      scoped.fill.length > 0 && scoped.fill !== scoped.othersFill,
      "and its fill is the chosen palette, not the client's",
      JSON.stringify(scoped)
    );
    await capture('smoke-card-settings.png', 'a card wearing a palette of its own');

    // Back to following the client, so the picture the rest of the run takes
    // is the client's own theme rather than whatever this check picked. The
    // gear toggles, which is the only close that works from a script: the
    // click-away listens for `pointerdown`, and `.click()` raises none.
    await evaluate(`(document.querySelector('.card-settings .palette-pick')?.click(), true)`);
    // Following the client again: the card gives the palette back up.
    await waitFor(async () =>
      evaluate(
        `(document.querySelector('.combat-card')?.getAttribute('data-card-theme') ?? '').length === 0`
      )
    );
    await evaluate(
      `(document.querySelector('.combat-card .card-action[data-action="settings"]')?.click(), true)`
    );
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.card-settings')`)));
    check(
      !(await evaluate(`!!document.querySelector('.card-settings')`)),
      'and the gear closes the panel it opened'
    );
    check(
      !(await evaluate(`!!document.querySelector('.combat-card[data-card-theme]')`)),
      'and the card is back on the client theme, leaving nothing stored'
    );
  }

  /*
   * And what the realm says the things on the *floor* are worth.
   *
   * The same index the pack uses, asked a different question: on the floor the
   * question is "is this worth taking", so the figure is the price; in the pack
   * it is "what do I drop", so the figure there is the weight. One number each,
   * because a row carrying both answers neither at a glance.
   */
  {
    const floor = await evaluate(`
      (() => {
        const dd = document.querySelector('.room-card .floor');
        if (!dd) return 'no floor list';
        return JSON.stringify({
          text: dd.innerText.replace(/\\s+/g, ' ').trim(),
          prices: [...dd.querySelectorAll('.price')].map((p) => p.innerText.trim())
        });
      })()
    `);
    check(
      /"prices":\["5"\]/.test(floor),
      'something on the floor says what the realm says it is worth',
      floor
    );
    /*
     * And exactly one figure, not two: the newbie manual is the realm's own
     * furniture (placed at 1/2140, Newhaven's Village Entrance, `Gettable` 0),
     * so *worth taking* has no answer there and it says so instead of quoting
     * a price.
     */
    check(
      new RegExp(`newbie manual ${escapeRegExp(copy('cards.room.fixedChip'))}`, 'i').test(floor) &&
        !/"0"/.test(floor),
      'and puts no price on what nobody can pick up',
      floor
    );
  }

  /*
   * What the realm says each one weighs.
   *
   * The encumbrance meter above says 500 of 3,360 and could never say *what is
   * heavy*, which is the only question it is consulted for — the one that
   * decides what to drop. The realm has the answer for about 1,650 items and
   * the client already ships it, so this costs no command and no round trip to
   * the server.
   */
  {
    const weights = await evaluate(`
      (() => {
        const rows = [...document.querySelectorAll('.carried tbody tr')].map((li) => [
          li.querySelector('.what')?.innerText.trim() ?? '',
          // Empty is the same claim as absent here: the column exists for every
          // row and holds nothing for a name the realm cannot place.
          li.querySelector('.weight')?.innerText.trim() || null
        ]);
        return JSON.stringify(Object.fromEntries(rows));
      })()
    `);
    check(
      /"padded boots":"40"/.test(weights) && /"quarterstaff":"100"/.test(weights),
      'each carried item says what the realm says it weighs',
      weights.slice(0, 160)
    );
    /*
     * And absent, not zero, for a name the realm cannot place — which is most
     * of what a monster drops. A `0` would be a claim the data does not make,
     * the same rule the meter follows when no maximum has arrived.
     */
    check(
      /"a healing potion":null/.test(weights),
      'and says nothing at all about one it cannot place',
      weights.slice(0, 160)
    );
  }

  /*
   * A hundred items is not a list, it is a haystack.
   *
   * The pack is the listing on this client whose length the player least
   * controls, so it is the one that grew a find field and a row of chips for
   * what the realm says a thing *is*. All of it is exercised here through the
   * real controls, because every part of it is a claim about what somebody can
   * see: a query that narrows nothing, a chip that hides nothing, or a card
   * that quietly stays filtered are all the same failure — a card lying about
   * what is being carried.
   */
  {
    const rows = () =>
      evaluate(
        `[...document.querySelectorAll('.carried tbody tr .what')].map((w) => w.innerText.trim()).join('|')`
      );
    const before = await rows();
    check(before.split('|').length > 3, 'the pack has enough in it to need finding', before);

    /*
     * The find row is behind the search glyph in the action column (todo 06),
     * so the positive control is that it is *not* there until it is asked for.
     * A whole row standing open above the listing was a row spent on a question
     * nobody was asking.
     */
    check(
      (await evaluate(`!!document.querySelector('.inventory-card .table-find input')`)) === false,
      'the pack keeps no find row open until one is asked for'
    );
    check(
      await evaluate(`
        (() => {
          const glyph = document.querySelector('.inventory-card [data-action="find"]');
          if (!glyph) return false;
          glyph.click();
          return true;
        })()
      `),
      'and the action column offers a search glyph'
    );
    await readUntil(
      () => evaluate(`!!document.querySelector('.inventory-card .table-find input')`),
      (there) => there === true
    );

    // Typed into the field the way a person types into it, so the caret has to
    // be able to get there at all.
    const typed = await evaluate(`
      (() => {
        const input = document.querySelector('.inventory-card .table-find input');
        if (!input) return false;
        input.focus();
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, 'boots');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    check(typed, 'the pack has a find field');
    const found = await readUntil(
      () => rows(),
      (found) => found === 'padded boots'
    );
    check(
      found === 'padded boots',
      'and typing into it leaves only what was asked for',
      found.slice(0, 120)
    );

    /*
     * And it says what it is hiding. Filters are remembered per character, so a
     * pack narrowed a fortnight ago opens narrowed — `3 of 40` and a way back
     * are what keep that from being a card that lies.
     */
    const count = await evaluate(
      `document.querySelector('.inventory-card .table-count > span')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`
    );
    check(
      sentence('table.narrowedCount', { shown: 1 }, { ...CASE_BLIND, fill: '\\d+' }).test(count),
      'a narrowed table states both figures',
      count
    );

    /*
     * And the way out that can be *seen*: the clear inside the field.
     *
     * Escape below is the keyboard's answer and stays the faster one; this is
     * the one somebody arriving with the mouse already in their hand can find.
     * Three claims, and the geometry is the one a stylesheet can break silently:
     * the glyph has to sit inside the field, at its trailing edge, over the
     * its own box beside the input rather than over it, and it keeps that box
     * while the field is empty so nothing changes width the first time somebody
     * types.
     */
    const clearBox = await evaluate(
      `
      (() => {
        const hold = document.querySelector('.inventory-card .table-find .field-hold');
        const input = hold?.querySelector('input');
        const clear = hold?.querySelector('.field-clear');
        if (!hold || !input || !clear) return null;
        const f = input.getBoundingClientRect();
        const c = clear.getBoundingClientRect();
        return {
          // Beside the field, not over it: the glyph starts where the input
          // ends. An overlay is what this replaced, and what let the caret run
          // under it.
          beside: c.left >= f.right - 1,
          inside: c.left >= hold.getBoundingClientRect().left,
          trailing: c.right <= hold.getBoundingClientRect().right + 1
        };
      })()
    `
    );
    check(clearBox !== null, 'a find field with something in it offers a clear');
    check(
      clearBox?.inside === true && clearBox?.trailing === true,
      'and the clear sits inside the field, at its trailing edge',
      JSON.stringify(clearBox)
    );
    check(
      clearBox?.beside === true,
      'beside the text rather than over it, so the caret never runs under it',
      JSON.stringify(clearBox)
    );

    const clicked = await evaluate(`
      (() => {
        const clear = document.querySelector('.inventory-card .table-find .field-clear');
        if (!clear) return false;
        clear.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        clear.click();
        return true;
      })()
    `);
    check(clicked, 'the clear can be pressed');
    await waitFor(async () => (await rows()) === before);
    check((await rows()) === before, 'and pressing it gives the whole pack back');
    /*
     * It empties the field; it does not *move* the keyboard. `keepFocus` on
     * mousedown is why: the caret was put in this field to type into it, and a
     * clear that took it away — or, from the game, one that grabbed it — would
     * break the focus policy from the direction nobody expects.
     */
    const afterClear = await focusPath();
    check(/INPUT/.test(afterClear), 'leaving the caret where it was', afterClear);
    const hiddenWhenEmpty = await evaluate(
      `document.querySelector('.inventory-card .table-find .field-clear')?.dataset.empty === 'true'`
    );
    // Hidden, not removed: it keeps its box, so the field does not change width
    // the first time somebody types in it.
    check(hiddenWhenEmpty, 'and an empty field offers no clear');

    // Typed again, so Escape below still has something to clear.
    await evaluate(`
      (() => {
        const input = document.querySelector('.inventory-card .table-find input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, 'boots');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    await valued('.inventory-card .table-find input', 'boots');

    /*
     * Escape means done, once: what was typed is cleared and the caret is back
     * in the game. Two meanings on two presses would be a mode.
     */
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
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
    await waitFor(async () => (await rows()) === before);
    check((await rows()) === before, 'Escape gives the whole pack back');
    await waitFor(async () => (await focusPath()) === 'terminal');
    await waitFor(async () => (await focusPath()) === 'terminal');
    check((await focusPath()) === 'terminal', 'and hands the caret back to the game');

    /*
     * The chips are the realm's own item types, which cost no command: the
     * kinds come out of the shipped realm file with the weights.
     */
    const chips = await evaluate(
      `[...document.querySelectorAll('.inventory-card .table-facets .chip')].map((c) => c.innerText.replace(/\\s+/g, ' ').trim()).join('|')`
    );
    check(/armour/i.test(chips) && /weapon/i.test(chips), 'the pack is filtered by kind', chips);

    const hid = await evaluate(`
      (() => {
        const chip = [...document.querySelectorAll('.inventory-card .table-facets .chip')].find(
          (c) => /^armour/i.test(c.innerText.trim())
        );
        if (!chip) return false;
        chip.click();
        return true;
      })()
    `);
    check(hid, 'and a kind can be put away');
    const without = await readUntil(
      () => rows(),
      (without) => !without.includes('padded boots') && without.includes('quarterstaff')
    );
    check(
      !without.includes('padded boots') && without.includes('quarterstaff'),
      'which hides that kind and leaves the rest',
      without.slice(0, 160)
    );
    await waitFor(async () => (await focusPath()) === 'terminal');
    check(
      (await focusPath()) === 'terminal',
      'and the caret never left the game to do it',
      await focusPath()
    );

    // Show all is the way back, and it clears every filter rather than the one
    // the pointer happens to be near.
    await evaluate(
      `(document.querySelector('.inventory-card .table-count button')?.click(), true)`
    );
    await waitFor(async () => (await rows()) === before);
    check((await rows()) === before, 'and Show all puts every row back');
    check(
      (await evaluate(`!!document.querySelector('.inventory-card .table-count')`)) === false,
      'after which the card stops saying it is hiding anything'
    );

    /*
     * Sorting: the column the card is consulted for. Third click is the one
     * worth proving — a table that could only be sorted would have thrown the
     * listing's own order away with no way to ask for it back.
     */
    const sortBy = async (label) =>
      evaluate(`
        (() => {
          const th = document.querySelector('.carried thead th[data-column="${label}"]');
          if (!th) return false;
          th.querySelector('button.sort').click();
          return true;
        })()
      `);
    check(await sortBy('weight'), 'a column can be sorted by');
    // The column saying it is sorted, which is the click's own effect and what
    // the reading below is of. `aria-sort` is the table's answer, not a guess
    // about which order the rows should have come out in.
    await waitFor(async () =>
      evaluate(`
        [...document.querySelectorAll('.carried thead th')].some(
          (h) => h.dataset.column === 'weight' && (h.getAttribute('aria-sort') ?? 'none') !== 'none'
        )
      `)
    );
    const up = await rows();
    await sortBy('weight');
    const down = await readUntil(
      () => rows(),
      (down) => up !== down && down.split('|')[0] !== up.split('|')[0]
    );
    check(
      up !== down && down.split('|')[0] !== up.split('|')[0],
      'twice, the other way',
      `${up.slice(0, 60)} / ${down.slice(0, 60)}`
    );
    /*
     * And a weight the realm does not have sorts last whichever way the column
     * points: an absent figure is not the answer to "what is heaviest" nor to
     * "what is lightest".
     */
    check(
      up.split('|').at(-1) === 'a healing potion' && down.split('|').at(-1) === 'a healing potion',
      'with what the realm cannot place at the bottom either way',
      `${up.split('|').at(-1)} / ${down.split('|').at(-1)}`
    );
    await sortBy('weight');
    await waitFor(async () => (await rows()) === before);
    check((await rows()) === before, 'and a third click gives the listing its own order back');

    /*
     * The equip glyph sits on its row, measured.
     *
     * Every cell is `vertical-align: baseline`, which is right for text and
     * wrong for a control: `.row-action` is an `inline-flex` around an SVG, and
     * a flex box's baseline is the bottom of its box, so aligning it to the
     * row's text baseline hung the glyph clear above the item it names. That is
     * the `.readout` baseline failure one level out, and it is measured here
     * for the same reason: nothing about the words changes when it comes back.
     *
     * Centres are compared rather than tops, because the glyph and the word are
     * deliberately different heights -- a 14px icon and a line of micro type
     * share a middle, never a top. The text is read off a range for the reason
     * the room card's check records: the `td` boxes share a top even when what
     * is drawn inside them does not.
     */
    const equipRow = JSON.parse(
      await evaluate(`
        (() => {
          const action = document.querySelector('.inventory-card .card-table td.control .row-action');
          if (!action) return JSON.stringify({ found: false });
          const row = action.closest('tr');
          const name = row.querySelector('td.wide');
          const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
          let text = null;
          let node;
          while ((node = walker.nextNode())) {
            if (!node.textContent.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const box = range.getBoundingClientRect();
            if (box.height > 0) {
              text = box;
              break;
            }
          }
          if (!text) return JSON.stringify({ found: false });
          const glyph = action.getBoundingClientRect();
          return JSON.stringify({
            found: true,
            // Positive means the glyph sits lower than the word it belongs to.
            offset: Math.round((glyph.top + glyph.bottom) / 2 - (text.top + text.bottom) / 2),
            // The control must not have restored a control's box: it is one
            // line of the row's own type, not the 32px button that button.lookup
            // once left behind on every row of the pack. (No backticks here:
            // this comment is inside a template literal.)
            height: Math.round(glyph.height)
          });
        })()
      `)
    );
    check(
      equipRow.found === true,
      'the pack draws an equip control on a row it can act on',
      JSON.stringify(equipRow)
    );
    check(
      equipRow.found === true && Math.abs(equipRow.offset) <= 1,
      'and the glyph is centred on the item it belongs to, not hung off its baseline',
      JSON.stringify(equipRow)
    );
    check(
      equipRow.found === true && equipRow.height <= 20,
      'and takes the row’s own height rather than a control’s box',
      JSON.stringify(equipRow)
    );

    /*
     * And a picture of it, because spacing is the one thing no assertion here
     * catches: every check above passed while each row of the pack was a 32px
     * button with 12px of text in it.
     */
    await evaluate(`
      (() => {
        const card = document.querySelector('.inventory-card');
        if (card) card.scrollIntoView({ block: 'center' });
        return !!card;
      })()
    `);
    await painted();
    await capture('smoke-inventory.png', 'the pack');
  }

  /*
   * The Self card's PACK face is the pack's own body, and has to be styled
   * as the pack: its meter was inheriting the Vitals bar, and at the old
   * height the table under the tools was nothing but a horizontal scrollbar
   * (todo 03). Three claims, each of which passed while it looked wrong.
   */
  {
    const opened = JSON.parse(
      await evaluate(`
        (() => {
          const card = document.querySelector('.rail .self-card');
          if (!card) return JSON.stringify({ found: false });
          const crumbs = Array.from(card.querySelectorAll('.crumb'));
          const pack = card.querySelector('.crumb[data-tab="pack"]');
          if (!pack) return JSON.stringify({ found: false, crumbs: crumbs.map((c) => c.textContent) });
          pack.click();
          return JSON.stringify({ found: true });
        })()
      `)
    );
    check(opened.found === true, 'the Self card offers its pack face', JSON.stringify(opened));
    await shown('.rail .self-card .table-scroller');
    const face = JSON.parse(
      await evaluate(`
        (() => {
          const card = document.querySelector('.rail .self-card');
          const track = card && card.querySelector('.meter .track');
          const scroller = card && card.querySelector('.table-scroller');
          return JSON.stringify({
            track: track ? Math.round(track.getBoundingClientRect().height) : null,
            overflow: scroller ? scroller.scrollWidth - scroller.clientWidth : null,
            room: scroller ? Math.round(scroller.clientHeight) : null,
            rows: card ? card.querySelectorAll('.card-table tbody tr').length : 0
          });
        })()
      `)
    );
    check(
      face.track !== null && face.track <= 6,
      'the Self card’s pack face draws the pack’s own meter, not the vitals bar',
      JSON.stringify(face)
    );
    check(
      face.overflow !== null && face.overflow <= 0,
      'and its table does not scroll sideways',
      JSON.stringify(face)
    );
    check(
      face.rows > 0 && face.room !== null && face.room >= 40,
      'and there is room under the tools to read the rows',
      JSON.stringify(face)
    );
    // Into view first, as the pack's own capture does: the rail scrolls, and
    // a picture of the wrong card proves nothing.
    await evaluate(`
      (() => {
        const card = document.querySelector('.rail .self-card');
        if (card) card.scrollIntoView({ block: 'center' });
        return !!card;
      })()
    `);
    await painted();
    await capture('smoke-self-pack.png', 'the Self card’s pack face');
    // Back to the sheet, so whatever reads the Self card after this reads it.
    await evaluate(`
      (() => {
        const first = document.querySelector('.rail .self-card .crumb');
        if (first) first.click();
        return true;
      })()
    `);
    await waitFor(async () =>
      evaluate(`document.querySelector('.rail .self-card .crumb')?.dataset.active === 'true'`)
    );
  }

  /*
   * The sheet pairs its rows, and the pairing is measured rather than assumed.
   *
   * Two-up is a container query on the card's own width, so the only honest
   * check is against the laid-out card: at the width this card ships at, the
   * attribute rows share lines, the labels are not clipped, and the rows whose
   * value is a sentence still have the width to say it. A number in the
   * stylesheet that turns out to be wrong on this machine's font shows up here
   * as rows that did not pair, or as a label with an ellipsis in it.
   */
  {
    const sheet = JSON.parse(
      await evaluate(`
        (() => {
          const list = document.querySelector('.rail .self-card .readout.columns');
          if (!list) return JSON.stringify({ found: false });
          const terms = [...list.querySelectorAll('dt:not(.group)')];
          const tops = terms.map((dt) => Math.round(dt.getBoundingClientRect().top));
          const clipped = terms.filter((dt) => dt.scrollWidth > dt.clientWidth + 1);
          const spans = [...list.querySelectorAll('dd.span')];
          const box = list.getBoundingClientRect();
          return JSON.stringify({
            found: true,
            width: Math.round(box.width),
            terms: terms.length,
            lines: new Set(tops).size,
            clipped: clipped.map((dt) => dt.innerText.trim()),
            // A spanning value reaches the far edge; a paired one cannot.
            spansWide: spans.every(
              (dd) => dd.getBoundingClientRect().right > box.right - box.width / 3
            ),
            overflows: list.scrollWidth > list.clientWidth + 1,
            // Which child is the wide one, so a failure names the row rather
            // than only the fact.
            widest: [...list.children]
              .map((el) => ({ t: el.innerText.trim().slice(0, 18), w: Math.round(el.getBoundingClientRect().right - box.left) }))
              .sort((a, b) => b.w - a.w)
              .slice(0, 3)
          });
        })()
      `)
    );
    check(sheet.found, 'the Self card draws its sheet as a two-up readout');
    /*
     * Whichever case the laid-out card is in, and it says which.
     *
     * Pairing is a container query on the card's own width, and the card is
     * dragged: at the width it ships at the sheet is one-up, and a rail dragged
     * wider pairs it. Asserting *pairing* unconditionally would be asserting a
     * card width nobody promised; asserting nothing would let the threshold rot.
     * So: it either pairs, or it is too narrow to — and both must fit.
     */
    const paired = sheet.lines < sheet.terms;
    check(
      paired || sheet.width < 290,
      paired
        ? 'and the rows share lines rather than each taking one'
        : 'and at this width it stays one row per fact, which is the honest fit',
      JSON.stringify(sheet)
    );
    check(
      sheet.clipped.length === 0,
      'with no label cut off, whichever way it laid out',
      JSON.stringify(sheet.clipped)
    );
    check(
      sheet.spansWide,
      'and a row whose value is a sentence keeps the width',
      JSON.stringify(sheet)
    );
    check(!sheet.overflows, 'and the sheet does not scroll sideways', JSON.stringify(sheet));
    await capture('smoke-self-sheet.png', 'the Self card’s sheet, two pairs to a line');
  }

  /*
   * Every card on the rail draws the size its laid-out box is (todo 06),
   * measured here against the two lengths the stylesheet resolved: the rail as
   * shipped is medium or larger, so a card small at its shipped height would
   * be a length in `tokens.css` that no longer fits the cards it was set from.
   */
  {
    const sizes = JSON.parse(
      await evaluate(`
        (() => JSON.stringify([...document.querySelectorAll('.rail-cell > .card:not([data-rolled="true"])')].map((card) => {
          const style = getComputedStyle(card);
          const medium = parseFloat(style.getPropertyValue('--card-size-medium'));
          const large = parseFloat(style.getPropertyValue('--card-size-large'));
          const box = card.getBoundingClientRect();
          const side = Math.min(box.width, box.height);
          return {
            id: card.getAttribute('data-card'),
            box: Math.round(box.width) + 'x' + Math.round(box.height),
            drawn: card.getAttribute('data-card-size'),
            want: side >= large ? 'large' : side >= medium ? 'medium' : 'small'
          };
        })))()
      `)
    );
    check(sizes.length > 0, 'the rail has cards to size', JSON.stringify(sizes));
    const wrong = sizes.filter((card) => card.drawn !== card.want);
    check(wrong.length === 0, 'every rail card draws the size of its box', JSON.stringify(wrong));
    const small = sizes.filter((card) => card.drawn === 'small');
    check(small.length === 0, 'and none is small at the height it ships at', JSON.stringify(sizes));
  }

  /*
   * Taking something off and putting it back on, which moves an item without
   * moving it anywhere — it was carried before and it is carried after.
   * Captured whole from the live realm:
   *
   *     [HP=34]:rem boo
   *     You have removed padded boots.
   *     [HP=34]:eq boo
   *     You are now wearing padded boots.
   *
   * Neither sentence names a slot. The listing above did, so the slot has to
   * come back from what was remembered rather than from a second `i`.
   */
  const bootRow = async () =>
    evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'padded boots'
        );
        if (!row) return 'no such row';
        return \`\${row.dataset.equipped}|\${row.querySelector('.slot')?.innerText.trim() ?? ''}\`;
      })()
    `);

  liveSockets[0]?.write(
    Buffer.from('\x1b[0;33mYou have removed padded boots.\x1b[0m\r\n', 'latin1')
  );
  {
    const boots = await readUntil(bootRow, (boots) => boots === 'false|');
    check(boots === 'false|', 'something taken off stays carried, and loses its slot', boots);
  }

  liveSockets[0]?.write(
    Buffer.from('\x1b[0;33mYou are now wearing padded boots.\x1b[0m\r\n', 'latin1')
  );
  {
    const boots = await readUntil(bootRow, (boots) => boots === 'true|Feet');
    check(boots === 'true|Feet', 'and putting it back on names the slot again, with no `i`', boots);
  }

  /*
   * And the third source. The quarterstaff was never listed in a slot and no
   * listing has taught what this realm prints for its `Worn` code, so the word
   * comes from the realm database itself — and is drawn as the realm's rather
   * than as the server's, which is the whole distinction the class carries.
   *
   * It used to read `in use` here, on the rule that only the server's own
   * words belong under that heading. The rule stands; what changed is that
   * saying nothing was not the only way to keep it (2026-08-31): a character
   * that bought and wore its first kit read `in use` on every piece, with the
   * realm file naming all four slots the whole time.
   */
  liveSockets[0]?.write(
    Buffer.from('\x1b[0;33mYou are now holding quarterstaff.\x1b[0m\r\n', 'latin1')
  );
  {
    const staffRow = () =>
      evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'quarterstaff'
        );
        if (!row) return 'no such row';
        const slot = row.querySelector('.slot');
        const how = slot?.classList.contains('inferred') ? 'realm' : 'listed';
        return \`\${row.dataset.equipped}|\${slot?.innerText.trim() ?? ''}|\${how}\`;
      })()
    `);
    const staff = await readUntil(staffRow, (staff) => staff === 'true|Weapon Hand|realm');
    check(
      staff === 'true|Weapon Hand|realm',
      'a slot no listing has named comes from the realm file, and says so',
      staff
    );
  }

  /*
   * The realm's own row number, on the row. The number MegaMUD printed and
   * the number the realm editor is indexed by, which this client has held
   * since the data was indexed and drew nowhere (todo 04).
   *
   * The expected figure is **asked of the realm** rather than typed here, for
   * the reason the shop room above is: a number in this file would be a second
   * copy of the world, stale the first time `build:world` ran. And it is
   * measured inside its own cell, like the quest row's chip -- the name column
   * clips with an ellipsis, so a figure that is in the DOM can still be drawn
   * entirely outside the column it belongs to.
   */
  {
    const expected = await evaluate(`
      (async () => {
        const found = await window.mudengine.lookup('${SESSION}', 'quarterstaff');
        const row = (found.items ?? []).find((item) => item.name === 'quarterstaff');
        return row === undefined ? '' : String(row.id);
      })()
    `);
    const drawn = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (tr) => tr.querySelector('.what')?.innerText.trim() === 'quarterstaff'
        );
        const figure = row && row.querySelector('.entity-id');
        if (!figure) return JSON.stringify({ text: null });
        const cell = figure.closest('td');
        const f = figure.getBoundingClientRect();
        const c = cell.getBoundingClientRect();
        const scroller = row.closest('.table-scroller');
        return JSON.stringify({
          text: figure.innerText.trim(),
          width: Math.round(f.width),
          inside: f.left >= c.left - 1 && f.right <= c.right + 1,
          /*
           * The column it is drawn in is a fifth one on a 320px rail card,
           * and a table here never scrolls sideways -- the name column yields
           * with an ellipsis instead. This is the assertion that keeps that
           * true, and it is the reason the check is here rather than in a
           * unit test.
           */
          overflow: scroller ? scroller.scrollWidth - scroller.clientWidth : null
        });
      })()
    `);
    const figure = JSON.parse(String(drawn));
    check(
      String(expected).length > 0 &&
        figure.text === `#${expected}` &&
        figure.width > 0 &&
        figure.inside,
      'the pack draws the realm’s own number for a thing, inside its own column',
      JSON.stringify({ expected: String(expected), ...figure })
    );
    check(
      figure.overflow !== null && figure.overflow <= 0,
      'and the column it added does not make the pack scroll sideways',
      JSON.stringify(figure)
    );
  }

  /*
   * And putting one down takes it off the card, without an `i`.
   *
   * The listing annotates anything worn or wielded with the slot it is in and
   * the sentence reporting it put down does not, so every drop of something
   * equipped compared `quarterstaff (weapon hand)` against `quarterstaff`,
   * matched nothing, and left it on the card until the next listing — which is
   * the command the maintained list exists to make unnecessary.
   */
  liveSockets[0]?.write(Buffer.from('\x1b[0;33mYou dropped quarterstaff.\x1b[0m\r\n', 'latin1'));
  {
    // Its positive control is the check above: the quarterstaff was on the card
    // a moment ago, wearing the slot the realm file named for it.
    const carried = await readUntil(
      () => evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`),
      (carried) => !carried.includes('quarterstaff')
    );
    check(
      !carried.includes('quarterstaff'),
      'something put down leaves the card at once, without asking again',
      carried.slice(0, 200)
    );
    check(
      carried.includes('padded helm'),
      'and the rest of the kit stays where it was',
      carried.slice(0, 200)
    );
  }

  /*
   * A shop trip, captured from the live realm where a starter shop sells and
   * buys back for nothing. Both directions move the item without an `i`:
   *
   *     [HP=34]:bu quar
   *     You just bought quarterstaff for 0 copper farthings.
   *     [HP=34]:sell qua
   *     You sold quarterstaff for 0 copper farthings.
   */
  liveSockets[0]?.write(
    Buffer.from(
      '\x1b[0;33mYou just bought iron ration for 5 copper farthings.\x1b[0m\r\n',
      'latin1'
    )
  );
  await waitFor(async () =>
    (await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`)).includes(
      'iron ration'
    )
  );
  check(
    (await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`)).includes(
      'iron ration'
    ),
    'something bought is carried at once',
    (await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`)).slice(0, 160)
  );

  liveSockets[0]?.write(
    Buffer.from('\x1b[0;33mYou sold iron ration for 2 copper farthings.\x1b[0m\r\n', 'latin1')
  );
  {
    // Its positive control is the check above: it was carried a moment ago.
    const carried = await readUntil(
      () => evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`),
      (carried) => !carried.includes('iron ration')
    );
    check(!carried.includes('iron ration'), 'and something sold is not', carried.slice(0, 160));
    // The shop has it, not the floor: that is the difference from a drop, and
    // getting it wrong shows an item in the room nobody there can pick up.
    const room = await evaluate(`document.querySelector('.room-card')?.innerText ?? ''`);
    check(!room.includes('iron ration'), 'nor left lying in the room', room.slice(0, 160));
  }

  // And can be put away again, which is what makes the rail a choice.
  await evaluate(`
    (() => {
      const card = document.querySelector('.inventory-card .card-close');
      if (card) card.click();
      return !!card;
    })()
  `);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.inventory-card')`)));
  check(
    !(await evaluate(`!!document.querySelector('.inventory-card')`)),
    'and closing it puts it away'
  );

  // Every card closes, not only the optional ones, and the way back is a
  // control at the top of the rail rather than only the palette.
  check(
    (await evaluate(
      `[...document.querySelectorAll('.rail .card')].every((c) => !!c.querySelector('.card-close'))`
    )) === true,
    'every card on the rail can be put away'
  );
  check(
    await evaluate(`!!document.querySelector('.card-picker')`),
    'and the rail offers the put-away ones back at its top'
  );
  /*
   * The put-away cards are one control and a list behind it (todo 02), not a
   * chip each: a rail ships with six cards away and every close adds one, so
   * the band grew into three rows of buttons above the instrument. The head
   * chip therefore has to be opened before a card can be picked out of it.
   */
  const openPicker = async () =>
    await evaluate(`
      (() => {
        const chip = document.querySelector('.card-picker [data-card-picker]');
        if (!chip) return false;
        chip.click();
        return true;
      })()
    `);
  check(await openPicker(), 'the put-away cards are behind one control at the head of the rail');
  await waitFor(async () => await evaluate(`!!document.querySelector('.picker-menu')`));
  check(
    await evaluate(`!!document.querySelector('.picker-menu')`),
    'and pressing it opens the list of them'
  );
  await evaluate(`
    (() => {
      const row = document.querySelector('.picker-menu .entry[data-card-chip="inventory"]');
      if (row) row.click();
      return !!row;
    })()
  `);
  await waitFor(async () => await evaluate(`!!document.querySelector('.inventory-card')`));
  check(await evaluate(`!!document.querySelector('.inventory-card')`), 'clicking one puts it back');
  check(
    !(await evaluate(`!!document.querySelector('.picker-menu')`)),
    'and the list closes behind it'
  );

  /*
   * And the other control on the row: a card brought out over the console
   * rather than onto the rail. Floating one had no affordance at all before —
   * it was reachable only by knowing the chip could be dragged there.
   */
  {
    check(await openPicker(), 'the list opens again');
    const floated = await readUntil(
      () =>
        evaluate(`
      (() => {
        const glyph = document.querySelector('.picker-menu [data-card-float-chip="reference"]');
        if (!glyph) return false;
        glyph.click();
        return true;
      })()
    `),
      (floated) => floated
    );
    check(floated, 'every row offers a way to open the card over the console');
    await waitFor(
      async () =>
        await evaluate(
          `!!document.querySelector('.float-layer [data-card-float="reference"] .reference-card')`
        )
    );
    check(
      await evaluate(
        `!!document.querySelector('.float-layer [data-card-float="reference"] .reference-card')`
      ),
      'and pressing it floats the card instead of docking it'
    );

    /*
     * A card is drawn large over the window and put back (user, 2026-12-06):
     * four fifths of the window each way, over everything else, and back in
     * the box it left. A rail card is put back with Escape, the floated one
     * with its close, which must not put the card away.
     */
    const enlargedBox = (card) =>
      evaluate(`(() => {
        const card = document.querySelector(${JSON.stringify(card)});
        if (!card) return null;
        const box = card.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return {
          x: box.x, y: box.y, w: box.width, h: box.height,
          enlarged: card.dataset.cardEnlarged === 'true',
          onTop: card.contains(top),
          dimmed: document.elementFromPoint(4, 4)?.classList.contains('card-scrim') === true,
          view: { w: window.innerWidth, h: window.innerHeight }
        };
      })()`);
    const fourFifths = (box) =>
      box !== null &&
      Math.abs(box.w - box.view.w * 0.8) <= 1 &&
      Math.abs(box.h - box.view.h * 0.8) <= 1 &&
      Math.abs(box.x - box.view.w * 0.1) <= 1 &&
      Math.abs(box.y - box.view.h * 0.1) <= 1;
    const sameBox = (one, two) =>
      one !== null &&
      two !== null &&
      one.x === two.x &&
      one.y === two.y &&
      one.w === two.w &&
      one.h === two.h;
    const railCard = await evaluate(`(() => {
      // The map where it is on the rail, since it is the card the ask named.
      const cards = [...document.querySelectorAll('.rail-cell > .card[data-card]')].filter((each) =>
        each.querySelector('.card-action[data-action="enlarge"]')
      );
      const card = cards.find((each) => each.dataset.card === 'map') ?? cards[0];
      return card ? '.rail-cell > .card[data-card="' + card.dataset.card + '"]' : null;
    })()`);
    check(railCard !== null, 'a card on the rail has a button that draws it large');
    if (railCard !== null) {
      const before = await enlargedBox(railCard);
      await evaluate(
        `document.querySelector(${JSON.stringify(railCard)}).querySelector('.card-action[data-action="enlarge"]').click()`
      );
      const large = await readUntil(
        () => enlargedBox(railCard),
        (box) => box !== null && box.enlarged && fourFifths(box)
      );
      check(
        fourFifths(large),
        'an enlarged rail card takes four fifths of the window',
        JSON.stringify(large)
      );
      check(
        large?.onTop === true && large.dimmed,
        'it is drawn over everything else, with the window dimmed around it',
        JSON.stringify(large)
      );
      // A picture of it: what the card draws at that size is nothing a check here reads.
      await capture('smoke-enlarged.png', 'the enlarged card');
      await cdp('Input.dispatchKeyEvent', {
        type: 'keyDown',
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
      const back = await readUntil(
        () => enlargedBox(railCard),
        (box) => box !== null && !box.enlarged && sameBox(box, before)
      );
      check(
        back !== null && !back.enlarged && sameBox(back, before) && !back.dimmed,
        'Escape puts it back in the box it left',
        JSON.stringify({ before, back })
      );
    }
    const floatCard = '[data-card-float="reference"] > .card';
    const floatBefore = await enlargedBox(floatCard);
    await evaluate(
      `document.querySelector('${floatCard} .card-action[data-action="enlarge"]')?.click()`
    );
    const floatLarge = await readUntil(
      () => enlargedBox(floatCard),
      (box) => box !== null && box.enlarged && fourFifths(box)
    );
    check(
      fourFifths(floatLarge) && floatLarge.onTop && floatLarge.dimmed,
      'a card over the console is enlarged the same way',
      JSON.stringify(floatLarge)
    );
    await evaluate(`document.querySelector('${floatCard} .card-close')?.click()`);
    const floatBack = await readUntil(
      () => enlargedBox(floatCard),
      (box) => box !== null && !box.enlarged && sameBox(box, floatBefore)
    );
    check(
      floatBack !== null && !floatBack.enlarged && sameBox(floatBack, floatBefore),
      'its close puts it back where it floated and does not put it away',
      JSON.stringify({ floatBefore, floatBack })
    );

    /*
     * A card stands in a window of its own (user, 2026-12-06), so it can be
     * left on another monitor. The window is a blank one the client draws
     * into, so what is checked is in that window's document: the card fills
     * it and is styled, its settings panel opens there and not in the
     * client's window, and the same button brings it back to where it
     * floated.
     */
    const floatCorner = () =>
      evaluate(`(() => {
        const box = document.querySelector('[data-card-float="reference"]')?.getBoundingClientRect();
        return box ? { x: box.x, y: box.y } : null;
      })()`);
    const floatedAt = await floatCorner();
    await evaluate(
      `document.querySelector('[data-card-float="reference"] .card-action[data-action="window"]')?.click()`
    );
    const outsideOf = `(() => {
      const key = Object.keys(localStorage).find(
        (each) =>
          each.startsWith('mudengine.layout.') &&
          (JSON.parse(localStorage.getItem(each)).floats ?? []).some(
            (float) => float.id === 'reference' && float.outside
          )
      );
      return key ? key.slice('mudengine.layout.'.length) : null;
    })()`;
    const owner = await readUntil(
      () => evaluate(outsideOf),
      (found) => found !== null
    );
    check(owner !== null, 'a card has a button that sends it to a window of its own', owner);
    // By name: asking for a window that is open hands back that window.
    const inWindow = (body) =>
      evaluate(`(() => {
        const view = window.open('', ${JSON.stringify(cardWindowName(owner ?? '', 'reference'))});
        const card = view?.document.querySelector('.card-window > .reference-card') ?? null;
        return (${body})(view, card);
      })()`);
    await waitFor(() => inWindow(`(view, card) => card !== null`));
    check(
      await inWindow(
        `(view, card) =>
          card !== null &&
          view !== window &&
          Math.round(card.getBoundingClientRect().width) === view.innerWidth &&
          Math.round(card.getBoundingClientRect().height) === view.innerHeight &&
          view.getComputedStyle(card).display === 'flex'`
      ),
      'the card is drawn in that window, fills it and wears the client styles'
    );
    check(
      !(await evaluate(`!!document.querySelector('[data-card-float="reference"]')`)),
      'and is no longer drawn over the console'
    );
    await inWindow(
      `(view, card) => card?.querySelector('.card-action[data-action="settings"]')?.click()`
    );
    await waitFor(() => inWindow(`(view) => !!view.document.querySelector('.card-settings')`));
    check(
      (await inWindow(`(view) => !!view.document.querySelector('.card-settings')`)) &&
        !(await evaluate(`!!document.querySelector('.card-settings')`)),
      'its settings panel opens in the window the card is in'
    );
    await inWindow(
      `(view, card) => card?.querySelector('.card-action[data-action="settings"]')?.click()`
    );
    await inWindow(
      `(view, card) => card?.querySelector('.card-action[data-action="window"]')?.click()`
    );
    await waitFor(() => evaluate(`!!document.querySelector('[data-card-float="reference"]')`));
    const backAt = await floatCorner();
    check(
      floatedAt !== null &&
        backAt !== null &&
        Math.abs(floatedAt.x - backAt.x) < 2 &&
        Math.abs(floatedAt.y - backAt.y) < 2,
      'the same button brings it back to where it floated',
      JSON.stringify({ floatedAt, backAt })
    );
    check((await evaluate(outsideOf)) === null, 'and the arrangement no longer has it outside');

    /*
     * And dragged out by its heading: the pointer goes on reporting past the
     * window's edge while its button is held, and a card let go there opens
     * in a window of its own, then comes back to where it was picked up.
     */
    const grip = await evaluate(`(() => {
      const box = document
        .querySelector('[data-card-float="reference"] header[data-grab]')
        ?.getBoundingClientRect();
      return box
        ? { x: box.x + box.width / 2, y: box.y + box.height / 2, edge: window.innerWidth }
        : null;
    })()`);
    const mouse = (type, x, y, buttons) =>
      cdp('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        buttons,
        clickCount: 1,
        pointerType: 'mouse'
      });
    if (grip !== null) {
      await mouse('mousePressed', grip.x, grip.y, 1);
      await mouse('mouseMoved', grip.x + 40, grip.y, 1);
      await mouse('mouseMoved', grip.edge + 60, grip.y, 1);
      await mouse('mouseReleased', grip.edge + 60, grip.y, 0);
    }
    const draggedOut = await readUntil(
      () => evaluate(outsideOf),
      (found) => found !== null
    );
    check(
      grip !== null && draggedOut !== null,
      'a card dragged past the edge of the window and let go opens in a window of its own'
    );
    await waitFor(() => inWindow(`(view, card) => card !== null`));
    await inWindow(
      `(view, card) => card?.querySelector('.card-action[data-action="window"]')?.click()`
    );
    await waitFor(() => evaluate(`!!document.querySelector('[data-card-float="reference"]')`));
    const droppedBackAt = await floatCorner();
    check(
      floatedAt !== null &&
        droppedBackAt !== null &&
        Math.abs(floatedAt.x - droppedBackAt.x) < 2 &&
        Math.abs(floatedAt.y - droppedBackAt.y) < 2,
      'and brought back, it floats where it was picked up',
      JSON.stringify({ floatedAt, droppedBackAt })
    );

    // Put it back away, so the rail below here is the one every other check
    // was written against.
    await evaluate(`
      (() => {
        const close = document.querySelector('[data-card-float="reference"] .card-close');
        if (close) close.click();
        return !!close;
      })()
    `);
    await gone('[data-card-float="reference"]');
  }
  /*
   * And two cards over the console line up with each other (todo 02).
   *
   * The whole feature is geometry nobody can see until it happens, so this
   * drives the real gesture: two floats, one dragged until its top edge meets
   * the other's bottom edge, the indicator read *before* the release, and the
   * boxes read after it. The assertion that matters is the resize — a card
   * snapped below another takes its width — because a snap that only moved
   * the card would look right and be half the feature.
   */
  {
    const floatOne = async (id) => {
      await openPicker();
      await waitFor(async () => await evaluate(`!!document.querySelector('.picker-menu')`));
      await evaluate(`
        (() => {
          const glyph = document.querySelector('.picker-menu [data-card-float-chip=${JSON.stringify(id)}]');
          if (glyph) glyph.click();
          return !!glyph;
        })()
      `);
      await waitFor(
        async () =>
          await evaluate(`!!document.querySelector('[data-card-float=${JSON.stringify(id)}]')`)
      );
      return await evaluate(`!!document.querySelector('[data-card-float=${JSON.stringify(id)}]')`);
    };
    /*
     * A box, or nothing. Nothing rather than a throw: one missing selector
     * used to end the whole run at this line, taking eleven hundred unrelated
     * checks with it, and a check that fails says more than a stack does.
     */
    const boxOf = async (selector) =>
      JSON.parse(
        await evaluate(`
        (() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return 'null';
          const b = el.getBoundingClientRect();
          return JSON.stringify({ x: b.left, y: b.top, w: b.width, h: b.height, bottom: b.bottom });
        })()
      `)
      );
    const NOWHERE = { x: 0, y: 0, w: 0, h: 0, bottom: 0 };
    const press = async (x, y) =>
      await cdp('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
        pointerType: 'mouse'
      });
    const moveTo = async (x, y) => {
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: 'left',
        buttons: 1,
        pointerType: 'mouse'
      });
      await sleep(60);
    };
    const release = async (x, y) =>
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
        pointerType: 'mouse'
      });

    /*
     * Whichever two the picker is actually offering, and which actually draw:
     * a card with nothing to say yet renders nothing at all, and naming two by
     * hand made this check a statement about the Talk card's contents rather
     * than about snapping.
     */
    await openPicker();
    await waitFor(async () => await evaluate(`!!document.querySelector('.picker-menu')`));
    const offered = JSON.parse(
      await evaluate(`
      JSON.stringify(
        [...document.querySelectorAll('.picker-menu [data-card-float-chip]')]
          .map((chip) => chip.dataset.cardFloatChip)
      )
    `)
    );
    const floated = [];
    /*
     * Never the loop builder: it floats at the size made for drawing a loop
     * (`lift`'s `size`), most of the workspace, so a card dragged clear below
     * it meets the window's edge first. It became one of the two once the
     * Game Map card (2026-12-09) put away ahead of it moved the list along.
     */
    for (const id of offered.filter((one) => one !== 'builder')) {
      if (floated.length === 2) break;
      if (await floatOne(id)) floated.push(id);
    }
    check(
      floated.length === 2,
      'two cards can stand over the console at once',
      JSON.stringify({ offered, floated })
    );
    const [anchorId, movingId] = [floated[0] ?? 'none', floated[1] ?? 'none'];

    /*
     * Both are lifted into the middle of the workspace, one exactly over the
     * other, so the second is taken out from under the first before anything
     * is aimed at either.
     */
    const held = (await boxOf(`[data-card-float="${movingId}"] header[data-grab]`)) ?? NOWHERE;
    check(held.w > 0, 'and each offers its heading as the handle it is dragged by');
    const start = { x: held.x + held.w / 2, y: held.y + held.h / 2 };
    /*
     * Past the other's bottom edge by more than the snap reach, measured: a
     * fixed 260px landed inside that reach once the window was sized for a
     * 1920x1080 screen, and the card snapped onto the edge instead of
     * clearing it.
     */
    const lifted = (await boxOf(`[data-card-float="${anchorId}"]`)) ?? NOWHERE;
    const liftedOwn = (await boxOf(`[data-card-float="${movingId}"]`)) ?? NOWHERE;
    check(lifted.h > 0 && liftedOwn.h > 0, 'and both cards are drawn before one is moved');
    const clear = lifted.bottom - liftedOwn.y + 2 * SNAP_DISTANCE;
    await press(start.x, start.y);
    await moveTo(start.x, start.y + clear / 2);
    await moveTo(start.x, start.y + clear);
    await release(start.x, start.y + clear);
    await sleep(150);

    const anchorBox = (await boxOf(`[data-card-float="${anchorId}"]`)) ?? NOWHERE;
    const moved = (await boxOf(`[data-card-float="${movingId}"]`)) ?? NOWHERE;
    check(
      moved.y > anchorBox.bottom,
      'a card over the console is dragged clear of the one it was lifted onto',
      JSON.stringify({ anchorId, movingId, anchorBox, moved })
    );

    // Now back up, until its top edge is on the other's bottom edge.
    const grip = (await boxOf(`[data-card-float="${movingId}"] header[data-grab]`)) ?? NOWHERE;
    const from = { x: grip.x + grip.w / 2, y: grip.y + grip.h / 2 };
    const dy = anchorBox.bottom - moved.y;
    await press(from.x, from.y);
    await moveTo(from.x, from.y + dy / 2);
    await moveTo(from.x, from.y + dy);
    const indicator = await boxOf('.snap-indicator');
    check(
      indicator !== null,
      'holding one card at the edge of another shows where releasing would put it'
    );
    check(
      (await evaluate(
        `(document.querySelector('.snap-indicator')?.dataset.snapTo ?? '') + ':' +
         (document.querySelector('.snap-indicator')?.dataset.side ?? '')`
      )) === `${anchorId}:bottom`,
      'and says which card it is lining up with, and which of its edges'
    );
    check(
      indicator !== null && Math.abs(indicator.w - anchorBox.w) <= 2,
      'and the indicator is the size the card will take, not a bar on the seam'
    );
    await release(from.x, from.y + dy);
    await sleep(200);

    const snapped = (await boxOf(`[data-card-float="${movingId}"]`)) ?? NOWHERE;
    check(
      Math.abs(snapped.y - anchorBox.bottom) <= 2,
      'releasing it there snaps the card flush against that edge'
    );
    check(
      Math.abs(snapped.x - anchorBox.x) <= 2,
      'aligned with the edge it was snapped to, not left where the hand was'
    );
    check(
      Math.abs(snapped.w - anchorBox.w) <= 2,
      'and takes that card\u2019s width, which is what snapping below one means'
    );
    check(
      Math.abs(snapped.h - moved.h) <= 2,
      'and keeps its own height, which the side it was snapped to says nothing about'
    );

    for (const id of [movingId, anchorId]) {
      await evaluate(`
        (() => {
          const close = document.querySelector('[data-card-float=${JSON.stringify(id)}] .card-close');
          if (close) close.click();
          return !!close;
        })()
      `);
      await gone(`[data-card-float="${id}"]`);
    }
  }

  // Leave the rail as it was found.
  await evaluate(`
    (() => {
      const card = document.querySelector('.inventory-card .card-close');
      if (card) card.click();
      return true;
    })()
  `);
  await gone('.inventory-card');
}
