import type { ComponentPropsWithRef } from 'react';

export type ButtonVariant = 'primary' | 'secondary';

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  readonly variant?: ButtonVariant;
};

/** A plain button (type="button" unless set). Takes a ref, so Radix triggers can wrap it. */
export function Button({
  variant = 'secondary',
  className,
  type = 'button',
  ...rest
}: ButtonProps) {
  const classes = ['button', variant === 'primary' ? 'button--primary' : '', className ?? '']
    .filter((name) => name !== '')
    .join(' ');
  return <button type={type} className={classes} {...rest} />;
}
