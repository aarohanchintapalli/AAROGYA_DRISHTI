import {useEffect, useRef, useState} from 'react';
import {fileToCanvas, checkUploadPhoto} from './services/aiEngineService';

const words = {
 en:['Compare with live AI','This sends the photo to Render and Cloudflare. Use an authorized demo image only. Never send patient data.','Send demo photo','Cancel','Checking online…','Live AI unavailable. The on-device report is still available.','Live model output','Experimental. The server misclassified a logo during testing. This cannot confirm or rule out a condition.','Local photo check failed. Nothing was sent.'],
 te:['లైవ్ AIతో పోల్చండి','ఫోటో Render, Cloudflare సేవలకు పంపబడుతుంది. అనుమతి ఉన్న డెమో ఫోటో మాత్రమే వాడండి. రోగి డేటా పంపవద్దు.','డెమో ఫోటో పంపండి','రద్దు','పరిశీలిస్తోంది…','లైవ్ AI అందుబాటులో లేదు. స్థానిక నివేదికను చూడండి.','లైవ్ మోడల్ ఫలితం','ప్రయోగం మాత్రమే. పరీక్షలో సర్వర్ లోగోను తప్పుగా గుర్తించింది. ఇది వ్యాధిని నిర్ధారించలేదు లేదా తోసిపుచ్చలేదు.','ఫోటో తనిఖీ విఫలమైంది. ఏదీ పంపలేదు.'],
 hi:['लाइव AI से तुलना करें','फ़ोटो Render और Cloudflare को भेजी जाएगी। केवल अधिकृत डेमो फ़ोटो इस्तेमाल करें। मरीज़ का डेटा न भेजें।','डेमो फ़ोटो भेजें','रद्द करें','ऑनलाइन जाँच जारी है…','लाइव AI उपलब्ध नहीं है। फ़ोन की रिपोर्ट अब भी उपलब्ध है।','लाइव मॉडल का परिणाम','केवल प्रयोग के लिए। परीक्षण में सर्वर ने लोगो को गलत पहचाना। इससे रोग की पुष्टि या खंडन नहीं किया जा सकता।','फ़ोटो जाँच विफल रही। कुछ नहीं भेजा गया।']
};

// Rendered only for the file that passed the full local screening.
export function LivePhoto({file,lang}:{file:File|string;lang:keyof typeof words}){
 const t=words[lang];
 const [step,setStep]=useState<'idle'|'confirm'|'sending'|'error'|'invalid'|'done'>('idle');
 const [summary,setSummary]=useState<string[]>([]);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function send(){
   if(active.current || step!=='confirm')return;
   const controller=new AbortController();
   active.current=controller;
   const timeout=setTimeout(()=>controller.abort(),90000);
   setStep('sending');
   let checked=false;
   try{
     const source=typeof file==='string' ? await (await fetch(file)).blob() : file;
     // Re-encode the pixels with a neutral filename to omit the original EXIF data.
     const canvas=await fileToCanvas(source);
     const jpeg=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(),'image/jpeg',0.90));
     await checkUploadPhoto(jpeg);
     checked=true;
     if(controller.signal.aborted)throw new Error('Timed out');
     const form=new FormData();
     form.append('file',jpeg,'demo.jpg');
     const res=await fetch('https://aarogya-drishti-ai.onrender.com/api/analyze-oral-image',{
       method:'POST',body:form,signal:controller.signal,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer'
     });
     if(!res.ok)throw new Error();
     const payload=await res.json();
     const result=payload?.result;
     if(payload?.status!=='success'||typeof result?.classification!=='string'||!result.classification.trim())throw new Error();
     const observations=Array.isArray(result.observations)?result.observations:[];
     setSummary([result.classification.replaceAll('_',' ').slice(0,80),
       ...observations.filter((s:unknown)=>typeof s==='string').slice(0,3).map((s:string)=>s.slice(0,220))]);
     setStep('done');
   } catch { setStep(checked?'error':'invalid'); }
   finally{active.current=null;clearTimeout(timeout);}
 }
 return <section className="cloud-demo" aria-live="polite">
   {step==='done'?<><strong>{t[6]}</strong><p>{t[7]}</p>{summary.map((s,i)=><div key={i}>{s}</div>)}</>:
    step==='sending'?<p>{t[4]}</p>:
    step==='confirm'?<><p>{t[1]}</p><button className="run" onClick={()=>void send()}>{t[2]}</button>
    <button className="reset" onClick={()=>setStep('idle')}>{t[3]}</button></>:
    <>{step==='error'&&<p>{t[5]}</p>}{step==='invalid'&&<p>{t[8]}</p>}
    <button className="reset" onClick={()=>setStep('confirm')}>{t[0]} ↗</button></>}
 </section>;
}
