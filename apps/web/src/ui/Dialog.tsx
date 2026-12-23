import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactElement, ReactNode } from 'react';
import { Button, type ButtonVariant } from './Button.js';

export interface DialogProps {
  readonly title: string;
  readonly description: string;
  readonly closeLabel: string;
  readonly children?: ReactNode;
  /** The element that opens the dialog (a Button); omit when `open` is controlled. */
  readonly trigger?: ReactElement;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /** Style of the close button: primary (the default) or secondary next to another action. */
  readonly closeVariant?: ButtonVariant;
}

/** A modal dialog: traps focus, closes with Escape, and returns focus to its trigger. */
export function Dialog({
  title,
  description,
  closeLabel,
  children,
  trigger,
  open,
  onOpenChange,
  closeVariant = 'primary',
}: DialogProps) {
  const state = {
    ...(open === undefined ? {} : { open }),
    ...(onOpenChange === undefined ? {} : { onOpenChange }),
  };
  return (
    <RadixDialog.Root {...state}>
      {trigger === undefined ? null : <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>}
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="dialog__overlay" />
        <RadixDialog.Content className="dialog__content">
          <RadixDialog.Title className="dialog__title">{title}</RadixDialog.Title>
          <RadixDialog.Description className="dialog__description">
            {description}
          </RadixDialog.Description>
          {children}
          <div className="dialog__footer">
            <RadixDialog.Close asChild>
              <Button variant={closeVariant}>{closeLabel}</Button>
            </RadixDialog.Close>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
