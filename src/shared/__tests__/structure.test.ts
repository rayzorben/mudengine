import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { importsOf, resolveImport, type Import } from './imports';
import { exitWalks } from './exitWalks';
import { filesUnder, repoPath, sourceFiles } from './sources';

/**
 * The shape of the tree, held the way a closed union's two halves are: a
 * carve-out nobody measures grows back, and a dependency direction nobody
 * asserts holds by luck (`CLAUDE.md` › *SOLID and DRY*, S and D).
 *
 * Read as source text, as `ipc-wiring.test.ts` does, never imported; imports
 * through `./imports`, which follows an alias to the file it names.
 */
const ROOT = path.resolve('.');
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');
const linesOf = (file: string): number => read(file).split('\n').length - 1;
const sources = (dir: string): string[] => sourceFiles(dir).map(repoPath).sort();

/**
 * Each file's ceiling: a file that grows past it fails. One that shrinks
 * passes, and whoever carves lines out lowers the literal to keep them out. Measured 2026-09-23 at
 * `a923404` (todo 701) and lowered by each of todos 702–741 since. The one
 * raise, Walker's by the line that imports its `SessionModule` contract
 * (702), was taken back by its carve-out (740).
 */
const CEILINGS: Readonly<Record<string, number>> = {
  // Lowered by the wearer join, shared with the pack's query (`world/wearer.ts`),
  // and by the close handler once every close carries the lap (todo 01).
  // And by the item trip's wiring, out whole (`itemPlanner.ts`, todo 21),
  // the room the danger checks then took (todo 22). Lowered by the macro queue, out whole
  // (`macros.ts`), less the extensions' hooks (todo 84). Lowered by the
  // blessings' construction, out with its choice (`BlessingChoice.ts`, todo 10).
  // Lowered by the hunt's wiring, out whole (`huntPlanner.ts`, todo 11).
  // Lowered by the item bless's reading, out to `shared/invoke.ts` (todo 03).
  // Lowered by the gear recovery's wiring, out with the stash fetch's (`collectPlanner.ts`, todo 05).
  // Lowered by `@comeback-room`'s walk, out to `RemoteMoves` beside `@goto` (todo 17).
  // Lowered by one switch writer for routes and `@auto-combat` (todo 02).
  // Lowered by the search's recording, out to `Records.noted` beside the shop list's (todo 02, shops).
  // Lowered by the errands' one list, read from `Travel.errandUnderWay` (area search).
  // Lowered by moving the dead link's sentence into `LinkWatch`, which times what was owed.
  // Lowered by one `notice` and one `realmSpeed` for every module the constructor wires.
  // Lowered by the line editor's model of a keystroke chunk, out whole (`editorInput.ts`).
  // Lowered by the Quests card's questions, out to `questDesk` beside the Gear card's (`gearDesk`).
  // Lowered by the level trip's construction, out beside its planner (`trainTrip`, todo 39).
  // Lowered by `BUSY_PHASES`, gone as a Connect mid-dial dials again (todo 22).
  // Lowered by `@loop`'s lists, handed to `RemoteMoves` whole (todo 32).
  // Lowered by the party's remotes, handed over by `Travel` whole (`partyRemotes`).
  // Lowered by the canHide and restsHidden comments, condensed as the chosen attack's wiring came (todo 47).
  // Lowered by the decided and canHide comments, condensed as the weapon reach came in (todo 46).
  // Lowered by `AutoInvoke`'s construction, out with the blessings' (`blessingsFor`, todo 41).
  // Lowered by the blessings' wiring, folded onto one line as the swap's fight ask came, and
  // the kit comment, condensed as the reach weapon's hand-over came (todo 42).
  // Lowered by the clock tick's comment, condensed as the charge ledger came (todo 44).
  // Lowered by the learned durations, handed to `blessingsFor` with the deps (todo 59).
  // Lowered by the walker's and remotes' comments, condensed as the party's hands came (todo 86).
  // Lowered by the walk's rest comment, one pointer to `mayRest`, as the resting set came (todo 60).
  // Lowered by the bank counter's comments, condensed as `ChestOpening` came (todo 68).
  // Lowered by the extensions' realm, handed in by the host (todo 34).
  // Lowered by the Drop notice's wording, out to `macros.ts`, and the paste comment (todo 83).
  // Lowered by the trainers' delegation, out to the place desk with the nearest of each kind (todo 70).
  // Lowered by the destination hook's comment, one line as only asked walks are recent (todo 28).
  // Lowered by the rest and poison comments, condensed as the fight signs came (todo 131).
  // Lowered by the realm's word for its data, out whole (`RealmWordWatch`), as the marks' book came (todo 143).
  // Lowered by the blessings' deps on one line, as the room look came (todo 20261020-2015-01).
  // Lowered by the rest comments, condensed as the river's stoppers came (todo 20261021-1200-01).
  // Lowered by the replan's comment, one line as `fetchAgain` came (todo 20261024-0804-01).
  // Lowered by the member's heal comment, one line as `@comeback` came (todo 20261023-1950-01).
  // Lowered by the light's comment, condensed as the done-once-found writer came (todo 20261024-1810-01).
  // Lowered by the supplies' vault search, one `Errands.cashFrom` beside the fare's (todo 20261024-0804-01).
  // Lowered by a comment that named nothing below it, as a member's `@held` came (todo 20261024-1900-01).
  // Lowered by the timed passage, out whole (`TimedPassage`), as a look that lets go of a gone target came (2026-10-30).
  // Held as the session's combat switch came, by the connect comment condensed
  // (todo 20261102-1830-01).
  // Lowered by the grounded comment, condensed as the shared sheets' fold came (todo 20261031-1156-01).
  // Lowered by the hang-up watch's comment, one line as it read the blow after the tracker (todo 20261103-0930-01).
  // Held as the reports became the session's own for remote control, by the record's comment
  // condensed (todo 20261031-1156-01).
  // Lowered by the typing hold's emergency comment, condensed as the room damage's fight signs came.
  // Lowered by the loop's stop leg, out to `stopLeg.ts` as the refused leg's trace came (todo 20261105-1440-01).
  // Lowered by two deps comments, condensed as the probes' realm entry came (todo 20261105-1600-01).
  // Lowered by the chosen opener's wiring, gone as a blank opener became none (2026-11-12).
  // Lowered by the counter comment, condensed as printsCounters came to read the vocabulary (2026-11-13).
  // Lowered by the socket's data handler, out to `ChunkRead` as the heal came to wait for a chunk's last line (2026-11-16).
  // Lowered by the `rm` comment, condensed as `RecoveredLoot` came (2026-11-19).
  // Held by the reconsider timer's comment, condensed as auto-drop came to read the family (2026-11-28).
  // Lowered by the fight signs, built by `fightSigns` in `HangUp.ts` (2026-11-28).
  // Lowered by the quiet leg's comment, condensed as the loop's retry came (todo 20261105-1440-02).
  // Lowered by the Hunting card's old answer, gone with its channel as the planner's card came (2026-11-28).
  // Lowered by the hunt's comment, condensed as the simulator's rating came to the session (2026-11-28).
  // Lowered by the gear locks' release, out to `afterDeath.ts` as the death pile came (2026-12-01).
  // Held by the sheet request's comment, condensed as the landing's ask came (2026-12-01).
  // Lowered by the `rm` ask's comment, condensed as the rank's answer came (2026-12-11).
  // Lowered by the feed's and `publishLine`'s comments, condensed as the line filters came (2026-12-11).
  // Lowered by the pack listing's comment, condensed as the look at a token's uses came (2026-12-11).
  // Held by the passage's, the escape's and the marching walk's comments, condensed as the rooms on a timer came (2026-12-11).
  // Held by the resting set's comment, one line, and the appraisal, out to `Publisher`, as the fight's set came ahead of its attack (2026-12-12).
  // Held by the better-spot comment, condensed as a loop's own supplies came (2026-12-21).
  // Lowered by `restsHidden`, out to `stealthEvents.ts`, as the sneak give-up came (2026-12-12).
  // Lowered by one `changed` for the switches, the attendance and the macros, as the exp pace came (2026-12-15).
  // Lowered by `reconsider`'s comment, condensed as the heal before a run came (2026-12-15).
  // Lowered by the other realm's lap comment, condensed as the gear swap rows came (2026-12-26).
  // Held by the trips' options comment, one line, as the Left Behind removals came (2026-12-27).
  // Lowered by the quest run's construction, out with the weekly quests' (`questRuns.ts`, 2026-12-27).
  // Held by `publishLine`'s comment, condensed as the monsters' casts were timed (2026-12-27).
  // Held by the prompt's and the bare Return's comments, condensed as the unread lines came (2026-12-28).
  // Held by the waiting step's comment, condensed as the hang-up came to wait on the teleport (2026-12-30).
  // Lowered by the looks' comment, condensed as they came to be counted by their answer (2027-01-01).
  // Held by the dial's size comment, condensed as a failed dial came to be a pill (2027-01-01).
  'src/main/session/SessionManager.ts': 3029,
  // Lowered by `mobRow`, read by nothing but a test, gone as `itemsOfKind` came (todo 11).
  // Lowered by the lever cell's reader, out with the row lists' (`roomColumns.ts`, todo 25).
  // Lowered by shortening the portals' comment, as `sparedItems` came (todo 31).
  // Lowered by the room's own fields on one line, as the protected room came (todo 87).
  // Lowered by `banks`, one filter over `counters` (todo 70).
  // Lowered by the draw count's comment, one line as `hasWayIn` came (todo 20261019-1059-01).
  // Lowered by the exits' comment, condensed as `stoppersOf` came (todo 20261021-1200-01).
  // Lowered by the placements' comments, condensed as `lairRoomsOf` came (the monster find).
  // Lowered by a command's ways, out to `navigation/commandWays.ts` (todo 20261024-0804-01).
  // And by `landingOf`, out to `navigation/spellLanding.ts` for both readers of a spell's landing.
  // Lowered by the portal list's push, one line each, as the room spell's ways came (format 77).
  // Lowered by the room survey's comment, condensed as the route budget came (2026-10-29 stalls).
  // Lowered by the monster row and passage sweeps, onto the engine's `sweepFrom` (2026-11-03).
  // Lowered by a cast exit's hurt, one `abilityWound` for the heal of 0 (2026-11-03).
  // Lowered as `corridorsOn` went, the route and the plan reading the passage record (`passagesOn`).
  // Lowered by a room command's spell chain, out to `navigation/castChain.ts` with its one-off hit.
  // Lowered by the rows a room names, out to `mobRowsHere.ts` with the wanderers (2026-11-18).
  // Lowered by the wards' room count, read off the router's `roomSpells` (2026-11-30).
  // Lowered by the exit column's reader, out to `roomColumns.ts` with the phrase rule (2026-12-01).
  // Lowered by the places an item is asked for, out to `ItemSources.asks` (2026-12-10).
  // Held by the lair descriptor's comment, a line shorter as the room on a timer came (format 91).
  // Lowered by the name search, out to `roomSearch.ts` over `roomsByName` (2026-12-11).
  // Lowered by the row table's comment, condensed as the one ask of the realm came (2026-12-11).
  // Lowered by the landing's and teleport map's comments, condensed as a script's draw came (format 95).
  // Lowered by room marks, read by `roomMarks` in `shared/world.ts` as the way walked one fixed way came (format 96).
  // Lowered by the passage's sweep, out to `navigation/passages.ts` as an exit's own cast came to open one (2026-12-24).
  // Lowered by the plan step's arguments, passed on whole as a party's copies came (2026-12-27).
  'src/main/world/WorldGraph.ts': 2105,
  // Lowered by the record's seeding, one helper for `reset` and `forgetBelongings` (todo 05).
  // Lowered by the scroll's comment, shortened as `user-reads-known` came (todo 20).
  // Lowered by the death sentence's name, read by `deathNamed` beside `DeathSummons` (todo 57).
  // Lowered by the party listing, folded by `Company` with the registry it seeds from (todo 142).
  // Lowered by `leftRoom`, out to `steps.ts` with the step port (todo 20261018-1314-02).
  // Lowered by the refused command's room and fight, out whole (`notHere.ts`), as presence came.
  // Lowered by the sight join's gate, out to `joins.sightJoined` as starlight came (2026-12-10).
  // Lowered by the record's totals, read by `recalledTally` in `parse/tally.ts` (2026-12-11).
  // Lowered by the blow's groups, read by `FightTracker.userHits` as the area landing came (2026-12-15).
  // Lowered by the death's locks, changed by `GearLockWatch` through one door (2026-12-24).
  // Lowered by the lists of what was left behind, changed by `withLeftBehind` in `record.ts` (2026-12-27).
  // Held by the afflictions' and the ground's comments, condensed as the refusals that state poison and the ground came (2026-12-30).
  'src/main/parse/CharacterTracker.ts': 2413,
  // Lowered by handing the settings screen its api whole (todo 03).
  // Lowered by the strips' cards and the drag's marks, out whole (`StripCards`,
  // `DragMarks`), and the rail's grid (`RailGrid`, todo 09).
  // Lowered by the palette taking the pane widths whole (todo 01).
  // Lowered by the reset prompt's question, out with its state (`ResetGate`, area search).
  // Lowered by the notices' routing, out whole (`useConsoleNotices`, notice per character).
  // Lowered by the status rail reading its own dial state (todo 22).
  // Lowered by the alerts' comment, condensed as the alert sound came (todo 80).
  // Lowered by handing the debug view its api whole (todo 73).
  // Lowered by the window keys' chords, out to `CLIENT_KEYS` (todo 74).
  // Lowered by one `covered` for the Escape guards, as the help page came (todo 75).
  // Lowered by the console's buttons, run by the console that draws them (todo 28).
  // Lowered by the tab placement, passed to the palette whole (2026-10-26).
  // Lowered by the client lists' and roster ask's comments, one line each, as the game view's openers came (todo 20261102-1523-01).
  // Lowered by the theme controls, passed to the palette whole, as the theme picker came (2026-11-15).
  // Lowered by a comment on the loop ids, as the update panel's opener came (2026-12-01).
  // Held as the map style's palette switch came, by the diagnostics comment condensed (2026-12-06).
  // Lowered by the empty roster's constant, gone as the tab rail came to be drawn with no tab (2026-12-06).
  // Lowered by the ready effect's comment, condensed as the toolbar's Go To a Room came (2026-12-06).
  // Lowered by the Loops modal's Add To chips, removed (2026-12-07).
  // Lowered by the route panel's comment, condensed as its second read came (2026-12-11).
  // Held as the rail took the panes for its tab keys, by the rail splitter's comment condensed (2026-12-21).
  // Lowered by the route panel's two comments, said once in `RoutePanel`, as Don't ask again came (issue 29).
  // Held by the route panel's two comments, said on its props, as the whole way's map came (2026-12-23).
  // Lowered by the map style's palette switch, gone with the old map (2026-12-27).
  // Lowered by the settings sheet's comment, condensed as Tab completion at the statline came (2026-12-30).
  // Held by the run banner's comment, said on its props, as the message pill came (2027-01-01).
  'src/renderer/src/App.tsx': 1390,
  // Lowered by the sneak before each step, out whole (`walk/Sneak.ts`), and by
  // the move timing, out whole (`walk/StepTimes.ts`, todo 00).
  // Lowered by the fight hold's comment, condensed as `FoughtPath` came (2026-10-10).
  // Lowered by `scriptGated`, out to the room commands' unit (`walk/RoomCommands.ts`, todo 65).
  // Lowered by the comments before the step, condensed as the disarm came (`walk/Disarm.ts`, todo 53).
  // Lowered by the hold and trap getters' comments, and the journey's reads in `inFlight` once, as the monster wait came (2026-10-23).
  // Lowered by the fight hold's skeleton comment, condensed as the session's
  // combat switch came (todo 20261102-1830-01).
  // Lowered by the landing's one `rm`, out whole (`walk/Landings.ts`, todo 20261103-0045-01).
  // Lowered by the landing's ask and the nudge's key, out to `session/landingAsk.ts` (2026-12-01).
  // Lowered by `FoughtPath`'s fight-only keep, replaced by `KeptWay` (2026-12-07).
  // Lowered by the `unfinished` comment, condensed as the kept route came for Play (2026-12-07).
  // Lowered by the supersede comment, condensed as `start` came to drop the old walk's queued step (2026-12-09).
  // Held as the ask for a lost room came (`walk/Lost.ts`), by the cast exit's, the dark room's and `start`'s comments condensed (2026-12-11).
  // Lowered as the walk's plan was handed to the lever turn, the journey count's comment condensed (2026-12-21).
  // Lowered as the walk came to keep where it is bound, apart from the plan in hand (2026-12-27).
  'src/main/automation/Walker.ts': 1778,
  // Lowered by the live sheet beside Pick Locks and Use Meditate (todo 50).
  // Lowered by `sameJson`, read from `@shared/values` with the error helper (todo 143).
  // Lowered by the thresholds' comment, condensed as Reset to Sane Defaults came (2026-11-28).
  // Held as the button moved to the heading, by the close glyph's comment condensed (2026-11-30).
  // Lowered by the settings cleanup's shared footer, nav and realm rail (ui_cleanup, 2026-11-30).
  // Lowered by the form's edit, out to `lib/characterForm.ts` as the File Name came to follow the Name (2026-12-06).
  'src/renderer/src/components/SettingsScreen.tsx': 1195,
  // Out of the screen whole (741), so it may not grow back into a monolith;
  // lowered by its login rows, shared with the realm's form (811), and by the
  // rest and meditate fields, shared with the options page (825), and the
  // party's (831).
  // Lowered by the remotes switches it shares with the Global page (`RemoteSwitches`, todo 07).
  // Lowered by the attack spell's fields, shared with the Global page (`AttackFields`, todo 841).
  // Lowered by the blessings' fields, shared with the Global page (`BlessingFields`, todo 10).
  // Lowered by the carried blocks handed to `CarrySections` whole (todo 12).
  // Lowered by the light switches, shared with the Global page (`LightFieldset`, todo 11).
  // Lowered by the items that bless, out whole (`InvokeFields`, todo 03).
  // Lowered by the dial switches, out whole with the lives that hold them (`DialFields`, todo 07;
  // the login switches and the lives are `LoginSwitchFields` since ui_cleanup 03).
  // Lowered by the gear recovery's switches, out whole (`RecoverFields`, todo 39).
  // Lowered by the attack and opener fields, out whole with their chosen words (`FightWordFields`, todo 47).
  // Lowered by the PvP reaction's options, one line as its third member came (todo 78).
  // Lowered by the pick-locks row, out with its sentence (todo 50).
  // Lowered by the train comments, condensed as the level ceiling came (todo 80).
  // Lowered by the off-round fields, shared with the Global page (`OffRoundFields`, todo 117).
  // Lowered by the Auto-Hangup fieldset, out whole (`HangUpFieldset`, todo 118).
  // Lowered by the Attacks fieldset and the Monsters one, out whole (todo 118).
  // Lowered by the Doors fieldset, shared with the Global page (`DoorsFieldset`, todo 118).
  // Lowered by the Hunting and Quests fieldsets, shared with the Global page (todo 118).
  // Lowered by the AFK fieldset, shared with the Global page (`AfkFieldset`, todo 118).
  // Lowered by the copy-from comment, condensed as the laid settings' mark came (todo 118).
  // Lowered by the figure rows drawn through `ChoiceFields`, held whole on the form (todo 118).
  // Lowered by the Retreat fieldset, out whole, and Avoiding, shared with the Global page (todo 119).
  // Lowered by the character's aliases and keys, out together (`MacroSections`, todo 134).
  // Lowered by the Auto-Attack checkbox and the two guards behind it, gone to
  // the session's switch (todo 20261102-1830-01).
  // Lowered by Attacked by a Player and the Statline section, shared with the Global page (ui_cleanup 02).
  // Lowered by Name, Color and Theme, out together as one row (`LookFields`, ui_cleanup 03).
  // Lowered by the Sneaking and Light fieldsets drawing their own legends, and
  // Places to Avoid folded into Route Costs (ui_cleanup 08).
  // Lowered by Equipment Sets drawn by one component on both pages (ui_cleanup 11),
  // and Your Alerts (ui_cleanup 13).
  // Lowered by the Attack Spells and Items That Bless fieldsets, drawn by their shared components (ui_cleanup 14).
  // Lowered by Places to Avoid, retired (the user, 2026-12-14).
  'src/renderer/src/components/CharacterForm.tsx': 973
};

