/**
 * The `@` commands other players' clients send to this one, and what may be
 * answered.
 *
 * MegaMUD gave every character a small remote-control vocabulary spoken over
 * the game's own chat channels: `/Soul @health` telepaths a question, and the
 * client on the other end answers `{HP=4434/4434,MA=516/516}` without its
 * player touching the keyboard. Sixty-odd of them are documented in MegaMUD's
 * manual. That manual is **not evidence**: it says what the commands mean and
 * says nothing about the bytes, and this project writes patterns from captures.
 *
 * ## What the captures actually show
 *
 * `captures/` holds 214 sessions of other people's play, and eleven of these
 * commands appear in them — with, between them, exactly **two** reply shapes:
 *
 * ```
 * Sackhunter telepaths:  @health          -> /Sackhunter {HP=600/600}
 * Syntax telepaths: @health               -> Syntax telepaths: {HP=4434/4434,MA=516/516}
 * /ses @do a ooz                          -> Sesub telepaths: {ok}
 * Jek telepaths: {ok}                     (the same, for @do eq crimson feather)
 * Vulcan says (to you) "{ok}"             (the same, on the directed channel)
 * Celyn telepaths: @wait (can't move)
 * Sirkilla says "@kill Gambit"
 * Halifax says "@party stat"
 * Swampfox says "@party go rift"
 * ```
 *
 * So `{HP=…}` and `{ok}` are the whole documented reply vocabulary. Every other
 * command in the manual — `@exp`, `@level`, `@where`, `@wealth`, `@settings`
 * and the rest — has **no captured answer**, and inventing one would put this
 * client's guess on another player's screen in a format their client would then
 * fail to read. Those are listed here as `unread`, with the reason, and are the
 * to-do in `todo-megamud-commands.md`.
 *
 * ## Two things are refused rather than unimplemented
 *
 * `@relog` hangs this character up, and `@panic!` teleports it out or hangs
 * it up. They are answered with a refusal rather than ignored, because a safety feature that silently declines
 * is worse than one never offered. `remotes.allowRelogAndPanic` (off) lets
 * them through to whoever is granted them (todo 118).
 *
 * `@kill` (attack a player) and `@hangup` were refused the same way until the
 * user, 2026-11-28, asked for both for a party in a pvp fight: they are granted
 * like any other remote, *Allow all* included, and a hang-up is still refused
 * where the realm charges for one.
 *
 * Dependency-free, like everything in `shared/`.
 */

/** Every `@` command MegaMUD's manual names, in the manual's own order. */
import { NO_PEER_GRANT, peerGrantIsEmpty, type PeerGrant } from './peerGrant';
import type { MemberSheet, PartyMember, Stealth } from './character';
import type { RecentDeath } from './recentDeaths';
import type { AutomationSwitch } from './automationSwitches';
import { TRAINED_ATTRIBUTES, type TrainedAttribute } from './training';
import { abilityAsk } from './castUntil';
import { twoDigits } from './values';
import { asDirection, roomId, type Direction, type RoomId } from './world';

export const REMOTE_NAMES = [
  'version',
  'health',
  'exp',
  'level',
  'status',
  'lives',
  'where',
  'path',
  'seen',
  'who',
  'what',
  'wealth',
  'enc',
  'have',
  'home',
  'invite',
  'join',
  'forget',
  'get-all',
  'drop-all',
  'equip-all',
  'deposit-all',
  'do',
  'goto',
  'loop',
  'looponce',
  'roam',
  'stop',
  'rego',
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
  'reset',
  'divert',
  'hangup',
  'relog',
  'wait',
  'ok',
  'comeback',
  'heal',
  'blind',
  'diseased',
  // This client's word: MegaMUD has none for poison.
  'poisoned',
  'held',
  'party',
  'kill',
  'share',
  'panic!',
  /*
   * Not from MegaMUD's manual: mudengine's own peer extension, the one
   * addition to the vocabulary. A character whose blessing (cast by a party
   * member running this client) wears off telepaths `@bless-expired <spell>`
   * back to the caster, whose `Blessings` then recasts on the event instead
   * of waiting out its fallback clock. Sent only when
   * `spells.notifyPartyOnWearOff` is on; acted on only through the same
   * per-player permission gate as every other actionable remote. One
   * spelling, deliberately — an alias would be a second permission switch
   * for the same command.
   */
  'bless-expired',
  /*
   * Also mudengine's own: the six attributes off the stat sheet, which no
   * MegaMUD remote answers (its manual has none, 2026-09-19). A MegaMUD asked
   * `@stats` answers `{command invalid or not allowed}`. See `formatStats`.
   */
  'stats',
  /*
   * Also mudengine's own (todo 86): a leader sends the member with the best
   * odds at a trapped way or a locked door, and that member's client sends
   * `disarm trap <dir>`, `pi <dir>` or `bas <dir>` until it holds or the odds
   * say to give up. A MegaMUD member is sent `@do` instead.
   */
  'disarm',
  'pick',
  'bash',
  /*
   * Also mudengine's own (todo 20261021-1200-01): a leader asks a member
   * whether they carry any of the items that stop a room's spell on the way,
   * by realm row id: `@stoppers 690,691,1181,3609` for the Silver River's
   * raft, skiff, canoe and punt. `{yes: 690}` names the first carried,
   * `{no}` none. After a `;`, the items whose use casts the ward, counted
   * only by a member whose own wards are used: `@stoppers 1180;710`, the
   * sunstone wristband, then the waterskin. A MegaMUD member is asked
   * `@have <name>` per worn or carried item instead.
   */
  'stoppers',
  /*
   * Also mudengine's own (the user, 2026-10-29): where this character last
   * died, from the realm's own `death` listing (`pro` where the realm lacks
   * the word). `{2026-10-30 1:49AM - 7/773, 2026-10-28 7:03PM - 1/297}`, the
   * newest first, at most `DEATHS_TOLD`. See `formatDeaths`. Heard as
   * `@deaths` too (`ALSO_SPELLED`).
   */
  'death',
  /*
   * Also mudengine's own (the user, 2026-10-31): what GreaterMUD's `abil`
   * listing says one or more ability ids sum to, asked fresh, with the quest
   * step that set a quest counter to that rank:
   * `{GoodQuest(126) - 5 (ask Commander Markus letter)}`. Bare, every quest
   * counter the listing names. See `formatAbilities`.
   */
  'abil',
  /*
   * The extended remote, and the reason there is such a thing at all.
   *
   * MegaMUD's `@comeback` names no room, and a room's *name* would not do:
   * 83.85% of the realm's edges lead to a namesake (`sameRoomAgain`), so a
   * client asked to walk to a name is asked to guess, which is why `@comeback`
   * walks back this character's own trail and `@goto` walks nothing for a name
   * several rooms share: an ambiguous room is refused rather than guessed,
   * everywhere in this client.
   *
   * Both ends of a conversation between two mudengine clients have the realm
   * database open, and the realm has an unambiguous address for every room:
   * `map/number`. `@comeback-room` carries that instead. `@where` needs no
   * second word for it: its answer carries the address behind the name
   * (`formatWhere`, the user, 2026-12-02).
   *
   * **Only sent to a client that said it was this one.** `@version` answers
   * `{mudengine 0.6.5}`, that answer is kept against the player, and `ask`
   * upgrades the question only for somebody it has heard say so. A MegaMUD on
   * the other end answers `{command invalid or not allowed}` (captured
   * 2026-08-29, the `@seen` note below), which is a fact this client reads: the
   * player is recorded as not running it and the plain question goes instead.
   */
  'comeback-room',
  /*
   * A party member with nothing that lights the room asks for a light (the
   * user, 2026-12-04). A member on this client casts a light spell it knows
   * and hands over what the spell makes, or else hands over the weakest light
   * it carries beyond one it keeps (`LightGiver`). Sent only to a member whose
   * `@version` named this client (`LightAsk`).
   */
  'light',
  /*
   * A party follower with Always Update on keeps a downloaded build waiting
   * until its leader says when (Ray, 2026-12-09). The follower tells the
   * leader `@update-available <version>` every
   * `tuning.remotes.updateAvailableEveryMs`; the leader's `@update` starts the
   * follower's client on that build (`LeaderUpdateWait`).
   */
  'update',
  'update-available',
  /*
   * Also mudengine's own (Ray, 2026-12-29): MegaMUD's manual has `@deposit-all`
   * and no word for the way back. Every coin in the bank the character stands in.
   */
  'withdraw-all'
] as const;

export type RemoteName = (typeof REMOTE_NAMES)[number];

/**
 * Other words a call is read under, each to the remote it asks for (Ray,
 * 2027-01-02). Read off the chat line only, never off a file or a grant, so a
 * second word is not a second permission.
 */
const ALSO_SPELLED: ReadonlyMap<string, RemoteName> = new Map([['deaths', 'death']]);

/**
 * How far this client can go with one of them.
 *
 * - `answered` — the reply shape is in a capture, so the command round-trips.
 * - `acted` — it asks for an action and acknowledges nothing, so there is
 *   nothing to guess: the action is the whole of it.
 * - `refused` — understood, and declined on purpose. See the note above.
 * - `unread` — no captured reply, so answering would mean inventing a format
 *   another client has to parse. Recorded, reported, not answered.
 */
export type RemoteSupport = 'answered' | 'acted' | 'refused' | 'unread';

/**
 * The two standing refusals, by id. The sentences themselves are UI copy and
 * live in `locales/ui.en.yaml` under `automation.remotes.refusal.*`; `shared`
 * stays dependency-free, so this file carries only the id and the responder
 * (`Remotes`) looks the sentence up with its own `t`.
 */
export type RemoteRefusal = 'relog' | 'panic';

/**
 * What can be said about one command is different for each kind of support, so
 * the kinds carry different fields — a spec that could hold a refusal id on an
 * answered command would be a state nothing should be able to represent.
 *
 * - `answered` / `acted` explain themselves by working.
 * - `refused` names which standing refusal answers it.
 * - `because` on `unread` is documentation carried as data — why no capture
 *   lets this client answer yet — asserted non-empty by `remotes.test.ts` so a
 *   command cannot be shrugged off without a written reason.
 */
export type RemoteSpec =
  | { name: RemoteName; support: 'answered' | 'acted' }
  | { name: RemoteName; support: 'refused'; refusal: RemoteRefusal }
  | { name: RemoteName; support: 'unread'; because: string };

/**
 * The table, and the **only** place support is stated.
 *
 * A closed union with its runtime list beside it, in the shape this codebase
 * keeps them: `REMOTE_NAMES` is the union's source and every name in it
 * has a row here, asserted by `src/shared/__tests__/remotes.test.ts`. A command
 * in one and not the other is a command the parser accepts and the responder
 * has nothing to say about.
 */
