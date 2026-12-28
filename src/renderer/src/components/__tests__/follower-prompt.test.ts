import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import FollowerPrompt from '../FollowerPrompt';
import { mount } from '../../hooks/__tests__/mount';
import { createFollowerQuestions } from '../../lib/followerAsk';
import { t } from '../../lib/i18n';
import type { SessionId } from '@shared/ipc';

const SOUL = 'soul' as SessionId;
const view = mount();

/** A control in a dialog, as far as the caret is concerned. */
class Control {
  isConnected = true;
  readonly focus = vi.fn();
  closest(): Control {
    return this;
  }
}

beforeEach(() => {
  vi.stubGlobal('window', {
    requestAnimationFrame: (run: () => void) => (run(), 0),
    cancelAnimationFrame: vi.fn()
  });
  vi.stubGlobal('HTMLElement', Control);
  vi.stubGlobal('document', { activeElement: null });
});
afterEach(() => {
  view.unmount();
  vi.unstubAllGlobals();
});

/** The dialog drawn, with one question open; the answer comes back as `answered`. */
function asking() {
  const questions = createFollowerQuestions();
  const returnFocus = vi.fn();
  view.render(
    createElement(FollowerPrompt, {
      questions,
      profiles: [{ id: SOUL, name: 'Soul' }],
      returnFocus
    })
  );
  const dialogs = () => view.root().findAllByProps({ role: 'dialog' });
  expect(dialogs()).toHaveLength(0);
  let answered: Promise<boolean> = Promise.resolve(false);
  act(() => {
    answered = questions.ask({ session: SOUL, leader: 'Rayzor' });
  });
  expect(dialogs()).toHaveLength(1);
  return { answered, dialogs, returnFocus };
}

describe('the follower question', () => {
  it('names the character and the leader, and goes when told to', async () => {
    const { answered, dialogs, returnFocus } = asking();
    expect(view.root().findByType('h2').props['children']).toBe(
      t('movement.followerTitle', { name: 'Soul', leader: 'Rayzor' })
    );
    const go = view.root().findAllByType('button')[1];
    act(() => go?.props['onClick']());
    expect(await answered).toBe(true);
    expect(dialogs()).toHaveLength(0);
    expect(returnFocus).toHaveBeenCalledOnce();
  });

  it('hands the caret back to the dialog it was drawn over, while that is up', () => {
    const walk = new Control();
    vi.stubGlobal('document', { activeElement: walk });
    const { returnFocus } = asking();
    act(() => view.root().findAllByType('button')[0]?.props['onClick']());
    expect(walk.focus).toHaveBeenCalledOnce();
    expect(returnFocus).not.toHaveBeenCalled();
  });

  it('hands it to the console when that dialog has closed', () => {
    const walk = new Control();
    vi.stubGlobal('document', { activeElement: walk });
    const { returnFocus } = asking();
    walk.isConnected = false;
    act(() => view.root().findAllByType('button')[0]?.props['onClick']());
    expect(walk.focus).not.toHaveBeenCalled();
    expect(returnFocus).toHaveBeenCalledOnce();
  });

  it('reads Escape as staying with the party', async () => {
    const { answered, dialogs } = asking();
    act(() => dialogs()[0]?.props['onKeyDown']({ key: 'Escape', preventDefault: vi.fn() }));
    expect(await answered).toBe(false);
    expect(dialogs()).toHaveLength(0);
  });
});
