/**
 * Moving a character: play, back and stop, a lap's turn, a loop
 * started from the Loops modal or the Hunting card, each refusal said in the
 * console of the character it was about, and the question play may answer
 * with (`MovementPrompt`), held until somebody answers it.
 *
 * Out of `App` (todo 733). See `mudengine-ui` › `parts/cards.md`, *Routing,
 * looping or stopped: one card, one face, one transport*.
 */
import { useCallback, useMemo, useState } from 'react';

import { refusalSayer } from '../lib/heldNotices';
import { t } from '../lib/i18n';
import type { LoopChoice } from '../lib/loops';
import type { IpcApi, SessionId } from '@shared/ipc';
import type { MovementConfirm } from '@shared/movement';

/** A question play or back asked, and whose press is owed the answer. */
export type Wandered = { session: SessionId; loop: string | null } & MovementConfirm;

export interface MovementInputs {
  api: Pick<
    IpcApi,
    'startMoving' | 'stepBack' | 'stopMoving' | 'reverseLoop' | 'startLoop' | 'runLoop'
  >;
  /** The character on screen, or `NO_SESSION`. */
  session: SessionId;
  returnFocus(): void;
  /** A sentence into one character's console, kept until that console is there. */
  say(message: string, session: SessionId): void;
}

export interface Movement {
  /** A refusal said in its own character's console. */
  sayRefusal(sid: SessionId): (refused: string | null) => void;
  /** Play, for any character, answered with a question past a distance. */
  startMovingIn(sid: SessionId, loop: string | null, confirmed: number | null): void;
  /** Back, for any character. */
  stepBackIn(sid: SessionId, confirmed: number | null): void;
  /** The shown character's transport, each handing the caret back. */
  startMoving(loop: string | null): void;
  stopMoving(): void;
  startLoop(name: string): void;
  reverseLoop(): void;
  runChosenLoop(choice: LoopChoice, run: boolean): void;
  /** The question asked, or null while nothing has been. */
  wandered: Wandered | null;
  /** Leave the movement stopped where it was. */
  stay(): void;
  /** Press the same play again, with the figure that was on screen. */
  walkOn(): void;
}