/**
 * Over the line below for a reason that is not a second concern. Each is a
 * claim with a date, and goes when the file falls back under the line.
 */
const EXEMPT: Readonly<Record<string, string>> = {
  'src/main/config/Migration.ts':
    'a one-shot ledger of file moves, each run once and never edited (2026-09-23)'
};

/** The size past which a file must be named above: the line the 2026-09-23 review drew. */
const NAMED_OVER = 4500;

describe('no file grows back', () => {
  it('holds every carved file at its ceiling', () => {
    const off = Object.entries(CEILINGS)
      .map(([file, ceiling]) => ({ file, ceiling, lines: linesOf(file) }))
      .filter(({ ceiling, lines }) => lines > ceiling)
      .map(({ file, ceiling, lines }) => `${file}: ${lines} lines, ceiling ${ceiling}`);
    expect(off, off.join('\n')).toEqual([]);
  });

  it(`names every source over ${NAMED_OVER} lines, so an eighth monolith cannot start`, () => {
    const unnamed = sources('src')
      .filter((file) => !(file in CEILINGS) && !(file in EXEMPT))
      .map((file) => ({ file, lines: linesOf(file) }))
      .filter(({ lines }) => lines > NAMED_OVER)
      .map(
        ({ file, lines }) =>
          `${file}: ${lines} lines, over ${NAMED_OVER} with no ceiling or exemption`
      );
    expect(unnamed, unnamed.join('\n')).toEqual([]);
  });

  it('names only files that exist, and exempts only files over the line', () => {
    const gone = [...Object.keys(CEILINGS), ...Object.keys(EXEMPT)].filter(
      (file) => !fs.existsSync(path.join(ROOT, file))
    );
    expect(gone, `named but absent: ${gone.join(', ')}`).toEqual([]);
    const needless = Object.keys(EXEMPT).filter((file) => linesOf(file) <= NAMED_OVER);
    expect(needless, `exempt but under ${NAMED_OVER} lines: ${needless.join(', ')}`).toEqual([]);
  });
});

