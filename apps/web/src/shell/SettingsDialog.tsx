import { maxCpuCoresWithoutAnimations, minAnimationFramesPerSecond } from '@livetables/contracts';
import { useId } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import { LOCALES, type MessageKey } from '../i18n/translate.js';
import {
  DATA_FONTS,
  DATA_FONT_LABELS,
  DATA_FONT_SIZES,
  DENSITIES,
  DENSITY_LABELS,
  LOCALE_LABELS,
  pick,
  type Preferences,
} from '../preferences.js';
import {
  ANIMATION_SETTINGS,
  ANIMATION_SETTING_LABELS,
  MOTION_REASON_LABELS,
  type Motion,
} from '../motion.js';
import { Dialog } from '../ui/Dialog.js';

interface Option {
  readonly value: string;
  readonly label: string;
}

function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly Option[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export interface SettingsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly preferences: Preferences;
  readonly onPreferencesChange: (preferences: Preferences) => void;
  /** Whether the app animates now, and why not. */
  readonly motion: Motion;
}

/** Language, density, data font and animations. Changes apply at once. */
export function SettingsDialog({
  open,
  onOpenChange,
  preferences,
  onPreferencesChange,
  motion,
}: SettingsDialogProps) {
  const { t } = useI18n();
  const update = (change: Partial<Preferences>) => {
    onPreferencesChange({ ...preferences, ...change });
  };
  const named = <T extends string>(
    values: readonly T[],
    labels: Readonly<Record<T, MessageKey>>,
  ): Option[] => values.map((value) => ({ value, label: t(labels[value]) }));

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('settings.title')}
      description={t('settings.description')}
      closeLabel={t('settings.close')}
    >
      <SelectField
        label={t('settings.language')}
        value={preferences.locale}
        options={named(LOCALES, LOCALE_LABELS)}
        onChange={(value) => {
          const locale = pick(LOCALES, value);
          if (locale !== undefined) update({ locale });
        }}
      />
      <SelectField
        label={t('settings.density')}
        value={preferences.density}
        options={named(DENSITIES, DENSITY_LABELS)}
        onChange={(value) => {
          const density = pick(DENSITIES, value);
          if (density !== undefined) update({ density });
        }}
      />
      <SelectField
        label={t('settings.dataFont')}
        value={preferences.dataFont}
        options={named(DATA_FONTS, DATA_FONT_LABELS)}
        onChange={(value) => {
          const dataFont = pick(DATA_FONTS, value);
          if (dataFont !== undefined) update({ dataFont });
        }}
      />
      <SelectField
        label={t('settings.dataFontSize')}
        value={String(preferences.dataFontSize)}
        options={DATA_FONT_SIZES.map((size) => ({
          value: String(size),
          label: t('dataFont.size', { size }),
        }))}
        onChange={(value) => {
          const dataFontSize = pick(DATA_FONT_SIZES, value);
          if (dataFontSize !== undefined) update({ dataFontSize });
        }}
      />
      <SelectField
        label={t('settings.animations')}
        value={preferences.animations}
        options={named(ANIMATION_SETTINGS, ANIMATION_SETTING_LABELS)}
        onChange={(value) => {
          const animations = pick(ANIMATION_SETTINGS, value);
          if (animations !== undefined) update({ animations });
        }}
      />
      <p className="settings__note" role="status">
        {motion.animate
          ? t('animations.on')
          : t('animations.offBecause', {
              reason: t(MOTION_REASON_LABELS[motion.reason], {
                cores: maxCpuCoresWithoutAnimations,
                fps: minAnimationFramesPerSecond,
              }),
            })}
      </p>
    </Dialog>
  );
}
