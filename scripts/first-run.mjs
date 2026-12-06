/**
 * What somebody sees the first time they open this.
 *
 *   npm run check:first-run
 *
 * A fresh options directory, no characters, nothing configured. This is the
 * most common first experience and the least tested one: `npm run smoke`
 * always writes profiles before it launches, so every assertion it makes is
 * about a client that already has characters.
 *
 * The promise being checked is the one in docs/profiles.md: **a character is
 * step one**. With no profile files there is no session and no console — the
 * client's only job is to help make one, so the settings screen opens on the
 * new-character form by itself, with the caret in it, and nothing dials
 * anywhere. (Until 2026-08-29 the promise was the opposite — one anonymous
 * session driven by `connection:` — and every feature had to carve a case out
 * for it.) Plus the two things that have to work before anything else can: the
 * options file is created from the bundled template, and the realm data is
 * found.
 *
 * Launches the *built* app, so it exercises the real wiring. Nothing connects:
 * there is no server here and none is configured to autoconnect.
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

// The UI's own words, from the dictionary the app renders (run under
// `scripts/lib/register.mjs`): the form is found by its key, never its wording.
import { phrase, sentence } from '../src/main/app/copyMatch.ts';
import { holdPort } from './lib/port-lock.mjs';
import { spawnElectron, useVirtualDisplay } from './lib/display.mjs';
import { dropdowns } from './lib/dropdown.mjs';

/*
 * What the settings screen's character picker says it is showing: its own
 * label for a new character while the new-character form is open.
 */
const NEW_CHARACTER = sentence('settings.characters.new', {}, { flags: 'i' });
const PICKER_SHOWS_NEW = `[...document.querySelectorAll('.settings-nav-chosen .settings-name')]
  .some((el) => ${NEW_CHARACTER}.test(el.innerText.trim()))`;

/*
 * The realm a new character starts on, read from the shipped character template
 * rather than from `src/shared/config.ts`.
 *
 * `shipped.test.ts` asserts the two are the same string, so the template is
 * the constant by another name, and reading the file keeps this check about
 * what ships rather than about what the source says ships.
 */
const DEFAULT_REALM_NAME = String(
  YAML.parse(fs.readFileSync(path.resolve('resources/config/profile.default.yaml'), 'utf8'))
    ?.server ?? ''
);

const CONFIG_DIR = path.resolve('out/first-run');
const CONFIG = path.join(CONFIG_DIR, 'global', 'default.yaml');
const PROFILE = path.resolve('out/first-run-profile');
const CDP_PORT = 9444;
await holdPort(CDP_PORT, 'first-run check');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
const pass = (message) => console.log(`   PASS  ${message}`);
const fail = (message) => {
  failures += 1;
  console.log(`   FAIL  ${message}`);
};
const check = (ok, message, detail) =>
  ok ? pass(message) : fail(`${message}${detail ? ` -- ${detail}` : ''}`);

fs.rmSync(CONFIG_DIR, { recursive: true, force: true });
fs.rmSync(PROFILE, { recursive: true, force: true });
fs.mkdirSync(CONFIG_DIR, { recursive: true });

console.log('\nmudengine first-run check -- a fresh options directory, no characters\n');

/* -------------------------------------------------------------------- launch */

const electron =
  process.platform === 'win32'
    ? 'node_modules/electron/dist/electron.exe'
    : './node_modules/electron/dist/electron';

// VS Code exports this to helper processes and it makes the Electron binary
// behave as a plain Node runtime: no app, no window, and a misleading ESM error
// before any of our code runs.
const appEnv = { ...process.env, MUDENGINE_HOME: CONFIG_DIR };
delete appEnv.ELECTRON_RUN_AS_NODE;

const args = [
  'out/main/index.js',
  '--no-sandbox',
  `--user-data-dir=${PROFILE}`,
  `--remote-debugging-port=${CDP_PORT}`
];

const child = spawnElectron(
  useVirtualDisplay(process.argv.includes('--windowed')),
  electron,
  args,
  {
    env: appEnv,
    detached: true
  }
);

const output = [];
child.stdout.on('data', (data) => output.push(data.toString()));
child.stderr.on('data', (data) => output.push(data.toString()));

const stop = () => {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
};
process.on('exit', stop);

/* ----------------------------------------------------------------- CDP glue */

async function attach() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const page = list.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      /* not listening yet */
    }
    await sleep(250);
  }
  throw new Error('the renderer never exposed a debugging target');
}

const page = await attach();
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});

let nextId = 0;
const inflight = new Map();
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && inflight.has(message.id)) {
    inflight.get(message.id)(message);
    inflight.delete(message.id);
  }
};
const cdp = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++nextId;
    inflight.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });

