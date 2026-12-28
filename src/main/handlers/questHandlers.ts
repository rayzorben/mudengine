/**
 * The Quest card's channels about one step: the order its items are fetched
 * in, the plan to reach it, that plan run and stopped. A step arrives as its
 * block and the rank it reaches, two plain arguments, and is parsed at the
 * boundary (`asStepRef`): one block holds several steps.
 */
import type { Transport } from '../host/Host';
import type { QuestDesk } from '../session/questDesk';
import { Invoke, type SessionId } from '../../shared/ipc';
import { asMembersAlong, asStepRef } from '../../shared/quests';
import { t } from '../app/i18n';

export interface QuestHandlerDeps {
  transport: Pick<Transport, 'handle'>;
  /** The character's quest desk, or undefined where the session is not loaded. */
  desk(
    session: SessionId
  ): Pick<QuestDesk, 'errand' | 'plan' | 'run' | 'weeklyPlan' | 'runWeekly' | 'stop'> | undefined;
}

/** The rank the player said they are at, or null. */
const asMark = (marked: unknown): number | null =>
  typeof marked === 'number' && Number.isInteger(marked) ? marked : null;

export function handleQuestSteps({ transport, desk }: QuestHandlerDeps): void {
  const { handle } = transport;

  handle(Invoke.questErrand, (_caller, session: SessionId, block: unknown, to: unknown) => {
    /*
     * The step is parsed before it is looked up. The block and rank come off a
     * card that read them out of the book, and the lookup is a travelling
     * salesman's path costing a graph sweep per place, so a payload that is
     * not one of the realm's own steps answers null.
     */
    const step = asStepRef(block, to);
    if (step === null) return null;
    return desk(session)?.errand(step) ?? null;
  });
  handle(
    Invoke.questPlan,
    (_caller, session: SessionId, block: unknown, to: unknown, marked: unknown) => {
      // Parsed like the errand's step, and for the same reason: a chain's plan
      // is an A* per step, and only one of the realm's own steps earns it.
      const step = asStepRef(block, to);
      if (step === null) return null;
      return desk(session)?.plan(step, asMark(marked)) ?? null;
    }
  );
  handle(
    Invoke.questRun,
    (_caller, session: SessionId, block: unknown, to: unknown, marked: unknown, party: unknown) => {
      const step = asStepRef(block, to);
      if (step === null) {
        return t('automation.quests.refusalUnknownStep', { block: String(block) });
      }
      // Unreadable names reach the runner as null, which refuses them on the record.
      const along = asMembersAlong(party);
      return (
        desk(session)?.run(step, asMark(marked), along) ?? t('automation.quests.refusalNotInRealm')
      );
    }
  );
  handle(Invoke.weeklyPlan, (_caller, session: SessionId, name: unknown) =>
    typeof name === 'string' ? (desk(session)?.weeklyPlan(name) ?? null) : null
  );
  handle(
    Invoke.weeklyRun,
    (_caller, session: SessionId, name: unknown, party: unknown): string | null => {
      const quests = desk(session);
      if (quests === undefined) return t('automation.quests.refusalNotInRealm');
      // A name no quest has is refused by the plan, on the record.
      return quests.runWeekly(typeof name === 'string' ? name : '', asMembersAlong(party));
    }
  );
  handle(Invoke.questStop, (_caller, session: SessionId) => {
    desk(session)?.stop();
  });
}
