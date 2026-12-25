/**
 * A leader waiting for its party (todo 831): the members who said `@wait`, the
 * ones under `party.waitBelow`, and under `party.manageParty` the ones under
 * this character's own rest floors until they are back over its resume line,
 * one stop of the lap for all of them, and one clock that gives the wait up
 * after `party.waitMinutes` (MegaMUD's *If Leading Wait No Longer Than*).
 * `Travel` owns the stop and the walk on; this owns why the lap waits and for
 * how long. See `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import {
  joinedMembers,
  membersBelow,
  standingHere,
  type CharacterState
} from '../../shared/character';
import { membersStill, resumeAtHealth, resumeAtMana, type HealthConfig } from '../../shared/config';
import type { PaceReason, PartyWaiting } from '../../shared/partyHold';
import type { SaidWaitReason } from '../../shared/remotes';
import { keepsMoving } from '../../shared/stillness';
import type { LoopProgress } from '../../shared/loops';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { Block } from '../../shared/blocks';
import type { PartyHoldFacts } from './PartyHoldReport';

/** A wait that comes and goes with a member's bar, not with what it said. */
const BAR_REASONS = ['hurt', 'low'] as const satisfies readonly PaceReason[];

/**
 * A wait re-read from every state. `away` is bounded by
 * `party.reinviteMinutes` (`PartyRejoin`), not by `waitMinutes`.
 */
const TRACKED_REASONS = [...BAR_REASONS, 'away'] as const satisfies readonly PaceReason[];

/** The leader's own floors, when it holds the party to them (`party.manageParty`). */
export interface ManagedFloors {
  health: HealthConfig;
  marginWhenUncapped: number;
}

export interface PartyWaitMoves {
  /** Stop the running lap or the asked route, or hold a trip's walk, saying `why`; false where none was. */
  pauseMoving(why: string): boolean;
  /** Whether what was stopped is still stopped, so walking on has something to resume. */
  stopped(): boolean;
  /** Walk on again, said out loud where it cannot; `walked` the steps a walk back made. */
  resume(who: string, walked?: number | null): void;
  /** A person took over from the wait: what it stopped stays stopped, for `why` where they went elsewhere. */
  release(why: string | null): void;
  notice: NoticeSink;
  /** Whether a route somebody asked for is walking: a person chose to go. */
  walkingAsked(): boolean;
  /** Members away the player stopped waiting for, who are owed no invite after it (`PartyRejoin.release`). */
  letGo(who: readonly string[]): void;
  /** `party.waitMinutes`, read when a wait begins; 0 waits for ever. */
  waitMinutes(): number;
  /** A member the stopped party waits on dropped out of it behind a step already sent. */
  leftBehind(who: string): void;
  /** What is held now, after every change (`PartyHoldReport`). */
  report(facts: PartyHoldFacts): void;
  /** Whether they were taken out of the party for good (`RemovedMembers`): never waited for. */
  removed(who: string): boolean;
  /** Whether a member away hung up, rather than being left behind (`PartyRejoin.hungUp`). */
  hungUp(who: string): boolean;
}

export class PartyWait {
  /** Who the party waits for, by reason and lower-cased name, as each spelled it. */
  private readonly waiting = new Map<string, string>();
  /** Whether the lap's current stop is this wait's own: only that is walked on from. */
  private paused = false;
  /** Tracked members a wait gave up on, until they are over the line or gone (`giveUp`). */
  private readonly givenUp = new Set<string>();
  /** The members' vitals held under `manageParty`, as `membersStill` keys them. */
  private still: ReadonlyMap<string, string> = new Map();
  /** What each member's last `@wait` or `@held` said, by lower-cased name: read only while it is waited on. */
  private readonly words = new Map<string, SaidWaitReason | null>();
  /** The lines the bars were last read against: where each bar's wait ends. */
  private lines: { waitBelow: number; managed: ManagedFloors | null } = {
    waitBelow: 0,
    managed: null
  };
  /** The members away at the last state, waited for or given up on. */
  private away: readonly string[] = [];
  private clock: { timer: NodeJS.Timeout; at: number; ms: number } | null = null;

  constructor(private readonly moves: PartyWaitMoves) {}

