import { createElement } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AppMark from '../AppMark';
import UpdateCenter from '../UpdateCenter';
import UpdateCheck from '../UpdateCheck';
import { mount } from '../../hooks/__tests__/mount';
import { t } from '../../lib/i18n';
import { DEFAULT_CONFIG } from '@shared/config';
import { INSTALLERS_PAGE, type UpdateOffer, type UpdateState } from '@shared/update';

// The panel is drawn on the body; the test renderer has none, so it is drawn in place.
vi.mock('react-dom', () => ({ createPortal: (node: unknown) => node }));

const OFFER: UpdateOffer = {
  commit: 'a61876f5'.padEnd(40, '0'),
  version: '0.13.0',
  builtAt: '2026-12-01T00:00:00.000Z',
  channel: 'release',
  notes: [
    {
      commit: null,
      title: 'Quests',
      paragraphs: ['The quest book opens wide.', 'And short.'],
      kind: null
    },
    { commit: null, title: 'Palette', paragraphs: ['A lookup opens in the middle.'], kind: null }
  ],
  needsInstaller: false
};

function stateOf(over: Partial<UpdateState> = {}): UpdateState {
  return {
    channel: 'release',
    offered: OFFER,
    chosen: false,
    checking: false,
    checkedAt: 1_800_000_000_000,
    problem: null,
    ...over
  };
}

/** A main that answers `first`, and whatever a check or a choice is told to. */
function host(first: UpdateState | null) {
  let push: (state: UpdateState) => void = () => undefined;
  const bridge = {
    getUpdate: vi.fn(async () => first),
    checkForUpdate: vi.fn(async (): Promise<UpdateState | null> => first),
    chooseUpdate: vi.fn(async (use: boolean) => stateOf({ chosen: use })),
    restartForUpdate: vi.fn(async () => true),
    onUpdate: vi.fn((handler: (state: UpdateState) => void) => {
      push = handler;
      return () => undefined;
    }),
    getConfig: vi.fn(async () => ({ config: DEFAULT_CONFIG, path: '', error: null, loadedAt: 1 })),
    onConfig: vi.fn(() => () => undefined),
    settingsSnapshot: vi.fn(async () => ({ global: { updates: DEFAULT_CONFIG.updates } })),
    saveGlobal: vi.fn(async () => null)
  };
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { activeElement: null, body: {} });
  vi.stubGlobal('window', {
    mudengine: bridge,
    requestAnimationFrame: vi.fn(),
    cancelAnimationFrame: vi.fn()
  });
  return { bridge, push: (state: UpdateState) => act(() => push(state)) };
}

const probe = mount();
afterEach(() => {
  probe.unmount();
  vi.unstubAllGlobals();
});

/** The window's update pieces under one centre, settled on main's first answer. */
async function shown(logo = true): Promise<void> {
  probe.render(
    createElement(
      UpdateCenter,
      null,
      createElement(AppMark, { shown: logo }),
      createElement(UpdateCheck)
    )
  );
  await act(async () => undefined);
}

const drawn = (attribute: string, value?: string): ReactTestInstance[] =>
  probe
    .root()
    .findAll(
      (node) =>
        typeof node.type === 'string' &&
        node.props[attribute] !== undefined &&
        (value === undefined || node.props[attribute] === value)
    );
const pill = (): ReactTestInstance => drawn('data-update-pill')[0]!;
/** The client's mark as a button, which is what a press on the pill lands on. */
const mark = (): ReactTestInstance => drawn('data-update-mark')[0]!;
const action = (name: string): ReactTestInstance[] => drawn('data-update-action', name);
const press = (node: ReactTestInstance): Promise<void> => act(async () => node.props.onClick());

