/**
 * What MegaMUD lets each player ask for with `@` commands (its Player Details
 * page), read as this client's Player Permissions
 * (`automation.remotes.players`).
 *
 * Which commands a box allows is `megamud.exe` 2.1's own test in front of each
 * one, which its help (`idh_dlg_plyrinfo.htm`) words the same. Only commands
 * this client answers or acts on are granted, by name: MegaMUD's *All* ticks
 * its own boxes and is not this client's *Allow all*, which covers more.
 * Sysop Commands and Divert Conversations have nothing here, and `@relog`,
 * which Hangup/Disconnect also allows, is granted only by hand. Pure: main
 * reads the file (`main/config/MegamudPlayers.ts`).
 */
import type { RemotesConfig } from './config';
import type { LayerWrite } from './extensions';
import { playerKey } from './players';
import {
  coveredByAll,
  grantFor,
  grantIsEmpty,
  isActionable,
  MOST_PLAYER_GRANTS,
  type RemoteGrant,
  type RemoteName
} from './remotes';

/** One player in MegaMUD's list: the name, the option boxes and the remote control boxes. */
export interface MegamudPlayer {
  name: string;
  options: number;
  remotes: number;
}

/** *Invite to party if seen* and *Join party if invited*, among the options. */
const INVITE_IF_SEEN = 0x10;
const JOIN_IF_INVITED = 0x20;

/** The Allowed Remote Control boxes, in the page's order, and the commands behind each. */
const BOXES: readonly (readonly [bit: number, remotes: readonly RemoteName[]])[] = [
  [0x1, ['version']],
  [0x2, ['exp', 'level']],
  [0x4, ['health', 'status', 'lives']],
  [0x10, ['where', 'path', 'who', 'what', 'seen']],
  [0x20, ['wealth', 'enc', 'have']],
  [0x40, ['invite']],
  [0x100, ['stop', 'rego', 'goto', 'loop', 'looponce', 'roam']],
  [0x200, ['do', 'get-all', 'drop-all', 'equip-all', 'deposit-all', 'party']],
  [0x400, ['hangup']],
  [
    0x800,
    [
      'attack-last',
      'auto-all',
      'auto-combat',
      'auto-nuke',
      'auto-heal',
      'auto-bless',
      'auto-light',
      'auto-cash',
      'auto-get',
      'auto-sneak',
      'auto-hide',
      'auto-search',
      'settings',
      'reset'
    ]
  ]
];

/** Letters, as the realm's names are: anything else is not somebody who can be granted. */
const PLAYER_NAME = /^[a-z][a-z'-]*$/i;

const PLAYERS = ['remotes', 'players'] as const;

function remotesOf(player: MegamudPlayer): RemoteName[] {
  const ticked = BOXES.flatMap(([bit, remotes]) => ((player.remotes & bit) === 0 ? [] : remotes));
  const joins = (player.options & JOIN_IF_INVITED) === 0 ? [] : (['join'] as const);
  return [...ticked, ...joins].filter(isActionable);
}

/** A player's grant here with MegaMUD's added: nothing is taken away, and a deny here still wins. */
function withMegamud(grant: RemoteGrant, player: MegamudPlayer): RemoteGrant {
  const added = remotesOf(player).filter(
    (name) =>
      !grant.allow.includes(name) && !grant.deny.includes(name) && !coveredByAll(grant, name)
  );
  return {
    ...grant,
    allow: [...grant.allow, ...added],
    autoInvite: grant.autoInvite || (player.options & INVITE_IF_SEEN) !== 0
  };
}

/** What a player list gives a character, and how many players there was no room left for. */
export interface MegamudGrants {
  writes: LayerWrite[];
  left: number;
}

/**
 * One write a player MegaMUD allowed something, by name, and Auto-Join where
 * it joins anybody: MegaMUD joins on the invitation. `players` is in
 * MegaMUD's order, a later one replacing the same player before it.
 */
export function megamudGrants(
  players: readonly MegamudPlayer[],
  now: RemotesConfig
): MegamudGrants {
  const named = new Map<string, MegamudPlayer>();
  for (const player of players)
    if (PLAYER_NAME.test(player.name)) named.set(playerKey(player.name), player);
  const allowed = [...named]
    .filter(([, player]) => remotesOf(player).length > 0 || (player.options & INVITE_IF_SEEN) !== 0)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  let room = MOST_PLAYER_GRANTS - Object.keys(now.players).length;
  const writes: LayerWrite[] = [];
  let left = 0;
  let joins = false;
  for (const [key, player] of allowed) {
    const grant = withMegamud(grantFor(now, key), player);
    if (grantIsEmpty(grant)) continue;
    if (!Object.hasOwn(now.players, key)) {
      if (room <= 0) {
        left += 1;
        continue;
      }
      room -= 1;
    }
    writes.push([[...PLAYERS, key], grant]);
    joins ||= (player.options & JOIN_IF_INVITED) !== 0 && !grant.deny.includes('join');
  }
  if (joins) writes.push([['remotes', 'autoJoin'], true]);
  return { writes, left };
}

/** The player a setting's dotted path is the grant of, or null for any other setting. */
export function grantedPlayer(path: string): string | null {
  const head = `${PLAYERS.join('.')}.`;
  return path.startsWith(head) ? path.slice(head.length) : null;
}

/** Writes parted into the settings and the players' grants, which are written differently. */
export function partGrants(writes: readonly LayerWrite[]): {
  settings: LayerWrite[];
  grants: [name: string, grant: RemoteGrant][];
} {
  const settings: LayerWrite[] = [];
  const grants: [string, RemoteGrant][] = [];
  for (const write of writes) {
    const name = grantedPlayer(write[0].join('.'));
    if (name === null) settings.push(write);
    else grants.push([name, write[1] as RemoteGrant]);
  }
  return { settings, grants };
}