  /** Whether the lap or route is stopped for the party. */
  get holding(): boolean {
    return this.paused;
  }

  /**
   * Whether the stop holds for members away alone (`away`): nobody here
   * asked to wait, is hurt, resting or invited, so stepping off drops nobody.
   */
  get holdingOnlyForAway(): boolean {
    return this.paused && this.waiting.size > 0 && [...this.waiting.keys()].every(isAway);
  }

  /**
   * The members the stopped party waits on by their own word (`asked`: an
   * `@wait`, an `@held`, an aimed hold) who stand in this room: a step off
   * drops one who cannot follow (`LeaveHarm`). A member only hurt or low can.
   */
  waitedForHere(state: Pick<CharacterState, 'room'>): string[] {
    if (!this.paused) return [];
    const here = standingHere(state);
    const names = [...this.waiting].filter(([key]) => key.startsWith('asked:')).map(([, n]) => n);
    return [...new Set(names)].filter((name) => here.has(name.toLowerCase()));
  }

  /** Whether the party waits on `who` for `why` now. */
  waitsFor(who: string, why: PaceReason): boolean {
    return this.waiting.has(`${why}:${who.toLowerCase()}`);
  }

  /**
   * Whether the lap or route is stopped with a member's bar (`hurt`, `low`)
   * among the reasons: the party list is asked for while it is
   * (`ParWhileWaiting`).
   */
  get holdingForABar(): boolean {
    return this.paused && [...this.waiting.keys()].some((key) => isBarReason(reasonOf(key)));
  }

  /**
   * Leading, the members here under `waitBelow`, and under `managed` the ones
   * this character's own floors hold for, re-read from every state (MegaMUD's
   * *Wait For Party Members*): a member under the line is a reason to wait, as
   * its `@wait` is, and a lap started while one is still under it stops for it.
   * So is each member `away` after a hangup, until a party list prints them.
   */
  onCharacter(
    state: CharacterState,
    waitBelow: number,
    managed: ManagedFloors | null,
    away: readonly string[]
  ): void {
    // A route has no publish of its own here, so walking one on by hand is read off the state.
    if (this.paused && !this.moves.stopped()) {
      if (this.moves.walkingAsked()) this.played(t('session.loop.stoppedForRoute'));
      else this.walkedOn();
    }
    const leading = state.party.following === null;
    this.lines = { waitBelow, managed };
    this.away = leading ? [...away] : [];
    const behind = leading ? membersBehind(state) : NOBODY;
    // Nobody's bar is waited for in a room on a timer (`keepsMoving`), and a wait brought in ends.
    const bars = leading && !keepsMoving(state);
    this.still =
      bars && managed !== null
        ? membersStill(state, managed.health, this.still, managed.marginWhenUncapped)
        : new Map();
    const low = [...new Set(this.still.values())];
    this.track('hurt', bars ? membersBelow(state, waitBelow) : [], behind);
    this.track('low', low, behind);
    this.track('away', this.away, NOBODY);
    this.report();
  }

  /**
   * The party's own lines: a member invited back is waited for until they
   * join, and one who stops following is `leftParty`. An uninvite
   * (`has been removed from your followers`) is the player's own choice.
   */
  onBlock(block: Block): void {
    const who = block.groups['player'];
    if (who === undefined) return;
    if (block.type === 'party-joined' && this.waiting.has(`invited:${who.toLowerCase()}`))
      this.pace(who, true, 'invited');
    else if (block.type === 'party-left' && block.groups['removed'] === undefined)
      this.leftParty(who);
  }

  /**
   * `who` is out of the party. Asked to wait while the party is stopped for
   * them, they were left behind: GreaterMUD drops a held member as the leader
   * steps off, and the `@wait` lands before or after the drop.
   */
  leftParty(who: string): void {
    if (this.paused && this.waiting.has(`asked:${who.toLowerCase()}`)) this.moves.leftBehind(who);
  }

