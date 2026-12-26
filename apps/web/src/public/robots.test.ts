import { PUBLIC_ROBOTS } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { addRobotsMeta, type RobotsDocument } from './robots.js';

const fakeDocument = (existing: boolean) => {
  const appended: { name: string; content: string }[] = [];
  const doc: RobotsDocument = {
    head: {
      querySelector: () => (existing ? {} : null),
      append: (node) => {
        appended.push(node as unknown as { name: string; content: string });
      },
    },
    createElement: () => ({ name: '', content: '' }) as unknown as HTMLMetaElement,
  };
  return { doc, appended };
};

describe('addRobotsMeta', () => {
  it('asks search engines not to list, follow or keep the page', () => {
    const { doc, appended } = fakeDocument(false);
    addRobotsMeta(doc);
    expect(appended).toEqual([{ name: 'robots', content: PUBLIC_ROBOTS }]);
    expect(PUBLIC_ROBOTS).toContain('noindex');
  });

  it('adds no second tag', () => {
    const { doc, appended } = fakeDocument(true);
    addRobotsMeta(doc);
    expect(appended).toEqual([]);
  });
});
