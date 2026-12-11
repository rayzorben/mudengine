/**
 * The longest delay `setTimeout` keeps: a signed 32-bit count of milliseconds.
 * Past about 24.8 days Node takes a delay as 1ms, so a wait read from a file
 * or from the realm is held under it.
 */
export const LONGEST_TIMER_MS = 2 ** 31 - 1;
