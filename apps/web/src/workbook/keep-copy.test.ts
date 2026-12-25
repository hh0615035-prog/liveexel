import { CreatedWorkbook, maxNameLength } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { apiError, failed } from '../session/testing.js';
import { keepCopy } from './keep-copy.js';
import { sampleWorkbook } from './sample-workbook.js';
import { answered, fakeWorkbooksApi } from './server-testing.js';

describe('keepCopy', () => {
  it('stores the workbook as a new one under the new name, from revision 0', async () => {
    const stored: unknown[] = [];
    const server = fakeWorkbooksApi({
      create: (workbook) => {
        stored.push(workbook);
        return answered(CreatedWorkbook.parse({ id: 'wb-copy', name: workbook.name, revision: 0 }));
      },
    });
    const copy = { ...sampleWorkbook, revision: 9 };
    expect(await keepCopy(server.api, copy, 'Sample order (my copy)')).toEqual({
      ok: true,
      id: 'wb-copy',
    });
    expect(stored).toEqual([{ ...sampleWorkbook, name: 'Sample order (my copy)', revision: 0 }]);
  });

  it('cuts a long name to the longest allowed, never inside a character', async () => {
    const names: string[] = [];
    const server = fakeWorkbooksApi({
      create: (workbook) => {
        names.push(workbook.name);
        return answered(CreatedWorkbook.parse({ id: 'wb-copy', name: workbook.name, revision: 0 }));
      },
    });
    await keepCopy(server.api, sampleWorkbook, `${'a'.repeat(maxNameLength - 1)}😀 (my copy)`);
    expect(names).toEqual(['a'.repeat(maxNameLength - 1)]);
  });

  it('reports why the copy could not be stored', async () => {
    const forbidden = apiError('FORBIDDEN', 'errors.auth.forbidden');
    const server = fakeWorkbooksApi({ create: () => Promise.resolve(failed(forbidden, 403)) });
    expect(await keepCopy(server.api, sampleWorkbook, 'Copy')).toEqual({
      ok: false,
      error: forbidden,
    });
  });
});
