import { expect, it } from 'vitest';
import { checkedPatterns } from '../../client/src/portal/PatternChecks';
import { translations } from '../../client/src/i18n';

const response = { version: 'sonata-clip-linear-1', simulation: true, mouth_verified: true, patterns: [
  { key: 'calculus', score: .6, cutoff: .55, flagged: true },
  { key: 'ulcer', score: .7, cutoff: .74, flagged: false }
] };
it('retains independent cutoffs for a verified photo', () => {
  expect(checkedPatterns(response)).toEqual(response.patterns);
});
it('never renders disabled classes, failures, or inconsistent decisions as results', () => {
  const [a,b] = response.patterns;
  for (const change of [{ mouth_verified: false }, { version: 'old' }, { simulation: false }, { patterns: [] },
    { patterns: [a,a] }, { patterns: [a,b,{...b,key:'discoloration'}] }, { patterns: [{...a,score: NaN},b] },
    { patterns: [a,{...b,flagged:true}] }]) {
    expect(() => checkedPatterns({...response,...change})).toThrow();
  }
});
it.each(['en','te','hi'] as const)('has safe %s explanations for each enabled head', lang => {
  const copy = translations[lang].portal.research;
  expect(Object.keys(copy)).toEqual(Object.keys(translations.en.portal.research));
  expect(JSON.stringify(copy)).not.toMatch(/cancer|malignant|carcinoma|curative|stage [0-9IV]|diagnostic confirmation/i);
  for (const {key} of response.patterns) expect(Object.keys(copy)).toContain(key+'Ask');
});
