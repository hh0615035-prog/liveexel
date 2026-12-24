// Saving the selected nodes as a custom block: a new block with a name, or a new version of a
// block of the workbook (its saved versions stay as they are, and nodes keep using them).
import { maxNameLength, type CustomBlock } from '@livetables/contracts';
import { useState } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import { SelectField, TextField } from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';

/** What the dialog asks for: a new block's name, or the block that gets a new version. */
export type SaveBlockChoice =
  | { readonly kind: 'new'; readonly name: string }
  | { readonly kind: 'version'; readonly block: CustomBlock };

export interface SaveBlockDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** How many nodes are selected. */
  readonly count: number;
  readonly blocks: readonly CustomBlock[];
  /** Why the last try failed, in words. */
  readonly error: string | undefined;
  readonly onSubmit: (choice: SaveBlockChoice) => void;
}

const NEW = '';

export function SaveBlockDialog({
  open,
  onOpenChange,
  count,
  blocks,
  error,
  onSubmit,
}: SaveBlockDialogProps) {
  const { t } = useI18n();
  const [target, setTarget] = useState(NEW);
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const block = blocks.find((candidate) => candidate.id === target);
  const trimmed = name.trim();
  const nameError =
    !tried || block !== undefined
      ? undefined
      : trimmed === ''
        ? t('table.name.required')
        : trimmed.length > maxNameLength
          ? t('table.name.tooLong', { max: maxNameLength })
          : undefined;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('schema.saveBlock.title')}
      description={t('schema.saveBlock.description', { count })}
      submitLabel={t('schema.saveBlock.submit')}
      cancelLabel={t('dialog.cancel')}
      onSubmit={() => {
        setTried(true);
        if (block !== undefined) onSubmit({ kind: 'version', block });
        else if (trimmed !== '' && trimmed.length <= maxNameLength) {
          onSubmit({ kind: 'new', name: trimmed });
        }
      }}
    >
      <SelectField
        label={t('schema.saveBlock.target')}
        value={target}
        options={[
          { value: NEW, label: t('schema.saveBlock.new') },
          ...blocks.map((candidate) => ({
            value: candidate.id,
            label: t('schema.saveBlock.versionOf', {
              name: candidate.name,
              version: candidate.versions.length + 1,
            }),
          })),
        ]}
        onChange={setTarget}
      />
      {block === undefined ? (
        <TextField
          label={t('schema.saveBlock.name')}
          value={name}
          onChange={setName}
          error={nameError}
        />
      ) : null}
      {error === undefined ? null : (
        <p className="dialog__error" role="alert">
          {error}
        </p>
      )}
    </FormDialog>
  );
}
