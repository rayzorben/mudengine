/**
 * MegaMUD's requests for aid, spoken by a party member (`idh_remotecontrol.htm`):
 * `@heal` below `party.askForHealBelow`, and `@held`, `@blind` or `@diseased`
 * while the character is held, blind or diseased, which any member running a
 * MegaMUD or this client answers with a cure if they can cast one (issue 22).
 * `@poisoned` is this client's own word, said beside them: a follower's `@wait
 * (poisoned)` reaches only its leader, and a poisoned leader has nobody to say
 * that to (Soul on OmniverseBBS, 2026-12-29).
 * A request goes at most once per `healAskAgainMs` or `cureAskAgainMs`,
 * however often the need comes and goes; a healer casts once a request, so
 * the next one is the retry. Said in the room while the character is
 * seen, else telepathed to each member. `@blind` is not said where the cure
 * it brings ends none of what is up (`BlindAsk`). `mudengine-automation` ›
 * parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { inAParty, partyMembers, type CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind } from '../../shared/decisionSettings';
import { playerKey } from '../../shared/players';
import { CURE_ASKS, type RemoteName } from '../../shared/remotes';
import type { BlindAsk } from './BlindAsk';
import type { CommandQueue } from './CommandQueue';

/** One request: when it last went, and whether it is still worth sending. */
interface Request {
  at: number | null;
  wanted: boolean;
}

export class AskForAid {
  /** Per word: when it last went out, and whether it holds as of the last state. */
  private readonly requests = new Map<RemoteName, Request>();
  /** Whether the character is known to be seen, so a say costs no stealth. */
  private seen = false;

  constructor(
    private config: AutomationConfig,
    private readonly queue: CommandQueue,
    /** A request sent to these members, so a refusal from them is not read as the answer to a typed one. */
    private readonly asked: (members: readonly string[], word: RemoteName, at: number) => void,
    /** Whether `@blind` could bring a cure that ends what blinds the character (#28). */
    private readonly blind: BlindAsk
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  reset(): void {
    this.requests.clear();
    this.seen = false;
    this.blind.reset();
  }

  onCharacter(state: CharacterState): void {
    this.seen = state.stealth === 'seen';
    const able = this.config.enabled && state.phase === 'in-game' && inAParty(state);
    this.askForHeal(state, able);
    for (const word of CURE_ASKS) {
      // Each word is the condition's own name in `Afflictions`.
      const needed = able && state.afflictions[word] === 'yes';
      const on =
        word === 'blind'
          ? this.blind.allows(state, needed, this.requests.get(word)?.at ?? null)
          : needed;
      this.request(state, word, on, tuning().remotes.cureAskAgainMs, () =>
        t('automation.remotes.reasonAskingCure', { word })
      );
    }
  }

  /**
   * MegaMUD's *Ask For Healing*: a bar bobbing round the line is one ask, not
   * one a dip. Its own setting, not `remotes.enabled`, which is about answering.
   */
  private askForHeal(state: CharacterState, able: boolean): void {
    const below = this.config.party.askForHealBelow;
    const { hp, hpMax } = state.vitals;
    const fraction = hp === null || hpMax === null || hpMax <= 0 ? null : hp / hpMax;
    const on = able && below > 0 && fraction !== null && fraction < below;
    this.request(state, 'heal', on, tuning().remotes.healAskAgainMs, () =>
      t('automation.remotes.reasonAskingHeal', { percent: Math.round((fraction ?? 0) * 100) })
    );
  }

  /**
   * **Said in the room while the character is known to be seen**, because a
   * heal or a cure reaches only the room and one say reaches every member
   * standing in it (`Kindred says "@heal"`, captures/167; `Saladin says
   * "@blind"`, captures/120; `.@held` → `You say "@held"` is how a MegaMUD
   * types one). **Telepathed to each member otherwise**: a say is
   * `CommType.Talk`, which calls `BreakStealth()` (`CommManager.cs:243`, the
   * server's source, not the wire), and a telepath does not, so a character
   * hiding or sneaking, or one nobody has placed either way, is not unhidden
   * by its own request. Counted when sent; dropped unsent if the need has
   * passed, or the say's stealth has changed, by then.
   */
  private request(
    state: CharacterState,
    word: RemoteName,
    on: boolean,
    againMs: number,
    reason: () => string
  ): void {
    const held = this.requests.get(word) ?? { at: null, wanted: false };
    held.wanted = on;
    this.requests.set(word, held);
    if (!on || (held.at !== null && Date.now() - held.at < againMs)) return;
    const decision: DecisionKind = word === 'heal' ? 'party-ask-heal' : 'party-ask-cure';
    const sentTo = (members: readonly string[]) => (): void => {
      held.at = Date.now();
      this.asked(members, word, held.at);
    };
    if (this.seen) {
      this.queue.enqueue({
        command: `.@${word}`,
        priority: 'combat',
        coalesceKey: `remote:ask-${word}`,
        stillWanted: () => held.wanted && this.seen,
        onSent: sentTo(partyMembers(state)),
        reason: reason(),
        decision
      });
      return;
    }
    for (const member of partyMembers(state)) {
      this.queue.enqueue({
        command: `/${member} @${word}`,
        priority: 'combat',
        coalesceKey: `remote:ask-${word}:${playerKey(member)}`,
        stillWanted: () => held.wanted,
        onSent: sentTo([member]),
        reason: reason(),
        decision
      });
    }
  }
}
