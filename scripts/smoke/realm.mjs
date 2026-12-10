/**
 * Desktop smoke, realm: who else is in the realm, card boxes, the caret, filtered lists and copying off a card.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isCopy, sentence } from '../../src/main/app/copyMatch.ts';
import {
  CASE_BLIND,
  PROFILES_DIR,
  SESSION,
  capture,
  cdp,
  check,
  consoleSize,
  copyRx,
  copyWhole,
  evaluate,
  focusPath,
  gone,
  painted,
  paletteReady,
  readUntil,
  shown,
  sleep,
  waitFor
} from './harness.mjs';

// -------------------------------------- assert: who else is in the realm
//
// The `who` listing was parsed three phases ago and nothing ever showed it —
// and what it kept was only the names, which is the wrong half. On a PvP realm
// the fact that matters about somebody is what the realm thinks of them, and
// the listing states it.
//
// Nothing here asks the server for anything: a listing seeds the roster and the
// arrival broadcasts maintain it, both of which the fixture sends unprompted.
{
  check(await evaluate(`!!document.querySelector('.realm-card')`), 'the Realm card is on the rail');

  const roster = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.realm-list tbody tr')].map((li) => ({
        align: li.querySelector('.realm-align')?.innerText ?? '',
        name: li.querySelector('.realm-name')?.innerText ?? '',
        hostile: li.dataset.hostile === 'true',
        unknown: li.dataset.unknown === 'true'
      })))
    `)
  );
  check(roster.length >= 2, 'it lists who the realm said is here', JSON.stringify(roster));
  check(
    roster.some((entry) => entry.name === 'Grimjaw' && entry.hostile),
    'and marks the one the realm calls an Outlaw',
    JSON.stringify(roster)
  );

  /*
   * Worst first: the card is read at a glance and usually only the top of it,
   * so whoever the realm thinks least of belongs where the eye lands.
   */
  check(roster[0]?.name === 'Grimjaw', 'worst first, because that is what is read');

  /* §6, and this is the card where it matters most: a decision about whether to
     keep walking gets made off it. */
  check(
    roster.every((entry) => entry.align.trim().length > 0),
    'every standing is a word, not only a colour'
  );

  /*
   * Absent is not Neutral. Somebody who walked in since the last listing is a
   * name and nothing else, and the reassuring guess is the dangerous one.
   */
  check(
    roster.some((entry) => entry.unknown && copyRx('cards.realm.facet.unknown').test(entry.align)),
    'somebody who only walked in is shown as unknown, not assumed harmless',
    JSON.stringify(roster)
  );

  // And the hostile one is what the badge reports, because that is the number
  // somebody acts on.
  check(
    copyRx('cards.realm.badge.hostile').test(
      await evaluate(`document.querySelector('.realm-card .badge')?.innerText ?? ''`)
    ),
    'the badge reports the actionable number rather than a total'
  );

  /*
   * A name on the Realm card is a control. That is the half no unit test can
   * assert: the click handler, the layout rule that brings the detail out and
   * the subject reaching the card it opens are three separate pieces, and any
   * one of them failing leaves a name that looks clickable and does nothing.
   */
  check(
    await evaluate(`
      [...document.querySelectorAll('.realm-card button.realm-name')]
        .some((b) => b.innerText.trim() === 'Grimjaw')
    `),
    'a name on the Realm card is a control, not a label'
  );

  /*
   * And **this character's own row is not**, which is the case that would
   * otherwise ship broken: a `who` listing includes the person reading it, the
   * registry deliberately files everybody *except* self, so a clickable self
   * row is a control that opens a card saying "click a name". The row itself
   * stays -- the listing is what the server said, and dropping a line from it
   * would be the client editing the roster.
   */
  check(
    await evaluate(`
      (() => {
        const names = [...document.querySelectorAll('.realm-card .realm-name')];
        const me = names.find((n) => n.innerText.trim() === 'Rayzor');
        return !!me && me.tagName !== 'BUTTON';
      })()
    `),
    "and this character's own row in it is not, because there is nothing to open"
  );

  /*
   * The Players card: what this client has accumulated about the other people
   * in the realm, kept after they walk out.
   *
   * Driven here rather than unit-tested alone because the half that fails
   * silently is *reachability*: a card absent from the rail, a face nobody can
   * open and a permission button that writes nothing all pass every unit test
   * in the project. The registry itself is covered in
   * `src/main/parse/__tests__/players.test.ts`.
   */
  check(
    await evaluate(`!!document.querySelector('.players-card')`),
    'the Players card is on the rail'
  );

  /*
   * And no Player flyout is open, because nobody has been clicked. It is about
   * somebody, and until there is a somebody there is nothing to slide out —
   * this is the positive control for the click below, which would otherwise
   * pass against a panel that had been there the whole time.
   */
  check(
    !(await evaluate(`!!document.querySelector('.player-flyout')`)),
    'and no Player flyout is open, because nobody has been chosen yet'
  );

  const known = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.player-list tbody tr')].map((li) => ({
        name: li.querySelector('.player-name')?.innerText ?? '',
        where: li.querySelector('.player-where')?.innerText ?? '',
        seen: li.querySelector('.player-seen')?.innerText ?? ''
      })))
    `)
  );
  check(known.length >= 2, 'it keeps what it has seen of the other players', JSON.stringify(known));

  /*
   * And the palette carries no row per person (todo 04). This is the half that
   * has to be checked with a roster loaded: the commands were built from it,
   * so with nobody known the list looks correct however it is written. Asked
   * by *name*, because the group they sat in collapses and an empty filter
   * would pass whatever the answer.
   */
  await evaluate(`(window.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'k', ctrlKey: true, bubbles: true
  })), true)`);
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'Rayth');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const perPerson = await evaluate(
    // A command of the client's own carries a pin; a row the search found for
    // the name does not. One naming this person would be a command per person.
    `JSON.stringify([...document.querySelectorAll('.palette li[data-command]')]
       .filter((li) => li.querySelector('.palette-pin') && li.innerText.includes('Rayth'))
       .map((li) => li.dataset.command))`
  );
  check(
    perPerson === '[]',
    'and the palette has no command per person: who to ask is an argument, not a command',
    perPerson
  );
  /*
   * Put away with a real key. The palette's Escape is its field's own
   * `onKeyDown`, and a `KeyboardEvent` dispatched on `window` never reaches a
   * field: the palette stays open, its scrim takes the Realm-card press below,
   * and every flyout check after it fails with the fault here.
   */
  for (const type of ['keyDown', 'keyUp']) {
    await cdp('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
  }
  check(await gone('.palette'), 'and Escape puts the palette away before anything else is pressed');

  /*
   * Somebody who only ever *spoke* is in it. That is the whole point of the
   * registry over the roster: `Rayth telepaths:` reaches across the realm, and
   * before this card nothing recorded that the name existed at all.
   */
  check(
    known.some((entry) => entry.name === 'Rayth'),
    'including somebody known only from a telepath',
    JSON.stringify(known)
  );

  /*
   * **No monsters.** This is the check that earns its place: `combat.attackers`
   * holds whatever is swinging, so trusting it filled the card with `orc rogue`
   * and `giant rat` as people while every unit test still passed — they all fed
   * names that happened to be players. Only the picture showed it.
   */
  check(
    !known.some((entry) => /\b(orc|rat|rogue|kobold|slime)\b/i.test(entry.name)),
    'and files no monsters as people',
    JSON.stringify(known.map((entry) => entry.name))
  );

  /* A sighting with no room attached says so rather than showing a blank or a
     zero, which would read as a room this client had placed them in. */
  check(
    known.some((entry) => copyRx('players.sighting.noRoom').test(entry.where)),
    'and says where it has not seen somebody, rather than leaving it blank',
    JSON.stringify(known)
  );

  // Every row states when, because a sighting is a moment and not a position.
  check(
    known.every((entry) => entry.seen.trim().length > 0),
    'every row says when it last saw them'
  );

  /* A picture of the listing on its own, before anything is opened from it. */
  await evaluate(`
    (() => {
      const card = document.querySelector('.players-card');
      if (card) card.scrollIntoView({ block: 'center' });
      return !!card;
    })()
  `);
  await painted();
  await capture('smoke-players.png', 'the Players card');

  /*
   * Clicking a name slides the Player flyout out on that person.
   *
   * `Rayth` on purpose: somebody known only from a telepath, so this also
   * proves the detail is drawn from the registry rather than from the roster —
   * a panel fed by `character.online` would find nobody by that name at all.
   */
  /*
   * Scrolled to first, as a player would: a row below the card's own scroll
   * opened a panel level with a row nobody could see, low enough to cover the
   * Realm card's names that the next checks press (2026-10-31). Settled before
   * the click, since a scroll of the list that holds the row closes the panel.
   */
  await evaluate(`
    (() => {
      const name = [...document.querySelectorAll('.players-card .player-name')]
        .find((b) => b.innerText.trim() === 'Rayth');
      name?.scrollIntoView({ block: 'nearest' });
      return !!name;
    })()
  `);
  await painted();
  await painted();
  const chose = await evaluate(`
    (() => {
      const name = [...document.querySelectorAll('.players-card .player-name')]
        .find((b) => b.innerText.trim() === 'Rayth');
      if (!name) return false;
      name.click();
      return true;
    })()
  `);
  check(chose, 'clicking a name on the Players card is one gesture');
  await waitFor(async () => await evaluate(`!!document.querySelector('.player-flyout')`));

  check(
    await evaluate(`!!document.querySelector('.player-flyout')`),
    'and the Player flyout slides out on its own'
  );

  /*
   * Beside the card it was opened from, lined up with the row: the flyout is
   * *of the card*, so it must not cover the listing it came from, and it must
   * not land on a side of the screen the client picked. Measured, because
   * nothing about the words changes when the geometry is wrong.
   */
  check(
    await evaluate(`
      (() => {
        const panel = document.querySelector('.player-flyout')?.getBoundingClientRect();
        const card = document.querySelector('.players-card')?.getBoundingClientRect();
        const row = [...document.querySelectorAll('.players-card .player-name')]
          .find((b) => b.innerText.trim() === 'Rayth')?.closest('tr')?.getBoundingClientRect();
        if (!panel || !card || !row) return false;
        const beside = panel.left >= card.right || panel.right <= card.left;
        return beside && Math.abs(panel.top - row.top) < 24;
      })()
    `),
    'and it opens beside the card, level with the row that was clicked'
  );

  const chosen = await evaluate(
    `document.querySelector('.player-flyout')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  check(/Rayth/.test(chosen), 'and it is about the person who was clicked', chosen.slice(0, 240));

  /* The listing says which row the flyout is about, or nothing on screen
     connects the two. */
  check(
    await evaluate(`
      (() => {
        const row = document.querySelector('.players-card tr[data-selected]');
        return row ? row.innerText.includes('Rayth') : false;
      })()
    `),
    'and the row it came from says so'
  );

  /*
   * The same gesture from the *other* listing. Two cards open one flyout, and a
   * handler wired to only one of them is a name that looks clickable and does
   * nothing. The second click replaces the first panel rather than stacking.
   */
  /*
   * A **real** press, not `element.click()`: a synthetic click dispatches no
   * `pointerdown`, and `pointerdown` is exactly the event the open flyout's
   * click-away listens to. The claim under test is that pressing another name
   * replaces the panel rather than dismissing it on the press and re-opening
   * it on the click, and only a pointer sequence exercises that.
   */
  const grimjaw = JSON.parse(
    await evaluate(`
      (() => {
        const name = [...document.querySelectorAll('.realm-card button.realm-name')]
          .find((b) => b.innerText.trim() === 'Grimjaw');
        if (!name) return 'null';
        const r = name.getBoundingClientRect();
        return JSON.stringify({ who: name.innerText.trim(), x: r.left + r.width / 2, y: r.top + r.height / 2 });
      })()
    `)
  );
  const fromRealm = grimjaw?.who ?? null;
  check(fromRealm === 'Grimjaw', 'a name on the Realm card is there to press', String(fromRealm));
  /*
   * The press lands on the name, not on something drawn over it. A real
   * pointer goes to whatever is on top, so a dialog left open above the card
   * takes the press and every check below fails far from the cause; this one
   * names what is in the way. Which dialog owns a scrim is said too: the
   * palette, the route panel and the loops modal all draw the same one.
   */
  const hitTest = JSON.parse(
    await evaluate(`
      (() => {
        const name = [...document.querySelectorAll('.realm-card button.realm-name')]
          .find((b) => b.innerText.trim() === 'Grimjaw');
        const r = name ? name.getBoundingClientRect() : null;
        const at = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
        return JSON.stringify({
          onName: !!(name && at && name.contains(at)),
          hit: at ? (at.className || at.tagName) : null,
          // Which card the thing in the way belongs to, and what it says.
          card: at?.closest('[data-card]')?.getAttribute('data-card') ?? null,
          text: at ? (at.textContent ?? '').trim().slice(0, 60) : null,
          nameBox: r ? [r.left, r.top, r.right, r.bottom].map(Math.round) : null,
          panelBox: (() => {
            const p = document.querySelector('.player-flyout')?.getBoundingClientRect();
            return p ? [p.left, p.top, p.right, p.bottom].map(Math.round) : null;
          })(),
          cards: [...document.querySelectorAll('.rail-cell > .card')]
            .filter((c) => ['realm', 'players'].includes(c.dataset.card))
            .map((c) => { const b = c.getBoundingClientRect(); return [c.dataset.card, ...[b.left, b.top, b.right, b.bottom].map(Math.round)]; }),
          scrim: [...document.querySelectorAll('.palette-scrim')]
            .map((el) => el.firstElementChild?.className ?? '?')
            .join(',')
        });
      })()
    `)
  );
  check(hitTest.onName, 'and nothing is drawn over it', JSON.stringify(hitTest));
  await evaluate(`window.__flyoutGone = false; new MutationObserver(() => {
    if (!document.querySelector('.player-flyout')) window.__flyoutGone = true;
  }).observe(document.body, { childList: true }); true`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', {
      type,
      x: grimjaw.x,
      y: grimjaw.y,
      button: 'left',
      clickCount: 1
    });
  }
  await waitFor(async () => !(await evaluate(`window.__flyoutGone`)));
  check(
    !(await evaluate(`window.__flyoutGone`)),
    'and pressing it replaces the open flyout without ever taking it down'
  );
  check(
    (await evaluate(`document.querySelectorAll('.player-flyout').length`)) === 1,
    'and there is still exactly one flyout — the second click replaced the first'
  );
  const fromRealmText = await evaluate(
    `document.querySelector('.player-flyout')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  check(
    fromRealmText.includes(fromRealm),
    'and the flyout follows it to that person',
    `${fromRealm} :: ${fromRealmText.slice(0, 200)}`
  );

  /*
   * The three questions live here, beside the person they are about -- and the
   * palette does not carry one per person any more (todo 04). Both halves are
   * checked, because removing the flood without keeping the capability
   * reachable is the failure this project calls a command nobody can find.
   */
  const asks = await evaluate(
    `JSON.stringify([...document.querySelectorAll('.player-flyout .player-asks button')]
       .map((b) => b.innerText.trim()))`
  );
  check(
    ['cards.player.ask.health', 'cards.player.ask.where', 'cards.player.ask.comeback'].every(
      (key) => JSON.parse(asks).some((label) => isCopy(label, key))
    ),
    'the flyout is where a player is asked for their health, where they are, and to come back',
    asks
  );

  /*
   * The faces. `ACCESS` is the one with teeth -- it writes to the character's
   * own file -- so it has to be reachable by clicking, which is the half no
   * unit test can assert.
   */
  const faces = await evaluate(
    `JSON.stringify([...document.querySelectorAll('.player-flyout .crumb')].map((c) => c.dataset.tab))`
  );
  check(
    JSON.parse(faces).includes('player') && JSON.parse(faces).includes('access'),
    'the flyout offers its own face and an Access face',
    faces
  );

  const openedAccess = await evaluate(`
    (() => {
      const access = document.querySelector('.player-flyout .crumb[data-tab="access"]');
      if (!access) return false;
      access.click();
      return true;
    })()
  `);
  check(openedAccess, 'the Access face opens');
  await waitFor(async () =>
    evaluate(`
      document.querySelector('.player-flyout .crumb[data-tab="access"]')?.dataset.active === 'true'
    `)
  );

  const access = await evaluate(
    `document.querySelector('.player-flyout')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  /*
   * With `remotes.enabled` off the face says so rather than showing a gate
   * that cannot matter; with it on, as this run leaves it, it says what this
   * person is granted. The two states need different actions from the reader:
   * "off entirely" and "on, and this person has been granted nothing".
   */
  // The value beside the `answering` heading, as the whole of its text.
  const answering = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.player-flyout dt')]
        .map((dt) => [dt.innerText.trim(), dt.nextElementSibling?.innerText.trim() ?? '']))
    `)
  ).find(([term]) => isCopy(term, 'cards.player.access.answering'))?.[1];
  check(
    [
      copyWhole('cards.player.access.off'),
      copyWhole('cards.player.access.nothingAllowed'),
      sentence('cards.player.access.allowedValue', {}, { ...CASE_BLIND, fill: '\\d+' })
    ].some((shape) => shape.test(answering ?? '')),
    'and states whether this person is currently getting through',
    `${answering} :: ${access.slice(0, 240)}`
  );

  /* Whose access it is. The heading says `Player` and the name is on the
     other face, so a gate stated without one is a decision about nobody. */
  check(
    access.includes(fromRealm),
    'and names the person it is a gate for',
    `${fromRealm} :: ${access.slice(0, 200)}`
  );

  /*
   * Per command, not per person. Two chips a row -- Allow and Deny, with
   * neither pressed meaning *unset*, which is what nearly every pair is and
   * what falls through to the gang.
   */
  const stances = await evaluate(
    `JSON.stringify([...document.querySelectorAll('.remote-stance button')]
       .slice(0, 2).map((b) => b.dataset.stance))`
  );
  check(
    JSON.parse(stances).includes('allow') && JSON.parse(stances).includes('deny'),
    'and offers allow and deny per @ command rather than one decision per person',
    stances
  );

  /*
   * The permission reaches the character's own file. That is the assertion
   * worth the most here: a button that looks right and writes nothing is a
   * permission somebody sets, trusts, and does not have.
   */
  const denied = await evaluate(`
    (() => {
      const row = [...document.querySelectorAll('.remote-rows > li')]
        .find((li) => li.querySelector('.remote-name')?.innerText === '@health');
      const button = row?.querySelector('.remote-stance button[data-stance="deny"]');
      if (!button) return false;
      button.click();
      return true;
    })()
  `);
  check(denied, 'denying one @ command is one click');

  /*
   * Wait for the write to come *back* — the chip lights only once the file
   * has reloaded and the profiles have republished — rather than sleeping and
   * hoping. A fixed wait followed by "the panel is still there" passes just as
   * well when the write never happened; the lit chip is the positive control
   * that the round trip the panel has to survive actually ran.
   */
  let lit = false;
  for (let i = 0; i < 40 && !lit; i += 1) {
    lit = await evaluate(`
      (() => {
        const on = document.querySelector('.remote-stance button[data-on="true"]');
        return !!on && on.dataset.stance === 'deny';
      })()
    `);
    if (!lit) await sleep(100);
  }
  check(lit, 'and the deny comes back from the file as the lit chip');

  /*
   * And the panel is still there. This is the assertion that lets a flyout do
   * the Access face's job at all: the click wrote to the options file, the
   * file reloaded, the profiles republished and every card redrew — and a
   * slide-out that went away on any of that would be a gate that closes the
   * moment it is used.
   */
  check(
    await evaluate(`!!document.querySelector('.player-flyout')`),
    'and the flyout stays open through the write it caused'
  );

  const profileFile = path.join(PROFILES_DIR, SESSION, 'profile.yaml');
  const profileText = fs.existsSync(profileFile) ? fs.readFileSync(profileFile, 'utf8') : '';
  check(
    /deny:\s*\n\s*- health/.test(profileText),
    "and it reached this character's own file, not only the screen",
    (profileText.match(/players:[\s\S]{0,160}/)?.[0] ?? profileText.slice(0, 200)).replace(
      /\n/g,
      ' | '
    )
  );

  /* A picture of it, for the same reason the pack has one: spacing is the thing
     no assertion here catches. */
  await capture('smoke-player.png', 'the Player flyout');

  /*
   * Escape puts it away, and the caret is still the game's. A slide-out that
   * could only be closed by clicking elsewhere would be one more thing between
   * the player and the console.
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
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.player-flyout')`)));
  check(
    !(await evaluate(`!!document.querySelector('.player-flyout')`)),
    'and Escape puts the flyout away'
  );

  // The arrival and the standing are two moments, and they reach the Alerts
  // card at two different volumes.
  const alerts = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.alert-list tbody tr')].map((li) => ({
        level: li.dataset.level,
        text: li.querySelector('.alert-text')?.innerText ?? ''
      })))
    `)
  );
  check(
    alerts.some((a) => a.level === 'critical' && /Grimjaw/.test(a.text)),
    'somebody hostile in the realm is worth interrupting for',
    JSON.stringify(alerts.filter((a) => /Grimjaw|Soul/.test(a.text)))
  );
}

// ------------------------------- assert: a card on the rail is a fixed box
//
// Every card here has content whose size the player does not control: a room
// with four items and three people is taller than an empty one, Carrying grows
// with loot, Talk grows as people speak, Alerts grow as things go wrong. A card
// that grows moves every control below it -- and **Stop Movement** is the one
// control reached for *while* the thing moving it is running.
//
// So the check is not "the rail is stable in this fixture"; it is that no card
// derives its height from its contents at all.
{
  const heights = async () =>
    JSON.parse(
      await evaluate(`
        JSON.stringify([...document.querySelectorAll('.rail-cell > .card')].map((c) => ({
          card: c.dataset.card ?? c.className,
          h: Math.round(c.getBoundingClientRect().height),
          // Either the body scrolls, or the card keeps its own scroll region
          // with something pinned around it -- Talk's filters and reply box,
          // Alerts' filters. Both are "the contents move, the card does not".
          scrolls: (() => {
            const body = c.querySelector('.body');
            if (!body) return 'none';
            if (getComputedStyle(body).overflowY === 'auto') return 'body';
            const inner = c.querySelector('.scroller');
            return inner && getComputedStyle(inner).overflowY === 'auto' ? 'scroller' : 'no';
          })()
        })))
      `)
    );

  const before = await heights();
  check(before.length > 0, 'the rail has cards to measure');
  check(
    before.every((c) => c.scrolls === 'body' || c.scrolls === 'scroller'),
    'every card on the rail scrolls its contents rather than growing',
    JSON.stringify(before)
  );

  /*
   * Force the content well past the box: if height came from content at all,
   * this is where it would show. The Alerts card takes anything appended to it.
   */
  await evaluate(`
    (() => {
      const body = document.querySelector('.alert-card .body');
      if (!body) return false;
      const filler = document.createElement('div');
      filler.id = 'smoke-filler';
      filler.style.height = '2000px';
      body.appendChild(filler);
      return true;
    })()
  `);
  // The filler in the box, which is what the heights below are measured against:
  // the claim is that a card does not grow with its contents, so the contents
  // have to be there before it can be made.
  await shown('#smoke-filler');
  const after = await heights();
  const grew = before
    .map((card, index) => ({ card: card.card, before: card.h, after: after[index]?.h ?? 0 }))
    .filter((row) => Math.abs(row.after - row.before) > 1);
  check(
    grew.length === 0,
    'and 2000px of content does not change a single card height',
    JSON.stringify(grew)
  );

  // Which is the whole point: the control below stays where the pointer left it.
  await evaluate(`document.getElementById('smoke-filler')?.remove(), true`);
  await gone('#smoke-filler');
}

// --------------------------------------------- assert: what is worth knowing
//
// The terminal carries every line and that is exactly the problem: the one that
// mattered is three screens up behind a combat burst, and the moment you need
// it is the moment you cannot go looking. The Alerts card is the same facts,
// ranked, and it is proven against lines the real classifier produced -- not
// against a fixture written to match the card.
{
  check(
    await evaluate(`!!document.querySelector('.alert-card')`),
    'the Alerts card is on the rail'
  );

  const rows = await evaluate(`
    JSON.stringify([...document.querySelectorAll('.alert-list tbody tr')].map((li) => ({
      level: li.dataset.level,
      text: li.querySelector('.alert-text')?.innerText ?? ''
    })))
  `);
  const alerts = JSON.parse(rows);
  check(
    alerts.some((a) => a.level === 'warning' && /no exit in that direction/i.test(a.text)),
    'a command that did not run is ranked a warning',
    rows
  );
  check(
    alerts.some((a) => a.level === 'info' && copyRx('cards.alerts.realm.entered').test(a.text)),
    'and somebody arriving is the record, not an emergency'
  );

  /*
   * The default is silence. A feed carrying every block is the terminal again,
   * which is the thing this card exists because of.
   */
  check(
    !alerts.some((a) => /gossips|telepaths/i.test(a.text)),
    'conversation stays on the Talk card rather than being alerted twice'
  );

  /* §6: nothing states a condition by colour alone. */
  check(
    (await evaluate(
      `[...document.querySelectorAll('.alert-list .alert-level')].every((l) => l.innerText.trim().length > 0)`
    )) === true,
    'every alert says its level in words as well as in hue'
  );

  // Filtering, so someone who does not want the record does not get it.
  await evaluate(`
    (() => {
      const chip = document.querySelector('.alert-card .chip.toggle[data-facet="info"]');
      if (chip) chip.click();
      return !!chip;
    })()
  `);
  await waitFor(
    async () =>
      !(await evaluate(
        `[...document.querySelectorAll('.alert-list tbody tr')].some((li) => li.dataset.level === 'info')`
      ))
  );
  check(
    !(await evaluate(
      `[...document.querySelectorAll('.alert-list tbody tr')].some((li) => li.dataset.level === 'info')`
    )),
    'muting a level drops it out of the feed'
  );
  /*
   * And it is remembered, per character, like the rail's arrangement. Having to
   * mute the same thing on every launch is the client asking again after being
   * told.
   */
  check(
    (
      await evaluate(`
      (() => {
        const key = Object.keys(window.localStorage).find((k) => k.startsWith('mudengine.alerts-muted.'));
        return key ? window.localStorage.getItem(key) : '';
      })()
    `)
    ).includes('info'),
    'and the choice is remembered for this character'
  );
  check(
    await evaluate(
      `[...document.querySelectorAll('.alert-list tbody tr')].some((li) => li.dataset.level === 'warning')`
    ),
    'and leaves the others alone'
  );
}
export const railWidthInGame = await consoleSize();
check(
  await evaluate(`!!document.querySelector('.rail')`),
  'the rail is on screen while the character is in the realm'
);

// ------------------------------- assert: chrome never takes the caret from the game
//
// The terminal is where focus lives. A surface that takes no typed input must
// not move it — a card is *read*, and switching it to its second face is a
// mouse action after which the next thing typed still has to reach the game.
{
  await evaluate(`(document.querySelector('.terminal-cell textarea')?.focus(), true)`);
  const before = await waitFor(async () => (await focusPath()) === 'terminal' && 'terminal');
  // Whichever face is not on screen: the one the click moves to.
  const otherFace = await evaluate(
    `document.querySelector('.room-card .crumb[data-tab][data-active="false"]')?.dataset.tab ?? ''`
  );
  await evaluate(`
    (() => {
      const tab = document.querySelector('.room-card .crumb[data-tab=${JSON.stringify(otherFace)}]');
      if (!tab) return false;
      // A real click, mousedown first: that is the event that moves focus, and
      // the one the guard refuses.
      tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      tab.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      tab.click();
      return true;
    })()
  `);
  /*
   * The positive control, without which this proves nothing: the claim is that
   * the caret *stayed* in the terminal, which is true before the click too. So
   * the wait is on the face having actually changed — the click landing — and
   * focus is read once it has.
   */
  await waitFor(async () =>
    evaluate(
      `document.querySelector('.room-card .crumb[data-tab=${JSON.stringify(otherFace)}]')?.dataset.active === 'true'`
    )
  );
  check(
    before === 'terminal' && (await focusPath()) === 'terminal',
    'switching a card face leaves the caret in the terminal',
    `${before} -> ${await focusPath()}`
  );

  // Put the card back on its first face: later checks read what it shows, and
  // a test that quietly leaves the UI somewhere else is a test that breaks the
  // next one for a reason nobody can see.
  await evaluate(`
    (() => {
      const tab = document.querySelector('.room-card .crumb[data-tab="room"]');
      if (tab) tab.click();
      return true;
    })()
  `);
  await waitFor(async () =>
    evaluate(`
      document.querySelector('.room-card .crumb[data-tab="room"]')?.dataset.active === 'true'
    `)
  );
}

// --------------------------------- assert: every filtered list navigates alike
//
// The palette and the room search are the same interaction — type to narrow,
// arrow to choose, Enter to take it — and they were not, because each
// hand-rolled its own key handling. They share `useListNavigation` now, so this
// drives the one that used to be missing it.
{
  const press = async (key, code, vk) => {
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: vk
    });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
  };

  await cdp('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'g',
    code: 'KeyG',
    windowsVirtualKeyCode: 71,
    modifiers: 2
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'g',
    code: 'KeyG',
    windowsVirtualKeyCode: 71,
    modifiers: 2
  });
  await waitFor(async () => await evaluate(`!!document.querySelector('.route-panel')`));
  check(await evaluate(`!!document.querySelector('.route-panel')`), 'the route panel opens');

  // Type into it the way React listens for.
  await evaluate(`
    (() => {
      const el = document.querySelector('.route-panel input');
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'Newhaven');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.focus();
      return true;
    })()
  `);
  const matched = await readUntil(
    () => evaluate(`document.querySelectorAll('.route-matches li[data-active]').length`),
    (matched) => matched > 1
  );
  check(matched > 1, 'the room search finds rooms to choose between', `${matched} matches`);

  const firstActive = await evaluate(
    `[...document.querySelectorAll('.route-matches li[data-active]')].findIndex((li) => li.dataset.active === 'true')`
  );
  await press('ArrowDown', 'ArrowDown', 40);
  const afterDown = await readUntil(
    () =>
      evaluate(
        `[...document.querySelectorAll('.route-matches li[data-active]')].findIndex((li) => li.dataset.active === 'true')`
      ),
    (afterDown) => firstActive === 0 && afterDown === 1
  );
  check(
    firstActive === 0 && afterDown === 1,
    'the down arrow moves the highlight in the room search',
    `${firstActive} -> ${afterDown}`
  );

  await press('ArrowUp', 'ArrowUp', 38);
  await waitFor(
    async () =>
      (await evaluate(
        `[...document.querySelectorAll('.route-matches li[data-active]')].findIndex((li) => li.dataset.active === 'true')`
      )) === 0
  );
  check(
    (await evaluate(
      `[...document.querySelectorAll('.route-matches li[data-active]')].findIndex((li) => li.dataset.active === 'true')`
    )) === 0,
    'and the up arrow moves it back'
  );

  // Typing still types: the arrows are a layer over the field, not a mode.
  await evaluate(`
    (() => {
      const el = document.querySelector('.route-panel input');
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'Newhaven, D');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () =>
      (await evaluate(`document.querySelector('.route-panel input').value`)) === 'Newhaven, D'
  );
  check(
    (await evaluate(`document.querySelector('.route-panel input').value`)) === 'Newhaven, D',
    'and the field keeps taking typed input'
  );

  await press('Enter', 'Enter', 13);
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.route-panel .route-result')`)
  );
  check(
    await evaluate(`!!document.querySelector('.route-panel .route-result')`),
    'Enter takes the highlighted room, not merely the first'
  );

  await press('Escape', 'Escape', 27);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.route-panel')`)));
  check(!(await evaluate(`!!document.querySelector('.route-panel')`)), 'and Escape closes it');
  await waitFor(async () => (await focusPath()) === 'terminal');
  check(
    (await focusPath()) === 'terminal',
    'handing the caret back to the terminal',
    await focusPath()
  );

  /*
   * The palette reaches the same index.
   *
   * It used to search one flat list of the client's own commands, so the one
   * thing somebody types a place name into a search box wanting -- to go there
   * -- was the one thing it could not answer. Driven here rather than in the
   * palette section above because that one runs before a realm is loaded, and
   * a room search with no world answers nothing at all.
   *
   * Asserted as a row, not as a walk: what walking a planned route does is
   * already covered a few hundred lines up, and a smoke run that sends a
   * character somewhere on its way past has to put it back.
   */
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
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, '1 2141');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const gotoRow = await readUntil(
    () =>
      evaluate(`
    [...document.querySelectorAll('.palette li[data-command^="goto:"]')]
      .map((li) => li.dataset.command)
      .join(' | ')
  `),
    (gotoRow) => gotoRow.split(' | ').includes('goto:1/2141')
  );
  check(
    gotoRow.split(' | ').includes('goto:1/2141'),
    'a room reference typed into the palette offers a row that walks there',
    JSON.stringify(gotoRow)
  );
  // And a name, which is the other half of the ask: `1 297` or `Bank of god`.
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'Newhaven, Weapons');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const byName = await readUntil(
    () =>
      evaluate(`
    [...document.querySelectorAll('.palette li[data-command^="goto:"]')]
      .map((li) => li.innerText.replace(/\\s+/g, ' ').trim())
      .join(' | ')
  `),
    (byName) => /Newhaven, Weapons Shop/.test(byName)
  );
  check(
    /Newhaven, Weapons Shop/.test(byName),
    'and a partial room name does too',
    byName.slice(0, 120)
  );
  await press('Escape', 'Escape', 27);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.palette')`)));
  check(
    !(await evaluate(`!!document.querySelector('.palette')`)),
    'and Escape puts the palette away for the checks that follow'
  );
}

