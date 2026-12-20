// Life Pray • Configuration (public web credentials only).
// Replace ALL REPLACE_* values with Firebase Web SDK config and Apps Script /exec URL.
export const CONFIG = Object.freeze({
  firebase: {
    apiKey: "AIzaSyBS0151QPl6rhZ3Oz-NuVbJI_tgWKE8qeQ",
    authDomain: "life-pray-8e998.firebaseapp.com",
    databaseURL: "https://life-pray-8e998-default-rtdb.asia-southeast1.firebasedatabase.app/",
    projectId: "life-pray-8e998",
    storageBucket: "life-pray-8e998.firebasestorage.app",
    messagingSenderId: "789209381028",
    appId: "1:789209381028:web:30abe27dd792dd027c0e31"
  },
  backend: "https://script.google.com/macros/s/AKfycbw_V2999WVpQhMLtVWxskFBQq24jUymo9eC6kZJew76dgvSdtgq1_1YarLjmFk0-ntl/exec",
  app: { name: "Life Pray", version: "3.0.0", language: "id-ID", requireVerifiedEmail: true },
  defaults: { location: { name: "", lat: null, lon: null, timezone: "" }, method: 20, school: 0, offset: 0, hijriOffset: 0, reminder: 10, azan: false, volume: 0.7, qari: "05" },
  cache: { code: "lp-v3", prayerMs: 3600000, quranMs: 86400000 * 7, maxEntries: 20 },
  flags: { publicJsonpFallback: true, consoleMetrics: true }
});
export const isConfigured = !Object.values(CONFIG.firebase).some(v => String(v).includes("REPLACE_"));
export const backendConfigured = !CONFIG.backend.includes("REPLACE_");
const FIREBASE = "https://www.gstatic.com/firebasejs/11.10.0/";
export const metrics = (name, start, details={}) => CONFIG.flags.consoleMetrics && console.info("[Life Pray]", name, Math.round(performance.now()-start)+" ms", details);
let sdkPromise;
export function getSDK() {
  if (!isConfigured) return Promise.reject(new Error("Firebase belum dikonfigurasi. Isi config.js terlebih dahulu."));
  if (!sdkPromise) sdkPromise = (async () => {
    const start = performance.now();
    const [app, auth, db] = await Promise.all([import(FIREBASE+"firebase-app.js"), import(FIREBASE+"firebase-auth.js"), import(FIREBASE+"firebase-database.js")]);
    const instance = app.getApps().length ? app.getApp() : app.initializeApp(CONFIG.firebase);
    const result = {...auth, ...db, app:instance, auth:auth.getAuth(instance), db:db.getDatabase(instance)};
    metrics("Firebase SDK init",start); return result;
  })().catch(e=>{sdkPromise=null;throw e;});
  return sdkPromise;
}
const memory = new Map(), pending = new Map();
function readCache(key, ttl) {
  let entry=memory.get(key);
  if (!entry) try {entry=JSON.parse(localStorage.getItem(CONFIG.cache.code+":"+key)||"null");} catch {}
  if(entry && Date.now()-entry.time < ttl) {memory.set(key,entry);return entry.data;}
}
function writeCache(key,data) {
  const entry={time:Date.now(),data}; memory.set(key,entry);
  while(memory.size>CONFIG.cache.maxEntries) memory.delete(memory.keys().next().value);
  // Only public content is cached persistently, never coordinates/prayer data or private user records.
  if(key.startsWith("surah") || key.startsWith("quranList")) try {
    localStorage.setItem(CONFIG.cache.code+":"+key,JSON.stringify(entry));
    const keys=Object.keys(localStorage).filter(k=>k.startsWith(CONFIG.cache.code+":"));
    if(keys.length>CONFIG.cache.maxEntries) {
      keys.sort((a,b)=>{try{return JSON.parse(localStorage.getItem(a)).time-JSON.parse(localStorage.getItem(b)).time;}catch{return 0;}});
      keys.slice(0,keys.length-CONFIG.cache.maxEntries).forEach(k=>localStorage.removeItem(k));
    }
  }catch{}
}
function jsonp(url) {
  // Only our configured public API, with random, scoped callback; no ID token or private payload.
  return new Promise((resolve,reject)=>{
    const cb="LP_CB_"+crypto.randomUUID().replaceAll("-","");
    const s=document.createElement("script"); let timer;
    const clean=()=>{clearTimeout(timer);s.remove();delete window[cb];};
    window[cb]=d=>{clean();resolve(d);};
    s.onerror=()=>{clean();reject(new Error("Backend tidak dapat diakses."));};
    timer=setTimeout(()=>{clean();reject(new Error("Backend timeout."));},15000);
    s.src=url+"&callback="+cb;document.head.append(s);
  });
}
export async function publicAPI(action, params={}, ttl=0, force=false) {
  if(!backendConfigured) throw new Error("URL Apps Script belum diisi pada config.js.");
  if(!["health","prayer","calendar","quranList","surah"].includes(action)) throw new Error("Action tidak diizinkan.");
  const query=new URLSearchParams({action,...params});const key=action+"?"+query.toString();
  const start=performance.now();
  if(!force && ttl) {const hit=readCache(key,ttl);if(hit!==undefined){metrics("API cache hit: "+action,start);return hit;}}
  if(pending.has(key)) return pending.get(key);
  const job=(async()=>{
    let result; const url=CONFIG.backend+"?"+query;
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),15000);
    try {
      const response=await fetch(url,{signal:controller.signal,credentials:"omit",redirect:"follow"});
      if(!response.ok)throw new Error("HTTP "+response.status);
      result=await response.json();
    }catch(e){
      if(!CONFIG.flags.publicJsonpFallback)throw new Error("Koneksi backend gagal.");
      result=await jsonp(url);
    }finally{clearTimeout(timer);}
    if(!result?.ok)throw new Error(result?.error?.message||"Respons backend tidak valid.");
    if(ttl)writeCache(key,result.data);metrics("API cache miss: "+action,start);return result.data;
  })().finally(()=>pending.delete(key));
  pending.set(key,job);return job;
}
export const errorText = e => ({
  "auth/invalid-credential":"Email atau kata sandi tidak sesuai.",
  "auth/user-not-found":"Akun tidak ditemukan.",
  "auth/wrong-password":"Email atau kata sandi tidak sesuai.",
  "auth/email-already-in-use":"Email sudah terdaftar.",
  "auth/weak-password":"Gunakan minimal enam karakter.",
  "auth/invalid-email":"Alamat email tidak valid.",
  "auth/network-request-failed":"Koneksi jaringan gagal. Coba lagi.",
  "auth/too-many-requests":"Terlalu banyak percobaan. Coba kembali nanti.",
  "auth/popup-blocked":"Popup diblokir. Izinkan popup pada browser.",
  "auth/popup-closed-by-user":"Login Google dibatalkan.",
  "auth/requires-recent-login":"Silakan masuk kembali untuk mengonfirmasi identitas.",
  "PERMISSION_DENIED":"Akses ditolak. Periksa aturan keamanan Firebase."
}[e?.code] || e?.message || "Terjadi kesalahan.");
export function allowedUser(user){return Boolean(user && (!CONFIG.app.requireVerifiedEmail || user.emailVerified));}
export const esc = value => String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
export const localDate = (date=new Date(),zone) => {
  try {const p=new Intl.DateTimeFormat("en-CA",{timeZone:zone||undefined,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);return ["year","month","day"].map(k=>p.find(x=>x.type===k).value).join("-");}catch{return localDate(date);}
};
export function localClock(date=new Date(),zone){try{return new Intl.DateTimeFormat("en-GB",{timeZone:zone||undefined,hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).format(date);}catch{return localClock(date);}}
export function qibla(lat,lon) {
  if(!Number.isFinite(lat)||!Number.isFinite(lon))throw new Error("Lokasi belum tersedia.");
  const rad=Math.PI/180, a=lat*rad,b=lon*rad,c=21.422487*rad,d=39.826206*rad;
  const delta=d-b, y=Math.sin(delta)*Math.cos(c),x=Math.cos(a)*Math.sin(c)-Math.sin(a)*Math.cos(c)*Math.cos(delta);
  const angle=(Math.atan2(y,x)/rad+360)%360;
  const h=Math.sin((c-a)/2)**2+Math.cos(a)*Math.cos(c)*Math.sin(delta/2)**2;
  return {bearing:angle,distance:6371*2*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))))};
}
