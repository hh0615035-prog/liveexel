// Public view pages must stay out of search engines (P40): the API sends X-Robots-Tag with every
// public answer, and the page itself carries the robots meta tag. Built with DOM methods only.
import { PUBLIC_ROBOTS } from '@livetables/contracts';

/** The part of `document` this needs (a fake in tests). */
export interface RobotsDocument {
  readonly head: { querySelector: (selector: string) => unknown; append: (node: Node) => void };
  readonly createElement: (tag: 'meta') => HTMLMetaElement;
}

/** Adds `<meta name="robots" content="noindex, nofollow, noarchive">` unless one is there. */
export const addRobotsMeta = (doc: RobotsDocument): void => {
  if (doc.head.querySelector('meta[name="robots"]') !== null) return;
  const meta = doc.createElement('meta');
  meta.name = 'robots';
  meta.content = PUBLIC_ROBOTS;
  doc.head.append(meta);
};
