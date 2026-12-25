// The "Test request" part of the httpGet block form: test values for the URL's placeholders, a
// button that runs the request once through the server's proxy, the status and a size-limited
// preview of the response, and "Save as sample" to keep it as the block's recorded sample.
// Shown only with a server (the proxy runs there); the secret is added on the server.
import type { ProxyTestResult } from '@livetables/contracts';
import { createContext, useContext, useState } from 'react';
import type { ApiFailure } from '../api/failure.js';
import type { ProxyApi } from '../api/proxy.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { TextField } from '../ui/Field.js';
import { testPlaceholders, testRequestOf, withSample, type HttpGetNode } from './http-test.js';

const ProxyContext = createContext<ProxyApi | undefined>(undefined);

/** Makes the API's proxy test route available to the schema editor. */
export const ProxyTesterProvider = ProxyContext.Provider;

/** The proxy test route, or undefined without a server. */
export const useProxyTester = (): ProxyApi | undefined => useContext(ProxyContext);

/** Where a test stands. */
export type HttpTestOutcome =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running' }
  | { readonly kind: 'done'; readonly result: ProxyTestResult; readonly saved: boolean }
  | { readonly kind: 'failed'; readonly error: ApiFailure };

export interface HttpTestProps {
  readonly node: HttpGetNode;
  readonly onNode: (node: HttpGetNode) => void;
  /** Overrides the provider (tests). */
  readonly tester?: ProxyApi | undefined;
  /** The starting state (tests). */
  readonly initial?: HttpTestOutcome;
}

export function HttpTest({ node, onNode, tester, initial = { kind: 'idle' } }: HttpTestProps) {
  const { t } = useI18n();
  const provided = useProxyTester();
  const api = tester ?? provided;
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [outcome, setOutcome] = useState<HttpTestOutcome>(initial);
  if (api === undefined) return null;

  const request = testRequestOf(node, values);
  const run = () => {
    if (request === null) return;
    setOutcome({ kind: 'running' });
    void api.test(request).then((answer) => {
      setOutcome(
        answer.ok
          ? { kind: 'done', result: answer.data, saved: false }
          : { kind: 'failed', error: answer.error },
      );
    });
  };

  const result = () => {
    switch (outcome.kind) {
      case 'idle':
      case 'running':
        return null;
      case 'failed':
        return <ErrorMessage error={outcome.error} />;
      case 'done': {
        const { result: answer } = outcome;
        const { sample } = answer;
        return (
          <>
            <p className="http-test__status">
              {t('schema.httpTest.status', {
                status: answer.status,
                type: t(`schema.httpTest.type.${answer.contentType}`),
              })}
            </p>
            <pre className="http-test__preview" aria-label={t('schema.httpTest.preview')}>
              {answer.preview}
            </pre>
            {answer.truncated ? (
              <p className="schema-panel__note">{t('schema.httpTest.truncated')}</p>
            ) : null}
            {sample === null ? (
              answer.truncated ? null : (
                <p className="schema-panel__note">{t('schema.httpTest.noSample')}</p>
              )
            ) : outcome.saved ? (
              <p className="schema-panel__note" role="status">
                {t('schema.httpTest.saved')}
              </p>
            ) : (
              <Button
                onClick={() => {
                  onNode(withSample(node, sample));
                  setOutcome({ ...outcome, saved: true });
                }}
              >
                {t('schema.httpTest.save')}
              </Button>
            )}
          </>
        );
      }
    }
  };

  return (
    <fieldset className="http-test">
      <legend>{t('schema.httpTest.title')}</legend>
      <p className="schema-panel__note">{t('schema.httpTest.intro')}</p>
      {testPlaceholders(node).map((name) => (
        <TextField
          key={name}
          label={t('schema.httpTest.value', { name })}
          value={values[name] ?? ''}
          onChange={(value) => {
            setValues({ ...values, [name]: value });
          }}
        />
      ))}
      {request === null ? (
        <p className="schema-panel__note">{t('schema.httpTest.needsSecret')}</p>
      ) : null}
      <Button disabled={request === null || outcome.kind === 'running'} onClick={run}>
        {outcome.kind === 'running' ? t('schema.httpTest.running') : t('schema.httpTest.run')}
      </Button>
      {result()}
    </fieldset>
  );
}
