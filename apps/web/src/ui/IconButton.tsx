import type { ReactNode } from 'react';
import { Button, type ButtonProps } from './Button.js';
import { Tooltip } from './Tooltip.js';

export type IconButtonProps = Omit<ButtonProps, 'children' | 'aria-label'> & {
  /** The accessible name, also shown as the tooltip. */
  readonly label: string;
  readonly icon: ReactNode;
};

/** A square button with only an icon: named by `label`, which its tooltip repeats. */
export function IconButton({ label, icon, className, ...rest }: IconButtonProps) {
  return (
    <Tooltip text={label}>
      <Button aria-label={label} className={`button--icon ${className ?? ''}`.trim()} {...rest}>
        {icon}
      </Button>
    </Tooltip>
  );
}
