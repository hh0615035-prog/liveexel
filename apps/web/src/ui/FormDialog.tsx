import * as RadixDialog from '@radix-ui/react-dialog';
import type { FormEvent, ReactNode } from 'react';
import { Button } from './Button.js';

export interface FormDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly submitLabel: string;
  readonly cancelLabel: string;
  /** Called on submit (the button or Enter in a field); the dialog stays open until closed. */
  readonly onSubmit: () => void;
  /** Disables the submit button (the form cannot be sent as it is). */
  readonly submitDisabled?: boolean;
  readonly children?: ReactNode;
}

/**
 * A modal dialog with a form: fields, then Cancel and a primary submit button. Traps focus,
 * closes with Escape and Cancel, and returns focus to what opened it.
 */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  cancelLabel,
  onSubmit,
  submitDisabled = false,
  children,
}: FormDialogProps) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!submitDisabled) onSubmit();
  };
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="dialog__overlay" />
        <RadixDialog.Content className="dialog__content">
          <RadixDialog.Title className="dialog__title">{title}</RadixDialog.Title>
          <RadixDialog.Description className="dialog__description">
            {description}
          </RadixDialog.Description>
          <form className="dialog__form" onSubmit={submit} noValidate>
            {children}
            <div className="dialog__footer">
              <RadixDialog.Close asChild>
                <Button>{cancelLabel}</Button>
              </RadixDialog.Close>
              <Button type="submit" variant="primary" disabled={submitDisabled}>
                {submitLabel}
              </Button>
            </div>
          </form>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
