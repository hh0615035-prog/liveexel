import { ErrorCode } from '@livetables/contracts';
import { useId, type CSSProperties, type ReactNode } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import {
  DENSITIES,
  DENSITY_LABELS,
  preferenceAttributes,
  type Preferences,
} from '../preferences.js';
import { WORKBOOK_PATH } from '../routes.js';
import { Button } from '../ui/Button.js';
import { Dialog } from '../ui/Dialog.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { Menu } from '../ui/Menu.js';
import { STATUSES, StatusBadge } from '../ui/StatusBadge.js';
import { Tabs } from '../ui/Tabs.js';
import { Tooltip } from '../ui/Tooltip.js';
import { EmptyState, ErrorState, LoadingState } from '../ui/states.js';
import { GridDemo } from './GridDemo.js';
import { tokensIn, type DesignToken, type TokenGroup } from './tokens.js';

/**
 * One error as the API would send it for each code, and a response that is no envelope at all
 * (an HTML error page), which shows as the generic message: raw bodies are never displayed.
 */
export const SAMPLE_ERRORS: readonly unknown[] = [
  ...ErrorCode.options.map((code) => ({
    code,
    message: 'errors.sample',
    requestId: `req_${code.toLowerCase()}_0001`,
  })),
  '<html><body>502 Bad Gateway</body></html>',
];

/** How a token is previewed: a style built from the token itself, never a copied value. */
const PREVIEWS: Readonly<Record<TokenGroup, (name: string, sample: string) => ReactNode>> = {
  colors: (name) => (
    <div
      className="design__swatch"
      style={
        name.startsWith('--shadow') ? { boxShadow: `var(${name})` } : { background: `var(${name})` }
      }
    />
  ),
  status: (name) => <div className="design__swatch" style={{ background: `var(${name})` }} />,
  spacing: (name) => <div className="design__space" style={{ width: `var(${name})` }} />,
  radii: (name) => <div className="design__radius" style={{ borderRadius: `var(${name})` }} />,
  typography: (name, sample) => {
    const style: CSSProperties = name.endsWith('-size')
      ? { fontSize: `var(${name})` }
      : { fontFamily: `var(${name})` };
    return (
      <span style={style} aria-hidden="true">
        {sample}
      </span>
    );
  },
  density: (name) => (
    <div className="design__space" style={{ width: `var(${name})`, height: `var(${name})` }} />
  ),
  motion: () => null,
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="design__section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function TokenTable({ group }: { group: TokenGroup }) {
  const { t } = useI18n();
  const preview = PREVIEWS[group];
  return (
    <table className="design__table">
      <thead>
        <tr>
          <th scope="col">{t('design.column.token')}</th>
          <th scope="col">{t('design.column.preview')}</th>
          <th scope="col">{t('design.column.use')}</th>
        </tr>
      </thead>
      <tbody>
        {tokensIn(group).map((token: DesignToken) => (
          <tr key={token.name}>
            <th scope="row">
              <code>{token.name}</code>
            </th>
            <td>{preview(token.name, t('design.typography.sample'))}</td>
            <td>{t(token.use, token.useParams)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const TOKEN_SECTIONS: readonly (readonly [TokenGroup, MessageKey])[] = [
  ['colors', 'design.section.colors'],
  ['status', 'design.section.status'],
  ['spacing', 'design.section.spacing'],
  ['radii', 'design.section.radii'],
  ['typography', 'design.section.typography'],
];

/** Every design token and shared component, for review in one place. */
export function DesignPage({ preferences }: { preferences: Preferences }) {
  const { t } = useI18n();
  return (
    <main className="design">
      <h1>{t('design.title')}</h1>
      <p>{t('design.intro')}</p>
      <p>
        <a href={WORKBOOK_PATH}>{t('design.back')}</a>
      </p>

      {TOKEN_SECTIONS.map(([group, title]) => (
        <Section key={group} title={t(title)}>
          <TokenTable group={group} />
          {group === 'typography' ? (
            <>
              <p>{t('design.typography.ui')}</p>
              <p className="data">{t('design.typography.data')}</p>
            </>
          ) : null}
        </Section>
      ))}

      <Section title={t('design.section.density')}>
        <TokenTable group="density" />
        <TokenTable group="motion" />
        <div className="design__row">
          {DENSITIES.map((density) => (
            <div
              key={density}
              className="design__density"
              {...preferenceAttributes({ ...preferences, density })}
            >
              <strong>{t(DENSITY_LABELS[density])}</strong>
              <div className="design__density-row data">{t('design.density.sample')}</div>
              <div className="design__density-row data">{t('design.density.sample')}</div>
              <Button>{t('design.components.secondary')}</Button>
            </div>
          ))}
        </div>
      </Section>

      <Section title={t('design.section.components')}>
        <h3>{t('design.components.buttons')}</h3>
        <div className="design__row">
          <Button variant="primary">{t('design.components.primary')}</Button>
          <Button>{t('design.components.secondary')}</Button>
        </div>

        <h3>{t('design.components.dialog')}</h3>
        <Dialog
          trigger={<Button>{t('design.components.openDialog')}</Button>}
          title={t('design.components.dialogTitle')}
          description={t('design.components.dialogBody')}
          closeLabel={t('settings.close')}
        />

        <h3>{t('design.components.menu')}</h3>
        <Menu
          trigger={<Button>{t('design.components.openMenu')}</Button>}
          items={[
            { id: 'first', label: t('design.components.menuFirst'), onSelect: () => undefined },
            { id: 'second', label: t('design.components.menuSecond'), onSelect: () => undefined },
          ]}
        />

        <h3>{t('design.components.tooltip')}</h3>
        <Tooltip text={t('design.components.tooltipText')}>
          <Button>{t('design.components.tooltipTrigger')}</Button>
        </Tooltip>

        <h3>{t('design.components.tabs')}</h3>
        <Tabs
          label={t('design.components.tabs')}
          tabs={[
            {
              value: 'one',
              label: t('design.components.tabOne'),
              content: <p>{t('design.components.tabOnePanel')}</p>,
            },
            {
              value: 'two',
              label: t('design.components.tabTwo'),
              content: <p>{t('design.components.tabTwoPanel')}</p>,
            },
          ]}
        />

        <h3>{t('design.components.status')}</h3>
        <div className="design__row">
          {STATUSES.map((status) => (
            <StatusBadge key={status} status={status} />
          ))}
        </div>
      </Section>

      <Section title={t('design.section.states')}>
        <h3>{t('design.states.loading')}</h3>
        <LoadingState />

        <h3>{t('design.states.empty')}</h3>
        <EmptyState message="design.states.emptyTitle" description="design.states.emptyBody">
          <Button variant="primary">{t('design.components.primary')}</Button>
        </EmptyState>

        <h3>{t('design.states.error')}</h3>
        <ErrorState error={SAMPLE_ERRORS[0]} onRetry={() => undefined} />

        <h3>{t('design.states.errorMessages')}</h3>
        <div className="design__errors">
          {SAMPLE_ERRORS.map((sample, index) => (
            <ErrorMessage key={String(index)} error={sample} />
          ))}
        </div>
      </Section>

      <Section title={t('design.section.grid')}>
        <GridDemo density={preferences.density} />
      </Section>
    </main>
  );
}
