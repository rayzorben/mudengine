/**
 * The typing sheet, opened from Watch's keyboard button: a command line, the
 * commands sent from it lately (a tap sends one again), and the movement and
 * attack keys behind a switch that starts off, since the automation moves and
 * fights. It stays mounted while closed, so its draft, its list and its switch
 * outlive a close. Every line goes through the same `input` the console's keys
 * do.
 */
import { memo, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

import { t } from '../../lib/i18n';
import { PHONE_CHIPS } from '../../lib/phone';
import { tuning } from '../../lib/tuning';

export interface PhoneTypingProps {
  open: boolean;
  /** One command line, without its carriage return. */
  send(line: string): void;
  onClose(): void;
}

function PhoneTyping({ open, send, onClose }: PhoneTypingProps) {
  const [draft, setDraft] = useState('');
  const [recent, setRecent] = useState<readonly string[]>([]);
  const [keys, setKeys] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  const sendLine = useCallback(
    (line: string) => {
      send(line);
      const said = line.trim();
      if (said !== '')
        setRecent((was) =>
          [said, ...was.filter((one) => one !== said)].slice(0, tuning().phoneRecentCommands)
        );
    },
    [send]
  );
  const submit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      sendLine(draft);
      setDraft('');
    },
    [draft, sendLine]
  );
  // Not blur-then-click: a key tapped must not close the keyboard.
  const keepFocus = (event: { preventDefault(): void }) => event.preventDefault();
  return (
    <div className="phone-typing" data-open={open ? 'true' : undefined}>
      <div className="phone-sheet-scrim" onClick={onClose} role="presentation" />
      <form className="phone-typing-sheet phone-glass" onSubmit={submit}>
        <span aria-hidden="true" className="phone-grab" />
        <div className="phone-capsule">
          <input
            aria-label={t('phone.dock.fieldAria')}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            enterKeyHint="send"
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t('phone.dock.placeholder')}
            ref={field}
            spellCheck={false}
            value={draft}
          />
          <button aria-label={t('phone.dock.send')} className="phone-send" type="submit">
            ➤
          </button>
        </div>
        {recent.length > 0 && (
          <div aria-label={t('phone.typing.recentAria')} className="phone-chips" role="group">
            {recent.map((line) => (
              <button
                key={line}
                onClick={() => sendLine(line)}
                onMouseDown={keepFocus}
                type="button"
              >
                {line}
              </button>
            ))}
          </div>
        )}
        <label className="phone-switch">
          <input
            checked={keys}
            onChange={(event) => setKeys(event.target.checked)}
            type="checkbox"
          />
          <span>{t('phone.typing.keys')}</span>
        </label>
        {keys && (
          <div aria-label={t('phone.dock.chipsAria')} className="phone-keys" role="group">
            {PHONE_CHIPS.map((chip) => (
              <button
                key={chip}
                onClick={() => sendLine(chip)}
                onMouseDown={keepFocus}
                type="button"
              >
                {chip}
              </button>
            ))}
          </div>
        )}
      </form>
    </div>
  );
}

export default memo(PhoneTyping);
