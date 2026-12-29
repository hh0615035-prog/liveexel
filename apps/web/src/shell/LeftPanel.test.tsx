import { CustomBlock, type Workbook } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate } from '../i18n/translate.js';
import { EMPTY_SCHEMA, newNode } from '../schema-editor/graph.js';
import { WorkbookProvider } from '../workbook/WorkbookProvider.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity } from '../workbook/test-kit.js';
import { BlockList } from './LeftPanel.js';

const constant = newNode(EMPTY_SCHEMA, 'constant');
if (constant === undefined) throw new Error('no constant block');

const version = (number: number) => ({
  version: number,
  inputs: [],
  outputs: [{ key: 'value', type: 'any', source: { nodeId: constant.id, port: 'value' } }],
  body: { ...EMPTY_SCHEMA, nodes: [constant] },
});

const render = (workbook: Workbook) =>
  renderToStaticMarkup(
    <I18nProvider locale="en">
      <WorkbookProvider store={createWorkbookStore(workbook, counterIdentity())}>
        <BlockList />
      </WorkbookProvider>
    </I18nProvider>,
  );

describe('the Blocks tab', () => {
  it('lists the workbook’s custom blocks with their latest version', () => {
    const block = CustomBlock.parse({
      id: 'four',
      name: 'Four <b>',
      versions: [version(1), version(2)],
    });
    const html = render({ ...sampleWorkbook, customBlocks: [block] });
    expect(html).toContain(translate('en', 'leftPanel.blocks.list'));
    expect(html).toContain('Four &lt;b&gt;');
    expect(html).toContain(translate('en', 'schema.blockInfo.custom', { version: 2 }));
    expect(html).not.toContain(translate('en', 'leftPanel.blocks.empty'));
  });

  it('says so when there are none', () => {
    expect(render(sampleWorkbook)).toContain(translate('en', 'leftPanel.blocks.empty'));
  });
});
