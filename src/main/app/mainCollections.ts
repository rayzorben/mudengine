/**
 * Main's own collections as `HeapWatch` counts them, from `perf_hooks`. A
 * major collection marks everything alive, on this thread for most of it on a
 * four-core host, so how often one comes round is half of what it costs; the
 * other half is the heap's size, on the same line.
 */
import { constants, PerformanceObserver } from 'node:perf_hooks';

import type { CollectionCounts, CollectionsPort } from '../../shared/profiler';

export function mainCollections(): CollectionsPort {
  let observer: PerformanceObserver | null = null;
  const seen: CollectionCounts = { major: 0, minor: 0 };

  const stop = (): void => {
    observer?.disconnect();
    observer = null;
  };

  return {
    start: () => {
      stop();
      observer = new PerformanceObserver((list) => {
        // A `gc` entry's `detail.kind`, which the typings of this Node leave off the entry.
        for (const entry of list.getEntries() as Array<{ detail?: { kind?: number } }>) {
          const kind = entry.detail?.kind;
          if (kind === constants.NODE_PERFORMANCE_GC_MAJOR) seen.major += 1;
          else if (kind === constants.NODE_PERFORMANCE_GC_MINOR) seen.minor += 1;
        }
      });
      observer.observe({ entryTypes: ['gc'] });
    },
    counts: () => ({ ...seen }),
    stop
  };
}
