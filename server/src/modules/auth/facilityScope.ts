/**
 * Cross-Hospital Denial (Invariant 7) in one place.
 *
 * A non-system-admin user may act on a facility's records only when the user's own facility
 * matches. A staff account with no facility assigned is always outside every facility: the
 * check fails closed instead of skipping. Records that carry no facility are not
 * facility-scoped.
 */
export interface FacilityScopedUser {
  role: string;
  hospitalId?: string | null;
}

export function isOutsideFacility(user: FacilityScopedUser, resourceHospitalId?: string | null): boolean {
  if (user.role === 'system_admin') return false;
  if (!user.hospitalId) return true;
  return Boolean(resourceHospitalId) && resourceHospitalId !== user.hospitalId;
}
