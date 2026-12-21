import {
  AUTOMATION_SWITCH_NAMES,
  type AutomationSwitch,
  type AutomationSwitches
} from '@shared/config';

import type { Movement } from '@shared/movement';

import type { IconName } from '../components/Icon';
import { t } from './i18n';

/**
 * Every button the toolbar can draw, and what each one is.
 *
 * Two kinds and no more. A **switch** is an `automation:` boolean in the
 * character's own file, held by the profile store — pressing it changes the
 * store's value, which is pushed back at once and then written, so the button
 * and the settings screen cannot disagree about what the character is doing.
 * An **action** is a thing that happens once and is remembered nowhere:
 * dialling, and the loop's and walk's transport.
 *
 * Both are drawn identically — a square glyph that is lit when the thing it
 * names is on — because on a toolbar the difference between "this is set" and
 * "this is running" is a distinction the player does not have to hold: what
 * they want to know is whether it is happening.
 *
 * The label is the tooltip, the accessible name and the row in the kebab's
 * menu. There is no text on the row itself: a toolbar one icon high has no
 * room for words, which is the whole reason `Icon` is required here as it is
 * on a `MenuItem`.
 */
export type ToolbarItemId = AutomationSwitch | ToolbarActionId;

export const TOOLBAR_ACTIONS = [
  'connect',
  'gear:restore',
  /** The route panel, the one `Ctrl/Cmd G` opens: pick a room and walk to it. */
  'route:open',
  'loop:open',
  'loop:build',
  /**
   * Go, or stop — the whole transport, on one key (2026-09-11).
   *
   * It was three: `loop:toggle`, `loop:stop` and `walk:stop`, which asked the
   * player to know whether they were looping or routing before they could
   * press the right one. They are one thing — *moving* — so this is one
   * button, and which of the two it stops is main's to work out
   * (`SessionManager.stopMoving`).
   */
  'move:toggle',
  /**
   * One room back the way the character came, per press.
   *
   * Its own button rather than a face of the transport: *go*, *stop* and *back*
   * are three different intentions, and back is the one pressed while nothing
   * is moving at all — after a walk into a room somebody did not mean to be in.
   * What it walks is a route to the previous room on the trail, which main
   * plans; see `SessionManager.stepBack`.
   */
  'move:back',
  /** Walk every room within so many steps and search each (`AreaSearch`), through its dialog. */
  'area:search'
] as const;
export type ToolbarActionId = (typeof TOOLBAR_ACTIONS)[number];

/**
 * Which glyph names each switch.
 *
 * Written out rather than derived, and the type makes it exhaustive: a switch
 * added to `AUTOMATION_SWITCHES` with no glyph here does not compile, which is
 * the closed-union rule this project states for `GUARD_FIELDS` applied to the
 * one place a switch becomes visible.
 */
const SWITCH_ICONS: Record<AutomationSwitch, IconName> = {
  automation: 'bolt',
  combat: 'sword',
  retaliate: 'shield',
  autoBless: 'sparkle',
  // The bed a rest is taken in; the moon is resting with the leader.
  autoRest: 'bed',
  retreat: 'run',
  // Skip: the teleport jumps past the walk the retreat would have taken.
  fleeGoto: 'skip',
  hangUp: 'unplug',
  loot: 'coins',
  /*
   * The flame, which is what a blessing off an item looks like on screen: the
   * weapon glows and the sentence lands. Shared with the light switch and
   * deliberately -- both are *invoking an item*, and a second flame-ish glyph
   * would be a distinction nobody could read at 14px.
   */
  invokeItems: 'flame',
  drop: 'trash',
  // The magnifier, which is what a search is: `search` is the Reference card's
  // own glyph for asking a question of something in front of you.
  search: 'search',
  // The coins again, deliberately: picking coins up and banking them are the
  // same idea at two ends of a lap, and the label is what separates them.
  autoDeposit: 'coins',
  supplies: 'bag',
  openDoors: 'door',
  pickLocks: 'key',
  bashDoors: 'hammer',
  sneak: 'eyeOff',
  runBetweenRounds: 'stopwatch',
  provideLight: 'flame',
  healParty: 'heart',
  assistLeader: 'users',
  // The shield again, deliberately: retaliate is this character's own hitting
  // back and this is the party's — the same idea at two scopes, and the label
  // is what separates them.
  defendParty: 'shield',
  attackLast: 'crosshair',
  restWithLeader: 'moon',
  remotes: 'at',
  gangpath: 'broadcast',
  lookAtPlayers: 'eye',
  // The flag a quest's counter is: the card draws a chain as a track of them.
  quests: 'flag',
  // The worn shirt: this switch is about what is on, not about the pack.
  gear: 'shirtWorn'
};

