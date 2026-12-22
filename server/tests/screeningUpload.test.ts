import {afterEach, describe, expect, it, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {prepareScreeningPhoto, temporaryScreeningFailure} from '../../client/src/services/screeningPhoto';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('patient photo selection', () => {
  it('keeps capture off the gallery input and retains the independent live stream', () => {
    const source = readFileSync('../client/src/portal/patient/ScreeningPage.tsx','utf8');
    const input = source.match(/<input ref=\{fileInputRef\}[\s\S]*?\/>/)?.[0];
    expect(input).toContain('selectGallery');
    expect(input).not.toContain('capture=');
    for (const path of ['components/PatientManager', 'pages/dashboards/PatientDashboard', 'pages/patient/PatientAccountPage']) {
      const controls = readFileSync('../client/src/' + path + '.tsx', 'utf8');
      expect(controls).not.toContain('capture="environment"');
    }
    expect(source).toContain('navigator.mediaDevices.getUserMedia');
  });
  it('fits a portrait image larger than 8 MiB without stretching or sending original metadata', async () => {
    const canvas = {width:0,height:0,getContext:()=>({fillRect:vi.fn(),drawImage:vi.fn()}),
      toBlob:(done:(b:Blob)=>void, mime:string)=>done(new Blob(['converted'],{type:mime}))};
    vi.stubGlobal('document',{createElement:()=>canvas});
    vi.stubGlobal('Image',class {naturalWidth=3000;naturalHeight=4000;async decode(){}});
    const release=vi.spyOn(URL,'revokeObjectURL');
    const result=await prepareScreeningPhoto(new File([new Uint8Array(9*1024*1024)],'private.webp',{type:'image/webp'}));
    expect([canvas.width,canvas.height]).toEqual([1440,1920]);
    expect([result.name,result.type,await result.text()]).toEqual(['oral-photo.jpg','image/jpeg','converted']);
    expect(release).toHaveBeenCalledOnce();
  });
  it('rejects empty files, documents and undecodable photos',async()=>{
    for(const f of [new File([],'x.jpg',{type:'image/jpeg'}),new File(['x'],'x.pdf',{type:'application/pdf'})]) {
      await expect(prepareScreeningPhoto(f)).rejects.toThrow('Unsupported image');
    }
    vi.stubGlobal('Image',class {async decode(){throw Error('broken')}});
    const release=vi.spyOn(URL,'revokeObjectURL');
    await expect(prepareScreeningPhoto(new File(['x'],'x.jpg',{type:'image/jpeg'}))).rejects.toThrow('broken');
    expect(release).toHaveBeenCalledOnce();
  });
  it('allows temporary AI outages but never bypasses consent, authorization or image rejection',()=>{
    for(const status of [502,503,504]) expect(temporaryScreeningFailure(status)).toBe(true);
    for(const status of [400,401,403,404,413,422,429,500]) expect(temporaryScreeningFailure(status)).toBe(false);
    expect(temporaryScreeningFailure(500,'AI_ANALYSIS_ERROR')).toBe(true);
  });
});
