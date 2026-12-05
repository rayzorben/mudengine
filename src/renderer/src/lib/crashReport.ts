/**
 * Where the error screen sends what threw. A browser tab's web link takes it
 * to `logs/web.log` (`RpcCrash`); the desktop window has its own console, so
 * it sets nothing here and the error stays where its devtools show it.
 */
import { CRASH_CHARS, type RpcCrash } from '@shared/rpc';

export type CrashSink = (crash: RpcCrash) => void;

let sink: CrashSink | null = null;

/** The web bridge's link, once it is open. */
export function setCrashSink(next: CrashSink | null): void {
  sink = next;
}

/** What threw, cut to the lengths the client takes, to whoever takes it. */
export function reportCrash(error: unknown, components: string): void {
  const cut = (text: string) => text.slice(0, CRASH_CHARS);
  const thrown = error instanceof Error ? error : null;
  sink?.({
    k: 'crash',
    message: cut(thrown?.message ?? String(error)),
    stack: cut(thrown?.stack ?? ''),
    components: cut(components)
  });
}