const roomCard = (await evaluate(`document.querySelector('.room-card')?.innerText ?? ''`)).replace(
  /\s+/g,
  ' '
);
check(
  /Newhaven, Village Entrance/.test(roomCard),
  'room card shows the room',
  roomCard.slice(0, 90)
);
// The exits are a compass of short codes (`n`, `s`), as the world database
// writes them; the compass names each way in words as its label (role img).
const roomExits = await evaluate(
  `document.querySelector('.room-card .compass[role="img"]')?.getAttribute('aria-label') ?? ''`
);
check(
  /north/i.test(roomExits) && /south/i.test(roomExits),
  'room card shows exits',
  `${roomExits} :: ${roomCard.slice(0, 90)}`
);
check(/Nathaniel/.test(roomCard), 'room card shows occupants', roomCard.slice(0, 90));

/*
 * One label column per card, measured -- and the reason it has to be measured.
 *
 * `.readout` is `grid-template-columns: auto minmax(0, 1fr)`, and CSS sizes an
 * `auto` track from *one grid container's own children*. Every `<dl>` is its
 * own container, so while the Room card drew `Here` and `Items` in two of them
 * each sized its label column against its own longest label and the two value
 * columns began at different x inside one card. Nothing about the text changes
 * when that happens, so only geometry can catch it coming back.
 *
 * The baselines are read off text ranges rather than off the boxes: `dt` and
 * `dd` are stretched to the row, so their *boxes* share a top whatever the type
 * inside them is doing. A value carrying a chip -- an occupant with `hostile`
 * or an alignment cost after it -- has a taller line box than its label, and
 * where the two sit inside those boxes is the thing a reader actually sees.
 */
{
  const layout = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.room-card');
        const lists = [...card.querySelectorAll('.readout')];
        // The first line of text in an element, wherever it is nested.
        const textTop = (el) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            if (!node.textContent.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const box = range.getBoundingClientRect();
            if (box.height > 0) return { top: box.top, bottom: box.bottom };
          }
          return null;
        };
        const rows = lists.flatMap((list) => {
          const terms = [...list.querySelectorAll(':scope > dt')];
          return terms.map((dt) => {
            const dd = dt.nextElementSibling;
            const label = textTop(dt);
            const value = textTop(dd);
            return {
              term: dt.innerText.trim(),
              ddLeft: Math.round(dd.getBoundingClientRect().left),
              // Positive means the value sits lower than its own label.
              drop: label && value ? Math.round(value.top - label.top) : null
            };
          });
        });
        return JSON.stringify({ lists: lists.length, rows });
      })()
    `)
  );
  // At most one: the occupants are their own list now (2026-10-31), so a room
  // with nothing banked, cast, hidden or lying about draws no readout at all.
  check(
    layout.lists <= 1,
    'the room card states its rows in one grid, so one label column serves them all',
    String(layout.lists)
  );
  const dds = [...new Set(layout.rows.map((r) => r.ddLeft))];
  check(
    dds.length <= 1,
    'and every value starts at the same x, whichever row it is on',
    JSON.stringify(layout.rows)
  );
  /*
   * The occupants row was the one reported, and the claim under test is that
   * only the `dt` column was ever at fault -- that the run of names is not
   * itself sitting low. A row whose value carries a chip is exactly where that
   * would show, so it is asserted rather than assumed.
   */
  check(
    layout.rows.every((r) => r.drop === null || Math.abs(r.drop) <= 1),
    'and sits on its label’s own line, chips in the value or not',
    JSON.stringify(layout.rows)
  );
}

// ------------------------------- assert: right-click to copy, on the cards
//
// The console has had this since copy and paste went in and the cards had
// nothing — which is backwards: what a player wants to send somebody is a room
// name, a route, a party member's health or an alert, and every one of those is
// on a card. Reading it off the screen and typing it back in is the thing a
// client exists to avoid.
//
// On `BentoCard`, so it is every card at once rather than the ones somebody
// remembered.
{
  const openOn = (selector) =>
    evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: Math.round(r.left + Math.min(20, r.width / 2)),
          clientY: Math.round(r.top + Math.min(10, r.height / 2))
        }));
        return true;
      })()
    `);

  const labels = async () =>
    JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.popup-menu .entry')].map((b) => b.innerText.trim()))`
      )
    );

  check(await openOn('.room-card .body'), 'right-clicking a card opens a menu');
  await shown('.popup-menu .entry');
  const entries = await labels();
  // Nothing is selected, so "Copy" is absent rather than greyed: unlike the
  // console's menu there are other entries here that do work, and a dead row
  // would only be in the way.
  check(
    entries.some((e) => isCopy(e, 'cards.copyMenu.copyLine')) &&
      entries.some((e) => isCopy(e, 'cards.copyMenu.copyCard')),
    'offering the line under the pointer and the whole card',
    JSON.stringify(entries)
  );
  check(
    !entries.some((e) => isCopy(e, 'cards.copyMenu.copy')),
    'and not offering a Copy that would copy nothing',
    JSON.stringify(entries)
  );
  check(
    entries.every((e) => e.length > 0),
    'every entry says what it does'
  );

  const before = await evaluate(`window.mudengine.pasteText()`);
  await evaluate(`
    (() => {
      const entry = [...document.querySelectorAll('.popup-menu .entry')]
        .find((b) => ${copyWhole('cards.copyMenu.copyCard')}.test(b.innerText.trim()));
      if (entry) entry.click();
      return !!entry;
    })()
  `);
  const after = await readUntil(
    () => evaluate(`window.mudengine.pasteText()`),
    (after) =>
      typeof after === 'string' && /Newhaven, Village Entrance/.test(after) && after !== before
  );
  check(
    typeof after === 'string' && /Newhaven, Village Entrance/.test(after) && after !== before,
    'and Copy card puts what the card says on the clipboard',
    JSON.stringify(String(after).slice(0, 80))
  );
  await waitFor(async () => (await focusPath()) === 'terminal');
  check(
    (await focusPath()) === 'terminal',
    'leaving the caret in the game, like every other menu',
    await focusPath()
  );
}
