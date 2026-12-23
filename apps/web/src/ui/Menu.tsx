import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import type { ReactElement } from 'react';

/** A menu entry: runs `onSelect`, or follows `href` (a real link, so it opens in a new tab too). */
export type MenuItem =
  | { readonly id: string; readonly label: string; readonly onSelect: () => void }
  | { readonly id: string; readonly label: string; readonly href: string };

/** A dropdown menu opened by `trigger` (a Button); arrow keys move, Escape closes. */
export function Menu({ trigger, items }: { trigger: ReactElement; items: readonly MenuItem[] }) {
  return (
    <RadixMenu.Root>
      <RadixMenu.Trigger asChild>{trigger}</RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content className="menu" align="end" sideOffset={4}>
          {items.map((item) =>
            'href' in item ? (
              <RadixMenu.Item key={item.id} className="menu__item" asChild>
                <a href={item.href}>{item.label}</a>
              </RadixMenu.Item>
            ) : (
              <RadixMenu.Item key={item.id} className="menu__item" onSelect={item.onSelect}>
                {item.label}
              </RadixMenu.Item>
            ),
          )}
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}