/**
 * The label for each switch, from the dictionary.
 *
 * Two literal `t()` calls per key would be the plural rule; these are single
 * keys, and they are written out one per line for the reason the coverage test
 * requires — it reads the literal key straight after `t(`, so a table built by
 * interpolating the switch name into a key would be an unexempted dynamic
 * call and, worse, unfindable by anybody grepping the dictionary.
 */
export function switchLabel(name: AutomationSwitch): string {
  switch (name) {
    case 'automation':
      return t('toolbar.automation');
    case 'combat':
      return t('toolbar.combat');
    case 'retaliate':
      return t('toolbar.retaliate');
    case 'autoBless':
      return t('toolbar.autoBless');
    case 'autoRest':
      return t('toolbar.autoRest');
    case 'retreat':
      return t('toolbar.retreat');
    case 'fleeGoto':
      return t('toolbar.fleeGoto');
    case 'hangUp':
      return t('toolbar.hangUp');
    case 'loot':
      return t('toolbar.loot');
    case 'drop':
      return t('toolbar.drop');
    case 'autoDeposit':
      return t('toolbar.autoDeposit');
    case 'openDoors':
      return t('toolbar.openDoors');
    case 'pickLocks':
      return t('toolbar.pickLocks');
    case 'bashDoors':
      return t('toolbar.bashDoors');
    case 'sneak':
      return t('toolbar.sneak');
    case 'runBetweenRounds':
      return t('toolbar.runBetweenRounds');
    case 'healParty':
      return t('toolbar.healParty');
    case 'assistLeader':
      return t('toolbar.assistLeader');
    case 'defendParty':
      return t('toolbar.defendParty');
    case 'attackLast':
      return t('toolbar.attackLast');
    case 'restWithLeader':
      return t('toolbar.restWithLeader');
    case 'remotes':
      return t('toolbar.remotes');
    case 'gangpath':
      return t('toolbar.gangpath');
    case 'lookAtPlayers':
      return t('toolbar.lookAtPlayers');
    case 'search':
      return t('toolbar.search');
    case 'supplies':
      return t('toolbar.supplies');
    case 'provideLight':
      return t('toolbar.provideLight');
    case 'invokeItems':
      return t('toolbar.invokeItems');
    case 'quests':
      return t('toolbar.quests');
    case 'gear':
      return t('toolbar.gear');
    default: {
      /* A switch in the union with no label is a button nobody can read. */
      const unreachable: never = name;
      return unreachable;
    }
  }
}

/**
 * Whether a switch is drawn lit, and the words on it. Auto-combat paused
 * with its switch on (`AutomationSnapshot.combatPaused`) is drawn off, since
 * nothing is fought: Soul's run legs showed it lit (2026-12-20). A press still
 * flips the switch itself, which is what holds once the pause ends.
 */
export function switchDrawn(
  switches: AutomationSwitches | null,
  name: AutomationSwitch,
  combatPaused: boolean
): { on: boolean; label: string } {
  const on = switches?.[name] === true;
  return name === 'combat' && on && combatPaused
    ? { on: false, label: t('toolbar.combatPaused') }
    : { on, label: switchLabel(name) };
}

/** One button, resolved against a character: what it says and what it does. */
export interface ToolbarButton {
  id: ToolbarItemId;
  label: string;
  icon: IconName;
  /** Lit when what this names is on or running. */
  on: boolean;
  /**
   * Nothing to act on right now — a loop control with no loop, a walk stop
   * with no walk.
   *
   * Greyed rather than absent, which is `MenuItem.disabled`'s own rule: a row
   * that is available most of the time and a toolbar whose shape changes under
   * the pointer are two different complaints, and the second is worse. A
   * button that moves as the game moves is one nobody can reach for.
   */
  disabled?: boolean;
  run(): void;
}

