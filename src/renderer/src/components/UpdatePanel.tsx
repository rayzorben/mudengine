import { useEffect, useId, useRef, useState } from 'react';

import UpdateAlways from './UpdateAlways';
import { useAgoNow } from '../hooks/useNow';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import {
  channelLabel,
  checkedLine,
  noteKindLabel,
  offeredLine,
  offeredSummary,
  pillFace,
  sortedNotes
} from '../lib/update';
import { FULL_VERSION } from '../lib/version';
import {
  INSTALLERS_PAGE,
  type UpdateNote,
  type UpdateOffer,
  type UpdateState
} from '@shared/update';

export interface UpdatePanelProps {
  state: UpdateState;
  /** Offer the Always Update check. Off over the settings page, which has the field. */
  always: boolean;
  /** Ask the channel again; the panel stays up and shows the answer. */
  onCheck(): void;
  onChoose(use: boolean): void;
  onClose(): void;
  /** Start the client again now on the chosen build. */
  onRestart(): void;
}

/**
 * What changed, scrolling inside the panel: a commit's one-line notes listed
 * under New, Fixed and Also Changed, and a release's sections as prose, each
 * title over its paragraphs.
 */
function UpdateNotes({ notes }: { notes: readonly UpdateNote[] }): React.JSX.Element | null {
  if (notes.length === 0) return null;
  const { groups, sections } = sortedNotes(notes);
  return (
    <>
      {/* The lists have headings of their own. */}
      {groups.length === 0 && <h3>{t('update.changed')}</h3>}
      {/* A keyboard reaches a scroller only if it takes the caret. */}
      <div className="update-notes" tabIndex={0}>
        {groups.map((group) => (
          <section data-update-group={group.kind} key={group.kind}>
            <h4>{noteKindLabel(group.kind)}</h4>
            <ul>
              {group.lines.map((line, at) => (
                // Two commits may say the same thing, so a line's place is its key.
                <li key={at}>{line}</li>
              ))}
            </ul>
          </section>
        ))}
        {sections.map((note, at) => (
          // A release's notes carry no commit, so a note's place is its key.
          <section data-update-note key={at}>
            <h4>{note.title}</h4>
            {note.paragraphs.map((paragraph, line) => (
              <p key={line}>{paragraph}</p>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

function OfferedBuild({
  offered,
  chosen,
  checkedAt
}: {
  offered: UpdateOffer;
  chosen: boolean;
  checkedAt: number | null;
}) {
  const now = useAgoNow(checkedAt !== null);
  return (
    <>
      {/* When the channel last answered, so a check pressed inside its minute shows why nothing moved. */}
      <p
        className="settings-note"
        data-update-summary
        title={`${offeredLine(offered)} ${checkedLine(checkedAt)}`}
      >
        {offeredSummary(offered, checkedAt, now)}
      </p>
      <UpdateNotes notes={offered.notes} />
      {offered.needsInstaller && (
        <p>
          {t('update.needsInstaller')}{' '}
          <a data-update-installer href={INSTALLERS_PAGE} rel="noreferrer" target="_blank">
            {t('update.installerLink')}
          </a>
        </p>
      )}
      {chosen && !offered.needsInstaller && <p data-update-chosen>{t('update.chosen')}</p>}
    </>
  );
}

/** Nothing is offered: the build that is running and when the channel last answered. */
function RunningBuild({ state }: { state: UpdateState }) {
  return (
    <p className="settings-note">
      {t('update.running', { version: FULL_VERSION, channel: channelLabel(state.channel) })}{' '}
      {checkedLine(state.checkedAt)}
    </p>
  );
}

function titleOf(state: UpdateState): string {
  if (state.offered !== null) {
    return state.offered.needsInstaller ? t('update.installer') : t('update.available');
  }
  // A check that came to nothing does not say the client is up to date.
  return state.problem === null && state.checkedAt !== null
    ? t('update.upToDate')
    : t('update.notChecked');
}

/**
 * The update panel: what the offered build is, what changed, and whether the
 * next start runs it. The notes scroll and the buttons stay. The button that
 * changes nothing has the caret, and Escape or a press on the scrim closes
 * the panel as it does; whoever opened it hands the caret back in `onClose`.
 */
export default function UpdatePanel({
  state,
  always,
  onCheck,
  onChoose,
  onClose,
  onRestart
}: UpdatePanelProps): React.JSX.Element {
  const title = useId();
  const safe = useRef<HTMLButtonElement>(null);
  const face = pillFace(state);
  /*
   * Restart Now takes two presses. A restart hangs up every character that
   * is connected, and this window cannot ask the desktop's quit question, so
   * the first press says what it costs and the second does it.
   */
  const [restartAsked, setRestartAsked] = useState(false);
  useEffect(() => setRestartAsked(false), [face]);

  // On opening, and again when choosing the build takes the pressed button away.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => safe.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [face]);

  return (
    <div
      className="palette-scrim update-scrim"
      data-panel-child
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      role="presentation"
    >
      <div
        aria-labelledby={title}
        aria-modal="true"
        className="surface reset-prompt update-panel"
        data-owns-keys
        data-update-panel={face ?? 'none'}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        role="dialog"
      >
        <h2 id={title}>{titleOf(state)}</h2>
        {state.offered === null ? (
          <RunningBuild state={state} />
        ) : (
          <OfferedBuild checkedAt={state.checkedAt} chosen={state.chosen} offered={state.offered} />
        )}
        {state.problem !== null && <p className="settings-warn">{state.problem}</p>}
        {restartAsked && (
          <p className="settings-warn" data-update-restart-warning role="alert">
            {t('update.restartWarning')}
          </p>
        )}
        {always && face !== null && face !== 'installer' && <UpdateAlways />}

        <div className="reset-actions">
          {/* Never disabled: a disabled button drops the caret. */}
          <button
            aria-busy={state.checking}
            className="quiet"
            data-update-action="check"
            onClick={state.checking ? undefined : onCheck}
            onMouseDown={keepFocus}
            type="button"
          >
            {state.checking ? t('update.checking') : t('update.check')}
          </button>
          {face === 'chosen' && (
            <button
              className="quiet"
              data-update-action="keep"
              onClick={() => {
                onChoose(false);
                onClose();
              }}
              onMouseDown={keepFocus}
              type="button"
            >
              {t('update.keep')}
            </button>
          )}
          {face === 'available' ? (
            <button
              className="quiet"
              data-update-action="later"
              onClick={onClose}
              onMouseDown={keepFocus}
              ref={safe}
              type="button"
            >
              {t('update.notNow')}
            </button>
          ) : (
            <button
              data-update-action="close"
              onClick={onClose}
              onMouseDown={keepFocus}
              ref={safe}
              type="button"
            >
              {t('update.close')}
            </button>
          )}
          {face === 'available' && (
            <button
              className="primary"
              data-update-action="use"
              onClick={() => onChoose(true)}
              onMouseDown={keepFocus}
              type="button"
            >
              {t('update.useNext')}
            </button>
          )}
          {face === 'chosen' && (
            <button
              className="primary"
              data-update-action="restart"
              onClick={restartAsked ? onRestart : () => setRestartAsked(true)}
              onMouseDown={keepFocus}
              type="button"
            >
              {restartAsked ? t('update.restartConfirm') : t('update.restartNow')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
