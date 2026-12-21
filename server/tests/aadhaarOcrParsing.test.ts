import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ageFromDob, parseAadhaarQrPayload, isValidAadhaarNumber } from '../../client/src/services/aadhaarQr';
import { parseIdentityOcrText } from '../../client/src/services/identityTextParser';

const validSyntheticAadhaar = Array.from({ length: 10 }, (_, digit) => `23456789012${digit}`)
  .find(isValidAadhaarNumber)!;

describe('On-device Aadhaar OCR parsing', () => {
  it('keeps standalone number and PIN lines without copying them into the address', () => {
    const lines = ['Rani Sample', 'DOB 15/08/1990', 'Female', validSyntheticAadhaar.match(/.{4}/g)!.join('  '), 'Address: Vankachinta, Paderu Mandal', '531024'];
    const fields = parseIdentityOcrText(lines.join('\n'), 'aadhaar');
    expect(fields).toMatchObject({ fullName: 'Rani Sample', gender: 'female', yearOfBirth: 1990, aadhaarValid: true, pincode: '531024' });
    expect(fields.aadhaarNumber).toBe(validSyntheticAadhaar);
    expect(fields.address).not.toMatch(/\d{4}/);
  });
  it('parses legacy XML QR attributes into patient fields', () => {
    const qr = `<PrintLetterBarcodeData uid="${validSyntheticAadhaar}" name="Rani Sample" gender="F" yob="1990" co="C/O Sample" house="1-2" street="Main Road" loc="Vankachinta" vtc="Vankachinta" subdist="Paderu" dist="ASR" state="AP" pc="531024" lm="Near School"/>`;
    const fields = parseAadhaarQrPayload(qr);

    expect(fields).toMatchObject({
      fullName: 'Rani Sample',
      gender: 'female',
      yearOfBirth: 1990,
      village: 'Vankachinta',
      mandal: 'Paderu',
      pincode: '531024',
      habitation: 'Near School',
      maskedIdentity: `XXXX-XXXX-${validSyntheticAadhaar.slice(-4)}`,
      aadhaarValid: true,
    });
    expect(fields?.address).toContain('C/O Sample');
    expect(fields?.fieldSources?.fullName).toBe('QR');
  });

  it('decodes numeric gzip secure QR payloads', () => {
    const values = ['REF123456', 'Rani Sample', '1990', 'F', 'C/O Sample', 'ASR', 'Near School', '1-2', 'Vankachinta', '531024', 'Paderu PO', 'AP', 'Main Road', 'Paderu', 'Vankachinta'];
    const chunks = values.flatMap((value, index) => index < values.length - 1 ? [Buffer.from(value), Buffer.from([255])] : [Buffer.from(value)]);
    const compressed = gzipSync(Buffer.concat(chunks));
    const numericPayload = BigInt(`0x${compressed.toString('hex')}`).toString(10);
    const fields = parseAadhaarQrPayload(numericPayload);

    expect(fields).toMatchObject({
      fullName: 'Rani Sample',
      gender: 'female',
      yearOfBirth: 1990,
      village: 'Vankachinta',
      mandal: 'Paderu',
      pincode: '531024',
      habitation: 'Near School',
      maskedIdentity: 'XXXX-XXXX-3456',
    });
  });

  it('parses front and back OCR text while rejecting A4 page noise as a name', () => {
    const text = [
      'Government of India',
      'A4 page',
      'Rani Sample',
      'DOB: 04/09/1990',
      'Female',
      `Aadhaar: ${validSyntheticAadhaar.slice(0, 4)} ${validSyntheticAadhaar.slice(4, 8)} ${validSyntheticAadhaar.slice(8)}`,
      'Address: C/O Sample, House 1-2, Vankachinta Village, Paderu Mandal, ASR District, 531024',
      'Landmark: Near School',
    ].join('\n');
    const fields = parseIdentityOcrText(text, 'aadhaar');

    expect(fields).toMatchObject({
      fullName: 'Rani Sample',
      gender: 'female',
      yearOfBirth: 1990,
      village: 'Vankachinta Village',
      mandal: 'Paderu',
      pincode: '531024',
      habitation: 'Near School',
      aadhaarValid: true,
    });
    expect(parseIdentityOcrText('A4 page', 'aadhaar').fullName).toBeUndefined();
  });

  it('rejects invalid checksum and Aadhaar prefixes', () => {
    expect(isValidAadhaarNumber(validSyntheticAadhaar)).toBe(true);
    expect(isValidAadhaarNumber(`1${validSyntheticAadhaar.slice(1)}`)).toBe(false);
    expect(isValidAadhaarNumber('234567890123')).toBe(false);
  });

  const securePayload = (values: string[]) => {
    const chunks = values.flatMap((value, index) => index < values.length - 1 ? [Buffer.from(value), Buffer.from([255])] : [Buffer.from(value)]);
    return BigInt(`0x${gzipSync(Buffer.concat(chunks)).toString('hex')}`).toString(10);
  };
  // Order after the prefix: referenceId, name, dob, gender, careOf, district, landmark, house, location, pincode, postOffice, state, street, subDistrict, vtc
  const body = ['7890' + '20261221103015123', 'Sravani Korra', '15-08-1984', 'F', 'W/O Ramu Korra', 'Alluri Sitharama Raju', 'Near Old Mango Tree', '4-56', 'Dumbriguda Colony', '531151', 'Dumbriguda', 'Andhra Pradesh', 'School Street', 'Dumbriguda', 'Dumbriguda'];

  it('reads V2 secure QR (version marker + email/mobile flag) with address parts and PIN code kept apart', () => {
    const fields = parseAadhaarQrPayload(securePayload(['V2', '3', ...body, 'signature-and-photo-bytes']));
    expect(fields).toMatchObject({
      fullName: 'Sravani Korra', dob: '15-08-1984', yearOfBirth: 1984, gender: 'female',
      careOf: 'W/O Ramu Korra', house: '4-56', street: 'School Street', landmark: 'Near Old Mango Tree', locality: 'Dumbriguda Colony',
      village: 'Dumbriguda', postOffice: 'Dumbriguda', mandal: 'Dumbriguda', district: 'Alluri Sitharama Raju', state: 'Andhra Pradesh',
      pincode: '531151',
      // Reference ID = last 4 Aadhaar digits + timestamp.
      maskedIdentity: 'XXXX-XXXX-7890',
    });
    expect(fields?.address).toContain('Near Old Mango Tree');
    expect(fields?.address).not.toContain('531151');
    expect(typeof fields?.ageEstimated).toBe('number');
  });

  it('reads V1 secure QR that starts with the email/mobile flag only', () => {
    expect(parseAadhaarQrPayload(securePayload(['1', ...body]))).toMatchObject({ fullName: 'Sravani Korra', pincode: '531151', district: 'Alluri Sitharama Raju' });
  });

  it('calculates age from the full date of birth, counting the birthday only once it has passed', () => {
    const today = new Date(2026, 11, 21); // 21 Dec 2026
    expect(ageFromDob('15-08-1984', undefined, today)).toBe(42);
    expect(ageFromDob('25-12-1984', undefined, today)).toBe(41);
    expect(ageFromDob('21/12/1984', undefined, today)).toBe(42);
    expect(ageFromDob('1984-12-22', undefined, today)).toBe(41);
    expect(ageFromDob('1984', undefined, today)).toBe(42);
    expect(ageFromDob(undefined, 1990, today)).toBe(36);
    expect(ageFromDob('31-12-2030', undefined, today)).toBeUndefined();
  });
});