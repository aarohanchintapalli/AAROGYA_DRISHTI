export type IdentityDocumentKind = 'aadhaar' | 'abha';
export type IdentityFieldSource = 'QR' | 'OCR' | 'MANUAL';

export interface ExtractedIdentityFields {
  fullName?: string;
  dob?: string;
  yearOfBirth?: number;
  ageEstimated?: number;
  gender?: 'male' | 'female' | 'transgender' | 'other';
  genderDisplay?: string;
  guardianName?: string;
  address?: string;
  /** Address parts, kept separately so the form can show them; `address` is the verbatim joined line (no PIN code). */
  careOf?: string;
  house?: string;
  street?: string;
  landmark?: string;
  locality?: string;
  postOffice?: string;
  district?: string;
  state?: string;
  village?: string;
  mandal?: string;
  habitation?: string;
  pincode?: string;
  maskedIdentity?: string;
  aadhaarNumber?: string;
  aadhaarValid?: boolean;
  fieldSources?: Partial<Record<keyof ExtractedIdentityFields, IdentityFieldSource>>;
  qualityError?: string;
}