export const REMOTES: Readonly<Record<RemoteName, RemoteSpec>> = {
  health: {
    name: 'health',
    support: 'answered'
  },
  do: {
    name: 'do',
    support: 'answered'
  },
  join: { name: 'join', support: 'acted' },
  forget: {
    name: 'forget',
    support: 'acted'
  },
  'get-all': {
    name: 'get-all',
    support: 'acted'
  },
  party: {
    name: 'party',
    support: 'acted'
  },
  wait: {
    name: 'wait',
    support: 'acted'
  },
  ok: { name: 'ok', support: 'acted' },

  kill: { name: 'kill', support: 'acted' },
  hangup: { name: 'hangup', support: 'acted' },
  relog: {
    name: 'relog',
    support: 'refused',
    refusal: 'relog'
  },
  'panic!': {
    name: 'panic!',
    support: 'refused',
    refusal: 'panic'
  },

  version: { name: 'version', support: 'answered' },
  exp: { name: 'exp', support: 'answered' },
  level: { name: 'level', support: 'answered' },
  status: { name: 'status', support: 'answered' },
  lives: { name: 'lives', support: 'answered' },
  where: { name: 'where', support: 'answered' },
  /*
   * Where the character is going and how far, in MegaMUD 2.1's frame, read
   * from its disassembly (`formatPath`, todo 32). Granted beside `status`.
   */
  path: { name: 'path', support: 'answered' },
  seen: {
    name: 'seen',
    support: 'unread',
    because:
      'MegaMUD 2.1 itself answers `{command invalid or not allowed}` (captured 2026-08-29), so ' +
      'there is no reply format to match; the registry knows where somebody was last seen, and ' +
      'what to say about it is a decision'
  },
  who: { name: 'who', support: 'answered' },
  what: { name: 'what', support: 'answered' },
  wealth: { name: 'wealth', support: 'answered' },
  enc: { name: 'enc', support: 'answered' },
  have: { name: 'have', support: 'answered' },
  home: {
    name: 'home',
    support: 'unread',
    because: 'it is an operator command; nothing here can answer it'
  },
  // Both of these read `it waits for the per-player gating this has none of
  // yet` until 2026-08-29. The gate arrived, so the exemption went: an
  // exemption is a claim with a date on it, and neither has anything else
  // left to settle -- each is one command the realm already answers, and
  // neither is answered back because no capture shows a reply for either.
  invite: { name: 'invite', support: 'acted' },
  'drop-all': { name: 'drop-all', support: 'acted' },
  /*
   * The Re-equip Gear button's plan (`restorePlan`): the recorded slots, the
   * light's left to `AutoLight`, answered `{ok}` as `@do` is (user,
   * 2026-10-03, todo 18). Not the Inventory card's *Equip all*, which wears
   * everything the realm says can be worn. Granted by nothing shipped.
   */
  'equip-all': { name: 'equip-all', support: 'acted' },
  /*
   * The console's Deposit All, and the whole balance drawn out (Ray,
   * 2026-12-29), in the bank the character stands in; it never walks to one.
   * `{ok}` as `@do` answers, `{no: why}` otherwise (`BankRemotes`). Granted by
   * nothing shipped.
   */
  'deposit-all': { name: 'deposit-all', support: 'acted' },
  'withdraw-all': { name: 'withdraw-all', support: 'acted' },
  /*
   * A room named as a loop stop is (`readStop`, `matchStop`), walked as the
   * player's own route is (todo 17, 2026-10-03), answered as MegaMUD answers
   * (`MoveAnswer`, todo 32). MegaMUD's four-letter room codes are not read; a
   * code is a name the world data does not hold. Granted by nothing shipped.
   */
  goto: { name: 'goto', support: 'acted' },
  /*
   * A loop by path file, name or start room (`matchLoopIn`: this character's
   * own, the lap it is on, then the shelf), started as the palette starts it
   * (todo 16) and answered as MegaMUD answers (`MoveAnswer`, todo 32).
   * Granted by nothing shipped.
   */
  loop: { name: 'loop', support: 'acted' },
  looponce: {
    name: 'looponce',
    support: 'unread',
    because: 'the runner has no one-lap mode, and no capture shows the reply'
  },
  roam: { name: 'roam', support: 'unread', because: 'no such mode' },
  /*
   * The player's own Stop and Play on the sender's word, answered `{ok}` as
   * the user's capture shows (todo 15, 2026-10-02) and only when something was
   * stopped or resumed, `comeback-room`'s rule. Granted by nothing shipped:
   * each holds or moves this character on somebody else's word.
   */
  stop: { name: 'stop', support: 'acted' },
  rego: { name: 'rego', support: 'acted' },
  /*
   * `@attack-last on` and `off`: `automation.party.attackLast`, written as
   * `@auto-combat` writes its switch (`SWITCH_REMOTES`). The `{ok}` is carried
   * over from `@auto-combat`; no capture shows MegaMUD's reply. A bare word
   * toggles in MegaMUD and changes nothing here, as for every switch remote.
   * Granted by nothing shipped.
   */
  'attack-last': { name: 'attack-last', support: 'acted' },
  /*
   * `@auto-all on` and `off`: automation's master switch (Ray, 2026-12-09),
   * written as `@auto-combat` writes its switch (`SWITCH_REMOTES`). Heard with
   * the switch off (`heardSwitchedOff`), so a player granted it can turn a
   * character's automation back on. `{ok}` carried over from `@auto-combat`.
   * Granted by *Allow all* and by nothing shipped.
   */
  'auto-all': { name: 'auto-all', support: 'acted' },
  /*
   * `@auto-combat on` and `off`: the auto-combat switch, written to this
   * character's file as the player's own toggle writes it (todo 02,
   * 2026-10-04; `SWITCH_REMOTES`). `{ok}` once the file says so, as the user
   * gave the reply. A sender not granted it is answered
   * `{command invalid or not allowed}` when this character talks to them, and
   * hears nothing otherwise (`refuse`). Granted by nothing shipped.
   */
  'auto-combat': { name: 'auto-combat', support: 'acted' },
  'auto-nuke': {
    name: 'auto-nuke',
    support: 'unread',
    because: 'no such setting here'
  },
  'auto-heal': {
    name: 'auto-heal',
    support: 'unread',
    because: 'the setting exists (`automation.spells`) and no capture shows the reply'
  },
  'auto-bless': {
    name: 'auto-bless',
    support: 'unread',
    because: 'no such setting here'
  },
  'auto-light': {
    name: 'auto-light',
    support: 'unread',
    because: 'nothing here lights a torch unasked, on purpose'
  },
  'auto-cash': {
    name: 'auto-cash',
    support: 'unread',
    because: 'no such setting here'
  },
  'auto-get': {
    name: 'auto-get',
    support: 'unread',
    because: 'the setting exists (`automation.loot`) and no capture shows the reply'
  },
  /*
   * `@auto-sneak on` and `off`: Auto-Sneak on Move, written as `@auto-combat`
   * writes its switch (todo 85, 2026-10-10; `SWITCH_REMOTES`).
   * `{ok}` by `@auto-combat`'s reply; no capture shows MegaMUD's own. Granted
   * by nothing shipped.
   */
  'auto-sneak': { name: 'auto-sneak', support: 'acted' },
  'auto-hide': {
    name: 'auto-hide',
    support: 'unread',
    because: 'no such setting here'
  },
  'auto-search': {
    name: 'auto-search',
    support: 'unread',
    because: 'no such setting here'
  },
  settings: { name: 'settings', support: 'answered' },
  /*
   * Acted and never answered, like `heal`: no capture shows MegaMUD replying.
   * What it resets is the Combat Stats card (`StatsBaseline`).
   */
  reset: { name: 'reset', support: 'acted' },
  divert: {
    name: 'divert',
    support: 'unread',
    because:
      'nothing here forwards a channel, and what it would forward is a third party’s words — the ' +
      'one command in the table that leaks somebody who is not in the conversation'
  },
  /*
   * Acted and never answered (todo 20261023-1950-01): a held member the realm
   * dropped from the party asks the leader to walk back for it. MegaMUD's
   * manual: *back-tracking up to 5 rooms*. `ComeBack` walks the trail back.
   */
  comeback: { name: 'comeback', support: 'acted' },
  /*
   * Acted and never answered: the heal landing on the sender is the answer.
   * captures/081 has the whole exchange — `Death telepaths: @heal`, then the
   * MegaMUD at this end typing `mend death` — and MegaMUD's own manual says a
   * request is healed "when they are low **or** when they have requested aid".
   * So a request is one party heal whatever the listing's figure says, and
   * `AutoHeal.request` decides it against this character's own settings.
   */
  heal: { name: 'heal', support: 'acted' },
  /*
   * Acted and never answered, like `@heal`: the cure landing on the sender is
   * the answer. MegaMUD's manual: *spoken by a party member as a general
   * request for a blindness cure* (`Saladin says "@blind"`, captures/120),
   * and for a disease cure; `PartyCures` casts it (issue 22).
   */
  blind: { name: 'blind', support: 'acted' },
  diseased: { name: 'diseased', support: 'acted' },
  // Not MegaMUD's: a poisoned leader had nobody to tell (Soul on OmniverseBBS, 2026-12-29).
  poisoned: { name: 'poisoned', support: 'acted' },
  // A `@wait` under another word, released by the same `@ok` (captures/038, 059, 142).
  held: { name: 'held', support: 'acted' },
  share: {
    name: 'share',
    support: 'unread',
    because: 'nothing here splits money, and no capture shows the exchange'
  },
  // Acted and not answered, like `@join`: the recast the sender sees land on
  // them is the acknowledgement both clients can already read.
  'bless-expired': { name: 'bless-expired', support: 'acted' },
  // Answered in a frame this client chose, since there is no capture to copy.
  stats: { name: 'stats', support: 'answered' },
  /*
   * Answered `{ok}` when the trap or lock gave, `{failed}` when the odds said
   * to stop or this character cannot do it, said here either way
   * (`BarrierRemotes`). Granted by nothing shipped.
   */
  disarm: { name: 'disarm', support: 'acted' },
  pick: { name: 'pick', support: 'acted' },
  bash: { name: 'bash', support: 'acted' },
  // Answered in a frame this client chose, from `@have`'s captured `{yes: 1}` / `{no}`.
  stoppers: { name: 'stoppers', support: 'answered' },
  death: { name: 'death', support: 'answered' },
  abil: { name: 'abil', support: 'answered' },
  /*
   * `@comeback` to a stated room. See the note beside it in `REMOTE_NAMES`.
   *
   * `acted`, and granted only by joining the party (`PARTY_GRANTS`): it walks
   * this character across the realm on somebody else's word, more authority
   * than any list grant carries.
   */
  'comeback-room': { name: 'comeback-room', support: 'acted' },
  // Acted and not answered, like `@heal`: the light handed over is the answer.
  light: { name: 'light', support: 'acted' },
  /*
   * Acted on only from the leader this character follows, and nothing is
   * answered: the client restarts. Granted by joining (`PARTY_GRANTS`), so
   * every character allows it with no file changed (Ray, 2026-12-09).
   */
  update: { name: 'update', support: 'acted' },
  // A fact for the leader, said on its screen, like `@wait`. Granted by joining (`PARTY_GRANTS`).
  'update-available': { name: 'update-available', support: 'acted' }
};

/**
 * The extended wording of a question, for a peer known to run this client.
 *
 * One map, read in both directions (`plainRemote`), so the pair cannot drift:
 * an upgrade with no way back would be a question that fails silently for ever
 * once a peer changes client.
 */
export const EXTENDED_REMOTES: Readonly<Partial<Record<RemoteName, RemoteName>>> = {
  comeback: 'comeback-room'
};

/** Whether this is one of the extended pair. */
export function isExtended(name: RemoteName): boolean {
  return Object.values(EXTENDED_REMOTES).includes(name);
}

