import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_CHARACTER } from '@shared/character';
import { NO_PORTRAIT, type PortraitAction, type PortraitLiving } from '@shared/portrait';
import PortraitHead from '../game/PortraitHead';
import PortraitLoop from '../game/PortraitLoop';
import PortraitViewer from '../game/PortraitViewer';
import PortraitLightbox from '../PortraitLightbox';
import SelfHero from '../SelfHero';
import { mount } from '../../hooks/__tests__/mount';
import { t } from '../../lib/i18n';

const probe = mount();
afterEach(() => {
  probe.unmount();
  vi.unstubAllGlobals();
});

const DRAWN = 'data:image/webp;base64,UklGRg==';

/* Todo 20261019-0931-01: the drawn portrait opens whole; nothing else does. */
describe('the portrait in the character panel', () => {
  it('opens the drawn portrait from the small square', () => {
    const onOpen = vi.fn();
    probe.render(
      createElement(PortraitHead, {
        character: EMPTY_CHARACTER,
        art: null,
        portrait: { ...NO_PORTRAIT, picture: DRAWN, status: { kind: 'drawn' } },
        onOpen
      })
    );
    const square = probe.root().find((node) => node.props['data-drawn'] === 'true');
    act(() => square.props.onClick());
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('offers nothing to open before a portrait is drawn', () => {
    probe.render(
      createElement(PortraitHead, {
        character: EMPTY_CHARACTER,
        art: null,
        portrait: { ...NO_PORTRAIT, status: { kind: 'waiting' } },
        onOpen: vi.fn()
      })
    );
    expect(probe.root().findAll((node) => node.props['data-drawn'] === 'true')).toEqual([]);
  });

  it('saves through main, and keeps its Esc from the game view', async () => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { requestAnimationFrame: vi.fn() }));
    const savePortrait = vi.fn(async () => ({ kind: 'dismissed' as const }));
    const onClose = vi.fn();
    probe.render(
      createElement(PortraitViewer, {
        src: DRAWN,
        living: NO_PORTRAIT,
        name: 'Probe',
        api: { copyImage: vi.fn(async () => true), savePortrait },
        session: 'probe',
        onClose
      })
    );
    const save = probe
      .root()
      .find(
        (node) =>
          node.type === 'button' && node.props['aria-label'] === t('game.sheet.portraitSave')
      );
    await act(async () => save.props.onClick());
    expect(savePortrait).toHaveBeenCalledWith('probe');
    const stopPropagation = vi.fn();
    const dialog = probe.root().find((node) => node.props.role === 'dialog');
    // + zooms, and stays the viewer's rather than reaching the game view.
    const zoomKey = vi.fn();
    act(() =>
      dialog.props.onKeyDown({ key: '+', preventDefault: vi.fn(), stopPropagation: zoomKey })
    );
    expect(zoomKey).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    act(() => dialog.props.onKeyDown({ key: 'Escape', preventDefault: vi.fn(), stopPropagation }));
    expect(stopPropagation).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

/* Outside the game view: the Self card's picture, and the viewer over the window. */
describe('the portrait outside the game view', () => {
  const hero = (picture: string | null, onView: () => void) =>
    createElement(SelfHero, {
      progress: EMPTY_CHARACTER.progress,
      race: null,
      className: null,
      title: 'Probe',
      portrait: {
        ...NO_PORTRAIT,
        picture,
        status: picture === null ? { kind: 'waiting' } : { kind: 'drawn' }
      },
      onView
    });

  it("opens the drawn portrait from the Self card's picture", () => {
    const onView = vi.fn();
    probe.render(hero(DRAWN, onView));
    const square = probe.root().find((node) => node.props['data-picture'] === 'drawn');
    act(() => square.props.onClick());
    expect(onView).toHaveBeenCalledOnce();
  });

  it('offers nothing to open before a portrait is drawn', () => {
    probe.render(hero(null, vi.fn()));
    expect(probe.root().findAllByType('button')).toEqual([]);
  });

  it('says why when there is no drawing yet, and Esc puts it away', async () => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { requestAnimationFrame: vi.fn() }));
    const onClose = vi.fn();
    await act(async () => {
      probe.render(
        createElement(PortraitLightbox, {
          api: {
            portrait: async () => ({ ...NO_PORTRAIT, status: { kind: 'waiting' as const } }),
            onPortrait: () => () => undefined,
            copyImage: vi.fn(async () => true),
            savePortrait: vi.fn(async () => ({ kind: 'dismissed' as const }))
          },
          session: 'probe',
          name: 'Probe',
          onClose
        })
      );
    });
    const said = probe
      .root()
      .findAllByType('p')
      .map((node) => node.props.children);
    expect(said).toEqual([t('game.sheet.portraitWaiting')]);
    const dialog = probe.root().find((node) => node.props.role === 'dialog');
    act(() =>
      dialog.props.onKeyDown({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() })
    );
    expect(onClose).toHaveBeenCalledOnce();
  });
});

/* Todo 20261212-0111-01: the character's own swing or cast plays its clip once over the loop. */
describe("a living portrait's clips", () => {
  const LOOP = 'data:video/mp4;base64,bG9vcA==';
  const ATTACK = 'data:video/mp4;base64,YXR0YWNr';
  const living = (
    action: PortraitAction | null,
    more: Partial<PortraitLiving> & { loop?: string } = {}
  ) => {
    const { loop = LOOP, ...clips } = more;
    return createElement(PortraitLoop, {
      loop,
      living: { loop, attack: ATTACK, cast: null, action, ...clips },
      poster: DRAWN
    });
  };
  const clips = (): string[] =>
    probe
      .root()
      .findAllByType('video')
      .filter((video) => video.props['data-clip'] !== undefined)
      .map((video) => video.props.src as string);

  it('plays the clip of a new action once, then the loop again', () => {
    probe.render(living(null));
    expect(clips()).toEqual([]);
    probe.render(living({ kind: 'attack', n: 1 }));
    expect(clips()).toEqual([ATTACK]);
    const clip = probe.root().find((node) => node.props['data-clip'] !== undefined);
    act(() => clip.props.onEnded());
    expect(clips()).toEqual([]);
  });

  it('plays nothing for an action told before it was shown', () => {
    probe.render(living({ kind: 'attack', n: 4 }));
    expect(clips()).toEqual([]);
  });

  it('lets an action go while a clip plays', () => {
    const cast = { cast: 'data:video/mp4;base64,Y2FzdA==' };
    probe.render(living(null, cast));
    probe.render(living({ kind: 'attack', n: 1 }, cast));
    probe.render(living({ kind: 'cast', n: 2 }, cast));
    expect(clips()).toEqual([ATTACK]);
    const clip = probe.root().find((node) => node.props['data-clip'] !== undefined);
    act(() => clip.props.onEnded());
    expect(clips()).toEqual([]);
  });

  it('keeps the loop for an action without its clip', () => {
    probe.render(living(null));
    probe.render(living({ kind: 'cast', n: 1 }));
    expect(clips()).toEqual([]);
  });

  it("drops a clip when another portrait's loop comes", () => {
    probe.render(living(null));
    probe.render(living({ kind: 'attack', n: 1 }));
    probe.render(living({ kind: 'attack', n: 1 }, { loop: 'data:video/mp4;base64,bmV3' }));
    expect(clips()).toEqual([]);
  });
});
