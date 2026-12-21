import { describe, it, expect, vi, afterEach } from 'vitest';
import { extraScores } from '../../client/src/services/deviceInference.js';
import { villageDirectory, villagesForPincode } from '../src/modules/reference/villageDirectory.js';

afterEach(() => vi.unstubAllGlobals());

describe('Drishti local Android assets', () => {
  it('uses the actual photo embedding and independent cutoffs, skipping the disabled classifier', async () => {
    const heads = {calculus:{weights:[1,0], bias:0, threshold:.65,enabled:true},
      ulcer:{weights:[0,1],bias:0,threshold:.65,enabled:true},discoloration:{enabled:false}};
    vi.stubGlobal('fetch',async()=>({json:async()=>({version:'sonata-clip-linear-1',heads})}));
    const a=await extraScores([1,0]);
    const b=await extraScores([0,1]);
    expect(a.map(item=>item.flagged)).toEqual([true,false]);
    expect(b.map(item=>item.flagged)).toEqual([false,true]);
    await expect(extraScores([1])).rejects.toThrow();
  });
  it('exports the same village names as the PIN search', () => {
    const villages = villageDirectory().flatMap(m => m.villages);
    expect(villages.length).toBeGreaterThan(3000);
    const names = villages.filter(v=>v.pincode==='531024').map(v=>v.name);
    expect(names.length).toBeGreaterThan(0);
    expect(villagesForPincode('531024').map(v=>v.name)).toEqual(names);
  });
});