const into =
  (dir: string) =>
  (imp: Import): boolean =>
    imp.target.startsWith(`${dir}/`);
const describeImport = ({ from, target, typeOnly }: Import): string =>
  `${from} imports ${typeOnly ? 'type from ' : ''}${target}`;

describe('dependencies point down', () => {
  it('keeps src/shared/ free of anything outside itself, npm included', () => {
    const out = sources('src/shared')
      .flatMap(importsOf)
      .filter((imp) => !into('src/shared')(imp))
      .map(describeImport);
    expect(out, out.join('\n')).toEqual([]);
  });

  /*
   * The peer gateway is its own program (todo 20261031-1156-01): it reads
   * only `src/shared/`, the Node-only layer it shares with main (`src/node/`)
   * and Node's own modules, so its bundle holds nothing of the client. The
   * Node layer reads only `src/shared/` and Node, and nothing reads the gateway.
   */
  const builtin = ({ target }: Import): boolean => target.startsWith('node:');
  it('keeps the gateway to the shared and Node layers and Node itself', () => {
    const out = sources('src/gateway')
      .flatMap(importsOf)
      .filter(
        (imp) =>
          !builtin(imp) &&
          !into('src/gateway')(imp) &&
          !into('src/node')(imp) &&
          !into('src/shared')(imp)
      )
      .map(describeImport);
    expect(out, out.join('\n')).toEqual([]);
    // The filter matches where there is something to match: the gateway reads both layers.
    const read = sources('src/gateway').flatMap(importsOf);
    expect(read.some(into('src/node'))).toBe(true);
    expect(read.some(into('src/shared'))).toBe(true);
  });

  it('keeps the Node layer to the shared layer and Node itself, and nothing reads the gateway', () => {
    const out = sources('src/node')
      .flatMap(importsOf)
      .filter((imp) => !builtin(imp) && !into('src/node')(imp) && !into('src/shared')(imp))
      .map(describeImport);
    expect(out, out.join('\n')).toEqual([]);
    const intoGateway = sources('src')
      .filter((file) => !file.startsWith('src/gateway/'))
      .flatMap(importsOf)
      .filter(into('src/gateway'))
      .map(describeImport);
    expect(intoGateway, intoGateway.join('\n')).toEqual([]);
    // Main reads the Node layer, so the walk sees across the boundary.
    expect(importsOf('src/main/host/web/server.ts').some(into('src/node'))).toBe(true);
  });

  it('keeps parse/ from importing automation/ or session/', () => {
    const up = sources('src/main/parse')
      .flatMap(importsOf)
      .filter((imp) => into('src/main/automation')(imp) || into('src/main/session')(imp))
      .map(describeImport);
    expect(up, up.join('\n')).toEqual([]);
  });

  it('keeps automation/ and world/ from importing session/, import type included', () => {
    const up = [...sources('src/main/automation'), ...sources('src/main/world')]
      .flatMap(importsOf)
      .filter(into('src/main/session'))
      .map(describeImport);
    expect(up, up.join('\n')).toEqual([]);
  });

  /*
   * The parts of main (each directory directly under `src/main/`, and each
   * file there such as `client.ts`) form one downward order: no loop of parts
   * reads itself, types included. A loop is one unit split in pieces, and
   * every test of any piece loads all of them. `app/` is the floor, the
   * utilities every part reads (home, tuning, i18n, file writes); a module
   * that wires a part to the host is not a utility and lives in `handlers/`,
   * which only the composition root reads.
   */
  const partOf = (file: string): string | null => {
    const m = /^src\/main\/([^/]+?)(?:\.tsx?$|\/)/.exec(file);
    return m ? m[1]! : null;
  };
  const mainImports = (): Import[] => sources('src/main').flatMap(importsOf);

  it('keeps the parts of main free of any loop, import type included', () => {
    const reads = new Map<string, Map<string, Import>>();
    for (const imp of mainImports()) {
      const from = partOf(imp.from);
      const to = partOf(imp.target);
      if (from === null || to === null || from === to) continue;
      if (!reads.has(from)) reads.set(from, new Map());
      reads.get(from)!.set(to, imp);
    }
    // A depth-first walk; a part met again on the current path closes a loop.
    const loops: string[] = [];
    const done = new Set<string>();
    const walk = (part: string, path: string[]): void => {
      if (done.has(part)) return;
      const at = path.indexOf(part);
      if (at !== -1) {
        const loop = [...path.slice(at), part];
        loops.push(
          loop
            .slice(1)
            .map((to, i) => describeImport(reads.get(loop[i]!)!.get(to)!))
            .join('\n  then ')
        );
        return;
      }
      for (const to of reads.get(part)?.keys() ?? []) walk(to, [...path, part]);
      done.add(part);
    };
    for (const part of reads.keys()) walk(part, []);
    expect(loops, loops.join('\n')).toEqual([]);
    // The walk sees across parts, the composition root's file included.
    expect(reads.get('client')?.has('session')).toBe(true);
    expect(reads.get('session')?.has('app')).toBe(true);
  });

  it('keeps app/ to itself and src/shared/', () => {
    const read = sources('src/main/app').flatMap(importsOf);
    const up = read
      .filter((imp) => imp.target.startsWith('src/') && !into('src/main/app')(imp))
      .filter((imp) => !into('src/shared')(imp))
      .map(describeImport);
    expect(up, up.join('\n')).toEqual([]);
    // The filter matches where there is something to match: app/ reads src/shared/.
    expect(read.some(into('src/shared'))).toBe(true);
  });

  it('lets nothing but the composition root read handlers/', () => {
    const readers = mainImports()
      .filter(into('src/main/handlers'))
      .filter(
        (imp) => !imp.from.startsWith('src/main/handlers/') && imp.from !== 'src/main/client.ts'
      )
      .map(describeImport);
    expect(readers, readers.join('\n')).toEqual([]);
    expect(importsOf('src/main/client.ts').some(into('src/main/handlers'))).toBe(true);
  });

  /*
   * The router and its port read the realm through `RoomIndex` and never the
   * graph that composes it (todo 710), so the router can one day run where
   * the graph is not; the catalogue is read by both and reads neither (todo
   * 711); the quest planner reads the router and the catalogue and never the
   * graph (todo 712). Walked through every import, types included, because a
   * cycle through a third file is still a cycle.
   */
  const graph = 'src/main/world/WorldGraph.ts';
  const router = 'src/main/world/Router.ts';
  const catalogue = 'src/main/world/Catalogue.ts';
  const planner = 'src/main/world/QuestPlanner.ts';
  const pathTo = (from: string, to: string, seen = new Set<string>()): string[] | null => {
    if (from === to) return [from];
    if (seen.has(from) || !/\.tsx?$/.test(from) || !fs.existsSync(path.join(ROOT, from))) {
      return null;
    }
    seen.add(from);
    for (const { target } of importsOf(from)) {
      const rest = pathTo(target, to, seen);
      if (rest !== null) return [from, ...rest];
    }
    return null;
  };

  it('keeps the router from reaching the graph or the catalogue by any path', () => {
    for (const file of [router, 'src/main/world/RoomIndex.ts']) {
      for (const to of [graph, catalogue]) {
        expect(pathTo(file, to)?.join(' → ') ?? null, `${file} reaches ${to}`).toBeNull();
      }
    }
    // The walk does reach: the graph itself imports the router.
    expect(pathTo(graph, graph)).toEqual([graph]);
    expect(importsOf(graph).map((imp) => imp.target)).toContain(router);
  });

  it('keeps the catalogue from reaching the graph or the router by any path', () => {
    for (const to of [graph, router]) {
      expect(pathTo(catalogue, to)?.join(' → ') ?? null, `the catalogue reaches ${to}`).toBeNull();
    }
    // The walk does reach: out of the catalogue into what it reads, and the graph imports it.
    expect(pathTo(catalogue, 'src/shared/world.ts')).not.toBeNull();
    expect(importsOf(graph).map((imp) => imp.target)).toContain(catalogue);
  });

  it('keeps the quest planner from reaching the graph by any path', () => {
    for (const file of [planner, 'src/main/world/PlannerRooms.ts']) {
      expect(pathTo(file, graph)?.join(' → ') ?? null, `${file} reaches ${graph}`).toBeNull();
    }
    // The walk does reach: out of the planner into both units it reads, and the graph imports it.
    expect(pathTo(planner, router)).not.toBeNull();
    expect(pathTo(planner, catalogue)).not.toBeNull();
    expect(importsOf(graph).map((imp) => imp.target)).toContain(planner);
  });

  /*
   * The walk's units (todo 740) are composed by `Walker` and never reach back
   * into it, nor into the realm the walker deliberately does not know: the
   * world is `session/Travel.ts`'s and `Errands.ts`'s to adapt.
   */
  it('keeps the walk units from reaching the walker or the graph by any path', () => {
    const walker = 'src/main/automation/Walker.ts';
    const units = sources('src/main/automation/walk');
    for (const file of units) {
      for (const to of [walker, graph]) {
        expect(pathTo(file, to)?.join(' → ') ?? null, `${file} reaches ${to}`).toBeNull();
      }
    }
    // The walk does reach: the walker imports every unit.
    const imported = importsOf(walker).map((imp) => imp.target);
    expect(units.length).toBeGreaterThan(0);
    for (const file of units) expect(imported).toContain(file);
  });

  /*
   * The window's three state machines (todo 731) are composed by `App` and
   * never reach back into it. The views fold each fact through the alerts'
   * port and the alerts never read the views, so the raising cannot be folded
   * back into the reducer it feeds.
   */
  it('keeps the window hooks from reaching App, and the alerts from reaching the views', () => {
    const app = 'src/renderer/src/App.tsx';
    const hook = (name: string): string => `src/renderer/src/hooks/${name}.ts`;
    const [views, alerts, panes] = ['useSessionViews', 'useAlerts', 'usePanes'].map(hook);
    for (const file of [views!, alerts!, panes!]) {
      expect(pathTo(file, app)?.join(' → ') ?? null, `${file} reaches ${app}`).toBeNull();
    }
    expect(pathTo(alerts!, views!)?.join(' → ') ?? null, 'the alerts reach the views').toBeNull();
    // The walk does reach: App imports all three, and the views import the alerts' port.
    const imported = importsOf(app).map((imp) => imp.target);
    for (const file of [views!, alerts!, panes!]) expect(imported).toContain(file);
    expect(pathTo(views!, alerts!)).not.toBeNull();
  });

  /*
   * The palette's list and the modals (todo 732) are composed by `App` in the
   * same way, and never reach back into it: the list stays a pure function a
   * test can call, and each modal's state stays with the modal.
   */
  it('keeps the palette and the modals from reaching App', () => {
    const app = 'src/renderer/src/App.tsx';
    const units = [
      'src/renderer/src/lib/palette.ts',
      'src/renderer/src/components/SlideOuts.tsx',
      ...[
        'useCommandPalette',
        'useHomeBrowser',
        'useLoopsModal',
        'useRoutePanel',
        'useSearchBar',
        'useSettingsScreen',
        'useSlideOuts'
      ].map((name) => `src/renderer/src/hooks/${name}.ts`)
    ];
    for (const file of units) {
      expect(pathTo(file, app)?.join(' → ') ?? null, `${file} reaches ${app}`).toBeNull();
    }
    // The walk does reach: App imports every one of them.
    const imported = importsOf(app).map((imp) => imp.target);
    for (const file of units) expect(imported).toContain(file);
  });

  /*
   * The card switch, its context and the callback bank (todo 733) are
   * composed by `App` in the same way and never reach back into it.
   */
  it('keeps the card switch and the callback bank from reaching App', () => {
    const app = 'src/renderer/src/App.tsx';
    const units = [
      'src/renderer/src/components/CardSwitch.tsx',
      'src/renderer/src/components/PinnedFloats.tsx',
      'src/renderer/src/lib/cards.ts',
      'src/renderer/src/lib/paletteFind.ts',
      'src/renderer/src/lib/reference.ts',
      'src/renderer/src/lib/theme.ts',
      ...[
        'useCardChrome',
        'useCardContext',
        'useCardRenderers',
        'useConnection',
        'useDiagnosticFeeds',
        'useLoopBuilder',
        'useMovement',
        'useNameIndexes',
        'useNavigationVisible',
        'usePaneRanges',
        'useProfileReaders',
        'useRouteOpeners',
        'useShownRealm'
      ].map((name) => `src/renderer/src/hooks/${name}.ts`)
    ];
    for (const file of units) {
      expect(pathTo(file, app)?.join(' → ') ?? null, `${file} reaches ${app}`).toBeNull();
    }
    // The walk does reach: App imports each, the switch and the card
    // vocabulary through its renderers, the theme's port through the palette
    // and the lookup's rows through its query.
    const imported = importsOf(app).map((imp) => imp.target);
    const through: Readonly<Record<string, string>> = {
      'src/renderer/src/components/CardSwitch.tsx': 'src/renderer/src/hooks/useCardRenderers.ts',
      'src/renderer/src/lib/cards.ts': 'src/renderer/src/hooks/useCardRenderers.ts',
      'src/renderer/src/lib/theme.ts': 'src/renderer/src/lib/palette.ts',
      'src/renderer/src/lib/paletteFind.ts': 'src/renderer/src/hooks/usePaletteFind.ts',
      'src/renderer/src/lib/reference.ts': 'src/renderer/src/lib/paletteFind.ts'
    };
    for (const file of units) {
      const via = through[file];
      if (via === undefined) expect(imported).toContain(file);
      else expect(importsOf(via).map((imp) => imp.target)).toContain(file);
    }
  });

  /*
   * `lib/` is what hooks and components are built on, testable without React
   * (todo 733): it imports no hook, a type included, so a port a hook and a
   * `lib/` module share is declared in `lib/`; and of a component it takes a
   * type (a prop's shape), never code.
   */
  it("keeps the renderer lib/ from importing a hook, or a component's code", () => {
    const up = sources('src/renderer/src/lib')
      .flatMap(importsOf)
      .filter(
        (imp) =>
          into('src/renderer/src/hooks')(imp) ||
          (into('src/renderer/src/components')(imp) && !imp.typeOnly)
      )
      .map(describeImport);
    expect(up, up.join('\n')).toEqual([]);
    // A component's type is seen as one, so the second half has something to pass.
    expect(importsOf('src/renderer/src/lib/palette.ts')).toContainEqual(
      expect.objectContaining({
        target: 'src/renderer/src/components/TabRail.tsx',
        typeOnly: true
      })
    );
    // The filter matches where there is something to match: App imports hooks.
    expect(importsOf('src/renderer/src/App.tsx').some(into('src/renderer/src/hooks'))).toBe(true);
    // And an import within lib/ resolves to its file, a type-only one included.
    expect(importsOf('src/renderer/src/lib/palette.ts')).toContainEqual(
      expect.objectContaining({ target: 'src/renderer/src/lib/cards.ts', typeOnly: false })
    );
    expect(importsOf('src/renderer/src/lib/palette.ts')).toContainEqual(
      expect.objectContaining({ target: 'src/renderer/src/lib/theme.ts', typeOnly: true })
    );
  });

  /*
   * The settings screen's forms and their model (todo 741) are composed by
   * `SettingsScreen` and never reach back into it: the screen owns the
   * histories, the saving and which character or realm is on screen, and a
   * form that read them would be the monolith again under another name.
   */
  it('keeps the settings forms and their model from reaching SettingsScreen', () => {
    const screen = 'src/renderer/src/components/SettingsScreen.tsx';
    const units = [
      'src/renderer/src/components/CharacterForm.tsx',
      'src/renderer/src/components/ServerForm.tsx',
      'src/renderer/src/components/PlayerGrants.tsx',
      'src/renderer/src/lib/characterForm.ts',
      'src/renderer/src/lib/serverForm.ts',
      'src/renderer/src/hooks/useCharacterRealm.ts'
    ];
    for (const file of units) {
      expect(pathTo(file, screen)?.join(' → ') ?? null, `${file} reaches ${screen}`).toBeNull();
    }
    // The walk does reach: out of the screen into every one of them.
    for (const file of units) expect(pathTo(screen, file)).not.toBeNull();
  });

  it('finds the imports it rules on, so an empty result means something', () => {
    // A type-only import is seen: the port `SplitMemory` implements, now beneath both layers.
    expect(importsOf('src/main/world/SplitMemory.ts')).toContainEqual(
      expect.objectContaining({ target: 'src/shared/memory.ts', typeOnly: true })
    );
    expect(sources('src/main/parse').flatMap(importsOf).some(into('src/shared'))).toBe(true);
    // The filter the session rule applies matches where there is something to match.
    expect(importsOf('src/main/client.ts').some(into('src/main/session'))).toBe(true);
    // An alias is followed to its file, not read as a package.
    expect(resolveImport('@main/session/SessionManager', 'src/main/automation/Walker.ts')).toBe(
      'src/main/session/SessionManager.ts'
    );
  });
});

