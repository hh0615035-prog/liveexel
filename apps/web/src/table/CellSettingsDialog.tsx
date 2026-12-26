// The cell settings panel of a live cell (P36): its schedule (none, every N seconds or minutes, or
// daily at a local time in a time zone), pause and resume, running on a changed dependency, and
// the change threshold of its values from an external API. With a server, also whether webhooks
// may run it and its webhook URLs (P37). The table view stores the result with a setCellSettings
// operation (one undo step); webhook URLs are created and revoked on the server at once.
import {
  defaultChangeThresholdPercent,
  type CellId,
  type CellSettings,
  type WorkbookId,
} from '@livetables/contracts';
import type { WebhooksApi } from '../api/webhooks.js';
import { useState } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import { CheckboxField, NumberField, SelectField, TextField } from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';
import { WebhookSection } from '../webhooks/WebhookSection.js';
import {
  INTERVAL_UNITS,
  SCHEDULE_KINDS,
  formOfSettings,
  minIntervalIn,
  settingsOfForm,
  type CellSettingsForm,
  type CellSettingsProblem,
} from './cell-settings.js';

const SCHEDULE_LABELS: Readonly<Record<CellSettingsForm['scheduleKind'], MessageKey>> = {
  none: 'table.cellSettings.schedule.none',
  interval: 'table.cellSettings.schedule.interval',
  daily: 'table.cellSettings.schedule.daily',
};

const UNIT_LABELS: Readonly<Record<CellSettingsForm['intervalUnit'], MessageKey>> = {
  seconds: 'table.cellSettings.unit.seconds',
  minutes: 'table.cellSettings.unit.minutes',
};

/** Upper bound of the interval field (a year in seconds); the contracts set no maximum. */
const MAX_INTERVAL_AMOUNT = 31_536_000;

export function CellSettingsDialog({
  cellName,
  initial,
  timeZone,
  webhooks,
  onSubmit,
  onClose,
}: {
  /** The cell's position, as the dialog names it. */
  readonly cellName: string;
  readonly initial: CellSettings | undefined;
  /** The browser's time zone: where a new daily schedule starts. */
  readonly timeZone: string;
  /** The server's webhook routes for this cell; absent without a server. */
  readonly webhooks?:
    | { readonly api: WebhooksApi; readonly workbookId: WorkbookId; readonly cellId: CellId }
    | undefined;
  readonly onSubmit: (settings: CellSettings) => void;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const [form, setForm] = useState(() => formOfSettings(initial, timeZone));
  const [problems, setProblems] = useState<readonly CellSettingsProblem[]>([]);
  const update = (patch: Partial<CellSettingsForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setProblems([]);
  };
  const errorOf = (problem: CellSettingsProblem, message: string) =>
    problems.includes(problem) ? message : undefined;
  const pick = <T extends string>(options: readonly T[], value: string, fallback: T): T =>
    options.find((option) => option === value) ?? fallback;

  return (
    <FormDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('table.cellSettings.title', { cell: cellName })}
      description={t('table.cellSettings.description')}
      submitLabel={t('dialog.apply')}
      cancelLabel={t('dialog.cancel')}
      onSubmit={() => {
        const result = settingsOfForm(form, initial);
        if (result.ok) onSubmit(result.settings);
        else setProblems(result.problems);
      }}
    >
      <SelectField
        label={t('table.cellSettings.schedule')}
        value={form.scheduleKind}
        options={SCHEDULE_KINDS.map((value) => ({ value, label: t(SCHEDULE_LABELS[value]) }))}
        onChange={(value) => {
          update({ scheduleKind: pick(SCHEDULE_KINDS, value, 'none') });
        }}
      />
      {form.scheduleKind === 'interval' ? (
        <>
          <NumberField
            label={t('table.cellSettings.every')}
            value={form.intervalAmount}
            min={minIntervalIn(form.intervalUnit)}
            max={MAX_INTERVAL_AMOUNT}
            onChange={(intervalAmount) => {
              update({ intervalAmount });
            }}
            error={errorOf(
              'interval',
              t('table.cellSettings.error.interval', { seconds: minIntervalIn('seconds') }),
            )}
          />
          <SelectField
            label={t('table.cellSettings.unit')}
            value={form.intervalUnit}
            options={INTERVAL_UNITS.map((value) => ({ value, label: t(UNIT_LABELS[value]) }))}
            onChange={(value) => {
              update({ intervalUnit: pick(INTERVAL_UNITS, value, 'minutes') });
            }}
          />
        </>
      ) : null}
      {form.scheduleKind === 'daily' ? (
        <>
          <TextField
            label={t('table.cellSettings.time')}
            type="time"
            value={form.time}
            onChange={(time) => {
              update({ time });
            }}
            error={errorOf('time', t('table.cellSettings.error.time'))}
          />
          <TextField
            label={t('table.cellSettings.timeZone')}
            value={form.timeZone}
            onChange={(value) => {
              update({ timeZone: value });
            }}
            error={errorOf('timeZone', t('table.cellSettings.error.timeZone'))}
          />
        </>
      ) : null}
      <CheckboxField
        label={t('table.cellSettings.paused')}
        checked={form.paused}
        onChange={(paused) => {
          update({ paused });
        }}
      />
      <CheckboxField
        label={t('table.cellSettings.trigger')}
        checked={form.triggerOnDependencyChange}
        onChange={(triggerOnDependencyChange) => {
          update({ triggerOnDependencyChange });
        }}
      />
      <TextField
        label={t('table.cellSettings.threshold', { percent: defaultChangeThresholdPercent })}
        value={form.threshold}
        onChange={(threshold) => {
          update({ threshold });
        }}
        error={errorOf('threshold', t('table.cellSettings.error.threshold'))}
      />
      {webhooks === undefined ? null : (
        <>
          <CheckboxField
            label={t('table.cellSettings.webhookTrigger')}
            checked={form.webhookTrigger}
            onChange={(webhookTrigger) => {
              update({ webhookTrigger });
            }}
          />
          <WebhookSection
            api={webhooks.api}
            workbookId={webhooks.workbookId}
            cellId={webhooks.cellId}
          />
        </>
      )}
    </FormDialog>
  );
}
