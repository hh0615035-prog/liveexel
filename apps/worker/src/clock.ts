// The worker's notion of "now": block runs see the time at minute precision, so every cell run in
// the same minute reads the same clock value and identical requests stay identical.
import { clockPrecisionMillis } from '@livetables/contracts';

/** The time `ms` (epoch milliseconds) rounded down to clockPrecisionMillis. */
export const atClockPrecision = (ms: number): Date =>
  new Date(Math.floor(ms / clockPrecisionMillis) * clockPrecisionMillis);
