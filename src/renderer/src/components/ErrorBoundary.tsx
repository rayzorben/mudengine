/**
 * The renderer's last line: a render error must not cost four characters.
 *
 * `guardTheProcess()` keeps the *main* process up when something throws, but
 * React unmounts the whole tree when a render throws, and an unmounted tree
 * is a white window with every session still silently connected behind it.
 * This boundary is the renderer's half of the same promise: say what broke,
 * say out loud that the characters are still up — they live in main, not
 * here — and offer the redraw. It reports through console.error, and a
 * browser tab also sends it to `logs/web.log` (`reportCrash`), since a phone's
 * console is out of reach.
 *
 * A card is drawn inside one too (`cardElement`), with `fallback` saying the
 * card broke in the card's place, so one card that throws on a value it did
 * not expect leaves the rail, the tabs and every other card working.
 *
 * A class component because error boundaries still have no hook equivalent.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { errorMessage } from '@shared/values';
import { reportCrash } from '../lib/crashReport';
import { t } from '../lib/i18n';

interface ErrorBoundaryProps {
  children: ReactNode;
  /** What is drawn in place of what threw, given a way to draw it again; the whole-window screen when absent. */
  fallback?: (message: string, retry: () => void) => ReactNode;
}

interface ErrorBoundaryState {
  message: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { message: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { message: errorMessage(error) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('[render] the renderer tree threw while drawing:', error, info.componentStack);
    reportCrash(error, info.componentStack ?? '');
  }

  private readonly retry = (): void => this.setState({ message: null });

  override render(): ReactNode {
    const { message } = this.state;
    if (message === null) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback(message, this.retry);
    return (
      <div className="crash-screen" role="alert">
        <div className="crash-panel">
          <h1>{t('app.errorBoundary.heading')}</h1>
          <p>{t('app.errorBoundary.body')}</p>
          <pre>{message}</pre>
          <button type="button" onClick={() => window.location.reload()}>
            {t('app.errorBoundary.reload')}
          </button>
        </div>
      </div>
    );
  }
}
