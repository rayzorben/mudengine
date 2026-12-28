/**
 * One player's grant as a character's file spells it, under
 * `automation.remotes.players`: the Player flyout's write
 * (`SettingsEditor.setRemoteGrant`) and Import From MegaMUD's.
 *
 * A remote goes on exactly one list. A name on both would be a
 * contradiction the reader would have to know the precedence rule to resolve,
 * so one in both is dropped from `allow`: `deny` wins.
 *
 * An emptied grant is removed, so the map in the user's own file lists
 * people with permissions and nobody else.
 */
import { isMap, type Document } from 'yaml';

import { writtenPeerGrant } from '../../shared/peerGrant';
import { grantIsEmpty, type RemoteGrant } from '../../shared/remotes';

const PLAYERS = ['automation', 'remotes', 'players'] as const;

export function writeGrant(document: Document, name: string, grant: RemoteGrant): void {
  // Lower-cased, once, the way `normalizeConfig` and `PlayerRegistry` key a
  // name: `Soul` clicked from a `who` listing and `soul` typed in a telepath
  // are one person, and two keys would be one grant that works and one that
  // silently does not.
  const key = name.trim().toLowerCase();
  const deny = [...new Set(grant.deny)];
  const allow = [...new Set(grant.allow)].filter((remote) => !deny.includes(remote));
  const { allowAll, autoInvite, share, receive } = grant;
  const keys = [...new Set(grant.keys)];

  if (grantIsEmpty({ allow, deny, allowAll, autoInvite, share, receive, keys })) {
    document.deleteIn([...PLAYERS, key]);
    /*
     * And the map itself once the last name comes off it, so a file that
     * has been cleared reads as one with no per-player permissions rather
     * than one with an empty `players: {}` somebody has to interpret.
     */
    const players = document.getIn(PLAYERS, true);
    if (isMap(players) && players.items.length === 0) document.deleteIn(PLAYERS);
    return;
  }
  // `allowAll` only while on: absent reads as off, and a key per grant saying so is noise.
  // Sharing only where it says something, for the same reason.
  const written = {
    allow,
    deny,
    autoInvite,
    ...(allowAll ? { allowAll } : {}),
    ...writtenPeerGrant({ share, receive, keys })
  };
  document.setIn([...PLAYERS, key], document.createNode(written));
  /*
   * Block style, explicitly, because the map this writes into is usually
   * the empty `players: {}` a profile save wrote, and `{}` is a *flow*
   * collection, which every node set inside it then inherits. The result
   * was one line of `players: { soul: { allow: [ health ], deny: [] } }`
   * in a file where every other list is a block. It is the user's file
   * and it is read by people.
   */
  const players = document.getIn(PLAYERS, true);
  if (isMap(players)) players.flow = false;
}
