"use strict";
const API="https://tie.digitraffic.fi/api", AREAS=["Riihimäki","Hyvinkää","Nurmijärvi","Vantaa","Helsinki"];
const $=id=>document.getElementById(id); let stations=[],model=null,loading=false; const observations=[],lastSeen=new Map(); let db=null; const dbReady=new Promise(resolve=>{if(!("indexedDB" in window)){resolve(null);return}const request=indexedDB.open("traffic-monitor",1);request.onupgradeneeded=()=>{const d=request.result;if(!d.objectStoreNames.contains("observations"))d.createObjectStore("observations",{keyPath:"id",autoIncrement:true})};request.onsuccess=()=>{db=request.result;resolve(db)};request.onerror=()=>resolve(null)});
const api=async path=>{
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 try{
  const r=await fetch(API+path,{headers:{"Digitraffic-User":"traffic-monitor/0.1 github-pages"},cache:"no-store",signal:controller.signal});
  if(!r.ok)throw Error("HTTP "+r.status);
  return await r.json();
 }catch(e){if(e.name==="AbortError")throw Error("Verkkopyyntö aikakatkaistu (15 s)");throw e}
 finally{clearTimeout(timer)}
};
function isVt3(s){
 const p=s.properties||{}, road=p.roadAddress?.roadNumber;
 return road!=null?Number(road)===3:/^(?:vt\s*3|tie\s*3)(?:\b|_)/i.test(p.name||p.names?.fi||"");
}
function matchArea(s){
 const p=s.properties||{}, name=[p.name,p.names?.fi,p.stationName].filter(Boolean).join(" ").toLowerCase();
 const municipality=AREAS.find(a=>a.toLowerCase()===String(p.municipality||"").toLowerCase());
 if(municipality)return municipality;
 return AREAS.find(a=>name.includes(a.toLowerCase()))||
 (/lemmenmäki|herajoki|parmala/.test(name)?"Riihimäki":/noppo/.test(name)?"Hyvinkää":/klaukkala|nummimäki|karhunkorpi|kotamäki/.test(name)?"Nurmijärvi":/keimola|kivistö/.test(name)?"Vantaa":/pirkkola/.test(name)?"Helsinki":undefined);
}
function onRoute(s){
 if(!isVt3(s))return false;
 const p=s.properties||{},lat=s.geometry?.coordinates?.[1];
 if(p.municipality&& !AREAS.some(a=>a.toLowerCase()===String(p.municipality).toLowerCase()))return false;
 return !!matchArea(s)||(!p.municipality&&Number.isFinite(lat)&&lat>=60.15&&lat<=60.78);
}
function stationMapUrl(s){
 const c=s?.geometry?.coordinates;
 if(!Array.isArray(c)||c.length<2||!Number.isFinite(c[0])||!Number.isFinite(c[1])||Math.abs(c[0])>180||Math.abs(c[1])>90)return "";
 return "https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(c[1]+","+c[0]);
}
function stationLabel(node,name,url){
 if(!url){node.textContent=name;return}
 const a=document.createElement("a");a.textContent=name;a.href=url;a.target="_blank";a.rel="noopener noreferrer";a.title="Avaa aseman sijainti Google Mapsissa";node.append(a);
}
function northFirst(a,b){
 const pa=a.properties?.roadAddress||{},pb=b.properties?.roadAddress||{};
 if(Number.isFinite(pa.roadSection)&&Number.isFinite(pb.roadSection))return pb.roadSection-pa.roadSection||(pb.distanceFromRoadSectionStart||0)-(pa.distanceFromRoadSectionStart||0);
 return (b.geometry?.coordinates?.[1]||0)-(a.geometry?.coordinates?.[1]||0);
}
function presetDirection(p){
 const n=String(p.presentationName||"").toLowerCase(),d=String(p.direction||""),c=String(p.directionCode??"");
 if(/ramppi|tienpinta|maisema|(?:tie|vt)\s*(?!3\b)\d+/.test(n))return "";
 if(c==="1"||d==="INCREASING_DIRECTION")return "Pohjoinen";
 if(c==="2"||d==="DECREASING_DIRECTION")return "Etelä";
 if(["3","4"].includes(c)||d.startsWith("CROSSING_ROAD"))return "";
 if(/tampereelle|hämeenlinnaan|pohjoiseen|pohjoinen/.test(n))return "Pohjoinen";
 if(/helsinkiin|etelään|etelä/.test(n))return "Etelä";
 return "";
}
function cameraTitle(s,p){
 const name=s.properties?.name||s.properties?.names?.fi||s.id;
 return String(name).replace(/^(?:vt\s*3|tie\s*3)[_\s,.-]*/i,"VT3 ").replaceAll("_"," ")+" – "+(presetDirection(p)||p.presentationName||"Kuvaussuunta tuntematon");
}
function displayPresets(s){
 const all=getPresets(s);
 const directional=all.filter(p=>presetDirection(p));
 return directional.length?directional:all;
}
function imgUrl(p){const u=p.imageUrl||p.imageUrlBase||("https://weathercam.digitraffic.fi/"+p.id+".jpg");return u.startsWith("https://")?u:null}
function getPresets(s){return (s.properties?.presets||[]).filter(p=>p.inCollection!==false&&p.id)}
const cameraHeaders=["havaittu_aika_iso","kamera","esiasento","kuvan_aikaleima_iso","henkiloautot","kuorma_autot","bussit","moottoripyorat","yhteensa","luottamus_keskiarvo","luottamus_minimi","luottamus_maksimi","kuva_url"];
const AUTO_EXPORT_MS=3600000;
function exportName(kind,ext,date=new Date()){return "traffic-monitor-"+date.toISOString().replaceAll(":","-")+"-"+kind+"."+ext}
function cameraWorkbook(rows,xlsx){
 const numeric=new Set(cameraHeaders.slice(4,12));
 const cells=rows.map(o=>cameraHeaders.map(k=>{
  const v=o[k];if(v==null||v==="")return null;
  if(numeric.has(k)){const n=Number(v);return Number.isFinite(n)?n:null}
  return String(v);
 }));
 const wb=xlsx.utils.book_new(),ws=xlsx.utils.aoa_to_sheet([cameraHeaders,...cells]);
 ws["!cols"]=[{wch:27},{wch:32},{wch:18},{wch:27},...Array.from({length:8},()=>({wch:24})),{wch:65}];
 if(ws["!ref"])ws["!autofilter"]={ref:ws["!ref"]};
 xlsx.utils.book_append_sheet(wb,ws,"Kamerahavainnot");return wb;
}
async function cameraDownload(){
 try{
  await restoreObservations();if(!observations.length){$("cameraExportStatus").textContent="Ei tallennettuja kamerahavaintoja.";return}
  await loadLibrary("https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js",()=>!!window.XLSX);
  const wb=cameraWorkbook(observations,window.XLSX);
  window.XLSX.writeFile(wb,exportName("kamerat","xlsx"),{compression:true});
  $("cameraExportStatus").textContent="Excel-vienti käynnistetty: "+observations.length+" riviä.";
 }catch(e){$("cameraExportStatus").textContent="Excel-vienti epäonnistui: "+e.message}
}
async function record(o){observations.push(o);$("logcount").textContent=observations.length+" havaintoa";const d=await dbReady;if(d){try{d.transaction("observations","readwrite").objectStore("observations").add(o)}catch(e){console.warn("Tallennus epäonnistui",e)}}}
async function restoreObservations(){const d=await dbReady;if(!d)return;await new Promise(resolve=>{const req=d.transaction("observations","readonly").objectStore("observations").getAll();req.onsuccess=()=>{observations.splice(0,observations.length,...req.result);$("logcount").textContent=observations.length+" havaintoa";resolve()};req.onerror=()=>resolve()})}
async function clearObservations(){observations.length=0;lastSeen.clear();$("logcount").textContent="0 havaintoa";const d=await dbReady;if(d)d.transaction("observations","readwrite").objectStore("observations").clear()}
function render(){const area=$("area").value,items=stations.filter(s=>area==="all"||matchArea(s)===area);const root=$("cards");root.replaceChildren();for(const s of items){for(const p of displayPresets(s)){const section=document.createElement("section");section.className="card";const title=document.createElement("h3");stationLabel(title,cameraTitle(s,p),stationMapUrl(s));const info=document.createElement("p");info.className="muted";info.textContent="Kameran esiasento: "+p.id+" · "+(p.presentationName||"suuntaa ei ilmoitettu");const canvas=document.createElement("canvas");canvas.width=640;canvas.height=360;canvas.dataset.url=imgUrl(p)||"";canvas.dataset.camera=s.properties?.name||s.id;canvas.dataset.preset=p.id;canvas.dataset.imageTime=p.lastUpdated||p.measuredTime||p.timestamp||"";const result=document.createElement("p");result.className="muted";result.textContent="Kuvaa ladataan…";const link=document.createElement("a");link.textContent="Avaa alkuperäinen kuva";link.href=canvas.dataset.url;link.target="_blank";link.rel="noopener noreferrer";section.append(title,info,canvas,result,link);root.append(section);draw(canvas,result)}}if(!root.children.length)root.textContent="Valitulta alueelta ei löytynyt keruussa olevaa kameraa. Tarkista kameraluettelo Fintrafficista."}
const libraryLoads=new Map();
function loadLibrary(src,ready){
 if(ready())return Promise.resolve();
 if(libraryLoads.has(src))return libraryLoads.get(src);
 const promise=new Promise((resolve,reject)=>{
  const script=document.createElement("script");script.src=src;script.async=true;
  const fail=()=>{clearTimeout(timer);script.remove();reject(Error("Kirjaston lataus epäonnistui"))};
  const timer=setTimeout(fail,20000);
  script.onload=()=>{clearTimeout(timer);if(ready())resolve();else fail()};
  script.onerror=fail;document.head.append(script);
 }).catch(e=>{libraryLoads.delete(src);throw e});
 libraryLoads.set(src,promise);return promise;
}
let modelLoading=null;
async function detector(){
 if(model)return model;
 if(!modelLoading)modelLoading=(async()=>{
  await loadLibrary("https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js",()=>!!window.tf);
  await loadLibrary("https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js",()=>!!window.cocoSsd);
  model=await window.cocoSsd.load();return model;
 })().finally(()=>{modelLoading=null});
 return modelLoading;
}
async function draw(canvas,result){const url=canvas.dataset.url;if(!url){result.textContent="Kuvaosoite puuttuu";return}const ctx=canvas.getContext("2d"),img=new Image();img.crossOrigin="anonymous";img.onload=async()=>{canvas.height=Math.round(canvas.width*img.height/img.width);ctx.drawImage(img,0,0,canvas.width,canvas.height);result.textContent="Kuva ladattu · "+new Date().toLocaleTimeString("fi-FI");if(!$("detect").checked)return;try{result.textContent="Tunnistetaan ajoneuvoja…";const m=await detector();const found=(await m.detect(canvas)).filter(o=>["car","truck","bus","motorcycle"].includes(o.class));ctx.strokeStyle="#70ffac";ctx.lineWidth=3;ctx.font="15px sans-serif";for(const o of found){const [x,y,w,h]=o.bbox;ctx.strokeRect(x,y,w,h);ctx.fillStyle="#70ffac";ctx.fillText(o.class+" "+Math.round(o.score*100)+"%",x,Math.max(16,y-4))}result.textContent="Kuvassa tunnistettuja ajoneuvoja: "+found.length+" (ei liikennevirran mittaus)";
const camera=canvas.dataset.camera,preset=canvas.dataset.preset,imageTime=canvas.dataset.imageTime;
const key=camera+"|"+preset;const sample=document.createElement("canvas");sample.width=32;sample.height=18;const sx=sample.getContext("2d",{willReadFrequently:true});sx.drawImage(img,0,0,32,18);const pixels=sx.getImageData(0,0,32,18).data;let hash=2166136261;for(let i=0;i<pixels.length;i+=4){hash=Math.imul(hash^pixels[i],16777619);hash=Math.imul(hash^pixels[i+1],16777619);hash=Math.imul(hash^pixels[i+2],16777619)}const fingerprint=imageTime||String(hash>>>0);
if(lastSeen.get(key)!==fingerprint){lastSeen.set(key,fingerprint);
const counts={car:0,truck:0,bus:0,motorcycle:0};found.forEach(o=>counts[o.class]++);
const scores=found.map(o=>o.score);
record({havaittu_aika_iso:new Date().toISOString(),kamera:camera,esiasento:preset,kuvan_aikaleima_iso:imageTime,henkiloautot:counts.car,kuorma_autot:counts.truck,bussit:counts.bus,moottoripyorat:counts.motorcycle,yhteensa:found.length,luottamus_keskiarvo:scores.length?(scores.reduce((x,y)=>x+y,0)/scores.length).toFixed(3):"",luottamus_minimi:scores.length?Math.min(...scores).toFixed(3):"",luottamus_maksimi:scores.length?Math.max(...scores).toFixed(3):"",kuva_url:url});
}}catch(e){result.textContent="Tunnistus ei onnistunut: "+e.message}};img.onerror=()=>{result.textContent="Kuvan lataus epäonnistui (verkko/CORS). Avaa alkuperäinen kuva linkistä."};img.src=url+(url.includes("?")?"&":"?")+"t="+Math.floor(Date.now()/600000)}
async function loadCameras(){const j=await api("/weathercam/v1/stations");const features=j.features||[];stations=features.filter(s=>onRoute(s)&&getPresets(s).length).sort(northFirst);render();return stations.length}
// LAM history is independent of camera observations.
const lamMemory=new Map();
const lamDbReady=new Promise(resolve=>{
 if(!("indexedDB" in window)){resolve(null);return}
 const r=indexedDB.open("traffic-monitor-lam",1);
 r.onupgradeneeded=()=>{r.result.createObjectStore("measurements",{keyPath:"key"})};
 r.onsuccess=()=>resolve(r.result);r.onerror=()=>resolve(null);r.onblocked=()=>resolve(null);
});
const lamHeaders=["Havaintoaika ISO (UTC)","Mittausaika ISO (UTC)","Aseman ID","Aseman nimi","Pohjoiseen keskinopeus (km/h)","Pohjoiseen liikennemäärä (ajon./h)","Etelään keskinopeus (km/h)","Etelään liikennemäärä (ajon./h)"];
function isoTime(value){
 if(typeof value!=="string"||!value)return "";
 const date=new Date(value);return Number.isFinite(date.getTime())?date.toISOString():"";
}
function lamRow(s,d,observed){
 const rawValues=d?.sensorValues??d?.properties?.sensorValues;
 const values=Array.isArray(rawValues)?rawValues:[];
 const times=[];
 function measurement(name){
  const sensor=values.find(v=>v.name===name);
  const raw=sensor?.value??sensor?.sensorValue;
  const n=typeof raw==="number"?raw:typeof raw==="string"&&raw.trim()!==""?Number(raw):NaN;
  if(!Number.isFinite(n)||n<0)return null;
  const t=isoTime(sensor?.measuredTime||sensor?.timestamp);
  if(t)times.push(t);return n;
 }
 const metrics=[1,2].flatMap(direction=>[measurement("KESKINOPEUS_5MIN_LIUKUVA_SUUNTA"+direction),measurement("OHITUKSET_5MIN_LIUKUVA_SUUNTA"+direction)]);
 const id=String(s.properties?.id??s.id??"");
 const name=String(s.properties?.name||s.properties?.names?.fi||id);
 const measured=times.sort().at(-1)||isoTime(d?.dataUpdatedTime||d?.measuredTime);
 // One sample per station and UTC observation minute; the source timestamp is kept separately.
 const key=id+"|"+observed.slice(0,16);
 return {key,observed,measured,id,name,metrics,mapUrl:stationMapUrl(s)};
}
function lamArray(row){return [row.observed,row.measured,row.id,row.name,...row.metrics]}
function lamFormat(n){return n===null?"—":n.toLocaleString("fi-FI",{maximumFractionDigits:1})}
function lamStatus(message){$("lamLogStatus").textContent=message}
async function lamSave(rows){
 const valid=rows.filter(r=>r.metrics.some(v=>v!==null));
 for(const r of valid)lamMemory.set(r.key,r);
 const db=await lamDbReady;
 if(!db){lamStatus(lamMemory.size+" mittausriviä (vain tämän sivun muistissa)");return}
 try{
  await new Promise((resolve,reject)=>{
   const tx=db.transaction("measurements","readwrite");
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
   const store=tx.objectStore("measurements");for(const r of valid)store.put(r);
  });
  for(const r of valid)lamMemory.delete(r.key);
  const count=await new Promise((resolve,reject)=>{const r=db.transaction("measurements","readonly").objectStore("measurements").count();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
  lamStatus(count+" tallennettua mittausriviä");
 }catch(e){lamStatus("Pysyvä tallennus epäonnistui; "+lamMemory.size+" riviä sivun muistissa")}
}
async function lamRead(){
 const db=await lamDbReady;
 const rows=new Map();
 if(db){
  const stored=await new Promise((resolve,reject)=>{const r=db.transaction("measurements","readonly").objectStore("measurements").getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
  for(const r of stored)rows.set(r.key,r);
 }
 for(const r of lamMemory.values())rows.set(r.key,r);
 return [...rows.values()].sort((a,b)=>a.observed.localeCompare(b.observed)||a.name.localeCompare(b.name,"fi"));
}
function lamWorkbook(rows,xlsx){
 const wb=xlsx.utils.book_new(),ws=xlsx.utils.aoa_to_sheet([lamHeaders,...rows.map(lamArray)]);
 ws["!cols"]=[{wch:27},{wch:27},{wch:14},{wch:35},{wch:26},{wch:30},{wch:26},{wch:30}];
 if(ws["!ref"])ws["!autofilter"]={ref:ws["!ref"]};
 xlsx.utils.book_append_sheet(wb,ws,"LAM-mittaukset");
 return wb;
}
async function lamDownload(){
 try{
  const rows=await lamRead();if(!rows.length){$("lamExportStatus").textContent="Ei tallennettuja mittauksia.";return}
  await loadLibrary("https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js",()=>!!window.XLSX);
  const wb=lamWorkbook(rows,window.XLSX);
  window.XLSX.writeFile(wb,exportName("lam","xlsx"),{compression:true});
  $("lamExportStatus").textContent="Excel-vienti käynnistetty: "+rows.length+" riviä.";
 }catch(e){$("lamExportStatus").textContent="Excel-vienti epäonnistui: "+e.message}
}
function renderLamTable(rows){
 const body=$("lamRows");body.replaceChildren();
 for(const row of rows){
  const tr=document.createElement("tr");
  const cells=[row.name,...row.metrics.map(lamFormat)];
  cells.forEach((value,i)=>{const td=document.createElement(i===0?"th":"td");if(i===0){td.scope="row";stationLabel(td,value,row.mapUrl)}else td.textContent=value;tr.append(td)});
  body.append(tr);
 }
}
let lamLoading=false;
async function loadTms(){
 if(lamLoading)return;lamLoading=true;
 $("lamRefresh").disabled=true;
 $("tmsStatus").textContent="Haetaan LAM-mittauksia…";
 try{
  const j=await api("/tms/v1/stations");
  const selected=(j.features||[]).filter(onRoute).sort(northFirst);
  if(!selected.length){renderLamTable([]);$("tmsStatus").textContent="VT3:n LAM-asemia ei löytynyt valitulta tieosuudelta.";return}
  const data=await Promise.allSettled(selected.map(s=>api("/tms/v1/stations/"+(s.properties?.id??s.id)+"/data")));
  const observed=new Date().toISOString();
  const rows=selected.map((s,i)=>lamRow(s,data[i].status==="fulfilled"?data[i].value:null,observed));
  renderLamTable(rows);
  const failures=data.filter(d=>d.status==="rejected").length;
  const valid=rows.filter(r=>r.metrics.some(v=>v!==null));
  const latest=valid.map(r=>r.measured).filter(Boolean).sort().at(-1);
  $("tmsStatus").textContent=selected.length+" LAM-asemaa · "+valid.length+" asemaa palautti mittausarvoja · haettu "+new Date(observed).toLocaleString("fi-FI")+(latest?" · uusin lähteen mittausaika "+new Date(latest).toLocaleString("fi-FI"):" · lähteen aikaleima puuttuu")+(failures?" · "+failures+" aseman haku epäonnistui":"")+(latest&&Date.now()-Date.parse(latest)>180000?" · lähteen data yli 3 min vanhaa":"");
  void lamSave(rows).catch(e=>lamStatus("Tallennusvirhe: "+e.message));
 }catch(e){$("tmsStatus").textContent="LAM-tietoja ei saatu: "+e.message+" (mahdolliset taulukossa olevat luvut ovat aiemmalta hakukerralta)"}
 finally{lamLoading=false;$("lamRefresh").disabled=false}
}
async function refreshCameras(){
 if(loading)return;loading=true;$("status").textContent="Päivitetään…";
 try{const n=await loadCameras();$("status").textContent=n+" kamera-asemaa · "+stations.reduce((sum,s)=>sum+displayPresets(s).length,0)+" kuvaa · tarkistettu "+new Date().toLocaleTimeString("fi-FI")}
 catch(e){$("status").textContent="Kameraluetteloa ei saatu: "+e.message}
 finally{loading=false}
}
function refresh(){void refreshCameras();void loadTms()}
$("lamDownload").addEventListener("click",lamDownload);setInterval(()=>{if($("lamAutoDownload").checked&&document.visibilityState==="visible")lamDownload()},AUTO_EXPORT_MS);
$("cameraDownload").addEventListener("click",cameraDownload);$("clear").addEventListener("click",clearObservations);$("refresh").addEventListener("click",refresh);$("area").addEventListener("change",render);$("detect").addEventListener("change",render);void restoreObservations().catch(console.warn);refresh();setInterval(refreshCameras,60000);setInterval(loadTms,60000);$("lamRefresh").addEventListener("click",loadTms);document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")void loadTms()});setInterval(()=>{if($("autoDownload").checked&&observations.length&&document.visibilityState==="visible")cameraDownload()},AUTO_EXPORT_MS);

// PWA: asennuskehotus ja sovelluksen staattisen kuoren offline-välimuisti.
let installPrompt=null;
window.addEventListener("beforeinstallprompt",event=>{event.preventDefault();installPrompt=event;$("install").hidden=false});
$("install").addEventListener("click",async()=>{if(!installPrompt)return;const p=installPrompt;installPrompt=null;$("install").hidden=true;await p.prompt()});
window.addEventListener("appinstalled",()=>{$("install").hidden=true;installPrompt=null});
if("serviceWorker" in navigator)window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(console.warn));
