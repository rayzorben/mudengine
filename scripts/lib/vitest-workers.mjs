/**
 * How many workers a vitest run starts, for both configs. Several sessions
 * test at once on one machine, and one worker a core each filled it
 * (2026-12-29: 140 processes, 24 GB).
 */
export const WORKERS = { maxWorkers: 4, minWorkers: 1 };
