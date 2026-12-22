import {useEffect, useRef, useState} from 'react';
import {makeT} from './portal/lib';
import {PatternChecks} from './portal/PatternChecks';
import {PhotoReport} from './portal/PhotoReport';
import type {TrainedModels} from './portal/patient/ScreeningPage';
import {runOfflineScreening, type OfflineScreeningResult} from './services/aiEngineService';
import reference from './services/scoreReference.json';
import './device.css';
import {prepareScreeningPhoto} from './services/screeningPhoto';
import { LivePhoto } from './LivePhoto';

const copy={
 en:['Photo check','Villages','Portal','Check a mouth photo','Use a clear close-up with good lighting. Photos stay on this device unless you choose a live comparison.','Camera','Choose photo','Try a sample','Run all checks','Checking photo…','Choose a still JPEG or PNG up to 8 MB.','Clear','Village directory','Search by village, mandal or PIN','No matches','Team portal','This portal uses the live Render server. Only use demo data. Portal photos and voice requests are sent online.','Open portal','Server unavailable. Check your internet and retry. Photo checks and village search still work offline.','Connected','DEMO AI · Offline','The local model could not complete the check. Try again.','Check connection','Noncommercial research · Sonata by Kellection · CC BY-NC 4.0','Photo is dark or blurred. Retake in good lighting.'],
 te:['ఫోటో పరీక్ష','గ్రామాలు','పోర్టల్','నోటి ఫోటో పరీక్ష','మంచి వెలుతురులో దగ్గరగా తీయండి. లైవ్ పోలిక ఎంచుకుంటే మాత్రమే ఫోటో పంపబడుతుంది.','కెమెరా','ఫోటో ఎంచుకోండి','నమూనాలు','పరీక్షించండి','పరిశీలిస్తోంది…','8 MB లోపు JPEG లేదా PNG ఎంచుకోండి.','తొలగించు','గ్రామాల జాబితా','గ్రామం, మండలం లేదా పిన్ కోడ్','ఫలితాలు లేవు','సేవల పోర్టల్','ఈ పోర్టల్ Render సర్వర్‌కు కనెక్ట్ అవుతుంది. నమూనా డేటా మాత్రమే వాడండి. పోర్టల్ ఫోటోలు, వాయిస్ అభ్యర్థనలు ఆన్‌లైన్‌లో పంపబడతాయి.','పోర్టల్ తెరవండి','ఇంటర్నెట్ కనెక్షన్ తనిఖీ చేసి మళ్లీ ప్రయత్నించండి. ఫోటో పరీక్ష, గ్రామాల శోధన ఆఫ్‌లైన్‌లో పనిచేస్తాయి.','కనెక్ట్ అయింది','DEMO AI · ఆఫ్‌లైన్','పరీక్ష పూర్తి కాలేదు. మళ్లీ ప్రయత్నించండి.','కనెక్షన్ తనిఖీ','వాణిజ్యేతర పరిశోధన · Sonata by Kellection · CC BY-NC 4.0','ఫోటో స్పష్టంగా లేదు. మంచి వెలుతురులో మళ్లీ తీయండి.'],
 hi:['फ़ोटो जाँच','गाँव','पोर्टल','मुँह की फ़ोटो जाँचें','अच्छी रोशनी में पास से फ़ोटो लें। लाइव तुलना चुनने पर ही फ़ोटो भेजी जाती है।','कैमरा','फ़ोटो चुनें','नमूने','सभी जाँच चलाएँ','जाँच हो रही है…','8 MB तक की JPEG या PNG फ़ोटो चुनें।','हटाएँ','गाँव की सूची','गाँव, मंडल या पिन कोड खोजें','कोई परिणाम नहीं','सेवा पोर्टल','यह पोर्टल Render सर्वर से जुड़ता है। सिर्फ़ डेमो डेटा इस्तेमाल करें। पोर्टल की फ़ोटो और आवाज़ ऑनलाइन भेजी जाती हैं।','पोर्टल खोलें','इंटरनेट जाँचकर फिर प्रयास करें। फ़ोटो जाँच और गाँव की खोज ऑफलाइन काम करती हैं।','जुड़ा है','DEMO AI · ऑफलाइन','जाँच पूरी नहीं हुई। फिर प्रयास करें।','कनेक्शन जाँचें','गैर-व्यावसायिक शोध · Sonata by Kellection · CC BY-NC 4.0','फ़ोटो धुँधली या अँधेरी है। अच्छी रोशनी में फिर लें।']
};
const samples=['/example.jpg','/example-b.jpg','/example-c.jpg','/assets/nurse/aarogyalogo.png'];
export function DeviceHome(){
 const params=new URLSearchParams(location.search);
 const initialLang=params.get('language')||localStorage.aarogya_language;
 const [lang,setLang]=useState<keyof typeof copy>((['en','te','hi'].includes(initialLang) ? initialLang : 'en') as keyof typeof copy);
 const [tab,setTab]=useState(params.get('entry')==='connect'?2:0);
 const [file,setFile]=useState<File|string|null>(null);
 const [url,setUrl]=useState('');
 const [busy,setBusy]=useState(false);
 const [report,setReport]=useState<OfflineScreeningResult>();
 const [error,setError]=useState('');
 const [villages,setVillages]=useState<string[][]>([]);
 const [query,setQuery]=useState('');
 const [limit,setLimit]=useState(35);
 const [connected,setConnected]=useState(false);
 const [checking,setChecking]=useState(false);
 const waiting={en:'Connecting to Render… The first request may take a minute.',hi:'Render से जुड़ रहे हैं… पहली बार एक मिनट लग सकता है।',te:'Render సర్వర్‌కు కనెక్ట్ అవుతోంది… మొదటిసారి ఒక నిమిషం పట్టవచ్చు.'};
 const output=useRef<HTMLDivElement>(null);
 const opened=useRef(false);
 useEffect(()=>{
   if(opened.current)return;
   opened.current=true;
   const entry=new URLSearchParams(location.search).get('entry');
   if(!entry)return;
   history.replaceState(null,'','/');
   if(entry==='connect')void connect();
   if(entry==='selected'){
     setBusy(true);
     fetch('/selected-photo',{cache:'no-store'}).then(async response=>{
       if(!response.ok)throw Error('invalid');
       const photo=await response.blob();
       if(!photo.size || !['image/jpeg','image/png'].includes(photo.type))throw Error('invalid');
       setFile(new File([photo],photo.type==='image/png'?'photo.png':'photo.jpg',{type:photo.type}));
     }).catch(()=>setError(copy[lang][10])).finally(()=>setBusy(false));
   }
 },[]);
 const c=copy[lang],t=makeT(lang);
 useEffect(()=>{document.documentElement.lang=lang;localStorage.aarogya_language=lang;},[lang]);
 useEffect(()=>{fetch('/villages.json').then(r=>r.json()).then(setVillages).catch(()=>setVillages([]))},[]);
 useEffect(()=>{
   const src=typeof file==='string'?file:file?URL.createObjectURL(file):'';
   setUrl(src);
   return ()=>{ if(src.startsWith('blob:')) URL.revokeObjectURL(src) };
 },[file]);
 async function select(value:File|string){
   if(busy)return;
   setReport(undefined);setError('');
   if(typeof value==='string'){setFile(value);return;}
   setBusy(true);
   try{setFile(await prepareScreeningPhoto(value));}
   catch{setError(t('screening.invalidFile'));setFile(null);}
   finally{setBusy(false);}
 }
 async function check(){
   if(!file || busy)return;
   setBusy(true); setError('');setReport(undefined);
   try{
     const image=typeof file==='string'?await (await fetch(file)).blob():file;
     const result=await runOfflineScreening(image);
     if(!result.patterns || !result.lesion || result.dental.length!==2)throw Error('incomplete');
     setReport(result);
   }catch(e){
     const msg=e instanceof Error?e.message:'';
     setError(msg===t('screening.mouthRequired')?msg:/dark|small|blur/i.test(msg)?c[24]:c[21]);
   }finally{
     setBusy(false);
     setTimeout(()=>output.current?.scrollIntoView({behavior:'smooth',block:'start'}),100);
   }
 }
 async function connect(){
   if(checking)return;
   setChecking(true);
   setConnected(false);
   const controller=new AbortController();
   const timeout=window.setTimeout(()=>controller.abort(),75000);
   try{
     const r=await fetch('/api/v1/health',{signal:controller.signal,cache:'no-store'});
     const health=r.ok?(await r.json()).data:null;
     setConnected(health?.simulation===true && health.status==='HEALTHY' && health.database?.connected===true);
   }catch{setConnected(false)}
   finally{clearTimeout(timeout);setChecking(false)}
 }
 const q=query.trim().toLowerCase();
 const found=tab===1?villages.filter(row=>!q||row.some(v=>v?.toLowerCase().includes(q))):[];
 return <div className="device">
   <div className="sim">⚠️ SIMULATION SYSTEM — DEMO DATA ONLY — NOT FOR CLINICAL USE</div>
   <div className="device-inner">
   <div className="device-top"><img src="/assets/nurse/aarogyalogo.png" alt=""/><strong>Aarogya Drishti</strong>
   <select aria-label="Language" value={lang} onChange={e=>setLang(e.target.value as keyof typeof copy)} disabled={busy}>
    <option value="en">English</option><option value="te">తెలుగు</option><option value="hi">हिन्दी</option>
   </select></div>
   <div className="tabs">{c.slice(0,3).map((label,i)=><button key={i} disabled={busy} aria-pressed={i===tab} onClick={()=>{setTab(i);if(i===2)void connect();document.querySelector('.device')?.scrollTo(0,0)}}>{label}</button>)}</div>
   {tab===0?<><small className="offline">● {c[20]}</small><h1>{c[3]}</h1><p>{c[4]}</p>
    <div className="photo-box">
    {url&&<><img className="preview" src={url} alt={c[0]}/><button className="clear" disabled={busy} onClick={()=>{setFile(null);setError('');setReport(undefined)}}>{c[11]} ×</button></>}
    <div className="picks">{[0,1].map(i=><label key={i}><input type="file" disabled={busy} accept="image/jpeg,image/png,image/webp" capture={i===0?'environment':undefined} onChange={e=>{const f=e.target.files?.[0];if(f)select(f);e.target.value=''}}/>
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">{i===0?<><path d="M3 6h5l2-3h4l2 3h5v14H3z"/><circle cx="12" cy="13" r="4"/></>:<><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m3 17 6-6 4 4 3-3 5 5"/><circle cx="16" cy="8" r="1"/></>}</svg>{c[5+i]}</label>)}</div>
    <strong>{c[7]}</strong><div className="examples">{samples.map((src,i)=><button key={src} aria-label={c[7]+' '+(i+1)} disabled={busy} aria-pressed={src===file} onClick={()=>select(src)}><img src={src} alt=""/></button>)}</div>
    <button className="run" disabled={!file||busy} onClick={check}>{busy?c[9]:c[8]+' →'}</button>
    </div>
    <div ref={output} className="output" aria-live="polite">{error&&<div className="retake">{error}</div>}
    {report?.patterns&&<div className="photo-box">
      <button className="reset" onClick={()=>{setFile(null);setReport(undefined);document.querySelector('.device')?.scrollTo(0,0)}}>← {c[0]}</button>
      {file && <LivePhoto file={file} lang={lang}/>}
      <PatternChecks t={t} state={report.patterns}/>
      <PhotoReport t={t} models={{lesion:report.lesion&&{...report.lesion,modelVersion:reference.liningVersion},dental:report.dental as TrainedModels['dental'],dentalModelVersion:reference.dentalVersion}} quality={{brightness:report.imageQuality.brightness,blur_score:report.imageQuality.blurScore}}/>
    </div>}</div>
    <small>{c[23]}</small></>:tab===1?<><h1>{c[12]}</h1>
    <input type="search" placeholder={c[13]} value={query} onChange={e=>{setQuery(e.target.value);setLimit(35)}}/>
    <div className="photo-box">{found.slice(0,limit).map((v,i)=><div className="village" key={i}><b>{lang==='te'&&v[1]||v[0]}</b><span>{v[5]||'—'}</span><small>{(lang==='te'?v[3]:lang==='hi'?v[4]:v[2])||v[2]}{v[6]?' · '+v[6]:''}</small></div>)}
    {!found.length&&c[14]}{found.length>limit&&<button className="run" onClick={()=>setLimit(limit+35)}>+ {Math.min(35,found.length-limit)}</button>}</div>
    </>:<><h1>{c[15]}</h1><p>{c[16]}</p><div className="photo-box">
    <p role="status">{checking?waiting[lang]:connected?'● '+c[19]+' · Render':c[18]}</p>
    <button className="run" disabled={checking} onClick={()=>connected?location.assign('/?portal=1#/'):void connect()}>{connected?c[17]+' →':c[22]}</button>
    </div></>}
    <div className="device-build">Drishti · {import.meta.env.VITE_DRISHTI_BUILD}</div>
    </div></div>
}
