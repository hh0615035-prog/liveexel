/**
 * Ordering of stable IDs: plain UTF-16 code unit order. Never locale-aware, so the result is the
 * same on every machine, browser and server.
 */
export const compareIds = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Binary min-heap of IDs ordered by `compareIds`. Internal to the graph module. */
export class IdMinHeap<Id extends string> {
  readonly #items: Id[] = [];

  get size(): number {
    return this.#items.length;
  }

  push(id: Id): void {
    const items = this.#items;
    items.push(id);
    let child = items.length - 1;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      const parentId = items[parent] as Id;
      if (compareIds(parentId, id) <= 0) break;
      items[child] = parentId;
      child = parent;
    }
    items[child] = id;
  }

  /** Removes and returns the smallest ID, or `undefined` when empty. */
  pop(): Id | undefined {
    const items = this.#items;
    const top = items[0];
    const last = items.pop();
    if (top === undefined || last === undefined || items.length === 0) return top;

    let parent = 0;
    for (;;) {
      const left = parent * 2 + 1;
      if (left >= items.length) break;
      const right = left + 1;
      const leftId = items[left] as Id;
      const rightId = items[right];
      const [smaller, smallerId] =
        rightId !== undefined && compareIds(rightId, leftId) < 0
          ? [right, rightId]
          : [left, leftId];
      if (compareIds(last, smallerId) <= 0) break;
      items[parent] = smallerId;
      parent = smaller;
    }
    items[parent] = last;
    return top;
  }
}
