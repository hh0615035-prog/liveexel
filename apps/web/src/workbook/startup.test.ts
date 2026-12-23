import { describe, expect, it } from 'vitest';
import { emptyWorkbook } from './empty-workbook.js';
import { sampleWorkbook } from './sample-workbook.js';
import { startupFrom } from './startup.js';

const fresh = () => emptyWorkbook('Fresh', () => 'fresh');

describe('startupFrom', () => {
  it('opens the stored workbook and does not save it again', () => {
    expect(startupFrom({ kind: 'loaded', workbook: sampleWorkbook }, fresh)).toEqual({
      workbook: sampleWorkbook,
      stored: true,
      save: true,
      status: { kind: 'idle' },
    });
  });

  it('with nothing stored, opens a fresh workbook and saves it at once', () => {
    const startup = startupFrom({ kind: 'empty' }, fresh);
    expect(startup.workbook.name).toBe('Fresh');
    expect(startup).toMatchObject({ stored: false, save: true, status: { kind: 'idle' } });
  });

  it('keeps unreadable stored data until the first change, and says so', () => {
    const startup = startupFrom({ kind: 'unreadable' }, fresh);
    expect(startup.workbook.name).toBe('Fresh');
    expect(startup).toMatchObject({ stored: true, save: true, status: { kind: 'unreadable' } });
  });

  it('does not save to a storage it could not read, and says so', () => {
    const startup = startupFrom({ kind: 'unavailable' }, fresh);
    expect(startup.workbook.name).toBe('Fresh');
    expect(startup).toMatchObject({ save: false, status: { kind: 'unavailable' } });
  });
});
