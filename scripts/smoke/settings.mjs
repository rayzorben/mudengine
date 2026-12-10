/**
 * Desktop smoke, settings: settings without a text editor.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { copyOf as copy, isCopy } from '../../src/main/app/copyMatch.ts';
import {
  CONFIG,
  COPY_PICKER,
  PROFILES_DIR,
  REALM_PICKER,
  capture,
  cdp,
  check,
  chosenBecomes,
  copyRx,
  copyWhole,
  dropdown,
  evaluate,
  fileBecomes,
  focusPath,
  gone,
  paletteReady,
  readUntil,
  shown,
  valued,
  waitFor
} from './harness.mjs';

// ------------------------------------------ assert: settings without a text editor
//
// A host and a port describe a *character*, not the client, which is why they
// moved into profiles/*.yaml -- fine for somebody who edits YAML and not fine
// as the only way in. This drives the way in, and then reads the file it wrote:
// the whole point is a real file on disk, so a check that only asserts on the
// form has proven nothing.
{
  const openSettings = async () => {
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: ',',
      code: 'Comma',
      windowsVirtualKeyCode: 188,
      modifiers: 2
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: ',',
      code: 'Comma',
      windowsVirtualKeyCode: 188,
      modifiers: 2
    });
    await shown('.settings');
    // And the caret, which the form takes in an effect after it mounts: read in
    // the turn the screen appeared, the terminal still has it.
    await waitFor(async () => (await focusPath()).startsWith('INPUT'));
  };
  /**
   * Types into the field *named* `field` (`FormField`'s `data-field`), rather
   * than into whichever input happens to come first.
   *
   * A form grows fields, and every one of them shifts every position-based
   * selector below it -- silently, into a different field that also accepts
   * text; and a label is the dictionary's to reword. The name is neither.
   */
  const typeField = async (field, value) =>
    evaluate(`
      (() => {
        const input = document.querySelector(
          '.settings-form label[data-field=${JSON.stringify(field)}] input'
        );
        if (!input) return false;
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, ${JSON.stringify(value)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);

  const type = async (selector, value) => {
    await evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued(selector, value);
  };
  /**
   * Clicks a crumb and waits for it to say it is the one on screen.
   *
   * A click is a request; the page under it is re-rendered from whichever
   * section answers, and every one of these is followed by a read of that
   * page. `data-active` is the screen's own answer about which it drew.
   */
  const showCrumb = async (selector, text) => {
    const clicked = await clickText(selector, text);
    await activeText(selector, text);
    return clicked;
  };

  /**
   * Picks a character or a realm out of the rail's picker, and waits for the
   * screen to be showing it. Same reason as `showCrumb`: the form under it is
   * redrawn from whoever was chosen, and every one of these is followed by a
   * read of it.
   *
   * Two presses now rather than one: the picker is a dropdown (todo 02), so it
   * is opened, the row is pressed, and the *closed* control is then read for
   * the name -- which is the assertion that matters, since that is where
   * somebody looks to see whose settings are on screen.
   */
  const pickInList = async (text) => {
    // Opened only if it is not open already: pressing the closed control is a
    // toggle, so a picker somebody left open would be shut by this instead.
    await evaluate(`
      (() => {
        if (!document.querySelector('.settings-nav-choices')) {
          document.querySelector('.settings-nav-chosen')?.click();
        }
        return true;
      })()
    `);
    await waitFor(async () => evaluate(`!!document.querySelector('.settings-nav-choices button')`));
    const clicked = await clickText('.settings-nav-choices button', text);
    await waitFor(async () =>
      evaluate(`
        (document.querySelector('.settings-nav-chosen')?.innerText ?? '')
          .trim().toLowerCase().includes(${JSON.stringify(text.toLowerCase())})
      `)
    );
    return clicked;
  };

  /** Presses a section in the rail by its id, never its words. */
  const clickSection = async (id) =>
    evaluate(`
      (() => {
        const found = document.querySelector('.settings-nav-section[data-section=${JSON.stringify(id)}]');
        if (found) found.click();
        return !!found;
      })()
    `);
  /** The same, then waits for the rail to mark it the one on screen. */
  const showSection = async (id) => {
    const clicked = await clickSection(id);
    await waitFor(async () =>
      evaluate(
        `document.querySelector('.settings-nav-section[data-section=${JSON.stringify(id)}]')?.dataset.active === 'true'`
      )
    );
    return clicked;
  };
  /** A fieldset's row in the rail, by the `data-fieldset` it scrolls to. */
  const clickFieldset = async (id) =>
    evaluate(`
      (() => {
        const found = document.querySelector('.settings-nav-fieldset[data-fieldset=${JSON.stringify(id)}]');
        if (found) found.click();
        return !!found;
      })()
    `);

  /**
   * The picker's own *new* row, by its class rather than its words: chosen, the
   * closed control names nobody, so it carries no realm hint under the name.
   */
  const pickNew = async () => {
    await evaluate(`
      (() => {
        if (!document.querySelector('.settings-nav-choices')) {
          document.querySelector('.settings-nav-chosen')?.click();
        }
        return true;
      })()
    `);
    await shown('.settings-nav-choices .settings-add');
    const clicked = await evaluate(`
      (() => {
        const add = document.querySelector('.settings-nav-choices .settings-add');
        if (add) add.click();
        return !!add;
      })()
    `);
    await waitFor(async () =>
      evaluate(
        `!document.querySelector('.settings-nav-choices') && !document.querySelector('.settings-nav-chosen .hint')`
      )
    );
    return clicked;
  };

  /** Waits for the control naming `text` to be the one marked active. */
  const activeText = async (selector, text) =>
    waitFor(async () =>
      evaluate(`
        [...document.querySelectorAll(${JSON.stringify(selector)})].some(
          (el) =>
            el.dataset.active === 'true' &&
            el.innerText.trim().toLowerCase().includes(${JSON.stringify(text.toLowerCase())})
        )
      `)
    );

  /** The new-character form, drawn and blank — which is what makes it new. */
  const blankForm = async () =>
    waitFor(async () =>
      evaluate(`
        (() => {
          const input = document.querySelector('.settings-form label[data-field="id"] input');
          return !!input && input.value === '';
        })()
      `)
    );

  const clickText = async (selector, text) =>
    evaluate(`
      (() => {
        const found = [...document.querySelectorAll(${JSON.stringify(selector)})]
          .find((el) => el.innerText.trim().toLowerCase().includes(${JSON.stringify(text.toLowerCase())}));
        if (found) found.click();
        return !!found;
      })()
    `);

  /*
   * Findable, which is not the same as present.
   *
   * It was present all along -- twenty-sixth in the palette, called "Characters
   * and servers…" -- and could not be found, because the palette matched on
   * labels and no label contained the word somebody would type. A command
   * nobody can find is a command that does not exist.
   */
  {
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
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
     * Browsing now opens to collapsed groups, so "first in the list" is a
     * claim about the *search*: the screen you go to in order to create a
     * character must be the first thing its own name finds.
     */
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, 'settings');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    const first = await readUntil(
      () => evaluate(`document.querySelector('.palette li[role="option"]')?.dataset.command ?? ''`),
      (first) => first === 'settings'
    );
    check(first === 'settings', 'settings is the first match for its own name', first);

    for (const word of ['settings', 'config', 'password', 'add', 'character', 'server']) {
      await evaluate(`
        (() => {
          const input = document.querySelector('.palette input');
          const set = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype, 'value'
          ).set;
          set.call(input, ${JSON.stringify(word)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()
      `);
      const found = await readUntil(
        () =>
          evaluate(`
        !!document.querySelector('.palette li[data-command="settings"]')
      `),
        (found) => found === true
      );
      check(found === true, `searching "${word}" finds it`);
    }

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
    await gone('.palette');
  }

  await openSettings();
  check(await evaluate(`!!document.querySelector('.settings')`), 'settings opens on its shortcut');
  // It opens on a character rather than an empty pane, so there is something
  // to read and somewhere for the caret to be.
  check(
    (await focusPath()).startsWith('INPUT'),
    'and takes the caret, as a form must',
    await focusPath()
  );

  // The characters already on disk are listed, including the one that cannot
  // load -- the screen is where somebody can do something about that.
  await evaluate(`document.querySelector('.settings-nav-chosen')?.click(), true`);
  await waitFor(async () => evaluate(`!!document.querySelector('.settings-nav-choices')`));
  const listed = JSON.parse(
    await evaluate(
      `JSON.stringify([...document.querySelectorAll('.settings-nav-choices .settings-name')].map((n) => n.innerText.trim()))`
    )
  );
  // Shut again, or the next press on the closed control would only toggle it.
  await evaluate(`document.querySelector('.settings-nav-chosen')?.click(), true`);
  await waitFor(async () => evaluate(`!document.querySelector('.settings-nav-choices')`));
  check(
    listed.includes('Smoke Character'),
    'it lists the characters on disk',
    JSON.stringify(listed)
  );

  // Make one.
  check(await pickNew(), 'it offers a new character');
  await blankForm();
  /*
   * Named by their labels, not by position. `label:nth-of-type(2)` was the
   * display name until "Copy From" appeared above it, and the run that found
   * that had typed a name into the file-name field and refused the save --
   * which reads as the form being broken rather than as the harness being
   * brittle.
   */
  await typeField('id', 'freshly');
  await typeField('name', 'Freshly Made');
  await evaluate(`
    (() => {
      const user = document.querySelector('.settings-form label[data-field="username"] input');
      const pass = document.querySelector('.settings-form label[data-field="password"] input');
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      if (user) { set.call(user, 'someone'); user.dispatchEvent(new Event('input', {bubbles:true})); }
      if (pass) { set.call(pass, 'smoke-password'); pass.dispatchEvent(new Event('input', {bubbles:true})); }
      return !!user && !!pass;
    })()
  `);
  /*
   * And pick the realm, rather than taking whichever one the form defaulted to.
   *
   * The form's default is the realm the client ships as its default
   * (`DEFAULT_REALM_NAME`), which is a value somebody may change; this run
   * writes a realm of its own into the home and the check below is about how
   * the file *refers* to a realm, not about which one. Reading the default was
   * how those two got confused -- the check passed for as long as the shipped
   * default happened to be absent from this home.
   */
  const realmChoice = await dropdown.choose(REALM_PICKER, 'Smoke Realm');
  // The form holding it, which is what Save reads: the control says the value
  // once React has been round.
  const picked =
    realmChoice === 'chosen' ? await chosenBecomes(REALM_PICKER, 'Smoke Realm') : realmChoice;
  check(picked === 'Smoke Realm', 'the realm can be chosen on the character form', picked);
  await evaluate(`document.querySelector('.settings-actions .primary').click(), true`);
  const problem = await readUntil(
    () => evaluate(`document.querySelector('.settings-problem')?.innerText ?? ''`),
    (problem) => problem === ''
  );
  check(problem === '', 'saving a new character is accepted', problem);

  // The point of the whole thing: a real file, that the client can load.
  const written = path.join(PROFILES_DIR, 'freshly', 'profile.yaml');
  check(fs.existsSync(written), 'and a character file appears on disk');
  const yaml = fs.existsSync(written) ? fs.readFileSync(written, 'utf8') : '';
  check(
    /server:\s*Smoke Realm/.test(yaml),
    'referring to the saved server by name, not by address',
    yaml
  );
  check(/username:\s*someone/.test(yaml), 'with the account it was given');

  /*
   * The password is written to the character's own gitignored file and nowhere
   * else -- not into the shared options file, which somebody may well paste
   * into a bug report.
   */
  check(/smoke-password/.test(yaml), 'the password is in the character file');
  check(
    !fs.readFileSync(CONFIG, 'utf8').includes('smoke-password'),
    'and not in the shared options file'
  );

  // And it is never handed back to the window that wrote it: a password in a
  // renderer can reach a devtools snapshot, a crash report or a screenshot.
  const snapshot = await evaluate(`
    window.mudengine.settingsSnapshot().then((s) => JSON.stringify(s))
  `);
  check(
    typeof snapshot === 'string' && !snapshot.includes('smoke-password'),
    'and never travels back to the window',
    typeof snapshot === 'string' ? snapshot.slice(0, 200) : String(snapshot)
  );

  /*
   * Starting a new character from one that already works.
   *
   * The second character on a realm otherwise means retyping a server, a login
   * script, four combat verbs and every threshold. What it must *not* carry is
   * the identity -- two characters under one name is not what anybody means --
   * or the password, which the screen was never told.
   */
  check(await pickNew(), 'a new character to copy into');
  await blankForm();
  {
    // Import From MegaMUD is in the footer with the other imports (the user,
    // 2026-12-06), outlined as the heading's is, and no longer heads the form.
    const megamud = await evaluate(`(() => {
      const button = document.querySelector('.settings-foot .settings-compare[data-compare="megamud"]');
      if (!button) return null;
      return {
        text: button.innerText.trim(),
        outlined: getComputedStyle(button).borderTopWidth !== '0px',
        inForm: document.querySelectorAll('.settings-form [data-field="megamud"]').length
      };
    })()`);
    check(
      megamud !== null &&
        copyWhole('megamud.import').test(megamud.text) &&
        megamud.outlined &&
        megamud.inForm === 0,
      'a new character’s footer has Import From MegaMUD, outlined, and the form has none',
      JSON.stringify(megamud)
    );
  }
  {
    const sources = await dropdown.listed(COPY_PICKER);
    const source = (sources ?? []).find((row) => /smoke character/i.test(row.label));
    const copied =
      sources === null
        ? 'no copy-from control'
        : source === undefined
          ? 'nothing to copy from'
          : await dropdown.choose(COPY_PICKER, source.value);
    check(copied === 'chosen', 'a new character can be started from an existing one', copied);
    // The fields the copy filled in, which the reading below is of. The host is
    // the one carried across that nothing else on this form would have set.
    await waitFor(async () =>
      evaluate(`
        (document.querySelector('.settings-form label[data-field="host"] input')?.value ?? '')
          .length > 0
      `)
    );

    const carried = JSON.parse(
      await evaluate(`
        (() => {
          const field = (name) =>
            document.querySelector('.settings-form label[data-field="' + name + '"]');
          return JSON.stringify({
            id: field('id')?.querySelector('input')?.value ?? '(none)',
            server: document.querySelector(${JSON.stringify(REALM_PICKER)})?.dataset.value ?? '(none)',
            password: field('password')?.querySelector('input')?.value ?? '(none)',
            select: document.querySelector(${JSON.stringify(COPY_PICKER)})?.dataset.value ?? '(none)'
          });
        })()
      `)
    );
    check(carried.server === 'Smoke Realm', 'and takes where it plays with it', carried.server);
    check(carried.id === '', 'but not its name, which is what makes it a different character');
    check(carried.password === '', 'and not its password, which the screen was never told');
    // A dropdown that snapped back to "start empty" the moment it was used would
    // read as one that had not worked.
    check(carried.select !== '', 'and the control keeps saying what it did');
  }

  // A character with nowhere to play is refused where somebody can still fix it,
  // rather than written and then reported and skipped on the next read.
  check(await pickNew(), 'a second new character');
  await blankForm();
  await typeField('id', 'nowhere');
  // Addressed by the field's own name rather than taken as the first dropdown in
  // the form: "Copy From" sits above it once there is a character to copy.
  await dropdown.choose(REALM_PICKER, '');
  await chosenBecomes(REALM_PICKER, '');
  await evaluate(`document.querySelector('.settings-actions .primary').click(), true`);
  await waitFor(
    async () =>
      (await evaluate(`document.querySelector('.settings-problem')?.innerText ?? ''`)).length > 0
  );
  check(
    (await evaluate(`document.querySelector('.settings-problem')?.innerText ?? ''`)).length > 0,
    'a character with nowhere to play is refused, with a reason',
    await evaluate(`JSON.stringify({
      foot: document.querySelector('.settings-foot')?.innerText ?? '',
      id: document.querySelector('.settings-form input')?.value ?? '',
      select: document.querySelector('.settings-form button.select')?.dataset.value ?? '(none)',
      host: document.querySelector('.settings-form label[data-field="host"] input')?.value ??
        '(no host field)'
    })`)
  );
  check(
    !fs.existsSync(path.join(PROFILES_DIR, 'nowhere', 'profile.yaml')),
    'and nothing is written for it'
  );

  /*
   * The panic button, and the warning that has to travel with it.
   *
   * Every MegaMUD-era client offers "disconnect at low health", and on this
   * server family it is one of the more reliable ways to die. A screen that
   * offers it without saying so is worse than one that does not offer it.
   */
  check(await pickInList('smoke character'), 'a character to look at');
  /*
   * Running away and hanging up are in the **Health** section -- MegaMUD's own
   * tab name, which is the vocabulary somebody configuring a MajorMUD client
   * already has (docs/terminology.md §2.2). Reading either fieldset means
   * opening it first; it is not the one long scroll every field used to share.
   */
  /*
   * The Spells section first, because it carries a switch added on 2026-09-06
   * and a setting nobody can reach is one that was never built.
   *
   * Asserted on the field's `name`, which `FormField` requires precisely so a
   * row can be addressed by something other than the words on it: a check
   * keyed on the label would fail the next time the copy is improved, which is
   * not what it is trying to catch.
   */
  check(await clickSection('spells'), 'its Spells section is reachable');
  await waitFor(
    async () =>
      (await evaluate(
        // `data-field` is the identity `FormField` puts in the DOM for exactly
        // this: a row that can be addressed by something other than its words.
        `!!document.querySelector('.settings-form [data-field="invoke-items"] input')`
      )) === true
  );
  check(
    (await evaluate(
      // `data-field` is the identity `FormField` puts in the DOM for exactly
      // this: a row that can be addressed by something other than its words.
      `!!document.querySelector('.settings-form [data-field="invoke-items"] input')`
    )) === true,
    'and blessing from an item can be switched on there'
  );

  check(await showSection('health'), 'its Health section is reachable');

  /*
   * A fieldset in the rail is an address, and pressing one moves the *form*.
   *
   * Two defects, one gesture. `scrollToFieldset` queried a bare
   * `[data-fieldset]`, but the rail's own buttons carry that attribute too and
   * come first in the document -- so the query returned the button just
   * pressed, and the smooth scroll ran on the rail while the form stayed where
   * it was. And a press only ever scrolled: a fieldset belonging to another
   * section did not switch to it, and its fields are not in the DOM at all
   * until it is shown.
   *
   * Asserted on `scrollTop` of the two scrollers rather than on anything
   * visible, because "did the right element move" is the whole question. The
   * positive control is the scroll down: if the form could not be scrolled in
   * the first place, a later `scrollTop` of 0 would prove nothing at all.
   */
  {
    const formTop = async () =>
      evaluate(`document.querySelector('.settings-form')?.scrollTop ?? -1`);
    const railTop = async () =>
      evaluate(`document.querySelector('.settings-nav')?.scrollTop ?? -1`);

    /*
     * The positive control, and the reason it is a *short* form.
     *
     * At the smoke's own 1600x900 the whole of Health fits with 140px to
     * spare, so every fieldset in it is on screen already and a jump that did
     * nothing whatever would satisfy any assertion about where the fieldset
     * ended up. Capping the form's height makes the target genuinely
     * off-screen, which is the only state in which "it was brought into view"
     * is a claim about the jump rather than about the window.
     */
    await evaluate(`
      (() => {
        const form = document.querySelector('.settings-form');
        if (form) {
          form.style.maxHeight = '240px';
          form.scrollTop = 0;
        }
        return true;
      })()
    `);
    const hidden = await evaluate(`
      (() => {
        const form = document.querySelector('.settings-form');
        const target = form?.querySelector('fieldset[data-fieldset="health-potions"]');
        if (!form || !target) return false;
        return target.getBoundingClientRect().top >= form.getBoundingClientRect().bottom;
      })()
    `);
    check(hidden === true, 'the potion fieldset starts off the foot of the form');

    const railBefore = await railTop();
    check(await clickFieldset('health-potions'), 'its potion fieldset is a rail row');
    /*
     * What "in view" means, measured on the geometry rather than on
     * `scrollTop`: the fieldset ends up inside the form's own box.
     *
     * Not "flush with the top", which `block: 'start'` promises only where
     * there is room below to put it there. This one is the last fieldset in
     * Health, so the scroller runs out first and leaves it part-way down --
     * asserting 0 here measured the length of the section, not the jump.
     *
     * `scrollIntoView` is smooth, so this settles over several frames -- waited
     * for, never slept on.
     */
    const seen = async () =>
      evaluate(`
        (() => {
          const form = document.querySelector('.settings-form');
          const target = form?.querySelector('fieldset[data-fieldset="health-potions"]');
          if (!form || !target) return null;
          const box = form.getBoundingClientRect();
          const at = target.getBoundingClientRect();
          return JSON.stringify({
            top: Math.round(at.top - box.top),
            within: at.top >= box.top - 4 && at.top < box.bottom
          });
        })()
      `);
    await waitFor(async () => {
      const state = await seen();
      return state !== null && JSON.parse(state).within === true;
    });
    const state = JSON.parse((await seen()) ?? '{"within":false,"top":null}');
    check(state.within === true, `and the fieldset is brought into view (${state.top}px down)`);
    /*
     * And the form is what moved to do it. This is the half that fails against
     * the old `[data-fieldset]` query: the rail's own button matched first, so
     * the smooth scroll ran on the rail and the form never moved -- with the
     * fieldset left wherever it happened to be, which at a tall enough window
     * is already on screen. Hence both halves.
     */
    check((await formTop()) > 0, `which took scrolling the form to get to (${await formTop()}px)`);
    check((await railTop()) === railBefore, 'and the rail itself did not scroll instead');

    // The cap was this check's own instrument, not a state the screen ships in.
    await evaluate(`
      (() => {
        const form = document.querySelector('.settings-form');
        if (form) form.style.maxHeight = '';
        return true;
      })()
    `);
  }

  /*
   * Find a setting (todo 04): a field's own label typed into the rail's find
   * field narrows the form to it across sections, and Escape puts it back.
   * The query is read off the screen, never written here.
   */
  {
    const wanted = await evaluate(`
      document.querySelector(
        '.settings-form fieldset[data-fieldset="health-recover"] .settings-field > span'
      )?.firstChild?.textContent?.trim() ?? ''
    `);
    check(wanted.length > 0, `a Recover field has a label to look for (${wanted})`);
    const sectionsBefore = await evaluate(
      `document.querySelectorAll('.settings-nav-section').length`
    );
    await evaluate(`
      (() => {
        const input = document.querySelector('.settings-nav .table-find input');
        if (!input) return false;
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, ${JSON.stringify(wanted)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    const found = await waitFor(async () =>
      evaluate(`
        !!document.querySelector(
          '.settings-form fieldset[data-fieldset="health-recover"] .settings-field[data-search="hit"]'
        )
      `)
    );
    check(found, 'the field it names is marked');
    const narrowed = JSON.parse(
      await evaluate(`
        JSON.stringify({
          rows: [...document.querySelectorAll('.settings-nav-section')].map((b) => b.dataset.section),
          heading: !!document.querySelector('.settings-section-heading[data-section="health"]'),
          hidden: document.querySelectorAll('.settings-section[data-search="miss"]').length,
          recover: document.querySelector('fieldset[data-fieldset="health-recover"]')?.offsetParent !== null
        })
      `)
    );
    check(
      narrowed.rows.includes('health') && narrowed.rows.length < sectionsBefore,
      `the rail lists the sections that answer it (${narrowed.rows.join(', ')} of ${sectionsBefore})`
    );
    check(narrowed.heading && narrowed.recover, 'and the form draws Health under its heading');
    check(narrowed.hidden > 0, `and leaves out the sections that do not (${narrowed.hidden})`);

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
    const cleared = await waitFor(async () =>
      evaluate(`
        document.querySelector('.settings-nav .table-find input')?.value === '' &&
          !document.querySelector('.settings-form [data-search]') &&
          !document.querySelector('.settings-section-heading')
      `)
    );
    check(cleared, 'Escape clears the find field and puts every field back');
    check(
      (await evaluate(`!!document.querySelector('.settings-body')`)) &&
        (await evaluate(
          `document.querySelector('.settings-nav-section[data-section="health"]')?.dataset.active === 'true'`
        )),
      'and leaves settings open on the section it was on'
    );
  }

  /*
   * One label column for the whole page, measured rather than eyeballed.
   *
   * This section is where the defect showed: three fieldsets of percentages,
   * one under the other, each drawing its fields a different width. They were
   * wrapping flex lines, and a wrapping flex container distributes each *line*
   * on its own -- so Auto-Retreat's lone threshold took half a row, Auto-Hangup's took
   * the whole of it, and Recover's fourth field wrapped to an x that nothing
   * above it shared. Every one of those is invisible to a DOM assertion about
   * *text*, which is why this one is about geometry.
   *
   * The form, every fieldset in it and every Advanced body are grids of uniform
   * columns now -- not only the `.settings-inline` groups, which is the whole
   * point of the change: a field written straight into a fieldset used to take
   * the entire row, and Spells' Attack Spell fieldset read that way while the
   * Healing fieldset under it was in columns. So every field-grid container on
   * the page is measured rather than the wrapped groups alone, and the check is
   * that every field starts at one of a small set of column positions and that
   * fields sharing a column share a width. Sub-pixel rounding is real -- a 1fr
   * track divided three ways does not land on whole pixels -- so positions are
   * compared to the nearest pixel.
   *
   * A checkbox row and a `wide` field are excluded because both say out loud
   * that they take the row: a checkbox's label is a sentence, and `wide` is
   * what a monster list or a path states about its own value.
   */
  const columns = JSON.parse(
    await evaluate(`
      JSON.stringify(
        [...document.querySelectorAll(
          '.settings-form, .settings-menus, .settings-inline, .settings-advanced-body'
        )].map((group) => {
          const rows = [...group.querySelectorAll(
            ':scope > .settings-field:not(.settings-check):not(.settings-field-wide):not(.settings-field-pair)'
          )];
          // \s in a template literal is s, so the class is read off classList
          // rather than split out of a string with a regex that is not one.
          const container = [
            'settings-form', 'settings-menus', 'settings-inline', 'settings-advanced-body'
          ].find((name) => group.classList.contains(name));
          return rows.map((row) => {
            const box = row.getBoundingClientRect();
            const control = row.querySelector('input, button.select');
            const span = row.querySelector(':scope > span');
            const mark = row.querySelector('.hint-mark');
            return {
              label: span?.innerText.trim() ?? '',
              // Whether this field opens its container, which is what makes it
              // able to say anything about the *first* column -- see the
              // group-of-one check below.
              first: row === group.firstElementChild,
              left: Math.round(box.left),
              width: Math.round(box.width),
              top: Math.round(box.top),
              spanH: span === null ? null : Math.round(span.getBoundingClientRect().height),
              lines: span === null ? 0 : span.getClientRects().length,
              markH: mark === null ? null : Math.round(mark.getBoundingClientRect().height),
              // Where the thing somebody types into actually starts.
              control: control === null ? null : Math.round(control.getBoundingClientRect().top),
              // Which kind of container laid it out -- see the loose-field check.
              container
            };
          });
        }).filter((group) => group.length > 0)
      )
    `)
  );
  const fields = columns.flat();
  check(fields.length > 0, 'the Health page draws its fields in columns', String(fields.length));
  const widths = [...new Set(fields.map((f) => f.width))];
  check(
    widths.length === 1,
    'every grouped field is one column wide, whatever group it is in',
    JSON.stringify(widths)
  );
  /*
   * And a group of one is not a group of one stretched: `auto-fill` keeps the
   * empty tracks precisely so Auto-Hangup's single threshold is the same width as
   * Recover's four. `auto-fit` would collapse them and put the defect back,
   * which is a one-word change nothing else here would catch.
   */
  const lefts = [...new Set(fields.map((f) => f.left))].sort((a, b) => a - b);
  check(
    fields.every((f) => f.left === lefts[0] || lefts.includes(f.left)),
    'and starts at a shared column position, not at one its own group invented',
    JSON.stringify(lefts)
  );
  /*
   * And the group has to *open* with that field for its position to say
   * anything: a group may now begin with a switch -- Auto-Retreat and its
   * threshold are one row -- and a checkbox is two columns wide, so the field
   * after it correctly starts in the third. Without this the check would read
   * a deliberate layout as the collapse it exists to catch.
   */
  const single = columns.find((group) => group.length === 1 && group[0].first);
  check(
    single === undefined || single[0].left === lefts[0],
    'a group holding one field starts in the first column rather than filling the row',
    JSON.stringify(single ?? [])
  );
  /*
   * And a field written straight into a fieldset is one of those columns too --
   * which is the defect this page was reported for. Auto-Potion's verb and
   * Auto-Retreat's strategy are plain fields in a fieldset with no group around
   * them, so if `.settings-menus` ever stops being a grid they go back to full
   * width. Without this the whole measurement above would still pass, because
   * every remaining `.settings-inline` group would be as uniform as ever.
   */
  // Since the settings cleanup (2026-11-30) every Health field sits in a
  // `.settings-inline` row, so the page may have no loose field to measure.
  // The defect is `.settings-menus` ceasing to be a grid, so that is read
  // directly, and any loose field still drawn has to be one column.
  const loose = fields.filter((f) => f.container === 'settings-menus');
  const menuDisplays = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('fieldset.settings-menus')]
        .filter((set) => set.offsetParent !== null)
        .map((set) => getComputedStyle(set).display))
    `)
  );
  check(
    menuDisplays.length > 0 &&
      menuDisplays.every((display) => display === 'grid') &&
      loose.every((f) => f.width === widths[0]),
    'and a field written straight into a fieldset is a column, not a whole row',
    JSON.stringify({ menuDisplays, loose: loose.map((f) => f.label) })
  );
  /*
   * And the controls on one row start at one y.
   *
   * A field is a label above a control, so anything that makes one label taller
   * than its neighbour's pushes only that field's control down -- and a hint
   * mark is exactly that: an icon in a line of small caps. Auto-Retreat's pair had
   * one hinted field and one plain one, and the two inputs sat on different
   * lines because of it. Grouped by the row the fields landed on, since a group
   * of four wraps on a narrow dialog and row two is not row one.
   */
  const misaligned = columns
    .flatMap((group) => {
      const byRow = new Map();
      for (const field of group) {
        if (field.control === null) continue;
        byRow.set(field.top, [...(byRow.get(field.top) ?? []), field]);
      }
      return [...byRow.values()];
    })
    .filter((row) => new Set(row.map((f) => f.control)).size > 1);
  check(
    misaligned.length === 0,
    'and the controls on one row start at one y, hint mark above them or not',
    JSON.stringify(misaligned)
  );

  /*
   * Every percentage on this page says what it is worth and where the line is.
   *
   * Two claims, and the second is the one a stylesheet can break silently. The
   * figure is an overlay in the input's own grid cell (`.field-figure`), so
   * "right-aligned, inside the field, clear of the text" is geometry rather than
   * markup; the bar is a background on the input, so what can be asserted is
   * that it is *there* and that its fill and its band are the ones the value
   * implies. A field at 0 draws neither: 0 means never.
   */
  const percents = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-form .settings-field')]
        .map((field) => {
          const input = field.querySelector('input');
          const figure = field.querySelector('.field-figure');
          if (!input || !/^[0-9]*$/.test(input.value)) return null;
          const box = input.getBoundingClientRect();
          const mark = figure ? figure.getBoundingClientRect() : null;
          return {
            label: field.querySelector('span')?.innerText.trim() ?? '',
            value: input.value,
            bar: input.classList.contains('has-bar'),
            fill: input.style.getPropertyValue('--bar-fill'),
            level: input.getAttribute('data-level'),
            figure: figure ? figure.innerText.trim() : null,
            inside: mark ? mark.right <= box.right + 1 && mark.left > box.left : null,
            trailing: mark ? box.right - mark.right < box.width / 2 : null
          };
        })
        .filter((entry) => entry !== null && entry.bar))
    `)
  );
  check(percents.length > 0, 'the health page has percentage fields with a bar');
  check(
    percents.every((entry) => entry.fill === `${entry.value}%`),
    'and each bar is filled to the figure in its own field',
    JSON.stringify(percents.slice(0, 4))
  );
  check(
    percents.every((entry) => ['ok', 'caution', 'critical'].includes(entry.level)),
    'in one of the three bands the vitals card uses',
    JSON.stringify(percents.map((entry) => entry.level))
  );
  const withFigure = percents.filter((entry) => entry.figure);
  check(
    withFigure.length > 0 && withFigure.every((entry) => /^\d+\/\d+$/.test(entry.figure)),
    'and says what the percentage is worth, as x/y',
    JSON.stringify(withFigure.map((entry) => entry.figure))
  );
  check(
    withFigure.every((entry) => entry.inside && entry.trailing),
    'right-aligned inside the field it belongs to',
    JSON.stringify(withFigure.slice(0, 3))
  );

  /* The page the misalignment was reported from, so the geometry above has a
     picture beside it. */
  await capture('smoke-settings-health.png', 'the Health page, whose fields share a column');

  const warning = await evaluate(`
    document.querySelector('.settings-form fieldset[data-fieldset="health-hangup"] .settings-warn')
      ?.innerText ?? ''
  `);
  /*
   * One sentence, in the open. The rule this screen now follows is that an
   * explanation goes behind a hint mark -- and a *warning* about something that
   * can cost a character does not, because a warning nobody sees until
   * afterwards is not a warning. So the assertion is that the warning is drawn
   * in the open, whole, beside the setting -- its words are the dictionary's.
   */
  check(
    copyRx('settings.health.hangUpWarning').test(warning),
    'the hangup setting says what it costs',
    warning.slice(0, 160)
  );

  /* And that escape is on the same screen, above it: the safe option is the
     one somebody should meet first. Read by each fieldset's id. */
  const escapes = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')]
        .map((f) => f.dataset.fieldset))
    `)
  );
  check(
    escapes.includes('health-retreat') && escapes.includes('health-hangup'),
    'and names the escape that actually works',
    JSON.stringify(escapes)
  );
  check(
    escapes.includes('health-retreat'),
    'and running away is offered too',
    JSON.stringify(escapes)
  );
  check(
    escapes.indexOf('health-retreat') < escapes.indexOf('health-hangup'),
    'and it comes first, because it is the one that works'
  );
  /*
   * And resting is above both, which is the ordering the whole section is for:
   * the thing a character does about a number *before* it becomes a decision
   * about whether to still be in the room. `automation.health`, MegaMUD's
   * "Rest if below".
   */
  check(
    escapes.includes('health-recover') &&
      escapes.indexOf('health-recover') < escapes.indexOf('health-retreat'),
    'with recovering above both, because it comes first in a fight going wrong',
    JSON.stringify(escapes)
  );

  /*
   * The Movement section, and the layout half of this screen that a DOM
   * assertion about words cannot see.
   *
   * It was reported as a picture: six switches and two counts, each on a line
   * of its own, running off the bottom of the dialog with two thirds of the
   * width empty beside every one of them. A checkbox row took the whole row
   * because its label is a sentence rather than a caption -- true, and not a
   * reason to spend 900px on twenty characters. So a check is two columns now,
   * and this is the measurement of that, because nothing about it changes a
   * single string on the screen.
   *
   * Three things are asserted, and each is a way the change could be wrong:
   * that two switches actually share a line (otherwise nothing happened), that
   * every switch is the same width (the uniform-column rule the fields already
   * follow), and that no field grid overflows -- an item spanning two columns
   * in a grid that has one creates an implicit third and pushes the row out of
   * the dialog, which is the failure the media-query floor exists to prevent.
   */
  check(await showSection('movement'), 'its Movement section is reachable');
  const switches = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-form .settings-check')].map((el) => {
        const box = el.getBoundingClientRect();
        return {
          label: el.innerText.trim(),
          left: Math.round(box.left),
          top: Math.round(box.top),
          width: Math.round(box.width)
        };
      }))
    `)
  );
  check(switches.length >= 4, 'the Movement section draws its switches', String(switches.length));
  const shared = switches.filter((one) =>
    switches.some((other) => other !== one && other.top === one.top)
  );
  check(
    shared.length >= 2,
    'and two switches share a line rather than taking one each',
    JSON.stringify(shared.map((s) => s.label))
  );
  const switchWidths = [...new Set(switches.map((s) => s.width))];
  check(
    switchWidths.length === 1,
    'and every switch is the same width, whichever group it is in',
    JSON.stringify(switchWidths)
  );
  /*
   * The overflow floor, asked of the laid-out element rather than computed from
   * the window: a grid whose item spans more columns than it has does not
   * report an error, it just gets wider than its box.
   */
  const spilling = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll(
        '.settings-form, .settings-menus, .settings-inline, .settings-advanced-body'
      )].filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className + ':' + el.scrollWidth + '>' + el.clientWidth))
    `)
  );
  check(spilling.length === 0, 'and no field grid is wider than its box', JSON.stringify(spilling));

  /*
   * And the count a switch discloses lands beside it, not under whichever
   * switch happened to wrap above it. "Bashes per door" beneath "Auto-Pick
   * Locks" is a number attached to the wrong setting, which is the thing that
   * makes this a grouping change and not only a shorter one.
   */
  /*
   * The switch answers, whichever way it starts.
   *
   * It used to have to start **off** — the check clicked it on and failed if it
   * was already checked — which stopped being true on 2026-09-07 when opening
   * a door on a planned way became the default (todo 06). What is being
   * asserted here is the *control*, not the shipped answer, so it presses and
   * reads back the other value; what ships is asserted in `config.test.ts`.
   */
  const doorSwitch = `
    (() => {
      const box = document.querySelector('.settings-check[data-field="open-doors"]');
      const input = box?.querySelector('input');
      if (!input) return 'missing';
      return String(input.checked);
    })()
  `;
  const doorsWere = await evaluate(doorSwitch);
  check(doorsWere !== 'missing', 'opening doors on the way is a switch on this page', doorsWere);
  await evaluate(`
    (() => {
      const box = document.querySelector('.settings-check[data-field="open-doors"]');
      box?.querySelector('input')?.click();
      return true;
    })()
  `);
  const doorsNow = await readUntil(
    () => evaluate(doorSwitch),
    (doorsNow) => doorsNow !== doorsWere
  );
  check(
    doorsNow !== doorsWere,
    'and it can be pressed the other way',
    `${doorsWere} -> ${doorsNow}`
  );
  /*
   * And left **on**, because the count below is disclosed by this switch: the
   * geometry check that follows is about a row that exists only while it is.
   */
  if (doorsNow !== 'true') {
    await evaluate(`
      (() => {
        const box = document.querySelector('.settings-check[data-field="open-doors"]');
        box?.querySelector('input')?.click();
        return true;
      })()
    `);
  }
  await waitFor(async () => evaluate(`!!document.querySelector('[data-field="open-tries"]')`));
  const paired = JSON.parse(
    await evaluate(`
      (() => {
        const box = document.querySelector('.settings-check[data-field="open-doors"]');
        const tries = document.querySelector('[data-field="open-tries"]');
        if (!box || !tries) return JSON.stringify({ found: false });
        const a = box.getBoundingClientRect();
        const b = tries.getBoundingClientRect();
        return JSON.stringify({
          found: true,
          beside: Math.round(b.left) > Math.round(a.left),
          // The count is a label above its control, so it is taller than the
          // switch: what makes them one row is that the switch sits inside the
          // count's vertical span, not that the two tops agree.
          sameRow: a.top >= b.top - 1 && a.bottom <= b.bottom + 1,
          check: [Math.round(a.left), Math.round(a.top), Math.round(a.bottom)],
          count: [Math.round(b.left), Math.round(b.top), Math.round(b.bottom)]
        });
      })()
    `)
  );
  check(
    paired.found && paired.beside && paired.sameRow,
    'and the count it discloses is on the same row, to its right',
    JSON.stringify(paired)
  );

  await capture('smoke-settings-movement.png', 'switches in columns, each with its own count');

  /*
   * The Remotes section: whether this character answers another player's `@`
   * commands, and which ones.
   *
   * It exists because the engine shipped without it and the setting was
   * reachable only by finding `automation.remotes` in the options file -- the
   * same failure as a command nobody can find. So what is asserted is
   * *reachability*: the tab is there, the warning is in the open beside the
   * hangup one, and ticking the box reaches this character's own file rather
   * than only the options file everybody inherits.
   */
  check(await showSection('remotes'), 'its Remotes section is reachable');
  const answering = await evaluate(`
    document.querySelector('.settings-form fieldset[data-fieldset="remotes"] .settings-warn')
      ?.innerText ?? ''
  `);
  /*
   * In the open, not behind a hint mark, for the reason the hangup warning is:
   * what this switch turns on is a channel by which somebody else's typing
   * moves this character, and a warning read afterwards is not a warning.
   */
  /*
   * It used to assert the warning said *everyone* is answered, which was true
   * until the gate was built: the switch now says "be reachable" and the lists
   * say by whom and for what, and a warning still claiming the old behaviour
   * would be the screen describing a client that no longer exists.
   */
  check(
    copyRx('settings.remotes.channelWarning').test(answering),
    'the remotes setting says in the open that the switch alone answers nobody',
    answering.slice(0, 200)
  );

  // The switch ships on (2026-10-07), so it is turned off and then on again,
  // each time read back from the file: the form saves itself.
  const clickAnswering = (checked) =>
    evaluate(`
      (() => {
        const box = document.querySelector('.settings-check[data-field="remotes-enabled"]');
        const input = box?.querySelector('input');
        if (!input || input.checked !== ${checked}) return false;
        input.click();
        return true;
      })()
    `);
  const answeringInFile = async (value) => {
    const shape = new RegExp(`remotes:\\s*\\n\\s*enabled: ${value}`);
    const text = await readUntil(
      () =>
        (async () => {
          const file = path.join(PROFILES_DIR, 'smoke', 'profile.yaml');
          if (!fs.existsSync(file)) return '(no profile file)';
          return fs.readFileSync(file, 'utf8');
        })(),
      (text) => shape.test(text)
    );
    return [
      shape.test(text),
      (text.match(/remotes:[\s\S]{0,40}/)?.[0] ?? '(no remotes block)').replace(/\n/g, ' | ')
    ];
  };
  check(await clickAnswering(true), 'answering ships on and can be switched off');
  const [offInFile, offDetail] = await answeringInFile(false);
  check(offInFile, 'and off reaches this character’s own file', offDetail);
  check(await clickAnswering(false), 'answering can be switched on again');
  const [onInFile, onDetail] = await answeringInFile(true);
  check(onInFile, 'and it reaches this character’s own file, not only the options file', onDetail);

  /*
   * And the grid that arrived with the per-command gate: fifty-seven rows, of
   * which only the ones this client can answer are settable. What is asserted
   * is that *Allow all* reaches the file -- the button exists because granting
   * twenty remotes one click at a time is a control nobody uses, and a bulk
   * action that silently wrote nothing would be indistinguishable from one that
   * worked.
   */
  await waitFor(
    async () =>
      await evaluate(`
      (() => {
        const list = document.querySelector('.remote-list[data-mode="gang"]');
        if (!list) return false;
        const rows = list.querySelectorAll('.remote-rows > li').length;
        return rows > 40;
      })()
    `)
  );
  check(
    await evaluate(`
      (() => {
        const list = document.querySelector('.remote-list[data-mode="gang"]');
        if (!list) return false;
        const rows = list.querySelectorAll('.remote-rows > li').length;
        return rows > 40;
      })()
    `),
    'the gang grid lists the whole @ vocabulary, not only the answerable part'
  );
  // Read off the rows rather than the warning's words: `@relog` and `@panic!`
  // can be granted, and each row says it waits on Allow @relog and @panic!
  // (todo 118).
  check(
    await evaluate(`
      [...document.querySelectorAll('.remote-list[data-mode="gang"] .remote-rows > li')]
        .filter((li) => ['@relog', '@panic!'].includes(li.querySelector('.remote-name')?.innerText))
        .map((li) => li.dataset.settable + ':' + (li.querySelector('.quiet-note') !== null))
        .join(',') === 'true:true,true:true'
    `),
    'and grants what waits on its own switch only with that said on the row'
  );
  check(
    await evaluate(`
      (() => {
        const list = document.querySelector('.remote-list[data-mode="gang"]');
        const button = list?.querySelector('.remote-list-bulk button[data-bulk="allow"]');
        if (!button) return false;
        button.click();
        return true;
      })()
    `),
    'and “Allow all” is one click'
  );
  const grantedInFile = await fileBecomes(
    path.join(PROFILES_DIR, 'smoke', 'profile.yaml'),
    (text) => /gang:[\s\S]{0,400}- health/.test(text)
  );
  check(
    /gang:[\s\S]{0,400}- health/.test(grantedInFile),
    'which reaches the file as a written-out list rather than a wildcard',
    (grantedInFile.match(/gang:[\s\S]{0,80}/)?.[0] ?? '(no gang list)').replace(/\n/g, ' | ')
  );

  /*
   * Auto-combat's settings. Whether it runs is the toolbar's switch, held by
   * the session, so the section has no checkbox for it and draws every field
   * whatever the switch says (todo 20261102-1830-01).
   */
  check(await clickSection('combat'), 'its Combat section is reachable');
  // Drawn first, so the checkbox's absence is read off a section that is there.
  await waitFor(async () =>
    evaluate(`!!document.querySelector('.settings-form fieldset[data-fieldset="combat-attacks"]')`)
  );
  check(
    await evaluate(`!document.querySelector('.settings-check[data-field="combat"]')`),
    'the Combat section has no auto-combat checkbox'
  );
  const verbs = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')]
        .map((f) => f.dataset.fieldset))
    `)
  );
  check(
    verbs.includes('combat-attacks'),
    'and it offers what to swing with',
    JSON.stringify(verbs)
  );
  check(verbs.includes('combat-monsters'), 'and what the realm’s own columns refuse');

  /*
   * And the monster list beside it (todo 01, 104). Three assertions, because
   * the thing that could go wrong is not the drawing: the list is merged
   * across global, realm and character, so the form must show this character's
   * OWN rows -- seeding it from the merged list and saving would write the
   * realm's and the global file's rows into this character's file, pinning
   * down rules it was only inheriting.
   */
  check(
    verbs.includes('combat-mob-rules'),
    'and one row per monster for how to treat it',
    JSON.stringify(verbs)
  );
  const ranking = await evaluate(`
    (() => {
      const box = document.querySelector('.settings-form fieldset[data-fieldset="combat-mob-rules"]');
      if (!box) return 'no monster rules fieldset';
      const add = box.querySelector('button.add-step');
      if (!add) return 'no add button';
      const before = box.querySelectorAll('.mob-rule-line').length;
      add.click();
      return JSON.stringify({ before, bands: null });
    })()
  `);
  check(/"before":0/.test(ranking), 'the list starts empty on this character', ranking);
  /** The first monster rule's treatment dropdown. */
  const MOB_PICKER =
    '.settings-form fieldset[data-fieldset="combat-mob-rules"] .mob-rule-line button.select';
  const rowCount = await readUntil(
    () =>
      evaluate(
        `document.querySelectorAll('.settings-form fieldset[data-fieldset="combat-mob-rules"] .mob-rule-line').length`
      ),
    (rows) => rows === 1
  );
  const ranked =
    rowCount === 0
      ? 'no row'
      : JSON.stringify({
          rows: rowCount,
          bands: ((await dropdown.listed(MOB_PICKER)) ?? []).map((row) => row.value)
        });
  check(
    /"rows":1/.test(ranked) && /"never".*"first".*"high".*"default".*"low".*"last"/.test(ranked),
    'and a row offers never-attack ahead of the five bands, in the order they are attacked',
    ranked
  );
  /*
   * A banded row draws how it is fought on a second line under the monster
   * (todo 816). `.settings-steps li` is a flex row, so without the column rule
   * the two lines sat side by side and the name field was squeezed to nothing
   * (2026-10-22, a gravedigger row with no gravedigger on it). Measured, since
   * the DOM was right the whole time.
   */
  await dropdown.choose(MOB_PICKER, 'last');
  const banded = await readUntil(
    () =>
      evaluate(`
    (() => {
      const box = document.querySelector('.settings-form fieldset[data-fieldset="combat-mob-rules"]');
      const li = box?.querySelector('.settings-mob-rules li');
      const line = li?.querySelector('.mob-rule-line');
      const detail = li?.querySelector('.mob-rule-detail');
      const name = line?.querySelector('input[role="combobox"]');
      const select = line?.querySelector('button.select');
      if (!line || !detail || !name || !select) return JSON.stringify({ detail: !!detail });
      const l = line.getBoundingClientRect();
      const d = detail.getBoundingClientRect();
      return JSON.stringify({
        detail: true,
        nameWidth: Math.round(name.getBoundingClientRect().width),
        selectWidth: Math.round(select.getBoundingClientRect().width),
        lineWidth: Math.round(l.width),
        liWidth: Math.round(li.getBoundingClientRect().width),
        detailBelow: d.top >= l.bottom - 1
      });
    })()
  `),
    (read) => /"detail":true/.test(read)
  );
  const bandedRow = (() => {
    try {
      return JSON.parse(banded);
    } catch {
      return {};
    }
  })();
  check(
    bandedRow.detail === true &&
      bandedRow.detailBelow === true &&
      bandedRow.lineWidth === bandedRow.liWidth,
    'and a banded row draws how it is fought on a line of its own, under the monster',
    banded
  );
  // The name takes the row's leftover (`minmax(0, 1fr)`), the dropdown only its
  // own words; squeezed, the name was 0 wide beside a full dropdown.
  check(
    bandedRow.nameWidth >= bandedRow.selectWidth,
    'and the monster name field is at least as wide as the treatment beside it',
    banded
  );
  // Taken back off: this run does not save, and a later assertion reads the
  // same form.
  await evaluate(`
    (() => {
      const box = document.querySelector('.settings-form fieldset[data-fieldset="combat-mob-rules"]');
      const remove = box?.querySelector(${JSON.stringify(
        `.mob-rule-line button[aria-label=${JSON.stringify(copy('settings.combat.mobRuleRemoveAria', { number: 1 }))}]`
      )});
      if (remove) remove.click();
      return true;
    })()
  `);
  /*
   * The rewrite editor (user, 2026-11-09): a record's fields are rows of their
   * own in the sidebar, a brace offers the tags that answer to what follows
   * it, Tab takes one and Escape closes the list before the editor, and a
   * line has room past its last character instead of ending under the
   * scrollbar.
   */
  check(await showSection('rewrites'), 'its Rewrites section is reachable');
  {
    const editPack = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.rewrite-list li')].find(
          (li) => li.querySelector('.hint')?.textContent.trim() === ${JSON.stringify(copy('settings.rewrites.entities.inventory'))}
        );
        const edit = row?.querySelector('button');
        edit?.click();
        return !!edit;
      })()
    `);
    check(editPack, 'the inventory design can be opened');
    await shown('.rewrite-editor .rewrite-template');
    check(
      await evaluate(
        `[...document.querySelectorAll('.rewrite-sidebar .rewrite-record .rewrite-field-row code')].some((code) => code.textContent === '{item.action.autoDrop}')`
      ),
      'and the item actions are rows in its sidebar'
    );
    const original = await evaluate(
      `document.querySelector('.rewrite-editor .rewrite-template').value`
    );
    await evaluate(`
      (() => {
        const area = document.querySelector('.rewrite-editor .rewrite-template');
        area.focus();
        area.setSelectionRange(area.value.length, area.value.length);
        return true;
      })()
    `);
    await cdp('Input.insertText', { text: '\n{item.action.au' });
    await shown('.rewrite-editor .tag-options');
    const offered = await evaluate(
      `[...document.querySelectorAll('.rewrite-editor .tag-options li code')].map((code) => code.textContent).join(' ')`
    );
    check(
      offered.startsWith('{item.action.autoDrop}'),
      'typing a brace offers the tags that answer to it',
      offered.slice(0, 120)
    );
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9
    });
    await waitFor(async () =>
      (
        await evaluate(`document.querySelector('.rewrite-editor .rewrite-template').value`)
      ).endsWith('{item.action.autoDrop}')
    );
    check(
      (
        await evaluate(`document.querySelector('.rewrite-editor .rewrite-template').value`)
      ).endsWith('\n{item.action.autoDrop}'),
      'and Tab puts the whole tag in place of what was typed'
    );
    await cdp('Input.insertText', { text: ' {bri' });
    await shown('.rewrite-editor .tag-options');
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
    await waitFor(
      async () => !(await evaluate(`!!document.querySelector('.rewrite-editor .tag-options')`))
    );
    check(
      !(await evaluate(`!!document.querySelector('.rewrite-editor .tag-options')`)) &&
        (await evaluate(`!!document.querySelector('.rewrite-editor')`)),
      'and Escape closes the list and leaves the editor open'
    );
    /*
     * The room past the longest line: the frame scrolls as far as the line's
     * width plus the textarea's right padding, which a textarea scrolling
     * itself leaves out.
     */
    const room = JSON.parse(
      await evaluate(`
        (() => {
          const area = document.querySelector('.rewrite-editor .rewrite-template');
          if (!area) return JSON.stringify({ past: -1, padding: 0, missing: true });
          const frame = area.parentElement;
          const style = getComputedStyle(area);
          const context = document.createElement('canvas').getContext('2d');
          context.font = style.font;
          const longest = Math.max(...area.value.split('\\n').map((line) => context.measureText(line).width));
          const end = longest + parseFloat(style.paddingLeft);
          return JSON.stringify({ past: Math.round(frame.scrollWidth - end), padding: parseFloat(style.paddingRight) });
        })()
      `)
    );
    check(
      room.past >= room.padding - 2,
      'and a long line has room past its last character',
      JSON.stringify(room)
    );
    await capture('smoke-rewrite-editor.png', 'the rewrite editor with a tag completed');
    await evaluate(`
      (() => {
        const area = document.querySelector('.rewrite-editor .rewrite-template');
        if (!area) return false;
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        set.call(area, ${JSON.stringify(original)});
        area.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await evaluate(`document.querySelector('.rewrite-editor-done')?.click() ?? true`);
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.rewrite-editor')`)));
  }

  /*
   * The loops a character walks, in the Hunting section.
   *
   * The client ships 420 of MegaMUD's own in resources/loops/megamud.yaml, and
   * until this existed the only way to use one was to open that file, find a
   * loop among four hundred, and paste it into a character by hand. That is
   * the same failure as a command nobody can find: the feature was there and
   * was reachable only by somebody who already knew it was.
   *
   * So what is asserted here is the whole gesture -- the shelf opens, it is
   * full, a search narrows it, a click puts a loop on this character and
   * another takes it off -- because every one of those is a step where a
   * feature stops being reachable.
   */
  check(await showSection('hunting'), 'its Hunting section is reachable');
  {
    const legends = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')].map((f) => f.dataset.fieldset))`
      )
    );
    check(
      legends.includes('loops'),
      'the Hunting section offers this character’s loops',
      JSON.stringify(legends)
    );

    /* The character's own list first: it states one in its profile, and a form
       that did not show it would write over it on the next save. */
    const listed = () =>
      evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-loops .loop-name')].map((n) => n.innerText.trim()))`
      ).then(JSON.parse);
    const already = await listed();
    check(
      already.some((name) => /smoke loop/i.test(name)),
      'and shows the loop this character already walks',
      JSON.stringify(already)
    );

    check(
      await evaluate(`
        (() => {
          const add = document.querySelector('fieldset[data-fieldset="loops"] button.add-step');
          if (add) add.click();
          return !!add;
        })()
      `),
      'the shelf can be opened'
    );
    // The catalogue crosses IPC on the first open; four hundred loops out of
    // a file, so it is not instant.
    const shelved = await readUntil(
      () => evaluate(`document.querySelectorAll('.loop-options li').length`),
      (shelved) => shelved > 400
    );
    check(shelved > 400, 'and it is full of the loops the client ships', `${shelved} on the shelf`);

    // Narrowing it: a row is found by its area, the name whoever recorded it
    // gave it, or any room it walks through, so a word finds a run of them.
    await type('.loop-search input', 'sewer');
    const narrowed = await readUntil(
      () => evaluate(`document.querySelectorAll('.loop-options li').length`),
      (narrowed) => narrowed > 0 && narrowed < shelved
    );
    check(narrowed > 0 && narrowed < shelved, 'and typing narrows it', `${narrowed} match "sewer"`);

    const firstMatch = await evaluate(
      `document.querySelector('.loop-options .loop-name')?.innerText.trim() ?? ''`
    );
    await evaluate(`document.querySelector('.loop-options button').click(), true`);
    const chosen = await readUntil(
      () => listed(),
      (chosen) => chosen.includes(firstMatch) && chosen.length === already.length + 1
    );
    check(
      chosen.includes(firstMatch) && chosen.length === already.length + 1,
      'clicking one puts it on this character, beside what it already walks',
      `${firstMatch} -> ${JSON.stringify(chosen)}`
    );
    /* A shelf row that is already on this character says so, in the same place
       and the same way for every row -- otherwise "is this one on?" is a
       question you answer by scrolling somewhere else. */
    check(
      await evaluate(`document.querySelector('.loop-options button')?.dataset.taken === 'true'`),
      'and the shelf row says it is taken'
    );

    // The same gesture takes it off, which is why a row toggles rather than
    // adds: choosing one already on cannot quietly add a second under one name.
    await evaluate(`document.querySelector('.loop-options button').click(), true`);
    await waitFor(async () => JSON.stringify(await listed()) === JSON.stringify(already));
    check(
      JSON.stringify(await listed()) === JSON.stringify(already),
      'and clicking it again takes it back off, leaving the rest alone'
    );

    // Put it on again and take it off from the character's own list this time
    // -- the two removals are different controls and both have to work.
    await evaluate(`document.querySelector('.loop-options button').click(), true`);
    await waitFor(async () => (await listed()).length === already.length + 1);
    check((await listed()).length === already.length + 1, 'a loop goes back on');
    await evaluate(
      `[...document.querySelectorAll('.settings-loops li button')].at(-1).click(), true`
    );
    await waitFor(async () => JSON.stringify(await listed()) === JSON.stringify(already));
    check(
      JSON.stringify(await listed()) === JSON.stringify(already),
      'and the × on its own row takes it off too, and only it',
      JSON.stringify(await listed())
    );

    check(
      await evaluate(`
        (() => {
          const done = document.querySelector('.loop-picker-head > button');
          if (done) done.click();
          return !!done;
        })()
      `),
      'the shelf puts itself away'
    );
    await waitFor(async () => await evaluate(`!document.querySelector('.loop-picker')`));
    check(await evaluate(`!document.querySelector('.loop-picker')`), 'and it is gone');
  }

  // The realm database, which is what makes a character on a derivative able to
  // route at all -- back in Profile, where "Realm data" lives.
  check(await showSection('profile'), 'back to Character');
  /*
   * The menus on the way in, as a list rather than four named fields.
   *
   * MajorMUD, GreaterMUD, Paradigm and Shift all have different menu systems,
   * and MajorMUD behind WorldGroup can put any amount of custom ANSI and any
   * number of menus in between -- so `selection`, `realm`, `character` and
   * `enterRealm` were one realm's layout written into the client's vocabulary.
   *
   * On the *realm*, because that is what it belongs to: every character on one
   * realm meets the same menus, and a script stored per character is the same
   * answer written out four times with four places to drift.
   */
  {
    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.realms')),
      'the Realms page is reachable'
    );

    const legends = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')].map((f) => f.dataset.fieldset))`
      )
    );
    check(
      legends.includes('realm-login'),
      'a realm says how to get through its menus',
      JSON.stringify(legends)
    );

    const rowsNow = () => evaluate(`document.querySelectorAll('.settings-steps li').length`);
    const before = await rowsNow();

    // The `+`: as many rows as a realm asks for.
    check(
      await evaluate(`
        (() => {
          const add = document.querySelector('fieldset[data-fieldset="realm-login"] button.add-step');
          if (!add) return false;
          add.click();
          return true;
        })()
      `),
      'and offers a + to add another'
    );
    const after = await readUntil(
      () => rowsNow(),
      (after) => after === before + 1
    );
    check(after === before + 1, 'which adds a row', `${before} -> ${after}`);

    // Two fields per row -- when this arrives, send that -- and one box for a
    // pager, which is answered every time it arrives rather than once
    // (`LoginStep.repeat`). Enter is always sent, so a blank answer is a bare
    // Enter.
    check(
      await evaluate(`
        (() => {
          const row = document.querySelector('.settings-steps li:not(.settings-login-head)');
          if (!row) return false;
          const fields = row.querySelectorAll('input:not([type=checkbox])').length;
          const boxes = row.querySelectorAll('input[type=checkbox]').length;
          return fields === 2 && boxes === 1;
        })()
      `),
      'each row is a prompt, the answer to it, and whether it is answered every time'
    );

    // And taken away again, so this leaves the form as it found it.
    check(
      await evaluate(`
        (() => {
          const rows = [...document.querySelectorAll('.settings-steps li')];
          const last = rows[rows.length - 1];
          const remove = last?.querySelector('button');
          if (!remove) return false;
          remove.click();
          return true;
        })()
      `),
      'and a row can be removed'
    );
    await waitFor(async () => (await rowsNow()) === before);
    check((await rowsNow()) === before, 'leaving the script as it was');

    /*
     * The loops that belong to the *place*.
     *
     * A loop names rooms in a realm, so it is a fact about where you are
     * playing rather than about who is walking it -- and one recorded here is
     * walked by every character that plays there without any of them stating
     * anything.
     */
    const serverLegends = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')].map((f) => f.dataset.fieldset))`
      )
    );
    check(
      serverLegends.includes('loops'),
      'and offers the loops every character playing there walks',
      JSON.stringify(serverLegends)
    );

    /*
     * And the map every character playing here walks.
     *
     * On the realm rather than on the character: two characters on one realm
     * cannot be walking two different maps, and stated per character it was the
     * same answer written out once each with as many places to drift -- a third
     * character added later silently got the shipped world instead. It was on
     * the character's own page until 2026-08-30, which is where this check used
     * to be.
     */
    check(
      await evaluate(`!!document.querySelector('.settings-file input')`),
      'a realm can be pointed at its own world database'
    );

    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.characters')),
      'back to the characters'
    );
  }

  // The page arriving is the positive control: without it, "no world database
  // field" is equally true of a page that has not been drawn yet.
  await waitFor(async () => evaluate(`!!document.querySelector('.settings-nav')`));
  check(
    !(await evaluate(`!!document.querySelector('.settings-file input')`)),
    'and a character no longer states one of its own'
  );

  /*
   * Alerts, which is a section for a config block that had none.
   *
   * `ui.alerts` was added and the form did not expose it, which is the exact
   * trap the template rule exists for: a setting nobody can see is a setting
   * nobody uses, and it is how automatic login shipped, was verified, and still
   * appeared completely broken.
   */
  /*
   * The one sentence, and that it is *reachable*.
   *
   * The screen used to explain itself in prose beside every field — all true,
   * and four sentences between somebody and the number they came to change.
   * The explanation moved behind a mark; a mark nobody can open is worse than
   * the prose was, so what is asserted is that clicking one shows a sentence
   * and that the field it belongs to points at it.
   */
  // Click, *then* read, on two calls: reading in the same expression as the
  // click reads the DOM React has not re-rendered yet. Second time this has
  // been the difference between a check and a check that asserts the opposite.
  await evaluate(`
    (() => {
      const mark = document.querySelector('.settings-form .hint-button');
      if (mark) mark.click();
      return !!mark;
    })()
  `);
  const hinted = await readUntil(
    () =>
      evaluate(`
    (() => {
      const bubble = document.querySelector('.settings-form .hint-bubble:not([hidden])');
      if (!bubble) return 'nothing opened';
      const described =
        document.querySelector('.settings-form [aria-describedby="' + bubble.id + '"]');
      return JSON.stringify({ text: bubble.innerText.trim().slice(0, 40), tied: !!described });
    })()
  `),
    (hinted) => /"tied":true/.test(hinted) && /"text":"[^"]{10,}/.test(hinted)
  );
  check(
    /"tied":true/.test(hinted) && /"text":"[^"]{10,}/.test(hinted),
    'a hint opens one sentence, tied to the field it explains',
    hinted
  );
  check(
    Number(await evaluate(`document.querySelectorAll('.settings-form em.hint').length`)) === 0,
    'and no field explains itself in prose beside the value any more'
  );

  check(await clickSection('alerts'), 'its Alerts section is reachable');
  /*
   * The player's own rows, which are the only place alerts are configured
   * (todo 02). It asserted a severity floor and eleven mute checkboxes until
   * then; every question those answered is a row, and the two surfaces were a
   * second way of asking one question.
   *
   * The shipped rows are what a fresh client draws, so the count is the
   * positive control: a list that failed to render would satisfy "no floor"
   * perfectly.
   */
  const alerting = await readUntil(
    () =>
      evaluate(`
    (() => {
      const box = document.querySelector('.settings-form fieldset[data-fieldset="alerts-rules"]');
      if (!box) return 'no alert rules fieldset';
      const rows = [...box.querySelectorAll('.settings-alerts > li')];
      return JSON.stringify({
        rows: rows.length,
        on: rows.map((row) => row.querySelector('button.select')?.dataset.value ?? null),
        floor: !!document.querySelector('.settings-form [name="alert-min"]'),
        muted: [...document.querySelectorAll('.settings-form [name^="mute-"]')].length
      });
    })()
  `),
    (alerting) => /"rows":[1-9]/.test(alerting) && /"floor":false/.test(alerting)
  );
  check(
    /"rows":[1-9]/.test(alerting) &&
      /"floor":false/.test(alerting) &&
      /"muted":0/.test(alerting) &&
      /"health"/.test(alerting),
    'and offers the player\u2019s own alert rows, with no floor and no mute list beside them',
    alerting
  );

  /*
   * The rows line up (todo 03), and every heading stands over the control it
   * names (2026-09-13).
   *
   * They were flex lines whose controls came and went per row, so no two rows
   * put the same control in the same place. They are one grid now -- the list
   * owns the tracks and the heading and the rows are `subgrid` -- so the
   * assertions are the two a shared track makes true and two copies of a
   * template do not: every row's control starts at the same x as every other
   * row's, and the heading over each column starts there too.
   *
   * The heading was its own copy of `grid-template-columns` until then, which
   * agreed with the rows only by arithmetic; this is what catches it drifting.
   */
  const aligned = await evaluate(`
    (() => {
      const rows = [...document.querySelectorAll('.settings-alerts > li:not(.alert-heading)')];
      if (rows.length < 2) return 'fewer than two rows';
      const head = (column) =>
        document.querySelector('.settings-alerts .alert-heading [data-column="' + column + '"]');
      if (!head('event') || !head('level')) return 'no heading row';
      const left = (el) => Math.round(el.getBoundingClientRect().left);
      const columnOf = (row, name) => {
        const el = row.querySelector('[name$="-' + name + '"]');
        return el ? left(el) : null;
      };
      const events = rows.map((row) => columnOf(row, 'on')).filter((x) => x !== null);
      const levels = rows.map((row) => columnOf(row, 'level')).filter((x) => x !== null);
      const same = (xs) => xs.length > 1 && new Set(xs).size === 1;
      /*
       * A heading is over its column when it shares the left edge of the
       * control beneath it -- within a pixel, because a dropdown's border box
       * and a span's are not the same box.
       */
      const near = (a, b) => a !== null && b !== null && Math.abs(a - b) <= 2;
      const over = {
        event: near(left(head('event')), events[0] ?? null),
        level: near(left(head('level')), levels[0] ?? null)
      };
      return JSON.stringify({
        events,
        levels,
        lined: same(events) && same(levels),
        over,
        headed: over.event && over.level
      });
    })()
  `);
  check(
    /"lined":true/.test(aligned),
    'and every row puts its controls in the same columns',
    aligned
  );
  check(
    /"headed":true/.test(aligned),
    'and every column heading stands over the control it names',
    aligned
  );

  /*
   * The switch is a bare switch under its heading, not a labelled field in the
   * row.
   *
   * A column heading is where a table says what a cell is; a label beside each
   * switch is the same word drawn once per row. The label survives as an
   * `aria-label` for a reader who cannot see the column, so this asserts both
   * halves.
   */
  const switched = await evaluate(`
    (() => {
      const box = document.querySelector('.settings-alerts [name$="-0-enabled"]');
      if (!box) return 'no enabled switch';
      const head = document.querySelector('.settings-alerts .alert-heading [data-column="enabled"]');
      return JSON.stringify({
        labelled: !box.closest('label'),
        named: (box.getAttribute('aria-label') ?? '').length > 0,
        head: head?.innerText.trim().toLowerCase() ?? null
      });
    })()
  `);
  check(
    /"labelled":true/.test(switched) &&
      /"named":true/.test(switched) &&
      isCopy(JSON.parse(switched).head, 'settings.alerts.columnEnabled'),
    'and the switch is bare under its own heading, named for a screen reader',
    switched
  );

  /*
   * A row is reordered by the grip that leads it (2026-11-19), dragged or
   * moved with the arrow keys while it has focus.
   *
   * Order decides -- the first enabled row claiming a notice wins. The key is
   * the half a harness can press: the first row goes down a place and the
   * focus goes with it, then comes back, so the shipped order is what stays.
   * Two rows naming the same event would swap unseen, so that they differ is
   * asserted first.
   */
  const firstTwoEvents = () =>
    evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-alerts [name$="-on"]')]
        .slice(0, 2).map((picker) => picker.dataset.value))
    `);
  const pressOnGrip = (index, key) =>
    evaluate(`
      (() => {
        const grip = document.querySelectorAll('.settings-alerts [data-reorder-grip]')[${index}];
        if (!grip) return false;
        grip.focus();
        grip.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true }));
        return true;
      })()
    `);
  const shippedOrder = JSON.parse(await firstTwoEvents());
  check(
    shippedOrder.length === 2 && shippedOrder[0] !== shippedOrder[1],
    'the first two alert rows name different events',
    JSON.stringify(shippedOrder)
  );
  const swappedOrder = JSON.stringify([shippedOrder[1], shippedOrder[0]]);
  check(await pressOnGrip(0, 'ArrowDown'), 'and the first row leads with a grip');
  check(
    (await readUntil(firstTwoEvents, (order) => order === swappedOrder)) === swappedOrder,
    'and the down arrow on its grip moves the row down a place',
    swappedOrder
  );
  check(
    await evaluate(
      `document.activeElement === document.querySelectorAll('.settings-alerts [data-reorder-grip]')[1]`
    ),
    'and the focus goes with the row',
    await evaluate(
      `(() => { const at = document.activeElement; return at === null ? 'nothing' : at.tagName.toLowerCase() + '.' + at.className + ' ' + (at.getAttribute('aria-label') ?? at.getAttribute('name') ?? ''); })()`
    )
  );
  check(await pressOnGrip(1, 'ArrowUp'), 'and the row still leads with a grip in its new place');
  check(
    (await readUntil(firstTwoEvents, (order) => order === JSON.stringify(shippedOrder))) ===
      JSON.stringify(shippedOrder),
    'and the up arrow moves it back'
  );

  /*
   * What a row does when it fires is chips on the row, and the two that
   * qualify a notification are drawn only on a row that notifies.
   */
  const chips = await evaluate(`
    (() => {
      const rows = [...document.querySelectorAll('.settings-alerts > li:not(.alert-heading)')];
      const stray = rows.filter((row) => {
        const notify = row.querySelector('[name$="-notify"]');
        const qualifier = row.querySelector('[name$="-while-focused"]');
        return !notify || notify.checked !== !!qualifier;
      }).length;
      return JSON.stringify({
        rows: rows.length,
        chipped: rows.every((row) => !!row.querySelector('.toggle-chip [name$="-alert"]')),
        stray
      });
    })()
  `);
  check(
    /"rows":[1-9]/.test(chips) && /"chipped":true/.test(chips) && /"stray":0\b/.test(chips),
    'and each row says what it does in chips, the notification\u2019s two only where it notifies',
    chips
  );

  /* The picker offers happenings, not the buckets the client sorts them into. */
  const events = await dropdown.listed('.settings-alerts [name$="-on"]');
  const offered =
    events === null
      ? 'no event picker'
      : JSON.stringify({
          groups: new Set(events.map((row) => row.group)).size,
          options: events.map((row) => row.label).slice(0, 60)
        });
  check(
    // More than one group, however many digits that is: `[2-9]` read "11" as a
    // single digit and failed on a picker that was right.
    /"groups":(?:[2-9]|\d{2,})/.test(offered) &&
      copyRx('settings.alerts.event.died').test(offered) &&
      copyRx('settings.alerts.event.attacked').test(offered),
    'and names events in plain English, grouped',
    offered
  );

  await capture('smoke-settings-alerts.png', 'the Alerts rows, lined up in their columns');
  check(await showSection('profile'), 'and back to Character');

  /*
   * The client's own settings, and the defaults a new realm or character
   * starts from -- two pages over one file.
   *
   * They exist because every setting in the options file used to be reachable
   * only by finding the file and reading the comments in it, and they are two
   * rather than one because "make the console bigger" and "stop every new
   * character resting at 60%" are not the same question. Driven end to end
   * rather than unit-tested alone: what matters is that a number typed here
   * reaches the YAML on disk, which is the path a form can quietly not have.
   */
  {
    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.mudEngine')),
      'the MudEngine page is reachable'
    );

    const sections = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-nav-section')].map((c) => c.dataset.section))`
      )
    );
    /*
     * Only what the client itself is: nothing here belongs to a realm or to a
     * character, which is the whole reason the page was split in two.
     *
     * There is no Accounts section: every character carries its own username
     * and password inline, on its own page -- there is no shared credential
     * store for a MudEngine-level page to hold.
     */
    check(
      sections.includes('appearance') &&
        sections.includes('records') &&
        !sections.some((id) => ['accounts', 'combat', 'realm', 'profile'].includes(id)),
      'and holds the client itself, and nothing about a realm or a character',
      JSON.stringify(sections)
    );

    /*
     * The settings most people should never have to see, behind one press.
     * `cp437` is the example that made the case: the right answer for every
     * realm this client speaks to, and impossible to choose well without
     * already knowing what it is.
     */
    check(
      await evaluate(`!!document.querySelector('.settings-advanced')`),
      'an Advanced disclosure holds what has a right answer already'
    );
    check(
      await evaluate(`!document.querySelector('.settings-advanced-body')`),
      'and it is closed until it is asked for'
    );
    check(
      (await evaluate(`document.querySelector('.settings-advanced-toggle').click(), true`)) &&
        (await shown('.settings-advanced-body')),
      'and opens on a press'
    );

    // A number that reaches the file. The console font size, because it is on
    // the first section and its effect is visible in the client afterwards.
    await evaluate(`
      (() => {
        const input = document.querySelector('.settings-form label[data-field="global-font-size"] input');
        if (!input) return false;
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, '17');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    /*
     * No click: the Save button is gone, and what replaced it is the point.
     * A change is written on its own after the debounce -- the one thing on
     * this screen that could be forgotten, and forgetting it was silent.
     */
    const written = await fileBecomes(CONFIG, (text) => /size: 17/.test(text));
    check(
      /size: 17/.test(written),
      'a change made here saves itself into the options file, with no Save button'
    );
    /*
     * Read until it has stopped saying `Saving…`: the file is written before
     * the form is told the write finished, so the assertion on the words has
     * to wait for the words rather than for the file.
     */
    const says = await readUntil(
      () =>
        evaluate(
          `JSON.stringify({ state: document.querySelector('.settings-saving')?.dataset.state ?? '', text: document.querySelector('.settings-saving')?.innerText ?? '' })`
        ).then(JSON.parse),
      (now) => now.state === 'saved'
    );
    check(
      says.state === 'saved' && copyRx('settings.formActions.saved').test(says.text),
      'and the form says so, since there is no click to tie it to',
      JSON.stringify(says)
    );
    // The user's own file, patched rather than replaced: the comments in it are
    // the documentation, and there is only one of these.
    // Patched, never replaced: this file is the annotated template somebody
    // has been editing since first run, and there is only one of these.
    check(
      /scrollback: 12345/.test(written) && /host: 127\.0\.0\.1/.test(written),
      'and the rest of the file is left as it was'
    );

    /*
     * The client's own mark, and the switch that hides it.
     *
     * Two halves, and the second is the one that has ever been the bug: a
     * setting written into the file that nothing reads is a checkbox somebody
     * ticks and then waits to see work. So the mark is checked in the DOM
     * *and* the file is checked for the key, and then it is turned back on —
     * the screen is a sibling of the workspace rather than a replacement for
     * it, so the card rail stays mounted while this runs.
     */
    check(
      await evaluate(`!!document.querySelector('.tab-rail .app-mark')`),
      'the client draws its own mark at the head of the character tabs by default'
    );
    const markSwitch = `
      (() => {
        const box = document.querySelector(
          '.settings-form label[data-field="global-show-logo"] input[type="checkbox"]'
        );
        if (!box) return false;
        box.click();
        return true;
      })()
    `;
    check(await evaluate(markSwitch), 'and the Appearance section offers a switch for it');
    const hidden = await fileBecomes(CONFIG, (text) => /showLogo: false/.test(text));
    check(/showLogo: false/.test(hidden), 'turning it off reaches the options file');
    /*
     * Two effects, and the file is the faster of them: the write lands on the
     * debounce and the rail redraws on the config being read back, so waiting
     * on the file alone reads the rail one push early. The mark going is its
     * own wait — which is the whole point of this half of the check, since a
     * setting written into a file that nothing reads is the failure it exists
     * to catch.
     */
    await gone('.tab-rail .app-mark');
    check(
      !(await evaluate(`!!document.querySelector('.tab-rail .app-mark')`)),
      'and the mark actually goes'
    );
    // Back on, so the screenshots below and the rest of the run see the client
    // as it ships.
    check(await evaluate(markSwitch), 'and the switch turns it back on');
    await waitFor(async () => await evaluate(`!!document.querySelector('.tab-rail .app-mark')`));
    check(
      await evaluate(`!!document.querySelector('.tab-rail .app-mark')`),
      'and the mark comes back'
    );

    /*
     * The other half of the same file: what a new realm and a new character
     * start from.
     *
     * Its own page because it answers a different question, and the check is
     * that it says so -- a page of starting values that does not tell you they
     * are starting values reads as a second, contradictory set of live
     * settings.
     */
    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.global')),
      'the Global page is reachable'
    );

    const defaults = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-nav-section')].map((c) => c.dataset.section))`
      )
    );
    /*
     * `Character` is deliberately absent: the world database was the only
     * thing on it, and a map is a fact about a realm rather than about a
     * character, so the section went with the field (2026-08-30). A heading
     * with nothing under it is a control that does nothing.
     */
    check(
      defaults.includes('realm') && !defaults.includes('profile') && defaults.includes('combat'),
      'and offers what a new realm and a new character start with',
      JSON.stringify(defaults)
    );
    check(
      copyRx('settings.global.startingValuesNote').test(
        await evaluate(`document.querySelector('.settings-form .settings-note')?.innerText ?? ''`)
      ),
      'and says outright that they are starting values, copied when you make one'
    );

    // Worth looking at while it is open: this page and the character form are
    // the two halves of the same vocabulary, and a screenshot of each is how a
    // wording that drifted between them gets noticed.
    await capture('smoke-defaults.png', 'the Global page');

    // Compare Recommended Settings is about one character, so the Global page has none;
    // the check on the Characters page below is the positive control that the selector finds the button.
    check(
      (await evaluate(`document.querySelectorAll('.settings-head .settings-compare').length`)) ===
        0,
      'the Global page’s heading has no Compare Recommended Settings'
    );

    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.characters')),
      'back to the characters again'
    );
    const compare = await evaluate(`(() => {
      const button = document.querySelector('.settings-head .settings-compare[data-compare="recommended"]');
      const close = document.querySelector('.settings-head > button.quiet');
      const crumbs = document.querySelector('.settings-head h2');
      if (!button || !close || !crumbs) return null;
      const box = (el) => el.getBoundingClientRect();
      return {
        text: button.innerText.trim(),
        afterCrumbs: box(button).left >= box(crumbs).right,
        beforeClose: box(button).right <= box(close).left,
        outlined: getComputedStyle(button).borderTopWidth !== '0px',
        inActions: document.querySelectorAll('.settings-actions .settings-compare').length
      };
    })()`);
    check(
      compare !== null &&
        copyWhole('saneDefaults.compare').test(compare.text) &&
        compare.afterCrumbs &&
        compare.beforeClose &&
        compare.outlined &&
        compare.inActions === 0,
      'a character’s heading has Compare Recommended Settings, outlined, between the pages and the close glyph',
      JSON.stringify(compare)
    );
    const megamud = await evaluate(`(() => {
      const button = document.querySelector('.settings-head .settings-compare[data-compare="megamud"]');
      const close = document.querySelector('.settings-head > button.quiet');
      if (!button || !close) return null;
      return {
        text: button.innerText.trim(),
        beforeClose: button.getBoundingClientRect().right <= close.getBoundingClientRect().left
      };
    })()`);
    check(
      megamud !== null && copyWhole('megamud.import').test(megamud.text) && megamud.beforeClose,
      'and Import From MegaMUD beside it',
      JSON.stringify(megamud)
    );

    /*
     * The dialog is drawn like the settings page (the user, 2026-11-30): a
     * rail of the page's sections and each change as its field, in the words
     * the page uses. Those words are read off the form behind it, so this is
     * the one place that shows a field the dialog could not place.
     */
    await evaluate(
      `document.querySelector('.settings-head .settings-compare[data-compare="recommended"]').click(), true`
    );
    const drawn = await waitFor(() =>
      evaluate(`(() => {
        const dialog = document.querySelector('.sane-compare-dialog');
        if (!dialog) return null;
        const fields = [...dialog.querySelectorAll('.sane-compare-field')];
        // Drawn once the form behind has been read: a first paint has every change on the last page.
        if (dialog.querySelector('.settings-warn') === null && dialog.querySelectorAll('fieldset').length === 0)
          return null;
        return {
          warn: dialog.querySelector('.settings-warn')?.innerText ?? null,
          title: dialog.querySelector('h2')?.innerText ?? '',
          pages: [...dialog.querySelectorAll('.sane-compare-page .settings-nav-section')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim()),
          legends: [...dialog.querySelectorAll('fieldset > legend')].map((l) => l.innerText.trim()),
          labels: fields.map((f) => f.querySelector('span')?.innerText.trim() ?? ''),
          values: fields.map((f) => f.querySelector('.sane-compare-value')?.innerText.trim() ?? ''),
          behind: document.querySelectorAll('form.settings-form .settings-section-heading').length,
          width: Math.round(dialog.getBoundingClientRect().width),
          overflows: dialog.scrollWidth > dialog.clientWidth,
          // Above the settings panel it was opened from.
          onTop: (() => {
            const box = dialog.getBoundingClientRect();
            const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return at !== null && dialog.contains(at);
          })()
        };
      })()`)
    );
    await capture(
      'smoke-compare.png',
      'Compare Recommended Settings, drawn like the settings page'
    );
    check(
      drawn !== null &&
        drawn.warn === null &&
        drawn.pages.length > 1 &&
        drawn.legends.length > 0 &&
        drawn.labels.length > 0 &&
        // A label that is a path is a setting the form behind did not draw a field for.
        drawn.labels.every((label) => !/^[a-z]+(\.[a-zA-Z]+)+$/.test(label)) &&
        // A label is the field's few words, never the hint beside them.
        drawn.labels.every((label) => label.length > 0 && label.length <= 40) &&
        // A share reads as the percent the page types, never as the file's fraction.
        drawn.values.every((value) => value.length > 0 && !/\b0\.\d+\b/.test(value)) &&
        drawn.behind > 1 &&
        drawn.onTop &&
        !drawn.overflows,
      'it opens on a rail of the page’s sections, each change a field in the page’s words and figures',
      JSON.stringify(drawn)
    );
    await evaluate(`(() => {
      const cancel = [...document.querySelectorAll('.sane-compare-dialog .reset-actions button')].find((b) => b.className === 'quiet');
      cancel?.click();
      return true;
    })()`);
    check(
      await waitFor(() =>
        evaluate(
          `document.querySelector('.sane-compare-dialog') === null && document.querySelectorAll('form.settings-form .settings-section-heading').length === 0`
        )
      ),
      'and Cancel closes it and gives the form behind back its one section'
    );
  }

  // Worth looking at while it is open, rather than after it has closed.
  await capture('smoke-settings.png', 'the settings screen');

  /*
   * Editing a character must not lose its password.
   *
   * The screen is never told what the password is, so a blank field means "I
   * did not touch this" — and getting that wrong would silently lock a
   * character out of its account, with a login that stops working as the only
   * sign. Driven through the real form rather than the editor, because the
   * risk is the form deciding to send a blank.
   */
  {
    const freshly = path.join(PROFILES_DIR, 'freshly', 'profile.yaml');
    const before = fs.existsSync(freshly) ? fs.readFileSync(freshly, 'utf8') : '';
    check(/smoke-password/.test(before), 'the character made earlier still has its password');

    check(await pickInList('freshly made'), 'reopening it');
    // Change only the colour. Nothing else -- no Save.
    await evaluate(`
      (() => {
        const swatch = [...document.querySelectorAll('.accent-swatch')]
          .find((s) => s.dataset.accent === 'violet');
        if (swatch) swatch.click();
        return !!swatch;
      })()
    `);
    // Again with no click: editing an existing character saves itself.
    const after = await fileBecomes(freshly, (text) => /accent: violet/.test(text));
    check(/accent: violet/.test(after), 'the change saved itself', after.slice(0, 160));
    check(
      /smoke-password/.test(after),
      'and the password it was never shown is still there',
      after.replace(/password:.*/g, 'password: <redacted>')
    );

    /*
     * The way back, now that there is no way to *not* save.
     *
     * Saving on its own takes away the one thing on this screen that could be
     * forgotten, and takes away with it the "close without saving" that used to
     * be how a mistake was undone. So the way back has to be a control -- and
     * it has to reach the file, or it would put the form back and leave the
     * disk holding the mistake.
     */
    const button = (action) => `
      document.querySelector('.settings-actions button[data-action="${action}"]')
    `;
    check(
      await evaluate(`!${button('undo')}.disabled`),
      'there is a way back from a change that has already saved itself'
    );
    await evaluate(`(${button('undo')}.click(), true)`);
    const undone = await fileBecomes(freshly, (text) => /accent: cyan/.test(text));
    check(
      /accent: cyan/.test(undone),
      'undo puts the form back, and the file with it',
      undone.slice(0, 160)
    );

    check(await evaluate(`!${button('redo')}.disabled`), 'and redo is offered afterwards');
    await evaluate(`(${button('redo')}.click(), true)`);
    check(
      /accent: violet/.test(await fileBecomes(freshly, (text) => /accent: violet/.test(text))),
      'which puts it forward again'
    );

    // And the chord, which is what anybody actually presses. It stands down
    // inside a text field, where it is the field's own undo -- so this is
    // pressed with the caret nowhere in particular.
    await evaluate(`document.querySelector('.settings-nav-section').focus(), true`);
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90,
      modifiers: 2
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90,
      modifiers: 2
    });
    check(
      /accent: cyan/.test(await fileBecomes(freshly, (text) => /accent: cyan/.test(text))),
      'and Ctrl/Cmd Z does the same, which is what anybody actually presses'
    );
  }

  /*
   * The screen is a panel over the workspace, not a modal over a scrim (todo
   * 04): the point of it is that a setting can be changed and *watched*, and
   * what a setting does happens in the console behind it — sometimes while a
   * character is standing somewhere being hit. So the layer has to let a
   * pointer through to the terminal, and the screen has to still be there
   * afterwards, because the two ways out are its own glyph and its own Escape.
   */
  {
    // It ships unplaced -- the stylesheet's own size, centred -- because a
    // fraction cannot state a form's width on a laptop and on a large display
    // at once. A drag is what gives it a box.
    check(
      (await evaluate(`document.querySelector('.settings')?.getAttribute('data-placed')`)) ===
        'false',
      'the panel ships as the dialog always looked, with no box of its own'
    );
    const grip = await evaluate(`
      (() => {
        const g = document.querySelector('.settings-grip');
        if (!g) return null;
        const r = g.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()
    `);
    check(grip !== null, 'the panel has a corner to resize from');
    // Up and to the left: the corner alone moves, so the panel shrinks away
    // from the bottom right and uncovers the console under it.
    await cdp('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: grip.x,
      y: grip.y,
      button: 'left',
      clickCount: 1
    });
    for (const step of [0.25, 0.5, 0.75, 1]) {
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(grip.x - 400 * step),
        y: Math.round(grip.y - 300 * step),
        button: 'left',
        buttons: 1
      });
    }
    await cdp('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: grip.x - 400,
      y: grip.y - 300,
      button: 'left'
    });
    /*
     * Where the reader put it, and remembered as fractions of the workspace so
     * a box from another display can always be dragged back.
     */
    const geometry = await waitFor(async () =>
      evaluate(`
        (() => {
          const el = document.querySelector('.settings');
          if (!el || el.getAttribute('data-placed') !== 'true') return null;
          const r = el.getBoundingClientRect();
          return { width: el.style.width, height: el.style.height, w: Math.round(r.width),
                   right: Math.round(r.right), bottom: Math.round(r.bottom) };
        })()
      `)
    );
    check(
      /%$/.test(geometry?.width ?? '') && /%$/.test(geometry?.height ?? ''),
      'the corner resizes it, in fractions of the workspace and never pixels',
      JSON.stringify(geometry)
    );

    // A point on the console that the panel is no longer over.
    const box = await evaluate(`
      (() => {
        const t = document.querySelector('.terminal-cell');
        const p = document.querySelector('.settings');
        if (!t || !p) return null;
        const r = t.getBoundingClientRect();
        const s = p.getBoundingClientRect();
        const y = Math.round(Math.min(r.bottom - 8, (s.bottom + r.bottom) / 2));
        const x = Math.round(r.left + Math.min(40, r.width / 4));
        return y > s.bottom && y < r.bottom ? { x, y } : null;
      })()
    `);
    check(box !== null, 'shrinking it uncovers the console behind it');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', {
        type,
        x: box.x,
        y: box.y,
        button: 'left',
        clickCount: 1
      });
    }
    await waitFor(async () => (await focusPath()) === 'terminal');
    check(
      (await focusPath()) === 'terminal',
      'a click behind the settings panel reaches the console',
      await focusPath()
    );
    check(
      await evaluate(`!!document.querySelector('.settings')`),
      'and does not dismiss it — only its glyph and its own Escape do'
    );
    // The caret is in the terminal now, and Escape there belongs to the
    // server — so the way back into the panel is a press on the panel.
    await evaluate(`(document.querySelector('.settings-head .crumb')?.focus(), true)`);
  }

  // Escape hands the keyboard back to the game: this dialog holds the caret
  // while a character is standing somewhere.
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
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.settings')`)));
  check(!(await evaluate(`!!document.querySelector('.settings')`)), 'Escape closes settings');
  await waitFor(async () => (await focusPath()) === 'terminal');
  await waitFor(async () => (await focusPath()) === 'terminal');
  check((await focusPath()) === 'terminal', 'and the keyboard goes back to the game');
}
