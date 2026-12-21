import { describe, expect, it, vi } from 'vitest';

import {
  AUTOMATION_SWITCH_NAMES,
  automationSwitches,
  configSwitches,
  DEFAULT_CONFIG,
  HELD_DEFAULTS
} from '@shared/config';
import { DEFAULT_INTERNAL } from '@shared/internal';

import { NOT_MOVING, type Movement } from '@shared/movement';

import { shippedToolbar } from '../../hooks/useToolbarPins';
import { t } from '../i18n';
import { pinnedFirst, TOOLBAR_ACTIONS, toolbarButtons, type ToolbarSubject } from '../toolbar';

const subject = (over: Partial<ToolbarSubject> = {}): ToolbarSubject => ({
  switches: automationSwitches(configSwitches(DEFAULT_CONFIG.automation), HELD_DEFAULTS),
  combatPaused: false,
  connected: false,
  // Standing in the realm is the ordinary case every test below but the last
  // group is about; out of it is stated where it is the question.
  inRealm: true,
  dialWaits: false,
  movement: NOT_MOVING,
  canRestoreGear: false,
  setSwitch: vi.fn(),
  restoreGear: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  startMoving: vi.fn(),
  stopMoving: vi.fn(),
  stepBack: vi.fn(),
  openLoops: vi.fn(),
  openAreaSearch: vi.fn(),
  openRoute: vi.fn(),
  openBuilder: vi.fn(),
  ...over
});

const going = (kind: 'route' | 'loop'): Movement => ({
  kind,
  moving: true,
  resumable: false,
  onTrack: true
});
const stopped = (kind: 'route' | 'loop'): Movement => ({
  kind,
  moving: false,
  resumable: true,
  onTrack: false
});