/** The plain question an extended one stands in for, or null. */
export function plainRemote(name: RemoteName): RemoteName | null {
  for (const [plain, extended] of Object.entries(EXTENDED_REMOTES)) {
    if (extended === name) return plain as RemoteName;
  }
  return null;
}

/** One `@` command as it arrived, with whatever followed it. */
export interface RemoteCall {
  name: RemoteName;
  /** Everything after the command word, trimmed, or null when nothing followed. */
  argument: string | null;
  /** The command as spelled, for reporting a refusal in the sender's own words. */
  raw: string;
}

/**
 * Reads a chat message as an `@` command, or `null`.
 *
 * **Anchored at the start.** `Stiffy gossips: wow ... @health` is somebody
 * talking; `@health` on its own is a command. Anchoring is what keeps a client
 * from being driven by a sentence somebody wrote about it.
 *
 * The trailing `(can't move)` on `@wait` in captures/074 is MegaMUD's own
 * annotation and is kept as the argument rather than being matched: it is not
 * part of the vocabulary and a realm's version may word it differently.
 */
export function parseRemoteCall(message: string): RemoteCall | null {
  const call = remoteWord(message);
  if (call === null) return null;
  const argument = callArgument(call.rest);
  return argument === undefined ? null : { name: call.name, argument, raw: call.word };
}

/** An `@` word that names no remote, read the way a call is (`parseUnknownCall`). */
export interface UnknownCall {
  /** The word as sent, lowercased: `auto-attack`. */
  word: string;
  argument: string | null;
}

/**
 * Reads a chat message as an `@` word this client has no entry for
 * (`@auto-attack on`), or `null`, which a known word is too. MegaMUD 2.1
 * answers one `{command invalid or not allowed}` (`captures/215`, `@seen`).
 *
 * The same shape as a call: anchored at the start, a word that begins with a
 * letter, and then nothing or a space. So `ill bet you get @health`,
 * `@gmail.com` and `@ the gate` are talk. `Deacon gossips: @quirk you hung`
 * (Rayzor's session log, 2026-10-29 01:34) reads as one, and the channel and
 * the sender decide it is talk (`UnknownRemote.answerUnknown`).
 */
export function parseUnknownCall(message: string): UnknownCall | null {
  const call = atWord(message);
  if (call === null || remoteNamed(call.word) !== null || !/^[a-z]/.test(call.word)) return null;
  const argument = callArgument(call.rest);
  return argument === undefined ? null : { word: call.word, argument };
}

/**
 * What follows a call's word, as its argument (null when nothing does), or
 * `undefined` when the word runs on into something that is not a space
 * (`@health{L7}`, `@gmail.com`).
 */
function callArgument(rest: string): string | null | undefined {
  const match = /^(?:\s+(?<argument>.*\S))?\s*$/.exec(rest);
  if (match === null) return undefined;
  const argument = match.groups?.['argument']?.trim() ?? null;
  return argument === null || argument.length === 0 ? null : argument;
}

/**
 * The `@` word a message opens with, when it names a remote, and what follows
 * it. The one reader of a call's word, for `parseRemoteCall` and
 * `isRemoteTalk` both.
 */
function remoteWord(message: string): { name: RemoteName; word: string; rest: string } | null {
  const call = atWord(message);
  const name = call === null ? null : remoteNamed(call.word);
  return call === null || name === null ? null : { name, ...call };
}

/** The remote a lowercased call word asks for: its own name, or one in `ALSO_SPELLED`. */
function remoteNamed(word: string): RemoteName | null {
  return isRemoteName(word) ? word : (ALSO_SPELLED.get(word) ?? null);
}

/** The `@` word a message opens with, lowercased, known or not, and what follows it. */
function atWord(message: string): { word: string; rest: string } | null {
  const match = /^\s*@(?<word>[a-z-]+!?)(?<rest>.*)$/is.exec(message);
  if (!match?.groups) return null;
  return { word: match.groups['word']!.toLowerCase(), rest: match.groups['rest']! };
}

/**
 * Whether a chat message is remote traffic: an `@` command, or a reply in braces.
 *
 * Looser than `parseRemoteCall` and `parseRemoteReply` together. It decides
 * what the Talk card draws, which notices are raised and whether `Afk` replies;
 * what `Remotes` acts on is still the two parsers. MegaMUD tags its calls with
 * `{L7}{P201}` straight after the word (`@health{L7}`, captures/081), and
 * answers in shapes nothing here reads (`{no}`, `{Probe}`, `{12 copper}`).
 * Anchored at the start like the call, so `wow ... @health` is somebody
 * talking. A player who says only `{grin}` reads as a reply too; run over every
 * talk line in captures/ (todo 138), it hid 183 of 628, none of them talk.
 * A braced sentence is talk: players gossip `{Fact: ... to be purified.}`
 * (2026-10-19), and no reply in captures/ ends in a word and a full stop.
 */
export function isRemoteTalk(message: string): boolean {
  const call = remoteWord(message);
  if (call !== null) return /^(?:$|[\s{])/.test(call.rest);
  return /^\s*(?:\{[^{}]*\}\s*)+$/.test(message) && !/[a-z][.!?]\s*\}/i.test(message);
}

/** What a follower says to its leader about keeping up: it cannot, it is held, it can again. */
export type PacingWord = Extract<RemoteName, 'wait' | 'held' | 'ok'>;

/**
 * MegaMUD's spoken requests for a cure (`idh_remotecontrol.htm`): a party
 * member who is held, blind or diseased says the word, and any member who can
 * cast the cure answers it (`AskForAid`, `PartyCures`). `@poisoned` is this
 * client's own, since MegaMUD has no word for it. Each is the condition's own
 * name in `Afflictions`.
 */
export const CURE_ASKS = [
  'held',
  'blind',
  'diseased',
  'poisoned'
] as const satisfies readonly RemoteName[];
export type CureAsk = (typeof CURE_ASKS)[number];

/** A member's word a party healer acts on: pacing, or a request for a cure. */
export type MemberWord = PacingWord | CureAsk;

/**
 * Why a follower asks its leader to wait, said after `@wait` in brackets the
 * way MegaMUD says it: `(HP's too low)`, `(Mana/Kai too low)`, `(blinded)` and
 * `(can't move)` are in the captures and in `megamud.exe`'s strings, confusion
 * included under `can't move` (captures/038). MegaMUD has no wording for
 * poison, so `(poisoned)` is this client's. A leader reads the bracket with
 * `readWaitReason`.
 */
export const WAIT_REASONS = [
  'health',
  'mana',
  'blind',
  'held',
  'confused',
  'poisoned',
  'afraid'
] as const;
export type WaitReason = (typeof WAIT_REASONS)[number];

const WAIT_WORDS: Readonly<Record<WaitReason, string>> = {
  health: "HP's too low",
  mana: 'Mana/Kai too low',
  blind: 'blinded',
  held: "can't move",
  confused: "can't move",
  poisoned: 'poisoned',
  // No MegaMUD wording is on hand for fear; this client's, as `poisoned` is (todo 66, open question 3).
  afraid: 'afraid'
};

/** The bracket a `@wait` carries for this reason. */
export function waitArgument(reason: WaitReason): string {
  return `(${WAIT_WORDS[reason]})`;
}

/**
 * What a `@wait` said about why: a reason, `unstated` for a bare `@wait`
 * (mudengine before 0.8.6), or `other` for a bracket nobody here wrote.
 */
export function readWaitReason(argument: string | null): WaitReason | 'unstated' | 'other' {
  if (argument === null) return 'unstated';
  const said = argument
    .replace(/^\(|\)$/g, '')
    .trim()
    .toLowerCase();
  return WAIT_REASONS.find((reason) => WAIT_WORDS[reason].toLowerCase() === said) ?? 'other';
}

export type SaidWaitReason = ReturnType<typeof readWaitReason>;

/** A `@wait` about health or mana, a bare one included (mudengine before 0.8.6 waited only on those). */
function waitIsForABar(reason: SaidWaitReason): boolean {
  return reason === 'health' || reason === 'mana' || reason === 'unstated';
}

/**
 * Whether a leader in a room on a timer (`keepsMoving`) walks on
 * through this `@wait`: one about a bar, or a poisoning, which costs health
 * and is cured on the way. A member who cannot follow (held, blind, confused,
 * afraid) and a bracket nobody here wrote still stop the walk.
 */
export function keptMovingThroughWait(reason: SaidWaitReason): boolean {
  return waitIsForABar(reason) || reason === 'poisoned';
}

/**
 * Whether a leader under `party.manageParty` walks on through this `@wait`:
 * one about health or mana, or a bare one (mudengine before 0.8.6 said no
 * reason, and waited only on vitals and the rest flag), from a member whose
 * health the party listing states and whose row says nothing worse than
 * sitting down. Everything else (a poisoned row, a flag this client cannot
 * read, a bracket nobody here wrote, a member the leader has no reading of)
 * still stops the lap for its `@ok`.
 */
export function walksOnThroughWait(
  member: PartyMember | undefined,
  reason: SaidWaitReason
): boolean {
  if (!waitIsForABar(reason)) return false;
  if (member === undefined || member.health === null) return false;
  if (member.activity === null) return true;
  switch (member.activity.state) {
    case 'resting':
    case 'meditating':
      return true;
    case 'poisoned':
    case 'unknown':
      return false;
    default: {
      const unread: never = member.activity;
      return unread;
    }
  }
}

/**
 * What another client said back.
 *
 * Two shapes, both captured, both wrapped in braces so neither can be confused
 * with somebody talking:
 *
 * - `{HP=600/600}` and `{HP=4434/4434,MA=516/516}` — the answer to `@health`.
 *   The mana half is **optional**, for the same reason it is optional in the
 *   status line and the party roster: a warrior has none, and one sample would
 *   have produced a pattern that silently never matched a caster.
 * - `{ok}` — the acknowledgement `@do` and its like return.
 */