/*
 * One navigation engine (the user, 2026-10-02): every way, reach and key is
 * planned by `world/navigation/` over the router. Outside the world only the
 * engine's session half calls a search; inside it, the router itself, the
 * graph that composes it (its delegations, and the counters, banks and asks
 * it prices, a monster's nearest lair and a timed passage) and the quest
 * planner's sweeps (an item order and a drop ring), each at the count pinned
 * here, as a ceiling is: a new call in one of them fails until it goes
 * through the engine. Read as text, so a probe in `scripts/` is held too; a
 * search written by hand is found by the exits it walks (`exitWalks`).
 */
describe('one navigation engine', () => {
  const search = /\.(route|sweepTo|sweepFrom|withinSteps|nearest)\(/;
  const searchG = new RegExp(search.source, 'g');
  const calls = (file: string): number => read(file).match(searchG)?.length ?? 0;
  const callers: Readonly<Record<string, number>> = {
    'src/main/session/navigation.ts': 3,
    'src/main/world/Router.ts': 3,
    'src/main/world/WorldGraph.ts': 9,
    'src/main/world/QuestPlanner.ts': 2
  };
  const engine = 'src/main/world/navigation/';
  const scripts = filesUnder('scripts', /\.m?[jt]s$/).map(repoPath);

  it('lets nothing but the engine and what composes it call a route search', () => {
    const out = [...sources('src'), ...scripts].filter(
      (file) => !(file in callers) && !file.startsWith(engine) && search.test(read(file))
    );
    expect(out, out.join('\n')).toEqual([]);
    const counted = Object.fromEntries(Object.keys(callers).map((file) => [file, calls(file)]));
    expect(counted).toEqual(callers);
    // The rule finds what it rules on: the engine's own halves call the router.
    expect(search.test(read('src/main/session/navigation.ts'))).toBe(true);
    expect(search.test(read(`${engine}realm.ts`))).toBe(true);
  });

  /*
   * A search written by hand calls none of the above: it walks exits from a
   * queue (`exitWalks`). The router and the engine's sweep walk them, each
   * walk counted as a ceiling is; the map's drawing floods an island to lay
   * it out and label it, which is a picture of the realm and no way through
   * it (exempt 2026-11-03). The router's priced searches read a room's ways
   * by number (`navigation/flatRealm.ts`, 2026-12-11), which this does not
   * see: its count is the walks left reading `.exits`.
   */
  const walkers: Readonly<Record<string, number>> = {
    'src/main/world/Router.ts': 3,
    'src/main/world/navigation/sweep.ts': 1,
    'src/main/world/GameMaps.ts': 1,
    'src/main/world/flatPlacement.ts': 1
  };

  it('lets nothing but the engine walk exits from a queue', () => {
    const walks = (file: string): number => exitWalks(file, read(file)).length;
    const out = [...sources('src'), ...scripts]
      .filter((file) => !(file in walkers) && walks(file) > 0)
      .map((file) => `${file}: lines ${exitWalks(file, read(file)).join(', ')}`);
    expect(out, out.join('\n')).toEqual([]);
    const counted = Object.fromEntries(Object.keys(walkers).map((file) => [file, walks(file)]));
    expect(counted).toEqual(walkers);
  });

  it('finds a flood written by hand, and not a scan over every room', () => {
    // The shape `WorldGraph.searchMobRow` had before it went onto the sweep.
    const flood = [
      'let queue = [from];',
      'while (queue.length > 0) {',
      '  const next = [];',
      '  for (const id of queue)',
      '    for (const exit of rooms.get(id).exits) next.push(roomId(exit.map, exit.room));',
      '  queue = next;',
      '}'
    ].join('\n');
    expect(exitWalks('flood.ts', flood)).toEqual([5]);
    const scan = 'for (const room of rooms) for (const exit of room.exits) tolls.add(exit.toll);';
    expect(exitWalks('scan.ts', scan)).toEqual([]);
  });

  it('lets nothing outside the world import the router, import type included', () => {
    const router = 'src/main/world/Router.ts';
    const out = sources('src')
      .filter((file) => !file.startsWith('src/main/world/'))
      .flatMap(importsOf)
      .filter((imp) => imp.target === router)
      .map(describeImport);
    expect(out, out.join('\n')).toEqual([]);
    expect(importsOf(`${engine}plan.ts`).map((imp) => imp.target)).toContain(router);
  });
});
