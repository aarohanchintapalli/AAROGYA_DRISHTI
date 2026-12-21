import type { Translate } from './lib';
import type { LesionGroup, TrainedModels } from './patient/ScreeningPage';
import reference from '../services/scoreReference.json';
import './photoReport.css';

const liningKeys: LesionGroup[] = ['typical', 'irritation', 'patch_to_monitor', 'high_concern'];
const dentalKeys = ['caries', 'gingivitis'] as const;
const valid = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1;
const percent = (n: number) => Number((n * 100).toFixed(2)) + '%';
type Key = keyof typeof reference.medians;
type Row = { key: Key; value: number; decision?: string; median?: number };

// Use only complete groups of scores. A missing model must never look like a negative result.
export function explainPhoto(models: TrainedModels, t: Translate) {
  const label = (key: Key) => t('photoReport.' + key);
  const rows: Row[] = [];
  const summary: string[] = [];
  const questions: string[] = [];
  const lesion = models.lesion;
  const scores = [...(lesion?.breakdown ?? [])].sort((a, b) => b.probability - a.probability);
  const complete = scores.length === liningKeys.length &&
    liningKeys.every(key => scores.some(s => s.group === key && valid(s.probability))) &&
    Math.abs(scores.reduce((sum, s) => sum + s.probability, 0) - 1) < 0.001;
  if (complete && lesion) {
    const [first, second] = scores;
    const gap = first.probability - second.probability;
    summary.push(t(gap === 0 ? 'photoReport.tied' : 'photoReport.ranking', {
      first: label(first.group), score: percent(first.probability),
      second: label(second.group), next: percent(second.probability), gap: Number((gap * 100).toFixed(2))
    }));
    const current = lesion.modelVersion === reference.liningVersion;
    if (current && first.probability < reference.reviewThreshold) {
      summary.push(t('photoReport.uncertain', { limit: percent(reference.reviewThreshold) }));
    }
    for (const { group, probability } of scores) {
      rows.push({ key: group, value: probability, median: current ? reference.medians[group] : undefined });
      if (probability === first.probability) questions.push(t('photoReport.ask_' + group));
    }
  }
  const flags: string[] = [];
  for (const key of dentalKeys) {
    const matches = models.dental?.filter(d => d.finding === key) ?? [];
    const item = matches[0];
    if (matches.length !== 1 || !valid(item.probability) || !valid(item.threshold) || typeof item.flagged !== 'boolean') continue;
    // The service flags before rounding. Keep its decision even when displayed values are tied.
    rows.push({ key, value: item.probability,
      decision: t(item.flagged ? 'photoReport.positive' : 'photoReport.negative',
        { value: percent(item.probability), cutoff: percent(item.threshold) }),
      median: models.dentalModelVersion === reference.dentalVersion ? reference.medians[key] : undefined });
    if (item.flagged) {
      flags.push(label(key));
      questions.push(t('photoReport.ask_' + key));
    }
  }
  if (!rows.length) return null;
  if (flags.length) summary.push(t('photoReport.flagged', { names: flags.join(', ') }));
  else if (rows.filter(r => r.decision).length === dentalKeys.length) summary.push(t('photoReport.none'));
  if (rows.length !== liningKeys.length + dentalKeys.length) summary.push(t('photoReport.missing'));
  return { rows, summary, questions };
}

type Props = { models: TrainedModels; t: Translate; quality?: { brightness: number; blur_score: number } };
export function PhotoReport({ models, t, quality }: Props) {
  const report = explainPhoto(models, t);
  if (!report) return null;
  return <section className="photo-report" aria-label={t('photoReport.title')}>
    <h3>{t('photoReport.title')}</h3>
    {report.summary.map(line => <p key={line}>{line}</p>)}
    {quality && Number.isFinite(quality.brightness) && Number.isFinite(quality.blur_score) &&
      <small>{t('photoReport.quality', { light: quality.brightness, focus: quality.blur_score })}</small>}
    <h4>{t('photoReport.expand')}</h4>
    {report.rows.map(({ key, value, decision, median }) => <details key={key}>
      <summary>{t('photoReport.' + key)} <b>{percent(value)}</b>
        <meter min="0" max="1" value={value} aria-label={t('photoReport.' + key)} />
      </summary>
      {decision && <p><strong>{decision}</strong></p>}
      <p>{t('photoReport.meaning_' + key)}</p>
      {median !== undefined && <p>{t('photoReport.reference', { n: reference.count, median: percent(median) })}</p>}
    </details>)}
    {report.questions.length > 0 && <>
      <h4>{t('photoReport.ask')}</h4>
      <ul>{report.questions.map(q => <li key={q}>{q}</li>)}</ul>
    </>}
    <small>{t('photoReport.method')}</small>
    <small>{t('photoReport.limits')}</small>
  </section>;
}