  /**
   * The members under one tracked reason now: a wait for each, an end for each
   * no longer under it. A member given up on stays so while `behind`: their
   * bar is only read while they stand here, and a room behind is not recovered
   * (Rayzor, 2026-12-01: Yang arrived a moment after each step, the give-up
   * was forgotten, and the lap stopped again in every room).
   */
  private track(
    why: (typeof TRACKED_REASONS)[number],
    names: readonly string[],
    behind: ReadonlySet<string>
  ): void {
    const now = new Set(names.map((name) => `${why}:${name.toLowerCase()}`));
    for (const [key, name] of [...this.waiting]) {
      if (key.startsWith(`${why}:`) && !now.has(key)) this.pace(name, true, why);
    }
    for (const key of [...this.givenUp]) {
      if (key.startsWith(`${why}:`) && !now.has(key) && !behind.has(nameOf(key)))
        this.givenUp.delete(key);
    }
    for (const name of names) {
      if (this.moves.removed(name)) continue;
      if (!this.givenUp.has(`${why}:${name.toLowerCase()}`)) this.pace(name, false, why);
    }
  }

  /**
   * A member asked to wait or said it is ready, or its health did
   * (`PaceReason`); `said` is the stop's reason where the client saw the
   * cause itself (`AimedHold`), and `word` what their own `@wait` named.
   */
  pace(
    who: string,
    ready: boolean,
    why: PaceReason,
    said = pausedSentence(why, who),
    word: SaidWaitReason | null = null
  ): void {
    // Their client can still say `@wait` before the server answers the `uninvite`.
    if (!ready && this.moves.removed(who)) {
      this.moves.notice(t('session.partyRemoval.notWaited', { who }), 'party-removal');
      return;
    }
    if (!ready && why === 'asked') this.words.set(who.toLowerCase(), word);
    this.settle(who, ready, why, said);
    this.report();
  }

  private settle(who: string, ready: boolean, why: PaceReason, said: string): void {
    const key = `${why}:${who.toLowerCase()}`;
    if (!ready) {
      const fresh = !this.waiting.has(key);
      this.waiting.set(key, who);
      // A word or a join added to a stop already held is said; a bar crossing back and forth is not.
      if (this.paused) {
        if (fresh && !isBarReason(why)) this.moves.notice(said, 'party-wait');
        // A stop held only for `away` has no clock yet, or one spent: this reason starts it.
        if (why !== 'away' && this.clock === null) this.arm();
        return;
      }
      // Already away with nothing under way, and the player now walks a route of their own: they chose to go.
      if (why === 'away' && !fresh && this.moves.walkingAsked()) {
        this.letGo([key]);
        return;
      }
      if (!this.moves.pauseMoving(said)) {
        /*
         * Nothing was moving, so a member's word stopped nothing and is not
         * kept: only its `@ok` would ever take it out. Cretin's `@wait` after
         * a death (Festus, 2026-11-20) was still kept a day later, and Grogu's
         * `@ok` left the route stopped behind it. A bar or a hangup is read again
         * from every state, so it is kept for a lap started later.
         */
        if (!isTracked(why)) this.waiting.delete(key);
        return;
      }
      this.paused = true;
      if (why !== 'away') this.arm();
      return;
    }
    const waited = this.waiting.delete(key);
    if (!this.paused || !this.moves.stopped()) return;
    if (this.waiting.size > 0) {
      // Said once a reason goes, for a word, a join or a member back; a bar crossing is not.
      if (waited && !isBarReason(why))
        this.moves.notice(
          t('session.loop.partyStillWaits', { who: this.waitedFor().join(', ') }),
          'party-wait'
        );
      return;
    }
    this.end();
    this.moves.resume(who);
  }

  /** Everyone the party waits for now, each named once. */
  private waitedFor(): string[] {
    return [...new Set(this.waiting.values())];
  }

  /**
   * The lap published: a lap no longer stopped has ended the wait, however it
   * did. Walked on by hand while the wait held it, the player chose to go:
   * the members hurt then are not waited for again until they recover.
   */
  noteLap(progress: LoopProgress): void {
    if (progress.status !== 'stopped') this.walkedOn();
  }

  /**
   * What was stopped moves again, however: the hurt are given up on. A member
   * away after a hangup is not: anything but the player's own Play (`played`)
   * starting the lap again is stopped again at the next state (Rayzor,
   * 2026-10-29: the lap walked on at 3am with Brakkle owed).
   */
  private walkedOn(): void {
    if (this.paused) {
      this.moves.release(null);
      this.giveUpOnTracked(isAway);
    }
    this.end();
  }

