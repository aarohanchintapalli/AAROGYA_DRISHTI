/**
 * Village directory: every LGD revenue village of the ASR area, joined to the app's mandal list, with PIN codes.
 * Used by registration (mandal → village pickers, PIN → villages) and the reference API. Public reference data only.
 */
import { ASR_MANDALS, ASR_VILLAGES_SEED } from './asrGeographyData.js';
import { ASR_LGD_MANDALS, LgdMandal } from './asrLgdVillages.js';

export interface DirectoryVillage { name: string; nameTe?: string; lgdCode: string | null; censusCode: string | null; pincode: string | null; postOffice: string | null; source: 'lgd' | 'app' }
export interface DirectoryMandal {
  mandalId: string; name: string; nameTe: string; nameHi: string; catchmentHospitalId: string;
  revenueDivision: string; currentDistrict: string; villages: DirectoryVillage[];
}

const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
/** LGD spelling → the app's spelling, where they differ. */
const LGD_ALIASES: Record<string, string> = {
  chinthapalli: 'chintapalli',
  gudemkothaveedhi: 'gkveedhi',
  chinturu: 'chintoor',
  vararamachandrapuram: 'vrpuram',
  yetapaka: 'etapaka',
};

/** Gurthedu was split from Y. Ramavaram in 2025; it shares Y. Ramavaram's catchment hospital in this app. */
const parentY = ASR_MANDALS.find((m) => m.mandalId === 'mandal_y_ramavaram');
const EXTRA_MANDALS = parentY ? [{ ...parentY, mandalId: 'mandal_gurthedu', mandalName: 'Gurthedu', nameTe: 'గుర్తేడు', nameHi: 'गुर्तेडु', headquarters: 'Gurthedu' }] : [];
const APP_MANDALS = [...ASR_MANDALS, ...EXTRA_MANDALS];

function lgdFor(mandalName: string): LgdMandal | undefined {
  const key = norm(mandalName);
  return ASR_LGD_MANDALS.find((m) => (LGD_ALIASES[norm(m.mandalName)] || norm(m.mandalName)) === key);
}

let cache: DirectoryMandal[] | null = null;

export function villageDirectory(): DirectoryMandal[] {
  if (cache) return cache;
  cache = APP_MANDALS.map((m) => {
    const lgd = lgdFor(m.mandalName);
    const villages: DirectoryVillage[] = (lgd?.villages || []).map(([name, lgdCode, censusCode, pincode, postOffice]) => ({ name, lgdCode, censusCode, pincode, postOffice, source: 'lgd' as const }));
    const known = new Set(villages.map((v) => norm(v.name)));
    // Keep the app's own seeded villages (with Telugu names) and add Telugu names to matching LGD villages.
    for (const seed of ASR_VILLAGES_SEED.filter((v) => v.mandal === m.mandalName)) {
      const match = villages.find((v) => norm(v.name) === norm(seed.villageName));
      if (match) match.nameTe = seed.nameTe;
      else if (!known.has(norm(seed.villageName))) villages.push({ name: seed.villageName, nameTe: seed.nameTe, lgdCode: null, censusCode: seed.censusCode || null, pincode: null, postOffice: null, source: 'app' });
    }
    villages.sort((a, b) => a.name.localeCompare(b.name));
    return {
      mandalId: m.mandalId, name: m.mandalName, nameTe: m.nameTe, nameHi: m.nameHi, catchmentHospitalId: m.catchmentHospitalId,
      revenueDivision: lgd?.revenueDivision || m.revenueDivision, currentDistrict: lgd?.currentDistrict || 'Alluri Sitharama Raju', villages,
    };
  });
  return cache;
}

export function resolveMandal(mandalId: string) {
  return villageDirectory().find((m) => m.mandalId === mandalId);
}

/** Every village whose LGD PIN code is `pincode`, with its mandal. */
export function villagesForPincode(pincode: string) {
  return villageDirectory().flatMap((m) => m.villages.filter((v) => v.pincode === pincode).map((v) => ({ ...v, mandalId: m.mandalId, mandal: m.name, currentDistrict: m.currentDistrict })));
}