describe('the client updating itself, in the window', () => {
  it('draws nothing on a host that does not update itself', async () => {
    const { bridge } = host(null);
    await shown();
    // The answer is in, so what follows is what null draws.
    expect(bridge.getUpdate).toHaveResolvedWith(null);
    expect(drawn('data-update-pill')).toEqual([]);
    expect(drawn('data-update-check')).toEqual([]);
    expect(drawn('data-update-panel')).toEqual([]);
    // The mark is still drawn, as a picture with nothing to press.
    expect(drawn('role', 'img')).toHaveLength(1);
    expect(drawn('data-update-mark')).toEqual([]);
  });

  it('opens the panel from the mark without asking the channel, on nothing newer too', async () => {
    const { bridge } = host(stateOf({ offered: null }));
    await shown();
    expect(mark().type).toBe('button');
    await press(mark());
    expect(drawn('data-update-panel', 'none')).toHaveLength(1);
    expect(bridge.checkForUpdate).not.toHaveBeenCalled();
  });

  it('draws the pill only while a build is offered', async () => {
    const { push } = host(stateOf({ offered: null }));
    await shown();
    // The settings button is drawn, so the host updates itself and only the offer is missing.
    expect(drawn('data-update-check')).toHaveLength(1);
    expect(drawn('data-update-pill')).toEqual([]);
    push(stateOf());
    expect(pill().props['data-update-pill']).toBe('available');
    // It lies over the mark, inside the one button, and the button is named for it.
    expect(mark().findAllByProps({ 'data-update-pill': 'available' })).toHaveLength(1);
    expect(drawn('data-update-mark')).toHaveLength(1);
    expect(mark().props['aria-label']).toBe(t('update.available'));
  });

  it('draws the mark with the logo turned off only while a build is offered', async () => {
    const { push } = host(stateOf({ offered: null }));
    await shown(false);
    // The settings button is drawn, so the first answer is in and the mark is left out by choice.
    expect(drawn('data-update-check')).toHaveLength(1);
    expect(drawn('data-update-mark')).toEqual([]);
    push(stateOf());
    expect(mark().findAllByProps({ 'data-update-pill': 'available' })).toHaveLength(1);
  });

  it('draws no mark with the logo turned off on a host that does not update itself', async () => {
    const { bridge } = host(null);
    await shown(false);
    expect(bridge.getUpdate).toHaveResolvedWith(null);
    expect(drawn('role', 'img')).toEqual([]);
    // Turned back on, the same host draws it, so the switch is what left it out.
    await shown(true);
    expect(drawn('role', 'img')).toHaveLength(1);
  });

  it('keeps a push that landed before the first answer', async () => {
    let answer: (state: UpdateState | null) => void = () => undefined;
    const { bridge, push } = host(null);
    bridge.getUpdate.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await shown();
    push(stateOf());
    await act(async () => answer(stateOf({ offered: null })));
    expect(drawn('data-update-pill')).toHaveLength(1);
  });

  it('pulses until its panel is opened, and the panel shows what changed', async () => {
    host(stateOf());
    await shown();
    expect(pill().props['data-pulse']).toBe('true');
    expect(drawn('data-update-panel')).toEqual([]);
    await press(mark());
    expect(drawn('data-update-panel', 'available')).toHaveLength(1);
    expect(pill().props['data-pulse']).toBeUndefined();
    const notes = drawn('data-update-note');
    expect(notes.map((note) => note.findByType('h4').props.children)).toEqual([
      'Quests',
      'Palette'
    ]);
    expect(notes[0]!.findAllByType('p').map((p) => p.props.children)).toEqual(
      OFFER.notes[0]!.paragraphs
    );
  });

  it("lists a commit's lines under New, Fixed and the rest, and none of its body", async () => {
    const line = (title: string, kind: 'new' | 'fixed' | 'changed') => ({
      commit: OFFER.commit,
      title,
      paragraphs: [],
      kind
    });
    const notes = [
      line('Platinum keys stay on the floor.', 'fixed'),
      line('Lay the pill over the logo', 'changed'),
      line('The logo opens the update panel.', 'new'),
      line('Popups stay inside the window.', 'fixed')
    ];
    host(stateOf({ offered: { ...OFFER, notes } }));
    await shown();
    await press(mark());
    const groups = drawn('data-update-group');
    // Their order is the kinds', whatever order the commits came in.
    expect(groups.map((group) => group.props['data-update-group'])).toEqual([
      'new',
      'fixed',
      'changed'
    ]);
    expect(groups[1]!.findAllByType('li').map((li) => li.props.children)).toEqual([
      'Platinum keys stay on the floor.',
      'Popups stay inside the window.'
    ]);
    expect(drawn('data-update-note')).toEqual([]);
    // The line under the title counts them, and its tooltip keeps the commit and channel.
    const summary = drawn('data-update-summary')[0]!;
    expect(summary.props.children).toContain(OFFER.version);
    expect(summary.props.title).toContain(OFFER.commit.slice(0, 8));
  });

  it('chooses the build for the next start, and offers to keep the running one after', async () => {
    const { bridge } = host(stateOf());
    await shown();
    await press(mark());
    await press(action('use')[0]!);
    expect(bridge.chooseUpdate).toHaveBeenCalledWith(true);
    // The panel has redrawn on the answer: the chosen sentence is up and the filled button is gone.
    expect(drawn('data-update-chosen')).toHaveLength(1);
    expect(action('use')).toEqual([]);
    expect(pill().props['data-update-pill']).toBe('chosen');
    expect(pill().props['data-pulse']).toBeUndefined();
    await press(action('keep')[0]!);
    expect(bridge.chooseUpdate).toHaveBeenLastCalledWith(false);
    expect(drawn('data-update-panel')).toEqual([]);
  });

  it('restarts onto the chosen build on the second press, after saying what it costs', async () => {
    const { bridge } = host(stateOf({ chosen: true }));
    await shown();
    await press(mark());
    expect(drawn('data-update-restart-warning')).toEqual([]);
    await press(action('restart')[0]!);
    // The first press only says that every character hangs up.
    expect(drawn('data-update-restart-warning')).toHaveLength(1);
    expect(bridge.restartForUpdate).not.toHaveBeenCalled();
    await press(action('restart')[0]!);
    expect(bridge.restartForUpdate).toHaveBeenCalledTimes(1);
  });

  it('offers no restart until a build is chosen', async () => {
    host(stateOf());
    await shown();
    await press(mark());
    // The panel is up with its other buttons, so the missing one is its choice.
    expect(action('use')).toHaveLength(1);
    expect(action('restart')).toEqual([]);
  });

  it('asks the channel again from inside the panel, which stays up', async () => {
    const { bridge } = host(stateOf());
    await shown();
    await press(mark());
    await press(action('check')[0]!);
    expect(bridge.checkForUpdate).toHaveBeenCalledTimes(1);
    expect(drawn('data-update-panel', 'available')).toHaveLength(1);
  });

  it('links to the installers and offers no build when one needs a new installer', async () => {
    host(stateOf({ offered: { ...OFFER, needsInstaller: true } }));
    await shown();
    expect(pill().props['data-update-pill']).toBe('installer');
    await press(mark());
    const link = drawn('data-update-installer')[0]!;
    expect(link.props).toMatchObject({
      href: INSTALLERS_PAGE,
      target: '_blank',
      rel: 'noreferrer'
    });
    // The panel and its Close are drawn, so the missing button is the panel's choice.
    expect(action('close')).toHaveLength(1);
    expect(action('use')).toEqual([]);
  });

  it('saves Always Update through the global draft', async () => {
    const { bridge } = host(stateOf());
    await shown();
    await press(mark());
    const check = drawn('type', 'checkbox')[0]!;
    await act(async () => check.props.onChange({ target: { checked: true } }));
    expect(bridge.saveGlobal).toHaveBeenCalledWith({
      updates: { ...DEFAULT_CONFIG.updates, always: true }
    });
  });

  it('opens the panel from the settings page without Always Update, on nothing newer too', async () => {
    const { bridge } = host(stateOf({ offered: null }));
    await shown();
    await press(drawn('data-update-check')[0]!);
    expect(bridge.checkForUpdate).toHaveBeenCalledOnce();
    expect(drawn('data-update-panel', 'none')).toHaveLength(1);
    expect(drawn('type', 'checkbox')).toEqual([]);
    await press(action('close')[0]!);
    expect(drawn('data-update-panel')).toEqual([]);
  });
});
