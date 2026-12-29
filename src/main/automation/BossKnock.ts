/*
 * Stepping out of a boss's room and back in while a boss loop waits there.
 * The server brings a room's own monster (`Rooms.NPC`) back only when a player
 * walks in or looks in from next door (GreaterMUD `Player.cs` `RegenNPCs` on
 * entering, `Exits.cs` on looking through), never while one stands in the
 * room (the user, 2026-12-28), so a wait in the room past the clock brought
 * nothing. Once the boss's clock is up, the lap steps next door and back every
 * `loop.knockSeconds` until the wait ends. `LoopRunner` composes this, says
 * when the wait begins and ends, and hands it the ends of its walks. See
 * `mudengine-automation` › `parts/loops.md`, *A boss's room is stepped out of*.
 */
import type { NextDoor, RoomId } from '../../shared/world';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';

/** What asking for one walk of a knock came to. */
export type KnockWalk =
  { kind: 'walking' } | { kind: 'planning' } | { kind: 'refused'; why: string };

/** What a knock needs of the lap that composes it. */
export interface KnockPort {
  now(): number;
  /** Where the character stands, or null while the client cannot place it. */
  here(): RoomId | null;
  /** Whether anything holds the character where it stands, which a knock waits out. */
  held(): boolean;
  /** One walk to `room`, the lap's own leg. */
  walkTo(room: RoomId, name: string): KnockWalk;
  notice(message: string): void;
}

/** What the end of a knock's walk leaves: still knocking, or back in the boss's room. */
export type KnockEnded = 'knocking' | 'in';

interface Knocking {
  camp: RoomId;
  campName: string;
  out: NextDoor;
  /** The earliest the next step out may go: the boss's clock, then each interval. */
  next: number;
  /** A step out has been said this visit. */
  said: boolean;
}

export class BossKnock {
  private knocking: Knocking | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** A walk of the knock is under way, so its end is the knock's and no arrival. */
  private walk = false;

  constructor(private readonly port: KnockPort) {}

  /** Whether the walk under way is the knock's. */
  get walking(): boolean {
    return this.walk;
  }

  /**
   * The lap stands in `camp`, a boss's room, waiting for the boss due at
   * `due`, with `out` the room next door; null where there is none, which is
   * said, since the lap then stands and the boss may not come back.
   */
  begin(camp: RoomId, campName: string, out: NextDoor | null, due: number): void {
    this.forget();
    if (out === null) {
      this.port.notice(t('automation.loops.knockNone', { room: campName }));
      return;
    }
    this.knocking = { camp, campName, out, next: due, said: false };
    this.timer = setInterval(() => this.tick(), tuning().loop.knockSeconds * 1000);
    this.timer.unref?.();
  }

  /** Whether `here` is the room next door a knock steps out to. */
  away(here: RoomId | null): boolean {
    return this.knocking !== null && here === this.knocking.out.id;
  }

  /**
   * Walk now if a walk is owed: back into the boss's room from next door, or
   * out next door once the clock is up and the last step out is
   * `loop.knockSeconds` old. From any other room the knock is over.
   */
  tick(): void {
    const knock = this.knocking;
    if (knock === null || this.walk || this.port.held()) return;
    const here = this.port.here();
    if (here === null) return;
    const now = this.port.now();
    const back = here === knock.out.id;
    if (!back && here !== knock.camp) {
      // A run or a retreat took the character elsewhere: no knock of this visit's.
      this.forget();
      return;
    }
    if (!back && now < knock.next) return;
    const walk = back
      ? this.port.walkTo(knock.camp, knock.campName)
      : this.port.walkTo(knock.out.id, knock.out.name);
    // A leg still being planned is asked for again at the next tick.
    if (walk.kind === 'planning') return;
    if (walk.kind === 'refused') return this.refused(walk.why);
    this.walk = true;
    if (back) return;
    knock.next = now + tuning().loop.knockSeconds * 1000;
    if (knock.said) return;
    knock.said = true;
    this.port.notice(t('automation.loops.knocking', { room: knock.campName, out: knock.out.name }));
  }

  /**
   * The knock's walk ended. Out next door, straight back in, which is the
   * look. A walk that failed while something holds the lap (`holding`: a
   * fight met next door) leaves the knock for the next tick; any other
   * failure ends it, said.
   */
  ended(ok: boolean, why: string, holding: boolean): KnockEnded {
    this.walk = false;
    if (!ok) {
      if (!holding) this.refused(why);
      return 'knocking';
    }
    if (!this.away(this.port.here())) return 'in';
    this.tick();
    return 'knocking';
  }

  /** Something else took the walker (a lost link, an errand, a run): the next tick walks again. */
  interrupted(): void {
    this.walk = false;
  }

  /** The visit is over: no knock, no timer. */
  forget(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.knocking = null;
    this.walk = false;
  }

  private refused(why: string): void {
    const room = this.knocking?.campName;
    this.forget();
    if (room !== undefined) this.port.notice(t('automation.loops.knockRefused', { room, why }));
  }
}
