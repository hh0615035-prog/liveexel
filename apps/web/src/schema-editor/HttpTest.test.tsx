import { RequestId, SchemaNode, SecretRef } from '@livetables/contracts';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProxyApi } from '../api/proxy.js';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translate, type MessageKey } from '../i18n/translate.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { ConfigEditor } from './ConfigEditor.js';
import { HttpTest, ProxyTesterProvider, type HttpTestOutcome } from './HttpTest.js';
import { testPlaceholders, testRequestOf, withSample, type HttpGetNode } from './http-test.js';

const t = (key: MessageKey, params?: Record<string, string | number>) =>
  translate('en', key, params);
const render = (content: ReactNode, locale: 'en' | 'ru' | 'es' = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <TooltipProvider>{content}</TooltipProvider>
    </I18nProvider>,
  );
const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

const httpGet = (config: object): HttpGetNode => {
  const node = SchemaNode.parse({
    id: 'n1',
    kind: 'httpGet',
    kindVersion: 1,
    inputs: [],
    outputs: [],
    config,
  });
  if (node.kind !== 'httpGet') throw new Error('not httpGet');
  return node;
};

const WEATHER = httpGet({
  urlTemplate: 'https://api.example.com/v1/weather?city={city}&units={units}',
  cacheTtlSeconds: 60,
});
const WITH_SECRET = httpGet({
  urlTemplate: 'https://api.example.com/v1/me',
  cacheTtlSeconds: 0,
  secretRef: 'sec_weather',
  headers: [{ name: 'X-Api-Key', value: '{secret}' }],
});

const tester: ProxyApi = { test: () => new Promise(() => undefined) };

const done = (result: object, saved = false): HttpTestOutcome => ({
  kind: 'done',
  saved,
  result: {
    status: 200,
    contentType: 'json',
    preview: '{\n  "temp": 21\n}',
    truncated: false,
    sample: { type: 'json', value: { temp: 21 } },
    ...result,
  },
});

describe('testRequestOf', () => {
  it('fills each placeholder with its test value, URL-encoded', () => {
    expect(testPlaceholders(WEATHER)).toEqual(['city', 'units']);
    expect(testRequestOf(WEATHER, { city: 'São Paulo&x=1' })).toEqual({
      url: 'https://api.example.com/v1/weather?city=S%C3%A3o%20Paulo%26x%3D1&units=',
    });
  });

  it('sends the secretRef and the header templates, never a secret', () => {
    expect(testRequestOf(WITH_SECRET, {})).toEqual({
      url: 'https://api.example.com/v1/me',
      secretRef: SecretRef.parse('sec_weather'),
      headers: [{ name: 'X-Api-Key', value: '{secret}' }],
    });
  });

  it('has nothing to send while the block still needs a secret', () => {
    const copied = httpGet({
      urlTemplate: 'https://api.example.com/v1/me',
      cacheTtlSeconds: 0,
      needsSecret: true,
    });
    expect(testRequestOf(copied, {})).toBeNull();
  });

  it('keeps a response as the block sample', () => {
    const sample = { type: 'json' as const, value: { temp: 21 } };
    expect(withSample(WEATHER, sample).config).toEqual({ ...WEATHER.config, sample });
  });
});

describe('HttpTest', () => {
  it('shows nothing without a server', () => {
    expect(render(<HttpTest node={WEATHER} onNode={() => undefined} />)).toBe('');
  });

  it('asks for a test value per placeholder and offers the button', () => {
    const html = render(<HttpTest node={WEATHER} onNode={() => undefined} tester={tester} />);
    expect(html).toContain(`<legend>${t('schema.httpTest.title')}</legend>`);
    expect(html).toContain(t('schema.httpTest.value', { name: 'city' }));
    expect(html).toContain(t('schema.httpTest.value', { name: 'units' }));
    expect(html).toContain(`>${t('schema.httpTest.run')}</button>`);
    expect(html).not.toContain('disabled');
  });

  it('turns the button off while the block needs a secret', () => {
    const copied = httpGet({
      urlTemplate: 'https://api.example.com/v1/me',
      cacheTtlSeconds: 0,
      needsSecret: true,
    });
    const html = render(<HttpTest node={copied} onNode={() => undefined} tester={tester} />);
    expect(html).toContain(t('schema.httpTest.needsSecret'));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>/);
  });

  it('shows the status, the preview as text, and the save button', () => {
    const html = render(
      <HttpTest
        node={WEATHER}
        onNode={() => undefined}
        tester={tester}
        initial={done({ preview: '<img src=x onerror=alert(1)>' })}
      />,
    );
    expect(html).toContain(
      t('schema.httpTest.status', { status: 200, type: t('schema.httpTest.type.json') }),
    );
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img');
    expect(html).toContain(`>${t('schema.httpTest.save')}</button>`);
  });

  it('says when the preview was cut and nothing can be saved', () => {
    const html = render(
      <HttpTest
        node={WEATHER}
        onNode={() => undefined}
        tester={tester}
        initial={done({ truncated: true, sample: null })}
      />,
    );
    expect(html).toContain(t('schema.httpTest.truncated'));
    expect(html).not.toContain(t('schema.httpTest.save'));
  });

  it('confirms a saved sample', () => {
    const html = render(
      <HttpTest node={WEATHER} onNode={() => undefined} tester={tester} initial={done({}, true)} />,
    );
    expect(html).toContain(t('schema.httpTest.saved'));
    expect(html).not.toContain(t('schema.httpTest.save'));
  });

  it('shows a failure in words', () => {
    const html = render(
      <HttpTest
        node={WEATHER}
        onNode={() => undefined}
        tester={tester}
        initial={{
          kind: 'failed',
          error: {
            code: 'VALIDATION',
            message: 'errors.proxy.blockedAddress',
            requestId: RequestId.parse('req_1'),
            details: { proxyError: 'BLOCKED_ADDRESS' },
          },
        }}
      />,
    );
    expect(html).toContain(t('errors.proxy.blockedAddress'));
  });

  it('is translated in every locale', () => {
    for (const locale of ['en', 'ru', 'es'] as const) {
      const html = render(
        <HttpTest node={WEATHER} onNode={() => undefined} tester={tester} initial={done({})} />,
        locale,
      );
      expect(leakedKeys(html)).toEqual([]);
    }
  });

  it('appears in the httpGet block form when a server is there', () => {
    const form = <ConfigEditor node={WEATHER} onNode={() => undefined} />;
    expect(render(form)).not.toContain(t('schema.httpTest.run'));
    expect(render(<ProxyTesterProvider value={tester}>{form}</ProxyTesterProvider>)).toContain(
      t('schema.httpTest.run'),
    );
  });
});
