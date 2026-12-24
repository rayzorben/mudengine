/**
 * When the realm has finished answering a portal's command: the first prompt
 * after its echo that is not an earlier command's. That prompt is often not a
 * bare one, because the echo of what was sent behind the portal is printed on
 * it, or straight after the portal's own echo. See `mudengine-wire` ›
 * `parts/room.md` › *The prompt that answers a portal is often not a bare one*.
 */
import type { Block, BlockType } from '../../shared/blocks';
import { asEchoed } from '../../shared/commands';
import { echoedCommand } from './echo';

/**
 * What the realm answered: `silent`, nothing but echoes before the prompt;
 * `spoken`, a line of some kind; `refused`, a sentence that only a `sys go`
 * that moved nobody is answered with.
 */
export type PortalOutcome = 'silent' | 'spoken' | 'refused';

/** A portal's command the realm has finished with. */
export interface PortalAnswered {
  /** The command as its echo spells it (`asEchoed`). */
  command: string;
  outcome: PortalOutcome;
}

const REFUSED: ReadonlySet<BlockType> = new Set<BlockType>(['sys-refused', 'autocombat-refused']);

interface Watch {
  command: string;
  /** Commands echoed before it since the last prompt, each still owed a prompt. */
  ahead: number;
  /** Whether a later command was echoed straight after it, with no prompt between. */
  followed: boolean;
  /** Whether a line other than an echo came since its echo. */
  spoken: boolean;
  /** Whether its prompt came with text on it, which the next block says the kind of. */
  glued: boolean;
}

export class PortalAnswer {
  private watch: Watch | null = null;
  /** Commands echoed since the last prompt. */
  private echoed = 0;

  /** One block. `isPortal` says whether an echoed command is a portal's still owed its room. */
  heard(
    block: Pick<Block, 'type' | 'text'>,
    isPortal: (command: string) => boolean
  ): PortalAnswered | null {
    if (block.type === 'status-line') return this.prompt(echoedCommand(block.text), isPortal);
    const text = asEchoed(block.text);
    if (block.type === 'command-echo') return this.echo(text, isPortal);
    if (this.watch === null || text.length === 0) return null;
    // A busy MajorBBS echoes a command again as it runs it, and what follows is its answer.
    if (text === this.watch.command) {
      this.watch = watching(text, 0);
      return null;
    }
    return this.sentence(this.watch, block.type);
  }

  forget(): void {
    this.watch = null;
    this.echoed = 0;
  }

  private prompt(
    tail: string | null,
    isPortal: (command: string) => boolean
  ): PortalAnswered | null {
    this.echoed = 0;
    const watch = this.watch;
    let done: PortalAnswered | null = null;
    if (watch !== null && watch.ahead > 0) {
      watch.ahead -= 1;
      watch.spoken = false;
    } else if (watch !== null && tail === null) {
      done = this.finish(watch);
    } else if (watch !== null) {
      watch.glued = true;
    }
    const command = tail === null ? null : asEchoed(tail);
    if (this.watch === null && command !== null && isPortal(command)) this.begin(command);
    return done;
  }

  private echo(command: string, isPortal: (command: string) => boolean): PortalAnswered | null {
    const watch = this.watch;
    let done: PortalAnswered | null = null;
    if (watch === null) {
      if (isPortal(command)) this.begin(command);
    } else if (watch.glued) {
      done = this.finish(watch);
      if (isPortal(command)) this.begin(command);
    } else if (command !== watch.command) {
      watch.followed = true;
    }
    this.echoed += 1;
    return done;
  }

  private sentence(watch: Watch, type: BlockType): PortalAnswered | null {
    if (watch.ahead === 0 && REFUSED.has(type)) return this.finish(watch, 'refused');
    // On the prompt with a later command already echoed, it is that command's answer, unless
    // it is a refusal any command can have.
    if (watch.glued && watch.followed) {
      return this.finish(watch, type === 'command-no-effect' ? 'spoken' : undefined);
    }
    // Otherwise it may be a refusal this client cannot read: the next prompt settles it.
    watch.spoken = true;
    watch.glued = false;
    return null;
  }

  private begin(command: string): void {
    this.watch = watching(command, this.echoed);
  }

  private finish(
    watch: Watch,
    outcome: PortalOutcome = watch.spoken ? 'spoken' : 'silent'
  ): PortalAnswered {
    this.watch = null;
    return { command: watch.command, outcome };
  }
}

function watching(command: string, ahead: number): Watch {
  return { command, ahead, followed: false, spoken: false, glued: false };
}
