/**
 * Which sent command a line echoes, for how far the server has got. MajorBBS
 * echoes a command as it arrives, and again when it runs it if it was busy, so
 * a line that echoes nothing new is the second echo of one already seen. See
 * `mudengine-wire` › `parts/room.md` › *A claim's clock waits for the commands
 * sent before it*.
 */
import { asEchoed } from '../../shared/commands';
import { tuning } from '../app/tuning';

interface Sent {
  command: string;
  at: number;
  echoes: 0 | 1;
}

export class SentEchoes {
  private recent: Sent[] = [];

  sent(command: string, at: number): void {
    this.recent.push({ command: asEchoed(command), at, echoes: 0 });
    if (this.recent.length > tuning().parse.maxPendingEchoes) this.recent.shift();
  }

  /** When the command `text` echoes was sent, or null where it echoes none. */
  heard(text: string): number | null {
    const command = asEchoed(text);
    const same = this.recent.filter((one) => one.command === command);
    const one = same.find((sent) => sent.echoes === 0) ?? same[0];
    if (one === undefined) return null;
    if (one.echoes === 0) one.echoes = 1;
    else this.recent = this.recent.filter((sent) => sent !== one);
    return one.at;
  }

  forget(): void {
    this.recent = [];
  }
}
