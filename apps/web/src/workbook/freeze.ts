/**
 * Freezes a value and everything inside it, so changing it in place throws (in strict mode)
 * instead of silently changing shared state. Children are frozen before their parent, so a
 * frozen object is known to be frozen all the way down and is skipped: freezing a new workbook
 * from applyOperation costs only the parts that changed, since unchanged parts are shared.
 */
export const deepFreeze = <T>(value: T): T => {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
};
