import { describe, expect, it } from 'vitest';
import { explainPhoto } from '../../client/src/portal/PhotoReport';
import { makeT } from '../../client/src/portal/lib';
import { translations } from '../../client/src/i18n';
import reference from '../../client/src/services/scoreReference.json';
import { describeTrainedModels } from '../src/modules/ai/patientScreeningSummary.js';

const t = makeT('en');
const models = () => describeTrainedModels({
  moduleA: { label: 'benign_inflammatory', confidence: 0.906, modelVersion: reference.liningVersion,
    probabilities: { normal: 0.0306, benign_inflammatory: 0.906, opmd: 0.0156, suspected_malignant: 0.0478 } },
  moduleB: { modelVersion: reference.dentalVersion, findings: [
    { label: 'caries', probability: 0.0311, threshold: 0.037, flagged: false },
    { label: 'gingivitis', probability: 0.9884, threshold: 0.029, flagged: true },
  ] },
});

describe('Photo-specific explanation dictionary', () => {
  it('compares the top two scores and explains independent dental cutoffs', () => {
    const report = explainPhoto(models(), t)!;
    expect(report.summary.join(' ')).toContain('85.82 percentage points');
    expect(report.questions).toHaveLength(2);
    expect(report.rows.map(r => r.median)).toEqual([reference.medians.irritation, reference.medians.high_concern,
      reference.medians.typical, reference.medians.patch_to_monitor, reference.medians.caries, reference.medians.gingivitis]);
    expect(report.rows[4].decision).toContain('No flag at 3.11%');
    expect(report.rows[5].decision).toContain('cutoff was 2.9%');
  });
  it('changes the explanation and questions for a different photo', () => {
    const data = models();
    data.lesion!.breakdown.reverse();
    data.lesion!.breakdown.forEach(r => { r.probability = r.group === 'patch_to_monitor' ? 0.85 : 0.05; });
    data.dental[1].flagged = false;
    data.dental[1].probability = 0;
    const report = explainPhoto(data, t)!;
    expect(report.summary.join(' ')).toContain('Neither dental score');
    expect(report.questions).toEqual([t('photoReport.ask_patch_to_monitor')]);
    expect(report.rows[0].key).toBe('patch_to_monitor');
  });
  it('preserves pre-rounding decisions and does not compare mismatched versions', () => {
    const data = models();
    data.dentalModelVersion = 'older';
    data.dental[0].probability = data.dental[0].threshold;
    const row = explainPhoto(data, t)!.rows[4];
    expect(row.median).toBeUndefined();
    expect(row.decision).toContain('No flag');
  });
  it('does not infer negative results from missing, invalid or duplicated scores', () => {
    const data = models();
    data.lesion!.breakdown[0].probability = NaN;
    data.dental.pop();
    const report = explainPhoto(data, t)!;
    expect(report.summary).toEqual([t('photoReport.missing')]);
    data.dental.push(data.dental[0]);
    expect(explainPhoto(data, t)).toBeNull();
  });
  it('makes tied and low scores explicit', () => {
    const data = models();
    data.lesion!.breakdown.forEach(item => { item.probability = 0.25; });
    expect(explainPhoto(data, t)!.summary.join(' ')).toMatch(/tied at 25%.*60%/);
  });
  it.each(['en', 'te', 'hi'] as const)('has complete, safe %s entries and resolved variables', (language) => {
    const dictionary = translations[language].portal.photoReport;
    expect(Object.keys(dictionary)).toEqual(Object.keys(translations.en.portal.photoReport));
    for (const key of Object.keys(reference.medians)) {
      for (const prefix of ['', 'meaning_', 'ask_']) expect(Object.keys(dictionary)).toContain(prefix + key);
    }
    expect(JSON.stringify(dictionary)).not.toMatch(/cancer|malignant|carcinoma|curative|stage [0-9IV]|diagnostic confirmation/i);
    const result = explainPhoto(models(), makeT(language))!;
    expect([...result.summary, ...result.questions, ...result.rows.map(row => row.decision)].join(' ')).not.toMatch(/\{|photoReport\.|undefined/);
  });
});