/** What the toolbar needs about the character it is drawn for. */
export interface ToolbarSubject {
  /** Null while the character's file switches are unknown (`tracedSwitches`): drawn greyed. */
  switches: AutomationSwitches | null;
  /** Auto-combat paused with its switch on (`switchDrawn`). */
  combatPaused: boolean;
  /** Whether the character is connected, and what pressing the dial does. */
  connected: boolean;
  /**
   * Whether the character is standing in the realm.
   *
   * Not the same question as `connected`: a socket that is up with the
   * account menu on screen can be dialled and hung up and have its switches
   * written, and can do nothing that needs a room. Every button that sends a
   * command is greyed on it — greyed, because the row must not change shape
   * under the pointer (`ToolbarButton.disabled`).
   */
  inRealm: boolean;
  /** Whether a Connect waits for the phase to end: a close under way (`dialWaits`). */
  dialWaits: boolean;
  /** Routing, looping or stopped, and whether it is going. See `movementOf`. */
  movement: Movement;
  /**
   * Whether any worn slot is recorded (`canRestore`), so there is gear to
   * put back on. Greyed rather than absent otherwise, `MenuItem.disabled`'s
   * rule: a character never listed has no slot the client knows of.
   */
  canRestoreGear: boolean;
  setSwitch(name: AutomationSwitch, on: boolean): void;
  /** Put back what was last worn. See `shared/gear.ts`. */
  restoreGear(): void;
  connect(): void;
  disconnect(): void;
  /** Play: pick back up whatever was stopped. The card's picker is not here. */
  startMoving(): void;
  /** One room back the way the character came. See `SessionManager.stepBack`. */
  stepBack(): void;
  /** Stop, whichever of the two is running. */
  stopMoving(): void;
  /**
   * Open the Loops modal — the shelf, not a control over the running loop.
   *
   * Null on a pinned float, whose toolbar belongs to a character that is not
   * the one on screen: the modal files into a scope and starts a loop, and
   * both are addressed at whoever it was opened for. A button that opened it
   * for somebody else would start the wrong character walking, which on this
   * realm is not free — so the button is not drawn at all, which is what this
   * client does with every control bound to nowhere.
   */
  openLoops: (() => void) | null;
  /**
   * Open the loop builder — the card a loop is drawn on. Null on a pinned
   * float for `openLoops`' reason: the builder plans on the shown
   * character's realm and files into its scope.
   */
  openBuilder: (() => void) | null;
  /** Open the Search the area dialog. Null on a pinned float for `openLoops`' reason. */
  openAreaSearch: (() => void) | null;
  /**
   * Open the route panel, or close it: what `Ctrl/Cmd G` does. Null on a
   * pinned float for `openLoops`' reason: the panel plans from the shown
   * character's room and walks that character.
   */
  openRoute: (() => void) | null;
}

/**
 * Every button there is, in the order the kebab lists them.
 *
 * The master switch first, then what it governs, then the transport. The
 * order is fixed whether or not each button is pinned, so unpinning one never
 * moves another out from under the pointer — the same rule the Room card's
 * faces and the map's legend follow.
 */
