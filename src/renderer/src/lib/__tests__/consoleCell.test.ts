import { afterEach, describe, expect, it, vi } from 'vitest';

import { remeasureCell } from '../consoleCell';
import { whenFontArrives } from '../fonts';

/* The user, 2026-12-04: rows of black under the console's last line until Find was opened. */
describe('the cell is measured again once the face has loaded', () => {
  /** A terminal that records each family it is given, as xterm acts on each change. */
  const terminal = (family: string | undefined) => {
    const given: string[] = [];
    const options = {
      get fontFamily() {
        return family;
      },
      set fontFamily(next: string | undefined) {
        if (next !== undefined && next !== family) given.push(next);
        family = next;
      }
    };
    const clearTextureAtlas = vi.fn();
    return { term: { options, clearTextureAtlas }, given, clearTextureAtlas };
  };

  it('sets the family away and back, so xterm measures on the face now loaded', () => {
    const { term, given, clearTextureAtlas } = terminal("'Lucida', monospace");
    remeasureCell(term);
    expect(given).toEqual(['monospace', "'Lucida', monospace"]);
    expect(clearTextureAtlas).toHaveBeenCalledOnce();
  });

  it('moves a console already on the generic family too', () => {
    const { term, given } = terminal('monospace');
    remeasureCell(term);
    expect(given).toEqual(['serif', 'monospace']);
  });
});

describe('waiting for the console face', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** `document.fonts` with a face that is in or still loading; `arrive` and `fail` settle the load. */
  const fonts = (loaded: boolean) => {
    let arrive = (): void => {};
    let fail = (_error: Error): void => {};
    const load = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          arrive = resolve;
          fail = reject;
        })
    );
    const check = vi.fn(() => loaded);
    vi.stubGlobal('document', { fonts: { check, load } });
    return { load, check, arrive: () => arrive(), fail: (error: Error) => fail(error) };
  };

  it('does not call back when the face had already loaded', () => {
    const { load, check } = fonts(true);
    const then = vi.fn();
    whenFontArrives("'Lucida', monospace", 16, then);
    expect(check).toHaveBeenCalledWith("16px 'Lucida', monospace");
    expect(load).not.toHaveBeenCalled();
    expect(then).not.toHaveBeenCalled();
  });

  it('calls back when a face that was loading arrives', async () => {
    const { load, arrive } = fonts(false);
    const then = vi.fn();
    whenFontArrives("'Lucida', monospace", 16, then);
    expect(load).toHaveBeenCalledWith("16px 'Lucida', monospace");
    expect(then).not.toHaveBeenCalled();
    arrive();
    await vi.waitFor(() => expect(then).toHaveBeenCalledOnce());
  });

  it('does not call back once cancelled', async () => {
    const { arrive } = fonts(false);
    const cancelled = vi.fn();
    const kept = vi.fn();
    whenFontArrives("'Lucida', monospace", 16, cancelled)();
    arrive();
    // The positive control: a second wait on a face that arrives after it.
    const second = fonts(false);
    whenFontArrives("'Lucida', monospace", 16, kept);
    second.arrive();
    await vi.waitFor(() => expect(kept).toHaveBeenCalledOnce());
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('reports a face that did not load and keeps the fallback', async () => {
    const { fail } = fonts(false);
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {});
    const then = vi.fn();
    whenFontArrives("'Lucida', monospace", 16, then);
    fail(new Error('404'));
    await vi.waitFor(() => expect(reported).toHaveBeenCalledOnce());
    expect(then).not.toHaveBeenCalled();
    reported.mockRestore();
  });
});