  /**
   * Before the player's Play: what to call once it went. Only a wait that held
   * the stop is walked on from, read now because the lap's publish ends the
   * stop (`walkedOn`) before Play returns; a member hurt under a stop the
   * player made is still waited for.
   */
  beforePlay(): () => void {
    const held = this.paused;
    return () => {
      if (held) this.played();
    };
  }

  /** The player's Walk On Without the Party, under a trip the wait holds: given up as Play gives it up. */
  walkOn(): void {
    if (this.paused) this.played();
  }

  /** The player walked on, by Play or a route of their own: every member waited for now is given up on. */
  private played(why: string | null = null): void {
    if (this.paused) this.moves.release(why);
    this.giveUpOnTracked();
    this.end();
  }

  /**
   * A person's Stop (the user, 2026-11-10: Rayzor stopped, ran off by hand,
   * and the run was stopped and walked back for Brakkle): the stop is over,
   * and a member away is waited for only while a lap or route is under way,
   * so each is let go, and a notice says so. They are not invited back either
   * (the user, 2026-12-18). A member hurt is still waited for after Play.
   */
  stopByPerson(why: string): void {
    if (this.paused) this.moves.release(why);
    this.letGo([...this.waiting.keys()].filter(isAway));
    this.end();
  }

  /**
   * The player took `who` out of the party for good (`PartyRemoval`): nothing
   * they were waited on for holds the stop. With nobody else waited on, it
   * walks on, `walked` the steps a walk back for them had made.
   */
  forgo(who: string, walked: number | null): void {
    const name = who.toLowerCase();
    const before = this.waiting.size;
    for (const key of [...this.waiting.keys()]) if (nameOf(key) === name) this.waiting.delete(key);
    this.away = this.away.filter((gone) => gone.toLowerCase() !== name);
    if (
      this.waiting.size === before ||
      this.waiting.size > 0 ||
      !this.paused ||
      !this.moves.stopped()
    ) {
      this.report();
      return;
    }
    this.end();
    this.moves.resume(who, walked);
  }

  /** The members away under `keys` are no longer waited for, in one notice, until they are back or owed again. */
  private letGo(keys: readonly string[]): void {
    const who = keys.flatMap((key) => this.waiting.get(key) ?? []);
    this.giveUpOnTracked((key) => !keys.includes(key));
    if (who.length === 0) return;
    this.moves.notice(t('session.loop.partyWaitLetGo', { who: who.join(', ') }), 'party-wait');
    this.moves.letGo(who);
  }

  /**
   * The stop is no longer this wait's to end (a death stopped the lap too).
   * A member's word or a join was a claim on that stop and goes with it, or
   * one whose `@ok` never comes would hold every later wait.
   */
  end(): void {
    this.paused = false;
    for (const key of [...this.waiting.keys()])
      if (!isTracked(reasonOf(key))) this.waiting.delete(key);
    if (this.clock !== null) clearTimeout(this.clock.timer);
    this.clock = null;
    this.report();
  }

  /** On connect, and when the session ends: a wait from a session that ended holds nothing. */
  forget(): void {
    this.waiting.clear();
    this.givenUp.clear();
    this.words.clear();
    this.away = [];
    this.still = new Map();
    this.end();
  }

  /** The tracked members waited for now, but those `kept`, are not waited for again until they recover or are back. */
  private giveUpOnTracked(kept: (key: string) => boolean = () => false): void {
    for (const key of [...this.waiting.keys()]) {
      if (kept(key) || !isTracked(reasonOf(key))) continue;
      this.givenUp.add(key);
      this.waiting.delete(key);
    }
  }

  private arm(): void {
    const minutes = this.moves.waitMinutes();
    if (minutes <= 0) return;
    const ms = minutes * 60_000;
    const timer = setTimeout(() => this.giveUp(minutes), ms);
    timer.unref?.();
    this.clock = { timer, at: Date.now(), ms };
  }

