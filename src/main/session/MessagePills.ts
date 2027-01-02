/**
 * The messages one character's console shows as a pill while they are true
 * (`shared/pills.ts`): one a topic, most urgent first. Each is asked whether
 * it is over on every state the character publishes, and one that is settling
 * or has a deadline goes by the clock, since an idle character publishes
 * nothing. The notice itself is recorded by the host, pill or not.
 */
import type { CharacterState } from '../../shared/character';
import { byUrgency, type Brief, type Pill, type PillTopic } from '../../shared/pills';
import { SaidLately } from '../../shared/saidLately';
import { tuning } from '../app/tuning';

interface Shown {
  readonly pill: Pill;
  readonly end: Brief['end'];
  /** When it goes if nothing makes it true again, or null while it is up. */
  settlesAt: number | null;
}

/** The message with its figures taken out: the same thing said with new numbers. */
const shapeOf = (message: string): string => message.replace(/\d[\d.,]*/g, '#');

export class MessagePills {
  private readonly shown = new Map<PillTopic, Shown>();
  private readonly lately = new SaidLately(() => tuning().pills.repeatMs);
  private timer: NodeJS.Timeout | null = null;
  private lastId = 0;
  private published: readonly Pill[] = [];

  constructor(
    private readonly changed: (pills: readonly Pill[]) => void,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** What a window attaching now is handed. */
  get current(): readonly Pill[] {
    return this.published;
  }

  show(message: string, brief: Brief): void {
    const at = this.now();
    const opens = !this.lately.again(shapeOf(message), at);
    this.lastId += 1;
    this.shown.set(brief.topic, {
      pill: {
        id: this.lastId,
        topic: brief.topic,
        look: brief.look,
        text: brief.text,
        full: message,
        opens,
        until: brief.lastsMs === undefined ? null : at + brief.lastsMs
      },
      end: brief.end,
      settlesAt: null
    });
    this.publish();
  }

  /** The character as it stands: whatever is no longer true goes. */
  observe(state: CharacterState): void {
    if (this.shown.size === 0) return;
    const at = this.now();
    for (const [topic, entry] of this.shown) {
      const end = entry.end(state);
      switch (end) {
        case 'up':
          entry.settlesAt = null;
          break;
        case 'settling':
          entry.settlesAt ??= at + tuning().pills.settleMs;
          break;
        case 'over':
          this.shown.delete(topic);
          break;
        default: {
          const unreachable: never = end;
          return unreachable;
        }
      }
    }
    this.publish();
  }

  /** The connection went: everything but what is said about the connection goes with it. */
  disconnected(): void {
    for (const topic of this.shown.keys()) if (topic !== 'link') this.shown.delete(topic);
    this.publish();
  }

  /** Nothing is dialled any more: what was said about the connection goes. */
  givenUp(): void {
    this.shown.delete('link');
    this.publish();
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.shown.clear();
  }

  private publish(): void {
    const at = this.now();
    for (const [topic, entry] of this.shown) if (goesAt(entry) <= at) this.shown.delete(topic);
    this.arm(at);
    const next = [...this.shown.values()]
      .map((entry) => entry.pill)
      .sort((a, b) => byUrgency(a, b) || b.id - a.id);
    const same =
      next.length === this.published.length &&
      next.every((pill, index) => pill === this.published[index]);
    if (same) return;
    this.published = next;
    this.changed(next);
  }

  private arm(at: number): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const next = Math.min(...[...this.shown.values()].map(goesAt));
    if (!Number.isFinite(next)) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.publish();
    }, next - at);
  }
}

/** When an entry goes by the clock, or never. */
const goesAt = ({ pill, settlesAt }: Shown): number =>
  Math.min(pill.until ?? Infinity, settlesAt ?? Infinity);
