// React Flow's built-in screen reader texts, in the app's language.
import type { AriaLabelConfig } from '@xyflow/react';
import type { MessageKey, Translate } from '../i18n/translate.js';

const DIRECTIONS: Readonly<Record<string, MessageKey>> = {
  up: 'flowA11y.direction.up',
  down: 'flowA11y.direction.down',
  left: 'flowA11y.direction.left',
  right: 'flowA11y.direction.right',
};

/** A direction React Flow reports ("up", "down", …) in words. */
export const directionWord = (direction: string, t: Translate): string => {
  const key = Object.hasOwn(DIRECTIONS, direction) ? DIRECTIONS[direction] : undefined;
  return key === undefined ? direction : t(key);
};

export const flowLabels = (t: Translate): AriaLabelConfig => ({
  'node.a11yDescription.default': t('flowA11y.node'),
  'node.a11yDescription.keyboardDisabled': t('flowA11y.nodeNoKeys'),
  'node.a11yDescription.ariaLiveMessage': ({ direction, x, y }) =>
    t('flowA11y.moved', { direction: directionWord(direction, t), x, y }),
  'edge.a11yDescription.default': t('flowA11y.edge'),
  'controls.ariaLabel': t('flowA11y.controls'),
  'controls.zoomIn.ariaLabel': t('flowA11y.zoomIn'),
  'controls.zoomOut.ariaLabel': t('flowA11y.zoomOut'),
  'controls.fitView.ariaLabel': t('flowA11y.fitView'),
  'controls.interactive.ariaLabel': t('flowA11y.interactive'),
  'minimap.ariaLabel': t('flowA11y.minimap'),
  'handle.ariaLabel': t('flowA11y.handle'),
});
