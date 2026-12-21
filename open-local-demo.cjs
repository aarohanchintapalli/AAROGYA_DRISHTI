// Launch the existing local simulation if it is stopped. No remote connections.
const {spawn} = require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const fs=require('node:fs');
process.chdir(__dirname);
async function probe(url) {
  try {
    const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(1800)});
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
(async()=>{
  const api='http://127.0.0.1:5173/api/v1/health';
  const model='http://127.0.0.1:8000/health';
  if(!await probe(api) && !await probe(model)){
    console.info('Starting local simulation. Keep this window open.');
    const proc=spawn(process.execPath,['start-local.cjs'],{stdio:['ignore',fs.openSync('.git/local-stdout.log','a'),fs.openSync('.git/local-stderr.log','a')]});
    proc.once('exit',code=>process.exit(code??1));
  }
  for(let i=0;i<90;i++){
    const [a,b]=await Promise.all([probe(api),probe(model)]);
    if(a?.data?.simulation && a?.data?.database?.setName==='rsLocal' && b?.mouth_gate?.ready && b.mouth_gate.version==='clip-v2'){
      console.info('Ready at http://127.0.0.1:5173/local-model/');
      return;
    }
    await delay(1000);
  }
  console.error('The local lab is still unavailable. Check the local service logs.');
  process.exitCode=1;
})();