export function toolbarButtons(subject: ToolbarSubject): ToolbarButton[] {
  const {
    switches,
    combatPaused,
    connected,
    dialWaits,
    inRealm,
    movement,
    setSwitch,
    connect,
    disconnect,
    startMoving,
    stopMoving,
    stepBack,
    openLoops,
    openBuilder,
    openAreaSearch,
    openRoute,
    canRestoreGear,
    restoreGear
  } = subject;

  const dial: ToolbarButton = {
    id: 'connect',
    label: connected ? t('toolbar.disconnect') : t('toolbar.connect'),
    // The action, not the state — the tab rail's own rule for its dial button.
    icon: connected ? 'logout' : 'login',
    on: connected,
    // Pressable through a dial with no answer, which a press makes again (todo 22).
    disabled: dialWaits,
    run: () => (connected ? disconnect() : connect())
  };

  /*
   * Putting the kit back on, which is a thing that happens once — an action,
   * not a switch. It sits beside the dial rather than with the loop's
   * transport because it is what somebody does *on arriving*: a death puts a
   * character back at a healer with a full pack and nothing on, and this is
   * the first press of that recovery.
   */
  const gear: ToolbarButton = {
    id: 'gear:restore',
    label: t('toolbar.restoreGear'),
    icon: 'shirt',
    on: false,
    // Dressing is a command per item, so it needs a room to be standing in as
    // much as it needs something in the pack to put on.
    disabled: !inRealm || !canRestoreGear,
    run: restoreGear
  };

  const switches_: ToolbarButton[] = AUTOMATION_SWITCH_NAMES.map((name) => ({
    id: name,
    ...switchDrawn(switches, name, combatPaused),
    icon: SWITCH_ICONS[name],
    // Unknown is not off: a press would only write the value the file may already hold.
    ...(switches === null ? { disabled: true } : {}),
    run: () => {
      if (switches !== null) setSwitch(name, !switches[name]);
    }
  }));

  const shelf: ToolbarButton[] =
    openLoops === null
      ? []
      : [
          {
            /*
             * Where a loop is *found*, which is a different question from the
             * three below — they drive the loop that is running, and this one
             * runs when none is. Never *disabled*: the shelf is there whether
             * or not a character is in the realm, and a button greyed because
             * nothing is looping would be greyed at exactly the moment
             * somebody wants to start one.
             */
            id: 'loop:open',
            label: t('toolbar.openLoops'),
            icon: 'loop',
            on: false,
            run: openLoops
          }
        ];

  const builder: ToolbarButton[] =
    openBuilder === null
      ? []
      : [
          {
            /*
             * Where a loop is *drawn*, beside where one is found. Never
             * disabled, for the shelf's reason: the map is there whether or
             * not the character is looping.
             */
            id: 'loop:build',
            label: t('toolbar.buildLoop'),
            icon: 'flag',
            on: false,
            run: openBuilder
          }
        ];

  const goTo: ToolbarButton[] =
    openRoute === null
      ? []
      : [
          {
            /*
             * Beside the loop shelf, since both pick where to walk. Never
             * disabled, because `Ctrl/Cmd G` opens the panel out of the
             * realm too.
             */
            id: 'route:open',
            label: t('toolbar.goTo'),
            icon: 'route',
            on: false,
            run: openRoute
          }
        ];

  const transport: ToolbarButton[] = [
    ...goTo,
    ...shelf,
    ...builder,
    {
      id: 'move:toggle',
      /*
       * One button, two words. A character is going or it is not, and a row
       * with a play *and* a stop on it spends two slots to say what one says —
       * with the dead one greyed most of the time. The picker is the card's;
       * this presses play on whatever was last being walked. Stop while the
       * character is on track (`Movement.onTrack`), so a party wait or an
       * errand the client walks on from does not turn it into play.
       */
      label: movement.onTrack ? t('toolbar.stopMoving') : t('toolbar.startMoving'),
      icon: movement.onTrack ? 'stop' : 'play',
      on: movement.onTrack,
      disabled: !inRealm || (!movement.onTrack && !movement.resumable),
      run: () => (movement.onTrack ? stopMoving() : startMoving())
    },
    {
      /*
       * Back, beside the transport because it is a way of moving, and after it
       * because it is the smaller gesture.
       *
       * Never disabled on the trail: whether there is anything behind the
       * character is main's to say — the trail lives there — and a button
       * greyed off a second copy of that fact in the window is a button that
       * disagrees with the client. A press with nothing behind it says so in
       * the console, which is what every other refusal here does.
       *
       * Out of the realm is not that fact. There is no room to step out of,
       * and the refusal would be the same one every press.
       */
      id: 'move:back',
      label: t('toolbar.stepBack'),
      icon: 'undo',
      on: false,
      disabled: !inRealm,
      run: stepBack
    },
    // A way of moving too, and one pressed while nothing is.
    ...(openAreaSearch === null
      ? []
      : [
          {
            id: 'area:search' as const,
            label: t('toolbar.searchArea'),
            icon: 'search' as const,
            on: false,
            disabled: !inRealm,
            run: openAreaSearch
          }
        ])
  ];

  return [dial, gear, ...switches_, ...transport];
}

/**
 * The kebab's rows: the buttons on the row first, then the rest, each half in
 * the toolbar's own order.
 *
 * `pinned` is the row as it stood when the menu opened. The
 * menu stays open through a click, so sorting by the live row would move the
 * clicked entry to the other half, out from under the pointer.
 */
export function pinnedFirst<T extends { id: string }>(
  buttons: readonly T[],
  pinned: ReadonlySet<string>
): T[] {
  return [
    ...buttons.filter((button) => pinned.has(button.id)),
    ...buttons.filter((button) => !pinned.has(button.id))
  ];
}
