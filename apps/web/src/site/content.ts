// The text of the site pages (P49) as lists of message keys, so the pages stay plain data and
// every word is translated (AGENTS.md invariant 8).
import type { MessageKey } from '../i18n/translate.js';

export interface LegalSection {
  readonly id: string;
  readonly heading: MessageKey;
  readonly paragraphs: readonly MessageKey[];
}

export interface LegalDocument {
  readonly heading: MessageKey;
  /** The placeholders still to fill in before launch, shown at the top. */
  readonly draft: MessageKey;
  readonly sections: readonly LegalSection[];
}

export const TERMS: LegalDocument = {
  heading: 'site.terms.heading',
  draft: 'site.terms.draft',
  sections: [
    { id: 'use', heading: 'site.terms.use.heading', paragraphs: ['site.terms.use.text'] },
    {
      id: 'content',
      heading: 'site.terms.content.heading',
      paragraphs: ['site.terms.content.text'],
    },
    {
      id: 'not-financial-advice',
      heading: 'site.terms.advice.heading',
      paragraphs: ['site.terms.advice.text', 'site.terms.advice.check'],
    },
    {
      id: 'acceptable-use',
      heading: 'site.terms.acceptable.heading',
      paragraphs: ['site.terms.acceptable.text'],
    },
    {
      id: 'availability',
      heading: 'site.terms.availability.heading',
      paragraphs: ['site.terms.availability.text'],
    },
    {
      id: 'liability',
      heading: 'site.terms.liability.heading',
      paragraphs: ['site.terms.liability.text'],
    },
    { id: 'ending', heading: 'site.terms.ending.heading', paragraphs: ['site.terms.ending.text'] },
    {
      id: 'contact',
      heading: 'site.terms.contact.heading',
      paragraphs: ['site.terms.contact.text'],
    },
  ],
};

export const PRIVACY: LegalDocument = {
  heading: 'site.privacy.heading',
  draft: 'site.privacy.draft',
  sections: [
    {
      id: 'collect',
      heading: 'site.privacy.collect.heading',
      paragraphs: [
        'site.privacy.collect.account',
        'site.privacy.collect.content',
        'site.privacy.collect.technical',
        'site.privacy.collect.events',
      ],
    },
    {
      id: 'cookies',
      heading: 'site.privacy.cookies.heading',
      paragraphs: ['site.privacy.cookies.text'],
    },
    {
      id: 'storage',
      heading: 'site.privacy.storage.heading',
      paragraphs: ['site.privacy.storage.region', 'site.privacy.storage.backups'],
    },
    {
      id: 'processors',
      heading: 'site.privacy.sharing.heading',
      paragraphs: ['site.privacy.sharing.text'],
    },
    {
      id: 'public-links',
      heading: 'site.privacy.public.heading',
      paragraphs: ['site.privacy.public.text'],
    },
    {
      id: 'rights',
      heading: 'site.privacy.rights.heading',
      paragraphs: ['site.privacy.rights.text'],
    },
  ],
};

export interface Feature {
  readonly title: MessageKey;
  readonly text: MessageKey;
}

export const FEATURES: readonly Feature[] = [
  { title: 'site.home.feature.live.title', text: 'site.home.feature.live.text' },
  { title: 'site.home.feature.schema.title', text: 'site.home.feature.schema.text' },
  { title: 'site.home.feature.share.title', text: 'site.home.feature.share.text' },
];

/** The placeholder plans of the Pricing section. Display only: nothing is enforced by plan. */
export interface Plan {
  readonly id: string;
  readonly name: MessageKey;
  readonly price: MessageKey;
  readonly text: MessageKey;
}

export const PLANS: readonly Plan[] = [
  {
    id: 'starter',
    name: 'site.pricing.free.name',
    price: 'site.pricing.free.price',
    text: 'site.pricing.free.text',
  },
  {
    id: 'team',
    name: 'site.pricing.team.name',
    price: 'site.pricing.team.price',
    text: 'site.pricing.team.text',
  },
  {
    id: 'business',
    name: 'site.pricing.business.name',
    price: 'site.pricing.business.price',
    text: 'site.pricing.business.text',
  },
];