async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.result?.exceptionDetails) throw new Error(result.result.exceptionDetails.text);
  return result.result?.result?.value;
}

const dropdown = dropdowns(evaluate);
/** The Realm field's dropdown on the character form. */
const REALM_PICKER = '.settings-form label[data-field="realm"] button.select';

await cdp('Runtime.enable');
for (let i = 0; i < 60; i += 1) {
  if (await evaluate(`!!document.querySelector('.status-rail')`)) break;
  await sleep(250);
}
await sleep(1500);

/* --------------------------------------------------------------- assertions */

check(await evaluate(`!!document.querySelector('.status-rail')`), 'the client starts');

/*
 * Before anything else can work. The template is copied once and never updated,
 * so this is also the only moment a file gets every current setting.
 */
check(fs.existsSync(CONFIG), 'and writes an options file where it was told to');
const written = fs.existsSync(CONFIG) ? fs.readFileSync(CONFIG, 'utf8') : '';
check(/^# mudengine configuration/.test(written), 'from the bundled template, comments and all');
check(/onPartyChange/.test(written), 'including the settings added most recently');
// And no account of its own: the template describes a realm, and credentials
// belong to a character.
check(
  !/^\s+username:/m.test(written) &&
    !/^\s+autoConnect:/m.test(written.split('\nservers:')[0] ?? written),
  'and it carries no account and no autoconnect of its own'
);

// The realm is loaded eagerly and said out loud, precisely so a build that
// cannot find it says so rather than failing at the first route.
check(
  output.join('').includes('world:') && /\d[\d,]* rooms/.test(output.join('')),
  'and finds the realm data',
  output
    .join('')
    .split('\n')
    .find((line) => line.includes('world:'))
);

/*
 * The promise: a character is step one. With none there is no session and no
 * console; the new-character form is open instead, and the caret is in it.
 */
check(
  !(await evaluate(`!!document.querySelector('.tab-rail .tab')`)),
  'no tab, because there is no character yet'
);
// The rail itself is always drawn: its head is the way to a character.
check(
  await evaluate(`!!document.querySelector('.tab-rail .new-character')`),
  'and the tab rail is there all the same, holding New character'
);
check(
  !(await evaluate(`!!document.querySelector('.terminal-cell')`)),
  'and no console, because there is no session to type at'
);
check(
  await evaluate(`!!document.querySelector('.settings')`),
  'the settings screen opened by itself'
);
check(
  (await evaluate(`!!document.querySelector('.settings-form') && ${PICKER_SHOWS_NEW}`)) === true,
  'on the new-character form'
);
check(
  (await evaluate(`document.activeElement?.closest('.settings') !== null`)) === true,
  'and the caret is in it'
);

/* Nothing is connected, and nothing tried to be: read off the dot's phase, a
   class from the closed `ConnectionState['phase']` union, not its label. */
const phases = JSON.parse(
  await evaluate(
    `JSON.stringify([...document.querySelectorAll('.status-rail .dot')].map((dot) => [...dot.classList]))`
  )
);
check(
  phases.length > 0 &&
    phases.every((classes) => classes.includes('idle') || classes.includes('closed')),
  'nothing dialled on its own',
  JSON.stringify(phases)
);

/*
 * And there is no way out of it, because there is nowhere to go.
 *
 * The failure this replaces: the screen opened by itself and could be
 * dismissed, onto a window with no rail, no tab and nothing that says what to
 * do next. Three doors, all of them shut while there is no character — the
 * close glyph, Escape, and a press on the scrim — and the reason stated on
 * screen rather than only when somebody tries one of them.
 */
check(
  (await evaluate(
    `[...document.querySelectorAll('.settings-head button')].every((b) => b.innerText.trim() !== '\u2715')`
  )) === true,
  'the screen offers no way to close itself'
);
check(
  (await evaluate(`document.querySelector('.settings-warn')?.innerText ?? ''`)).length > 0,
  'and says why in the open'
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
await sleep(400);
check(await evaluate(`!!document.querySelector('.settings')`), 'Escape does not dismiss it');

/*
 * A press outside the form, which is the click the report named.
 *
 * The scrim is `.settings-layer[data-required='true']` since the screen became
 * a movable panel (todo 04): with characters it is an inert layer the pointer
 * passes through to the console, and with none it is the modal it always was,
 * because there is nothing behind it to reach and no way out of it.
 */
await evaluate(`
  (() => {
    const scrim = document.querySelector('.settings-layer[data-required="true"]');
    if (!scrim) return false;
    scrim.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return true;
  })()
`);
await sleep(400);
check(
  await evaluate(`!!document.querySelector('.settings')`),
  'and neither does clicking outside the form'
);

/*
 * And it is said as well as shown. With no console the words go to stdout, and
 * they name the shortcut that brings the screen back once it has been closed.
 */
/*
 * Read from the app's stdout, not the DOM: xterm draws the terminal to a
 * canvas, so what the client said is not in the document at all. That is also
 * why notices are echoed to stdout — it is the only place the explanation
 * survives the window closing.
 */
const said = output.join('');
/*
 * Matched on the dictionary's sentence by its key, whatever it currently
 * says: it was matched on English twice, and each rewording of the copy left
 * the check red on a clean tree. The sentence is also the instruction (the
 * shortcut that reopens the screen), so one match covers both.
 */
check(
  phrase('app.onboarding.noCharactersYet', {}, { flags: 'i' }).test(said),
  'the client says there are no characters configured, and how to add one',
  said.slice(0, 200)
);

/*
 * And the shortcut brings the screen (back), which is what it exists for. It
 * opens rather than toggles, so pressing it with the screen already open is a
 * no-op and the form below is still there to assert on.
 */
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
await sleep(600);
check(
  await evaluate(`!!document.querySelector('.settings')`),
  'settings stays open on its shortcut'
);
check(
  (await evaluate(`!!document.querySelector('.settings-form') && ${PICKER_SHOWS_NEW}`)) === true,
  'and offers to make the first character'
);
/* The template ships saved realms, so the first character has somewhere to
   play without anybody typing an address. */
check(
  ((await dropdown.listed(REALM_PICKER)) ?? []).length > 0,
  'with somewhere to play already listed'
);

/*
 * And it is the realm the client *says* is its default, rather than whichever
 * one sorts first.
 *
 * Nothing else checks this end to end: the form's default is not exported, and
 * `smoke.mjs` deliberately overrides it (its home has a realm of its own). This
 * is the one harness that starts with no configuration at all, so it is the one
 * that meets what a new player meets -- and "the default is X" was untrue for
 * as long as it was decided by directory order, which is the failure that made
 * `DEFAULT_REALM_NAME` exist.
 */
const startsOn = (await dropdown.chosen(REALM_PICKER)) ?? '(no control)';
check(
  startsOn === DEFAULT_REALM_NAME,
  'and a new character starts on the realm the client ships as its default',
  `${startsOn} (wanted ${DEFAULT_REALM_NAME})`
);

/*
 * Making the first character, and then closing its tab (2026-12-06).
 *
 * A new player typed a Name and was told the File Name was missing; then
 * closed the one tab and was left with no rail, no tab and nothing naming the
 * character. So: a Name alone is enough to create, the tab appears, and with
 * the tab closed the rail stays and lists the character to open again.
 */
const until = async (expression, tries = 40) => {
  for (let i = 0; i < tries; i += 1) {
    if (await evaluate(expression)) return true;
    await sleep(250);
  }
  return false;
};
const ID_FIELD = `.settings-form label[data-field="id"] input`;
await evaluate(`document.querySelector('.settings-form label[data-field="name"] input')?.focus()`);
await cdp('Input.insertText', { text: 'First Thorn' });
check(
  await until(`document.querySelector('${ID_FIELD}')?.value === 'first-thorn'`),
  'typing a Name fills in the File Name',
  await evaluate(`document.querySelector('${ID_FIELD}')?.value ?? '(no field)'`)
);
await evaluate(`document.querySelector('.settings-form button[type="submit"]')?.click()`);
const TAB = `.tab-rail .tab[data-session="first-thorn"]`;
check(
  await until(`!!document.querySelector('${TAB}')`),
  'Create character puts its tab on the rail'
);
check(
  fs.existsSync(path.join(CONFIG_DIR, 'profiles', 'first-thorn', 'profile.yaml')),
  'and writes its file under the name the Name gave'
);

await evaluate(`document.querySelector('${TAB} button.close')?.click()`);
const CLOSED = `.tab-rail [data-closed="first-thorn"]`;
check(
  await until(`!document.querySelector('${TAB}') && !!document.querySelector('${CLOSED}')`),
  'with its tab closed the rail stays, and lists the character to open again'
);
check(
  (await evaluate(`document.querySelector('.workspace')?.dataset.tabs ?? ''`)) === 'left',
  'on the left, where the tabs ship'
);
await evaluate(`document.querySelector('${CLOSED}')?.click()`);
check(await until(`!!document.querySelector('${TAB}')`), 'and a press on it opens the tab again');

/* ------------------------------------------------------------------- finish */

console.log(
  `\n${failures === 0 ? 'All first-run checks passed.' : `${failures} check(s) failed.`}\n`
);
socket.close();
stop();
setTimeout(() => process.exit(failures === 0 ? 0 : 1), 300);
