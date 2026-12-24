/**
 * Which palette commands a typed line finds, the best match first. Every typed
 * word has to be in the label or the keywords, in any order, so `report bug`
 * finds *Save a bug report*. How well one word fits is the room search's
 * (`shared/nameMatch.ts`).
 */
import type { Command } from '../components/CommandPalette';
import { INSIDE, nameWords, readNameQuery, weakestWord, type NameQuery } from '@shared/nameMatch';

/** Words typed around the ones that name a command. Dropped unless they are all there is. */
const FILLER = new Set(['a', 'an', 'the', 'my', 'i', 'is', 'to', 'of', 'do', 'please']);

/** Above every fit: the label typed in full. */
const LABEL_IN_FULL = 2;

export interface MatchedCommands {
  matched: Command[];
  /** No command holds what was typed, so these are read as a typo or an abbreviation. */
  guessed: boolean;
}

function withoutFiller(query: NameQuery): NameQuery {
  const words = query.words.filter((word) => !FILLER.has(word));
  return words.length === 0 ? query : { words };
}

/**
 * Commands that match alike keep the order they came in, which is the list's
 * own claim about importance. A guess is offered only where nothing holds the
 * typed words: `bug` is also `building` with letters left out.
 */
export function matchCommands(commands: readonly Command[], typed: string): MatchedCommands {
  const needle = typed.trim().toLowerCase();
  if (needle.length === 0) return { matched: [...commands], guessed: false };

  const read = readNameQuery(needle);
  // No letter or digit in it: `?` is a keyword of Help.
  if (read === null) {
    const holds = (text: string): boolean => text.toLowerCase().includes(needle);
    return {
      matched: commands.filter(
        (command) => holds(command.label) || (command.keywords ?? []).some(holds)
      ),
      guessed: false
    };
  }

  const query = withoutFiller(read);
  const inFull = read.words.join(' ');
  const scored = commands
    .map((command) => {
      const label = nameWords(command.label);
      const fit =
        label.join(' ') === inFull
          ? LABEL_IN_FULL
          : weakestWord(query, [...label, ...(command.keywords ?? []).flatMap(nameWords)]);
      return { command, fit };
    })
    .filter(({ fit }) => fit > 0)
    .sort((a, b) => b.fit - a.fit);
  const held = scored.filter(({ fit }) => fit >= INSIDE);
  const guessed = held.length === 0 && scored.length > 0;
  return { matched: (guessed ? scored : held).map(({ command }) => command), guessed };
}