export function useMovement({ api, session, returnFocus, say }: MovementInputs): Movement {
  /**
   * The character has wandered a long way from what it was walking, and play
   * is asking before it walks it back. Null while nothing has been asked.
   *
   * Held in the window rather than in main, like `resetAsked` in `App`: main
   * decided there was a question (it is the only side that can measure the
   * distance) and this is the window holding it until somebody answers. The
   * loop the picker named goes with it, so pressing *walk it* presses exactly
   * the play that was pressed.
   */
  const [wandered, setWandered] = useState<Wandered | null>(null);

  const stopMoving = useCallback(() => {
    // One stop for both: main works out whether it is a lap or a route, and
    // stops the leg with the lap — a stopped walk under a live loop is a walk
    // the loop would just restart. Neither forgets where it was.
    void api.stopMoving(session);
    // The rail takes no typed input, so a click in it must not keep the caret:
    // stopping is exactly the moment you want to be able to type.
    returnFocus();
  }, [api, returnFocus, session]);
  /*
   * The lap's other controls, each handing the caret back like every click in
   * the rail. A refusal — nothing looping, a plain loop asked to turn round —
   * is said in the console of the character it was about, the same way the
   * palette's loop command reports one.
   */
  const sayRefusal = useMemo(() => refusalSayer(say), [say]);
  /**
   * Start a loop chosen from the modal. Nothing is filed (user, 2026-12-07):
   * a loop is kept by saving it from the loop builder, which asks where it
   * lives.
   *
   * A loop off the built-in shelf is in no scope this character reads, so
   * `loop:start` would answer `notFound` to its name; `loop:run` hands the
   * loop over whole.
   *
   * **A row that is only *held* is already on disk and is started by name.**
   * `loop:list` reports one as a name and a stop *count*, never its stops, so
   * there is no loop to hand over and nothing to file — `loop:start` resolves
   * it exactly as the palette and the card do. The first version of this
   * invented empty stops to make such a row look like a shelf loop, and
   * `asLoops` then dropped them: the client refused the player's own
   * hand-written loop as one it could not file, which is a false claim about
   * their data as well as a loop that did not walk.
   */
  const runChosenLoop = useCallback(
    (choice: LoopChoice, run: boolean) => {
      const name = choice.kind === 'by-name' ? choice.name : choice.loop.name;
      const asked =
        choice.kind === 'by-name'
          ? api.startLoop(session, choice.name, run)
          : api.runLoop(session, choice.loop, run);
      void asked.then((refused) => {
        sayRefusal(session)(refused);
        if (refused === null) say(t('loops.started', { loopName: name }), session);
      });
    },
    [api, say, sayRefusal, session]
  );

  const startLoop = useCallback(
    (name: string) => {
      void api.startLoop(session, name).then(sayRefusal(session));
      returnFocus();
    },
    [api, returnFocus, sayRefusal, session]
  );
  /*
   * Play, for any character — the float's own as well as the shown one.
   *
   * Three answers and one of them is a question: main measures how far the
   * character has wandered from whatever it was walking, and past
   * `walk.resumeAskSteps` it asks rather than walking it back across
   * the realm. The window holds the question until somebody answers it, and
   * pressing play again with `confirmed` is the answer. See `MovementPrompt`.
   */
  const startMovingIn = useCallback(
    (sid: SessionId, loop: string | null, confirmed: number | null) => {
      void api.startMoving(sid, loop, confirmed).then((answer) => {
        if ('confirm' in answer) {
          setWandered({ session: sid, loop, ...answer.confirm });
          return;
        }
        if ('refused' in answer) sayRefusal(sid)(answer.refused);
      });
    },
    [api, sayRefusal]
  );
  const startMoving = useCallback(
    (loop: string | null) => {
      startMovingIn(session, loop, null);
      returnFocus();
    },
    [returnFocus, session, startMovingIn]
  );
  /*
   * Back, for any character: one room the way it came.
   *
   * Answers like play, and for the same reason — the way back is not always
   * one step, and a press that quietly became a fourteen-step journey round a
   * one-way corridor would be this gesture meaning something nobody intended.
   * The window holds that question in `wandered`, whose `kind` says which of
   * the two presses is owed the answer.
   */
  const stepBackIn = useCallback(
    (sid: SessionId, confirmed: number | null) => {
      void api.stepBack(sid, confirmed).then((answer) => {
        if ('confirm' in answer) {
          setWandered({ session: sid, loop: null, ...answer.confirm });
          return;
        }
        if ('refused' in answer) sayRefusal(sid)(answer.refused);
      });
    },
    [api, sayRefusal]
  );
  const reverseLoop = useCallback(() => {
    void api.reverseLoop(session).then(sayRefusal(session));
    returnFocus();
  }, [api, returnFocus, sayRefusal, session]);

  const stay = useCallback(() => {
    setWandered(null);
    returnFocus();
  }, [returnFocus]);
  const walkOn = useCallback(() => {
    const asked = wandered;
    setWandered(null);
    // The figure that was on screen goes back with the answer: agreeing
    // to a journey is agreeing to *that* journey, and main asks again if
    // it has grown while the dialog stood.
    if (asked?.kind === 'back') stepBackIn(asked.session, asked.steps);
    else if (asked) startMovingIn(asked.session, asked.loop, asked.steps);
    returnFocus();
  }, [returnFocus, startMovingIn, stepBackIn, wandered]);

  return {
    sayRefusal,
    startMovingIn,
    stepBackIn,
    startMoving,
    stopMoving,
    startLoop,
    reverseLoop,
    runChosenLoop,
    wandered,
    stay,
    walkOn
  };
}
