/**
 * The quest steps behind a script handover: a step that gives an item where
 * the handover stands, to the same words, states what its script asks before
 * it hands over (`QuestStep.needs`), which `WorldItem.from` does not carry.
 * Orfeo Talespinner's `dao` gives the sunstone wristband at rank 11 of the
 * Dao Lord quest and nothing short of it (Yang, 2026-12-10).
 */
import type { Gate } from '../../../shared/gates';
import type { Quest, QuestReward } from '../../../shared/quests';
import type { ItemHandover } from '../../../shared/world';

/** One step's handing over of an item: the words that reach it and what it asks first. */
interface Giving {
  say: readonly string[];
  needs: readonly Gate[];
}

const placeKey = (item: number, room: string | undefined, who: string | undefined): string =>
  `${item}|${room ?? ''}|${who ?? ''}`;

const itemsGiven = (gives: readonly QuestReward[]): number[] =>
  gives.flatMap((reward) => (reward.kind === 'item' ? [reward.id] : []));

/**
 * The lookup `ItemSources` asks: the gates of each step that hands `item`
 * over at the handover's room, by its owner, to any of its words. A class's
 * own way through a step adds that way's gates. None where no step does.
 */
export function handoverSteps(
  quests: () => readonly Quest[]
): (item: number, handover: ItemHandover) => ReadonlyArray<readonly Gate[]> {
  let index: Map<string, Giving[]> | null = null;
  const built = (): Map<string, Giving[]> => {
    if (index !== null) return index;
    const made = new Map<string, Giving[]>();
    const note = (key: string, giving: Giving): void => {
      const held = made.get(key);
      if (held === undefined) made.set(key, [giving]);
      else held.push(giving);
    };
    for (const quest of quests()) {
      for (const step of quest.steps) {
        // A death's handover is a kill, which no words reach.
        if (step.kill !== undefined) continue;
        for (const item of itemsGiven(step.gives)) {
          note(placeKey(item, step.room, step.who), { say: step.say, needs: step.needs });
        }
        for (const way of step.ways ?? []) {
          for (const item of itemsGiven(way.gives)) {
            note(placeKey(item, step.room, step.who), {
              say: step.say,
              needs: [...step.needs, ...way.needs]
            });
          }
        }
      }
    }
    index = made;
    return made;
  };
  return (item, handover) => {
    const who = handover.kind === 'asked' ? handover.who : undefined;
    const said = handover.say ?? [];
    return (built().get(placeKey(item, handover.room, who)) ?? [])
      .filter((giving) => giving.say.some((word) => said.includes(word)))
      .map((giving) => giving.needs);
  };
}
