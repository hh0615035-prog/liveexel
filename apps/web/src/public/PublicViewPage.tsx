// The public view page (P40): what anyone with a public link sees, without signing in. The
// tables of the link (values and styles only) on a read-only canvas, the note that a user made
// them and that they are not financial advice, a language choice, and a Report button that
// sends an abuse report (after several reports from different visitors the link stops working).
// The token comes from the link's fragment; the page asks the API with no cookie.
import {
  AbuseReportReason,
  maxAbuseReportDetailsLength,
  type PublicLinkToken,
  type PublicView,
} from '@livetables/contracts';
import { useEffect, useState } from 'react';
import type { ApiFailure } from '../api/failure.js';
import type { PublicViewApi } from '../api/public-links.js';
import type { Size } from '../canvas/viewport.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { LOCALES, type Locale, type MessageKey } from '../i18n/translate.js';
import { LOCALE_LABELS } from '../preferences.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { SelectField, TextAreaField } from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';
import { EmptyState, ErrorState, LoadingState, type ScreenState } from '../ui/states.js';
import { PublicCanvas } from './PublicCanvas.js';

/** The page's content: the view, or why there is none (`invalid`: the link has no token). */
export type PublicPageState = ScreenState<PublicView> | { readonly status: 'invalid' };

/** What happened to the visitor's report. */
export type ReportStatus =
  | { readonly status: 'idle' }
  | { readonly status: 'sending' }
  | { readonly status: 'sent' }
  | { readonly status: 'failed'; readonly error: ApiFailure };

const REASON_LABELS: Readonly<Record<AbuseReportReason, MessageKey>> = {
  scam: 'publicView.report.reason.scam',
  spam: 'publicView.report.reason.spam',
  illegal: 'publicView.report.reason.illegal',
  personalData: 'publicView.report.reason.personalData',
  other: 'publicView.report.reason.other',
};

export interface PublicViewScreenProps {
  readonly state: PublicPageState;
  readonly report: ReportStatus;
  readonly locale: Locale;
  readonly onLocaleChange: (locale: Locale) => void;
  readonly onRetry: () => void;
  readonly onReport: () => void;
  /** The canvas size before it is measured (server rendering and tests). */
  readonly initialSize?: Size;
}

/** The page from its state (rendered without effects, so it is tested statically). */
export function PublicViewScreen({
  state,
  report,
  locale,
  onLocaleChange,
  onRetry,
  onReport,
  initialSize,
}: PublicViewScreenProps) {
  const { t } = useI18n();
  const ready = state.status === 'ready' ? state.data : undefined;
  return (
    <div className="public-view">
      <a className="skip-link" href="#main">
        {t('app.skipToMain')}
      </a>
      <header className="public-view__header">
        <p className="public-view__brand">{t('app.name')}</p>
        <h1 className="public-view__title">{ready?.name ?? t('publicView.title')}</h1>
        <span className="public-view__badge">{t('publicView.readOnly')}</span>
        <div className="public-view__actions">
          <SelectField
            label={t('publicView.language')}
            value={locale}
            options={LOCALES.map((value) => ({ value, label: t(LOCALE_LABELS[value]) }))}
            onChange={(value) => {
              const next = LOCALES.find((candidate) => candidate === value);
              if (next !== undefined) onLocaleChange(next);
            }}
          />
          {state.status === 'ready' ? (
            <Button
              disabled={report.status === 'sending' || report.status === 'sent'}
              onClick={onReport}
            >
              {t('publicView.report')}
            </Button>
          ) : null}
        </div>
      </header>
      <p className="public-view__note" role="note">
        {t('publicView.note')}
      </p>
      {report.status === 'sent' ? (
        <p className="public-view__status" role="status">
          {t('publicView.reported')}
        </p>
      ) : null}
      {report.status === 'failed' ? (
        <div className="public-view__status" role="alert">
          <ErrorMessage error={report.error} />
        </div>
      ) : null}
      <main className="public-view__body" id="main" tabIndex={-1}>
        {state.status === 'loading' ? <LoadingState message="publicView.loading" /> : null}
        {state.status === 'invalid' ? <EmptyState message="publicView.invalid" /> : null}
        {state.status === 'error' ? <ErrorState error={state.error} onRetry={onRetry} /> : null}
        {ready !== undefined && ready.tables.length === 0 ? (
          <EmptyState message="publicView.empty" />
        ) : null}
        {ready !== undefined && ready.tables.length > 0 ? (
          <PublicCanvas view={ready} {...(initialSize === undefined ? {} : { initialSize })} />
        ) : null}
      </main>
    </div>
  );
}

/** The report form: a reason and optional details. */
function ReportDialog({
  open,
  onOpenChange,
  onSubmit,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (reason: AbuseReportReason, details: string) => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState<AbuseReportReason>('scam');
  const [details, setDetails] = useState('');
  const tooLong = details.trim().length > maxAbuseReportDetailsLength;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('publicView.report.title')}
      description={t('publicView.report.description')}
      submitLabel={t('publicView.report.submit')}
      cancelLabel={t('dialog.cancel')}
      submitDisabled={tooLong}
      onSubmit={() => {
        if (!tooLong) onSubmit(reason, details.trim());
      }}
    >
      <SelectField
        label={t('publicView.report.reason')}
        value={reason}
        options={AbuseReportReason.options.map((value) => ({
          value,
          label: t(REASON_LABELS[value]),
        }))}
        onChange={(value) => {
          const parsed = AbuseReportReason.safeParse(value);
          if (parsed.success) setReason(parsed.data);
        }}
      />
      <TextAreaField
        label={t('publicView.report.details')}
        value={details}
        onChange={setDetails}
        rows={4}
        spellCheck
        error={
          tooLong
            ? t('publicView.report.detailsTooLong', { max: maxAbuseReportDetailsLength })
            : undefined
        }
      />
    </FormDialog>
  );
}

export interface PublicViewPageProps {
  readonly api: PublicViewApi;
  /** The link's token from its fragment; null when the link has none (or a broken one). */
  readonly token: PublicLinkToken | null;
  readonly locale: Locale;
  readonly onLocaleChange: (locale: Locale) => void;
}

/** The page with its requests. */
export function PublicViewPage({ api, token, locale, onLocaleChange }: PublicViewPageProps) {
  const [state, setState] = useState<PublicPageState>(
    token === null ? { status: 'invalid' } : { status: 'loading' },
  );
  const [attempt, setAttempt] = useState(0);
  const [report, setReport] = useState<ReportStatus>({ status: 'idle' });
  const [reporting, setReporting] = useState(false);

  useEffect(() => {
    if (token === null) return;
    let current = true;
    setState({ status: 'loading' });
    void api.view(token).then((result) => {
      if (!current) return;
      setState(
        result.ok
          ? { status: 'ready', data: result.data }
          : { status: 'error', error: result.error },
      );
    });
    return () => {
      current = false;
    };
  }, [api, token, attempt]);

  return (
    <>
      <PublicViewScreen
        state={state}
        report={report}
        locale={locale}
        onLocaleChange={onLocaleChange}
        onRetry={() => {
          setAttempt((n) => n + 1);
        }}
        onReport={() => {
          setReporting(true);
        }}
      />
      {token === null ? null : (
        <ReportDialog
          open={reporting}
          onOpenChange={setReporting}
          onSubmit={(reason, details) => {
            setReporting(false);
            setReport({ status: 'sending' });
            void api.report(token, { reason, details }).then((result) => {
              setReport(result.ok ? { status: 'sent' } : { status: 'failed', error: result.error });
            });
          }}
        />
      )}
    </>
  );
}
