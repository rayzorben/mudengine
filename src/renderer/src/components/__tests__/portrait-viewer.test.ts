import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_CHARACTER } from '@shared/character';
import PortraitHead from '../game/PortraitHead';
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
        portrait: { picture: DRAWN, loop: null, status: { kind: 'drawn' } },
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
        portrait: { picture: null, loop: null, status: { kind: 'waiting' } },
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
        loop: null,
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
        picture,
        loop: null,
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
            portrait: async () => ({
              picture: null,
              loop: null,
              status: { kind: 'waiting' as const }
            }),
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
