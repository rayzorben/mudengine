/**
 * What this character said, bound to the receipt confirming it was said.
 *
 * `--- Telepath Sent to Soul ---`, `--- Message Directed to Soul ---` and
 * `---Page sent to soul---` name the resolved recipient and never the body,
 * so the command that provoked each is the one record of the words. The
 * classifier composes one of these per session. See `mudengine-wire` ›
 * *Talk is talk*.
 */
import type { BlockType } from '../../shared/blocks';
import { echoes } from '../../shared/commands';
import { tuning } from '../app/tuning';

/** One addressed message waiting for its receipt; `name` is lower-cased as typed. */
interface Addressed {
  sigil: '/' | '>';
  name: string;
  /** The name as the command spelled it, for a refusal. */
  typed: string;
  body: string;
  /** The whole command as sent, for `refused` and `echoed`. */
  command: string;
  /** Whether the server has echoed it, so has read it. */
  echoed: boolean;
}

const ADDRESSED_COMMAND = /^([/>])\s*([A-Za-z][\w'-]*)\s+(\S.*)$/;

export class Receipts {
  /**
   * The addressed messages sent and not yet confirmed (`/soul hi`, `>soul
   * hi`), oldest first. A queue, because the server answers in order and a
   * party joining sends `@health`, `@version` and `@stats` in one burst
   * (todo 03): one slot bound the first receipt to the second send's words and
   * left the rest bare. Bounded by `tuning.parse.maxPendingEchoes`, the same
   * in-flight claim as the echo queue's.
   */
  private addressed: Addressed[] = [];

  /**
   * An outbound command. An addressed message joins the queue; an intervening
   * command leaves it alone, since the receipt for `/soul hi` still means
   * `/soul hi` after an `n` has gone out behind it.
   */
  sent(command: string): void {
    const address = ADDRESSED_COMMAND.exec(command);
    if (!address) return;
    this.addressed.push({
      sigil: address[1] as '/' | '>',
      name: address[2]!.toLowerCase(),
      typed: address[2]!,
      body: address[3]!.trim(),
      command,
      echoed: false
    });
    if (this.addressed.length > tuning().parse.maxPendingEchoes) this.addressed.shift();
  }

  /**
   * The server echoed `text`, so it has read that send and its answer is next.
   * A send that is never echoed was swallowed: Martok's `Hit any key to
   * continue` took Yang's `>Dimebag {ok}` (OCI, 2026-12-24, t=9220510), and
   * left queued it made the next `>dimeb ...` look like it had a rival.
   */
  echoed(text: string): void {
    const at = this.addressed.findIndex((sent) => !sent.echoed && echoes(text, sent.command));
    this.addressed = this.addressed.map((sent, i) => (i === at ? { ...sent, echoed: true } : sent));
  }

  /**
   * The server threw away the command it echoed as `echoed` (a fumble, a
   * `slow down`, or no answer at all: `Classifier.heard`), so no receipt is
   * coming for it. Left queued, a refused send to the same person stays
   * oldest and every later receipt to them binds the body one send early: two
   * stunned `@wait`s on 2026-11-01 put Festus's own telepaths to Ire two
   * behind for the rest of the session.
   */
  refused(echoed: string): void {
    const at = this.addressed.findIndex((sent) => echoes(echoed, sent.command));
    if (at >= 0) this.addressed = this.addressed.filter((_, i) => i !== at);
  }

  reset(): void {
    this.addressed = [];
  }

  /**
   * Binds the oldest unconfirmed send on the receipt's own sigil whose name
   * as typed the recipient extends, because the server resolves a target by
   * prefix (`/brack hi` is answered `to Brackle`) and answers in order. Sends
   * on the same sigil queued ahead of that one were refused (`Why are you
   * telepathing to yourself?`, an unknown name) and are dropped. Where
   * nothing matches, `sent` is absent rather than guessed: a wrong body on a
   * receipt is the client misquoting its own player. So where two sends typed
   * under different names both match (`/br hi` refused as `Please be more
   * specific`, then `/brakkle hi`), the receipt stays unbound and both are
   * dropped, so no later receipt binds a body one send early. A send the
   * server has echoed is taken ahead of any it has not (`waiting`).
   *
   * Deliberately a group of its own (`sent`), never `message`. The player
   * registry's sighting, `Remotes` and the tracker's remote vitals recognise
   * the receipt as this character's own outbound half by `message` being
   * absent; a receipt carrying one would file this character's own words as
   * the recipient speaking.
   */
  bind(type: BlockType, groups: Record<string, string | undefined>): void {
    if (type === 'telepath-refused' || type === 'telepath-no-user' || type === 'directed-refused') {
      this.bindRefusal(type === 'directed-refused' ? '>' : '/', groups);
      return;
    }
    if (
      type !== 'conversation-telepath' &&
      type !== 'conversation-directed' &&
      type !== 'conversation-page'
    )
      return;
    // An incoming line on the same channel carries a message; a receipt cannot.
    if (groups['message'] !== undefined) return;
    const to = groups['player']?.toLowerCase();
    if (to === undefined) return;
    if (type === 'conversation-page') {
      this.bindPage(to, groups);
      return;
    }
    const sigil = type === 'conversation-telepath' ? '/' : '>';
    const owners = this.waiting(sigil).filter((sent) => to.startsWith(sent.name));
    const first = owners[0];
    if (first === undefined) return;
    const rival = owners.find((sent) => sent.name !== first.name);
    if (rival === undefined) groups['sent'] = first.body;
    const through = this.addressed.indexOf(rival ?? first);
    this.addressed = this.addressed.filter((sent, i) => i > through || sent.sigil !== sigil);
  }

  /**
   * `--- Telepath Not Sent ---`, `Cannot find user!` or
   * `--- Message Not Sent ---`, which name nobody, bound to the oldest send
   * on that sigil still waiting, since the server answers in order. Left
   * queued, the refused send took the next `Telepath Sent` receipt and every
   * later one bound a body one send early (Yang to Rayzor on MajorBBS,
   * 2026-12-06).
   */
  private bindRefusal(sigil: Addressed['sigil'], groups: Record<string, string | undefined>): void {
    const refused = this.waiting(sigil)[0];
    if (refused === undefined) return;
    groups['player'] = refused.typed;
    groups['sent'] = refused.body;
    this.addressed = this.addressed.filter((sent) => sent !== refused);
  }

  /**
   * The sends on `sigil` the server's next answer can be for, oldest first:
   * those it has echoed, or all of them where no echo was read.
   */
  private waiting(sigil: Addressed['sigil']): Addressed[] {
    const sends = this.addressed.filter((sent) => sent.sigil === sigil && !isPage(sent));
    const read = sends.filter((sent) => sent.echoed);
    return read.length > 0 ? read : sends;
  }

  /**
   * `---Page sent to soul---`, bound to the `/p soul hi` that sent it. The
   * queue reads that command as a telepath to `p`, so the account is the
   * body's first word and the message the rest.
   */
  private bindPage(to: string, groups: Record<string, string | undefined>): void {
    const at = this.addressed.findIndex((sent) => {
      if (!isPage(sent)) return false;
      const account = sent.body.split(/\s+/, 1)[0]!.toLowerCase();
      return to.startsWith(account);
    });
    if (at < 0) return;
    const body = this.addressed[at]!.body;
    const said = body.slice(body.search(/\s/) + 1).trim();
    if (said.length > 0 && /\s/.test(body)) groups['sent'] = said;
    this.addressed = this.addressed.filter((_, i) => i !== at);
  }
}

/** `/p soul hi` is a page (`bindPage`), never a telepath to somebody named P. */
function isPage(sent: Addressed): boolean {
  return sent.sigil === '/' && sent.name === 'p';
}
