import { describe, expect, it } from 'vitest';
import { WorkbookId } from '@livetables/contracts';
import { isEmptyQueue, memoryQueueStorage, readQueue } from './offline-queue.js';
import { SAMPLE_ID, counterKeys } from './server-testing.js';
import { renamePrices, setQuantity } from './test-kit.js';

const key = counterKeys()();
const OTHER = WorkbookId.parse('other-workbook');
const queued = {
  workbookId: SAMPLE_ID,
  revision: 3,
  sending: { key, operations: [setQuantity('2', '4')] },
  waiting: [renamePrices('Prices', 'Price list')],
};

describe('readQueue', () => {
  it('reads a stored queue, checked against the contracts', () => {
    expect(readQueue(structuredClone(queued), SAMPLE_ID)).toEqual(queued);
    expect(readQueue({ ...queued, sending: null, waiting: [] }, SAMPLE_ID)).toEqual({
      ...queued,
      sending: null,
      waiting: [],
    });
  });

  it("rejects another workbook's queue and damaged data", () => {
    expect(readQueue(queued, OTHER)).toBeUndefined();
    expect(readQueue(undefined, SAMPLE_ID)).toBeUndefined();
    expect(readQueue([], SAMPLE_ID)).toBeUndefined();
    expect(readQueue({ ...queued, revision: 1.5 }, SAMPLE_ID)).toBeUndefined();
    expect(readQueue({ ...queued, revision: -1 }, SAMPLE_ID)).toBeUndefined();
    expect(readQueue({ ...queued, waiting: [{ kind: 'nope' }] }, SAMPLE_ID)).toBeUndefined();
    expect(readQueue({ ...queued, waiting: 'x' }, SAMPLE_ID)).toBeUndefined();
    expect(readQueue({ ...queued, sending: { key: 'short', operations: [] } }, SAMPLE_ID)).toBe(
      undefined,
    );
    expect(readQueue({ ...queued, sending: { key, operations: [] } }, SAMPLE_ID)).toBe(undefined);
  });
});

describe('isEmptyQueue', () => {
  it('is empty with nothing sending and nothing waiting', () => {
    expect(isEmptyQueue({ ...queued, sending: null, waiting: [] })).toBe(true);
    expect(isEmptyQueue({ ...queued, waiting: [] })).toBe(false);
    expect(isEmptyQueue({ ...queued, sending: null })).toBe(false);
  });
});

describe('memoryQueueStorage', () => {
  it('keeps copies, one queue per workbook, and removes them', async () => {
    const memory = memoryQueueStorage();
    await memory.storage.save(queued);
    const loaded = await memory.storage.load(SAMPLE_ID);
    expect(loaded).toEqual(queued);
    expect(loaded).not.toBe(memory.peek(SAMPLE_ID));
    expect(await memory.storage.load(OTHER)).toBeUndefined();
    await memory.storage.remove(SAMPLE_ID);
    expect(memory.peek(SAMPLE_ID)).toBeUndefined();
    expect(memory.writes).toBe(2);
  });
});