export type RemoteReply =
  | {
      kind: 'vitals';
      hp: number;
      hpMax: number;
      mana: number | null;
      manaMax: number | null;
      /** MegaMUD's `, Resting` after the figures; false says only that it was not printed. */
      resting: boolean;
    }
  | { kind: 'ok' }
  /**
   * `{mudengine 0.6.5}` — the answer to `@version`, in the shape MegaMUD's own
   * (`{MegaMMUD 2.1}`) gave. A client name and a version, nothing else.
   */
  | { kind: 'version'; client: string; version: string }
  /** The answer to `@where` (`readWhere`). */
  | { kind: 'where'; where: WhereAnswer }
  /**
   * `{command invalid or not allowed}`: what MegaMUD 2.1 answers a word it has
   * no entry for (captured 2026-08-29, `captures/215`, answering `@seen`), and
   * `REFUSED_REPLY`, what this client answers a remote it does not allow
   * (2026-11-02). It is a statement about the *question* rather than the
   * character, and it settles nothing about the client that sent it
   * (`Remotes.extendedRefused`).
   */
  | { kind: 'refused' }
  /** `{none}`: no path loaded (`@path`). */
  | { kind: 'none' }
  /** `@path` in MegaMUD's frame (`formatPath`). */
  | { kind: 'path'; report: PathReport }
  /** `{unknown - "<name>"}`, with the candidates a several-way match sent. */
  | { kind: 'unknown'; request: string; candidates: string[]; more: number }
  /** `{failed}`: matched, and could not start. */
  | { kind: 'failed' }
  /** `{STR=60,…,CHA=40,LVL=12,TRA=40,PIC=35}`: a member's `@stats` (`formatStats`). */
  | { kind: 'stats'; sheet: MemberSheet }
  /** `{no}`: the answer to `@have` and `@stoppers` for nothing carried (captures/217). */
  | { kind: 'no' }
  /**
   * `{no wards}`: `@stoppers`' answer from a member whose own wards are not
   * used, asked about ward items too: nothing carried stops it, and a ward
   * item would not either (`formatStoppers`).
   */
  | { kind: 'no-wards' }
  /**
   * `{yes: 1}`: `@have`'s captured answer, the count; `{yes: 690}`:
   * `@stoppers`' answer, the item's row id (`formatStoppers`). Which it is
   * is the question's, so the reader keeps the figure and the asker reads it.
   */
  | { kind: 'yes'; figure: number }
  /** `{1234 copper}`: the answer to `@wealth` (`formatWealth`). */
  | { kind: 'wealth'; copper: number }
  /**
   * An ability counter as this client states it: `@abil <id>`'s answer
   * (`formatAbilities`, its first where several were asked) or the figure
   * after a leader's `@party` line (`formatStepAnswer`). Null for `unknown`.
   */
  | { kind: 'counter'; id: number; value: number | null };

/**
 * The words MegaMUD 2.1 may append to its `@health` answer, each after `, `
 * (its format strings, `megamud.exe`; `{HP=105/693,KAI=3/51, Resting}` on the
 * wire, Brackle 2026-10-14). Only `Resting` is read; the rest are let through
 * so the figures before them are kept.
 */
const VITALS =
  /^\{\s*(?:HP|H)\s*=\s*(?<hp>\d+)\s*\/\s*(?<hpMax>\d+)(?:\s*,\s*(?:MA|KAI|M|K)\s*=\s*(?<mana>\d+)\s*\/\s*(?<manaMax>\d+))?(?<states>(?:\s*,\s*(?:Resting|Lost|Blind|Confused|Poisoned|Diseased|Losing HPs|Cant move|Cant attack))*)\s*\}$/i;

/**
 * What a `@where` answer says: the room's name, the exits when it listed them
 * and every one is a direction, and the realm's address when it carried one.
 * MegaMUD answers with no address, and so does this client where the room is
 * not placed.
 */
export interface WhereAnswer {
  name: string | null;
  exits: readonly Direction[] | null;
  at: RoomId | null;
}

/** `(1/1219)`, `(1,1219)` or `(1, 1219)`, wherever in the answer it stands. */
const WHERE_ADDRESS = /\(\s*(\d{1,6})\s*[/,]\s*(\d{1,6})\s*\)/g;
/** MegaMUD's `(Exits: N,S,W,SE)`; `(Exits: )` for none is read as an empty list. */
const WHERE_EXITS = /\(\s*Exits:\s*([A-Za-z, ]*)\)/i;

/**
 * A `@where` answer, or null for a braced phrase that is not one.
 *
 * `{Lower Mine Tunnel, Cart Track (Exits: N,S) (1/1219)}` is this client's own
 * (`formatWhere`). Another client may put the address elsewhere and write it
 * with a comma, so it is found wherever it stands, before the name, between
 * the name and the exits or after them (the user, 2026-12-02). One of the two
 * bracketed parts has to be there: a bare `{Town Gates}` is any braced phrase.
 * An answer with two addresses states neither.
 */
