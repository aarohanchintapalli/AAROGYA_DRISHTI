import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { PhotoReport, explainPhoto } from '../src/portal/PhotoReport';
import { PatternChecks, runPatterns } from '../src/portal/PatternChecks';
import { makeT } from '../src/portal/lib';

const $ = selector => document.querySelector(selector);
const endpoint = 'http://127.0.0.1:8000';
if (!['127.0.0.1','localhost'].includes(location.hostname)) throw Error('Loopback only');
function navigate(){
  const id = ['tests','replay'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'test';
  document.querySelectorAll('main > section').forEach(section => section.hidden = section.id !== id);
  document.querySelectorAll('nav button').forEach(button => button.setAttribute('aria-pressed',button.dataset.view === id));
  window.scrollTo(0,0);
}
document.querySelectorAll('nav button').forEach(button => button.onclick=()=>location.hash=button.dataset.view);
window.onhashchange=navigate;
navigate();
const steps=[
 ['1  ·  Reject the logo','blocked','This upload returned 422. The patient saw a retake message and neither model returned a finding.'],
 ['2  ·  Patient submits','flow-patient','The demo patient submitted the mouth example. Both models responded. The patient portal saved the screening for review.'],
 ['3  ·  Doctor reviews','flow-doctor','The treating doctor selected the same screening and saved a separate review note.'],
 ['4  ·  Patient sees the note','flow-patient-receipt','After reload, the original patient account displayed the saved note. The screening and the review share the same record ID.']
];
function step(index){
  $('#evidence').src = './'+steps[index][1]+'.png';
  $('#caption').textContent = steps[index][2];
  document.querySelectorAll('aside button').forEach((button,i)=>button.setAttribute('aria-pressed',i===index));
}
steps.forEach(([title],i)=>{const b=document.createElement('button');b.textContent=title;b.onclick=()=>step(i);$('#steps').append(b)});
step(0);
$('#show').onclick=e=>{e.preventDefault();$('#evidence').classList.toggle('zoom')};
window.onkeydown=e=>{if(e.key==='Escape')$('#evidence').classList.remove('zoom')};
const root = createRoot($('#detail'));
const samples = [
  ['#sample', 'Sample A', './example.jpg'], ['#sampleB', 'Sample B', './example-b.jpg'],
  ['#sampleC', 'Sample C', './example-c.jpg'], ['#logo', 'Logo test', '/assets/nurse/aarogyalogo.png']
];
let upload, objectURL, request, result;
function renderReport(){
  const t=makeT($('#reportLang').value);
  root.render(result ? createElement('div',null,
    createElement(PatternChecks,{state:result.patterns,t}),
    createElement(PhotoReport,{models:result.models,quality:result.quality,t})) : null);
}
$('#reportLang').onchange=renderReport;
function setStatus(title,message,kind='muted'){
  $('#status').textContent=title;
  $('#status').className='tag '+kind;
  $('#message').textContent=message;
  result=null; renderReport();
}
function select(file){
  request?.abort();
  if(objectURL) URL.revokeObjectURL(objectURL);
  $('#run').disabled=false;
  $('#file').value='';
  upload=file;
  for(const [button,,url] of samples) $(button).setAttribute('aria-pressed',String(file===url));
  if(typeof file==='string'){
    $('#preview').src=file;
    $('#source').textContent=samples.find(([, ,url])=>url===file)[1];
  }else{
    if(!file || !['image/jpeg','image/png'].includes(file.type) || file.size>8388608 || file.size===0){
      $('#preview').removeAttribute('src');$('#run').disabled=true;$('#source').textContent='Invalid file';
      return setStatus('Choose again','Use a JPEG or PNG up to 8 MB.','bad');
    }
    objectURL=URL.createObjectURL(file);$('#preview').src=objectURL;$('#source').textContent='Local photo';
  }
  setStatus('Ready','Choose a photo and run the check.');
}
$('#file').onchange=e=>{if(e.target.files.length)select(e.target.files[0])};
for(const [button,,url] of samples) $(button).onclick=()=>select(url);
const drop=$('.stage');
drop.ondragover=e=>{e.preventDefault();drop.classList.add('drag')};
drop.ondragleave=()=>drop.classList.remove('drag');
drop.ondrop=e=>{e.preventDefault();drop.classList.remove('drag');select(e.dataTransfer.files[0])};
select('./example.jpg');
async function health(){
  try{
    const data=await (await fetch(endpoint+'/health',{signal:AbortSignal.timeout(5000)})).json();
    if(!data.mouth_gate?.ready || data.mouth_gate.version!=='clip-v2' || data.modules.module_a_mucosal.is_placeholder || data.modules.module_b_dental.is_placeholder) throw Error();
    $('#health').textContent='●  Models online';$('#health').className='tag';
    return true;
  }catch{$('#health').textContent='Check local service';$('#health').className='tag bad';return false}
}
health();
const groups = { normal:'typical', benign_inflammatory:'irritation', opmd:'patch_to_monitor', suspected_malignant:'high_concern' };
async function runPhoto(photo, signal) {
  const file = typeof photo === 'string' ? await (await fetch(photo,{signal})).blob() : photo;
  const form = new FormData();
  form.append('image',file,file.type==='image/png'?'sample.png':'sample.jpg');
  async function predict(path) {
    const response = await fetch(endpoint+path,{method:'POST',body:form,signal,redirect:'error'});
    const data = await response.json();
    if (response.status === 422 && ['MOUTH_PHOTO_REQUIRED','IMAGE_QUALITY_REJECTED'].includes(data.detail?.code))
      return { rejection:data.detail };
    if (!response.ok || data.is_placeholder !== false || data.mouth_verified !== true)
      throw Error('The photo or model could not be verified.');
    return data;
  }
  const [a,b] = await Promise.all([predict('/predict'),predict('/predict/dental')]);
  if (a.rejection || b.rejection) {
    if (!a.rejection || a.rejection.code !== b.rejection?.code) throw Error('Photo checks disagree. No scores shown.');
    return { rejection:a.rejection };
  }
  const models = {
    lesion:{ group:groups[a.label], confidence:a.confidence, modelVersion:a.model_version,
      breakdown:Object.entries(a.probabilities).map(([key,probability])=>({group:groups[key],probability})) },
    dental:b.findings.map(item=>({...item,finding:item.label})), dentalModelVersion:b.model_version
  };
  const report = explainPhoto(models,makeT('en'));
  if (report?.rows.length !== 6 || models.lesion.group !== report.rows[0].key)
    throw Error('The model returned incomplete or inconsistent scores.');
  const patterns=await runPatterns(file,signal).catch(()=> 'unavailable');
  return {models,quality:a.image_quality,patterns};
}
$('#run').onclick=async()=>{
  const controller=request=new AbortController();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
  $('#run').disabled=true;
  setStatus('Checking','Verifying the photo and running both models…');
  try {
    if (!await health()) throw Error('Start the local model service and try again.');
    if (controller.signal.aborted) return;
    const data=await runPhoto(upload,signal);
    if (controller.signal.aborted) return;
    if (data.rejection) return setStatus('Retake photo',data.rejection.message,'bad');
    setStatus('Accepted','','');
    result=data;
    renderReport();
  } catch(error) {
    if (!controller.signal.aborted) setStatus('Unavailable',error.message,'bad');
  } finally { if(request===controller) $('#run').disabled=false; }
};
$('#check').onclick=async()=>{
  $('#check').disabled=true;
  $('#checks').replaceChildren();
  try {
    for (const [button,name,url] of samples) {
      const line=document.createElement('li');
      line.textContent=name+' · Checking…';
      $('#checks').append(line);
      try {
        const data=await runPhoto(url,AbortSignal.timeout(30000));
        const expected=button==='#logo';
        const passed=expected ? data.rejection?.code==='MOUTH_PHOTO_REQUIRED' : !data.rejection && Array.isArray(data.patterns);
        const t=makeT('en');
        const detail=data.rejection ? data.rejection.message : (Array.isArray(data.patterns)
          ? data.patterns.map(p=>t('research.'+p.key)+' '+(p.score*100).toFixed(1)+'%').join(' · ')
          : t('research.unavailable'))+' · '+explainPhoto(data.models,t).summary.join(' ');
        line.textContent=name+' · '+(passed?'Passed':'Unexpected result')+' · '+detail;
      } catch(error) { line.textContent=name+' · Unavailable · '+error.message; }
    }
  } finally { $('#check').disabled=false; }
};

async function showEvaluation() {
  const panel=$('#evaluation');
  try {
    const response=await fetch('http://127.0.0.1:8001/metrics',{signal:AbortSignal.timeout(8000),redirect:'error'});
    const {report,version}=await response.json();
    if(version!=='sonata-clip-linear-1') throw Error();
    const el=(tag,value)=>{const item=document.createElement(tag);item.textContent=value;return item};
    const {train,validation,test}=report.sizes;
    const table=document.createElement('table');
    const header=document.createElement('tr');
    header.append(...['Pattern','Precision','Recall'].map(name=>el('th',name)));
    table.append(header);
    for(const [key,name] of [['calculus','Tartar'],['ulcer','Mouth ulcer'],['discoloration','Discoloration']]){
      const entry=report.classes[key];
      const row=document.createElement('tr');
      row.append(el('td',name+(entry.enabled?'':' · withheld')),
        ...[entry.test.precision,entry.test.recall].map(n=>el('td',(100*n).toFixed(1)+'%')));
      table.append(row);
    }
    panel.replaceChildren(el('p',train+' training · '+validation+' validation · '+test+' test photos'),table,
      el('p','Precision measures how many flags matched a label. Recall measures how many labeled examples were flagged. These results cover accepted photos from one dataset only.'));
  } catch {panel.textContent='Local training results unavailable.'}
}
showEvaluation();
