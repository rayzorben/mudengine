import { describe, expect, it } from 'vitest';
import { OffEcho } from '../OffEcho';

describe('OffEcho', () => {
  it('keeps the command an Off answers when it names one', () => {
    const echo = new OffEcho();
    echo.heard('mihe');
    expect(echo.off('aa rat')).toBe('aa rat');
  });

  it('reads an unnamed Off as the command the prompt before it cleared', () => {
    const echo = new OffEcho();
    echo.heard('smash thin eradicator');
    echo.heard('mihe');
    echo.heard('mihe');
    echo.heard(null);
    expect(echo.off(null)).toBe('mihe');
  });

  it('crosses only the one prompt', () => {
    const echo = new OffEcho();
    echo.heard('mihe');
    echo.heard(null);
    echo.heard(null);
    expect(echo.off(null)).toBeNull();
  });

  it('leaves the Off behind a kill unnamed, until another command is echoed', () => {
    const echo = new OffEcho();
    echo.heard('mihe');
    echo.killed();
    echo.heard(null);
    expect(echo.off(null)).toBeNull();
    echo.killed();
    echo.heard('mahe');
    echo.heard(null);
    expect(echo.off(null)).toBe('mahe');
  });

  it('forgets everything on a new session', () => {
    const echo = new OffEcho();
    echo.heard('mihe');
    echo.heard(null);
    echo.forget();
    expect(echo.off(null)).toBeNull();
  });
});