export function readWhere(message: string): WhereAnswer | null {
  const text = message.trim();
  if (!text.startsWith('{') || !text.endsWith('}')) return null;
  const inside = text.slice(1, -1);
  const addresses = [...inside.matchAll(WHERE_ADDRESS)];
  const exits = WHERE_EXITS.exec(inside);
  if (addresses.length === 0 && exits === null) return null;
  const only = addresses.length === 1 ? addresses[0]! : null;
  const name = inside
    .replace(WHERE_ADDRESS, ' ')
    .replace(WHERE_EXITS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const listed = exits?.[1]!.split(',').filter((exit) => exit.trim().length > 0) ?? null;
  const directions = listed?.map(asDirection) ?? null;
  return {
    name: name.length === 0 ? null : name,
    exits: directions?.every((exit) => exit !== null) === true ? directions : null,
    at: only === null ? null : roomId(Number(only[1]), Number(only[2]))
  };
}

/**
 * `{mudengine 0.6.5}`. Two words: a client name, and a version beginning with a
 * digit.
 *
 * Deliberately tight, because this runs over every brace-wrapped thing anybody
 * says. `{No one}`, `{Nothing}`, `{ok}` and `{yes: 1}` are all refused by it,
 * and so is every `@where` answer, which is either a bare room name or carries
 * `(Exits: …)`. A room genuinely called `Level 3` would fit — which is the
 * other reason the caller reads this only for a `@version` it asked.
 */
const VERSION = /^\{\s*(?<client>[A-Za-z][\w.+-]*)\s+(?<version>\d[\w.+-]*)\s*\}$/;
/** MegaMUD 2.1's answer to a word it has no entry for. Captured, verbatim. */
const REFUSED = /^\{\s*command invalid or not allowed\s*\}$/i;

/**
 * The same answer, sent by this client to somebody it talks to who asked for a
 * remote they are not granted (the user, 2026-11-02). Spelled as captures/074
 * has it, which `REFUSED` reads back.
 */
export const REFUSED_REPLY = '{command invalid or not allowed}';

/** `@do`'s acknowledgement as MegaMUD sends it (the corpus, above), sent for every command carried out. */
export const OK_REPLY = '{ok}';

/** This client's own frame for a remote it will not or cannot carry out, with why in a few words. */
export function noReply(why: string): string {
  return `{no: ${why}}`;
}

/** MegaMUD 2.1's answer to `@join` while following somebody else (`%s {following %s}` in `megamud.exe`). */
export function followingReply(leader: string): string {
  return `{following ${leader}}`;
}

/** `@join` while leading `joined` members: this client's own `{no: …}`, MegaMUD having no answer for it. */
export function leadingReply(joined: number): string {
  return noReply(`leading a party of ${joined + 1}`);
}

/** `{DaoLordQuest(134) - 2 (ask guard sergeant saracen) -> 3 (ask Meia tolgard)}` (Brakkle, OCI, 2026-12-27). */
const ABIL_ANSWER = /^\{[^(){}]*\((?<id>\d+)\) - (?<value>-?\d+|unknown)(?:[ ,][^{}]*)?\}$/;
/** `{ok: abil 126 3 -> 3}` (Soul, OCI, 2026-12-27). */
const STEP_ANSWER = /^\{ok: abil (?<id>\d+) (?:-?\d+|unknown) -> (?<value>-?\d+|unknown)\}$/;

export function parseRemoteReply(message: string): RemoteReply | null {
  const text = message.trim();
  if (/^\{\s*ok\s*\}$/i.test(text)) return { kind: 'ok' };
  if (REFUSED.test(text)) return { kind: 'refused' };
  if (/^\{\s*none\s*\}$/i.test(text)) return { kind: 'none' };
  if (/^\{\s*failed\s*\}$/i.test(text)) return { kind: 'failed' };
  if (/^\{\s*no\s*\}$/i.test(text)) return { kind: 'no' };
  if (/^\{\s*no wards\s*\}$/i.test(text)) return { kind: 'no-wards' };
  const yes = /^\{\s*yes:\s*(?<figure>\d+)\s*\}$/i.exec(text);
  if (yes?.groups) return { kind: 'yes', figure: Number(yes.groups['figure']) };
  const wealth = /^\{\s*(?<copper>\d+)\s+copper\s*\}$/i.exec(text);
  if (wealth?.groups) return { kind: 'wealth', copper: Number(wealth.groups['copper']) };
  const counter = (ABIL_ANSWER.exec(text) ?? STEP_ANSWER.exec(text))?.groups;
  if (counter !== undefined) {
    const value = counter['value']!;
    const id = Number(counter['id']);
    return { kind: 'counter', id, value: value === 'unknown' ? null : Number(value) };
  }
  const unknown = UNKNOWN.exec(text);
  if (unknown?.groups) {
    const list = unknown.groups['list'];
    return {
      kind: 'unknown',
      request: unknown.groups['request']!,
      candidates: list === undefined ? [] : list.split('; '),
      more: Number(unknown.groups['more'] ?? 0)
    };
  }
  const sheet = readStats(text);
  if (sheet !== null) return { kind: 'stats', sheet };
  const report = readPath(text);
  if (report !== null) return { kind: 'path', report };
  const where = readWhere(text);
  if (where !== null) return { kind: 'where', where };
  const version = VERSION.exec(text);
  if (version?.groups) {
    return {
      kind: 'version',
      client: version.groups['client']!,
      version: version.groups['version']!
    };
  }
  const match = VITALS.exec(text);
  if (!match?.groups) return null;
  const mana = match.groups['mana'];
  const manaMax = match.groups['manaMax'];
  return {
    kind: 'vitals',
    hp: Number(match.groups['hp']),
    hpMax: Number(match.groups['hpMax']),
    mana: mana === undefined ? null : Number(mana),
    manaMax: manaMax === undefined ? null : Number(manaMax),
    // The tail as matched: a group inside the repetition would keep only its last word.
    resting: /(?:^|,)\s*Resting\b/i.test(match.groups['states'] ?? '')
  };
}

/**
 * This client's own `@health` answer, in the format the captures show.
 *
 * **Nothing is sent without a maximum.** `{HP=600/600}` states a pair, and a
 * client with no stat sheet yet has no maximum to state — `{HP=62/0}` would be
 * a lie in the reassuring direction on somebody else's screen, and `{HP=62}` is
 * a shape no capture shows and no other client parses. Null here, and the
 * caller says out loud that it could not answer.
 */
export function formatVitals(
  hp: number | null,
  hpMax: number | null,
  mana: number | null,
  manaMax: number | null
): string | null {
  if (hp === null || hpMax === null || hpMax <= 0) return null;
  const body = `HP=${hp}/${hpMax}`;
  if (mana === null || manaMax === null || manaMax <= 0) return `{${body}}`;
  return `{${body},MA=${mana}/${manaMax}}`;
}

/*
 * The answers to the questions, in the shapes MegaMUD 2.1 gave when asked
 * (`npm run probe:megamud -- --to Rand`, 2026-08-29, captures/215). Every one
 * is a single telepath in braces. Pure, so the shapes are tested against the
 * capture rather than against a session.
 *
 * Every one returns **null rather than a number it does not have**: a `@lives`
 * before any stat sheet, a `@where` before any room, a `@wealth` before any
 * listing — and the responder then says so locally instead of sending a zero
 * that reads, on somebody else's screen, as a fact.
 */

/** `1,250` — the thousands separator MegaMUD prints (`Needed: 2,150`). */
export function withCommas(value: number): string {
  return Math.trunc(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * `{Made: 0  Needed: 2,150  Rate: ? k/hr  Will level in: ?}` — two spaces
 * between fields, `?` where MegaMUD cannot compute a figure. The captured
 * sample was a character that had made nothing, so `?` is all that is
 * captured for the last two; when this client *can* compute them it prints a
 * rate to one decimal and the wait in hours and minutes — a display on the
 * asker's screen, not a format another client parses.
 *
 * `made` and `perHour` are the Combat Stats card's own figures (`statsScope`,
 * `experienceRate`), so a reset starts both again. Null `made` is a scope that
 * has not begun, and the answer is null: "nothing counted yet" is not
 * "nothing made".
 */
export function formatExp(
  made: number | null,
  needed: number | null,
  perHour: number | null
): string | null {
  if (made === null) return null;
  const shown = printable(perHour);
  const rate = shown === null ? '?' : `${(shown / 1000).toFixed(1)}`;
  const need = needed === null ? '?' : withCommas(needed);
  return `{Made: ${withCommas(made)}  Needed: ${need}  Rate: ${rate} k/hr  Will level in: ${levelWait(needed, shown)}}`;
}

/**
 * A rate worth printing: positive, and not one that rounds to `0.0 k/hr`,
 * which would sit beside a wait worked out from the unrounded figure.
 */
function printable(perHour: number | null): number | null {
  return perHour === null || perHour / 1000 < 0.05 ? null : perHour;
}

function levelWait(needed: number | null, perHour: number | null): string {
  return perHour === null || needed === null ? '?' : formatHours(needed / perHour);
}

function formatHours(hours: number): string {
  const whole = Math.floor(hours);
  const minutes = Math.round((hours - whole) * 60);
  return whole > 0 ? `${whole}h ${minutes}m` : `${minutes}m`;
}

/** `{Level: 1  Needed: 2,150  Will level in: ?}`. */
export function formatLevel(
  level: number | null,
  needed: number | null,
  perHour: number | null
): string | null {
  if (level === null) return null;
  const need = needed === null ? '?' : withCommas(needed);
  return `{Level: ${level}  Needed: ${need}  Will level in: ${levelWait(needed, printable(perHour))}}`;
}

/** `{9 lives remaining}`. */
export function formatLives(lives: number | null): string | null {
  return lives === null ? null : `{${lives} lives remaining}`;
}

/** `{0 copper}` — the purse as `Wealth:` states it, in copper. */
export function formatWealth(wealth: number | null): string | null {
  return wealth === null ? null : `{${wealth} copper}`;
}

/** `{0/2400 - None}` — the figures and the server's own word for the load. */
export function formatEncumbrance(
  carried: number | null,
  max: number | null,
  word: string | null
): string | null {
  if (carried === null || max === null) return null;
  return word === null ? `{${carried}/${max}}` : `{${carried}/${max} - ${word}}`;
}

/**
 * `{Newhaven, Village Entrance (Exits: N,S,W,SE) (1/2150)}` — the canonical
 * short direction codes upper-cased, which is what MegaMUD prints too, and the
 * realm's own address for the room behind them (the user, 2026-12-02), which
 * is the half another client can walk to: a name is shared by namesakes. A
 * room with no exits read prints no list rather than an empty one claiming
 * there are none, and a room the realm has not placed prints no address
 * rather than a guessed one. `readWhere` reads it back.
 */
export function formatWhere(
  name: string | null,
  exits: readonly string[],
  at: RoomId | null
): string | null {
  if (name === null) return null;
  const listed =
    exits.length === 0 ? '' : ` (Exits: ${exits.map((exit) => exit.toUpperCase()).join(',')})`;
  const address = at === null ? '' : ` (${at})`;
  return `{${name}${listed}${address}}`;
}

/**
 * `{No one}` when the room holds nobody but this character, and the names
 * comma-joined without a space otherwise, the way `@what` joins the floor.
 * Both captured (`captures/215`, `captures/216`, 2026-08-29): `{Probe}` is
 * what MegaMUD 2.1 answered with one other character standing there, which is
 * the frame the analogy had predicted; the join between several names is the
 * analogy still, since only one was ever in the room. Who is named is the
 * caller's decision, stated there.
 */
export function formatWho(names: readonly string[]): string {
  return names.length === 0 ? '{No one}' : `{${names.join(',')}}`;
}

/**
 * `{newbie manual,large sign}` — the floor, comma-joined without a space —
 * and `{Nothing}` for a bare one. Both captured: the empty answer arrived on
 * 2026-08-29 (`captures/218`) once the MegaMUD had been stepped onto a floor
 * with nothing on it, since its own room holds two fixtures nothing will lift.
 */
export function formatWhat(items: readonly string[]): string {
  return items.length === 0 ? '{Nothing}' : `{${items.join(',')}}`;
}

/**
 * A leader's line telling every follower to do `command`: said to the room,
 * read by each follower's client as `@party` (`Remotes`, MegaMUD's the same).
 */
export function partyLine(command: string): string {
  return saidRemote('party', command);
}

/** A remote said to the room, `.@abil 134`: every member standing there answers. */
export function saidRemote(name: RemoteName, argument: string): string {
  return `.@${name} ${argument}`;
}

/**
 * `{no}`, or `{yes: N}` with the count carried.
 *
 * `{yes: 1}` and `{no}` are captured (2026-08-29, `captures/217`): one
 * copper ring in the other client's hands, `@have copper ring` → `{yes: 1}`
 * and `@have ring` → `{no}`, so the full name answers and a word from inside
 * it does not. A count above one is answered in the same frame (the user,
 * 2026-11-08: Brakkle held two waterskins and `@have waterskin` sent nothing),
 * and `readRemoteReply` reads any figure in it.
 */
export function formatHave(count: number): string {
  return count === 0 ? '{no}' : `{yes: ${count}}`;
}

/**
 * What `@stoppers` asks about, by realm row id in the asker's order: the
 * items that stop the spell carried, and the items whose use casts its ward,
 * which stop it only for a member whose own wards are used.
 */
export interface StoppersAsked {
  items: number[];
  wards: number[];
}

/** `@stoppers 1180;710` written: the ward items after a `;`, left off where there are none. */
export function formatStoppersAsked(asked: StoppersAsked): string {
  const items = asked.items.join(',');
  return asked.wards.length === 0 ? items : `${items};${asked.wards.join(',')}`;
}

/**
 * `@stoppers 690,691,1181,3609` or `@stoppers 1180;710` read, or null where
 * either list is not a list of numbers or the two are empty.
 */
export function readStoppersAsked(argument: string | null): StoppersAsked | null {
  if (argument === null) return null;
  const [items = '', wards = '', ...rest] = argument.split(';');
  if (rest.length > 0) return null;
  const ids = (list: string): number[] | null => {
    if (list.trim() === '') return [];
    const words = list.split(',').map((word) => word.trim());
    return words.some((word) => !/^\d+$/.test(word)) ? null : [...new Set(words.map(Number))];
  };
  const asked = { items: ids(items), wards: ids(wards) };
  if (asked.items === null || asked.wards === null) return null;
  if (asked.items.length + asked.wards.length === 0) return null;
  return { items: asked.items, wards: asked.wards };
}

/**
 * `{yes: 690}` for the first of the asked rows a listed pack holds, in the
 * asker's order, the ward items only where `wardsUsed`, else `{no}`:
 * `@have`'s frame with the row id in place of the count, since the asker
 * wants to know which. `{no wards}` where ward items were asked and are not
 * used, so the asker buys a worn one rather than a ward item. Null for a
 * pack nobody has listed, which is not `{no}`: the responder says so instead.
 */
export function formatStoppers(
  carrying: readonly number[] | null,
  asked: StoppersAsked,
  wardsUsed: boolean
): string | null {
  if (carrying === null) return null;
  const counted = wardsUsed ? [...asked.items, ...asked.wards] : asked.items;
  const held = counted.find((id) => carrying.includes(id));
  if (held !== undefined) return `{yes: ${held}}`;
  return wardsUsed || asked.wards.length === 0 ? '{no}' : '{no wards}';
}

/** How many of the realm's recent deaths `@death` tells (the user, 2026-10-29). */
const DEATHS_TOLD = 3;

/**
 * `{2026-10-30 1:49AM - 7/773, 2026-10-28 7:03PM - 1/297}`: the newest
 * `DEATHS_TOLD` rows as the realm listed them, newest first, with the date
 * written year first and the killer left out. `{none}` for no deaths.
 */
export function formatDeaths(deaths: readonly RecentDeath[]): string {
  if (deaths.length === 0) return '{none}';
  const told = deaths
    .slice(0, DEATHS_TOLD)
    .map(
      (death) =>
        `${death.year}-${twoDigits(death.month)}-${twoDigits(death.day)} ` +
        `${death.hour}:${twoDigits(death.minute)}${death.half ?? ''} - ${death.map}/${death.room}`
    );
  return `{${told.join(', ')}}`;
}

/**
 * The ability ids an `@abil` asks about: `@abil 126` or `@abil 126 130`
 * (commas too), `[]` for a bare `@abil`, null when any word is not an id.
 */
export function readAbilAsked(argument: string | null): number[] | null {
  const words = (argument ?? '').split(/[\s,]+/).filter((word) => word.length > 0);
  const ids = words.map((word) => (/^\d+$/.test(word) ? Number(word) : null));
  return ids.every((id): id is number => id !== null) ? [...new Set(ids)] : null;
}

/** One ability `@abil` tells: the realm's name where known, the sum, and the steps that set it. */
export interface ToldAbility {
  id: number;
  name: string | null;
  /** What the listing says it sums to; null where an incomplete listing leaves it out. */
  value: number | null;
  /** The quest steps that set the counter to `value`, in the quest book's words. Several when the realm writes several. */
  setBy: readonly string[];
  /**
   * The next rank and the steps that reach it, `done` where the quest has no
   * rank past `value`, or null where that is not known (no quest counts the
   * id, or the rank is unknown).
   */
  next: { rank: number; steps: readonly string[] } | 'done' | null;
}

/**
 * `{GoodQuest(126) - 5 (ask Commander Markus letter) -> 6 (ask Markus box),
 * Rune(130) - 0}` (the user, 2026-10-31 and 2026-11-08): each ability as `abil`
 * prints it, its sum, the step that set it where a quest step did, and the
 * next rank with its steps, or `-> (DONE)` past the quest's last rank;
 * `unknown` for a sum the listing did not reach. Cut to `room` characters
 * with `+N more`, so the frame always closes.
 * `{none}` for nothing to tell.
 */
export function formatAbilities(told: readonly ToldAbility[], room: number): string {
  if (told.length === 0) return '{none}';
  const rank = (at: number | string, steps: readonly string[]): string =>
    steps.length === 0 ? `${at}` : `${at} (${steps.join(' or ')})`;
  const one = ({ id, name, value, setBy, next }: ToldAbility): string => {
    const head = `${name ?? ''}(${id}) - ${rank(value ?? 'unknown', setBy)}`;
    if (next === null) return head;
    return `${head} -> ${next === 'done' ? '(DONE)' : rank(next.rank, next.steps)}`;
  };
  const rows = told.map(one);
  const body = (count: number): string => {
    const left = rows.length - count;
    return `{${rows.slice(0, count).join(', ')}${left > 0 ? ` +${left} more` : ''}}`;
  };
  let shown = 1;
  while (shown < rows.length && body(shown + 1).length <= room) shown += 1;
  return body(shown);
}

/**
 * `@party`'s answer where its line ran a quest step: `{ok: abil 126 12 -> 13}`,
 * the counter before the step and after it (Ray, 2026-12-22). Ours: MegaMUD
 * answers `@party` with nothing. A figure the realm did not state is `unknown`.
 */
export function formatStepAnswer(id: number, before: number | null, after: number | null): string {
  return `{ok: ${abilityAsk(id)} ${before ?? 'unknown'} -> ${after ?? 'unknown'}}`;
}

/**
 * `{ON: Combat,Pre(attacks),Heal,…}` then `{OFF: Nuke,Search,Melee,Hangup}` —
 * two telepaths, MegaMUD's frame with **this client's** switches in it. The
 * words are ours because the settings are: MegaMUD's `Nuke` and `Abils` have
 * no counterpart here, and answering with its words would name settings this
 * client does not have. A decision, and the decision is that the frame is
 * what another client's reader parses and the words are what a person reads.
 */
export function formatSettings(on: readonly string[], off: readonly string[]): [string, string] {
  // An empty half says so the way the rest of this file does -- `{No one}`,
  // `{none}`, `{no}` -- rather than printing a frame with nothing in it.
  const list = (names: readonly string[]): string =>
    names.length === 0 ? 'none' : names.join(',');
  return [`{ON: ${list(on)}}`, `{OFF: ${list(off)}}`];
}

/**
 * `{MANUAL: Waiting for instructions ... -Hidden}` — MegaMUD's frame: a mode
 * word, a colon, what it is doing, and a suffix for hiding. This client's
 * modes are its own — `WALK` to somewhere, `LOOP` on a named loop, `IDLE` —
 * and the suffix follows the three-state `Stealth` it models: `-Sneaking`,
 * nothing for a character known to be seen, and `-Stealth?` for one nobody
 * has said anything about. Unknown is not "not sneaking": a leader who read
 * no suffix as visible would walk a party into a lair on a guess, which is
 * the guess the three-state exists to refuse. The same decision as
 * `@settings`: the frame is theirs, the words are ours.
 */
export function formatStatus(
  mode: 'walk' | 'loop' | 'idle',
  doing: string,
  stealth: Stealth
): string {
  const word = mode === 'walk' ? 'WALK' : mode === 'loop' ? 'LOOP' : 'IDLE';
  const suffix = stealth === 'sneaking' ? ' -Sneaking' : stealth === 'unknown' ? ' -Stealth?' : '';
  return `{${word}: ${doing}${suffix}}`;
}

/**
 * What `@path` says: where the character is going and how far (todo 32).
 *
 * MegaMUD 2.1's frame, read from its disassembly (`megamud.exe`, handler at
 * `0x4afe45`), not a capture: `{<path file>[ (<title>)][ -> <to>[ (<why>)]]
 * - <n> step[s] to <go|lap end>}`. The first field is what `@loop` (or
 * `@goto`, for a walk) takes back unchanged. `steps` null is MegaMUD's `?`.
 */
export interface PathReport {
  /** The path file, a loop's name where it has none, or a walk's destination. */
  path: string;
  title: string | null;
  /** A detour's destination, and why. */
  to: string | null;
  why: string | null;
  steps: number | null;
  /** A lap counts to its end; a walk or a detour to where it goes. */
  end: 'go' | 'lap end';
}

export function formatPath(report: PathReport | null): string {
  if (report === null) return '{none}';
  const title = report.title === null ? '' : ` (${report.title})`;
  const why = report.why === null ? '' : ` (${report.why})`;
  const to = report.to === null ? '' : ` -> ${report.to}${why}`;
  const steps = report.steps ?? '?';
  return `{${report.path}${title}${to} - ${steps} step${steps === 1 ? '' : 's'} to ${report.end}}`;
}

const PATH_FRAME =
  /^\{(?<head>.+?)(?: -> (?<to>.+?))? - (?<steps>\d+|\?) steps? to (?<end>go|lap end)\}$/;

/**
 * `formatPath` read back, from the right, so a name holding a colon or
 * brackets stays whole. A path file has no space, so a head with one is a
 * name or a destination and is kept whole too.
 */
function readPath(text: string): PathReport | null {
  const frame = PATH_FRAME.exec(text);
  if (!frame?.groups) return null;
  const head = /^(?<path>\S+) \((?<title>.*)\)$/.exec(frame.groups['head']!);
  const to = frame.groups['to'];
  const detour = to === undefined ? null : /^(?<to>.+) \((?<why>[^()]*)\)$/.exec(to);
  const steps = frame.groups['steps']!;
  return {
    path: head?.groups?.['path'] ?? frame.groups['head']!,
    title: head?.groups?.['title'] ?? null,
    to: detour?.groups?.['to'] ?? to ?? null,
    why: detour?.groups?.['why'] ?? null,
    steps: steps === '?' ? null : Number(steps),
    end: frame.groups['end'] === 'go' ? 'go' : 'lap end'
  };
}

/**
 * What `@loop` and `@goto` did, answered in MegaMUD's words (todo 32): `{ok}`,
 * `{failed}` (matched, and refused), or `{unknown - "<name>"}`, which a
 * several-way match follows with its candidates, each spelled so sending it
 * back picks out that one.
 */
export type MoveAnswer =
  | { kind: 'ok' }
  | { kind: 'failed' }
  | { kind: 'unknown'; request: string; candidates: readonly string[] };

const UNKNOWN = /^\{unknown - "(?<request>.*?)"(?:: (?<list>.+?))?(?: \+(?<more>\d+) more)?\}$/;

/**
 * The answer in at most `room` characters: the candidates that fit whole, in
 * order, and `+N more` for the rest. Never splits a candidate.
 */
export function formatMoveAnswer(answer: MoveAnswer, room: number): string {
  switch (answer.kind) {
    case 'ok':
      return '{ok}';
    case 'failed':
      return '{failed}';
    case 'unknown': {
      const { candidates } = answer;
      // A request too long for the line is cut, so even the bare frame closes.
      const bare = `{unknown - ""${candidates.length > 0 ? ` +${candidates.length} more` : ''}}`;
      const head = `{unknown - "${answer.request.slice(0, Math.max(0, room - bare.length))}"`;
      let shown = 0;
      const body = (count: number): string => {
        const left = candidates.length - count;
        const list = count === 0 ? '' : `: ${candidates.slice(0, count).join('; ')}`;
        return `${head}${list}${left > 0 ? ` +${left} more` : ''}}`;
      };
      while (shown < candidates.length && body(shown + 1).length <= room) shown += 1;
      return body(shown);
    }
    default: {
      const never: never = answer;
      return never;
    }
  }
}

/**
 * `on` or `off`, the word MegaMUD's `@auto-*` remotes take, as true or false;
 * anything else is null and changes nothing.
 */
export function parseOnOff(argument: string | null): boolean | null {
  const word = argument?.trim().toLowerCase();
  return word === 'on' ? true : word === 'off' ? false : null;
}

/**
 * The address out of an extended remote's **argument** — `@comeback-room
 * 1/2150` — or null.
 *
 * Bare rather than braced: braces wrap an *answer*, and this is what a command
 * carries. Parse, do not validate: the caller gets a pair of numbers or
 * nothing, and never a string it has to re-read.
 */
export function parseRoomAddress(argument: string | null): { map: number; room: number } | null {
  if (argument === null) return null;
  const match = /^\s*(\d{1,6})\s*\/\s*(\d{1,6})\s*$/.exec(argument);
  if (!match) return null;
  return { map: Number(match[1]), room: Number(match[2]) };
}

/** The realm's own `Races` column names, its `AGL` and `CHM` spelled as they read. */
const STAT_KEYS: Readonly<Record<TrainedAttribute, string>> = {
  strength: 'STR',
  intellect: 'INT',
  willpower: 'WIL',
  agility: 'AGI',
  health: 'HEA',
  charm: 'CHA'
};

/** The three `@stats` carries past the six, each left out when the sheet has not said it. */
const SHEET_KEYS = { level: 'LVL', traps: 'TRA', picklocks: 'PIC' } as const;

/**
 * `{STR=60,INT=45,WIL=50,AGI=55,HEA=45,CHA=40,LVL=12,TRA=40,PIC=35}` — the
 * answer to `@stats`.
 *
 * **Ours, not captured**: no MegaMUD remote states attributes, so the frame is
 * `@health`'s (`{HP=600/600,MA=516/516}`) — braces, `KEY=value`, comma-joined
 * — which keeps it apart from chat and from every other reply `parseRemoteReply`
 * reads. The stat screen's field order, then the level, Traps and Picklocks a
 * leader chooses who goes at a trap or a door by (todo 86).
 *
 * **All six or nothing**: one sheet states them together, so a gap is a sheet
 * not yet read, and a partial answer would read as the whole of one. The last
 * three are left out when unknown, and read back as unknown (`readStats`).
 */
export function formatStats(stats: SheetFigures): string | null {
  const sheet = memberSheetOf(stats);
  if (sheet === null) return null;
  return `{${sheetFields(sheet)
    .map(([key, value]) => `${key}=${value}`)
    .join(',')}}`;
}

/**
 * A sheet's fields as `@stats` sends them, key and figure, in order: the reply
 * written, and the phone's Chat drawing a reply it read as a grid.
 */
export function sheetFields(sheet: MemberSheet): Array<readonly [string, number]> {
  const fields: Array<readonly [string, number]> = TRAINED_ATTRIBUTES.map(
    (attribute) => [STAT_KEYS[attribute], sheet[attribute]] as const
  );
  for (const [field, key] of Object.entries(SHEET_KEYS)) {
    const value = sheet[field as keyof typeof SHEET_KEYS];
    if (value !== null) fields.push([key, value]);
  }
  return fields;
}

/** What a sheet is made from: the stat screen's figures, each null while unread. */
export type SheetFigures = Readonly<
  Record<TrainedAttribute | keyof typeof SHEET_KEYS, number | null>
>;

/** The figures as a member's sheet, or null while any of the six is unknown (all six or nothing). */
export function memberSheetOf(stats: SheetFigures): MemberSheet | null {
  const six: Partial<Record<TrainedAttribute, number>> = {};
  for (const attribute of TRAINED_ATTRIBUTES) {
    const value = stats[attribute];
    if (value === null) return null;
    six[attribute] = value;
  }
  return {
    ...(six as Record<TrainedAttribute, number>),
    level: stats.level,
    traps: stats.traps,
    picklocks: stats.picklocks
  };
}

/** `formatStats` read back: the member's sheet, or null for any other shape. */
function readStats(text: string): MemberSheet | null {
  if (!/^\{[A-Z]{3}=-?\d+(?:,[A-Z]{3}=-?\d+)*\}$/.test(text)) return null;
  const fields = new Map(
    text
      .slice(1, -1)
      .split(',')
      .map((pair) => pair.split('=') as [string, string])
  );
  const figure = (key: string): number | null => {
    const value = fields.get(key);
    return value === undefined ? null : Number(value);
  };
  return memberSheetOf({
    strength: figure(STAT_KEYS.strength),
    intellect: figure(STAT_KEYS.intellect),
    willpower: figure(STAT_KEYS.willpower),
    agility: figure(STAT_KEYS.agility),
    health: figure(STAT_KEYS.health),
    charm: figure(STAT_KEYS.charm),
    level: figure(SHEET_KEYS.level),
    traps: figure(SHEET_KEYS.traps),
    picklocks: figure(SHEET_KEYS.picklocks)
  });
}

/** `{mudengine 0.5.0}`, in the shape of `{MegaMMUD 2.1}`. */
export function formatVersion(client: string, version: string): string {
  return `{${namedClient(client, version)}}`;
}

/** A `@version` answer as a player's record keeps it: `mudengine 0.14.1`. */
export function namedClient(client: string, version: string): string {
  return `${client} ${version}`;
}

/** Whether a player's kept `@version` answer (`namedClient`) named `client`. */
export function namesClient(named: string | null, client: string): boolean {
  return named?.split(' ')[0]?.toLowerCase() === client.toLowerCase();
}

/**
 * Which remotes one player may use, and on what grounds.
 *
 * ## Why the grounds are gone
 *
 * There were three of them until 2026-08-29 — `named`, `party`, `gang` — and a
 * ground was a reason somebody was allowed **everything**. That is the shape
 * this replaced, and the reason is that the two questions people actually ask
 * are per command:
 *
 * - *"my gang may ask where I am; nobody may run a command on me"* was
 *   inexpressible. `gang` granted `@do` along with `@where`.
 * - *"everybody in the gang except Rend"* was inexpressible too, because a
 *   ground had no per-person exception and a block was all-or-nothing.
 *
 * So permission is now stated **per remote, per player**, with two lists behind
 * it — one for the gang, one for the party.
 *
 * ## The party is a list, and it was never a ground
 *
 * `PARTY` was a *ground* until 2026-08-29 and was dropped, because a ground
 * allowed somebody **everything** and a party is a group anybody can invite
 * anybody into: it was a permission anybody could grant themselves by sending
 * an invitation. It comes back (2026-09-02) as a **list**, which is a different
 * object and answers that objection rather than ignoring it:
 *
 * - It grants named commands and never all of them, and the shipped default is
 *   **three**: `@health` and `@bless-expired`, both facts about this character's
 *   own body that the party listing already states more coarsely, and neither
 *   of which does anything to it; and `@heal`, one party heal on request —
 *   nothing while `spells.healParty` is off, and one cast per heal cooldown
 *   above the mana floor while it is on. Four more were on that list and came off on
 *   review — `RemotesConfig.party` has each one's reason, and the short
 *   version is that `@where` and `@status` say *where to find me* and `@wait`
 *   stops the character's lap with no deadline.
 * - It is gated on having **joined**, not on having been invited. An offer
 *   nobody accepted is not membership, which is half the hole the ground had.
 *   The other half is open and is written down rather than glossed: on this
 *   realm following somebody is how a party is joined, and whether the server
 *   honours an uninvited `follow` has never been asked of the wire
 *   (`npm run probe:party`). That is why the default is two facts about this
 *   character's own body and one heal bounded by the heal's own limits,
 *   rather than a membership test anybody can pass.
 * - `deny` on a player still beats it, so *"the party, except Rend"* is
 *   expressible where it was not on a ground.
 *
 * Anybody widening it past that is doing so by name, on a screen that says
 * whose typing it lets move this character.
 *
 * ## Three places a grant can come from, and one that outranks them all
 *
 * For one sender and one remote, in this order:
 *
 * 1. **`deny` on that player** — refused, whatever else says otherwise. This is
 *    what makes "the gang, except Rend" expressible, and it is checked first
 *    and unconditionally for the same reason the old block list was: a
 *    permission somebody else can hand out must not be able to lift it.
 * 2. **`allow` on that player** — allowed, whether or not they are in the gang.
 * 3. **the gang list**, if the asker is in this character's gang.
 * 4. **the party list**, if the asker has joined this character's party.
 *
 * The gang is read before the party only so a verdict names the standing
 * relationship rather than the transient one; both grant, and neither can
 * lift a `deny`.
 *
 * Anything else is refused. **Everything is off until somebody says otherwise**
 * — an absent player is an empty grant, and an empty list grants nothing —
 * which is the only honest default for a channel whose whole risk is who is on
 * the other end.
 *
 * ## The gang list is one list, and it is about *this character's* gang
 *
 * Not a map keyed by gang name. A character is in one gang at a time and the
 * card that edits this shows that gang, so a second key would be a distinction
 * the surface cannot make. The consequence is stated rather than hidden: a
 * character that **leaves Valor and joins Doom hands Doom the same list**, so
 * the Gang card names the gang the list currently applies to on every draw, and
 * `Remotes` says the gang out loud in every notice it writes about one.
 *
 * A member who leaves loses the grant the moment the roster says so, because
 * nothing is copied onto them: membership is evaluated per command from
 * `RemoteEvidence`, so "they are no longer in the gang" and "they no longer
 * have the gang's remotes" are the same fact rather than two that can drift.
 *
 * ## What says who is in a gang
 *
 * **A gangpath does not establish that its sender is in this gang**, which is
 * the tempting shortcut and is wrong twice over:
 *
 * - This character's *own* outgoing gangpath comes back as a third-person line
 *   naming itself — `bg crit` -> `Kaverin gangpaths: crit`, captures/068 — so
 *   the channel does not even establish that the speaker is somebody else.
 * - An admin ghosting a gangpath produces a line the pattern's own non-capturing
 *   prefix makes byte-identical to a real one downstream (`patterns.ts`, and
 *   docs/greatermud/communication.md for the prefix; not observed on the wire).
 *
 * There is also **no gang roster command**: `Broadgang` (`bg`, `gb`) is the only
 * gang verb in the server's own command table, confirmed against
 * docs/greatermud/commands.md and `src/shared/commands.ts`.
 *
 * What there *is*, and what is read (2026-08-28): a `who` row names a gang
 * behind its title — `Squire  of EyeExploredDora`, behind a double space —
 * and a `look <player>` answers `[ Nester TheDupe ] (Old Guard)`; 13 corpus
 * files across 15 gangs, and the two agree where both appear. Both land on
 * the realm roster (`Adventurer.gang`), and **this character's own row is on
 * that roster too**, which is what makes a comparison possible without a
 * self-`look`. `evidenceAbout` (`RemoteEvidence.ts`) compares the two rows.
 *
 * The gang list therefore grants only when both rows have named the same gang,
 * and evaluates to *unresolved* while either is unknown — never to a grant. The
 * project's standing rule applied to a permission: **unknown is never the
 * reassuring answer**, and here the reassuring answer is the one that lets a
 * stranger through. A refusal says the ground was unresolved so somebody who
 * configured the gang list is told what would settle it.
 */

/**
 * The standing decision about one remote for one player, as a form states it.
 *
 * `allow` and `deny` are what somebody clicked. `unset` is the absence of a
 * decision and is not a third thing anybody configures — it is what every pair
 * starts as, and what falls through to the gang list.
 *
 * **The one place the union is spelled.** The flyout's three buttons, the IPC
 * payload, the editor that writes it and the handler that validates it all read
 * `RemoteStance` from here — the alternative was the same three string literals
 * written out in five files, each type-checking on its own while the
 * hand-rolled validator in main silently refused a fourth. That is the
 * `GUARD_FIELDS`/`readField` shape, and `isRemoteStance` is the runtime half so
 * the two cannot drift.
 */
export const REMOTE_STANCES = ['allow', 'deny', 'unset'] as const;

export type RemoteStance = (typeof REMOTE_STANCES)[number];

/** Whether a value off the wire or out of a form is a stance this client knows. */
export function isRemoteStance(value: unknown): value is RemoteStance {
  return typeof value === 'string' && (REMOTE_STANCES as readonly string[]).includes(value);
}

/** Whether a value off the wire or out of a form is a remote this client knows. */
export function isRemoteName(value: unknown): value is RemoteName {
  return typeof value === 'string' && (REMOTE_NAMES as readonly string[]).includes(value);
}

/**
 * What one player may and may not ask for.
 *
 * Two lists rather than a map from remote to stance, because that is the shape
 * a person reads in their own options file: *"Soul may ask these, and may never
 * ask those"*. `unset` is simply absence from both, which is why it needs no
 * spelling on disk — and a name in both lists is resolved by `deny` winning,
 * the same precedence the old block list had.
 */
export interface RemoteGrant extends PeerGrant {
  allow: RemoteName[];
  deny: RemoteName[];
  /**
   * *Allow all* (the user, 2026-10-31): every remote this client answers or
   * acts on, those added by a later build included, without naming them.
   * `deny` still wins, and the two standing refusals are still granted only
   * by name. Absent on disk reads as off.
   */
  allowAll: boolean;
  /**
   * Send `invite <name>` when they are in the room with this character (todo
   * 851, `AutoInvite`). Not a remote: it answers no request, so it is not in
   * either list. Absent on disk reads as off.
   */
  autoInvite: boolean;
}

/** An empty grant: the state every name starts in, and the one nothing is allowed by. */
export const NO_GRANT: RemoteGrant = {
  allow: [],
  deny: [],
  allowAll: false,
  autoInvite: false,
  ...NO_PEER_GRANT
};

/** The most players a character's permissions name: a save of the settings page keeps no more. */
export const MOST_PLAYER_GRANTS = 256;

/** Whether a grant says nothing, so its name is dropped from `players` rather than kept empty. */
export function grantIsEmpty(grant: RemoteGrant): boolean {
  return (
    grant.allow.length === 0 &&
    grant.deny.length === 0 &&
    !grant.allowAll &&
    !grant.autoInvite &&
    peerGrantIsEmpty(grant)
  );
}

/**
 * How access is configured, mirrored from `RemotesConfig` so this module stays
 * dependency-free and the decision can be tested against a literal.
 */
export interface RemoteAccess {
  /** Remotes anybody in this character's gang may use. */
  gang: readonly RemoteName[];
  /** Remotes anybody who has **joined this character's party** may use. */
  party: readonly RemoteName[];
  /** Per player, keyed by the **lower-cased** name, like `PlayerRegistry`. */
  players: Readonly<Record<string, RemoteGrant>>;
}

/**
 * What is known about the asker at the moment they asked.
 *
 * Passed in rather than looked up so the decision below is pure: the same
 * inputs give the same verdict, which is what makes it testable without a
 * session, a socket or a tracker.
 *
 * `inGang` is `null` rather than `false` for the reason the whole codebase
 * distinguishes null from zero — an unknown membership is *absence*, and a
 * `false` here is the client claiming to know somebody is not in its gang.
 * `evidenceAbout` (`RemoteEvidence.ts`) produces `false` only when both this character's row
 * and the asker's were written in full by a listing and name different gangs
 * (or none); anything less said is `null`.
 */
export interface RemoteEvidence {
  /** In this character's gang, or `null` while nothing has said. See the note above. */
  inGang: boolean | null;
  /**
   * On this character's party listing, having **joined** it.
   *
   * Two states rather than three, and the asymmetry with `inGang` is the
   * point: a gang is learned from a `who` row that may never have been read,
   * so *nobody has said* is a real state there. The party roster is this
   * client's own maintained listing — `party` establishes it and the server's
   * own `joins`/`leaves` sentences keep it true — so a name that is not on it
   * is a name that is not in the party, which is a fact rather than a gap.
   *
   * An outstanding invitation is **not** membership: `invited` is an offer
   * nobody has accepted, and treating it as a grant would let anybody hand
   * themselves this character's party remotes by typing `invite`.
   */
  inParty: boolean;
}

/**
 * What the access rules said, and why.
 *
 * The *why* is not decoration. A refusal that says only "no" leaves somebody
 * unable to tell a deny from an unconfigured client from a gang that could not
 * be evaluated, and those need three different actions from them. Every branch
 * below therefore names its ground, and `Remotes` says it out loud.
 */
export type RemoteVerdict =
  | { allowed: true; because: 'player' | 'gang' | 'party' }
  | { allowed: false; because: 'denied' }
  | {
      allowed: false;
      because: 'not-granted';
      /**
       * True when the gang list carries this remote and nothing has yet said
       * whether the asker shares this character's gang — so the refusal can
       * name what would settle it instead of reading as "you are a stranger".
       */
      gangUnresolved: boolean;
      /**
       * True when the party list carries this remote and the asker is not on
       * the party listing — so the refusal says *you are not in my party*
       * rather than *you are a stranger*, which are two different things to
       * somebody who was in it a minute ago.
       */
      notInParty: boolean;
    };

/** The grant a name is filed under, or an empty one. Case-insensitive, like the registry. */
export function grantFor(access: RemoteAccess, from: string): RemoteGrant {
  return access.players[from.trim().toLowerCase()] ?? NO_GRANT;
}

/** Names are compared case-insensitively: the server is inconsistent about case. */
function has(list: readonly RemoteName[], name: RemoteName): boolean {
  return list.includes(name);
}

/** One remote put on exactly one of the two lists, or taken off both. */
export function withStance(
  grant: RemoteGrant,
  remote: RemoteName,
  stance: RemoteStance
): RemoteGrant {
  const allow = grant.allow.filter((entry) => entry !== remote);
  const deny = grant.deny.filter((entry) => entry !== remote);
  return {
    ...grant,
    allow: stance === 'allow' ? [...allow, remote] : allow,
    deny: stance === 'deny' ? [...deny, remote] : deny
  };
}

/**
 * *Allow all* or *Clear all* on one player. Allow all sets the flag and drops
 * the names it covers and every deny; a standing refusal granted by name
 * stays, since the flag never grants one. Clear takes everything off.
 */
export function withAll(grant: RemoteGrant, stance: 'allow' | 'unset'): RemoteGrant {
  return stance === 'allow'
    ? {
        ...grant,
        allowAll: true,
        allow: grant.allow.filter((name) => !coveredByAll({ allowAll: true }, name)),
        deny: []
      }
    : { ...grant, allowAll: false, allow: [], deny: [] };
}

/** Whether *Allow all* covers `name`: one this client answers or acts on, never a standing refusal. */
export function coveredByAll(grant: Pick<RemoteGrant, 'allowAll'>, name: RemoteName): boolean {
  return grant.allowAll && isActionable(name);
}

/** Whether a player's own grant allows `name`: by name, or by *Allow all*. */
export function grantAllows(grant: RemoteGrant, name: RemoteName): boolean {
  return has(grant.allow, name) || coveredByAll(grant, name);
}

/**
 * What this player's own entry says about one remote, ignoring the gang.
 *
 * The flyout's three buttons show *the decision somebody made*, not the
 * verdict — those are different, and conflating them is how a person clicks
 * Allow on somebody the gang already covered and sees nothing change.
 */
export function stanceFor(access: RemoteAccess, from: string, name: RemoteName): RemoteStance {
  const grant = grantFor(access, from);
  if (has(grant.deny, name)) return 'deny';
  if (has(grant.allow, name)) return 'allow';
  return 'unset';
}

/**
 * May this player use this remote?
 *
 * Pure, and the single place the question is answered — `Remotes` calls it and
 * does not re-derive any part of it, so the flyout showing somebody as allowed
 * and the engine answering them cannot disagree.
 *
 * The order is load-bearing and is asserted by the tests: deny beats
 * everything, then the player's own allow, then the gang. **There is no ground
 * meaning "everybody"**, and the absence is deliberate: it is not a reason, it
 * is the absence of a gate.
 */
export function judgeRemote(
  from: string,
  name: RemoteName,
  access: RemoteAccess,
  evidence: RemoteEvidence
): RemoteVerdict {
  const grant = grantFor(access, from);

  // First and unconditionally. A deny is about one person, by name, on purpose.
  if (has(grant.deny, name)) return { allowed: false, because: 'denied' };
  if (grantAllows(grant, name)) return { allowed: true, because: 'player' };

  const fromGang = has(access.gang, name);
  if (fromGang && evidence.inGang === true) return { allowed: true, because: 'gang' };

  const fromParty = has(partyGrant(access), name);
  if (fromParty && evidence.inParty) return { allowed: true, because: 'party' };

  return {
    allowed: false,
    because: 'not-granted',
    gangUnresolved: fromGang && evidence.inGang === null,
    notInParty: fromParty && !evidence.inParty
  };
}

/**
 * Could this sender use **anything** at all?
 *
 * Not a shortcut for `judgeRemote` — it answers a different question, and only
 * one caller has it: whether a command that arrived on a channel this client
 * never answers on is worth reporting. An untrusted stranger gossiping
 * `@health` at the whole realm must not produce a notice on every mudengine
 * character logged in, once per line, for free.
 *
 * A `deny` does not subtract here: somebody with one remote allowed and one
 * denied is still somebody this character has a relationship with, and their
 * attempts are worth seeing.
 */
export function reachableBy(from: string, access: RemoteAccess, evidence: RemoteEvidence): boolean {
  const grant = grantFor(access, from);
  if (grant.allow.length > 0 || grant.allowAll) return true;
  if (evidence.inParty && access.party.length > 0) return true;
  return evidence.inGang === true && access.gang.length > 0;
}

/**
 * Whether this client could ever answer a remote, whatever the permissions say.
 *
 * `refused` and `unread` never round-trip — the first is a standing refusal
 * this client makes on its own account and the second has no captured reply
 * format — so granting one buys nothing. The settings surfaces show all
 * {@link REMOTE_NAMES} and make only these toggleable, and "allow all" means
 * all of these: a permission that cannot take effect is one somebody sets and
 * waits to see work.
 */
export function isActionable(name: RemoteName): boolean {
  const support = REMOTES[name].support;
  return support === 'answered' || support === 'acted';
}

/**
 * Every remote this client answers or acts on, in the vocabulary's own order:
 * what the gang's and the party's *Allow all* write by name. A player's is the
 * `allowAll` flag (`coveredByAll`).
 */
export const ACTIONABLE_REMOTES: readonly RemoteName[] = REMOTE_NAMES.filter(isActionable);

/** What a remote heard with the master switch off does beyond a reply (`heardSwitchedOff`). */
const HEARD_SWITCHED_OFF: ReadonlySet<RemoteName> = new Set<RemoteName>([
  'join',
  'invite',
  'auto-all',
  'update',
  'update-available'
]);

/**
 * Whether a granted remote is answered or acted on while automation's master
 * switch is off (Ray, 2026-12-09): a question, the party's `@join` and
 * `@invite`, `@auto-all`, which turns the switch back on, and the client's
 * own update (`@update`, `@update-available`). A member with
 * automation off still answers its leader and stays in the party; a remote
 * that moves, fights or handles items waits for the switch, and that is said.
 */
export function heardSwitchedOff(name: RemoteName): boolean {
  return REMOTES[name].support === 'answered' || HEARD_SWITCHED_OFF.has(name);
}

/**
 * What a member who left the party within `tuning.remotes.leftPartyMs` may still
 * send on a party grant (todo 20261023-1950-01): the realm drops a held member
 * as the leader steps off, before its `@comeback` arrives (Killa, 2026-10-24).
 */
export const PACING_REMOTES: readonly RemoteName[] = [
  'wait',
  'ok',
  'held',
  'comeback',
  'comeback-room'
];

/**
 * What joining the party grants whatever the lists say (the user, 2026-10-25:
 * "if the party leader invites someone and it is accepted, it is understood
 * that comeback is allowed"): a held member asking the leader back to it, by
 * the trail or to its room. A deny by name still refuses it. And a light for
 * a member standing in the dark (the user, 2026-12-04). And the client's
 * update: a member's word that one waits for the leader, and the leader's
 * word to use it, acted on only from the leader followed (Ray, 2026-12-09:
 * "backfill to allow all characters"). And the words a member's client sends
 * the party on its own that only pace, ask or answer (Ray, 2026-12-14: "@wait
 * should automatically be granted to the party"): a follower's `@wait`,
 * `@held` and `@ok`, a member's `@heal`, `@blind`, `@diseased` (issue 22),
 * `@poisoned`
 * and `@bless-expired`, and the leader's questions on a join and before a
 * stopper is handed (`@health`,
 * `@version`, `@stats`, `@stoppers`, `@have`, `@wealth`). Off it: the door
 * hands (`BarrierRemotes`), `@where` (`MemberWhere`), and `@do` and `@party`,
 * which run any command.
 */
export const PARTY_GRANTS: readonly RemoteName[] = [
  ...PACING_REMOTES,
  'light',
  'update',
  'update-available',
  'heal',
  'blind',
  'diseased',
  'poisoned',
  'bless-expired',
  'health',
  'version',
  'stats',
  'stoppers',
  'have',
  'wealth',
  // The leader's check that a member has a quest step (`QuestMemberCheck`, Ray, 2026-12-27).
  'abil'
];

/** What a joined member may ask for: the party list and what joining grants. One reading for the judge and the flyout. */
export function partyGrant(access: Pick<RemoteAccess, 'party'>): RemoteName[] {
  return [...new Set([...access.party, ...PARTY_GRANTS])];
}

/**
 * Whether a grant can carry `name`: one this client answers, or one of the
 * two standing refusals (`@relog`, `@panic!`), which a grant lets through
 * only while `remotes.allowRelogAndPanic` is on (todo 118). *Allow all* never
 * grants those two: each is granted by name.
 */
export function isGrantable(name: RemoteName): boolean {
  return isActionable(name) || REMOTES[name].support === 'refused';
}

/** Every remote a grant may carry, in the vocabulary's own order. */
export const GRANTABLE_REMOTES: readonly RemoteName[] = REMOTE_NAMES.filter(isGrantable);

/**
 * Whether `name` is decided by the grants: an actionable remote always, a
 * standing refusal only while `letThrough` (`allowRelogAndPanic`) is on.
 * Otherwise the table answers it for everyone.
 */
export function judgedByGrant(name: RemoteName, letThrough: boolean): boolean {
  return isActionable(name) || (letThrough && REMOTES[name].support === 'refused');
}

/**
 * MegaMUD's `[on / off]` remotes that are an automation switch here, and the
 * switch each writes (`Remotes.switchByRemote`). One row per remote; the
 * remote's row in `REMOTES` says `acted`, which `Remotes.*.test.ts` holds for
 * every key here.
 */
export const SWITCH_REMOTES = {
  'auto-all': 'automation',
  'auto-combat': 'combat',
  'auto-sneak': 'sneak',
  'attack-last': 'attackLast'
} as const satisfies Partial<Record<RemoteName, AutomationSwitch>>;

export type SwitchRemote = keyof typeof SWITCH_REMOTES;

/** `SWITCH_REMOTES`' names, for the sender's side (`RemoteAnswers`). */
export const SWITCH_REMOTE_NAMES = Object.keys(SWITCH_REMOTES) as readonly SwitchRemote[];