describe('the toolbar vocabulary', () => {
  /*
   * The Loops modal belongs to the character on screen: it files a loop into a
   * scope and starts it, and both are addressed at whoever it was opened for.
   * A pinned float's toolbar is somebody else's, so the button is absent
   * rather than drawn and wired to the wrong character — the rule this client
   * states for every control bound to nowhere, and here the cost of getting it
   * wrong is the wrong character walking.
   */
  it('leaves the loop shelf off a toolbar that cannot open one', () => {
    const ids = toolbarButtons(subject({ openLoops: null })).map((button) => button.id);
    expect(ids).not.toContain('loop:open');
    // The transport still addresses the float's own character.
    expect(ids).toContain('move:toggle');
  });

  it('offers every automation switch and every action, exactly once', () => {
    const ids = toolbarButtons(subject()).map((button) => button.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const name of AUTOMATION_SWITCH_NAMES) expect(ids).toContain(name);
    for (const action of TOOLBAR_ACTIONS) expect(ids).toContain(action);
  });

  /*
   * Unpinning one button must never move another out from under the pointer,
   * which is the map legend's rule and the Room card's faces' rule.
   */
  it('keeps the same order whatever is on the row', () => {
    const first = toolbarButtons(subject()).map((button) => button.id);
    const second = toolbarButtons(subject({ connected: true, movement: going('loop') })).map(
      (button) => button.id
    );
    expect(second).toEqual(first);
  });

  it('gives every button a label and a glyph', () => {
    for (const button of toolbarButtons(subject())) {
      expect(button.label.length, `${button.id} has no label`).toBeGreaterThan(0);
      // A label that renders as its own key is a missing dictionary entry.
      expect(button.label, `${button.id} label is a key`).not.toMatch(/^toolbar\./);
      expect(button.icon.length).toBeGreaterThan(0);
    }
  });

  it('states the action rather than the state on the dial', () => {
    const off = toolbarButtons(subject()).find((button) => button.id === 'connect')!;
    const on = toolbarButtons(subject({ connected: true })).find(
      (button) => button.id === 'connect'
    )!;
    expect(off.label).not.toBe(on.label);
    expect(off.on).toBe(false);
    expect(on.on).toBe(true);
    // Refused while a close is under way; a dial with no answer is made again.
    expect(
      toolbarButtons(subject({ dialWaits: true })).find((button) => button.id === 'connect')!
        .disabled
    ).toBe(true);
  });

  it('flips a switch to the opposite of what the character says', () => {
    const setSwitch = vi.fn();
    const on = automationSwitches(configSwitches(DEFAULT_CONFIG.automation), HELD_DEFAULTS);
    const buttons = toolbarButtons(subject({ switches: on, setSwitch }));
    buttons.find((button) => button.id === 'combat')!.run();
    expect(setSwitch).toHaveBeenCalledWith('combat', false);
    buttons.find((button) => button.id === 'retreat')!.run();
    expect(setSwitch).toHaveBeenCalledWith('retreat', true);
  });

  /*
   * Soul's boss lap, 2026-12-20: on a run leg nothing was fought and the
   * button stayed lit. Paused, it is drawn off and says why; a press
   * still flips the switch underneath.
   */
  it('draws auto-combat off while it is paused, and a press still flips the switch', () => {
    const setSwitch = vi.fn();
    const button = (id: string, over: Partial<ToolbarSubject>) =>
      toolbarButtons(subject({ setSwitch, ...over })).find((each) => each.id === id)!;
    // Positive control: not paused, lit under its own name.
    expect(button('combat', {}).on).toBe(true);
    expect(button('combat', {}).label).toBe(t('toolbar.combat'));
    const down = button('combat', { combatPaused: true });
    expect(down.on).toBe(false);
    expect(down.label).toBe(t('toolbar.combatPaused'));
    down.run();
    expect(setSwitch).toHaveBeenCalledWith('combat', false);
    // Only auto-combat is paused.
    expect(button('automation', { combatPaused: true }).on).toBe(button('automation', {}).on);
  });

  /*
   * One button, two words — and the same two words whichever of the pair is
   * on. *Stop* means the same thing for a route as for a lap, which is the
   * whole reason this replaced three buttons.
   */
  it('turns the one transport button round rather than offering two', () => {
    const key = (movement: Movement) =>
      toolbarButtons(subject({ movement })).find((button) => button.id === 'move:toggle')!;
    expect(key(going('loop')).icon).toBe('stop');
    expect(key(going('route')).icon).toBe('stop');
    expect(key(going('route')).label).toBe(key(going('loop')).label);
    expect(key(stopped('loop')).icon).toBe('play');
    expect(key(going('loop')).label).not.toBe(key(stopped('loop')).label);
  });

  it('presses the half that is live', () => {
    const startMoving = vi.fn();
    const stopMoving = vi.fn();
    const key = (movement: Movement) =>
      toolbarButtons(subject({ movement, startMoving, stopMoving })).find(
        (button) => button.id === 'move:toggle'
      )!;
    key(going('route')).run();
    expect(stopMoving).toHaveBeenCalledTimes(1);
    expect(startMoving).not.toHaveBeenCalled();
    key(stopped('loop')).run();
    expect(startMoving).toHaveBeenCalledTimes(1);
  });

  /*
   * Greyed, never absent. A toolbar whose buttons come and go as the game
   * moves is one nobody can reach for.
   */
  it('greys the transport when there is nothing to transport', () => {
    const key = (movement: Movement) =>
      toolbarButtons(subject({ movement })).find((button) => button.id === 'move:toggle')!;
    // Nothing walked and nothing remembered: there is nothing for play to do.
    expect(key(NOT_MOVING).disabled).toBe(true);
    // A route that arrived is the movement the card reports on, and there is
    // still nothing left of it to walk.
    expect(key({ kind: 'route', moving: false, resumable: false, onTrack: false }).disabled).toBe(
      true
    );
    expect(key(stopped('route')).disabled).toBe(false);
    expect(key(going('loop')).disabled).toBe(false);
  });

  /* The user, 2026-11-07: a party wait or an errand the client walks on from is still Stop. */
  it('keeps Stop on a lap the client stopped and will walk on', () => {
    const held = subject({ movement: { ...stopped('loop'), onTrack: true } });
    const key = toolbarButtons(held).find((button) => button.id === 'move:toggle')!;
    expect(key.icon).toBe('stop');
    expect(key.disabled).toBe(false);
    key.run();
    expect(held.stopMoving).toHaveBeenCalledOnce();
    expect(held.startMoving).not.toHaveBeenCalled();
  });
});

/*
 * The toolbar is drawn out of the realm as well as in it (todo 02): it is the
 * one card that is not a reading, and taking it away at the menu removes the
 * control that puts the character back.
 */
describe('a toolbar drawn out of the realm', () => {
  const out = (over: Partial<ToolbarSubject> = {}) =>
    toolbarButtons(subject({ inRealm: false, ...over }));
  const key = (id: string, over: Partial<ToolbarSubject> = {}) =>
    out(over).find((button) => button.id === id)!;

  it('keeps every button it has in the realm', () => {
    expect(out().map((button) => button.id)).toEqual(
      toolbarButtons(subject()).map((button) => button.id)
    );
  });

  /* The dial is the point: it is what puts the character back. */
  it('leaves the dial pressable', () => {
    expect(key('connect').disabled).toBe(false);
    // And refuses it while a close is under way.
    expect(key('connect', { dialWaits: true }).disabled).toBe(true);
  });

  /* A switch writes that character's own file, which wants no connection at
     all — turning automation off before dialling is the ordinary use. */
  it('leaves every switch pressable, and pressing one still writes', () => {
    const setSwitch = vi.fn();
    for (const name of AUTOMATION_SWITCH_NAMES) {
      expect(key(name).disabled, `${name} was greyed`).toBeUndefined();
    }
    key('retreat', { setSwitch }).run();
    expect(setSwitch).toHaveBeenCalledWith('retreat', true);
  });

  /* The shelf and the builder are where a loop is found and drawn, neither of
     which needs a room. */
  it('leaves the shelf and the builder pressable', () => {
    expect(key('loop:open').disabled).toBeUndefined();
    expect(key('loop:build').disabled).toBeUndefined();
  });

  /* Everything that sends a command is greyed, whatever it would otherwise
     say: there is no room to send it from. */
  it('greys everything that would send a command', () => {
    expect(key('move:toggle', { movement: stopped('loop') }).disabled).toBe(true);
    expect(key('move:back').disabled).toBe(true);
    expect(key('gear:restore', { canRestoreGear: true }).disabled).toBe(true);
  });
});

