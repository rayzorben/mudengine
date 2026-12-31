/**
 * The line typed at the statline, bound to one terminal: kept until Enter,
 * drawn on the console's last row, then sent whole (`terminal.lineOnEnter`).
 * The rules are `lib/typedLine.ts`'s and the drawing `lib/typedLineDraw.ts`'s.
 * Off, every key is sent as typed, a line already kept going out first.
 */
import { useMemo, useRef, type RefObject } from 'react';

import { TypedLine, type Completer } from '../lib/typedLine';
import { tuning } from '../lib/tuning';
import type { StreamChunk } from '@shared/types';
import type { TerminalHandle } from '../components/TerminalView';

export interface TypedLinePort {
  /** A key or run the player produced: kept, or sent on. */
  input(data: string): void;
  /** A chunk from main, as it is handed to the console. */
  arrived(chunk: StreamChunk): void;
  /** The console was written again: where the cursor is left is not known. */
  reset(): void;
}

export function useTypedLine(
  handle: RefObject<Pick<TerminalHandle, 'typedLine'> | null>,
  enabled: boolean,
  send: (data: string) => void,
  /** What Tab offers, read at the press so it is the room and pack as they are then. */
  complete: Completer = () => null
): TypedLinePort {
  const on = useRef(enabled);
  on.current = enabled;
  const out = useRef(send);
  out.current = send;
  const offers = useRef(complete);
  offers.current = complete;
  return useMemo(() => {
    const line = new TypedLine(
      tuning().typedLineMaxChars,
      tuning().typedLineHistoryLimit,
      (before) => offers.current(before)
    );
    return {
      input: (data) => {
        if (!on.current) {
          const kept = line.release();
          if (kept !== '') handle.current?.typedLine('', false, 0);
          out.current(kept + data);
          return;
        }
        const before = line.line;
        const caret = line.caret;
        const { send: bytes, entered } = line.typed(data);
        if (entered || line.line !== before || line.caret !== caret) {
          handle.current?.typedLine(line.line, entered, line.caret);
        }
        if (bytes !== '') out.current(bytes);
      },
      arrived: (chunk) => line.arrived(chunk.text, chunk.prompt === true),
      reset: () => line.reset()
    };
  }, [handle]);
}
