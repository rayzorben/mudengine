/**
 * The pattern table.
 *
 * Ported from `megamind-client/src/main/routines/classifier.js`, which is the
 * consolidated form of the ~55 block classes in the CoffeeScript
 * `mudengine/src/blocks/`. Named capture groups are kept verbatim, because the
 * downstream state machine reads them by name and both prior clients already
 * agreed on the names.
 *
 * Ordering matters. `RULES` is evaluated top to bottom and the first match
 * wins, so the specific must precede the general: `user-hits` and `mob-hits`
 * overlap on shape, and `room-name` is deliberately last because its pattern is
 * the loosest thing here.
 *
 * Every pattern is anchored and matches *plain* text — ANSI already stripped by
 * the tokenizer. Colour never appears in a test; see `Classifier` for how it is
 * used as a confidence signal instead.
 */
import { NO_EXIT, type BlockType } from '../../shared/blocks';
import { ROOM_LIGHTS, type Afflictions } from '../../shared/character';
import { DIRECTION_NAME } from '../../shared/world';
import { escapeRegExp } from '../../shared/regex';
import { STATED_ROW_TITLES } from '../../shared/stated';
import { CHARGE_SOURCES } from '../../shared/personalSpawns';
import { TIME_LEFT } from '../../shared/timeLeft';
import { TITLES_WITH_OF } from '../../shared/titles';
import { FOUND_HIDING } from '../../shared/players';
import { OWN_RANK_LINE } from '../../shared/partyRank';

export interface Rule {
  type: BlockType;
  pattern: RegExp;
  /**
   * Which side of a combat line the `line` group names, so `Classifier` knows
   * whether to read a name off its front (`The <name> <verb> you`) or its end
   * (`You <verb> <name>`), or both (`<name> <verb> <name>`). Absent means
   * `attacker`, the only mode there used to be.
   */
  resolve?: 'attacker' | 'target' | 'both';
  /**
   * Never read inside a room's description: a frame that room prose can end
   * the same way (`smooth tunnel leads out to the east.`, captures/005:293).
   * The server writes a listing in one send, so nothing walks in or out
   * inside one (todo 826).
   */
  outsideDescription?: true;
  /**
   * Whether the leading capitalised word may stand in as the attacker when
   * neither the room nor the realm can name one. Only for lines whose grammar
   * says that word *is* a name — a player's blow, which never carries an
   * article — and never for a monster's, where the first word is `The`.
   */
  nameFallback?: boolean;
  /**
   * Matches only when the room or the realm names the attacker; otherwise the
   * table goes on to the next rule. For a frame whose shape alone cannot tell
   * a monster from anything else that ends the same way.
   */
  named?: true;
  /**
   * SGR foreground codes this line is *expected* to carry, if any. Agreement
   * raises confidence; disagreement lowers it. Never a gate.
   */
  expectColour?: number[];
}

/**
 * The opening of a status line, which ends a batch and is never folded into
 * one. Case-insensitive throughout: the batch terminator already accepted
 * `[hp=` and the two fold guards did not, and one constant cannot disagree
 * with itself. The `stat all` rule reads it as the end of its attack table.
 */
export const STATUS_LINE_START = /^\[(?:HP|H)=/i;

/**
 * The in-game status line, and the single most important pattern here.
 *
 * It is the in-game/out-of-game discriminator: nothing else distinguishes "at a
 * menu" from "in the realm" reliably. Mana is optional because a warrior has
 * none at all — a real capture is `[HP=31]:` with no `/MA=` at all — and the
 * class-dependent `KAI` variant exists for monks. `(Resting)` / `(Meditating)`
 * can appear on either side of the colon depending on version.
 *
 * **The status line is configured by the player, not fixed by the realm.**
 * Across 214 captures it takes 47 shapes (docs/capture-analysis.md §1) —
 * `[HP=498/498,MA=391/442]:`, `[HP=580/754,Need=16848293]:`,
 * `[H=100|M=50|E=200]:`, `[HP=100 MA=50 XP=200]` with no colon at all — and
 * the old pattern read 78% of them. So this is a field grammar: `HP` (or `H`)
 * first, `current` or `current/maximum`; then optionally the mana field under
 * any of its four keys, separated by `/`, `,`, `|` or a space; then whatever
 * else was switched on (`Exp=`, `Need=`, `Wealth=`, `: Need n XP`), kept
 * verbatim in `fields` for the tracker to read what it recognises and skip
 * the rest. `HP=n/n` is current *of maximum* — the number this client
 * otherwise waits on a stat sheet for, printed on every line.
 */
/**
 * The prompt, and the one thing that says the character is in the realm.
 *
 * **Health may be negative and the pattern used to refuse it.** A character on
 * its way down prints `[HP=-25/MA=26]:` and `[HP=-115/KAI=5]:` — 126 such
 * prompts across the 218 posted captures and every recorded session, all of
 * them unread, which froze the health readout at the last positive figure for
 * exactly the run of lines a player is watching it hardest. It also cost the
 * one death in the corpus its sentence: `You have been killed!` arrives glued
 * to that prompt (`tailAfterPrompt`), and a prompt that does not match has no
 * tail to peel.
 *
 * Only health takes a sign. Mana never goes negative anywhere in that corpus,
 * and a sign added where nothing has been seen is a guess.
 */
export const STATUS_LINE =
  /^\[(?:HP|H)=(?<hp>-?\d{1,6})(?:\/(?<hpMax>\d{1,6}))?(?:[/,| ]\s*(?<manaType>MA|KAI|M|K)=(?<mana>\d{1,6})(?:\/(?<manaMax>\d{1,6}))?)?(?<fields>[^\]]*?)(?:\s?\((?<stateA>Resting|Meditating)\)\s?)?\]:?(?:\s?\((?<stateB>Resting|Meditating)\))?/;

/**
 * Whether `plain` is a status line the server has finished: the colon closes
 * it, or the state omniversebbs.com writes after the colon does, and nothing
 * follows. `STATUS_LINE` accepts `]` alone, which is not a finished prompt.
 * omniversebbs.com prints `[HP=305/KAI=1]: (Resting) ` and the echo of a
 * typed key lands right after it (Yang, 2026-12-20). Read by `Paint` (frame it
 * now, unless the realm trails its state) and `TerminalFeed` (the cursor is
 * at the input point).
 */
export function isWholePrompt(plain: string): boolean {
  const text = plain.trimStart();
  const match = STATUS_LINE.exec(text);
  if (match === null || match[0].length !== text.trimEnd().length) return false;
  // The fields hold no `]`, so the last one is the bracket the colon must follow.
  return match[0].charAt(match[0].lastIndexOf(']') + 1) === ':';
}

/**
 * What a character on the ground is answered with, whatever was sent. One
 * statement, read by its `command-refused` rule and by `refusedWounded`
 * (`sheet.ts`), which sets the ground from it.
 */
export const WOUNDED_REFUSAL = /^You may not do that while you are mortally wounded!/;

/**
 * The sentence each condition begins with, and which condition it is.
 *
 * One statement of each pattern, read twice: by the rules below that type the
 * line, and by `afflictionOnset`, which answers *what does this sentence turn
 * on* for a caller holding a sentence rather than a line. Two copies of a
 * regex agree until one is edited, which is the lesson `GUARD_FIELDS` records.
 *
 * `afflictionOnset` exists because the **ending** of a condition is not always
 * one of the four sentences below it: the spell message table pairs `You are
 * blind!` with `The effects of the mummy's breath wears off!`, which is a buff
 * frame and reaches the tracker as one. Asking the table what a wear-off ends,
 * and then asking this what that spell's *start* turned on, is how a condition
 * the realm ends in its own words gets switched off. See
 * `CharacterTracker`'s `user-buff-expired` case.
 */
export const AFFLICTION_ONSETS: ReadonlyArray<{
  type: BlockType;
  condition: keyof Afflictions;
  pattern: RegExp;
}> = [
  { type: 'user-blinded', condition: 'blind', pattern: /^You are blind!$/ },
  {
    type: 'user-poisoned',
    condition: 'poisoned',
    /*
     * Three sentences, and the third is the realm's own (todo 23).
     *
     * `You feel ill.` is what **22 spells** in `spell-messages.csv` print when
     * they land — every venom, bite and poison cloud on the shipped realms —
     * paired there with `The effects of the poison wear off!`. Unlisted here
     * it was unread, and worse than unread: the *ending* matched the generic
     * buff-expiry frame, and `user-buff-expired`'s pairing asks this function
     * what the stopped spell's **start** turns on. Answering null left
     * `poisoned` at `yes` for ever, and a lap holding for it stood still at
     * full health until the run was killed.
     *
     * A full stop rather than a bang, which is what the table states.
     */
    pattern:
      /^(?:You are dizzy and disoriented from poison!|Poison burns through your veins!|You feel ill\.)$/
  },
  {
    type: 'user-diseased',
    condition: 'diseased',
    /*
     * Two sentences. The first is the corpus's; `You are diseased!` is the
     * wererat's bite on the live realm — three times in one fight
     * (`out/drive-L30-wererat.jsonl`, 2026-09-12), unread, so the condition
     * was never recorded and `spells.cures` had nothing to cure.
     */
    pattern: /^(?:You are inflicted with a hideous rotting disease|You are diseased)!$/
  },
  /*
   * `You are held!` is the server's own fallback, not a guess: when
   * `ActionFigure.CheckForHoldPerson` finds the `HoldPerson` ability but no
   * active spell effect whose row carries a `DescMessage.Line3` to print, it
   * sends this literal instead. Every *other* hold names itself in the realm's
   * own words — `You are flat on your back!`, `You are entangled!` — which is
   * message data no pattern here could enumerate, so those reach the same flag
   * through the spell message table (`CharacterTracker`'s `spell-onset` case
   * and `holdsMovement`).
   *
   * **Traced end to end 2026-09-12** (todo 24), because it had been reasoned
   * and written down and never followed through: the sentence is matched
   * against `resources/world/spell-messages.csv` by the classifier (not by the
   * `You feel …!` frame, which it does not fit), the row names its spells, the
   * realm's own row for each carries `HoldPerson` (74), and `holdsMovement`
   * answers. Held by `spell-timing.test.ts` against the shipped table *and*
   * the shipped realm, for knockdown, entangle and a net — a fixture would be
   * testing the test, since every link here is data.
   */
  {
    type: 'user-held',
    condition: 'held',
    pattern: /^(?:Your legs are paralyzed|You are held(?: by .+)?)!$/
  },
  /*
   * `You are confused!` — the start line of MajorMUD's `confusion` and `song
   * of dazzling` (`spell-messages.csv`), on the wire in three captures
   * (`captures/001`, `037`, `092`). The realm's other confusions state their
   * own start (`Your lungs are filled with spores!`) and are read through the
   * table by the `Confusion` ability, as a hold is by `HoldPerson`; the
   * ending is the table's too, so no fixed ending rule exists — see
   * `vocabulary.test.ts`.
   */
  {
    type: 'user-confused',
    condition: 'confused',
    pattern: /^You are confused!$/
  }
];

/**
 * The first line of the `st` sheet.
 *
 * Exported because `CharacterTracker` needs the same test: the sheet's lines
 * arrive once each as their own block *and* again as the `player-status`
 * batch, and a line of a listing restating what is up must never be read as
 * an effect ending. One statement of the shape, used by the batch rule that
 * opens on it and by the tracker that has to know one is open.
 */
export const PLAYER_STATUS_HEADER = /^Name:\s+[\w\s]+\s+Lives\/CP:\s+\d+\/\d+/;

/** Which condition a sentence announces the onset of, or null for any other. */
export function afflictionOnset(sentence: string): keyof Afflictions | null {
  const text = sentence.trim();
  return AFFLICTION_ONSETS.find((onset) => onset.pattern.test(text))?.condition ?? null;
}

/** The rule for one condition's onset, so the table below states it once. */
function onsetRule(condition: keyof Afflictions): Rule {
  const found = AFFLICTION_ONSETS.find((onset) => onset.condition === condition);
  /* istanbul ignore next -- the list above is exhaustive over the four keys. */
  if (!found) throw new Error(`No onset sentence for ${condition}.`);
  return { type: found.type, pattern: found.pattern };
}

/**
 * The eight compass words, off the one direction table; up and down are worded
 * apart (`upwards`, `from below`), and a monster's exit name for them is
 * `above` / `below` (`Exit.GetExitName`).
 */
const COMPASS = Object.values(DIRECTION_NAME)
  .filter((name) => name !== 'up' && name !== 'down')
  .join('|');

/** Every direction word, up and down as themselves (`Exit.GetExitName` without `inSpecial`). */
const ANY_WAY = Object.values(DIRECTION_NAME).join('|');

/** The attack titles `stat all` prints a row under, off the one table that reads them. */
const STATED_ATTACK_TITLES = Object.keys(STATED_ROW_TITLES).join('|');

/**
 * An item's name in a sentence about it. The names come from the world
 * database, and 148 of gmud.zip's 2,140 carry `-`, `'` or `.` (counted over
 * its converted items: `iron-capped staff`, `thief's kit`, `scroll of prot.
 * from evil`). Read as `[\w ]`, `You just bought iron-capped staff for 78
 * copper farthings.` and `You are now holding iron-capped staff.` went unread
 * on orohost (`logs/2026-10-04_20-37-18_soul:549`): the buy was never
 * confirmed, and the session logs of 2026-10-04 and 05 hold 22 of them.
 */
const ITEM_NAME = "[\\w' .-]";

/** The five coins as the server spells a count of them, one or many. */
const COIN_NOUN = 'copper farthings?|silver nobles?|gold crowns?|platinum pieces?|runic coins?';

/** The coins by their metal alone, as a weekly quest's reward names them. */
const COIN_METALS = 'copper|silver|gold|platinum|runic';

/** MajorMUD's give names the metal alone (`You gave Yang 45 platinum`); the stock nouns too. */
const COIN_METAL = `${COIN_NOUN}|${COIN_METALS}`;

/**
 * One part of a quoted price, `2 silver nobles`. Any one or two words: a coin
 * this client cannot name still means the purchase happened, and `spent` makes
 * the purse unknown rather than the line unread.
 */
const COIN_AMOUNT = '\\d+ [a-z]+(?: [a-z]+)?';

/** The rank titles with ` of ` inside them, as one alternation (the `who` row). */
const TITLE_WITH_OF = TITLES_WITH_OF.map((title) => escapeRegExp(title).replace(/ /g, '\\s+')).join(
  '|'
);

/**
 * The start of a room's exit line, whole or wrapped. Exported so a typed line
 * that is one (a selection of the screen pasted back, todo 151) is never taken
 * for a way out.
 */
export const ROOM_EXITS_HEADER = /^Obvious exits: /;

/**
 * A room's whole exit list. A line ending in a comma is one the server folded
 * at 80 columns (Festus's wire, 2026-11-03: eight exits in Blackwood Forest,
 * Webbed Lair, `southwest` alone on the next line), read by the record rule.
 */
export const ROOM_EXITS = /^(?!Obvious exits: [\w, ]*,\s*$)Obvious exits: (?<exits>[\w, ]+)/;

/**
 * `Player.ObjDesc`'s first sentence up to ` with `, and what follows it through
 * the second sentence's verb: `with no hair and black eyes. He moves`
 * (`They move` for `Gender.NonBinary`; GreaterMUD source, todo
 * 20261019-0931-01). MajorMUD puts two spaces after the full stop
 * (captures/034, 036), and a space in a two-word colour where GreaterMUD has a hyphen:
 * `slate grey eyes` (OCI, 2026-12-23). Shared by the single line and the folded record.
 */
const DESCRIBED_OPENING = `^(?<player>[A-Z][\\w'-]*) is an? [A-Za-z]+, (?<who>[A-Za-z][A-Za-z' -]*?) with(?:\\s|$)`;
const DESCRIBED_LOOKS = `(?<hair>no|[A-Za-z-]+(?: [A-Za-z-]+){1,2}) hair and (?<eyes>[A-Za-z-]+(?: [A-Za-z-]+)?) eyes\\.\\s+(?<pronoun>He|She|They|It) moves? `;

/**
 * The load line, last in `i` and printed alone after a pick-up. GreaterMUD
 * writes `Encumbrance:` and ends it `[%]`; MajorMUD writes `Encumberance:`
 * with nothing after the word (captures/004, 009, 010, 012, 024, 065, 111).
 */
