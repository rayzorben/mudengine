/*
 * The loop builder's YAML view (issue 11): the loop's file, typed straight
 * in, with completion for keys, rooms and items, each problem underlined
 * where it is, and the map following once the text reads cleanly. CodeMirror
 * 6, held here; what it reads and offers is `lib/loopYaml.ts`.
 */
import { useEffect, useRef } from 'react';
import { autocompletion, completionKeymap, type CompletionContext } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { yaml } from '@codemirror/lang-yaml';
import {
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
  HighlightStyle
} from '@codemirror/language';
import { forceLinting, linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';

import { t } from '../lib/i18n';
import { loopYaml, offersAt, readLoopYaml, saysAnotherLoop } from '../lib/loopYaml';
import type { Loop } from '@shared/loops';

export interface LoopYamlEditorProps {
  /** The loop the builder holds; the text is rewritten when it changes and the text no longer says it. */
  loop: Loop | null;
  /** Rooms worth offering after `room:`: the loop's own stops. */
  rooms: readonly string[];
  /** Items worth offering in a stop's `stash: [ ]`: the character's items to stash. */
  items: readonly string[];
  /** Called with the loop once the text reads with no error, a moment after typing stops. */
  onLoop(loop: Loop): void;
  /** Why the builder could not draw what the text says, when it could not. */
  refused: string | null;
  /** The count of errors and warnings, for the toggle's badge. */
  onCounts?(errors: number, warnings: number): void;
  /** Whether the caret goes into the text as it opens: a new loop, for a file to be pasted. */
  focusOnOpen?: boolean;
}

/* The editor wears the card's own tokens, so a theme change reaches it. */
const look = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: 'var(--text)',
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--font-small, 12px)',
    height: '100%'
  },
  '.cm-content': { caretColor: 'var(--accent)' },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    border: '0',
    color: 'var(--text-lo)'
  },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-tooltip': {
    background: 'var(--glass-fill-strong)',
    border: '0',
    borderRadius: 'var(--r-control)',
    boxShadow: 'var(--elev-2)'
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    background: 'color-mix(in srgb, var(--accent) 22%, transparent)',
    color: 'var(--text)'
  },
  '.cm-completionInfo': { maxWidth: '320px', whiteSpace: 'normal' }
});

const colours = HighlightStyle.define([
  { tag: tags.propertyName, color: 'var(--accent)' },
  { tag: [tags.string, tags.content], color: 'var(--text)' },
  { tag: [tags.bool, tags.number, tags.keyword], color: 'var(--warn)' },
  { tag: tags.comment, color: 'var(--text-lo)', fontStyle: 'italic' },
  { tag: tags.punctuation, color: 'var(--text-lo)' }
]);

/** How long typing has to stop before the map follows the text. */
const SETTLE_MS = 400;

export default function LoopYamlEditor({
  loop,
  rooms,
  items,
  onLoop,
  refused,
  onCounts,
  focusOnOpen = false
}: LoopYamlEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Read by the editor's callbacks, which are built once.
  const latest = useRef({ loop, rooms, items, onLoop, onCounts, refused });
  latest.current = { loop, rooms, items, onLoop, onCounts, refused };
  // The typed text's wait to draw, cleared when the map or the chips rewrite the text.
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const parent = host.current;
    if (parent === null) return;
    const complete = (context: CompletionContext) => {
      const text = context.state.doc.toString();
      const found = offersAt(text, context.pos, latest.current);
      if (
        found === null ||
        (found.from === context.pos && !context.explicit && found.offers[0]?.kind !== 'key')
      ) {
        return null;
      }
      return {
        from: found.from,
        options: found.offers.map((offer) => ({
          label: offer.label,
          ...(offer.apply === undefined ? {} : { apply: offer.apply }),
          ...(offer.info === undefined ? {} : { info: offer.info }),
          type: offer.kind === 'key' ? 'property' : 'constant'
        }))
      };
    };
    const lint = (editor: EditorView): Diagnostic[] => {
      const { loop: read, problems } = readLoopYaml(editor.state.doc.toString());
      const errors = problems.filter((problem) => problem.severity === 'error').length;
      latest.current.onCounts?.(errors, problems.length - errors);
      clearTimeout(settle.current);
      if (read !== null && saysAnotherLoop(read, latest.current.loop)) {
        settle.current = setTimeout(() => latest.current.onLoop(read), SETTLE_MS);
      }
      const length = editor.state.doc.length;
      const said: Diagnostic[] = problems.map((problem) => ({
        from: Math.min(problem.from, length),
        to: Math.min(problem.to, length),
        severity: problem.severity,
        message: problem.message,
        ...(problem.fix === undefined
          ? {}
          : {
              actions: [
                {
                  name: t('cards.builder.yaml.fix', { fix: problem.fix }),
                  apply: (target: EditorView, from: number, to: number) =>
                    target.dispatch({ changes: { from, to, insert: `'${problem.fix}'` } })
                }
              ]
            })
      }));
      const why = latest.current.refused;
      return why === null || errors > 0
        ? said
        : [...said, { from: 0, to: Math.min(1, length), severity: 'error', message: why }];
    };
    const editor = new EditorView({
      parent,
      state: EditorState.create({
        doc: loop === null ? '' : loopYaml(loop),
        extensions: [
          lineNumbers(),
          history(),
          indentOnInput(),
          bracketMatching(),
          yaml(),
          syntaxHighlighting(colours),
          autocompletion({ override: [complete], activateOnTyping: true }),
          linter(lint, { delay: 150 }),
          lintGutter(),
          keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorState.tabSize.of(2),
          look,
          EditorView.contentAttributes.of({
            'aria-label': t('cards.builder.yaml.aria'),
            spellcheck: 'false'
          })
        ]
      })
    });
    view.current = editor;
    if (focusOnOpen) editor.focus();
    return () => {
      clearTimeout(settle.current);
      editor.destroy();
      view.current = null;
    };
    // Built once; a later loop is put in by the next effect.
  }, []);

  /*
   * A change made on the map or the chips rewrites the text, unless the text
   * already says that loop: the loop the text just drew comes back here, and
   * rewriting it would move the caret out from under the person typing.
   */
  useEffect(() => {
    const editor = view.current;
    if (editor === null || loop === null) return;
    const said = readLoopYaml(editor.state.doc.toString()).loop;
    // Compared as written: the reader fills in a category the builder's loop never states.
    if (said !== null && !saysAnotherLoop(said, loop)) return;
    // A read of the text being replaced would draw over the change that replaced it.
    clearTimeout(settle.current);
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: loopYaml(loop) } });
  }, [loop]);

  /* A refusal from the builder is a problem too: the lint is run again to say it. */
  useEffect(() => {
    const editor = view.current;
    if (editor !== null) forceLinting(editor);
  }, [refused]);

  return <div className="loop-yaml" ref={host} />;
}
