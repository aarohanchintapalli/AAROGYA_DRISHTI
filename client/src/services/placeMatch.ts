/** Matches a PIN code / village / mandal (e.g. from an Aadhaar card) to the registration village directory. */
export interface PlaceVillage { name: string; nameTe?: string; pincode?: string | null }
export interface PlaceMandal { mandalId: string; name: string; villages: PlaceVillage[] }

export const normPlace = (value?: string) => (value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function villagesForPin<M extends PlaceMandal>(places: M[], pincode: string): Array<{ mandal: M; village: PlaceVillage }> {
  if (!/^[1-9]\d{5}$/.test(pincode)) return [];
  return places.flatMap((mandal) => mandal.villages.filter((v) => v.pincode === pincode).map((village) => ({ mandal, village })));
}

export function matchPlace<M extends PlaceMandal>(places: M[], hint: { pincode?: string; village?: string; mandal?: string }): { mandalId?: string; village?: string } {
  const wantedVillage = normPlace(hint.village);
  const wantedMandal = normPlace(hint.mandal);
  const byPin = villagesForPin(places, hint.pincode || '');
  const pool = byPin.length ? byPin : places.flatMap((mandal) => mandal.villages.map((village) => ({ mandal, village })));
  if (wantedVillage) {
    const exact = pool.filter((p) => normPlace(p.village.name) === wantedVillage);
    const pick = exact.find((p) => !wantedMandal || normPlace(p.mandal.name).includes(wantedMandal) || wantedMandal.includes(normPlace(p.mandal.name))) || (exact.length === 1 ? exact[0] : undefined);
    if (pick) return { mandalId: pick.mandal.mandalId, village: pick.village.name };
  }
  const mandals = [...new Set(byPin.map((p) => p.mandal.mandalId))];
  if (mandals.length === 1) return { mandalId: mandals[0], ...(byPin.length === 1 ? { village: byPin[0].village.name } : {}) };
  const mandal = wantedMandal ? places.find((m) => normPlace(m.name) === wantedMandal || normPlace(m.name).includes(wantedMandal) || wantedMandal.includes(normPlace(m.name))) : undefined;
  return mandal ? { mandalId: mandal.mandalId } : {};
}
