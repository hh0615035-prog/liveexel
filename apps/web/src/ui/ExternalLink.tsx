import type { ReactNode } from 'react';

/**
 * A link to another site, opened in a new tab with rel="noopener noreferrer": the other page
 * gets no handle on this one (window.opener) and no referrer. Only for addresses already checked
 * to be http or https (see `safeHref`).
 */
export function ExternalLink({
  href,
  className,
  onClick,
  children,
}: {
  readonly href: string;
  readonly className?: string;
  readonly onClick?: () => void;
  readonly children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      {...(className === undefined ? {} : { className })}
      {...(onClick === undefined ? {} : { onClick })}
    >
      {children}
    </a>
  );
}
