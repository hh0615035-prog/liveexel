import { describe, expect, it } from 'vitest';
import { translate, type Translate } from '../i18n/translate.js';
import { directionWord, flowLabels } from './flow-labels.js';

const t: Translate = (key, params) => translate('en', key, params);
const es: Translate = (key, params) => translate('es', key, params);

describe('React Flow screen reader texts', () => {
  it('names each direction, and passes an unknown one through', () => {
    expect(directionWord('up', t)).toBe(t('flowA11y.direction.up'));
    expect(directionWord('left', es)).toBe(es('flowA11y.direction.left'));
    expect(directionWord('sideways', t)).toBe('sideways');
    expect(directionWord('toString', t)).toBe('toString');
  });

  it('gives every text in the app’s language', () => {
    const labels = flowLabels(es);
    expect(labels['controls.zoomIn.ariaLabel']).toBe(es('flowA11y.zoomIn'));
    expect(labels['handle.ariaLabel']).toBe(es('flowA11y.handle'));
    expect(labels['node.a11yDescription.default']).toBe(es('flowA11y.node'));
    expect(labels['edge.a11yDescription.default']).toBe(es('flowA11y.edge'));
    for (const value of Object.values(labels)) {
      if (typeof value === 'string') expect(value).not.toMatch(/^flowA11y\./);
    }
  });

  it('says where a moved block went', () => {
    const moved = flowLabels(t)['node.a11yDescription.ariaLiveMessage'];
    expect(moved({ direction: 'down', x: 10, y: 20 })).toBe(
      t('flowA11y.moved', { direction: t('flowA11y.direction.down'), x: 10, y: 20 }),
    );
  });
});