const ENCUMBRANCE =
  /^Encumbe?rance:\s+(?<carried>\d+)\/(?<max>\d+)(?:\s+-\s+(?<encumbranceWord>[A-Za-z][A-Za-z ]*?))?(?:\s+\[|\s*$)/;

/**
 * An ability with no source in front of it: a row of the `abil` list, and
 * the whole answer to `abil <id>` on a realm that prints the total alone,
 * `JumpKDmg(94)               14` (Brackle on Paradigm Game 1 PVE, debug
 * report 2026-12-22 04:21:44 UTC). Why the id is the last bracket is under
 * `user-abilities`. OmniverseBBS indents a row and pads the name and the id:
 * `    Illu               ( 13)    50`.
 */
export const ABILITY_ROW = /^\s*(?<name>\S(?:.*\S)?)\s*\(\s*(?<id>\d+)\)\s+(?<value>-?\d+)\s*$/;

/** One task done, all of them done, and one with its count: read whole, or joined from a fold. */
const WEEKLY_DONE = /^Weekly quest "(?<quest>.+?)": (?<task>.+) - done\.$/;
const WEEKLY_MET =
  /^Weekly quest "(?<quest>.+?)": all requirements (?<met>met)\. Return to (?<giver>.+)\.$/;
const WEEKLY_TASK = /^ {2}(?<task>\S.*): (?<count>not done|done|\d+\/\d+)$/;

/** The mark at a boss's death, whole or joined from a fold. */
const BOSS_MARK = `^You are marked by the death of the (?<target>.+?)(?: and cannot engage any stage)? for (?<left>${TIME_LEFT})\\.$`;

export const RULES: Rule[] = [
  /* ---------------------------------------------------------- session */
  { type: 'prompt-username', pattern: /^Please enter your username or "new":/ },
  { type: 'prompt-password', pattern: /^Please enter your password:/ },
  // The Major BBS v10's own two (themajorbbs, OCI captures 2026-11), which the login script answers.
  { type: 'prompt-username', pattern: /^Please enter your User-ID or type "new" to register:/ },
  { type: 'prompt-password', pattern: /^Enter your password:/ },
  /*
   * The account-creation path asks twice more, and the server echoes `*` for
   * every keystroke at both — captured live on orohost 2026-08-26, after `new`
   * at the username prompt. A type of its own rather than `prompt-password`:
   * the capture's redaction arms on both, but the automator must never answer
   * "choose a password" with the configured one, because that creates an
   * account. Both answers sat in that capture verbatim for want of this rule.
   */
  {
    type: 'prompt-new-password',
    pattern: /^Please (?:enter the password you would like to use|confirm your new password):/
  },
  { type: 'prompt-selection', pattern: /^Please enter your selection:/ },
  { type: 'prompt-realm', pattern: /^Please select a realm:/ },
  {
    type: 'realm-listed',
    pattern: /^\[(?<number>\d+)\] \. (?<name>.+?) \([^)]*\) \[ (?<mode>PvE|PvP Enabled) \]\s*$/
  },
  { type: 'realm-hang-penalty', pattern: /^\s*\. \. Hang Penalties (?<percent>\d+)%\s*$/ },
  /*
   * Up to four more lines under a realm, one per option it has on (the realm's
   * handoff to client developers, 2026-12-06, section 7; no capture until
   * 2026-12-20, so the lead-in the penalty line has is allowed and not
   * required). Unread, each is title case and was a room's name.
   */
  {
    type: 'realm-option',
    pattern:
      /^\s*(?:\. \. )?(?<option>Personal Monster Spawns|Lootboxes|Loot Tracking|Weekly Quests) On\s*$/
  },
  { type: 'prompt-character', pattern: /^Please select a character:/ },
  { type: 'prompt-menu', pattern: /^\[(?<realm>MAJORMUD|PARADIGM)\]:/ },
  /*
   * The Major BBS pauses in the game once a screenful has gone by unanswered,
   * and erases the line with 26 backspaces when a key comes (yangmajor on
   * themajorbbs, 2026-11-28, mudcap t=765224: framed `flush`).
   */
  { type: 'output-paused', pattern: /^Hit any key to continue\.\.\.$/ },
  // The Major BBS's page prompt (themajorbbs, OCI captures 2026-11, 286 lines).
  { type: 'output-paused', pattern: /^\(N\)onstop, \(Q\)uit, or \(C\)ontinue\?/ },
  { type: 'login-failed', pattern: /^Invalid username\/password!/ },
  /*
   * Wrong logins are limited per address and per account, and the connection
   * closes after the line (the realm's handoff to client developers,
   * 2026-12-06, section 7; no capture until 2026-12-20). The same refusal as
   * the one above with a wait stated: dialling again sends the account again.
   */
  {
    type: 'login-failed',
    pattern:
      /^(?:Too many failed login attempts from your address|That account is temporarily locked due to too many failed login attempts)\. You may try again in (?<minutes>\d+) minute(?:\(s\)|s)?\./
  },
  {
    type: 'login-welcome',
    pattern: /^Welcome (?:back, (?<name>\w+)!|to the official (?<realm>\w+) server!)/
  },

  { type: 'user-exits-realm', pattern: /^You will exit after a period of silent meditation\./ },
  {
    type: 'user-exit-interrupted',
    pattern: /^Your meditation has been interrupted - you may not exit now!/
  },
  { type: 'user-left-realm', pattern: /^Your character has been saved\./ },
  /*
   * `The gods have punished you appropriately.` — the realm charging this
   * character for how the *last* session ended, printed on the way in, one
   * line under `Last time you were on, you disconnected while playing.`
   *
   * **It is here, in the session section, because of where it must not be.**
   * Left unmatched it fell through to `mob-misses` — `^The …\byou\b…[.!]$` is
   * the frame a monster's swing wears, and that pattern's own comment named
   * this class as a loose end *"stated rather than guarded"* on the strength of
   * a live capture in which it never happened. It happens: measured twice on
   * `bbs.bearfather.net` (the player's own capture and the authorised session
   * after it, both 2026-09-05), where every unclean reconnect read the welcome
   * banner as a blow — no attacker, since nothing places `gods`, but a bumped
   * round clock and blow count at the moment a character is standing in a room
   * it has not looked at yet. `RULES` is first-match-wins, so a rule above the
   * combat frames is the whole fix.
   *
   * **And it is a fact worth having rather than an exclusion.** The hang-up
   * penalty is the one thing in this client's safety model that was a *reading
   * of the server's source* and not a capture — docs/greatermud/combat.md says
   * so in as many words, because measuring it means disconnecting on purpose on
   * a realm where being wrong costs a character. This sentence is the server
   * stating that it applied one. What it *cost* is still unmeasured, and the
   * conditions that gate it are still invisible; what is settled is that the
   * penalty is real and that a plain disconnect while in the realm earns it.
   *
   * MajorMUD's wording, and only its wording: it is in neither the GreaterMUD
   * source nor any of the 218 captures, so nothing here claims the other
   * lineage says it at all.
   */
  {
    type: 'user-disconnect-penalty',
    pattern: /^The gods have punished you appropriately\.$/
  },

  /* ----------------------------------------------------------- status */
  { type: 'status-line', pattern: STATUS_LINE },
  {
    type: 'user-experience',
    pattern:
      /^Exp: (?<exp>\d+) Level: (?<level>\d+) Exp needed for next level: (?<needed>\d+) \((?<required>\d+)\) \[(?<percent>\d+)%\]/
  },
  {
    type: 'user-profile',
    pattern: /^(?:Recent Deaths:|Location:\s+(?<map>\d{1,3}),(?<room>\d{1,6}))/
  },
  /*
   * A row of `abil <id>`: the ability once per source that gives it. Cretin's
   * `abil 145` on Paradigm (OCI, 2026-12-12 03:22 UTC), the whole answer:
   *
   *     granted: ManaRegen(145)             0005
   *     worn:    ManaRegen(145)             0075
   *     spells:  ManaRegen(145)             0071
   *     race:    ManaRegen(145)             0010
   *
   * The four sources are the captured ones; a class's row is not captured and
   * is not read. The figure is padded to four digits. A figure under zero is
   * not captured either, and the minus sign is read where the whole list
   * prints it, ahead of the digits. Another Paradigm game answers with one
   * unsourced total instead (`ABILITY_ROW`), which only the echo before it
   * tells from a row of the whole list (`user-ability-total`, `Classifier`).
   */
  {
    type: 'user-ability-row',
    pattern:
      /^(?<source>granted|worn|spells|race):\s+(?<name>.+)\((?<id>\d+)\)\s+(?<value>-?\d+)\s*$/
  },
  /*
   * A row under `Recent Deaths:`, from `death` or the end of `pro`. Captured on
   * Paradigm (2026-09-12): `9/9/2026 9:55 PM - Festus - 1/2372`. `None! :)`
   * stands for no rows (`DeathsCommand.cs`, not yet on the wire here).
   */
  {
    type: 'user-recent-death',
    pattern:
      /^(?:None! :\)|(?<month>\d{1,2})\/(?<day>\d{1,2})\/(?<year>\d{4}) (?<hour>\d{1,2}):(?<minute>\d{2})(?: ?(?<half>[AP]M))? - (?<killer>.+) - (?<map>\d{1,3})\/(?<room>\d{1,6}))\s*$/
  },
  /*
   * `pro`'s own statement of the prompt — `Statusline:          full`, read
   * live on GreaterMUD (2026-09-09). The value is the class-default word or
   * the template somebody set, verbatim (`ProfileCommand.cs:54` prints the
   * field as held); `src/shared/statline.ts` builds the matcher from it.
   */
  {
    type: 'user-statline',
    pattern: /^Statusline:\s+(?<statline>\S.*?)\s*$/
  },
  {
    // MajorMUD's own spelling of the word is `Encumberance:`; the
    // `user-inventory` batch reads the same line inside the listing.
    type: 'user-encumbrance',
    pattern: ENCUMBRANCE
  },
  /*
   * `train` at the guild, captured live (`npm run probe:play`, 2026-08-26):
   *
   *     You hand over 0 copper farthings to train to the next level!
   *     Welcome to level 2!
   *     You gain 0 additional lives.
   *     You gain 10 CPs
   *     You have learned a new power way of the swan!
   *
   * The level is the fact the tracker keeps; the rest are worth an alert and
   * nothing else — a new power is what a caster's rules were waiting for.
   */
  { type: 'user-levels', pattern: /^Welcome to level (?<level>\d+)!/ },
  /*
   * This character's own death, captured live (2026-08-27,
   * `logs/2026-08-27_21-24-03_main.mudcap.jsonl`) and 17 times in the corpus:
   *
   *     [HP=-115/KAI=5]:
   *     You drop to the ground!
   *     You have been killed!
   *     But, due to a miracle, you have been saved.
   *     You have 8 lives left.
   *     [HP=101/KAI=5]:
   *     Temple, Halls of the Dead
   *     Obvious exits: up
   *
   * **`You have been killed!` is the one matched**, and not the three around
   * it. `You drop to the ground!` is the same sentence `player-dies` reads for
   * somebody else and arrives a line early — a character on -115 health may
   * still be saved, and the client acting on the earlier line would tear down
   * a fight that was about to be survived. The miracle line is the *outcome*
   * and says nothing this one does not. And a realm that does not save you
   * prints no miracle at all, so keying on it would miss the deaths that
   * matter most.
   *
   * The room two lines later is the temple, and it is **not** where the last
   * command led. See `Expectations.died`.
   */
  { type: 'user-dies', pattern: /^You have been killed!$/ },
  /*
   * The line after every death with a life left. `Player.Killed` prints
   * `You have been killed!` and this together for every death but a suicide
   * or a reroll (`Player.cs:1467`), before `You have N lives left.` and the
   * temple. It is not an undone death — the life is spent and the realm has
   * moved the character — so nothing acts on it; it is read so the one line
   * every death prints stops counting as a line the client cannot explain
   * (todo 110; live 2026-09-13, `out/drive-hunt2.jsonl`).
   */
  { type: 'user-saved', pattern: /^But, due to a miracle, you have been saved\.$/ },
  /*
   * And the line before it, read for what it *does* mean rather than for what
   * it does not (todo 20).
   *
   * The comment above is right that this is not death and acting on it as one
   * would tear down a fight about to be survived. But it says something else
   * unconditionally: from here the server refuses everything
   * (`Player.MortallyWounded` is the guard at the top of `RestCommand`,
   * `TrainCommand`, `HideCommand`, `BashCommand` and the rest, and its
   * sentence is the `command-refused` below). Unread, the arbiter went on
   * giving orders to a body on the floor — *Retreating ne, health at -8%* —
   * and earned the refusal twice in one run.
   *
   * **And the window is real.** `Misc.DeathHP` is −30, so thirty hit points
   * separate dropping from dying: bleeding costs one a tick, `aid <name>` from
   * another player stops it, and a character no longer bleeding regains one a
   * tick until it stands up. Going quiet is what lets that happen.
   */
  { type: 'user-mortally-wounded', pattern: /^You drop to the ground!$/ },
  {
    type: 'user-lives',
    pattern: /^You have (?<lives>\d+) (?:lives|life) left\.$/
  },
  {
    type: 'user-trains',
    pattern: /^You hand over (?<price>\d+) copper farthings to train to the next level!/
  },
  /*
   * MajorMUD's phrasing of the same event, and the client was blind to it:
   *
   *     [HP=58/MA=39]:train
   *     [HP=60/MA=44]:You hand over nothing and you receive training to attain level 11.
   *     You receive the following:
   *     15 additional character points
   *     4 additional lives
   *
   * `captures/004:869` and `captures/177:34`, both with `nothing` as the
   * price — so the amount is captured verbatim rather than as digits, since
   * a word is one of the shapes it takes. There is no `Welcome to level N!`
   * behind it on that realm, which is why the sentence names the level
   * itself and why reading it matters: without this, a MajorMUD character
   * trained and every figure the client held for it went on reading against
   * the level before, for the session.
   */
  {
    type: 'user-trains',
    pattern:
      /^You hand over (?<price>.+?) and you receive training to attain level (?<level>\d+)\.$/
  },
  /*
   * Going *into* the stat-assignment screen. Read from the server's own source
   * (`AssignStatsState.ShowStaticText`), not a capture: the screen carries no
   * newline, so no capture of it can be framed into lines to post.
   *
   * `train stats` prints nothing and shows no prompt (`TrainCommand.cs:72`),
   * so the screen is the first thing the client sees — one `flush`-framed blob
   * of cursor moves, with the whole form concatenated into it. The rule is
   * therefore **unanchored**, the only one in this table that is, and it is
   * paid for by matching two phrases rather than one: `Char. Creation` and
   * `Point Cost Chart` are written by a single `Socket.Send`, so they are
   * always in the same framed line however the rest of the screen fragments,
   * and they are identical in all three server builds — only the realm's own
   * name sits between them (`G R E A T E R  M U D`, `P A R A D I G M`).
   *
   * Placed above the exit sentence it pairs with. Nothing earlier in the table
   * claims the blob: every rule above is anchored at `^` and the blob begins
   * with the box rule the screen draws at row 1.
   */
  {
    type: 'user-stats-screen',
    pattern: /Char\. Creation[\s\S]*?Point Cost Chart/
  },
  /*
   * Coming out of the stat-assignment screen having saved — the only thing on
   * the wire that says `train stats` happened. Printed unconditionally on
   * `SAVE` and never on `EXIT` (`AssignStatsState`, the server's own source),
   * one line above which `SetStats` and `BaseMaxHP = CalcMaxHP()` have already
   * run. Live on Paradigm 2026-09-05, the four lines verbatim after the
   * `Char. Creation` field screen and before the room reprinted.
   *
   * The **first** line of the four is matched: the paragraph is hard-wrapped
   * by the server at its own width, and the first line is the one whose start
   * is an anchor rather than a continuation. Nothing else in the realm's
   * vocabulary begins this way.
   */
  {
    type: 'user-stats-assigned',
    pattern: /^To prevent accidental suicide or reroll, these commands$/
  },
  {
    type: 'user-learns',
    pattern: /^You have learned a new (?<kind>power|spell|skill|ability) (?<name>.+?)!$/
  },
  /*
   * A scroll read. Captured on the live realm 2026-09-03, both spellings the
   * one sentence produced:
   *
   *   [HP=40/MA=8]:read harm
   *   You add harm to your spellbook!
   *   [HP=40/MA=8]:read minor
   *   You add minor healing to your spellbook!
   *
   * The name is the realm's own, expanded from whatever prefix was typed, so
   * it is looked up rather than trusted as a spelling — see the tracker's case.
   */
  { type: 'user-reads-spell', pattern: /^You add (?<name>.+?) to your spellbook!$/ },
  /*
   * MajorMUD's spelling of the same answer, which names the scroll as well
   * (bearfather's wire, yangmajor 2026-11-28):
   *
   *   You read scroll of cause harm and learn the spell harm.
   *   You read scroll of minor healing and learn the spell minor healing.
   *
   * Unread, the book stayed at the `You have no spells.` read before them,
   * and Auto Choose Best Spell said the book was empty until the next `sp`.
   */
  {
    type: 'user-reads-spell',
    pattern: /^You read .+? and learn the spell (?<name>.+?)\.$/
  },
  /*
   * `ReadCommand`'s other answers to a scroll that teaches. `Unable to learn`
   * is the wire's (captures/219, a Warrior reading magic missile, 2026-10-03);
   * the other two are the server's own strings, sent the same way
   * (`ReadCommand.cs:68-91`), for want of a Mage or a blank scroll on the
   * local realm. The scroll is kept after each.
   */
  { type: 'user-reads-known', pattern: /^You already know how to cast (?<name>.+?)!$/ },
  { type: 'user-reads-refused', pattern: /^Unable to learn (?<name>.+?)!$/ },
  { type: 'user-reads-blank', pattern: /^No spells are assigned to this scroll!$/ },
  /*
   * MajorMUD lets only so many items be used in a round (rayzor_cleric's log,
   * 2026-12-28): 21 scrolls read 0.2 s apart had five answered with this, each
   * scroll kept.
   */
  { type: 'item-round-used', pattern: /^You have already used an item this round!$/ },
  { type: 'user-gains', pattern: /^You gain (?<count>\d+) (?<what>additional lives|CPs?)\.?$/ },
  {
    type: 'user-warnings',
    pattern:
      /^You will (?<state>no longer be stopped from performing evil actions|now be warned and stopped from doing most evil actions)\.$/
  },
  /*
   * Blindness is **two sentences**, and the punctuation is the whole of the
   * difference between them.
   *
   * `You are blind!` is the onset: ten in the corpus, every one of them on the
   * line after the thing that caused it — `The saracen zealot casts blind on
   * you!`, `Leo the Quick casts flash, blinding everyone in the room!`,
   * `Shadow Master throws a smoke bomb to the ground!` — and it is what the
   * player's own log of 2026-09-01 shows behind `black orc shaman casts blind
   * on you!`. This is the one worth an alert, because the decision it changes
   * — keep fighting or run — is exactly the one being made while it is true.
   *
   * `You are blind.` is the server declining to draw a room, and is
   * `room-unseen` below. It was read as the onset here on the count alone: the
   * 31 full stops were taken for the announcement and the 10 bangs matched
   * nothing, so the client raised a warning once per *look* for as long as the
   * condition lasted and never once when it began.
   */
  onsetRule('blind'),
  /*
   * And the same sentence with a full stop, which is a room block wearing a
   * condition's words.
   *
   * Thirty-one in the corpus across three captures, and **28 of them sit
   * directly behind a status line** — it is the answer to a command, never
   * volunteered beside the blow that caused it the way the bang is. (The other
   * three are in `captures/053`, whose poster's client visibly reorders lines
   * and truncates prompts mid-word; §10 of docs/capture-analysis.md is the
   * standing warning about that file's decoration.) `captures/007` has it
   * answering a bare Enter, a `l`, a peek (`l n`) and a move (`n`);
   * `captures/191` has it answering a look at a monster (`l am`).
   *
   * The move is the one that costs something, and that it really is a move is
   * captured twice. In `captures/007` the character opens the door north,
   * sends `n`, gets this line and nothing else, and later closes the same door
   * to the **south** — it went through. In the player's log of 2026-09-01 a
   * `nw` into a pit is answered with `You step onto the crumbling edge of a
   * pit, and fall inside!` and this, and the `rm` sent later reads `1,1765`,
   * one room on from where it started.
   *
   * Typed as an affliction, nothing consumed that move, and `pendingMoves`
   * never came back down: auto-combat suppresses retaliation while a step is
   * unanswered, so the character stood in the dark being hit and hitting
   * nothing back until the player intervened. That is the identical failure
   * the toll refusal above was written for, arriving by a different sentence.
   */
  { type: 'room-unseen', pattern: /^You are blind\.$/ },
  /*
   * The conditions the corpus states both ends of, so a flag can be set and
   * cleared from the wire rather than guessed at (2026-08-29; counts across
   * the 218 posted captures). `You can see again!` ends blindness (2; a third
   * copy carries a leading `[` that is the poster's client, not the server).
   * Poison arrives two ways (2 + 1) and leaves as `The dizzying poison runs
   * its course.` (1). Disease is `You are inflicted with a hideous rotting
   * disease!` (1; another player's `<Name> is inflicted …` is a different
   * fact and not read here) and leaves as `The disease dies down.` (1).
   * Paralysis is `Your legs are paralyzed!` (9) and `You are held by …!` (1,
   * the words after `by` being the monster's own attack text), both ended by
   * `You can move again!` (3). Single samples are marked as such: where the
   * wire disagrees, the wire wins.
   *
   * These are the two shapes fixed in the server's *code*. The other twenty
   * sentences that mean the same thing are the realm's message data and are
   * matched through the spell message table instead — see `holdsMovement`.
   */
  { type: 'user-blind-ends', pattern: /^You can see again!$/ },
  onsetRule('poisoned'),
  { type: 'user-poison-ends', pattern: /^The dizzying poison runs its course\.$/ },
  onsetRule('diseased'),
  { type: 'user-disease-ends', pattern: /^The disease dies down\.$/ },
  onsetRule('held'),
  { type: 'user-held-ends', pattern: /^You can move again!$/ },
  onsetRule('confused'),
  /* `You are now resting.` — the flag the next status line will carry, said first. */
  { type: 'user-rests', pattern: /^You are now (?<state>resting|meditating)\.$/ },
  /*
   * Meditation ends by itself on the tick that fills mana, said before the
   * status line drops `(Meditating)` (orohost wire, Vaelor 2026-11-05, todo 860).
   */
  { type: 'user-rests', pattern: /^You (?<state>awake) from deep meditation feeling stronger!$/ },

  /* ----------------------------------------------------------- combat */
  { type: 'combat-status', pattern: /^\*Combat (?<status>Engaged|Off)\*/ },
  { type: 'user-gain-experience', pattern: /^You gain (?<exp>\d+) experience\./ },
  /*
   * The same line for a character past its level's experience: MajorMUD
   * prints this where `You gain N experience.` would stand, right after the
   * death sentence (Ragtop's wire on themajorbbs, 2026-12-21, `acquire`;
   * captures/152:56, `aquire`, another build's spelling). It is still the
   * kill's confirmation, and with no figure it pays nothing. Unread, a maxed
   * character's target stayed in the room after `The dark goblin spits up blood
   * and dies!`, a sentence four dark goblins answered to, and the round verb
   * went on naming the fierce one.
   */
  {
    type: 'user-gain-experience',
    pattern: /^You have progressed too far without training to ac?quire anymore experience!$/
  },
  /*
   * A monster's blow — landing, or not — and nothing here says which words it
   * is made of.
   *
   * Both frames are fixed by the template and everything inside them is realm
   * data. `Monsters.AttName-0` for a giant rat is the literal string `bites
   * you`; one realm ships **876 distinct ones** with 368 different leading
   * words, including `darts forward and bites you`, `leaps into the air and
   * kicks you` and `savagely tears you with her fangs`. So the old pair —
   * `The <name> <one word> you for <n> damage!` and `The <name> <one word> at
   * you.` — matched a minority of them and, worse, matched neither of the two
   * lines that were sitting in front of somebody when this was found:
   *
   *     The thin carrion beast snaps at you with its teeth!
   *     The large lashworm lunges at you!
   *
   * Neither is a miss ending in a full stop, and the client therefore did not
   * know it was being attacked at all — it went on trying to open a fight with
   * a monster that was already dead while a second one hit it eleven times.
   *
   * What is fixed is the frame (docs/greatermud/messages.md): a hit ends
   * `for <n> damage!`, and an attack aimed at this character says `you`. The
   * name is **not** captured, because nothing in the grammar says where it
   * ends; `Classifier` fills `attacker` in afterwards from the room and the
   * realm's monster table (`nameInMessage`), and leaves it out when neither can
   * say rather than inventing one.
   *
   * `\byou\b` is what separates a blow aimed at this character from the
   * room's view of one aimed at somebody else (`The %s slashes %s for %s
   * damage!`) — and it will not match `Youssef`. The tail after `you` is
   * bounded to the length an attack message runs to, so an ordinary sentence
   * that happens to mention the reader does not become a combat line, and a
   * quotation mark anywhere disqualifies both: speech is not a swing.
   *
   * The loose end, and it is no longer hypothetical: a sentence beginning
   * `The`, containing `you` and ending in a full stop matches whether or not
   * anything swung. It was written up as *"stated rather than guarded"* on the
   * strength of one live capture — 87 room descriptions, 108 lines beginning
   * `The`, none claimed — and `The gods have punished you appropriately.`
   * walked straight through it on a MajorMUD board (2026-09-05).
   *
   * **Measured, now, rather than assumed.** Across the 218 captures, 239
   * distinct shapes reach this rule and 208 of them carry ` at you`, which is
   * the frame the server composes by default (`Mob.cs:1672` — `<Name>
   * <missMsg> at you, but you dodge out of the way!`). Of the 31 that do not,
   * five are not blows at all: `The ghost hands you a weapon.`, `The organic
   * cords binding you dissolve.`, `The flames enveloping you die down.`, `The
   * wall swivels rapidly around, moving you into another room.` and `The
   * haunting spirit softly moans as you hail it, and turns to face you.` The
   * other 26 are real — `misses you with its nexus spear`, `envelops you in
   * flames`, `casts hold person on you`, `sweeps your feet out from under you`
   * — and every one of them is a realm's own `MissMessage.Line1` template,
   * which is data and can be any sentence at all.
   *
   * **So the frame stays generous and the exceptions are lifted out above
   * it.** Requiring ` at you` would drop 26 real shapes to catch five; and the
   * guard that would rule the class out — refusing the pattern while inside a
   * room description — is the one that would re-introduce the bug this
   * replaced, by dropping a monster that attacked while the room was still
   * printing. A missed attack costs a character; a lost description line costs
   * a line. What a false match actually costs is a bumped round clock and blow
   * count with **no attacker**, because nothing here names one — which is why
   * a sentence that arrives on a *clock*, once per session, earned its own
   * rule (`user-disconnect-penalty`, in the session section above) while five
   * that arrive once in 46,000 lines did not.
   */
  {
    type: 'mob-hits',
    // `A withering blast of dragonfire sears you for 152 damage!` — a spell's
    // effect line carries an indefinite article and names no caster, so it is
    // a blow nothing can name: counted, and attributed to nobody.
    pattern: /^(?:The|A|An) (?<line>[^"]*?\byou\b[^"]*?) for (?<damage>\d+) damage!/
  },
  /*
   * The three blows whose tail carries a comma, which the frame below cannot
   * take (2026-09-22, todo 02).
   *
   * `[\w' ]{0,32}` has no comma in it, so a clause after `you` only reaches
   * the `[.!]` when a **second** `you` appears later and the lazy head can eat
   * the first — which is why `…swings at you, but you dodge out of the way!`
   * was read all along and `…hits you, but the swing glances off!` was read as
   * nothing at all. Measured on the wire: 2,134 lines over 300 monsters'
   * verbs, on two of the three hosts this client has talked to.
   *
   * **The cost of simply admitting a comma is the reason these are three
   * rules instead.** Replaying the 218 captures with `[\w', ]{0,32}` moves 46
   * lines, and 16 of them are `mob-dies` becoming `mob-misses` — `The bandit
   * eyes you evilly, and dies.`, `The minotaur chieftain curses at you
   * spitefully, and dies!` A death read as a miss leaves a corpse in the room
   * and never takes the target out, and `asDeathSentence` takes a miss back
   * only when the realm's table or lore holds the whole sentence. So each
   * tail is anchored on its own fixed clause, and the corpus does not move.
   *
   * What each is: `Mob.cs:1654` composes `[The ]<Name> <hitsMsg> you, but the
   * swing glances off!` for a blow the armour absorbed — the article is
   * optional because a lowercase monster name is on the wire (`quickling lord
   * jabs you, …`) and because `PlayerAttackType.cs:363` sends the same
   * sentence for a player's blow. The other two are `Messages` rows of kind
   * `other` (23 of them, `resources/world/messages.csv`), which reached the
   * client as `realm-message`, which nothing counted as a miss.
   *
   * No `nameFallback` on any of them: an attacker no listing has placed stays
   * unnamed, and a blow nothing could name still counts.
   */
  { type: 'mob-misses', pattern: /^(?:The )?(?<line>[^"]*?\byou), but the swing glances off!$/ },
  { type: 'mob-misses', pattern: /^The (?<line>[^"]*?\byou[\w' ]{0,32}), but misses!$/ },
  /*
   * A monster's spell this character negated (`You negate embalmed horror's
   * cast of breathes!`, Paradigm, OCI captures 2026-11): its cast missed, as
   * `… attempts to cast … on you, but you resist!` does. Only a monster casts
   * here; the line names it before `'s`.
   */
  {
    type: 'mob-misses',
    pattern: /^You negate (?:the )?(?<line>[a-z][\w' -]*?)'s cast of (?<spell>[\w' -]+)!$/
  },
  // A spiked monster's miss on themajorbbs (`The rock lobster lashes at you, barely missing with
  // its spikes!`, OCI captures 2026-11), a `Messages` row's second line with its own tail.
  {
    type: 'mob-misses',
    pattern: /^The (?<line>[^"]*?\byou), barely missing with (?:its|his|her|their) [\w' -]+!$/
  },
  {
    type: 'mob-misses',
    pattern: /^The (?<line>[^"]*?\byou), but your armou?r deflects the blow!$/
  },
  { type: 'mob-misses', pattern: /^The (?<line>[^"]*?\byou\b[\w' ]{0,32})[.!]$/ },
  /*
   * The same swing at this character from something with no article — a
   * player (`Rend swings at you!`, 40 lines) or a monster with a proper name
   * (`Champion Gudruk swings at you with a dwarven axe!`). The leading word is
   * a name by grammar, so it stands in when the room has not listed the
   * attacker, exactly as it does for a landed blow.
   */
  {
    type: 'mob-misses',
    pattern:
      /^(?<line>(?<first>[A-Z][\w'-]*)(?: [^"]*?)?) \w+ at you(?: with (?:his|her|its|their|a|an|the) [\w' -]+?)?!$/,
    nameFallback: true
  },
  /*
   * This character's own swing that did not land.
   *
   * `You swing at thin carrion beast!` — the verb is the *weapon's* data, so
   * again only the frame is fixed. It matters for one reason: the target used
   * to be learned only from a blow that landed, so a fight opened with a run of
   * misses had no target at all, and the round verbs — which name what they
   * swing at precisely so `kic` does not fall back to the server's `LastTarget`
   * — had nothing to name.
   */
  /*
   * `You swing at adult she-dragon with your starsteel greatsword!` — the weapon
   * suffix is an item name from the realm's tables, so it is bounded on
   * ` with your ` and never enumerated. And a thrown weapon puts the item
   * *before* the target: `You hurl your chakram at large black dragon!`
   *
   * And the trailing clause the mob's rule below has always taken, from this
   * side: `You swing at wererat, but it dodges out of the way!` — 110 times
   * `it` and twice `he` on the live wire (2026-09-12, todo 11), every one of
   * them unread while the mob's 155 misses were counted, so the fight record
   * described a character who never missed. `PlayerAttackType.cs:379` writes
   * `he`/`she` by the target's gender and the wire writes `it`; wire beats
   * source, so both are taken, and the bare sentence stays for the tree that
   * ends it at the name.
   */
  {
    type: 'user-misses',
    pattern:
      /^You (?:\w+|\w+ your [\w' -]+?) at (?<target>[\w' -]+?)(?: with your [\w' -]+)?(?:, but (?:it|he|she|they) dodges?(?: out of the way)?)?!$/
  },
  /* MajorMUD's one-word form of the same fact: `You miss giant crab!` */
  { type: 'user-misses', pattern: /^You miss (?<target>[\w' -]+)!$/ },
  /*
   * And the armour-turned-it frame, which is the same fact from the other side.
   *
   * `Your punch glances off filthbug!` — docs/greatermud/combat.md names the
   * shape (`The <…>, but the swing glances off!`) and the live capture supplies
   * the one aimed at a monster. The verb is the weapon's data again; `glances
   * off` is the frame.
   */
  { type: 'user-misses', pattern: /^Your \w+ glances off (?:the )?(?<target>[\w' -]+)!$/ },
  /*
   * MajorMUD's own blow turned by the armour, the first-person half of the
   * `player-misses` rule below (`Your swipe at king crab hits, but glances off
   * its armour.`, themajorbbs, OCI captures 2026-11): no damage, so a miss.
   */
  {
    type: 'user-misses',
    pattern:
      /^Your \w+ at (?<target>[\w' -]+?) hits, but glances off (?:its|his|her|their) armou?r\.$/
  },
  /*
   * The answer to `look <mob>`, and the only place this server ever says
   * anything about a monster's health.
   *
   * It names nothing: `LookCommand` prints the monster's name, then its
   * description, then this sentence with a bare pronoun. So the sentence alone
   * cannot say *what* is wounded, and `CharacterTracker` binds it to the target
   * of the look it answers.
   *
   * The band is closed to the eight words `ActionFigure.GetWoundLevel` can
   * produce (`src/shared/wounds.ts`), so a ninth reaches the client as an
   * unclassified line somebody can go and look at rather than as a wound level
   * nothing knows what to do with. `They` and the plural verb are the
   * non-binary case that the newest of the three server builds added.
   */
  {
    type: 'mob-wounded',
    pattern:
      /^(?:He|She|It|They) appears? to be (?<band>unwounded|slightly wounded|moderately wounded|heavily wounded|severely wounded|very critically wounded|critically wounded|mortally wounded)\./
  },
  /*
   * The refusals automation has to hear. The first is read out of the server
   * rather than captured — see the note on `attack-refused` in
   * `shared/blocks.ts`.
   *
   * `AttackCommand.Execute` gates five attack types and prints one of these
   * before doing anything else: jumpkick, punch and kick want the Mystic class,
   * bash and smash want the trained ability. The gerund is captured because it
   * is the only thing in the sentence that says *which verb* was refused, and
   * that is what auto-combat drops.
   */
  {
    type: 'attack-refused',
    pattern: /^You don't know the first thing about (?<skill>\w+ing)!/
  },
  /*
   * Backstab is the odd one, and `weapon` is captured because of it: it
   * refuses on the **weapon in hand** rather than on the class
   * (`AttackCommand.cs:115` reads `WeaponSlot.EquippedItem.CanBackstab`,
   * where every other arm of that switch reads `GetAbility`). A refusal about
   * equipment lasts exactly as long as the equipment — see
   * `AutoCombat.refused` — and the group is what lets the reader tell the two
   * apart without matching the sentence a second time.
   *
   * Two wordings, and **the wire's comes first**: `You cannot backstab with
   * this weapon.` is in the corpus twice (`captures/005:538`,
   * `captures/106:12`, both MajorMUD, both followed by `*Combat Engaged*` and
   * an ordinary round), while `You may not backstab with this weapon!` is the
   * GreaterMUD source's spelling and was confirmed live on 2026-09-11
   * (`bs du` holding a golden pike). One pattern rather than two: the same
   * fact in two families' punctuation.
   */
  {
    type: 'attack-refused',
    pattern: /^You (?:may not|cannot) (?<skill>backstab) with (?<weapon>this weapon)[.!]$/
  },
  {
    type: 'attack-ineffective',
    pattern: /^Your (?<weapon>weapon|fists) (?:has|have) no effect against this (?<target>.+?)!/
  },
  /*
   * Personal boss spawns, a realm's own option: killing a boss flags the
   * character for its regen time, and until the flag ends every attack on a
   * monster of that type is refused and so is a heal on anyone else in its
   * room. From the realm's handoff to client developers (2026-12-31, section
   * 3). The mark and both charge lines are also on the wire (OCI
   * `logs/2026-12-28_03-25-28_yang3` and `_yin`, `2026-12-30_18-11-15_yin`);
   * the refusals and the respawn line are the handoff's text alone. A mark
   * folded at 80 columns is joined by its `record` batch below.
   */
  {
    type: 'attack-forbidden',
    pattern: new RegExp(
      `^You cannot engage the (?<target>.+) again so soon! \\((?<left>${TIME_LEFT}) remaining\\)$`
    )
  },
  { type: 'heal-forbidden', pattern: /^A dark force prevents your healing magic here!$/ },
  { type: 'boss-flagged', pattern: new RegExp(BOSS_MARK) },
  {
    type: 'boss-respawns',
    pattern: new RegExp(`^Natural kill! (?<target>.+) can respawn in (?<left>${TIME_LEFT})\\.$`)
  },
  // With the bank full a sentence follows, folded or not (`Spend one to start the timer again.`).
  { type: 'summon-charge', pattern: /^You have (?<earned>earned) a summoning charge\./ },
  {
    type: 'summon-charge',
    pattern: /^You expend a summoning charge\. +\((?<left>\d+) remaining\)$/
  },
  /*
   * A spell that landed and achieved nothing: the monster is immune to it, or
   * the room refuses it. Three spellings, all composed in the server's own code
   * (`Player.cs:5919`, `:6195`, `:6249`), two of them in the corpus —
   * `Your spell has no effect on adult red dragon.` (captures/078, 105) and
   * `Your spell has no effect in this room!` (captures/041, 059). The sentence
   * names the target where it has one and never the spell; the spell is the
   * command that provoked it, which is `AutoCombat`'s to remember.
   */
  {
    type: 'spell-ineffective',
    pattern:
      /^Your spell has no effect (?:on (?<target>.+?)\.|against this monster!|in this room!)$/
  },
  /*
   * Spells, seen in the corpus rather than read out of the server.
   *
   * The *effect* of a spell is per-spell realm data (`Forked lightning streaks
   * out and fries <mob> for 118 damage!`) and is read by the damage frame
   * below like any other blow. What is fixed is the announcement that names
   * caster, spell and recipient, in two frames: `<caster> cast(s) <spell> on
   * <target>` with an optional amount (`for 20 healing`, `healing 16 damage`,
   * `regenerating 5 damage` — three spellings of one fact across three
   * realms), and MajorMUD's `<caster> moves to cast <spell> upon <target>.`
   * `You have already cast a spell this round!` is the refusal the mid-round
   * tick needs to hear. 36, 218 and 1,198 lines respectively
   * (docs/capture-analysis.md §6).
   */
  { type: 'spell-refused', pattern: /^You have already cast a spell this round!/ },
  /*
   * The same refusal in the kai vocabulary — `pres` a beat after `tige` in
   * captures/192. One cast per round is one *power* per round too, so the
   * mid-round tick hears it under the same type.
   */
  { type: 'spell-refused', pattern: /^You have already invoked a power this round!/ },
  /*
   * The cast refused for mana before the roll, for a spell from the book or
   * from an item (`Player.InitiateSpell`). Server source only (todo 43); take
   * it on orohost before trusting the frame. Not `spell-refused`: it spends
   * no magic energy, so the round is still open.
   */
  { type: 'spell-short-of-mana', pattern: /^You do not have enough mana to cast that spell\.$/ },
  /*
   * The wrong book was asked for, and the answer names the right one —
   * captured live (`npm run probe:spellbook`, 2026-09-01): a KAI character's
   * `sp` gets the first sentence, a spellbook caster's `pow` the second.
   * `book` is the listing the server says to ask for, which is what lets the
   * asking routine correct itself instead of going quiet.
   */
  {
    type: 'spellbook-refused',
    pattern:
      /^You may not list your (?:spells|powers)\. You are (?:not )?KAI! You must list your (?<book>spells|powers)\.$/
  },
  /*
   * And the book that is empty rather than the wrong one. Read from the
   * server's own source — `SpellsCommand.cs:40` and `PowCommand.cs:40` are the
   * `else` of the branch that prints the listing, so both spellings are
   * attested and neither is inferred. Live on the test realm a Ninja's `sp`
   * and `spells` both answered `You have no spells.`
   *
   * `book` names which listing answered, as the refusal's does, so a reader
   * can tell an empty spellbook from an empty power list.
   */
  {
    type: 'spellbook-empty',
    pattern: /^You have no (?<book>spells|powers)\.$/
  },
  {
    type: 'spell-cast',
    /*
     * `you` in the target alternation is the receiving half of the same
     * frame — `Eagle casts greater healing on you!`, `Buster casts chant on
     * you!` (captures/060, /074) — and it is what tells this character a
     * party member has just blessed *it*, which is the fact the blessing
     * tracker keys its peer protocol on.
     */
    pattern:
      /^(?<caster>You|[A-Z][\w'-]*) casts? (?<spell>[\w' -]+?) on (?<target>yourself|you|[A-Z][\w'-]*)(?:,? (?<kind>for|healing|regenerating) (?<amount>\d+) (?<effect>healing|damage))?[!.]$/
  },
  /*
   * A cast with no target named, by a monster or another player: `The
   * embalmed horror casts zeal!`, `Brakkle casts mageshield!` (Paradigm), `Yang
   * casts illuminate!` (themajorbbs), OCI captures 2026-11. The message row
   * (`%s casts %s!`, row 2) has too little literal text to be fitted, so it
   * is a frame. Never this character's own (`You cast …`), so no buff of its
   * own is set by it (`EffectTracker.cast`).
   */
  {
    type: 'spell-cast',
    // The spell is words alone, never `on`/`upon` a target or a figure: those are the frames above.
    pattern:
      /^(?:The )?(?<caster>(?!You\b)[\w'-]+(?: [\w'-]+)*?) casts (?<spell>(?:(?! (?:on|upon|at|for) )[a-z' -])+?)!$/
  },
  {
    /*
     * The same confirmation with the spell's own flavour after the target,
     * which stock MajorMUD prints for many buffs: `You cast magic armour on
     * yourself. A glimmering shield surrounds you!` (captures/056), and `at`
     * for some: `You cast resist cold at Techno, surrounding him with a pale
     * blue glow.` is Techno's own cast (captures/004:193, sheet at :208).
     * Unread, the buff never reached the list and `Blessings` recast it on
     * its retry floor (issue #4). An amount after the comma is the frame
     * above, so it is kept out of this one.
     */
    type: 'spell-cast',
    pattern:
      /^(?<caster>You) cast (?<spell>[\w' -]+?) (?:on|at) (?<target>yourself|[A-Z][\w'-]*)(?:, |\. )(?!(?:for|healing|regenerating) \d).+[.!]$/
  },
  {
    /*
     * A confirmation that names its target in the flavour: `You cast
     * protection from evil, and Festus is surrounded in a white glow!` is
     * Festus's own, and Rayzor's cast on a party member prints `…, and Brakkle
     * is surrounded in a white glow!` (OCI, 2026-11-27 13:25:01). Read as the
     * targetless frame below, the party cast restarted the spell on Rayzor's
     * own list, and Rayzor's wear-off a minute later was kept as its duration.
     */
    type: 'spell-cast',
    pattern: /^(?<caster>You) cast (?<spell>[\w' -]+?), and (?<target>[A-Z][\w'-]*) is .+[.!]$/
  },
  {
    /*
     * The self-cast confirmation that has no `on <target>` frame at all:
     * `You cast ethereal shield, and a shimmering
     * field forms about you.` (corpus), and stock MajorMUD's clauses with no
     * `and`: `You cast mageshield, surrounding yourself in a shimmering
     * field!` (captures/188), `You cast camouflage, blending into your
     * surroundings!` (captures/076). The spell is bounded by the comma; the
     * flavour after it is per-spell realm message data and is not read. No
     * target group — the cast landed on the caster, which is what a targetless
     * confirmation means — so `CharacterTracker` treats an absent target from
     * `You` as self. Below the `on` frame so a targeted cast matches that
     * first, and the `duration` gate in the tracker keeps an offensive
     * `You cast X, and it explodes!` off the buff list.
     */
    type: 'spell-cast',
    pattern: /^(?<caster>You) cast (?<spell>[\w' -]+?), (?!(?:for|healing|regenerating) \d).+[.!]$/
  },
  /*
   * A kai power's confirmation does not say `cast` at all. `You invoke the
   * way of the tiger.` (corpus: swan 20, tiger 4, mantis 1) and `You use your
   * knowledge of pressure points!` (corpus, and live on the sanctioned realm
   * 2026-09-04). Both are the same fact as `You cast X, and …` — a self cast
   * that landed — and were classified as `unknown`, so neither power ever
   * reached `CharacterState.buffs` and `Blessings` recast both on its 30s
   * retry floor all evening (`logs/2026-09-04_12-28-42_main.mudcap.jsonl`).
   * The onset that follows (`You feel ferocious!`, `You are using pressure
   * points!`) is per-power realm message data and is not the signal.
   */
  {
    type: 'spell-cast',
    pattern: /^(?<caster>You) invoke the (?<spell>way of the [\w' -]+?)\.$/
  },
  {
    type: 'spell-cast',
    pattern: /^(?<caster>You) use your knowledge of (?<spell>[\w' -]+?)!$/
  },
  /*
   * A resisted cast, from both sides (themajorbbs, OCI captures 2026-11; and
   * Paradigm's `on … !`): the caster's own line and the room's.
   */
  {
    type: 'spell-resisted',
    pattern:
      /^(?<caster>You) attempt to cast (?<spell>[\w' -]+?) (?:at|on) (?<target>[\w' -]+?), but the spell is resisted[.!]$/
  },
  {
    type: 'spell-resisted',
    pattern: /^(?<target>[\w' -]+?) resisted (?<caster>[A-Z][\w'-]*)'s (?<spell>[\w' -]+)\.$/
  },
  {
    type: 'player-cast-failed',
    pattern: /^(?<caster>[A-Z][\w'-]*) attempted to cast (?<spell>[\w' -]+?), but failed\.$/
  },
  {
    /*
     * The spellcasting roll failed — first-person and targetless, as the wire
     * prints it (`You attempt to cast bless, but fail.`), and with an optional
     * `at <target>` an offensive cast carries (`You attempt to cast unholy
     * force at Covenant, but fail.`). Nothing landed, so a blessing that
     * failed is still due.
     */
    type: 'spell-failed',
    pattern:
      /^You attempt to cast (?<spell>[\w' -]+?)(?: (?:on|at|upon) (?<target>[\w' -]+?))?, but fail\.$/
  },
  {
    type: 'spell-cast',
    /*
     * The `announced` marker separates this *pre-cast announcement* from the
     * confirmation above: a cast that fizzles or is interrupted still printed
     * this line, so the buff tracker must not establish anything from it. In
     * the corpus all 1,198 are third-person (`upon mummy.`), never `upon
     * you`, and a cast landing on this character prints the confirmation
     * frame even on MajorMUD (`Staphloc casts chant on you!`, captures/002).
     */
    pattern:
      /^(?<caster>[A-Z][\w'-]*) (?<announced>moves to cast) (?<spell>[\w' -]+?) upon (?<target>.+?)\.$/
  },
  /*
   * A duration spell ending. Two frames, both corpus-wide (35 and 14 lines):
   * `The effects of <spell> wear off!` — singular, plural, `.` or `!`, with
   * an optional article the spell's own name does not carry (`The effects of
   * the mummy's curse wears off!`) — and the per-spell endings that keep the
   * `wears off` frame: `Your shield of deflection wears off.`, `The song of
   * soothing wears off.`, `Your heroism wears off.`
   *
   * The endings that abandon the frame entirely (`Your skin returns to
   * normal.`, `The silvery aura fades.`) are per-spell realm message data.
   * None of the three realm databases on hand export the Messages table the
   * server reads them from — checked 2026-09-01: `gmud.mdb`, `gmud20230902.mdb`
   * and `data-Paradigm-1.9-TEST.mdb` carry Classes, Info, Items, (Lairs,)
   * Monsters, Races, Rooms, Shops, Spells, TBInfo and nothing else — so they
   * cannot be enumerated, and a pattern per remembered phrasing would be a
   * pattern from memory. A buff whose ending the client cannot read is
   * expired by its configured fallback clock instead (`Blessings`).
   */
  {
    type: 'user-buff-expired',
    pattern: /^The effects of (?:the )?(?<spell>[\w' -]+?) wears? off[.!]$/
  },
  {
    type: 'user-buff-expired',
    pattern: /^(?:Your|The) (?<spell>[\w' -]+?) wears? off[.!]$/
  },
  {
    type: 'attack-warned',
    pattern:
      /^(?:You are overcome with a feeling of guilt and break off your attack\.|To do this action, you must turn off your evil warnings\.)$/
  },
  /*
   * `You take 8 fire damage!` — damage with no attacker, so no blow is recorded.
   * The kind is optional: `You take %d damage!` is the damage shield's default
   * line when the monster has no `ShockMsg` (`ActionFigure.cs:508`, todo 56).
   */
  {
    type: 'user-takes-damage',
    pattern: /^You take (?<damage>\d+) (?:(?<kind>[\w ]+?) )?damage!$/
  },
  /*
   * `You take 1 damage for bashing the door!` — captured live at a locked door
   * (captures/024). `paidFor`: the cost of this character's own command, which
   * neither the room nor a damage shield dealt (`RoomDamageSeen`, `readsAsShield`).
   */
  {
    type: 'user-takes-damage',
    pattern: /^You take (?<damage>\d+) damage for (?<paidFor>[\w ]+?)!$/
  },
  /*
   * The room's own spell on this character, naming what hurt: `You take 4
   * damage from the cold!` (row 1069, spell 400) and `You take 12 damage from
   * the poisonous swamp!` (row 1468, spell 485). Paradigm, OCI captures
   * 2026-11. No `paidFor`: the room dealt it.
   */
  {
    type: 'user-takes-damage',
    pattern: /^You take (?<damage>\d+) damage from (?:the )?(?<kind>[\w' -]+?)!$/
  },
  /*
   * `You are shocked for 3 damage!`: a message row's second line, said to the
   * one it hurts, naming nobody (a monster's damage shield or hit spell). The
   * first `user-hits` frame below read it as this character's blow on a
   * monster named `shocked` and made that the target (todo 56; 13 lines in
   * captures/, 18 rows of this shape in messages.csv).
   */
  { type: 'user-takes-damage', pattern: /^You are (?<kind>[^"]+?) for (?<damage>\d+) damage!$/ },
  // `Your life is drained for 6 damage!` (captures/030, 092, 159), once read as a blow by `Your`.
  {
    type: 'user-takes-damage',
    pattern: /^Your life is (?<kind>drained) for (?<damage>\d+) damage!$/
  },
  /*
   * Who hit whom, for a blow that landed. Three frames and one anchor.
   *
   * The old rule assumed the verb was one word and that everything between it
   * and `for <n> damage!` was a name. Measured on the corpus, a third of its
   * 6,001 matches produced a target or attacker that was not a thing — and
   * 424 of them were this character's own *spell*, which set `combat.target`
   * to `fire an acid jet at Thrag`, a fragment a rule interpolating `{target}`
   * would have sent into the room (docs/capture-analysis.md §2). So, as with
   * `mob-hits`, nothing between the name and the frame is matched: the frame is
   * `for <n> damage!`, and `Classifier` reads the names off the ends of `line`
   * from the room and the realm's table, refusing to guess where neither can.
   *
   * 1. `You <anything> <target> for <n> damage!` — this character's blow; the
   *    target is whatever the fragment *ends* in.
   * 2. `<Name> <anything> you <anything> for <n> damage!` — somebody's blow on
   *    this character. A player's carries no article, and the surprise attack
   *    that decides a PvP fight carries a two-word verb (`Lynx surprise chops
   *    you for 59 damage!`), which is exactly the line the old rule turned
   *    into this character attacking a phantom. The leading word is a name by
   *    grammar, so it may stand in when the room has not listed the attacker
   *    — a hidden player who just opened on you is precisely the one the
   *    room has not listed.
   * 3. Anything else ending in the frame is a blow between two other parties,
   *    recorded against the target's ledger and touching neither `target` nor
   *    `attackers`.
   */
  {
    type: 'user-hits',
    pattern: /^(?<attacker>You) (?<line>[^"]+?) for (?<damage>\d+) damage!/,
    resolve: 'target',
    // A plain one-verb blow on something nothing has listed still names its
    // target by grammar; a spell or a throw does not. See `targetByGrammar`.
    nameFallback: true
  },
  {
    type: 'user-hits',
    pattern:
      /^(?<line>(?<first>[A-Z][\w'-]*)(?: [^"]*?)?) (?<target>you)\b[^"]*? for (?<damage>\d+) damage!/,
    resolve: 'attacker',
    nameFallback: true
  },
  /*
   * A monster's spell on this character. `Spell.cs` composes the caster as
   * `(needsTheNamePrefix ? "The " : "") + Name`, and the test that sets the
   * prefix (`(MessageStyle & 32) == 1`, `Spell.cs:814`, GreaterMUD source) is
   * never true, so the line carries no article and the monster's name as the
   * realm spells it, lowercase on Paradigm (orohost wire, Soul 2026-10-07):
   *
   *     orc shaman casts harm on you for 17 damage!
   *     moaning spirit draws the breath from your body for 7 damage!
   *
   * The second has no `you` beside the figure, only `your body`. Lowercase,
   * so no player's blow reaches it, and `named`: a sentence the room and the
   * realm cannot name is left to the catch-all as a blow between two others.
   */
  {
    type: 'mob-hits',
    pattern: /^(?<line>[a-z][^"]*?\b(?:you|your body)\b[^"]*?) for (?<damage>\d+) damage!/,
    named: true
  },
  {
    /*
     * A drain on somebody named first: `HellSpawn's life is drained for 8
     * damage!` (captures/082, 157, 159), `Bloody Executioner's life is drained
     * for 4 damage!` (082), and the energy drain `HellSpawn is drained of 40
     * life!` (159, 055). The catch-all read the possessive as the attacker and
     * the realm's message table the second as a sentence; a member's bar
     * takes either off (todo 142).
     */
    type: 'user-hits',
    pattern:
      /^(?<target>[A-Z][\w'-]*(?: [A-Z][\w'-]*)*)'s life is drained for (?<damage>\d+) damage!$/
  },
  {
    type: 'user-hits',
    pattern: /^(?<target>[A-Z][\w'-]*) is drained of (?<damage>\d+) life!$/
  },
  {
    /*
     * Damage nobody swings, on somebody named first: `Brakkle is chilled for 1
     * damage!` (Rayzor's log, 2026-10-10), `Kur is scorched for 14 damage!`
     * (captures). The catch-all below read the victim as the attacker.
     */
    type: 'user-hits',
    pattern: /^(?<target>[A-Z][\w'-]*) is (?<effect>[a-z]+) for (?<damage>\d+) damage!$/
  },
  {
    type: 'user-hits',
    pattern: /^(?<line>[^"]+?) for (?<damage>\d+) damage!$/,
    resolve: 'both',
    nameFallback: true
  },
  {
    /*
     * The per-spell onset. Learned from the cast it follows, never mapped to a
     * spell by its own wording — see the block type. `!`-anchored, so the `st`
     * sheet's `You feel safe from evil! (90s)` timer form (which the
     * `player-status` batch swallows and the tracker reads out of the sheet
     * text) is a different line and not caught here.
     *
     * **Below every damage frame, deliberately.** `You feel a stabbing pain
     * for 96 damage!` (captures/039) is a blow, not an onset, and this pattern
     * is wide enough to take it — so the combat frames above get it first and
     * the lookahead refuses it outright even if the order ever moves. Sitting
     * here costs nothing: an onset carries no damage clause, so nothing
     * captured reaches the frames above by mistake.
     */
    type: 'spell-onset',
    pattern: /^You feel (?!.*\bfor \d+ damage\b)(?<effect>[\w' -]+?)!$/
  },
  /*
   * `<Name> moves to attack you!` — a player opening on this character, a full
   * round before the first damage line. 87 lines in 36 captures and every one
   * a player name. With somebody else as the target it says what everybody
   * else is fighting; `everyone in the room` is the area attacker.
   */
  {
    type: 'player-attacks',
    pattern: /^(?<attacker>[A-Z][\w'-]*) moves to attack (?<target>.+?)[.!]$/
  },
  /*
   * A guard stepping in front of the monster this character attacked, sent
   * only to the attacker (`AttackCommand.cs:342`, `Player.cs:6138`): both are
   * the realm's names, bare, and no full stop ends it. Paradigm's wire (four
   * sessions, 2026-09-12..19) and sixteen lines in seven captures. Above the
   * talk rules, so neither name may carry a colon or a quote and no stop may
   * end it: a player's gossip of the phrase is talk, not a guard (763, review).
   */
  {
    type: 'mob-protects',
    pattern: /^(?<guard>[^\s:"][^:"]*?) moves to protect (?<ward>[^:".!?]*[^\s:".!?])$/
  },
  /*
   * A swing between two other parties that did not land. The verb is the
   * weapon's, the weapon suffix is an item name, and both are realm data; the
   * frame is `<who> <verb> at <whom>[ with <its> <weapon>]!`. `You ... at` is
   * claimed by `user-misses` above and `The ... you` by `mob-misses`, so what
   * is left is a player at a monster or a monster at a player — the sixth of
   * the corpus that was unread (docs/capture-analysis.md §4).
   *
   * The attacker is found in the words before `at` from the room and the
   * realm, as a monster's blow on this character is (`mob-misses`), because
   * a verb can be two words: `The red wyvern swoops down at Fatty!` read with
   * a one-word verb made a monster called `red wyvern swoops` (todo 834).
   * A player's capitalised name is one by grammar; an article never is.
   *
   * Paramud ends some monsters' misses at another player with a space before
   * the CRLF (`The big cave worm lunges at Beanis! `; `The big acid slime
   * flails at Beanis!` in the same session has none). Wire 2026-10-08: 102
   * such lines in one session, all unread and offered to the effect lore as
   * onsets, so the trailing space is allowed. GreaterMUD's `Mob.cs:1754`
   * writes none.
   *
   * The target is `CurrentTarget.Name` (`Mob.cs:1754`): a name, never led by
   * `the` and never carrying a clause. `clutches at the sky!` and `points at
   * SandTiger and clenches his fist!` (captures/054:88, 064:48) are gestures,
   * and read as misses they put `the sky` in the room as a monster.
   */
  /*
   * The same swing with the target's own answer after a comma, which the rule
   * below cannot carry (its target holds no comma): `The embalmed horror swings
   * at Brakkle, but he dodges out of the way!`, `… with their khopesh sword, but
   * he dodges!`, `…, but his armour deflects the blow!` and `The bog ray
   * charges at Bemir, who dodges out of the way!` (Paradigm, OCI captures
   * 2026-11; 9,800 lines unread). Each tail is a fixed clause, as the
   * `mob-misses` tails above are, so a death sentence ending `, and dies!`
   * never reads as a miss.
   */
  /*
   * The same negation as the room sees it, on a party member: `Brakkle negates
   * embalmed horror's cast of breathes!` (Paradigm, OCI captures 2026-11).
   * The monster's spell missed the player, so a swing between two others.
   */
  {
    type: 'player-misses',
    pattern:
      /^(?<target>[A-Z][\w'-]*) negates (?:the )?(?<line>[a-z][\w' -]*?)'s cast of (?<spell>[\w' -]+)!$/,
    resolve: 'attacker'
  },
  {
    type: 'player-misses',
    pattern:
      /^\s*(?<line>(?!You\b)(?:(?<first>[A-Z][\w'-]*)|[a-z][\w'-]*)(?: [\w'-]+)+?) at (?<target>(?!you\b|[Tt]he )(?:(?! and )[\w' -])+?)(?: with (?:his|her|its|their) (?<weapon>[\w' -]+?))?(?:, but (?:he|she|it|they) dodges?(?: out of the way)?|, but (?:his|her|its|their) armou?r deflects the blow|, who dodges out of the way)!\s*$/,
    resolve: 'attacker',
    nameFallback: true
  },
  {
    type: 'player-misses',
    pattern:
      /^\s*(?<line>(?!You\b)(?:(?<first>[A-Z][\w'-]*)|[a-z][\w'-]*)(?: [\w'-]+)+?) at (?<target>(?!you\b|[Tt]he )(?:(?! and )[\w' -])+?)(?: with (?:his|her|its|their) (?<weapon>[\w' -]+?))?!\s*$/,
    resolve: 'attacker',
    nameFallback: true
  },
  {
    type: 'player-misses',
    pattern:
      /^\s*(?<attacker>[\w'-]+)'s (?<verb>\w+) at (?<target>[\w' -]+?) hits, but glances off (?:its|his|her|their) armou?r\.$/
  },
  /*
   * A player's death is composed in `Player.cs` — `<Name> drops to the
   * ground!`, then `<Name> is dead.` — unlike a monster's, which is realm data
   * and deliberately unmatched. 105 lines, 91 distinct names, all players.
   * `dead` tells the death from the fall before it: only the dead leave the
   * party (`withMemberDead`).
   */
  {
    type: 'player-dies',
    pattern: /^(?<player>[A-Z][\w'-]*) (?:drops to the ground!|(?<dead>is dead)\.)$/
  },
  /*
   * Somebody else sitting down, and which of the two it is.
   *
   * The party roster prints a flag for this and a listing costs a command, so
   * the sentence is the free half of the standing shape: `party` establishes
   * who is resting and this keeps it true until the next one. Only the two
   * sit-down verbs are composed by the server; **nothing announces standing
   * up**, in 214 captures or on the wire, so a rest ends silently and only a
   * fresh listing clears it.
   */
  {
    type: 'player-rests',
    pattern: /^(?<player>[A-Z][\w'-]*) (?<verb>stops to rest|kneels to meditate)\.$/
  },

  /* ----------------------------------------------------- conversation */
  /*
   * Read out of `CommManager.cs` rather than seen on the wire; both shapes are
   * ones a live check would only produce with a second player doing something
   * specific, and both were invisible to this client until the server's own
   * source said they existed. See docs/greatermud/communication.md.
   *
   * A *directed* say, which must precede the general one below or the general
   * one swallows it and reports the message as `(to you) "..."`.
   */
  {
    type: 'conversation-directed',
    pattern: /^(?<player>\w+) says \(to (?<target>\w+)\) "(?<message>.+)"/
  },
  /* A yell carries from an adjacent room, and names the direction, not a player. */
  {
    type: 'conversation-yell',
    pattern: /^Someone yells from the (?<direction>[\w ]+) "(?<message>.+)"/
  },
  /*
   * A monster's scripted shout: `The cultist sneers and shouts, "Your flesh
   * shall feed the Old One!"` (the dark adherent's death spell, printed after
   * each kill), `The fanatic screams "Death to those who oppose the Blood
   * God!"`, and the town's `A voice shouts aloud "Read the bulletin in the
   * Adventurer's Guild!"` (Paradigm and themajorbbs, OCI captures 2026-11).
   * Nobody said it on a channel, so it is `mob-shouts` and no talk rule: as
   * `conversation-yell` the Talk card drew every dark adherent's death as
   * this character yelling (2026-12-03, 2,870 lines in Festus's logs).
   */
  {
    type: 'mob-shouts',
    pattern:
      /^(?:(?:The|A|An) )?(?<mob>[a-z][\w' -]*?)(?: \w+ and)? (?:shouts|screams|yells|bellows|roars)(?: aloud)?,? "(?<message>.+)"$/
  },
  /*
   * The server tells you when it has stopped listening to chat — unlike the
   * command window, which discards in silence. Worth its own type: it is the
   * one place automation can learn it is being ignored.
   */
  { type: 'comms-throttled', pattern: /^Too many messages sent - please wait/ },
  { type: 'conversation-gossip', pattern: /^(?<player>\w+) gossips: (?<message>.+)/ },
  { type: 'conversation-broadcast', pattern: /^Broadcast from (?<player>\w+) "(?<message>.+)"/ },
  /*
   * `(ghosting - <gang>) ` prefixes a gangpath an admin is observing. An anchor
   * at the start of the line misses every one of them.
   */
  {
    type: 'conversation-gangpath',
    pattern: /^(?:\(ghosting - [^)]*\) )?(?<player>\w+) gangpaths: (?<message>.+)/
  },
  /*
   * Auction. Added after a live check: `Soul auctions: ...` fell through as
   * `unknown`, so the one channel a trader watches all day was invisible to a
   * client that could already see gossip.
   */
  { type: 'conversation-auction', pattern: /^(?<player>\w+) auctions: (?<message>.+)/ },
  { type: 'conversation-telepath', pattern: /^(?<player>\w+) telepaths: (?<message>.+)/ },
  /*
   * A page, from the BBS around the game: an account name, the module it was
   * sent from, and the message after a colon and one or two spaces. Paradigm
   * (the user's own session, 2026-10-30) and stock MajorMUD (captures/025:
   * `Zoe is paging you from MajorMUD:  can't get in`). `/p soul hi` is
   * answered with the receipt below, which has no spaces inside its dashes.
   */
  {
    type: 'conversation-page',
    pattern: /^(?<player>\w+) is paging you from (?<where>[^:]+):\s+(?<message>.+)/
  },
  { type: 'conversation-page', pattern: /^---Page sent to (?<player>\w+)---/ },
  /*
   * The receipts for a message this character addressed to one person, which
   * are the only thing on the wire that says either went out — neither `/Soul
   * hi` nor `>Soul hi` is echoed back as a sentence the way a yell is.
   *
   * `Sent` and `Directed` are capitalised. The telepath receipt was written
   * here from the shape rather than from the bytes and spelled `sent`, so it
   * matched nothing for as long as it has existed: every telepath sent from
   * this client was invisible to it. Captured 2026-08-27, and
   * `CommManager.cs` agrees (docs/greatermud/communication.md).
   */
  { type: 'conversation-telepath', pattern: /^--- Telepath Sent to (?<player>\w+) ---/ },
  { type: 'conversation-directed', pattern: /^--- Message Directed to (?<player>\w+) ---/ },
  { type: 'conversation-yell', pattern: /^(?<player>\w+) yells "(?<message>.+)"/ },
  { type: 'conversation-yell', pattern: /^You yell "(?<message>.+)"/ },
  /*
   * A command the server did not recognise, which it therefore *said out loud*.
   *
   * Captured from the live server: `exits`, `time`, `skills`, `stats` and
   * `gold` all came back as `You say "..."`. This is not a curiosity — it means
   * an unrecognised command is broadcast to everyone in the room, so a typo in
   * a rule file does not fail quietly, it speaks. The client should be able to
   * say so.
   *
   * Ahead of `conversation-local` and guarded in `Classifier`: it only claims
   * the line when the message is exactly the command just sent. Someone typing
   * `say exits` is having a conversation, and falls through to the rule below.
   */
  { type: 'command-not-understood', pattern: /^You say "(?<message>.+)"/ },
  /*
   * This character's own say, with **no `player` group** — the shape `You
   * yell` above already has, for the reason this one needed it.
   *
   * `You` is a pronoun the server writes where a name would go, and the
   * generic rule below captured it as one. Everything downstream believed it:
   * `trackPlayers` filed a player called `You` in the registry (it is not this
   * character's name, so the self check let it through), the Talk card drew it
   * as a control because the registry knew it, and clicking it opened a Player
   * flyout headed `You  OFFLINE`. Reported 2026-09-02 with the screenshot.
   *
   * Absence is how this client already says *this character said it*: the card
   * draws its own word for it and the registry files nobody. A player really
   * called `You` loses their line to this, which is the trade `You yell` made
   * first and the same trade `command-not-understood` makes one line above.
   */
  { type: 'conversation-local', pattern: /^You says? "(?<message>.+)"/ },
  { type: 'conversation-local', pattern: /^(?<player>\w+) says? "(?<message>.+)"/ },

  /* --------------------------------------------------------- presence */
  /*
   * Somebody walking into, or out of, *this room*.
   *
   * A different fact from entering the realm, and the more urgent one: the
   * realm is large and this room is where a fight happens. Captured verbatim
   * from `npm run probe:party` — two characters, one walking to the other.
   */
  /*
   * A player's name is capitalised; a lowercase word is a monster
   * (`shade walks into the room from the north.`, captures/002:548), which
   * the monster rules below read. Up and down are worded apart:
   * `FourQueTwo just left upwards.` (captures/006:40), `Alathar walks into
   * the room from below.` (captures/113:5) (todo 826). A player entering the
   * realm where they stood comes `from nowhere` (`Brakkle walks into the room
   * from nowhere.`, the user's log, 2026-10-29); read by the monster rule it
   * added him to the room a second time. A sneaking player the character
   * noticed is the same arrival and departure behind `You notice`, worded
   * `sneaking in from` (`Player.cs:723`) or MajorMUD's `sneak in from`
   * (captures/063:3, 119:2) and `sneaking out` (`Player.cs:625`, 076:67);
   * unread, the monster rule took `You notice Caemin` for a name.
   */
  {
    type: 'player-arrives-room',
    pattern: new RegExp(
      `^(?:You notice )?(?<player>[A-Z]\\w*) +(?:walks into the room|sneak(?:ing)? in) from (?:the (?<direction>${COMPASS})|(?<vertical>above|below)|nowhere)\\.$`
    )
  },
  {
    type: 'player-leaves-room',
    pattern: new RegExp(
      `^(?:You notice )?(?<player>[A-Z]\\w*) +(?:just left|sneaking out) (?:to the (?<direction>${COMPASS})|(?<vertical>up|down)wards)\\.$`
    )
  },
  /*
   * A monster leaving (todo 826): the server's own `<mob> just left to the
   * <dir>.` (`big elite guardsman just left to the west.`, the wire,
   * 2026-09-21 soul log; captures/005:833), and the realm's departure verbs,
   * which are per-monster data like the arrival's (`A giant crab scurries off
   * to the north.`, `The large wild dog lopes out to the west!`, festus logs).
   * A room's own prose can end the same way (`smooth tunnel leads out to the
   * east.`, captures/005:293), so `Classifier` never reads either frame inside
   * a description.
   */
  {
    type: 'mob-leaves-room',
    pattern: new RegExp(
      `^(?:(?:A|An|The) )?(?<mob>.+?) just left to (?:the )?(?<direction>${COMPASS}|above|below)[.!]$`
    ),
    outsideDescription: true
  },
  /*
   * And the realm's own verb (`MoveMessage.Line2`) or the server's default
   * where a monster has none, `<mob> exits the room to the <exit>.`
   * (`Mob.GetMobExitMessage`, source only).
   */
  {
    type: 'mob-leaves-room',
    pattern: new RegExp(
      `^(?!You )(?:(?:A|An|The) )?(?<line>.+?)(?: (?:out|off|away)(?: of the room)?| the room) to (?:the )?(?<direction>${COMPASS}|above|below)[.!]$`
    ),
    outsideDescription: true
  },
  /*
   * Another player seen in this room (themajorbbs, Paradigm; OCI captures
   * 2026-11). A capitalised single name is a player, as the arrival rules
   * above take it; `You` never is one.
   */
  {
    type: 'player-seen',
    pattern:
      /^(?!You )(?<player>[A-Z][\w'-]*) (?<verb>removes|wears|wields|lights (?:his|her|their)) (?<item>[\w' -]+?)[.!]$/
  },
  {
    type: 'player-seen',
    pattern: new RegExp(
      `^(?!You )(?<player>[A-Z][\\w'-]*) (?<verb>is looking|runs into the wall|ran into the wall) to the (?<direction>${COMPASS})\\.$`
    )
  },
  {
    type: 'player-seen',
    pattern:
      /^(?!You )(?<player>[A-Z][\w'-]*) (?<verb>looks) (?<target>[A-Z][\w'-]*) up and down\.$/
  },
  {
    type: 'player-seen',
    pattern: /^(?!You )(?<player>[A-Z][\w'-]*) (?<verb>is searching for exits)\.$/
  },
  {
    type: 'player-seen',
    pattern:
      /^You see (?<player>[A-Z][\w'-]*) (?<verb>buy|making a withdrawal|making a deposit)(?: (?<item>[\w' -]+?))?\.$/
  },
  /*
   * And a bash that worked, which `Door.TryBashDoor` prints without `attempt`
   * (`You see Festus bash the door to the west.`, then `Festus just left to
   * the west.`; `… bash the door above you.`, Paradigm and themajorbbs, OCI
   * captures 2026-11): the door is open now, so nothing asks for help.
   *
   * One `direction` group behind two lookaheads, because a group name used in
   * both arms of an alternation is a syntax error before Node 23, and CI and
   * `engines` allow 20 and 22.
   */
  {
    type: 'door-swings',
    pattern:
      /^You see (?<player>[A-Z][\w'-]*) (?<state>bash) the (?<barrier>door|gate|portcullis|trap door) (?:to the (?=[a-z]+\.$)|(?=(?:above|below) you\.$))(?<direction>[a-z]+)(?: you)?\.$/
  },
  /*
   * A monster knocked to the floor by a smash, and getting up again
   * (themajorbbs, OCI captures 2026-11: `smash coral lobster`, then more
   * blows, then `falls dead!`). Named only where the room or the realm knows it.
   */
  {
    type: 'mob-floored',
    pattern: /^(?:The )?(?<line>[a-z][\w' -]*?) is smashed to the floor defenseless!$/
  },
  {
    type: 'mob-floored',
    pattern: /^Slightly dazed (?:the )?(?<line>[a-z][\w' -]*?) (?<rises>rises) from the floor\.$/
  },
  {
    type: 'player-looks',
    pattern: /^(?<player>[A-Z][\w'-]*) is looking (?<at>around the room|at you)\.$/
  },
  /*
   * `Player.TrySearch` breaks the searcher's stealth and then says this to the
   * room (GreaterMUD `Player.cs:1326`, source; captures 001, 012, 029), so a
   * searcher missing from `Also here:` is standing here, and a reprint now
   * names them.
   */
  { type: 'player-searches', pattern: /^(?<player>[A-Z][\w'-]*) is searching the area\.$/ },
  /*
   * A search finding a hidden player (todo 87): one line per player found,
   * before the prompt; each is taken out of hiding and not told
   * (`Player.cs:1404-1415`, source). The wire (orohost, Rayzor Blade,
   * 2026-10-10) and captures 008, 015, 022, 037, 062, 088. Unread, it was
   * taken for a spell landing and filed as a passing effect.
   */
  { type: 'player-found-hiding', pattern: FOUND_HIDING },
  /*
   * A *monster* walking in, which is a different sentence and a different fact.
   *
   * `A large lashworm crawls into the room from the above!` — and the arrival
   * verb is per-monster realm data exactly like the attack message
   * (docs/greatermud/messages.md records the template as
   * `A %s slithers in from %s.`), so once again only the frame is matched and
   * `Classifier` names the monster afterwards.
   *
   * Without it the room's occupant list only ever shrank. A monster that walked
   * in after the last `Also here:` was invisible to everything that reads the
   * room — which is how a client came to spend four commands attacking a
   * monster it had already killed while a second one it had never heard of hit
   * it thirty times.
   *
   * Both endings are accepted because the realm supplies the whole sentence and
   * a full stop is as likely as an exclamation mark — and so are both
   * prepositions: one realm writes `crawls into the room from the above!` and
   * `creeps in the room from the above!` for two monsters in the same room,
   * which is one more reminder that everything but the frame is data. The
   * article is optional for the same reason: `angry carrion beast moves into
   * the room from the east.` arrived without one (live, 2026-08-27), and the
   * article is part of the sentence the realm's operator typed, not the frame.
   */
  {
    type: 'mob-arrives-room',
    pattern:
      /^(?:(?:A|An|The) )?(?<line>.+?) (?:in(?:to)? the room from|in from) (?:the )?(?<direction>[\w ]+)[.!]$/,
    outsideDescription: true
  },
  /*
   * A monster appearing with no way named, in a sentence no movement row
   * holds: `A buccaneer walks into the room.`, `A snake slithers into the
   * area!`, `A huge insectoid creature emerges from the jungle!` (Paradigm and
   * themajorbbs, OCI captures 2026-11). The article and a lower-case name say
   * monster, and `named` holds it to one the room or the realm knows, so a
   * room's prose (`A cold wind blows in from the sea.`) names nobody and
   * moves on. No direction: the line is printed for a walk-in and a spawn alike.
   */
  {
    type: 'mob-arrives-room',
    pattern:
      /^(?:A|An|The) (?<line>[a-z][^.!,]*?) (?:\w+ (?:into|in) the (?:room|area)|(?:emerges|appears|rises|crawls|leaps) (?:from|out of) the [a-z ]+)[.!]$/,
    outsideDescription: true,
    named: true
  },
  /*
   * The one death sentence the server composes itself. `Mob.cs:1235` prints
   * `mobType.DeathMessage.Line3` — free text per monster type, no grammar to
   * match, `The mutant sighs softy, and dies!` typo and all — and falls back to
   * `<name> falls to the ground dead.` for a monster whose builder left the
   * field empty. **Read from the server's source, 2026-09-12; no capture holds
   * it.** Every other death sentence is learned per realm from the line that
   * arrives immediately before `You gain N experience.` and names the
   * target (`CharacterTracker`, `RealmLore.deathOf`), and then classified
   * here as `mob-dies` by exact sentence.
   */
  {
    type: 'mob-dies',
    pattern: /^(?:(?:A|An|The) )?(?<line>.+?) falls to the ground dead\.$/
  },

  /*
   * A travel party, announced rather than asked for. All captured live.
   *
   * The realm calls it *following* rather than joining, which is why the shapes
   * read the way they do: `invite` offers, `join` accepts, and what the server
   * reports is who is following whom.
   */
  { type: 'party-invited', pattern: /^You have invited (?<player>\w+) to follow you\.$/ },

  /*
   * `wealth` — the purse by denomination, in one line.
   *
   * Captured live 2026-08-28: `You have 22 platinum pieces, 50 gold crowns,
   * 3 silver nobles, 4 copper farthings.` against a `Wealth: 225034` from the
   * same session, which is exactly 220 000 + 5 000 + 30 + 4 on the measured
   * ladder. One line for what the `i` listing spends five on, and it was the
   * only thing `npm run probe:tour` found unread that was worth reading.
   *
   * **The noun after the number is not in the pattern**, because it is realm
   * data — `captures/024` has a realm that renamed the runic coin to a `dime
   * bag`. Every part is `<number> <lower-case words>` and the *tracker* decides
   * which denomination each one is, matching the first word exactly as the `i`
   * listing does; a part that names none makes the whole line nothing, so a
   * sentence of the same shape about something else cannot become a purse.
   *
   * Below the other `You have …` rules, which are all more specific, and the
   * digit is what keeps it from reaching them: none of `no keys`, `removed`,
   * `invited`, `moved to the`, `already cast` or `progressed too far` begins
   * with a number.
   */
  {
    type: 'user-wealth',
    pattern: /^You have (?<coins>\d+ [a-z][a-z ]*?(?:, \d+ [a-z][a-z ]*?)*)\.$/
  },
  // The same invitation from the other side, captured live: the leader is
  // named and the pronoun is realm data, so only the frame is matched.
  //
  // It is `leader`, not `player`, because the two sentences are opposite facts
  // wearing one block type — this character invited somebody, or somebody
  // invited this character — and the name of the capture is the only thing that
  // says which. Sharing one name is how another player's loot once landed in
  // this character's pack (`player-gets`); here it would have put the inviter
  // into the party of whoever they invited.
  {
    type: 'party-invited',
    pattern: /^(?<leader>\w+) has invited you to follow (?:him|her|them|it)\.$/
  },
  /*
   * Printed above the roster, and only when this character is not the leader —
   * and again, with `already` in it, when `follow` names somebody this
   * character is following.
   *
   * The second spelling is the same fact and was unread until 2026-08-30: it
   * is in the corpus once (`You are already following Swampfox.`) and arrived
   * on the wire in the overnight run's first minute, where the client
   * concluded it was following nobody and re-formed the party every two
   * minutes all evening. A refusal that restates the state is still a
   * statement of the state.
   */
  { type: 'party-following', pattern: /^You are (?:already )?following (?<leader>\w+)\.$/ },
  /*
   * `join` is answered `You are now following Nito` with no full stop on the
   * Omniverse BBS and The Major BBS (yang's and soul's wires, 2026-11-12);
   * capture 112 has one. Unread, yang's client did not know it followed Nito.
   */
  {
    type: 'party-joined',
    pattern: /^(?:(?<player>\w+) started to follow you\.|You are now following (?<leader>\w+)\.?)$/
  },
  {
    type: 'party-left',
    pattern:
      /^(?:(?<player>\w+) is no longer following you|You are no longer following (?<leader>\w+))\.$/
  },
  /*
   * The leader's screen when the last member's drop empties the party, right
   * after `<Name> is no longer following you.` (Rayzor, OCI, 2026-10-31;
   * `party` then answers `You are not in a party`). Names nobody. Unread, it
   * reached the onset learning and was kept as cure poison's start.
   */
  { type: 'party-left', pattern: /^(?<disbanded>Your party has been disbanded)\.$/ },
  /*
   * `uninvite <name>`, captured live (2026-08-28). The offer is withdrawn before
   * it was ever accepted, so the server answers about the *followers* rather
   * than about the party. Unread, an invitation the player had already cancelled
   * stayed on the card until the next `party`.
   */
  {
    type: 'party-left',
    // `removed` tells the leader's own uninvite from a member leaving (`PartyWait`).
    pattern: /^(?<player>\w+) (?<removed>has been removed) from your followers\.$/
  },
  {
    type: 'party-rank-changed',
    pattern: /^(?<player>\w+) just moved to the (?<rank>front|middle|back) rank in your group\.$/
  },

  /*
   * Somebody joining or leaving **this character's gang**, broadcast to every
   * member. Captured live (2026-08-29) and confirmed in `JoinCommand.cs:95`
   * and `LeaveCommand.cs:45`, which send them to the gang as a whole.
   *
   * This is the maintained-listing shape, and here it has teeth beyond a card
   * being current: gang membership is a **permission**. `automation.remotes`
   * grants `@` commands to whoever shares this character's gang, so somebody
   * who has just left must stop being answered at once, and somebody who has
   * just joined starts being answered. Without these the client kept answering
   * a former member until the next `who` happened to land — a permission that
   * outlives the thing it was granted for.
   *
   * The leaving line names the gang; the joining line does not, because it is
   * sent only to that gang's own members and there is only one it can mean.
   */
  { type: 'gang-joined', pattern: /^(?<player>\w+) just joined your gang\.$/ },
  /* `gb` from a character in no gang. Read so the one line a gangless
     character gets on entering the realm is typed rather than unclassified. */
  { type: 'gang-none', pattern: /^You are not in a gang at the present!$/ },
  { type: 'gang-left', pattern: /^(?<player>\w+) has left (?<gang>.+)\.$/ },
  // The same fact about this character, captured live: `backrank` answers
  // `You have moved to the back ranks of your group.` and names nobody.
  //
  // The middle rank is the roster's `Midrank` said as a sentence — `mid`
  // answers `You have moved to the middle ranks of your group.` (live,
  // 2026-08-27), and it went unmatched, so this character's own row stayed
  // wherever the last listing put it until the next `party`. The third-person
  // spelling above is the same word in the same frame; the corpus has only
  // ever shown front and back said about somebody else.
  {
    type: 'party-rank-changed',
    pattern: /^You have moved to the (?<rank>front|middle|back) ranks? of your group\.$/
  },
  // The `st` sheet's own line. Its own type: nothing moved, so no `party` is asked for.
  { type: 'party-rank-stated', pattern: OWN_RANK_LINE },

  {
    /*
     * The first line of `look <player>`: the name in brackets and the gang in
     * parentheses when there is one.
     *
     *     [ Nester TheDupe ] (Old Guard)
     *     [ Sirkilla Dathrilla ]
     *
     * Thirteen corpus files across fifteen gangs print the first shape and
     * two print the second, so an absent gang is the server saying there is
     * none rather than a fold. The only per-player statement of gang
     * membership on the wire besides the `who` row's `of <gang>`, and the two
     * agree where both appear (captures/076 prints Nester both ways).
     *
     * **The space before the parenthesis is optional, and the wire is why.**
     * All 25 corpus occurrences are MajorMUD and print `] (Gang)`; GreaterMUD
     * live prints `](Valor)` with none (2026-08-29). Requiring the space
     * matched neither the name nor the gang on this realm — and because the
     * `[ Name ]` line is what the equipment block below is filed against,
     * every `look <player>` here recorded nothing at all: the Worn tab said
     * "nobody has looked" about a player who had just been looked at.
     */
    type: 'player-look',
    pattern: /^\[ (?<name>[A-Z][\w'-]*)(?: (?<last>[^\]]+?))? \](?: ?\((?<gang>.+)\))?\s*$/
  },
  {
    /*
     * The sentence `look <player>` prints under the name — the only place on
     * the wire that states somebody's race and class outside a gang listing.
     *
     *     Trickster is a massive, muscular Nekojin Ranger with no hair and
     *     Youngblood is a massive, well built Goblin Ninja with short silver
     *
     * `Player.ObjDesc` composes it as `<name> is a <health word>, <strength
     * word(s)> <race> <class> with <hair> hair and <eye> eyes.` — the health
     * word is always one (`massive`, `stout`), the strength word one or two
     * (`muscular`, `heroically proportioned`), and race and class sit
     * immediately before ` with `. That is the whole frame this matches: the
     * adjectives are realm-flavoured prose and are not listed, exactly as a
     * combat verb is not.
     *
     * **It ends at ` with `, not at the full stop**, because the server folds
     * the sentence at its own width and the fold routinely lands inside it
     * (four corpus files, one of them mid-phrase). Everything worth reading is
     * before the fold; demanding `eyes.` on the same line would read none of
     * them. A line whose fold lands *before* ` with ` matches nothing and
     * teaches nothing, which is the right answer for a line that does not
     * carry the pair.
     *
     * A character under `ShadowForm` prints no description at all
     * (`Player.ObjDesc`), so an absent sentence is never an absent race.
     *
     * Hair, eyes and the pronoun are read where the line carries them through
     * `He moves` (todo 20261019-0931-01): a look at yourself folds at about
     * 150 characters (orohost, wire). Where the fold lands before that, the
     * `player-described` record below reads the sentence whole.
     */
    type: 'player-described',
    pattern: new RegExp(`${DESCRIBED_OPENING}(?:${DESCRIBED_LOOKS})?`)
  },
  /*
   * All a look prints under the name for somebody whose worn gear hides them
   * (black embroidered robes; captures/066, OCI 2026-12-24): no description and no gear.
   */
  { type: 'player-described', pattern: /^A shadowy figure\s*$/ },
  { type: 'player-enters', pattern: /^(?<player>\w+) just entered the Realm\./ },
  { type: 'player-exits', pattern: /^(?<player>\w+) just left the Realm\./ },
  // `hung up` is MajorMUD's other word for a dropped line (captures/091:59, 36 in all).
  { type: 'player-disconnects', pattern: /^(?<player>\w+) just (?:disconnected|hung up)!!!/ },

  /* --------------------------------------------------------- movement */
  /*
   * `There are no exits to the south!` — the server refusing to describe a
   * direction: what `l s` gets at a wall, a hidden exit nobody has found, a
   * text exit or a remote-action one. It is the **look** path's sentence and
   * never the move path's — `TryLookThroughExit` in HiddenExit.cs, TextExit.cs
   * and RemoteActionExit.cs (and `lock <direction>`), where a move is refused
   * with `There is no exit in that direction!`. Live 2026-09-05
   * (`2026-09-05_06-17-12_festus.mudcap.jsonl`, t=12182876) and five times in
   * the corpus. Unread, the peek it answers stayed at the head of the
   * expectation queue and every room block after it answered one claim late;
   * see `Expectations.shiftPeekRefused`. Its own type rather than a fourth
   * `direction-failed` shape because `Walker` acts on that one as its step
   * being refused, and a player's look during a walk is not. The direction is
   * the server's own word, kept as printed; up and down carry none.
   *
   * Up and down have no `to the`: `LookCommand` prints `Exit.GetLookExitName`,
   * which is `downwards` and `upwards` for those two (Exits.cs:567).
   * `downwards` is on the wire (themajorbbs, rayzormajor 2026-11-28, three
   * `l d`); `upwards` rests on the server's source alone. Unread, the three
   * looks put every room after them two to four claims behind for a minute,
   * and auto-search waited the whole time for typed moves it had already seen.
   */
  {
    type: 'peek-failed',
    pattern: /^There are no exits (?:to the (?<direction>[a-z]+)|(?:down|up)wards)!/
  },
  /*
   * `The door is closed in that direction!` — the same refusal at a shut door:
   * `Door.TryLookThroughExit` (Door.cs:98), where a move prints `The door is
   * closed!` (Door.cs:112). Every sighting answers `l <direction>`: captures/002
   * line 1695 and 003 line 2 (MajorMUD), and `2026-09-23_09-33-51_festus.log`
   * 12454–12456, where `n` got the short sentence and `l n` this one. Read as
   * a refused move, a player's look at a shut door stopped a walk.
   */
  { type: 'peek-failed', pattern: /^The (?<barrier>door) is closed in that direction!/ },
  { type: 'direction-failed', pattern: NO_EXIT },
  /*
   * The barrier is captured because the two `direction-failed` shapes are not
   * the same fact. `There is no exit in that direction!` means the realm data
   * was wrong and no retry helps; a closed door is closed until something opens
   * it, and `open` is the thing that opens it. `Walker` reads the difference —
   * see `automation.movement.openDoors`.
   */
  {
    type: 'direction-failed',
    pattern: /^The (?<barrier>door|gate|portcullis) is closed!/
  },
  /*
   * The same refusal in another sentence: `e` at `Obvious exits: closed door
   * east, west` got `There is a closed door in that direction!` (OCI,
   * `2026-12-17_19-49-52_yang.log`, 20:20:47). Unread, a run waited out its
   * eight seconds for a room and Yang was killed in them. Only a door is on
   * the wire in these words.
   */
  { type: 'direction-failed', pattern: /^There is a closed (?<barrier>door) in that direction!/ },
  /*
   * `You may not go through this exit!` — a gate on alignment or level, not a
   * wall and not a door. It consumes the pending move like the other two, and
   * carries no barrier because nothing the client can send opens it.
   */
  { type: 'direction-failed', pattern: /^You may not go through this exit!/ },
  /*
   * `You have progressed too far to go through this exit!` — the same gate seen
   * from the other side: the character has outgrown the level band the exit
   * allows. Captured live 2026-08-27 with Vaelor at level 6 standing *inside*
   * `Docks is gated (Level: 0 to 5)`, where every way out answers this.
   *
   * It matters far more than a missing message. `direction-failed` is what
   * consumes the pending move, and without it a refusal leaves a phantom
   * direction in the queue — so the next room the character genuinely does
   * reach is resolved against an exit it never took. The sibling sentence
   * above has been read since phase 3; this one walked straight into the
   * failure the tracker already documents.
   */
  {
    type: 'direction-failed',
    pattern: /^You have progressed too far to go through this exit!/
  },
  /*
   * `You do not have enough to cover the toll of 5 gold crowns.`
   *
   * **Wire, not memory**: read out of the player's own session log
   * (`2026-08-30_16-01-09_main.log`), where the sequence is exactly the failure
   * this rule exists to stop —
   *
   *     Wealth: 0 copper farthings
   *     [HP=334/KAI=27]:e
   *     You do not have enough to cover the toll of 5 gold crowns.
   *     [HP=334/KAI=27]:The large wild dog snaps at you, ...   (x3, unanswered)
   *
   * A toll refusal consumes the move like every other `direction-failed`, and
   * that is the whole point: `pendingMoves` only falls when a room or a refusal
   * answers the step, `AutoCombat.noteMovePending` suppresses retaliation while
   * one is outstanding, and nothing ever times it out. So an unread refusal
   * does not merely lose a fact — it stops the character hitting back **for the
   * rest of the session**, which is what the three unanswered dog attacks above
   * are. The character stood there because a line went unread.
   *
   * The price is captured because it is the only place the realm states one in
   * coin the client can compare: `Toll: 5` in the realm data turned out to mean
   * *5 gold*, which this sentence is the evidence for (`gold crowns`, against a
   * purse the same listing gave as `0 copper farthings`).
   *
   * No barrier: nothing the client can send opens a toll gate except money.
   */
  {
    type: 'direction-failed',
    pattern: /^You do not have enough to cover the toll of (?<toll>[^.]+)\./
  },
  /*
   * Three more refusals that consume a move, from **the server's own source**
   * (`docs/greatermud/movement.md`) rather than from the wire — no capture in
   * the corpus of 220 holds any of them, and none appears in the player's logs.
   * They are here rather than left out because the cost of the two errors is
   * not symmetric: a pattern for a sentence this realm never sends matches
   * nothing and costs nothing, while a refusal left unread strands a pending
   * move and disables retaliation for the session, which is the defect above.
   * If the wire ever disagrees with these three, the wire wins and they change.
   */
  {
    type: 'direction-failed',
    pattern: /^Your current alignment prevents you from entering this exit\./
  },
  { type: 'direction-failed', pattern: /^You may not enter that room while in combat\./ },
  // The room's own level band, as the exit's above (`d` answered so, themajorbbs, OCI 2026-11).
  { type: 'direction-failed', pattern: /^You have progressed too far for this room\./ },
  /*
   * The same family and **not** a `direction-failed`: this one refuses whatever
   * was sent — a move, an attack, a look — and names the condition instead of
   * the command. It is `command-refused` so the tracker consumes the claim
   * without also writing the exit off as one the realm refuses; a step this
   * answers failed because the character is at zero, not because the corridor
   * is shut, and blacklisting the edge would cost every route through it.
   *
   * Verbatim from the wire, 33,402 times across the recorded sessions.
   */
  { type: 'command-refused', pattern: WOUNDED_REFUSAL },
  /*
   * Refusals that name the reason and no command, from the OCI captures
   * (Paradigm and themajorbbs, 2026-11): a search in a fight (`Player.TrySearch`,
   * also captures/006, 008), a pick-up over the weight limit, a party command
   * while leading one, and a command's own syntax help.
   */
  {
    type: 'command-refused',
    pattern:
      /^(?:You may not search while attacking!|You cannot carry that much!|You must disband your own party first!|Syntax: .+)$/
  },
  /*
   * Stock MajorMUD refusing an attack or a spell while afraid, before it is
   * read (themajorbbs, `2026-12-28_00-39-01_soul.log` 02:47:22-02:49:10: 21
   * `aa` and 22 heals, mana untouched). GreaterMUD's differs: see the type.
   */
  { type: 'afraid-refused', pattern: /^You are too afraid!$/ },
  /*
   * Stock MajorMUD refusing `rest` while poisoned (themajorbbs,
   * `2026-12-27_03-06-32_rayzormajor.mudcap.jsonl` t=56325783, answering `rest`
   * 22 times in the 75 seconds before Rayzor dropped; 154 more on OmniverseBBS).
   */
  { type: 'rest-refused-sick', pattern: /^You are too sick to rest!$/ },
  { type: 'direction-failed', pattern: /^You are too heavy to move!/ },
  /*
   * `You can't seem to move anywhere!` is stock MajorMUD's answer to a move
   * sent while held, where GreaterMUD prints the holding spell's own sentence.
   * On the wire in `2026-11-18_17-52-04_yang.mudcap.jsonl`, t=1500310, answering
   * `ne` under a mermex hunter's sticky threads, and in captures/051:53, the
   * same threads answering `n` (053 has it twice with no move echoed, where
   * `shiftHeldMove` takes nothing). Unread, the run's
   * move stayed unanswered for `retreatPatienceMs`, the teleport waited behind
   * it, and yang died at 13 of 166. `user-held` because the sentence proves the
   * hold and the exit is not at fault, so the edge is not written off.
   */
  { type: 'user-held', pattern: /^You can't seem to move anywhere!$/ },
  { type: 'bash-failed', pattern: /^Your attempts to bash through fail!/ },
  { type: 'heard-movement', pattern: /^You hear movement to the (?<direction>\w+)\./ },
  /*
   * The barrier's own state, and the noun is substituted here exactly as it is
   * in `You bashed the … open.` below: docs/greatermud/movement.md lists
   * `door`, `gate` and `portcullis` for one frame. Anchoring on the word
   * `door` was harmless while the step went out behind every `open` anyway —
   * the direction's own refusal took the next rung — and stopped being so when
   * `Barriers.sendOpen` started waiting for this sentence, because a *gate*'s
   * success would then have matched nothing. The player's own transcript is
   * the wire's word on the substitution (`The gate is closed!`, `The gate is
   * locked.`, `You bashed the gate open.`, live 2026-09-05); only `door` has
   * ever been captured for this particular sentence, so the noun is the
   * closed list the source names rather than a free run of words — `The way
   * ahead is now open.` is a room description, not a door.
   *
   * `already` is captured because it is the difference between the server
   * acting and the server declining to: every branch of `Door.cs` that
   * actually moves a barrier calls `BreakStealth()` beside the sentence, and
   * `The door was already open.` is the one that does not. See
   * `CharacterTracker`'s `door-changed` case.
   */
  {
    type: 'door-changed',
    pattern:
      /^(?:The (?<barrier>door|gate|portcullis) (?:is|was) (?:now |(?<already>already) )?(?<state>open|closed)\.|You successfully (?<state2>unlocked) the (?<barrier2>door|gate|portcullis)\.)$/
  },
  /*
   * `You bashed the door open.` — the other way a barrier ends up open, and
   * the half `door-changed` was missing. Captured twice (`captures/005`,
   * `024`), and in 005 the room reprinted straight after with `open door
   * north` while the character stood where it had been: **a bash opens the
   * door and does not move anybody**, so the direction still has to be sent.
   *
   * The noun is substituted — docs/greatermud/movement.md lists `door`, `gate`
   * and `portcullis` for the same frame — so the barrier is captured rather
   * than the word `door` being anchored on.
   */
  {
    type: 'door-changed',
    pattern: /^You bashed the (?<barrier>[\w ]+?) (?<state>open)\.$/
  },
  /*
   * `The door to the northwest just closed.` — a door moved by something other
   * than this character's own command, and the one door sentence that names
   * the direction.
   *
   * `Door.cs` prints it three ways and composes all three the same:
   * `"The " + doorType + " to the " + exitName + " just closed."` — the
   * door's own timer shutting it (`closeDoor_Fire`, to this room and to the
   * room beyond), and somebody on the far side opening or closing it
   * (`TryOpenDoor` / `TryCloseDoor`, `just opened.` / `just closed.` to the
   * room the door leads to). The live transcript on todo 00 (2026-09-15) is
   * the timer's: the room reprinted straight after with `closed door
   * northwest` where the list had said `open door northwest`, and nothing
   * else on the wire had said so. `doorType` is `door` or `gate` in the
   * source; the third noun is admitted because `door-changed` admits it.
   *
   * The direction is the server's long word (`Exit.GetExitName`), read
   * through `MOVE_COMMANDS` like `user-tracks`' is.
   */
  {
    type: 'door-swings',
    pattern:
      /^The (?<barrier>door|gate|portcullis) to the (?<direction>[a-z]+) just (?<state>opened|closed)\.$/
  },
  /*
   * `You see Baby attempt to bash the gate to the east.` — another player's
   * failed bash, three in a row in captures/014. `Door.TryBashDoor` composes
   * `"You see " + Name + " attempt to bash the " + doorType + " to the " +
   * exitName + "."`; its success (`bash the … to the …`, no `attempt`) is not
   * read, nor is a pick, whose failure the room is never told.
   */
  {
    type: 'player-bashes-door',
    pattern:
      /^You see (?<player>[A-Z][\w'-]*) attempt to bash the (?<barrier>door|gate|portcullis) to the (?<direction>[a-z]+)\.$/
  },
  /*
   * `A new day begins to approach.` — the nightly cleanup, announced four
   * times. `TimedEventManager.cs` fixes all four strings and the clock: the
   * first fifteen minutes before, then five, then one, then `A new day has
   * come!` as `GMUDServer.DoCleanup` runs (22:00 server time: midnight less
   * two hours and the first warning's fifteen minutes). On the wire twice in
   * the user's own log of 2026-08-25, all four each night; unread, every one
   * was suspected as an effect. `phase` is the server's own words.
   */
  {
    type: 'realm-cleanup',
    pattern: /^A new day (?<phase>begins to approach|is fast approaching|is imminent|has come)[.!]$/
  },
  /*
   * The Major BBS's warning of the same nightly cleanup, the middle line of a
   * notice it wraps (`Sorry to interrupt here, but the server will be shutting`
   * / `down in 5 minutes for the nightly "auto-cleanup"` / `process. …`;
   * themajorbbs, OCI captures 2026-11). The line with the figure is the fact.
   */
  {
    type: 'realm-cleanup',
    pattern: /^(?<phase>down in \d+ minutes?) for the nightly "auto-cleanup"$/
  },
  /*
   * `Your torch has been returned to its proper place` — an item carrying
   * `Remove@Maint` taken out of the pack by the cleanup (`GMUDServer.cs:449`),
   * no full stop, from the source: the two dozen items that carry the flag
   * are quest props nobody on the test realm has held through a cleanup. An
   * item with its own `DestructMessage` prints that row instead, which the
   * message table explains and nothing reads.
   */
  {
    type: 'user-item-returned',
    pattern: /^Your (?<item>.+) has been returned to its proper place$/
  },
  /*
   * `Your skill fails you this time.` — three attempts of it in `captures/002`
   * before `pi w` answered `You successfully unlocked the door.` Only a pick
   * sends it (`Door.cs:167`); `Walker` reads it while a pick is in flight.
   */
  { type: 'skill-failed', pattern: /^Your skill fails you this time\.$/ },
  /*
   * The answers to `disarm trap <dir>` that end it (`TrapExit.TryDisarm`,
   * `SpellTrapExit.TryDisarm`; source, no capture yet). A failure has no fixed
   * line: it prints the exit's own message from `Messages`, then the trap.
   */
  {
    type: 'trap-disarmed',
    pattern: new RegExp(`^You successfully disarmed the trap to the (?<direction>${ANY_WAY})\\.$`)
  },
  { type: 'trap-disarmed', pattern: /^The trap is already disarmed\.$/ },
  /*
   * `trac <name>`: `Rend went west from here.` or the skill failing. The only
   * answer the game gives to *which way did somebody go*, and against the
   * world graph's exits it is a pursuit route.
   */
  {
    type: 'user-tracks',
    pattern: new RegExp(`^(?<player>[A-Z][\\w'-]*) went (?<direction>${ANY_WAY}) from here\\.$`)
  },
  { type: 'user-tracks-failed', pattern: /^Your tracking skills fail you this time\.$/ },
  {
    type: 'party-follows',
    pattern: /^\s*-- Following your Party leader (?<direction>[\w ]+?) --\s*$/
  },

  /* ---------------------------------------------------------- failure */
  { type: 'command-no-effect', pattern: /^Your command had no effect\./ },
  /*
   * A `sys` command's refusals, `sys go`'s three (`SysCommand.cs`
   * `GotoCommand`; the last two shared by other subcommands): a room that does
   * not exist, a malformed one, and a mudop on a live realm
   * (`ProductionNotAllowed`). All three on orohost's wire:
   * `logs/2026-08-30_20-57-36_main.log:757`, `2026-08-27_23-45-31_main.log:429`,
   * `2026-09-19_00-44-05_vaelor2.log:591`. Anchored at both ends: `Incorrect
   * syntax or player not found` (`sys move`'s, source only) is not claimed (766).
   */
  {
    type: 'sys-refused',
    pattern: /^(?:Map and\/or Room not found|Incorrect syntax|Command not allowed in live realm\.)$/
  },
  /*
   * Stock MajorMUD's answer to a `sys go` sent while the character's attack is
   * on. A step does not end the attack there: `*Combat Off*` comes with the
   * next round, or at once after `break`. OCI's wire, eleven times on yang
   * (`logs/2026-11-25_00-18-38_yang.log:13216`, after `sys go s` one room on
   * from the fight) and once on soul.
   */
  { type: 'autocombat-refused', pattern: /^You may not be in autocombat when you do that\.$/ },
  /*
   * A telepath the server would not deliver. MajorBBS, OCI's wire
   * (`logs/2026-12-06_03-06-05_yangmajor.log:300`, the fifth of five sent in
   * one second); GreaterMUD prints it for a player not taking telepaths
   * (`CommManager.cs`). Bound to its telepath by `Receipts`.
   */
  { type: 'telepath-refused', pattern: /^--- Telepath Not Sent ---/ },
  // The same for a `>name` say: OmniverseBBS and MajorBBS, OCI's wire (`directed-refused` in `blocks.ts`).
  { type: 'directed-refused', pattern: /^--- Message Not Sent ---/ },
  // A telepath to nobody online (`telepath-no-user` in `blocks.ts`).
  { type: 'telepath-no-user', pattern: /^Cannot find user!$/ },
  /*
   * The command was thrown away before the server even looked at it.
   *
   * `ActionFigure.CheckConfusion` runs at the top of `Player.HandleCommand` —
   * before the comm check, before the room's own actions, before movement —
   * and a hit `return`s. So this is not a move that failed, a swing that
   * missed or a cast that fizzled: **whatever was sent did not run**, which
   * makes it the same fact as `You say "go manhole"` (`command-refused`) in a
   * different sentence, and it has to consume its expectation the same way or
   * the next room answers a move nobody made.
   *
   * **The sentence is realm data and only this spelling is claimed.** The
   * server takes the line from the spell's own `ConfuseMsg` ability, so a
   * realm may print anything at all; `You fumble in confusion!` is what the
   * corpus holds — 23 lines across five captures — and what the reported
   * transcript shows. A frame cannot be generalised from a message table, so
   * nothing here tries.
   */
  { type: 'command-fumbled', pattern: /^You fumble in confusion!$/ },
  /*
   * The refusal that names its target, in all three spellings the server ships.
   *
   * `You don't see <x> here.` was written from a live capture; the source has
   * two more — `You do not see <x> here!` from `LookCommand`, and `You don't
   * see <x> here!` with the exclamation from several others. A `look` that is
   * refused answers with **no wound sentence**, so a pattern that reads only
   * one spelling leaves the other two unmatched and the queued look unanswered
   * — and the next wound line to arrive binds to it, which puts one monster's
   * condition on another's bar. That is the reassuring-direction failure the
   * look queue exists to prevent, arriving through the back door.
   */
  {
    type: 'target-missing',
    pattern: /^You (?:don't|do not) see (?<target>.+?) here[.!]$/
  },
  /*
   * The other refusal a look can get, and it names nothing: the server lists
   * the candidates on the lines after it. Read for one reason — it means no
   * wound sentence is coming, so the look it answers has to leave the queue.
   */
  { type: 'target-ambiguous', pattern: /^Please be more specific\./ },
  { type: 'open-failed', pattern: /^That is not a door or a gate!/ },
  // `open` at a locked door, captured live in the arena (`npm run probe:play`).
  {
    type: 'open-failed',
    pattern: /^The (?<barrier>door|gate|portcullis) is (?<reason>locked)\.$/
  },
  { type: 'user-list-failed', pattern: /^You cannot LIST if you are not in a shop!/ },
  { type: 'command-ignored', pattern: /^You are typing too quickly - command ignored/ },
  { type: 'slow-down', pattern: /^Why don't you slow down for a few seconds\?/ },
  {
    type: 'room-command-refused',
    pattern:
      /^You (?:cannot do that right now|can't do that right now|can't get to that right now|cannot do that while there are enemies present)!$/
  },
  { type: 'user-search-failed', pattern: /^You notice nothing different to the (?<direction>\w+)/ },
  // MajorMUD's phrasing of the same answer, 59 lines in 11 captures.
  { type: 'user-search-failed', pattern: /^Your search revealed nothing\.$/ },
  /*
   * Two shapes, and the second is the reason this is not `to the (\w+)`:
   * `You found an exit downwards!` (`captures/005:187`) is the only successful
   * search in the whole corpus, and it names its direction as a single adverb
   * with no `to the` in front of it. Read through `asSpokenDirection`, which
   * knows the server's several words for one way.
   */
  {
    type: 'user-search-succeeded',
    pattern: /^You found an exit (?:to the )?(?<direction>\w+)!/
  },
  // Paradigm's treasure dig, from the user's wire (2026-11-08); see `user-digs`.
  { type: 'user-digs', pattern: /^You use your spade and dig up the ground, to find\.\.\.$/ },
  { type: 'user-dig-finds', pattern: /^You find an? +(?<item>.+)!$/ },
  {
    type: 'user-dig-collapses',
    pattern: /^You dig too deep, and the ground beneath you begins to collapse inward\.$/
  },
  {
    type: 'user-climbs-out',
    pattern: /^You slowly climb up the rough stone wall, out of the pit\.$/
  },

  /* ---------------------------------------------------------- stealth */
  {
    type: 'user-sneak-failed',
    pattern: /^Attempting to sneak\.\.\.You don't think you're sneaking\./
  },
  { type: 'user-sneak-initiate', pattern: /^Attempting to sneak\.\.\.$/ },
  { type: 'user-sneaking', pattern: /^Sneaking\.\.\./ },
  { type: 'user-not-sneaking', pattern: /^You make a sound as you enter the room!/ },
  { type: 'user-cant-sneak', pattern: /^You may not sneak right now!/ },
  /*
   * Hiding — the same mechanic standing still, and the same three-way split:
   * the attempt is not the outcome, and the corpus never shows the success
   * line, so none is invented here. Glued to the attempt on the failure line
   * exactly as the sneak failure is.
   */
  {
    type: 'user-hide-failed',
    pattern: /^Attempting to hide\.\.\. ?You don't think you are hidden\./
  },
  { type: 'user-hide-initiate', pattern: /^Attempting to hide\.\.\.$/ },
  {
    type: 'user-cant-hide',
    pattern: /^You may not hide (?:while attacking or being attacked|right now)!/
  },

  /* ------------------------------------------------------------ items */
  /*
   * The server counts. `drop 2 gloves` answers `You dropped 2 padded gloves.`
   * (captured live, 2026-08-26), and without the count the item would have
   * been read as one called "2 padded gloves". Optional, because the ordinary
   * single case carries none — and a count of one is never printed.
   *
   * Hiding is a drop the room does not show: `You hid padded gloves.` takes
   * the item out of the pack and puts it nowhere `You notice` will list it.
   */
  { type: 'user-hides', pattern: /^You hid (?:(?<count>\d+) )?(?<item>.+)\./ },
  /* `18 gold drop to the ground.` — the kill's coins landing on the floor. */
  {
    type: 'room-coins',
    pattern: /^(?<count>\d+) (?<coin>copper|silver|gold|platinum|runic) drops? to the ground\.$/
  },
  {
    type: 'user-gets-coins',
    pattern: new RegExp(`^You picked up (?<count>\\d+) (?<coin>${COIN_NOUN})\\.?$`)
  },
  /*
   * Somebody else's coins name no count and, on GreaterMUD, end without a full
   * stop (`GetCommand.cs:106`: `" picks up some ", PluralCoinName`; orohost wire,
   * `logs/2026-09-07_21-49-00_festus:7463`). MajorMUD's has one
   * (`captures/019`:185). Before the item rule, which wants the stop (todo 757).
   */
  { type: 'player-gets', pattern: /^(?<player>\w+) picks up (?<item>some \w+(?: \w+)?)\.?$/ },
  { type: 'player-gets', pattern: /^(?<player>\w+) picks up (?<item>.+)\./ },
  /*
   * A lootbox holds a player's share of a boss's drops and is emptied with
   * `collect`, as a corpse is with `recover` (the realm's handoff to client
   * developers, section 4). The box appearing, a collect and another player's
   * are on the wire (OCI `logs/2026-12-28_03-25-28_yang3`, 05:23:45); the
   * refusals, the crumbling and the taking of one item are the handoff's text.
   *
   * One thing taken out by name says where it came from, and the two rows
   * stand ahead of `You took`, which read the whole of `1204 gold crowns from
   * the lootbox for Gandalf` as 1204 items of that name.
   */
  {
    type: 'user-gets-coins',
    pattern: new RegExp(
      `^You took (?<count>\\d+) (?<coin>${COIN_NOUN}) from the lootbox for (?<owner>\\w+)\\.$`
    )
  },
  { type: 'player-gets', pattern: /^You took (?<item>.+) from the lootbox for (?<owner>\w+)\.$/ },
  { type: 'player-gets', pattern: /^You took (?:(?<count>\d+) )?(?<item>.+)\./ },
  {
    type: 'lootbox-appears',
    pattern: /^A lootbox for (?<player>\w+) materializes on the ground!$/
  },
  {
    type: 'user-unpacks-lootbox',
    pattern: /^You begin to unpack the lootbox for (?<player>\w+)\.\.\.$/
  },
  {
    type: 'user-collects-lootbox',
    pattern: /^You have collected the lootbox for (?<player>\w+)\.$/
  },
  { type: 'user-collects-lootbox', pattern: /^The lootbox for (?<player>\w+) (?<left>remains)\.$/ },
  {
    type: 'lootbox-crumbles',
    pattern:
      /^The lootbox for (?<player>\w+) crumbles to dust, (?:its contents lost forever\.|(?<spilled>spilling) its contents onto the ground!)$/
  },
  {
    type: 'lootbox-refused',
    pattern:
      /^(?:You may not collect the lootbox for \w+\.|There is no .+ in the lootbox for \w+\.|You take no .+\.|You cannot carry that much weight!|An unseen force prevents you from grabbing (?:an item|\d+ items)!|Too many wrong passwords\. Try again in \d+ minutes?\.)$/
  },
  /* Another player at a box: what they take comes out of it, never off the floor. */
  {
    type: 'player-unpacks-lootbox',
    pattern: new RegExp(
      `^(?<player>\\w+) (?:begins to unpack the lootbox for \\w+\\.\\.\\.|picked up \\d+ (?:${COIN_NOUN})\\.|took .+\\.)$`
    )
  },
  /* `set discard`: coins of that type and smaller destroyed in a `collect`, so never carried. */
  { type: 'user-discards-coins', pattern: /^You discard \d+ .+\.$/ },
  { type: 'user-sorts-pack', pattern: /^You sort through your belongings\.$/ },
  /*
   * A weekly quest's lines (OCI `logs/2026-12-28_00-39-02_yang3` and
   * `_00-40-48_yin`). A quest ended, a buff worn off and one replaced are the
   * handoff's own text (section 5). `You receive the following:` is a
   * trainer's and has its own rule above. A task or a `Weekly quest "`
   * line past 79 columns is folded, and read by the `record` batches below.
   */
  /*
   * The reward's coins and items, which go into the purse and the pack with no
   * `You took`: `You receive 5 platinum.`, `You receive 2 x minor healing
   * potion.` (yang3, 02:20:44). A coin list is read whole or not as coins.
   */
  {
    type: 'user-rewarded',
    pattern: new RegExp(
      `^You receive (?<coins>[\\d,]+ (?:${COIN_METALS})(?: [\\d,]+ (?:${COIN_METALS}))*)\\.$`
    )
  },
  {
    type: 'user-rewarded',
    pattern: /^You receive (?!the following:)(?:(?<count>\d+) x )?(?<item>.+)\.$/
  },
  { type: 'weekly-quest', pattern: /^You have started the weekly quest "(?<started>.+)"\.$/ },
  { type: 'weekly-quest', pattern: /^You have completed the weekly quest "(?<completed>.+)"\.$/ },
  { type: 'weekly-quest', pattern: /^The weekly quest "(?<ended>.+)" has ended\./ },
  { type: 'weekly-quest', pattern: WEEKLY_MET },
  { type: 'weekly-quest', pattern: WEEKLY_DONE },
  { type: 'weekly-quest', pattern: /^You have (?<none>no) weekly quests in progress\.$/ },
  {
    type: 'weekly-quest',
    pattern: /^(?<giver>\S.*) may have a task for you \((?<abouts>[^()]+)\)$/
  },
  {
    type: 'weekly-quest',
    pattern: /^Reward: (?<reward>.+)\. Ends (?<ends>[A-Z][a-z]{2} \d{2})\.$/
  },
  {
    type: 'weekly-quest',
    pattern:
      /^(?:Weekly quest "|The weekly quest "|Your weekly buff has worn off: "|You gain ".+" for \d+ days\.|It replaces ".+"\.|Weekly [Bb]uffs:?$| (?:Offensive|Defensive|Utility): )/
  },
  { type: 'weekly-task', pattern: WEEKLY_TASK },
  /*
   * The end of a `recover`, from the server's source (`RecoverCommand.cs`; no
   * capture yet): every item already came as `You took`, and the pack is
   * current when this arrives. Recovered when the corpse is empty, remains
   * when the load left coins or items in it.
   */
  { type: 'user-recovers-corpse', pattern: /^You have recovered the corpse of (?<player>\w+)\.$/ },
  { type: 'user-recovers-corpse', pattern: /^The corpse of (?<player>\w+) remains\.$/ },
  /*
   * The start of a `recover` (`RecoverCommand.cs`; Festus's wire, 2026-11-19,
   * `You begin to pick through the corpse of Cretin...`): the coins and items
   * up to the end line came out of that player's corpse.
   */
  {
    type: 'user-picks-through-corpse',
    pattern: /^You begin to pick through the corpse of (?<player>\w+)\.\.\.$/
  },
  /*
   * A give between two players in the room (`GiveCommand.cs`; orohost wire,
   * `Killa gives you red iron axe.`, 2026-10-09). The stack's name carries
   * its count and no article (`ItemStack.GetItemStackName`); coins end without
   * a full stop, and `share` prints the receiving half the same way. The
   * article guard keeps a named monster's `gives you a stern look` out of the
   * pack.
   */
  {
    type: 'user-given',
    pattern: new RegExp(`^(?<player>\\w+) gives you (?<count>\\d+) (?<coin>${COIN_NOUN})$`)
  },
  {
    type: 'user-given',
    pattern: new RegExp(
      `^(?<player>\\w+) gives you (?!(?:a|an|the|some|his|her|its|their) )(?:(?<count>\\d+) )?(?<item>${ITEM_NAME}+)\\.$`
    )
  },
  {
    type: 'user-gives',
    pattern: new RegExp(`^You give (?<count>\\d+) (?<coin>${COIN_NOUN}) to (?<target>.+)$`)
  },
  /*
   * MajorMUD's wording of the same hand-over, both halves (themajorbbs, OCI
   * captures 2026-11): `You just gave silver bracelet to Yang.`, `Rayzor just
   * gave you silver bracelet.`, and coins with the bare metal and no stop,
   * `You gave Yang 45 platinum`, `Soul gave you 45 platinum`.
   */
  {
    type: 'user-gives',
    pattern: new RegExp(
      `^You just gave (?:(?<count>\\d+) )?(?<item>${ITEM_NAME}+) to (?<target>[^.]+)\\.$`
    )
  },
  {
    type: 'user-gives',
    pattern: new RegExp(`^You gave (?<target>\\w+) (?<count>\\d+) (?<coin>${COIN_METAL})$`)
  },
  {
    type: 'user-given',
    pattern: new RegExp(
      `^(?<player>\\w+) just gave you (?:(?<count>\\d+) )?(?<item>${ITEM_NAME}+)\\.$`
    )
  },
  {
    type: 'user-given',
    pattern: new RegExp(`^(?<player>\\w+) gave you (?<count>\\d+) (?<coin>${COIN_METAL})$`)
  },
  /*
   * A toll taken on a move (`You just paid 5 gold crowns in toll charges.`,
   * Paradigm and themajorbbs, OCI captures 2026-11): coins out of the purse
   * with nobody to receive them, so no `target`.
   */
  {
    type: 'user-gives',
    pattern: new RegExp(
      `^You just paid (?<count>\\d+) (?<coin>${COIN_NOUN}) in (?<paidFor>toll) charges\\.$`
    )
  },
  {
    type: 'user-gives',
    pattern: new RegExp(
      `^You give (?:(?<count>\\d+) )?(?<item>${ITEM_NAME}+) to (?<target>[^.]+)\\.$`
    )
  },
  /*
   * A give to somebody who is here of an item the pack does not have, or of
   * more coins than it has, from the server's source (`GiveCommand.cs`; no
   * capture as of 2026-11-19). The words are the command's own, count and all.
   */
  { type: 'user-gives-nothing', pattern: /^You don't have (?<what>.+) to give!$/ },
  /*
   * Coins dropped (`DropCommand.cs:115`, `:117`): your own with the count and
   * no full stop, another's as `some <coins>`, with one on MajorMUD
   * (captures/060:40). Before the item rules, which want the stop.
   */
  {
    type: 'player-drops',
    pattern: new RegExp(`^You dropped (?<count>\\d+) (?<coin>${COIN_NOUN})\\.?$`)
  },
  {
    type: 'player-drops',
    pattern: new RegExp(`^(?<player>\\w+) dropped some (?<coin>${COIN_NOUN})\\.?$`)
  },
  { type: 'player-drops', pattern: /^(?<player>\w+) drops (?<item>.+)\./ },
  { type: 'player-drops', pattern: /^You dropped (?:(?<count>\d+) )?(?<item>.+)\./ },
  { type: 'user-equipped', pattern: new RegExp(`^You are now wearing (?<item>${ITEM_NAME}+)\\.$`) },
  /*
   * Wielding, captured beside the wearing line it mirrors:
   *
   *     [HP=34]:ar qua
   *     You are now holding quarterstaff.
   *
   * Deliberately the same block type as wearing. The two sentences differ in
   * which slot the item lands in and in nothing else the client acts on, and
   * the slot is not in either sentence — it is in the `i` listing. A second
   * type would be a second thing for every consumer to handle for no fact it
   * could then state.
   */
  { type: 'user-equipped', pattern: new RegExp(`^You are now holding (?<item>${ITEM_NAME}+)\\.$`) },
  { type: 'user-equipped', pattern: new RegExp(`^You lit the (?<item>${ITEM_NAME}+)\\.$`) },
  /*
   * The second line of a weapon's equip reply, live on orohost (2026-10-10,
   * todo 33) and in the corpus (`quick and deadly`, captures 017, 066, 119):
   *
   *     You are now holding platinum mace.
   *     This weapon feels heavy in your hands.
   */
  { type: 'user-weapon-feel', pattern: /^This weapon feels (?<feel>heavy) in your hands\.$/ },
  {
    type: 'user-weapon-feel',
    pattern: /^You are extremely (?<feel>quick) and deadly with this weapon\.$/
  },
  { type: 'user-equipped-failed', pattern: /^You may not wear that item!/ },
  // `wear` for something already on, captured live while recovering a kit.
  { type: 'user-equipped-failed', pattern: /^You are already wearing (?<item>.+?)!$/ },
  // `arm` for something already in hand, captured live: nothing spare to ready.
  {
    type: 'user-equipped-failed',
    pattern: /^You do not have (?<item>.+?) left unequipped\.$/
  },
  {
    type: 'user-removed',
    pattern: new RegExp(`^You have removed (?<item>${ITEM_NAME}+?)(?: and extinguished it)?\\.$`)
  },
  /*
   * A readied light burning down, in the three spellings on record: `Your torch
   * flickers and goes out.` (live, 2026-09-03, festus), `Your lamp runs out
   * of oil, and goes out.` (the corpus) and `Your light ball disappears out of
   * existance.`, the server's spelling (MajorBBS, yangmajor's capture of
   * 2026-12-29, t=2214414). It is the item's destruct message: the server
   * takes the light out of the readied slot and destroys it
   * (`TickLightSources`), so the next light can be lit at once.
   */
  {
    type: 'light-out',
    pattern: new RegExp(
      `^Your (?<item>${ITEM_NAME}+?) (?:flickers and goes out|runs out of oil, and goes out|disappears out of existance)\\.$`
    )
  },
  // `light` over a readied light, live 2026-10-09 (rayzor, a torch lit, `light brass lamp`).
  { type: 'light-refused', pattern: /^You already have something lit!$/ },
  {
    type: 'user-buys',
    // `for nothing` is the free purchase's own spelling, captured live beside
    // `for 0 copper farthings` (2026-09-01, a scroll of minor healing): both
    // are on the wire and the second was read while the first was not. The
    // coin is any on the ladder: MajorMUD quotes `30 gold crowns` and `1
    // platinum piece` (bearfather, `2026-09-17_16-16-56_soul:1027,1213`; 815).
    // A price that does not come to whole coins of one kind is a list, `4 gold
    // crowns, 2 silver nobles` (majormud, 2026-11-02, the user's pasted session,
    // a brass lamp). With one coin allowed the purchase went unread and Supplies
    // gave up on it. Captures only ever separate coins with `, `.
    pattern: new RegExp(
      `^You just bought (?:(?<quantity>\\d+) )?(?<item>${ITEM_NAME}+) for (?<price>${COIN_AMOUNT}(?:, ${COIN_AMOUNT})*|nothing)\\.$`
    )
  },
  /*
   * Selling, captured beside the buying line it mirrors:
   *
   *     [HP=34]:sell qua
   *     You sold quarterstaff for 0 copper farthings.
   *
   * The price is captured and may be zero — this realm's starter shop sells and
   * buys back for nothing — so a consumer must not read a missing price and a
   * zero price as the same thing.
   */
  {
    type: 'user-sells',
    pattern: new RegExp(
      `^You sold (?:(?<count>\\d+) )?(?<item>${ITEM_NAME}+) for (?<price>\\d+) copper farthings\\.$`
    )
  },
  { type: 'user-list', pattern: /^The following items are for sale here:$/ },
  /*
   * Banking, captured live at the Bank of Godfrey (2026-08-29):
   *
   *     [HP=334/KAI=27]:deposit 102351
   *     You deposit 102351 copper farthings.
   *
   * The sentence names no bank, and it never will. Which account it credited
   * is **not** taken from the room: the room resolves to a bank shop only when
   * the realm file is loaded, the room has been matched, and the data records
   * a shop for it — three conditions that fail routinely, and crediting on
   * that chain attributes a deposit to the wrong vault rather than to none.
   * It is taken instead from the `bank` that answered *in this room*, which
   * named one outright (`bank-balance`), and which `CharacterTracker` holds
   * until the room changes. Where no `bank` has been asked there is no vault,
   * and the purse moves alone.
   *
   * **The withdrawal is the same round trip and the sentence is not
   * symmetric.** `npm run probe:bank` asked (2026-08-29,
   * `logs/2026-08-29_21-18-33_main.mudcap.jsonl`) and the server says `You
   * withdrew 310335 copper farthings.` — past tense, where the deposit's is
   * present. Writing `You withdraw N` from the symmetry, which is what memory
   * would have produced, would have matched nothing forever; the buy/sell
   * pair above is the same lesson in the same file.
   *
   * It also arrives **glued to the prompt** —
   *
   *     [HP=334/KAI=27]:You withdrew 20000 copper farthings.
   *
   * — because the server emits no `ESC[0m ESC[79D ESC[K` between the repainted
   * status line and the sentence, where before the deposit's sentence it does.
   * `STATUS_LINE` has no end anchor, so `status-line` claimed the whole line
   * and no rule written here could ever see the tail. `Classifier.classify`
   * now splits that tail and classifies it as a second block; see the note on
   * `tailAfterPrompt` there for what the corpus says about how often this
   * happens and what is in it.
   */
  {
    type: 'user-deposits',
    pattern: /^You deposit (?<amount>\d+) copper farthings\.$/
  },
  {
    type: 'user-withdraws',
    pattern: /^You withdrew (?<amount>\d+) copper farthings\.$/
  },
  {
    // A look at an item with charges: `token of Rhudaur`, its description,
    // then this (the user's paste, paramud 2026-10-09).
    type: 'item-uses-left',
    pattern: /^Uses remaining: (?<uses>\d+)$/
  },
  {
    // `UseCommand.cs`: the first for an item whose uses must be equipped,
    // the second for one carried. Not yet seen on the wire.
    type: 'item-used-up',
    pattern: /^(?:That item has no more uses left!|There are no more uses in (?<item>.+)\.)$/
  },
  {
    // `UseCommand.cs`, for a weapon or armour not worn in its slot. Server
    // source only (todo 43); take it on orohost before trusting the frame.
    type: 'item-not-equipped',
    pattern: /^You do not have (?<item>.+) equipped\.$/
  },
  // MajorMUD's two (themajorbbs, OCI captures 2026-11): `remove` and `use` of an item not readied.
  {
    type: 'item-not-equipped',
    pattern: /^(?:You are not wearing (?<item>.+)\.|You must have that item readied to use it!)$/
  },

  /* ------------------------------------------------------------- room */
  /*
   * `health`, which is the only command that reports current *and* maximum
   * together. The stat sheet is the other source, and it takes a whole screen;
   * this is one line, so a rule can refresh a maximum cheaply.
   *
   * Anchored, and requiring `n/n`, so it cannot be confused with the stat
   * sheet's `Intellect: 45  Health:  45  Martial Arts: 14` — which carries the
   * *statistic* called Health, an entirely different number.
   */
  {
    type: 'user-health',
    pattern: /^Health:\s+(?<hp>\d+)\/(?<hpMax>\d+)\s+\[(?<percent>\d+)%\]/
  },

  { type: 'room-exits', pattern: ROOM_EXITS, expectColour: [32] },
  /*
   * Both sentences end where the server ends them — `Also here: {list}.`
   * (`Player.cs:2809`) and `You notice {list} here.` — and **a line that does
   * not is a record the server wrapped**, read whole by the `wraps: 'record'`
   * batch rules below (todo 03, 2026-09-12). The period on `Also here:` used
   * to be optional, which let a wrapped first line (`…, tall orc`) pass as a
   * complete listing with a name cut in half; 143 of the corpus's 1,201 read
   * that way, every one a crowded room.
   */
  { type: 'room-also-here', pattern: /^Also here: (?<who>.+?)\.$/, expectColour: [35] },
  { type: 'room-items', pattern: /^You notice (?<items>.+?) here\.$/, expectColour: [36] },

  /*
   * Whether the room can be seen at all; 141 lines in 23 captures.
   *
   * **Four phrases, not three.** `pitch black` was measured live in
   * `1/2107 Labyrinth Passage` (light −999) and matched nothing, so the darkest
   * ninety-five rooms in the realm classified as `unknown` — and the tracker,
   * which clears the room only on a phrase it recognises, went on reporting the
   * room the character had been in *before*, with a full exit list and no
   * ambiguity. A confidently wrong location is the one answer this project
   * refuses.
   *
   * The alternation is built from `ROOM_LIGHTS` rather than restated, so the
   * union the tracker branches on and the pattern that produces it cannot
   * drift apart — the closed-union pairing this codebase has been bitten by
   * three times.
   *
   * `- you can't see anything` is optional because only the two blinding
   * phrases carry it.
   */
  {
    type: 'room-light',
    pattern: new RegExp(
      `^The room is (?<light>${ROOM_LIGHTS.join('|')})(?: - you can't see anything)?$`
    )
  },

  /*
   * Room name, last and loosest.
   *
   * There is no marker for it: it is simply the line before the description,
   * and it is a title-cased phrase, usually "Area, Place". Anchoring on shape
   * alone would swallow half the game's prose, so this rule leans on its
   * position in the table — everything with a real marker has already claimed
   * its line — plus a colour hint. `Classifier` additionally requires that a
   * room name be plausible in context; see `looksLikeRoomName`.
   */
  {
    type: 'room-name',
    /*
     * The separator is ", " or " " -- a single-character class misses the
     * comma-space in "Newhaven, Village Entrance", which is the commonest shape.
     *
     * A word may carry an abbreviating dot and `&` may join two halves, because
     * a great many real rooms are street corners: `Intersection of Guild St. &
     * River St.`. Measured against the 3,789 distinct names in the shipped realm
     * data, refusing those cost 2.6% of every room in the game -- and they are
     * concentrated in the starting city, where a character spends most of its
     * early life. `looksLikeRoomName` is what keeps the wider shape from
     * swallowing prose.
     *
     * The first letter may be lower case because Paradigm names 19 rooms so
     * (`mausoleum Labyrinth`, 17/2248 to 2255, among 63 `Mausoleum Labyrinth`),
     * and a lower-case name failed here before the realm's spelling was asked:
     * the walk kept the room it left (festus, 2026-11-15). A line not in title
     * case is still refused unless the realm spells a room exactly so. The
     * server padded 28 of the 29 prints with spaces and the world file holds
     * the name trimmed, so the padding stays outside `name`.
     */
    pattern: /^(?<name>[A-Za-z][\w'-]*\.?(?:(?:,\s+|\s+)(?:&|[A-Za-z][\w'-]*\.?))*)\s*$/,
    expectColour: [36]
  }
];

/**
 * Multi-line blocks: a batch is recognised by a header, then every subsequent
 * line is offered to the qualifiers until the batch ends.
 *
 * `megamind-client` generalised this into array-shaped and object-shaped
 * batches; the same split is kept because `who` is a list of rows and the stat
 * sheet is one record spread over lines.
 */
export interface BatchRule {
  type: BlockType;
  /** Starts the batch. */
  header: RegExp;
  /** `array` accumulates a row per qualifier match; `object` merges groups. */
  shape: 'array' | 'object';
  qualifiers: RegExp[];
  /**
   * Whether a line *opens* a field, where that is not the same question as
   * whether it completes one.
   *
   * `foldWraps` asks a qualifier both, and for most fields one answer does for
   * both. Where the server's fold can land inside a field they come apart: the
   * opening line wants no right-hand anchor and the extraction wants one, and
   * one pattern cannot have it both ways. A qualifier ending at its field's own
   * terminator is what *confines* a line the table failed to claim, so widening
   * it to match the opening line would spend that guard.
   *
   * Consulted in addition to the qualifiers, never instead of them: the other
   * fields of the same block still open on their own.
   */
  opens?: RegExp[];
  /**
   * Whether a line that matches nothing continues the one before it.
   *
   * The server wraps its own output at a fixed width — it never negotiates
   * NAWS, so what arrives is wrapped where *it* decided, with a real CRLF at
   * the fold (docs/profiles.md §9.1). A carried inventory long enough to wrap
   * therefore arrives as two lines, and the second one belongs to the first:
   *
   *     You are carrying padded helm (Head), padded vest (Torso), padded gloves
   *     (Hands), padded pants (Legs), padded boots (Feet), quarterstaff (Weapon Hand)
   *
   * Opt-in per rule, and off by default, because it is only safe where the
   * block is *one record spread over lines*. Folding a stray line into a `who`
   * row would glue two adventurers together, and the loss there — a name
   * silently attached to somebody else's title — is worse than the wrap.
   *
   * `assemble` is the other shape of the same problem: a row whose *first*
   * fragment matches nothing either, because the fold landed before the part
   * that qualifies it. A wrapped party row arrives as a name on one line and
   * `(Bard)`, `[M: 70%] [H:100%]`, `- Midrank` on the next three. Lines are
   * joined until the result matches a qualifier, then closed, so the next
   * row starts fresh rather than being glued onto a completed one.
   *
   * `record` is the third shape, for **one sentence that ends at its own
   * terminator rather than at the prompt** (todo 03, 2026-09-12). `You notice
   * 197 gold crowns, …, 74 copper farthings,` / `skin-covered book, holy writ
   * here.` is one floor listing, and `Also here:` wraps the same way in a
   * crowded room — onto a third line at least once in the corpus. Neither
   * can wait for the status line: `Obvious exits:` completes the room draft
   * first and a late listing would land on nothing. So a `record` opens only
   * on a header its own qualifier does *not* already satisfy (a whole line
   * was read by the single-line rule), joins every line with a space, and
   * **closes the moment the joined text satisfies a qualifier** — or drops
   * without a block when the table reads a line as something else, the
   * prompt arrives, or `maxLines` is reached. The join is driven from the
   * opening line, never from a tail that happens to end `here.`; and the
   * fold is a word boundary, not a width — 67, 75 and 76 characters in three
   * live samples, so no column count is encoded.
   */
  wraps?: boolean | 'assemble' | 'record';
  /**
   * Whether a wrapped tail of this listing can look like a room name, so that
   * `room-name` is refused while the listing is open.
   *
   * Opt-in for one reason and one rule: the columnar `who` wraps a gang name
   * onto a line of its own — `Khazarad` — which is title case and one word,
   * and reading it as a room moved the character mid-listing. It is **not**
   * every folding listing: a poster's inventory in captures/111 runs to its
   * `maxLines` because that realm's prompt is not one the terminator knows,
   * and a real `Obsidian Tomb` arriving inside it lost its name — a stale
   * location that looks correct, which is worse than the false positive.
   */
  tailsLookLikeRooms?: boolean;
  /**
   * The rows follow each other with nothing between, so the batch ends at
   * the first line no qualifier reads, and that line may open the next one.
   * `rm`'s rows on MajorMUD Plus: GreaterMUD prints others under the same
   * `Location:`, and a batch open until the prompt kept the `abil` answer
   * behind it from opening.
   */
  contiguous?: true;
  /**
   * The line that ends the listing, where the server prints one: the batch
   * closes on it instead of waiting for the prompt, so a line arriving between
   * the two is not taken into the last field. `i` ends at its load line, and a
   * blow landing before the prompt folded onto it and cost the Load
   * (captures/004:285-292).
   */
  last?: RegExp;
  /**
   * The header alone is the answer, so the listing is published with no rows.
   * `You are not in a party at the present time.` is followed by your own row
   * on GreaterMUD (captures/055:6-7) and by nothing on MajorMUD (captures/003,
   * 075, 100); dropped for want of rows, the old party stayed on the card.
   */
  headerAnswers?: true;
  /**
   * Maximum lines with text to collect before giving up (a blank line is
   * collected but not counted: Paradigm frames one after every row), or `'roster'` for a
   * listing whose length is the **realm's population** rather than a property
   * of the pattern.
   *
   * Every other listing here has a length the shape decides: eighteen worn
   * slots, a party of six, a stat sheet. A `who` has as many rows as there are
   * people logged in, which is the player's realm's business and not this
   * file's — and a cap set below it silently truncates the roster and then
   * feeds the rows past it back through the classifier one at a time. That
   * shipped as `60`, and on a realm with more adventurers than that it meant
   * a `who` listing somebody was looking at while the flyout said the person
   * was offline. `'roster'` reads `tuning.parse.rosterLines`, so somebody on a
   * busier realm changes a number rather than the client.
   */
  maxLines: number | 'roster';
}

/**
 * A row of the party listing, in the two shapes the server prints it.
 *
 * Shared by `party-roster` and `party-alone`, which are one listing under two
 * headers: the rows are identical, and a second copy of this pair is a second
 * place for the next shape to be added to only once.
 *
 * The **first** is somebody travelling — class, mana, health, status flag and
 * rank, all read out under `party-roster` below.
 * Each figure is padded to three columns (`[M:{0,3}%]`, GreaterMUD
 * `PartyCommand.cs:63`; MajorMUD's `[K:  2%]` in the corpus), so a member
 * under 10% prints `[M:  5%]`.
 *
 * The **second** is somebody *invited who has not accepted*, captured live
 * (2026-08-28) with the invitee standing a room away:
 *
 *     The following people are in your travel party:
 *       Vaelor                        (Mystic)     [M:100%] [H:100%]  - Frontrank
 *       Soul Guardian                 (Warrior)    [Invited]
 *
 * `[Invited]` stands where the health, the flag and the rank would be, and the
 * row matched nothing — so a listing of two fell to one row, and a party of one
 * is no party: the card **disappeared at the moment the invitation went out**,
 * which is the moment somebody is watching it for an answer. That is the
 * resting flag's lesson exactly, one field to the left: a shape that reads as
 * an absent field is usually a shape the server printed differently.
 */
const PARTY_ROWS: RegExp[] = [
  /^\s*(?<name>[A-Z][\w'-]*)(?: (?<last>[A-Z][\w'-]*))?\s*\((?<class>[\w ]+)\)\s*(?:\[(?<manaType>M|K):\s*(?<mana>\d+)%\]\s*)?\[H:\s*(?<health>\d+)%\]\s*(?<flag>[A-Za-z])?\s*-\s*(?<rank>\w+)\s*$/,
  /^\s*(?<name>[A-Z][\w'-]*)(?: (?<last>[A-Z][\w'-]*))?\s*\((?<class>[\w ]+)\)\s*\[(?<invited>Invited)\]\s*$/
];

/**
 * A row of the gang listing `bg` prints, captured from the live realm:
 *
 *     Valor members (2)
 *     Vaelor                        28 Half-Ogre Mystic       - Online [Leader]
 *     Soul Guardian                 1 Human Warrior           - Online
 *
 * `BroadgangCommand` in `GreaterMUD.Module` — the current variant of the three
 * trees on disk, and the one every extracted document is sourced from — formats
 * it as `{name,-29} {levelRaceClass,-25} {online,-8} {rank}`. Reproducing that
 * format string yields the capture above byte for byte, trailing space and all,
 * so the wire and the source agree and the columns below are the source's.
 *
 * **Read the right tree.** This docblock first claimed the wire and the source
 * *disagreed*, because the sibling `GreaterMUD/` and `GreaterMUD2/` trees do
 * print a three-field row with no level, race or class. Declaring the source
 * untrustworthy is what licensed not reading it further — and the 25-column
 * field below, which is a real parsing hazard, is stated plainly in the one
 * that matters.
 *
 * The C# local is called `lvlClassRaceString` and is built `Level + Race +
 * Class`; the *name* is wrong and the order is what the wire shows. Do not
 * "correct" the parser to match the variable.
 *
 * **Why this listing rather than `who`.** `who` states none of these: its row
 * carries the name, the *rank title*, the alignment and the gang, and nothing
 * else (`GMUDServer.cs`). The rank title is not the class — captures/076 has
 * one character whose `who` row says `Monk` and whose description says
 * `Mystic`, and `Monk` is not a class the realm data contains at all — so no
 * amount of reading `who` harder produces this. `bg` is the only listing that
 * names a gang's membership.
 *
 * And it is the only one that names the **whole** membership. `who` lists who
 * is logged in, so a gang member who is offline is not absent from it, they
 * are unrepresented in it; this listing enumerates the gang record itself and
 * marks each row `- Online` or leaves the field blank. That blank is the
 * offline half of the roster, and there is no other source for it.
 *
 * Three fields need care:
 *
 * - **The name may be two words.** `Soul Guardian` is a first name and a
 *   surname in a 29-column field, exactly as the party listing prints it, and
 *   a pattern that took one word would file two people under one name.
 * - **The race may be two words**, and so may a class. `Half-Ogre` is
 *   hyphenated and the realm also ships `Gaunt One`, so neither side can be
 *   read as a single token and the split cannot be made by counting words.
 *   What makes it unambiguous is the right-hand anchor: everything between the
 *   level and the `- Online`/rank field is `<race> <class>`, and the race is
 *   the *first* word of it unless the realm knows a two-word race — which is
 *   why the tracker resolves the pair against the realm's own race table
 *   rather than the pattern guessing at the boundary.
 * - **An offline member's field is empty, not absent.** The row keeps its
 *   column and simply has nothing in it, so `- Online` is optional and its
 *   absence is the statement that they are offline. Trailing whitespace is
 *   real: the second row above ends with a space where `[Leader]` would be.
 * - **The gap before `- Online` can be a single space.** The level/race/class
 *   field is padded to 25 and the format string puts one literal space after
 *   it, so a member whose field is *exactly* 25 characters — `100 Gaunt One
 *   Necromancer`, a max-level character of the realm's one two-word race —
 *   exhausts the padding. Requiring two spaces there dropped that row and only
 *   that row, in silence, which is the `[Invited]` failure from the party
 *   listing one field to the left: a shape that reads as an absent field is
 *   usually a shape the server printed differently. The separator before the
 *   *name* is the fixed-width one to anchor on; `\s+` is right after `<who>`.
 *
 * `[Captain]` and `[Lieutenant]` are in the same enum as `[Leader]`
 * (`GangMemberRank`) and are accepted here though no capture shows one; the
 * rank is kept verbatim and nothing is claimed about what it grants.
 */
const GANG_ROW =
  /^(?<name>[A-Z][\w'-]*)(?: (?<last>[A-Z][\w'-]*))?\s{2,}(?<level>\d+) (?<who>.+?)\s+(?:- (?<online>Online))?\s*(?:\[(?<rank>\w+)\])?\s*$/;

/** The board's rows, 79 columns between two bars (`l board`, the same logs). */
const BOARD_HEADER = /^\+-+ Adventurer's Board -+\+$/;
const BOARD_QUEST =
  /^\| {3}(?<quest>\S.*?)(?: \((?<giver>[^()]+)\))?(?: - Level (?<level>\d+) and above)? +(?<when>Starts|Ends) (?<day>[A-Z][a-z]{2} \d{2}) \|$/;
const BOARD_REWARD =
  /^\| {5}Reward \((?<buff>\w+)\): (?<reward>.+?)(?: +Level (?<level>\d+) and above)? +\|$/;

/*
 * `spawns`, whole (the realm's addendum of 2026-12-31; not on the wire yet):
 * the bosses flagged, then on a realm with summon charges what each earns from
 * and the two totals. A boss's name starts its line and a charge's label is
 * set in by two spaces, which is what tells the timer from a boss. The heading
 * before that day was `Summon charges: 0/1`, which no row here reads.
 */
const SPAWN_FLAG = new RegExp(`^(?<boss>\\S.*?) +(?<left>${TIME_LEFT})$`);
const SPAWN_PROGRESS = new RegExp(
  `^ {2}(?<source>${CHARGE_SOURCES.join('|')}): +(?<value>\\S.*?)(?: +\\((?<note>[^()]+)\\))?$`
);
const SPAWN_TOTAL = /^(?<total>Banked|Total available) summon charges: (?<have>\d+)\/(?<max>\d+)$/;

export const BATCH_RULES: BatchRule[] = [
  {
    type: 'boss-spawns',
    header: /^(?:Active boss spawn flags:|You have no active boss spawn flags\.)$/,
    shape: 'array',
    // None flagged is an answer too: the flags held have all ended.
    headerAnswers: true,
    maxLines: 200,
    qualifiers: [SPAWN_FLAG, SPAWN_PROGRESS, SPAWN_TOTAL]
  },
  {
    type: 'boss-flagged',
    header: /^You are marked by the death of the /,
    shape: 'object',
    wraps: 'record',
    maxLines: 3,
    qualifiers: [new RegExp(BOSS_MARK)]
  },
  {
    type: 'weekly-board',
    header: BOARD_HEADER,
    shape: 'array',
    last: /^\+-+\+$/,
    maxLines: 80,
    qualifiers: [BOARD_QUEST, BOARD_REWARD]
  },
  {
    // `...: all requirements met. Return to Mayor` / `Godfrey.` (yin, 02:09:05).
    type: 'weekly-quest',
    header: /^Weekly quest "/,
    shape: 'object',
    wraps: 'record',
    maxLines: 8,
    qualifiers: [WEEKLY_MET, WEEKLY_DONE]
  },
  {
    // Up to twenty monsters share one count, which is several lines of names.
    // A joined record has lost its indent, so the row is read with it or without.
    type: 'weekly-task',
    header: /^ {2}(?:Ask|Kill) \S/,
    shape: 'object',
    wraps: 'record',
    maxLines: 12,
    qualifiers: [/^(?: {2})?(?<task>(?:Ask|Kill) \S.*): (?<count>not done|done|\d+\/\d+)$/]
  },
  {
    /*
     * A floor listing the server wrapped. Live (`out/drive-L30-loop.jsonl`,
     * 2026-09-12): 65 of 72 `You notice` lines arrived in two pieces and every
     * one read as room description, while 283 gold crowns sat unseen across
     * six laps; 123 of the corpus's 571 wrap too, and those are the piles with
     * the potions and the weapons in them. See `wraps: 'record'`.
     */
    type: 'room-items',
    // Never a look into a corpse or a lootbox, whose list is in the box and ends on no `here.`
    header: /^You notice (?!the following in the )/,
    shape: 'object',
    wraps: 'record',
    // Measured: Paradigm's piles run to 32 lines (OCI captures 2026-11, 290k records); at 6 they were dropped.
    maxLines: 36,
    qualifiers: [/^You notice (?<items>.+?) here\.$/]
  },
  {
    /*
     * A look's description where the server folded it before `He moves`
     * (todo 20261019-0931-01): the user's paste of Soul at 80 columns,
     * `…Halfling Mystic with no hair and black` / `eyes. He moves very
     * swiftly…`, and MajorMUD's 80-column fold inside the hair (captures/036)
     * or the eyes (captures/034). The single-line rule has read the race and class off the first
     * line already; this adds the hair, the eyes and the pronoun.
     */
    type: 'player-described',
    header: new RegExp(DESCRIBED_OPENING),
    shape: 'object',
    wraps: 'record',
    maxLines: 4,
    qualifiers: [new RegExp(DESCRIBED_OPENING + DESCRIBED_LOOKS)]
  },
  {
    /*
     * The occupant list, wrapped: 143 of the corpus's 1,201, by definition the
     * crowded rooms — `Also here: …, nasty orc rogue, tall orc` / `warrior, …`
     * cuts a monster's name in half, and `maxMobs`, `whenOutnumbered` and the
     * menace ranking all counted the room short. Corpus-only: no GreaterMUD
     * room driven so far held enough to wrap. Same shape, same terminator.
     */
    type: 'room-also-here',
    header: /^Also here: /,
    shape: 'object',
    wraps: 'record',
    // Measured: 7 lines at most (themajorbbs's temple, OCI captures 2026-11, 236k records).
    maxLines: 10,
    qualifiers: [/^Also here: (?<who>.+?)\.$/]
  },
  {
    /*
     * The exit list, wrapped after a comma: eight exits overrun the server's
     * 80 columns (`ROOM_EXITS`). Unjoined, the room completed without its last
     * exit and the folded word was painted with no colour of its own.
     */
    type: 'room-exits',
    header: ROOM_EXITS_HEADER,
    shape: 'object',
    wraps: 'record',
    maxLines: 3,
    qualifiers: [ROOM_EXITS]
  },
  {
    /*
     * `bank`, standing in one. Live at the Bank of Godfrey (2026-08-29):
     *
     *     Your balance at Bank of Godfrey is:
     *     On deposit: 310335 copper farthings [3,103.35 gold crowns]
     *
     * A batch rather than two line rules because **`On deposit:` names
     * nothing**. It is the bare-figure shape — the account it describes is
     * recorded only by the line above it — so read independently it would be a
     * number with nowhere to go, and the consumer would have to re-correlate
     * the two, which is a batch reinvented badly.
     *
     * **The realm prints the bank three ways and only one of them is a key.**
     * The wire above says `Bank of Godfrey`; MajorMUD says `The Bank of
     * Godfrey (#8)` (captures/007:114); the realm data says `Bank of Godfrey`.
     * `(#8)` is the realm's own shop id — shop 8 in `paradigm.jsonl.gz` is Bank
     * of Godfrey — so the optional group lifts it out as `shop` rather than
     * letting it become part of the name, and the leading `The` is stripped
     * for the same reason. Keying anything by the printed name would list one
     * bank twice for a character who banks on both realms, which is the
     * `sameItem` lesson: two parts of the server writing one list need not
     * agree on spelling.
     *
     * The name group is `.+?` and not a character class: the seven banks in
     * the shipped data have no punctuation, but the 228 shop names include
     * `Mariana's Clothing,, Back Room`, and a derivative may rename a bank
     * into that set. The lazy quantifier against the anchored `is:$` is what
     * makes the optional `(#N)` actually strip.
     *
     * **The copper integer is kept and the bracketed conversion is not.**
     * `[3,103.35 gold crowns]` is the server's own arithmetic over the same
     * total, exactly as `Wealth:` is over the five denominations, and storing
     * it would be a second copy of one fact. Note it is the *separated* figure
     * and the copper is not, so the group is `\d+` — a `[\d,]+` written "just
     * in case" is the one shape that could misread `3,103.35`.
     */
    type: 'bank-balance',
    header: /^Your balance at (?:The )?.+? is:$/,
    shape: 'object',
    maxLines: 4,
    qualifiers: [
      /^Your balance at (?:The )?(?<bank>.+?)(?: \(#(?<shop>\d+)\))? is:$/,
      /^On deposit:\s+(?<copper>\d+) copper farthings/
    ]
  },
  {
    /*
     * `i`. Captured from the live server:
     *
     *     You are carrying Nothing!
     *     You have no keys.
     *     Wealth: 0 copper farthings
     *     Encumbrance: 0/2400 - None [0%]
     *
     * `Encumbrance:` is the reliable terminator — it is always last.
     *
     * A carried list long enough to wrap arrives as two lines, and only the
     * first one begins `You are carrying`. Without `wraps` the tail was thrown
     * away silently: the Carrying card listed everything up to the fold and
     * stopped, which reads exactly like a character wearing half its kit.
     *
     * **The key sentence is the one field the fold lands inside, so it needs
     * `opens` as well as its qualifier.** `InventoryCommand.Execute` builds
     * all four fields into one string and hands the lot to `SendWordWrap`, so
     * the width breaks lines wherever it likes — including before the `.` the
     * key qualifier ends at (captures/065:193, captures/111). Matching
     * nothing, the opening key line was read as the carried list's tail, and
     * the keys arrived as carried items with the first glued onto the last
     * real item's name while `Keys:` read `none`.
     *
     * The qualifier still ends at that full stop, because the terminator is a
     * guard: it confines whatever a missed field folds in behind it. Widening
     * it to match the opening line instead would have put a stray `Wealth:`
     * line on the end of the last key.
     *
     * **The two realms spell the last field differently**: GreaterMUD writes
     * `Encumbrance:` (`InventoryCommand.cs`), MajorMUD writes `Encumberance:`
     * — 16 readable lines of the corpus against 5 (captures/004, /009, /010,
     * /012, /024, /065, /111; /044's three are a bare label carrying no
     * figures, which the anchor rightly refuses). Unread it was worse than
     * absent: matching no qualifier, it folded onto the end of `Wealth:`, so a
     * MajorMUD character's Load was never stated and never could be.
     */
    type: 'user-inventory',
    header: /^You are carrying/,
    shape: 'object',
    wraps: true,
    maxLines: 20,
    // The fold lands inside the key list, and nowhere else in this block: the
    // `.` cannot survive on that field's first physical line.
    opens: [/^You have the following keys:/],
    qualifiers: [
      /^You are carrying (?<items>.+?)\.?$/,
      /^You have (?:the following keys: (?<keys>.+?)\.|no keys\.)/,
      /^Wealth:\s+(?<wealth>[\d,]+) copper farthings/,
      ENCUMBRANCE
    ],
    last: ENCUMBRANCE
  },
  {
    /*
     * `pro`. Captured live on Paradigm (2026-09-12) and composed the same way
     * by `ProfileCommand.cs`: `Player ID:` first, one `Field:   value` row a
     * line, `Recent Deaths:` and its rows last, the prompt behind them.
     *
     *     Player ID:           187
     *     Location:            9,719
     *     …
     *     Recover Password:    Off
     *     You do not have a suicide password set.
     *     Recent Deaths:
     *     9/9/2026 9:55 PM - Festus - 1/2372
     *
     * The rows are read one at a time — `Location:` and `Recent Deaths:` by
     * the single-line `user-profile`, `Statusline:` by `user-statline`. What
     * the batch adds is that they are **one listing**: Paradigm closes the
     * settings with a sentence GreaterMUD's source comments out, shaped
     * exactly like an effect landing, and `CharacterTracker` refuses a line
     * inside a collecting listing as a candidate (`listingOpen`). Forty lines
     * is the cap behind the prompt: Paradigm prints 27 rows and GreaterMUD
     * keeps three deaths (`Take(3)`).
     */
    type: 'user-profile',
    header: /^Player ID:\s+\d+/,
    shape: 'object',
    maxLines: 40,
    qualifiers: [/^Location:\s+(?<map>\d{1,3}),(?<room>\d{1,6})/]
  },
  {
    /*
     * `rm` on MajorMUD Plus (omniversebbs.com), from Yang's wire, 2026-11-04
     * to 2026-11-10 (OCI `logs/2026-11-10_02-01-15_yang.log`):
     *
     *     Location:      1,297
     *     Illumination: 50 (Regular Light)   Ambient: 0  You: +50  Others: +0
     *     Spawn:         1/1
     *     Spawn Grp:    5  (lvl 1-4)
     *       guardsman, Sheriff Lionheart, elite guardsman
     *     Type:          Shop [S]
     *     Flags:         Safe, Patrollable, PermNpcAlive
     *     Shop:          8
     *     Trap:          None
     *
     * A dark room adds `  Only your light holds back the dark.` under the
     * light, a lair prints `Spawns:        giant rat (#1)` for the group, a
     * long group ends `  ...(showing first 24)`, and an empty one prints
     * `  (none present)`. `Location:` is still read alone by `user-profile`;
     * GreaterMUD's `rm` prints other rows, which match nothing here, so its
     * listing ends at the first of them with no rows and no block.
     */
    type: 'room-survey',
    header: /^Location:\s+(?<map>\d{1,3}),(?<room>\d{1,6})\s*$/,
    shape: 'array',
    maxLines: 20,
    last: /^Trap:/,
    contiguous: true,
    qualifiers: [
      // Read as rows of the listing and stating nothing the survey keeps.
      /^ {2}Only your light holds back the dark\.$/,
      /^ {2}\(none present\)$/,
      /^Illumination:\s+(?<seen>-?\d+) \((?<phrase>[^)]+)\)\s+Ambient:\s+(?<ambient>-?\d+)\s+You:\s+(?<own>[+-]?\d+)\s+Others:\s+(?<others>[+-]?\d+)\s*$/,
      /^Spawn:\s+(?<present>\d+)\/(?<max>\d+)\s*$/,
      /^Spawn Grp:\s+(?<group>\d+)(?:\s+\(lvl (?<low>\d+)-(?<high>\d+)\))?\s*$/,
      // The group's names, seven to a line and indented; the dark note, the cut and `(none present)` are not.
      /^ {2}(?!Only your light holds back the dark\.$|\.\.\.\(|\()(?<members>\S.*?)\s*$/,
      /^ {2}\.\.\.\(showing first (?<shown>\d+)\)\s*$/,
      /^Spawns:\s+(?<lair>.+?)\s*$/,
      /^Type:\s+(?<type>\S.*?) \[(?<glyph>.)\]\s*$/,
      /^Flags:\s+(?<flags>.+?)\s*$/,
      /^Shop:\s+(?<shop>\d+|None)\s*$/,
      /^Trap:\s+(?<trap>.+?)\s*$/
    ]
  },
  {
    /*
     * `list`, in a shop. Captured from the live server:
     *
     *     The following items are for sale here:
     *
     *     Item                          Quantity    Price
     *     ------------------------------------------------------
     *     quarterstaff                  31           Free
     *     club                          26           Free (You can't use)
     *
     * Three columns and an optional parenthesised note, which is how the realm
     * says a class restriction. The qualifier is self-guarding: the `Item
     * Quantity Price` heading fails it because "Quantity" is not a number, and
     * the rule of dashes fails it for want of any column at all — so neither
     * needs excluding by hand.
     *
     * **The price is a word as often as a number.** `Free` is what this realm
     * prints for a starter shop, and reading it as zero would be inventing a
     * figure; it is kept verbatim and a consumer decides what to do with it.
     *
     * **And a priced row quotes a denomination**, live at Jael's Missile
     * Weapons (2026-08-27):
     *
     *     shortbow                      25          20 gold crowns (You can't use)
     *     runed longbow                 1           20 platinum pieces (You can't use)
     *
     * The first capture had only a starter shop, so the pattern took a bare
     * number and every priced row in a real shop failed the qualifier in
     * silence — the listing arrived and the face went on showing the realm
     * file. One or two words after the figure, any case, kept verbatim with
     * it: the noun is realm data (`copper drops to the ground` is one word,
     * captures/024 renames the runic coin), and a qualifier tuned to the one
     * shape seen is the party mana column's mistake again. `coins.ts`
     * converts for a comparison, never for display.
     */
    type: 'shop-list',
    header: /^The following items are for sale here:$/,
    shape: 'array',
    maxLines: 60,
    qualifiers: [
      /^(?<item>\S[^]*?)\s{2,}(?<quantity>\d+)\s+(?<price>Free|[\d,]+(?:\s+[A-Za-z]+(?:\s+[A-Za-z]+)?)?)(?:\s+\((?<note>[^)]+)\))?\s*$/
    ]
  },
  {
    /*
     * `who`. Captured from the live server:
     *
     *              Current Adventurers
     *              ===================
     *              Vaelor                -  Apprentice S
     *
     * The trailing letter is a status flag, not part of the title — gluing it
     * on was the first thing a real capture caught. A blank alignment column
     * is Neutral (`alignmentOf`).
     *
     * **A gang follows the title as `of <gang>`.** Two realms, two spacings —
     * MajorMUD (captures/076, fifteen gangs on) puts two spaces before `of`,
     * and GreaterMUD (live, `npm run probe:who`, 2026-08-29) puts one:
     *
     *              Beaver IzCoo              -  Squire  of EyeExploredDora
     *         Good Crown Jewels              -  Acolyte  of Est? I'm on it?
     *              Khaine Rhayne             -  Spellslinger  of ~RaT HoUSe RaBBle~
     *              Vaelor                -  Kai Warrior of Mudengine S
     *              Rand                  -  Apprentice of Mudengine
     *
     * The seam is therefore ` of `, not the double space the corpus alone
     * suggested — the wire wins. The gang name is anything at all after it.
     * Some rank titles contain ` of ` themselves, and cut at the first one
     * `Master of the Way of The Coma Machine` read as `Master` in the gang
     * `the Way of The Coma Machine` (live, 2026-10-07). So the title tries
     * `TITLES_WITH_OF` whole first. `Lord` alone is a title too, so a row
     * `Lord of Nature` reads as the longer title and no gang; nothing in the
     * row tells the two apart. Glued into `title` it put `Squire  of EyeExploredDora` on the Realm
     * card as a rank, and — the half that mattered — left the only realm-wide
     * statement of gang membership read by nothing. The status flag is
     * `getOpFlag()` (`Player.cs`): `S` for a sysop, `M` for a mudop, else
     * nothing, written after a space. Any one to three capitals took the `ID`
     * off the gang `Wizard of ID` (live, 2026-10-09); a gang whose last word
     * is a lone `S` or `M` still loses it, and nothing in the row tells.
     *
     * The alignment column is eight wide and `Criminal` fills it, so that row
     * starts at the margin with no leading space (captures/076 again); the
     * old `^\s+` missed every Criminal in the realm.
     */
    type: 'who-list',
    header: /^\s*Current Adventurers\s*$/,
    shape: 'array',
    // As many rows as the realm has people: see `BatchRule.maxLines`. The
    // status line the server prints after the listing is what actually ends
    // this, and the cap is only the backstop for a realm whose prompt this
    // client has never met.
    maxLines: 'roster',
    qualifiers: [
      new RegExp(
        `^\\s*(?:(?<alignment>Saint|Good|Neutral|Seedy|Outlaw|Criminal|Villain|Lawful|FIEND)\\s+)?(?<name>[A-Z][\\w'-]*)(?:\\s+(?<last>[A-Z][\\w'-]*))?\\s+[-x]\\s+(?<title>${TITLE_WITH_OF}|.+?)(?:\\s+of (?<gang>.+?))?(?:\\s+(?<flags>[SM]))?\\s*$`
      )
    ]
  },
  {
    /*
     * `who` on a realm that prints it as columns (captures/003, captures/013 —
     * two MajorMUD realms), with the gang in a column of its own:
     *
     *     Title           Name                            Reputation Gang/Guild
     *     =-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=
     *     Guardian        Arcain OfKells                  Neutral    Dukes of
     *     Khazarad
     *     Magician        IceFairy ImCold                 Neutral
     *     FuryOfTheForgotten
     *     Woodsman        Monarth Lodune               ga Lawful     Bendyn Weyr
     *     Strider         Heretic Infidel                 Neutral    None
     *
     * The same record as `Current Adventurers`, so the same block type and the
     * same groups, and the tracker needs no second case. Two things this shape
     * has that the other does not: a gang name that **wraps** — sometimes mid
     * name, sometimes whole onto the next line — and a flag column before the
     * standing. Its letters are **lower case** (`ga`, `g`) where `Current
     * Adventurers` prints upper-case trailing ones (`S`), and what they mean
     * is not written down anywhere read: kept as `flags`, the way the party
     * listing keeps its unexplained `P`, and no condition is claimed from
     * them. A consumer that reads `S` must not read `g` as the same alphabet. `wraps: true` is what the wrap needs: a line that
     * matches no qualifier is folded onto the row above it, and here that is
     * safe where it is not for `Current Adventurers`, because every row has a
     * title and a name in columns and a bare `Khazarad` can only be a gang's
     * tail. `None` is the realm's word for no gang and the tracker reads it as
     * such. Classifying that tail as a *room name* — a live false positive that
     * moved the client's sense of location during a `who` — is refused while
     * this listing is open (`tailsLookLikeRooms`, read by `Classifier.matchLine`).
     *
     * **And that is the second cost of this rule's cap, which the other `who`
     * rule does not pay.** `maxLines: 'roster'` is right here for the same
     * reason it is right there — the length of a `who` is the realm's
     * population, and a cap below it truncated the roster and marked half the
     * realm offline. But while *this* batch is open no room name resolves at
     * all, so a realm whose prompt the terminator does not know now walks 400
     * lines without a location instead of 80. What holds it is the terminator
     * rather than the cap: it matches a lower-cased `[hp=` prompt as of
     * 2026-09-02, which is what the two realms in the corpus print, and both
     * of them therefore close on their own line rather than running out.
     */
    type: 'who-list',
    header: /^Title\s+Name\s+Reputation\s+Gang\/Guild\s*$/,
    shape: 'array',
    wraps: true,
    tailsLookLikeRooms: true,
    maxLines: 'roster',
    qualifiers: [
      /^(?<title>[A-Z][A-Za-z' -]*?)\s{2,}(?<name>[A-Z][\w'-]*)(?:\s+(?<last>[A-Za-z][\w'-]*))?\s+(?:(?<flags>[a-z]{1,3})\s+)?(?<alignment>Saint|Good|Neutral|Seedy|Outlaw|Criminal|Villain|Lawful|FIEND)(?:\s+(?<gang>\S.*?))?\s*$/
    ]
  },
  {
    /*
     * `party`. Captured live with two characters — the only way to see a row
     * that is not your own.
     *
     *     The following people are in your travel party:
     *       Vaelor                        (Warrior)             [H:100%]  - Frontrank
     *       Soul                          (Paladin)    [M:100%] [H:100%]  - Backrank
     *
     * **The mana column is optional**, exactly as it is in the status line and
     * for the same reason: a warrior has none. Reading one sample would have
     * produced a pattern that silently never matched a caster, or worse, one
     * that read a caster's mana as its health.
     *
     * This is the only place another character's health is visible at all, and
     * it costs one command rather than a second connection — which makes it the
     * most valuable thing on this server for a client running four characters.
     *
     * MajorMUD's listing is the same record with three differences, all seen in
     * 55 of 214 captures (docs/capture-analysis.md §5): a surname (`Slayer
     * OfSouls` — the only place a second name appears anywhere), `K:` for a
     * mystic's kai and a third rank (`Midrank`). And the rows wrap, which is
     * what `assemble` is for. The spaces after the colon are the figure's
     * padding on both families (`PARTY_ROWS`).
     *
     * **A status flag sits between the health and the dash**, and it is what a
     * resting party member looks like:
     *
     *     Soul Guardian                 (Warrior)             [H:100%]R - Frontrank
     *
     * Unmatched, the row qualified as nothing, and a two-person roster with one
     * member resting fell to a single row — which the tracker reads as a party
     * of one, so the whole card *disappeared* the moment somebody sat down
     * (live, 2026-08-27). The letter is glued to the bracket or spaced off it
     * depending on the realm, and its meanings are decided in `partyActivity`,
     * not here.
     *
     * **The rank is required, and `assemble` is why.** It was optional on the
     * reading that MajorMUD prints an empty one — but every single row in the
     * corpus that ends at the dash has its rank on the *next* line, folded:
     *
     *     Azazyl Raines                  (Bard)       [M: 91%] [H: 43%] R -
     *     Backrank
     *
     * An optional rank closes that row at the fold, so the rank was lost and
     * the orphaned `Backrank` then swallowed the member below it. Requiring it
     * leaves the row open until the fold is rejoined, which is exactly the
     * state `assemble` exists to hold.
     */
    type: 'party-roster',
    header: /^The following people are in your travel party:$/,
    shape: 'array',
    wraps: 'assemble',
    maxLines: 24,
    qualifiers: PARTY_ROWS
  },
  {
    /*
     * The same listing when nobody else is in it. GreaterMUD still prints your
     * own row, so the rows are read the same way, flag, folded rank and all,
     * and what differs is only that there is one. MajorMUD prints none.
     */
    type: 'party-alone',
    header: /^You are not in a party at the present time\.$/,
    shape: 'array',
    headerAnswers: true,
    wraps: 'assemble',
    maxLines: 6,
    qualifiers: PARTY_ROWS
  },
  {
    /*
     * `bg` with no argument, captured from the live realm:
     *
     *     Valor members (2)
     *     Vaelor                        28 Half-Ogre Mystic       - Online [Leader]
     *     Soul Guardian                 1 Human Warrior           - Online
     *
     * The header states the gang's name and how many rows to expect, and the
     * count is the gang's *whole* membership rather than how many are on —
     * which is the point of reading this listing at all.
     *
     * `maxLines` is 64 because a gang is a standing organisation rather than a
     * party of six, and a listing cut off at its limit loses the tail in
     * silence. Nothing in the capture or the source caps the membership, so the
     * bound is chosen to be past any plausible one rather than to model a rule
     * the server has.
     *
     * **Not `wraps: 'assemble'`.** The party listing needs it because its rank
     * field folds; every field here is fixed-width and the rows in the capture
     * are 72 columns, well inside the width the server formats to. Folding
     * would glue two members into one, which is the failure `foldWraps`
     * documents for a `who` row.
     */
    type: 'gang-roster',
    header: /^(?<gang>.+?) members \((?<count>\d+)\)$/,
    shape: 'array',
    maxLines: 64,
    qualifiers: [GANG_ROW]
  },
  {
    /*
     * `look <player>`'s equipment block, one line per worn item:
     *
     *     He is equipped with:
     *
     *     gilded robes                   (Torso)
     *     padded pants                   (Legs)
     *     black and white serpent ring   (Finger)
     *
     * Sixteen corpus files carry one, all of them `He is`. **The header is
     * built from a gendered pronoun and the corpus would have misled us**:
     * `Player.cs:5379` composes it as `<subject pronoun> is|are equipped
     * with:`, and `Misc.GetGenderPronoun` gives `he`, `she`, `they` or `it` —
     * with `they` taking `are`. A pattern written from what the captures happen
     * to contain would have read a quarter of the realm and silently shown an
     * empty pack for everybody else.
     *
     * This is another player's *worn* kit and nothing more. What is in their
     * pack is not on the wire at any price — see `shared/players.ts`, which
     * had a field for it removed for exactly that reason — so the block is
     * named for what it is rather than called an inventory.
     *
     * The blank line after the header is inside the batch and matches no
     * qualifier; it is collected without ending the block or counting
     * toward `maxLines`.
     */
    type: 'player-equipment',
    header: /^(?:He|She|It) is equipped with:$|^They are equipped with:$/,
    shape: 'array',
    maxLines: 24,
    /*
     * The slot may be **two words**. `(Weapon Hand)` is one, and a single-word
     * slot class dropped four of the thirty-six blocks in the corpus — losing
     * the weapon, which is the one item that decides what a fight with this
     * person looks like. Measured: 36 of 36 blocks parse with the space in,
     * across fifteen distinct slots.
     */
    qualifiers: [/^(?<item>.+?)\s{2,}\((?<slot>[A-Za-z][A-Za-z ]*)\)\s*$/]
  },
  {
    /*
     * The spells or powers this character knows — `sp` and `pow`, one grammar
     * under two headers. Captured live from both sides (`npm run
     * probe:spellbook`, 2026-09-01, orohost):
     *
     *     You have the following powers:
     *     Level Kai  Short Spell Name
     *       2   1    swan  way of the swan
     *      10   6    mant  way of the mantis
     *
     * and identically for `spells` with a `Mana` column; the corpus's one
     * spellbook (captures/056, MajorMUD, the full word `spells`) prints the
     * same header sentence, so the frame holds across both realms. The level
     * is right-aligned, the run-lengths are the server's own padding, and the
     * status line terminates the listing as it does every batch.
     *
     * The row is anchored by its three leading columns, so the name is
     * whatever follows the abbreviation, to the end of the line. Both shipped
     * realms have `lower portal (uninvited)`, and the old pattern's list of
     * allowed characters dropped that row whole.
     *
     * The column header is a qualifier with no groups: consumed, no row.
     * Before this batch existed it was read as a *room name* — title-cased,
     * multi-word, so the loosest rule in the table took it — and every row
     * after it was swallowed as room description, live and in capture 056.
     */
    type: 'spellbook',
    header: /^You have the following (?<book>spells|powers):$/,
    shape: 'array',
    /*
     * The column header is title case and multi-word — exactly what
     * `looksLikeRoomName` accepts — so `room-name` is refused while this
     * listing is open, the columnar `who`'s rule. Without it the header
     * still classified as a room per line even while the batch collected,
     * and the tracker began a phantom draft mid-listing.
     */
    tailsLookLikeRooms: true,
    maxLines: 64,
    qualifiers: [
      /^Level (?:Mana|Kai)\s+Short Spell Name$/,
      /^\s*(?<level>\d{1,3})\s+(?<cost>\d{1,3})\s+(?<short>\S+)\s+(?<name>\S.*?)\s*$/
    ]
  },
  {
    /*
     * What each level costs this character — the second half of `exp`, and the
     * only place the realm ever states it. Captured live on Paradigm from two
     * characters (2026-09-01 and 2026-09-03, `~/.config/mudengine/logs`), as
     * framed:
     *
     *     The following is a table of experience for your character:
     *
     *     Level   Experience
     *     -----   ----------
     *        2     7400
     *        3     14800
     *       ...
     *       11     934048
     *
     * Ten rows, from **one level below** this character's to eight above, so
     * the listing is a moving window rather than the whole table: a level-5
     * character's begins at 4. The rows accumulate as it moves, which is why
     * `withRealmExperience` merges rather than replaces.
     *
     * The blank line and the rule of dashes match no qualifier and are dropped;
     * the status line terminates it, as it does every batch. `maxLines` is 24
     * against the fifteen this realm sends — a realm printing a longer window
     * is read rather than truncated, and the cap is only the backstop.
     *
     * MajorMUD Plus on The Major BBS v10 prints `Your character:` and two
     * blank lines (Soul's wire, 2026-12-04, OCI
     * `2026-12-04_03-06-18_soul.mudcap.jsonl`). Unread, a character with the
     * next level paid for had no row above it, so `Exp. needed` stayed blank.
     */
    type: 'user-experience-table',
    header: /^The following is a table of experience for [Yy]our character:$/,
    shape: 'array',
    /*
     * `Level   Experience` is title case and multi-word — what
     * `looksLikeRoomName` accepts — so `room-name` is refused while this
     * listing is open, exactly as it is inside the spellbook and the columnar
     * `who`. Without it the column header begins a phantom room draft in the
     * middle of the table.
     */
    tailsLookLikeRooms: true,
    maxLines: 24,
    qualifiers: [/^Level\s+Experience$/, /^\s*(?<level>\d{1,3})\s+(?<experience>\d+)\s*$/]
  },
  {
    /*
     * `abil` — every ability this character has, summed per source. Captured
     * from this client's own recorded session (2026-09-07, orohost), framed:
     *
     *     abil
     *     Race
     *     ImmuPoison(21)             100
     *     DR(7)                      10
     *
     *     Class
     *     Bash(31)                   0
     *
     *     Worn Items
     *     AC(2)                      510
     *     Stealth(27)                -17
     *
     *     Spell effects
     *     NotEvil(111)               10
     *
     *     GrantedAbilities
     *     GoodQuest(126)             4
     *
     * `AbilitiesCommand.cs` prints the five containers in that fixed order and
     * prints each heading unconditionally, so the block's shape does not
     * depend on what the character happens to have — which is what lets a
     * reader tell a complete listing from a truncated one, and it is the only
     * command on any of the three realms that states a **quest counter**.
     *
     * **The header is one bare title-cased word**, which is exactly what a
     * room name looks like — so this rule is `tailsLookLikeRooms` like the
     * spellbook and the experience table, and `Classifier` additionally
     * refuses a room on the line that *opens* one of those listings. Without
     * the second half, `abil` walked the client into a room called `Race` and
     * read the whole listing as its description.
     *
     * `maxLines` is a **backstop and not a modelled quantity**, and the only
     * measurement behind it is the live one: a level-10 character's listing is
     * 39 lines — 28 rows, 5 headings, 5 blanks and the prompt. The structural
     * ceiling is far above any cap worth having (the server defines 422
     * ability types and there are five containers), so a number that could not
     * be reached would be one a missed terminator could spend on swallowing
     * the session — and this rule refuses room names while it is open, so a
     * runaway batch costs the client its position. 512 is chosen to sit an
     * order of magnitude above the measured listing and far below the
     * ceiling. A listing cut short is still read for the rows it carries and
     * marked incomplete (`readAbilityListing`); what a short listing loses is
     * only the right to read an *absent* id as zero.
     *
     * OmniverseBBS (MajorMUD) prints `-- Abilities by Source Layer --` above
     * `Race`, writes `Spell Effects` and `Granted Abilities`, and lists Worn
     * Items item by item under `  oaken staff:` lines, which nothing reads
     * (Yang, OCI `2026-12-24_16-08-59_yang`).
     */
    type: 'user-abilities',
    header: /^Race$/,
    shape: 'array',
    tailsLookLikeRooms: true,
    maxLines: 512,
    qualifiers: [
      /^(?<source>Class|Worn Items|Spell [Ee]ffects|Granted ?Abilities)$/,
      /*
       * The id is the **last** parenthesised number on the line, so the name is
       * read greedily. That is a defensive read rather than a captured shape,
       * and the distinction is worth stating because it is easy to justify
       * from the wrong table: `src/shared/abilities.ts` calls id 17
       * `Damage(-MR)`, which looks exactly like a name with a bracket in it —
       * but that table decodes the *database's* `Abil-n` columns and its own
       * header calls its provenance the weakest in this codebase. What `abil`
       * prints is a **C# field name**: `AbilityInitializer` builds every
       * `AbilityType` from `field.Name` by reflection over `GMUDAbilities`, so
       * id 17 comes out as `DamageWithMR`, and no name the command can print
       * contains a bracket at all. All 25 names in the 2026-09-07 capture are
       * field names exactly. The greedy read costs nothing and holds if a
       * derivative ever names one differently; the claim that one does is what
       * would have been the guess.
       *
       * The name itself is captured and **not read** by the tracker, which
       * takes the id and the sum: it is the server's own word for the id, and
       * keeping it is what makes a row legible in the Stream card and in a
       * failing test — and what would let a disagreement with the shipped
       * table be seen rather than inferred.
       */
      ABILITY_ROW
    ]
  },
  {
    /*
     * `abil <id>` on OmniverseBBS: the total, then its share by source, `Race`,
     * `Class`, `Worn Items`, `Spell Effects` and `Granted` (Yang, OCI
     * `2026-12-24_17-20-08_yang`, 19:36:18 UTC):
     *
     *     GoodQuest (126)    Total: 13
     *       Race:           0
     *       …
     *       Spell Effects:  0
     *       Granted:        13
     *
     * Only the spells' share is read beside the total (`abilityTotalStated`).
     */
    type: 'user-ability-total',
    header: /^(?<name>\S(?:.*\S)?)\s*\(\s*(?<id>\d+)\)\s+Total:\s+(?<value>-?\d+)\s*$/,
    shape: 'object',
    maxLines: 8,
    last: /^\s*Granted:\s+-?\d+\s*$/,
    qualifiers: [
      /\(\s*\d+\)\s+Total:\s+(?<value>-?\d+)\s*$/,
      /^\s*Spell Effects:\s+(?<spells>-?\d+)\s*$/
    ]
  },
  {
    /*
     * `stat all` — `Player.ShowStatAll`, wire-verbatim on `orohost` (probe,
     * 2026-09-05; Vaelor, 2026-09-11) and Paradigm (Festus, four sheets from
     * 2026-09-06 and the one the user pasted on 2026-09-18):
     *
     *     Name: Festus                                     Illu:           25
     *     HP Regen:   6/18       AC vs Evil:  68           Cold Resist:     0
     *     MA Regen:   3/3        Shadow:       0           Water Resist:    0
     *     …
     *                            vs Good:     58           Dodge:          13
     *     …
     *     Attacks:
     *     Type        Swings   Accy   Min   Max   QnD(Total)   Avg/Rnd(+xtra)
     *     Attack       3.584    105     8    25     0(3)            65(67)
     *     Bash         1.792    105    22    82                     93(94)
     *
     *     Spells:
     *     Short Name   Casts   Diff   Min   Max                Avg/Rnd
     *     mace             1    100     1     3                      2
     *
     * The header is not `st`'s (`Lives/CP:`), and a sheet glued behind a
     * prompt is found on the tail as every batch is. Only the figures
     * something reads are qualified (`src/shared/stated.ts`): both
     * regeneration lines with `AC vs Evil`, `vs Good` and `Dodge:`, `Prev:`,
     * the two headings and each attack's row (`STATED_ROW_TITLES`), whose
     * `QnD(Total)` and `(+xtra)` columns are optional, as the server blanks
     * them; both figures of `QnD(Total)` and the `(+xtra)` total are read.
     * Each of these lines is on the orohost probe's sheet
     * (`docs/game-behaviour.md`) and Festus's Paradigm sheets alike.
     *
     * Which rows were printed is read apart from their figures, by the title
     * followed by a figure, and the prompt is read as the table's end
     * (`ended`): the server prints a row only for an attack the character has,
     * so a table read to its end says which it lacks. No capture holds a
     * `Backstab` row; its title is in the table because `WriteCombatBeforeDefenses`
     * writes it with the others (`docs/greatermud/player-and-world.md`), and
     * only its printing is read, so a shape that differs in the columns still
     * counts as printed.
     * `maxLines` is a backstop above the longest shape: nine rows, two
     * headings, seven attacks, a blank and a spell table as long as the last
     * fight's casts; the prompt ends it long before.
     */
    type: 'user-stat-all',
    header: /^Name:\s+\S.*?\s+Illu:\s+-?\d+\s*$/,
    shape: 'array',
    maxLines: 40,
    qualifiers: [
      /^HP Regen:\s+(?<healthRegen>-?\d+)\/(?<restingRegen>-?\d+)\s+AC vs Evil:\s+(?<versusEvil>-?\d+)/,
      /^MA Regen:\s+(?<baseManaRegen>-?\d+)\/(?<manaRegen>-?\d+)\s+Shadow:/,
      /^Max Mana:\s+-?\d+\s+Prev:\s+(?<protectionFromEvil>-?\d+)\s+Stone Resist:/,
      /^\s+vs Good:\s+(?<versusGood>-?\d+)(?:\s+Dodge:\s+(?<dodge>-?\d+))?/,
      /^(?<section>Attacks)(?: against <(?<against>.+)>)?:\s*$/,
      new RegExp(
        `^(?<attack>${STATED_ATTACK_TITLES})\\s+(?<swings>\\d+(?:\\.\\d+)?)\\s+(?<accuracy>-?\\d+)\\s+(?<min>-?\\d+)\\s+(?<max>-?\\d+)\\s+(?:(?<quickCrits>-?\\d+)\\((?<crits>-?\\d+)\\)\\s+)?(?<perRound>-?\\d+)(?:\\((?<withExtra>-?\\d+)\\))?\\s*$`
      ),
      new RegExp(`^(?<printed>${STATED_ATTACK_TITLES})\\s+-?\\d`),
      /^(?<section>Spells)(?: against <.+>)?:\s*$/,
      new RegExp(`(?<ended>${STATUS_LINE_START.source})`, STATUS_LINE_START.flags)
    ]
  },
  {
    type: 'player-status',
    header: PLAYER_STATUS_HEADER,
    shape: 'object',
    /*
     * Nine rows of figures and then one line per active buff — the server
     * prints each effect's own onset sentence at the foot of the sheet, and
     * `CharacterTracker` reads that tail as the authoritative listing of what
     * is up. Sixteen cut the tail at seven buffs, and a buff cut off the
     * sheet reads as a buff that ended; the status line terminates the batch
     * long before this cap is reached.
     */
    maxLines: 24,
    qualifiers: [
      /^Name:\s+(?<first>\w+) (?<last>\w*)\s+Lives\/CP:\s+(?<lives>\d+)\/(?<cp>\d+)/,
      /*
       * **The race may be two words.** `Gaunt One` is one of the thirteen the
       * shipped realm data names, and a single-token race did not merely lose
       * the name — the whole qualifier failed, so the *experience* and the
       * *perception* on that row went with it, for every character of that
       * race. Found in this client's own recorded sessions (2026-09-01,
       * Paradigm, a Gaunt One Mystic): the sheet was on screen and three of its
       * fields reached nothing. The gang listing already handles the same
       * hazard and says so; this row did not.
       *
       * Lazy, and anchored on `Exp:` — the race cannot swallow it, because
       * `[\w-]+` does not match the colon. The class stays one token: all
       * fifteen in every realm database on disk are one word, and a pattern
       * widened past its evidence is the guess this file exists to refuse.
       */
      /^Race:\s+(?<race>[\w-]+(?: [\w-]+)*?)\s+Exp:\s+(?<exp>\d+)\s+Perception:\s+(?<perception>-?\d+)/,
      /*
       * Stealth goes below zero: a carried log raft (-125) took Cretin's 88 to
       * `Stealth:       -40` (OCI, 2026-12-13 04:54:56 UTC). Read as digits
       * alone the row failed whole, and class, level and Stealth kept their
       * old figures. `Martial Arts:   -2` and `Armour Class:  -1/1` are in the
       * same logs; the sheet's other gear-changed figures take the sign by
       * analogy, since one unread minus loses every figure on its row.
       */
      /^Class:\s+(?<class>\w+)\s+Level:\s+(?<level>\d+)\s+Stealth:\s+(?<stealth>-?\d+)/,
      /^Hits:\s+(?<hp>\d+)\/(?<hpMax>\d+)\s+Armour Class:\s+(?<ac>-?\d+)\/(?<dr>-?\d+)\s+Thievery:\s+(?<thievery>-?\d+)/,
      /*
       * Which word carries the resource is kept, not just the numbers: `Kai:`
       * against `Mana:` is the sheet saying which listing this character owns
       * (`pow` against `sp`), the same fact the status line's `KAI=`/`MA=`
       * states — and the sheet says it even on a realm whose prompt omits it.
       * The star is `HasManaAdder`, an item or effect raising the maximum
       * (GreaterMUD `Player.cs:3700`, `:7088`; `captures/214`:10), printed on
       * either word; nothing reads it yet, so it is passed over (todo 801).
       */
      /^(?:(?<resourceWord>Mana|Kai):\s+(?:\*\s*)?(?<mana>\d+)\/(?<manaMax>\d+))?\s*(?:Spellcasting:\s+(?<spellcasting>-?\d+)\s+)?Traps:\s+(?<traps>-?\d+)/,
      /^\s*Picklocks:\s+(?<picklocks>-?\d+)/,
      /*
       * The six base stats may carry a star, MajorMUD's mark for one raised by
       * an item or a spell, and may lose the space before it (`Agility:*110`,
       * captures/023, 002, 191); GreaterMUD shows the same bonus in red
       * instead (`StatCommand.cs:43`). Older MajorMUD calls willpower
       * `Wisdom` (captures/004, 023 and seven more).
       */
      /^Strength:\s*\*?\s*(?<strength>\d+)\s+Agility:\s*\*?\s*(?<agility>\d+)\s+Tracking:\s+(?<tracking>-?\d+)/,
      /^Intellect:\s*\*?\s*(?<intellect>\d+)\s+Health:\s*\*?\s*(?<health>\d+)\s+Martial Arts:\s+(?<martialArts>-?\d+)/,
      /^(?:Willpower|Wisdom):\s*\*?\s*(?<willpower>\d+)\s+Charm:\s*\*?\s*(?<charm>\d+)\s+MagicRes:\s+(?<magicRes>-?\d+)/
    ]
  }
];
