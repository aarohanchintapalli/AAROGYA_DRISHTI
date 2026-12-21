import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadPrescriptionPdf } from '../../client/src/portal/prescriptionPdf.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Prescription PDF download', () => {
  const prescription = {
    prescriptionId: 'RX-DEMO',
    patientId: 'DEMO-ONLY',
    doctorName: 'Test Doctor',
    medicines: [{ medicineName: 'Sample only', instructions: 'QA fixture' }],
  };

  it('sends Android the complete browser PDF as bare base64 without starting a blob download', () => {
    // jsPDF's Node implementation of save() writes directly to fs. Keep both exports in memory.
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    vi.stubGlobal('window', {});
    downloadPrescriptionPdf(prescription, 'Test Patient');
    expect(write).toHaveBeenCalledWith('prescription-RX-DEMO.pdf', expect.any(Buffer));

    const savePrescription = vi.fn();
    vi.stubGlobal('window', { DrishtiPortal: { savePrescription } });
    downloadPrescriptionPdf(prescription, 'Test Patient');
    expect(write).toHaveBeenCalledTimes(1);
    expect(savePrescription).toHaveBeenCalledTimes(1);
    const encoded = savePrescription.mock.calls[0][0];
    expect(encoded).toMatch(/^JVBERi0[A-Za-z0-9+/]*={0,2}$/);
    const android = Buffer.from(encoded, 'base64').toString('latin1');
    expect(android).toContain('Test Patient');
    expect(android).toContain('Sample only');
    expect(android).toContain('DEMO DATA ONLY');
    expect(android).toMatch(/%%EOF\s*$/);
    const web = (write.mock.calls[0][1] as Buffer).toString('latin1');
    const stable = (pdf: string) => pdf.replace(/\/ID \[.*?\]/, '').replace(/\/CreationDate .*/, '');
    expect(stable(android)).toEqual(stable(web));
  });
});
