import { Workbook } from '@livetables/contracts';
import sample from './fixtures/sample-workbook.json';

/**
 * The sample workbook opened in development: two linked tables, Prices and Order. Each Order
 * line total is a schema that reads a unit price from Prices (cellRef) and multiplies it by the
 * quantity (math); the Total row adds the line totals. Validated by the contracts on load, so a
 * broken fixture fails at once.
 */
export const sampleWorkbook: Workbook = Workbook.parse(sample);
