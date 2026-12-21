declare global {
  interface Window {
    DrishtiPortal?: {
      savePrescription(pdf: string): void;
      notifyUnread(count: number): void;
      syncAlerts?(grant: string, count: number, latest: string): void;
      syncAppointments?(times: string): void;
      clearAlerts?(): void;
      setWake?(enabled: boolean, language: string): void;
    };
    DrishtiDevice?: { predict(id: number, key: string, data: string): void };
    drishtiResult?: (id: number, result: number[] | null) => void;
  }
}
const sizes = {mouth:512,oral:4,dental:2};
const pending = new Map<number,(result:number[] | null)=>void>();
let sequence = 0;
export const androidDevice = typeof window !== 'undefined' && !!window.DrishtiDevice;
if (androidDevice) window.drishtiResult = (id, result) => pending.get(id)?.(result);

export function nativeTensor(key: keyof typeof sizes, input: Float32Array): Promise<Float32Array> {
  return new Promise((resolve,reject)=>{
    if (!window.DrishtiDevice || input.length !== 3*224*224) return reject(new Error('Model unavailable'));
    const bytes = new Uint8Array(input.buffer,input.byteOffset,input.byteLength);
    let data = '';
    for(let i=0;i<bytes.length;i+=16384) data+=String.fromCharCode(...bytes.subarray(i,i+16384));
    const id = ++sequence;
    const timer = window.setTimeout(()=>pending.get(id)?.(null),60000);
    pending.set(id, output=>{
      window.clearTimeout(timer);
      pending.delete(id);
      if(output?.length===sizes[key] && output.every(Number.isFinite)) resolve(new Float32Array(output));
      else reject(new Error('Local model unavailable'));
    });
    window.DrishtiDevice.predict(id,key,btoa(data));
  });
}

export async function extraScores(embedding: number[]) {
  const {heads,version} = await (await fetch('/patterns.json')).json();
  if (version!=='sonata-clip-linear-1') throw new Error('Unsupported model');
  return (['calculus','ulcer'] as const).map(key=>{
    const head=heads[key];
    if(!head.enabled || head.weights.length!==embedding.length) throw new Error('Unavailable');
    const score=1/(1+Math.exp(-embedding.reduce((x,v,i)=>x+v*head.weights[i],head.bias)));
    if (!Number.isFinite(score) || !(head.threshold>0 && head.threshold<1)) throw new Error('Invalid weights');
    return {key,score,cutoff:head.threshold,flagged:score>=head.threshold};
  });
}
