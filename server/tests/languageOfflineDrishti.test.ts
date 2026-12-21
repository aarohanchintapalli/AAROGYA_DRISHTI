import { describe, expect, it } from 'vitest';
import { buildPatientScreeningSummary } from '../src/modules/ai/patientScreeningSummary';
import { applyTranslation, collectTranslatableText, sanitizeTranslation } from '../src/modules/ai/screeningTranslation';
import { classifyDoctor, specialtyWords } from '../src/modules/consultation/doctorMatchRoutes';
import { villageDirectory, villagesForPincode, resolveMandal } from '../src/modules/reference/villageDirectory';
import { ASR_LGD_MANDALS } from '../src/modules/reference/asrLgdVillages';
import { isWakePhrase } from '../../client/src/components/AIRobotAssistant/useWakeWord';
import { assessFrame } from '../../client/src/components/AIRobotAssistant/DrishtiCamera';
import { matchPlace } from '../../client/src/services/placeMatch';

const screening = {
  screeningId: 'AI-SCR-TEST',
  createdAt: new Date('2026-12-21T10:00:00Z'),
  confidence: 0.8,
  geminiAnalysis: {
    riskTier: 'high', conditionCategory: 'other', language: 'en',
    patientExplanation: 'The photo shows a raised area on the gum.',
    visualFindings: ['Raised area', 'White and red parts'],
    recommendedDoctor: { specialty: 'oral medicine specialist or dentist', facility: 'district hospital', urgency: 'urgent', consultationReason: 'Needs examination' },
  },
};

describe('Screening result in the selected language', () => {
  it('returns fixed labels in Telugu and Hindi and records the AI text language', () => {
    const te = buildPatientScreeningSummary(screening, 'te');
    expect(te.findingTypeLabel).toBe('ఫోటోలో కనిపించిన ఇతర మార్పు');
    expect(te.nextStep.text).toContain('డాక్టర్');
    expect(te.textLanguage).toBe('en');
    expect(buildPatientScreeningSummary(screening, 'hi').disclaimer).toContain('DEMO AI');
    expect(buildPatientScreeningSummary(screening).findingTypeLabel).toBe('Other change seen in the photo');
  });

  it('keeps only translated text that has the same shape and passes the safety filter', () => {
    const summary = buildPatientScreeningSummary(screening, 'te');
    const source = collectTranslatableText(summary);
    expect(Object.keys(source)).toEqual(expect.arrayContaining(['summary', 'visualFindings', 'nextStep.suggestedDoctorType']));
    const fields = sanitizeTranslation(source, {
      summary: 'ఫోటోలో చిగురుపై ఉబ్బిన భాగం కనిపిస్తోంది.',
      visualFindings: ['ఉబ్బిన భాగం', 'this looks like cancer'], // second item is unsafe → original kept
      'nextStep.suggestedDoctorType': 'నోటి వైద్య నిపుణులు',
    });
    expect(fields.summary).toBe('ఫోటోలో చిగురుపై ఉబ్బిన భాగం కనిపిస్తోంది.');
    expect(fields.visualFindings).toEqual(['ఉబ్బిన భాగం', 'White and red parts']);
    const localized = applyTranslation(summary, fields);
    expect(localized.nextStep?.suggestedDoctorType).toBe('నోటి వైద్య నిపుణులు');
    expect(localized.nextStep?.facility).toBe('district hospital'); // missing in the answer → original
    expect(sanitizeTranslation(source, { visualFindings: ['only one'] }).visualFindings).toEqual(summary.visualFindings);
  });
});

describe('Drishti doctor matching', () => {
  it('prefers the recommended specialty, then oral-health doctors for primary care', () => {
    const wanted = specialtyWords('white_lesion', 'oral medicine specialist or dentist');
    expect(wanted).toEqual(expect.arrayContaining(['oral medicine', 'dentist']));
    expect(classifyDoctor('Oral Medicine & Radiology', specialtyWords('white_lesion'))).toBe('specialty');
    expect(classifyDoctor('Dental Surgeon (BDS)', specialtyWords('white_lesion'))).toBe('oral_primary');
    expect(classifyDoctor('General Medicine', specialtyWords('white_lesion'))).toBe('any');
    expect(classifyDoctor('Pediatrics', ['ent'])).toBe('any'); // "ent" must match as a word, not inside other words
  });
});

describe('ASR village directory (LGD)', () => {
  it('lists every LGD village under the app mandals, including Gurthedu', () => {
    const lgdTotal = ASR_LGD_MANDALS.reduce((sum, m) => sum + m.villages.length, 0);
    expect(lgdTotal).toBe(3311);
    const directory = villageDirectory();
    expect(directory).toHaveLength(23);
    const lgdServed = directory.reduce((sum, m) => sum + m.villages.filter((v) => v.source === 'lgd').length, 0);
    expect(lgdServed).toBe(lgdTotal); // no mandal left unmatched
    expect(resolveMandal('mandal_gurthedu')?.currentDistrict).toBe('Polavaram');
    expect(directory.every((m) => m.villages.filter((v) => v.source === 'lgd').every((v) => /^[1-9]\d{5}$/.test(v.pincode || '')))).toBe(true);
  });

  it('finds all villages for a PIN code and matches card details to a village', () => {
    const paderu = villagesForPincode('531024');
    expect(paderu.length).toBeGreaterThan(100);
    expect(new Set(paderu.map((v) => v.mandal))).toEqual(new Set(['Paderu']));
    const places = villageDirectory().map((m) => ({ mandalId: m.mandalId, name: m.name, villages: m.villages }));
    const village = paderu[0].name;
    expect(matchPlace(places, { pincode: '531024', village })).toEqual({ mandalId: 'mandal_paderu', village });
    expect(matchPlace(places, { pincode: '531024' }).mandalId).toBe('mandal_paderu');
    expect(villagesForPincode('999999')).toEqual([]);
  });
});

describe('Drishti voice and camera helpers', () => {
  it('recognises the wake phrase in English, Telugu and Hindi', () => {
    expect(isWakePhrase('hey drishti open camera')).toBe(true);
    expect(isWakePhrase('Hello, Dristi')).toBe(true);
    expect(isWakePhrase('హలో దృష్టి')).toBe(true);
    expect(isWakePhrase('हे दृष्टि')).toBe(true);
    expect(isWakePhrase('drishti is a nice name')).toBe(false);
  });

  it('flags dark, moving and sharp frames', () => {
    const w = 40; const h = 30;
    const frame = (value: (x: number, y: number) => number) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const i = (y * w + x) * 4; const v = value(x, y); data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255; }
      return data;
    };
    expect(assessFrame(frame(() => 20), w, h).issue).toBe('dark');
    expect(assessFrame(frame(() => 128), w, h).issue).toBe('blurry'); // flat grey: no detail
    const checker = frame((x, y) => ((x + y) % 2 ? 90 : 170));
    const sharp = assessFrame(checker, w, h);
    expect(sharp.issue).toBe('good');
    expect(assessFrame(checker, w, h, sharp.gray).issue).toBe('good');
    expect(assessFrame(frame((x, y) => ((x + y) % 2 ? 170 : 90)), w, h, sharp.gray).issue).toBe('moving');
  });
});