describe('the shipped toolbar row', () => {
  const ids = [...AUTOMATION_SWITCH_NAMES, ...TOOLBAR_ACTIONS];

  it('names only buttons this build actually has', () => {
    const shipped = shippedToolbar(
      ['connect', 'automation', 'combat', 'retaliate', 'loot', 'move:toggle', 'loop:stop'],
      ids
    );
    expect([...shipped].sort()).toEqual(
      ['automation', 'combat', 'connect', 'move:toggle', 'loot', 'retaliate'].sort()
    );
  });

  /*
   * A pattern naming nothing is how `search` came to be pinned in the file and
   * unpinned in the client — the kind of disagreement that reads as the
   * feature being broken.
   */
  it('every pattern the client ships names a button', () => {
    const { toolbar } = DEFAULT_INTERNAL;
    const named = shippedToolbar(toolbar.pinned, ids);
    expect([...toolbar.pinned].filter((pattern) => !named.has(pattern))).toEqual([]);
  });
});

describe('the loop builder on the toolbar', () => {
  /* The same rule the shelf follows: the builder plans on the shown
     character's realm, so a pinned float's toolbar does not draw it. */
  it('is not drawn where there is nobody to open it for', () => {
    const ids = toolbarButtons(subject({ openBuilder: null })).map((button) => button.id);
    expect(ids).not.toContain('loop:build');
  });

  it('sits beside the shelf, and is never greyed', () => {
    const buttons = toolbarButtons(subject());
    const ids = buttons.map((button) => button.id);
    expect(ids.indexOf('loop:build')).toBe(ids.indexOf('loop:open') + 1);
    expect(buttons.find((button) => button.id === 'loop:build')?.disabled).toBeUndefined();
  });

  it('opens the builder when pressed', () => {
    const openBuilder = vi.fn();
    toolbarButtons(subject({ openBuilder }))
      .find((button) => button.id === 'loop:build')
      ?.run();
    expect(openBuilder).toHaveBeenCalledTimes(1);
  });
});

describe('Go To a Room on the toolbar', () => {
  /* The route panel walks the shown character, so a pinned float's toolbar
     does not draw the button. */
  it('is not drawn where there is nobody to open it for', () => {
    const ids = toolbarButtons(subject({ openRoute: null })).map((button) => button.id);
    expect(ids).not.toContain('route:open');
  });

  it('sits ahead of the shelf, and is not greyed out of the realm', () => {
    const buttons = toolbarButtons(subject({ inRealm: false }));
    const ids = buttons.map((button) => button.id);
    expect(ids.indexOf('route:open')).toBe(ids.indexOf('loop:open') - 1);
    expect(buttons.find((button) => button.id === 'route:open')?.disabled).toBeUndefined();
  });

  it('is on the row a fresh client draws', () => {
    expect(DEFAULT_INTERNAL.toolbar.pinned).toContain('route:open');
  });

  it('opens the route panel when pressed', () => {
    const openRoute = vi.fn();
    toolbarButtons(subject({ openRoute }))
      .find((button) => button.id === 'route:open')
      ?.run();
    expect(openRoute).toHaveBeenCalledTimes(1);
  });
});

describe("the kebab's rows", () => {
  it('lists the pinned buttons first, each half in the toolbar order', () => {
    const buttons = toolbarButtons(subject());
    const ids = buttons.map((button) => button.id);
    const picked = [ids[1], ids[5], ids[9]].filter((id) => id !== undefined);
    expect(picked).toHaveLength(3);
    const pinned = new Set<string>(picked.toReversed());
    const sorted = pinnedFirst(buttons, pinned).map((button) => button.id);
    expect(sorted.slice(0, 3)).toEqual(picked);
    expect(sorted.slice(3)).toEqual(ids.filter((id) => !pinned.has(id)));
  });
});
