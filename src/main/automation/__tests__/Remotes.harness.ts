/**
 * Helpers for the Remotes tests.
 */
import { beforeEach, vi } from 'vitest';
import { CommandQueue } from '../CommandQueue';
import { Remotes } from '../Remotes';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { AutomationConfig } from '../../../shared/config';
import type { Block } from '../../../shared/blocks';
import { ACTIONABLE_REMOTES } from '../../../shared/remotes';
import { NO_PLAYERS, recordOf, type PlayerRegistry } from '../../../shared/players';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';

/**
 * Every name these tests speak as.
 *
 * Listed once and shared by the fixture rather than repeated per case: a test
 * added with a new name and no entry here would fail at the *gate* while
 * appearing to fail at whatever it was actually testing, which is the most
 * expensive kind of red.
 */
export const SPEAKERS = [
  'Buster',
  'Hugeguy',
  'Milaq',
  'Rand',
  'Rend',
  'Sackhunter',
  'Sesub',
  'Sirkilla',
  'Soul',
  'Swampfox',
  'Syntax',
  'Vaelor',
  'Vulcan',
  'x',
  'Yang'
] as const;

export const config: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  /*
   * Everybody these tests speak as is granted every actionable remote by name,
   * so each case below is about the *answer* rather than about the gate. The
   * gate has its own describe block at the foot of this file, and
   * `judgeRemote`'s own rules are unit-tested in
   * `src/shared/__tests__/remotes-access.test.ts`.
   */
  remotes: {
    ...DEFAULT_CONFIG.automation.remotes,
    enabled: true,
    gangpath: true,
    autoJoin: false,
    gang: [],
    // Empty, so nothing here is granted by a party listing arriving: these
    // cases are about the answer, and the gate has its own block below.
    party: [],
    players: Object.fromEntries(
      SPEAKERS.map((name) => [
        name.toLowerCase(),
        {
          allow: [...ACTIONABLE_REMOTES],
          deny: [],
          allowAll: false,
          autoInvite: false,
          ...NO_PEER_GRANT
        }
      ])
    )
  },
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

/** `<player> started to follow you.`, or `You are now following <leader>.` */
export const joins = (group: 'player' | 'leader', name: string): Block =>
  ({ type: 'party-joined', domain: 'presence', groups: { [group]: name } }) as unknown as Block;

export const said = (type: string, player: string, message: string): Block =>
  ({
    type,
    domain: 'conversation',
    raw: '',
    plain: '',
    text: '',
    groups: { player, message },
    confidence: 1,
    at: 0,
    seq: 1
  }) as unknown as Block;

export function who(over: Partial<CharacterState> = {}): CharacterState {
  return { ...structuredClone(EMPTY_CHARACTER), phase: 'in-game', name: 'Vaelor', ...over };
}

export let sent: string[];
export let notices: string[];
export let commanded: string[];
export let queue: CommandQueue;
export let peers: Remotes;
export let clients: string[];
export let placed: string[];
/** Each answer with no address handed to `described`, and the room it is said to be. */
export let describing: string[];
export let described: string | null;
export let comebacks: string[];
/** The members' answers to a `@disarm`, `@pick` or `@bash` this character sent (`askHand`). */
export let handed: string[];
/** What the registry holds, read through `peer` as the session's tracker is. */
export let registry: PlayerRegistry;
/** Whether the fixture's `comeBack` says a walk started, or keeps `coming` for a leg held on a move. */
export let walks: boolean | 'later' = true;
/** The `coming` a held leg calls once it starts. */
export let heldComing: (() => void) | null = null;

/** Lets the queue drain: it paces on the prompt, and nothing here is a prompt. */
export function drain(): void {
  vi.advanceTimersByTime(5_000);
}

/** The hooks every Remotes test file runs under. */
export function useRemotesHarness(): void {
  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    notices = [];
    commanded = [];
    clients = [];
    placed = [];
    describing = [];
    described = null;
    comebacks = [];
    handed = [];
    registry = NO_PLAYERS;
    walks = true;
    heldComing = null;
    queue = new CommandQueue(config, { send: (command) => sent.push(command) });
    peers = new Remotes(config, queue, {
      notice: (m) => notices.push(m),
      peer: (who) => recordOf(registry, who),
      commanded: (from, raw) => commanded.push(`${from}:${raw}`),
      clientNamed: (from, client, extended) => clients.push(`${from}:${client ?? '-'}:${extended}`),
      placed: (from, at, name) => placed.push(`${from}:${at}:${name ?? '-'}`),
      described: (from, name, exits) => {
        describing.push(`${from}:${name}:${exits?.join(',') ?? '-'}`);
        return described;
      },
      handAnswered: (from, ok) => handed.push(`${from}:${ok}`),
      comeBack: (from, map, room, coming) => {
        comebacks.push(`${from}:${map}/${room}`);
        if (walks === 'later') heldComing = coming;
        else if (walks) coming();
      }
    });
  });
}

/** Replaces `registry` for the rest of a test; a test file cannot assign an import. */
export function setRegistry(value: typeof registry): void {
  registry = value;
}

/** Replaces `described` for the rest of a test; a test file cannot assign an import. */
export function setDescribed(value: typeof described): void {
  described = value;
}

/** Replaces `walks` for the rest of a test; a test file cannot assign an import. */
export function setWalks(value: typeof walks): void {
  walks = value;
}