  /** Hands what is held now to the window's report. */
  private report(): void {
    const clock = this.clock;
    this.moves.report({
      paused: this.paused,
      limit: clock === null ? null : { at: clock.at, ms: clock.ms },
      waiting: [...this.waiting].map(([key, who]) => {
        const why = reasonOf(key);
        const said = why === 'asked' ? (this.words.get(nameOf(key)) ?? null) : null;
        const hungUp = why === 'away' && this.moves.hungUp(who);
        return { who, why, said, hungUp, until: this.endsAt(why, nameOf(key)) };
      }),
      away: this.away
    });
  }

  /** The share of each pool that ends a wait on a bar; null for a pool that is not waited on. */
  private endsAt(why: PaceReason, name: string): PartyWaiting['until'] {
    const { waitBelow, managed } = this.lines;
    if (why === 'hurt') return { hp: waitBelow, mana: null };
    if (why !== 'low' || managed === null) return { hp: null, mana: null };
    const { health, marginWhenUncapped } = managed;
    return {
      hp: this.still.has(`health:${name}`) ? resumeAtHealth(health, marginWhenUncapped) : null,
      mana: this.still.has(`mana:${name}`) ? resumeAtMana(health, marginWhenUncapped) : null
    };
  }

  /**
   * The wait ran past its limit: walk on, and say for whom it gave up. A
   * member who asked to wait and was then left behind is given up whole,
   * `away` with it (the user, 2026-11-05: Rayzor stood 24 hours for Brakkle);
   * `PartyRejoin` still invites them back whenever they are seen. A member
   * `away` after a hangup alone is still waited for, on its own clock, and
   * the notice says so.
   */
  private giveUp(minutes: number): void {
    this.clock = null;
    if (!this.paused) return;
    const who = [...new Set([...this.waiting].filter(([key]) => !isAway(key)).map(([, n]) => n))];
    const gone = new Set(who.map((name) => name.toLowerCase()));
    const kept = (key: string): boolean => isAway(key) && !gone.has(nameOf(key));
    this.giveUpOnTracked(kept);
    for (const key of [...this.waiting.keys()]) if (!kept(key)) this.waiting.delete(key);
    const still = this.waitedFor();
    if (who.length > 0)
      this.moves.notice(
        still.length > 0
          ? t('session.loop.partyWaitGaveUpStillAway', {
              minutes,
              who: who.join(', '),
              away: still.join(', ')
            })
          : t('session.loop.partyWaitGaveUp', { minutes, who: who.join(', ') }),
        'party-wait'
      );
    this.paused = still.length > 0;
    this.report();
    if (this.paused) return;
    if (this.moves.stopped()) this.moves.resume(who[0] ?? '');
  }
}

const NOBODY: ReadonlySet<string> = new Set();

/** The joined members not standing in this room, lower-cased. */
function membersBehind(state: CharacterState): ReadonlySet<string> {
  const here = standingHere(state);
  const names = joinedMembers(state).map((member) => member.name.toLowerCase());
  return new Set(names.filter((name) => !here.has(name)));
}

/** A wait for a member a hangup took out, which only the player's Play or `PartyRejoin` ends. */
function isAway(key: string): boolean {
  return key.startsWith('away:');
}

/** The lower-cased name a wait's key is kept under, after its reason. */
function nameOf(key: string): string {
  return key.slice(key.indexOf(':') + 1);
}

/** The reason a wait's key is kept under, before the name. */
function reasonOf(key: string): PaceReason {
  return key.slice(0, key.indexOf(':')) as PaceReason;
}

function isTracked(why: PaceReason): why is (typeof TRACKED_REASONS)[number] {
  return (TRACKED_REASONS as readonly PaceReason[]).includes(why);
}

function isBarReason(why: PaceReason): why is (typeof BAR_REASONS)[number] {
  return (BAR_REASONS as readonly PaceReason[]).includes(why);
}

/** What the lap says on stopping for a member, by why. */
function pausedSentence(why: PaceReason, who: string): string {
  switch (why) {
    case 'asked':
      return t('session.loop.pausedForRemote', { who });
    case 'hurt':
      return t('session.loop.pausedForHealth', { who });
    case 'low':
      return t('session.loop.pausedForRest', { who });
    case 'invited':
      return t('session.loop.pausedForJoin', { who });
    case 'away':
      return t('session.loop.pausedForRejoin', { who });
    default: {
      const unreachable: never = why;
      return unreachable;
    }
  }
}
