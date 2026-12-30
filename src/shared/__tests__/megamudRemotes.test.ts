import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG, type RemotesConfig } from '../config';
import { grantedPlayer, megamudGrants, partGrants, type MegamudPlayer } from '../megamudRemotes';
import { isActionable, MOST_PLAYER_GRANTS, NO_GRANT, type RemoteGrant } from '../remotes';

const REMOTES = DEFAULT_CONFIG.automation.remotes;
const player = (name: string, remotes: number, options = 0): MegamudPlayer => ({
  name,
  remotes,
  options
});
const grantsOf = (
  players: readonly MegamudPlayer[],
  now: RemotesConfig = REMOTES
): Record<string, RemoteGrant> =>
  Object.fromEntries(partGrants(megamudGrants(players, now).writes).grants);

describe('MegaMUD’s Allowed Remote Control as Player Permissions', () => {
  it.each([
    [0x1, ['version']],
    [0x2, ['exp', 'level']],
    [0x4, ['health', 'status', 'lives']],
    [0x10, ['where', 'path', 'who', 'what']],
    [0x20, ['wealth', 'enc', 'have']],
    [0x40, ['invite']],
    [0x100, ['stop', 'rego', 'goto', 'loop']],
    [0x200, ['do', 'get-all', 'drop-all', 'equip-all', 'deposit-all', 'party']],
    [0x400, ['hangup']],
    [0x800, ['attack-last', 'auto-all', 'auto-combat', 'auto-sneak', 'settings', 'reset']]
  ])('box %i allows its commands by name', (bit, allow) => {
    expect(grantsOf([player('Soul', bit)])).toEqual({ soul: { ...NO_GRANT, allow } });
  });

  it('allows only what this client answers, never Allow all, for a player with every box', () => {
    const { soul } = grantsOf([player('Soul', 0x3f77)]);
    expect(soul!.allowAll).toBe(false);
    expect(soul!.allow.every(isActionable)).toBe(true);
    expect(soul!.allow).not.toContain('relog');
    expect(soul!.allow).not.toContain('kill');
  });

  it('leaves out a player with nothing ticked, or only what this client does not have', () => {
    expect(megamudGrants([player('Soul', 0), player('Rend', 0x3000)], REMOTES).writes).toEqual([]);
  });

  it('reads the two party boxes as Invite When Seen and @join, with Auto-Join for the second', () => {
    expect(megamudGrants([player('Soul', 0, 0x10)], REMOTES).writes).toEqual([
      [['remotes', 'players', 'soul'], { ...NO_GRANT, autoInvite: true }]
    ]);
    expect(megamudGrants([player('Soul', 0, 0x20)], REMOTES).writes).toEqual([
      [['remotes', 'players', 'soul'], { ...NO_GRANT, allow: ['join'] }],
      [['remotes', 'autoJoin'], true]
    ]);
  });

  it('does not turn Auto-Join on for a player whose @join is denied here', () => {
    const denied: RemotesConfig = {
      ...REMOTES,
      players: { soul: { ...NO_GRANT, deny: ['join'] } }
    };
    expect(megamudGrants([player('Soul', 0x1, 0x20)], denied).writes).toEqual([
      [['remotes', 'players', 'soul'], { ...NO_GRANT, allow: ['version'], deny: ['join'] }]
    ]);
  });

  it('adds to what is allowed here and takes nothing away; a deny here still wins', () => {
    const now: RemotesConfig = {
      ...REMOTES,
      players: {
        soul: { ...NO_GRANT, allow: ['do', 'health'], deny: ['status'], share: 'state' },
        rend: { ...NO_GRANT, allowAll: true }
      }
    };
    expect(grantsOf([player('Soul', 0x4), player('Rend', 0x4)], now)).toEqual({
      soul: {
        ...NO_GRANT,
        allow: ['do', 'health', 'lives'],
        deny: ['status'],
        share: 'state'
      },
      rend: { ...NO_GRANT, allowAll: true }
    });
  });

  it('takes a player from the last list naming them, and nobody without a player’s name', () => {
    expect(
      grantsOf([player('Soul', 0x200), player('', 0x1), player('a.b', 0x1), player('SOUL', 0x1)])
    ).toEqual({ soul: { ...NO_GRANT, allow: ['version'] } });
    // Emptied in the later list: MegaMUD plays by that one.
    expect(grantsOf([player('Soul', 0x200), player('Soul', 0)])).toEqual({});
  });

  it('stops at the most players a character keeps, and counts the rest', () => {
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    const many = Array.from({ length: MOST_PLAYER_GRANTS + 3 }, (_, at) =>
      player(`x${letters[Math.floor(at / 26)]}${letters[at % 26]}`, 0x1)
    );
    const { writes, left } = megamudGrants(many, REMOTES);
    expect(writes).toHaveLength(MOST_PLAYER_GRANTS);
    expect(left).toBe(3);
  });

  it('parts a player’s grant from a setting by its path', () => {
    expect(grantedPlayer('remotes.players.soul')).toBe('soul');
    expect(grantedPlayer('remotes.players')).toBeNull();
    expect(grantedPlayer('remotes.autoJoin')).toBeNull();
  });
});
