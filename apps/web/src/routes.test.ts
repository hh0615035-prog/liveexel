import { describe, expect, it } from 'vitest';
import { draftsPath, isPublicViewPath, serverPageOf, workbookPath } from './routes.js';

describe('serverPageOf', () => {
  it.each([
    ['/', { kind: 'list' }],
    ['', { kind: 'list' }],
    ['/design', { kind: 'design' }],
    ['/design/', { kind: 'design' }],
    ['/secrets', { kind: 'secrets' }],
    ['/secrets/', { kind: 'secrets' }],
    ['/secrets/x', { kind: 'list' }],
    ['/members', { kind: 'members' }],
    ['/members/', { kind: 'members' }],
    ['/members/u_1', { kind: 'list' }],
    ['/invitation', { kind: 'invitation' }],
    ['/invitation/', { kind: 'invitation' }],
    ['/invitations', { kind: 'list' }],
    ['/workbooks/wb-1', { kind: 'workbook', id: 'wb-1' }],
    ['/workbooks/wb-1/', { kind: 'workbook', id: 'wb-1' }],
    ['/workbooks/a%20b', { kind: 'workbook', id: 'a b' }],
    ['/workbooks/', { kind: 'list' }],
    ['/workbooks/wb-1/x', { kind: 'list' }],
    ['/workbooks/wb-1/drafts', { kind: 'drafts', id: 'wb-1' }],
    ['/workbooks/wb-1/drafts/', { kind: 'drafts', id: 'wb-1' }],
    ['/workbooks/drafts', { kind: 'workbook', id: 'drafts' }],
    ['/workbooks//drafts', { kind: 'list' }],
    ['/workbooks/a/b/drafts', { kind: 'list' }],
    ['/workbooks/wb-1/drafts/x', { kind: 'list' }],
    ['/workbooks/%E0%A4%A', { kind: 'list' }],
    ['/unknown', { kind: 'list' }],
  ])('%s → %o', (path, page) => {
    expect(serverPageOf(path)).toEqual(page);
  });
});

describe('workbookPath', () => {
  it('encodes the ID, and reads back to it', () => {
    expect(workbookPath('wb-1')).toBe('/workbooks/wb-1');
    expect(workbookPath('a/b c')).toBe('/workbooks/a%2Fb%20c');
    expect(serverPageOf(workbookPath('a/b c'))).toEqual({ kind: 'workbook', id: 'a/b c' });
  });
});

describe('draftsPath', () => {
  it("is the workbook's review screen, and reads back to it", () => {
    expect(draftsPath('wb-1')).toBe('/workbooks/wb-1/drafts');
    expect(serverPageOf(draftsPath('a/b c'))).toEqual({ kind: 'drafts', id: 'a/b c' });
  });
});

describe('isPublicViewPath', () => {
  it.each([
    ['/view', true],
    ['/view/', true],
    ['/view/x', false],
    ['/views', false],
    ['/', false],
    ['/workbooks/view', false],
  ])('%s → %s', (path, expected) => {
    expect(isPublicViewPath(path)).toBe(expected);
  });
});
