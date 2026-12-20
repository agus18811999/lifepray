/**
 * LIFE PRAY 3.0 Google Apps Script Web App.
 * Setup: deploy as Execute as me, access Anyone. Public GET read-only actions only.
 * Script Properties: FIREBASE_API_KEY (public web API key), FIREBASE_PROJECT_ID.
 * Private POST accountStatus accepts a Firebase ID token (never put token in URL).
 * No open arbitrary URL proxy. User CRUD is exclusively on authenticated RTDB.
 */
const APP_VERSION = '3.0.0';
const QURAN_ROOT = 'https://equran.id/api/v2';
const PRAYER_ROOT = 'https://api.aladhan.com/v1';
const MAX_REQUEST_CHARS = 16000;
function setup() {
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('FIREBASE_API_KEY') || !p.getProperty('FIREBASE_PROJECT_ID')) {
    throw new Error('Isi FIREBASE_API_KEY dan FIREBASE_PROJECT_ID di Project Settings → Script properties.');
  }
  Logger.log('Life Pray ' + APP_VERSION + ' configured. Deploy as Web App.');
}
function doGet(e) { return handle_(e, 'GET'); }
function doPost(e) { return handle_(e, 'POST'); }
function handle_(e, method) {
  let callback = '';
  try {
    let p = e && e.parameter ? e.parameter : {};
    if (method === 'POST') {
      const raw = e && e.postData && e.postData.contents || '{}';
      if (raw.length > MAX_REQUEST_CHARS) throw apiError_('BAD_REQUEST','Request terlalu besar.');
      try { p = JSON.parse(raw); } catch (_) { throw apiError_('BAD_REQUEST','JSON tidak valid.'); }
    }
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw apiError_('BAD_REQUEST','Parameter tidak valid.');
    const action = String(p.action || 'health');
    if (p.callback != null) {
      if (method !== 'GET' || !/^LP_CB_[a-f0-9]{32}$/.test(String(p.callback))) throw apiError_('BAD_REQUEST','Callback tidak valid.');
      callback = String(p.callback);
    }
    const publicActions = ['health','prayer','calendar','quranList','surah'];
    if (method === 'GET' && publicActions.indexOf(action) < 0) throw apiError_('NOT_ALLOWED','Action tidak tersedia.');
    if (method === 'POST' && (action !== 'accountStatus' || callback)) throw apiError_('NOT_ALLOWED','Action privat tidak tersedia.');
    let data;
    switch(action) {
      case 'health': data = {service:'Life Pray API',version:APP_VERSION,time:new Date().toISOString(),status:'ok'};break;
      case 'prayer': data=prayer_(p,false);break;
      case 'calendar': data=prayer_(p,true);break;
      case 'quranList': data=cached_('quranList',21600,()=>quran_(null));break;
      case 'surah': {
        const id=int_(p.id,1,114,'id');
        data=cached_('surah:'+id,21600,()=>quran_(id));break;
      }
      case 'accountStatus': {
        const user=verifyToken_(p.idToken);
        data={uid:user.localId,verified:user.emailVerified===true};break;
      }
      default: throw apiError_('NOT_ALLOWED','Action tidak tersedia.');
    }
    return respond_({ok:true,data:data,version:APP_VERSION},callback);
  } catch (err) {
    const safe = err && err.apiCode ? {code:err.apiCode,message:err.message} : {code:'SERVER_ERROR',message:'Layanan sementara tidak tersedia. Coba lagi.'};
    // Never log URL parameters, coordinates, ID tokens, or worship records.
    console.warn(JSON.stringify({event:'api_error',code:safe.code}));
    return respond_({ok:false,error:safe},callback);
  }
}
function respond_(obj, cb) {
  const body=JSON.stringify(obj);
  if (cb) return ContentService.createTextOutput(cb+'('+body.replace(/</g,'\\u003c')+');').setMimeType(ContentService.MimeType.JAVASCRIPT);
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}
function apiError_(code,msg) { const e=new Error(msg);e.apiCode=code;return e; }
function int_(value,min,max,name) {
  if(value===undefined||value===null||value===''||!Number.isInteger(Number(value))||Number(value)<min||Number(value)>max)throw apiError_('BAD_REQUEST','Nilai '+name+' tidak valid.');
  return Number(value);
}
function number_(value,min,max,name) {
  if(value===undefined||value===null||value===''||!Number.isFinite(Number(value))||Number(value)<min||Number(value)>max)throw apiError_('BAD_REQUEST','Nilai '+name+' tidak valid.');
  return Number(value);
}
function date_(v) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(v)))throw apiError_('BAD_REQUEST','Tanggal tidak valid.');
  const d=new Date(v+'T00:00:00Z');if(isNaN(d.getTime())||d.toISOString().slice(0,10)!==v)throw apiError_('BAD_REQUEST','Tanggal tidak valid.');
  if(d.getUTCFullYear()<2000||d.getUTCFullYear()>2100)throw apiError_('BAD_REQUEST','Tahun di luar rentang.');
  return v;
}
function cacheKey_(key) {
  return 'lp3:'+Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,key)).slice(0,42);
}
function cached_(key,seconds,fn) {
  const cache=CacheService.getScriptCache(), k=cacheKey_(key);
  const read=()=>{
    const n=Number(cache.get(k+':n'));if(!n||n>50)return null;
    const names=Array.from({length:n},(_,i)=>k+':'+i), pieces=cache.getAll(names);
    if(names.some(key=>!pieces[key]))return null;
    try{return JSON.parse(Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(names.map(key=>pieces[key]).join('')),'application/gzip')).getDataAsString());}catch(_){return null;}
  };
  const hit=read();if(hit!==null)return hit;
  // Conservative project-wide throttle for upstream cache misses; not a per-IP limiter.
  throttle_();
  const value=fn();
  try {
    const encoded=Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(JSON.stringify(value),'application/json')).getBytes());
    const n=Math.ceil(encoded.length/80000);
    if(n<=50){const parts={};for(let i=0;i<n;i++)parts[k+':'+i]=encoded.slice(i*80000,(i+1)*80000);cache.putAll(parts,seconds);cache.put(k+':n',String(n),seconds);}
  }catch(_){ /* cache is optional */ }
  return value;
}
function throttle_() {
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(1500))throw apiError_('BUSY','Layanan sibuk. Coba lagi.');
  try {
    const c=CacheService.getScriptCache(),key='lp3:rate:'+Math.floor(Date.now()/60000),count=Number(c.get(key)||'0');
    if(count>=90)throw apiError_('RATE_LIMIT','Batas permintaan sementara tercapai.');
    c.put(key,String(count+1),90);
  }finally{lock.releaseLock();}
}
function fetchJSON_(url,options) {
  let last=0;
  for(let i=0;i<3;i++){
    try {
      const response=UrlFetchApp.fetch(url,Object.assign({muteHttpExceptions:true,followRedirects:true,validateHttpsCertificates:true},options||{}));
      last=response.getResponseCode();
      if(last>=200&&last<300)return JSON.parse(response.getContentText());
      if(last<500&&last!==429)break;
    }catch(_){last=0;}
    if(i<2)Utilities.sleep(250*(i+1));
  }
  throw apiError_('UPSTREAM_ERROR','Sumber data sementara tidak dapat diakses ('+last+').');
}
function prayer_(p,calendar) {
  const lat=number_(p.lat,-90,90,'latitude'),lon=number_(p.lon,-180,180,'longitude');
  const method=int_(p.method==null?20:p.method,0,99,'method'),school=int_(p.school==null?0:p.school,0,1,'school');
  const adjust=int_(p.hijriOffset==null?0:p.hijriOffset,-2,2,'hijriOffset');
  const offset=int_(p.offset==null?0:p.offset,-30,30,'offset');
  const date=date_(p.date), parts=date.split('-');
  const tz=String(p.timezone||'');
  if(tz&&(!/^[A-Za-z][A-Za-z_+\-0-9/]{0,80}$/.test(tz)))throw apiError_('BAD_REQUEST','Zona waktu tidak valid.');
  const key=['prayer',calendar,lat.toFixed(4),lon.toFixed(4),method,school,adjust,offset,tz,calendar?date.slice(0,7):date].join(':');
  return cached_(key,3600,()=>{
    const path=calendar?('/calendar/'+Number(parts[0])+'/'+Number(parts[1])):('/timings/'+parts[2]+'-'+parts[1]+'-'+parts[0]);
    let query='latitude='+encodeURIComponent(lat.toFixed(4))+'&longitude='+encodeURIComponent(lon.toFixed(4))+'&method='+method+'&school='+school+'&adjustment='+adjust+'&tune='+Array(9).fill(offset).join(',')+'&iso8601=false';
    if(tz)query+='&timezonestring='+encodeURIComponent(tz);
    const r=fetchJSON_(PRAYER_ROOT+path+'?'+query);
    if(r.code!==200||!r.data)throw apiError_('UPSTREAM_ERROR','Jadwal tidak tersedia untuk lokasi/metode ini.');
    const normalize=d=>{
      const t=d.timings||{}, timings={};
      ['Imsak','Fajr','Sunrise','Dhuhr','Asr','Maghrib','Isha','Midnight','Sunset','Firstthird','Lastthird'].forEach(k=>{const v=String(t[k]||'').match(/\b\d{2}:\d{2}\b/);if(v)timings[k]=v[0];});
      if(!['Fajr','Dhuhr','Asr','Maghrib','Isha'].every(k=>/^\d{2}:\d{2}$/.test(timings[k]||'')))throw apiError_('UPSTREAM_ERROR','Jadwal tidak lengkap.');
      return {timings:timings,date:d.date.gregorian.date.split('-').reverse().join('-'),hijri:d.date.hijri,timezone:d.meta&&d.meta.timezone||tz,method:d.meta&&d.meta.method||null,source:'AlAdhan'};
    };
    return calendar?r.data.map(normalize):normalize(r.data);
  });
}
function audio_(a) {
  const result={};if(!a||typeof a!=='object')return result;
  Object.keys(a).forEach(k=>{if(/^\d{2}$/.test(k)&&typeof a[k]==='string'&&/^https:\/\//i.test(a[k]))result[k]=a[k];});return result;
}
function quran_(id) {
  const r=fetchJSON_(QURAN_ROOT+'/surat'+(id?'/'+id:''));
  if(r.code!==200||!r.data)throw apiError_('UPSTREAM_ERROR','Sumber Al-Qur’an tidak tersedia.');
  const summary=d=>({number:d.nomor,name:d.nama,latin:d.namaLatin,meaning:d.arti,count:d.jumlahAyat,revelation:d.tempatTurun,audio:audio_(d.audioFull)});
  if(!id){if(!Array.isArray(r.data)||r.data.length!==114)throw apiError_('UPSTREAM_ERROR','Daftar surah tidak lengkap.');return r.data.map(summary);}
  const d=r.data;
  if(!Array.isArray(d.ayat)||d.ayat.length!==d.jumlahAyat)throw apiError_('UPSTREAM_ERROR','Data ayat tidak lengkap.');
  return Object.assign(summary(d),{source:'EQuran.id / Kementerian Agama RI',verses:d.ayat.map(a=>({number:a.nomorAyat,arabic:a.teksArab,latin:a.teksLatin,translation:a.teksIndonesia,audio:audio_(a.audio)}))});
}
function verifyToken_(token) {
  if(typeof token!=='string'||token.length<100||token.length>10000)throw apiError_('UNAUTHORIZED','Sesi tidak valid.');
  const p=PropertiesService.getScriptProperties(),key=p.getProperty('FIREBASE_API_KEY'),project=p.getProperty('FIREBASE_PROJECT_ID');
  if(!key||!project)throw apiError_('CONFIG_REQUIRED','Verifikasi backend belum dikonfigurasi.');
  // Google's Identity Toolkit verifies the ID token. Additionally enforce its project claims.
  const pieces=token.split('.');
  try {
    if(pieces.length!==3)throw Error();
    const claims=JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(pieces[1])).getDataAsString());
    if(claims.aud!==project||claims.iss!=='https://securetoken.google.com/'+project||!claims.sub||claims.exp<=Math.floor(Date.now()/1000))throw Error();
    const r=UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key='+encodeURIComponent(key),{method:'post',contentType:'application/json',payload:JSON.stringify({idToken:token}),muteHttpExceptions:true,validateHttpsCertificates:true});
    if(r.getResponseCode()!==200)throw Error();
    const user=JSON.parse(r.getContentText()).users[0];
    if(!user||user.localId!==claims.sub||user.disabled||user.emailVerified!==true)throw Error();
    return user;
  }catch(_){throw apiError_('UNAUTHORIZED','Sesi tidak valid atau email belum diverifikasi.');}
}

/*
===============================================================================
LIFE PRAY — PANDUAN KONFIGURASI & DEPLOYMENT (bukan kode yang perlu dijalankan)
===============================================================================

A. FIREBASE
1. Buka https://console.firebase.google.com/ > Add project. Buat proyek sendiri.
2. Project Overview > Add app > Web (ikon </>). Register app; Hosting opsional.
3. Authentication > Get started > Sign-in method. Aktifkan Email/Password dan
   Google (pilih project support email). Verifikasi email akan dikirim Firebase.
4. Authentication > Settings > Authorized domains: tambahkan localhost untuk
   uji lokal (jika belum ada), dan domain frontend final, misal xxx.vercel.app.
   Jangan memasukkan URL penuh, scheme, path, port, atau deployment Apps Script.
5. Build > Realtime Database > Create Database; pilih region sesuai kebutuhan.
   Pilih Locked mode. Salin URL database secara persis (termasuk region).
6. Di tab Rules, salin hanya objek JSON di bawah setelah penanda BEGIN RULES.
   Publish. Aturan mengisolasi data /users/UID untuk akun email terverifikasi,
   memvalidasi bentuk record, membatasi field tak dikenal, dan menolak akses
   global. Jangan gunakan test mode atau .read/.write: true.
   Jika ini database Life Pray lama: buat backup JSON dan cocokkan skema data
   sebelum mengganti rules. Jangan overwrite rules aplikasi lain.
7. Buka Project Settings > General > Your apps > SDK setup and configuration.
   Salin nilai Firebase Web config ke config.js. API key Firebase Web adalah
   identifier publik, bukan service account. Jangan masukkan private key.
   Aktifkan/review kuota dan batasan API yang kompatibel untuk web SDK.

B. GOOGLE APPS SCRIPT
8. Buka https://script.google.com/ > New project. Nama: Life Pray Backend.
9. Ganti isi file Code.gs dengan seluruh code.gs ini. V8 runtime.
10. Project Settings > Script properties > Add script property:
    FIREBASE_API_KEY = apiKey web Firebase project yang sama
    FIREBASE_PROJECT_ID = projectId Firebase project yang sama
    Properti ini hanya diperlukan untuk endpoint privat POST accountStatus.
    Tidak diperlukan server secret untuk AlAdhan/EQuran.id.
11. Pilih fungsi setup dari dropdown editor, klik Run, izinkan akses yang diminta.
    setup hanya memeriksa konfigurasi; doGet/doPost dipanggil oleh Web App.
    Bila diminta otorisasi UrlFetchApp saat deployment, izinkan akun pemilik.
12. Deploy > New deployment > Select type > Web app. Execute as: Me; Who has
    access: Anyone (bukan hanya akun Google). Salin Web app URL yang berakhiran
    /exec, bukan /dev. Catatan: endpoint GET hanya menyediakan data publik.
13. Buka URL /exec?action=health di browser. Harus terlihat JSON ok:true,
    service Life Pray API. Uji:
    /exec?action=prayer&date=2026-12-20&lat=-7.8&lon=110.37&method=20&school=0
    /exec?action=quranList
    /exec?action=surah&id=1
    /exec?action=calendar&date=2026-12-01&lat=-7.8&lon=110.37&method=20
    Koordinat di contoh hanya untuk pengujian endpoint, tidak disimpan ke akun.
    Jika mengubah code.gs: Deploy > Manage deployments > Edit > New version.
14. Isi CONFIG.backend di config.js dengan URL /exec asli.
    GET browser menggunakan fetch sederhana tanpa custom Authorization header.
    Jika redirect/akses CORS pada deployment gagal, hanya GET data publik
    memakai callback JSONP dengan identitas acak. Tidak ada token dalam URL.
    POST privat menerima JSON body {action:"accountStatus",idToken:"..."}.
    Jangan gunakan JSONP untuk endpoint privat. Untuk POST lintas origin yang
    andal, gunakan backend same-origin tepercaya/server-side proxy terpisah.
    Frontend saat ini mengakses data privat langsung via SDK Firebase.

C. FRONTEND (VS CODE / VERCEL)
15. Ekstrak ZIP. Letakkan index.html, verify.html, main.html, config.js dalam
    satu folder. code.gs hanya dipasang di Apps Script, jangan dipublikasikan
    sebagai asset frontend. Simpan sebagai dokumentasi/pengaturan server.
    Tidak perlu npm install: CSS Tailwind sudah dikompilasi inline dengan
    Tailwind v4, ditambah CSS design system; Firebase modular via gstatic.
16. Buka folder di VS Code. Gunakan Live Server atau jalankan:
    python3 -m http.server 5500
    buka http://localhost:5500/index.html (jangan buka file://).
17. Vercel: buat proyek static HTML, tanpa framework/build command,
    output directory = folder yang berisi empat file frontend.
    Upload file frontend ke repo, import repo ke Vercel, deploy.
    Tambahkan domain Vercel di Firebase Authorized domains. Untuk production,
    gunakan HTTPS karena GPS, sensor, clipboard, dan permission membutuhkannya.
18. Uji dua akun berbeda: registrasi, verifikasi email, login email/Google,
    forgot password (tautan reset memakai Firebase hosted handler),
    catat salat, tab sunnah, puasa, agenda dan target, lalu buka tab/perangkat
    kedua menggunakan akun sama. Catatan harus sinkron. Akun lain tidak boleh
    membaca data UID pertama. Uji setelah logout dan email belum diverifikasi.
19. Uji lokasi GPS atau manual, metode salat, hijri offset, jadwal hari ini,
    kalender, kompas bearing (desktop) / sensor (mobile), Al-Qur'an 114 surah,
    audio surah/per ayat, bookmark, tasbih, ekspor CSV/JSON/ICS. Cek Console
    [Life Pray] untuk initial render, auth, DB, API/cache, navigation, listeners.
    Uji alarm dengan aplikasi tetap terbuka, izinkan notifikasi dan audio.
    Background/layar terkunci/tab ditangguhkan dapat melewatkan jadwal.
20. Troubleshooting:
    - "Konfigurasi belum lengkap": ganti semua REPLACE_* di config.js.
    - auth/unauthorized-domain: tambahkan domain frontend ke Firebase Auth.
    - PERMISSION_DENIED: rules belum terpasang, email belum diverifikasi, atau
      struktur data lama tidak cocok dengan schema. Jangan membuka database.
    - API missing/error: cek URL /exec, akses Anyone, deployment versi terbaru,
      kuota Apps Script, halaman health dan jaringan. API publik dapat berubah.
    - Quran/audio: cek endpoint EQuran.id dan CDN audio; qari tertentu dapat
      tidak tersedia. Jika sumber berubah, perbarui mapping melalui backend.
    - Waktu berbeda: atur metode perhitungan, koreksi, zona waktu dan kalender
      Hijriah sesuai otoritas lokal. Tidak ada data jadwal buatan/default.
    - Kompas: GPS dan sensor memerlukan permission/HTTPS. Arah perangkat
      relatif magnetis mungkin tidak sama dengan utara sejati.
    - Browser tidak mengizinkan azan: klik preview/aktifkan alarm setelah
      gesture pengguna. Jika sumber audio tak tersedia, pakai URL HTTPS yang
      kamu punya izin untuk streaming.
    - Untuk push notification saat browser tutup, diperlukan Service Worker,
      manifest, push backend/scheduler dan opt-in pengguna; di luar lima file.
    - Offline: aplikasi memperlihatkan status koneksi. Catatan baru tidak
      dijanjikan tersimpan saat offline atau setelah menutup tab. Cache konten
      Al-Qur'an bersifat publik; data pengguna tetap disimpan pada Firebase.
    - Performansi: angka 1 detik adalah target, bukan jaminan, bergantung
      jaringan, autentikasi, cold start Apps Script, kuota dan volume data.
      RTDB listener membaca subtree UID; untuk riwayat sangat besar, pecah
      listener berdasarkan modul/periode dan tambahkan indeks/query pagination.
    - Sebelum rilis publik, lakukan audit keamanan Firebase Emulator/production,
      uji kuota, validasi kebijakan privasi, dan konfirmasi hak penggunaan
      streaming teks/terjemahan/audio dari penyedia dan pemilik rekaman.
    - Perangkat dan lingkungan: browser Chromium dengan mock SDK/data API diuji;
      15 pengujian REST Security Rules di Firebase Database Emulator lulus;
      konfigurasi Firebase produksi, push background, sensor fisik, dan izin
      autoplay memerlukan pengujian real-device dan deployment pengguna.

SUMBER DOKUMENTASI
https://developers.google.com/apps-script/guides/content
https://developers.google.com/apps-script/reference/cache
https://firebase.google.com/docs/reference/rest/auth
https://firebase.google.com/docs/database/security
https://firebase.google.com/docs/rules/rules-and-auth
https://aladhan.com/prayer-times-api
https://aladhan.com/calculation-methods
https://equran.id/apidev/v2

============================== BEGIN RULES ====================================
{
  "rules": {
    ".read": false,
    ".write": false,
    "users": {
      "$uid": {
        ".read": "auth != null && auth.uid == $uid && auth.token.email_verified == true",
        ".write": "auth != null && auth.uid == $uid && auth.token.email_verified == true",
        "profile": {
          "name": {
            ".validate": "newData.isString() && newData.val().length <= 100"
          },
          "createdAt": {
            ".validate": "newData.isNumber() && newData.val() >= 0"
          },
          "updatedAt": {
            ".validate": "newData.isNumber() && newData.val() >= 0"
          },
          "$other": {
            ".validate": false
          }
        },
        "settings": {
          "location": {
            ".validate": "newData.hasChildren([\"lat\", \"lon\"])",
            "name": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "lat": {
              ".validate": "newData.isNumber() && newData.val() >= -90 && newData.val() <= 90"
            },
            "lon": {
              ".validate": "newData.isNumber() && newData.val() >= -180 && newData.val() <= 180"
            },
            "timezone": {
              ".validate": "newData.isString() && newData.val().length <= 80"
            },
            "$other": {
              ".validate": false
            }
          },
          "method": {
            ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 99"
          },
          "school": {
            ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 1"
          },
          "offset": {
            ".validate": "newData.isNumber() && newData.val() >= -30 && newData.val() <= 30"
          },
          "hijriOffset": {
            ".validate": "newData.isNumber() && newData.val() >= -2 && newData.val() <= 2"
          },
          "reminder": {
            ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 60"
          },
          "azan": {
            ".validate": "newData.isBoolean()"
          },
          "volume": {
            ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 1"
          },
          "qari": {
            ".validate": "newData.isString() && (newData.val() == '01' || newData.val() == '02' || newData.val() == '03' || newData.val() == '04' || newData.val() == '05' || newData.val() == '06')"
          },
          "playbackRate": {
            ".validate": "newData.isNumber() && newData.val() >= 0.5 && newData.val() <= 2"
          },
          "repeatAudio": {
            ".validate": "newData.isBoolean()"
          },
          "vibration": {
            ".validate": "newData.isBoolean()"
          },
          "language": {
            ".validate": "newData.isString() && (newData.val() == 'id')"
          },
          "azanSource": {
            ".validate": "newData.isString() && newData.val().length <= 1000"
          },
          "customAudio": {
            ".validate": "newData.isString() && newData.val().length <= 2000"
          },
          "browserNotify": {
            ".validate": "newData.isBoolean()"
          },
          "fastingReminder": {
            ".validate": "newData.isBoolean()"
          },
          "dhikrReminder": {
            ".validate": "newData.isString() && (newData.val() == '' || newData.val().matches(/^\\d{2}:\\d{2}$/))"
          },
          "prayerNotifications": {
            "Fajr": {
              ".validate": "newData.isBoolean()"
            },
            "Dhuhr": {
              ".validate": "newData.isBoolean()"
            },
            "Asr": {
              ".validate": "newData.isBoolean()"
            },
            "Maghrib": {
              ".validate": "newData.isBoolean()"
            },
            "Isha": {
              ".validate": "newData.isBoolean()"
            },
            "$other": {
              ".validate": false
            }
          },
          "$other": {
            ".validate": false
          }
        },
        "prayers": {
          "obligatory": {
            "$date": {
              ".validate": "$date.matches(/^\\d{4}-\\d{2}-\\d{2}$/)",
              "Fajr": {
                ".validate": "newData.hasChildren([\"done\", \"date\", \"mode\"])",
                "done": {
                  ".validate": "newData.isBoolean()"
                },
                "mode": {
                  ".validate": "newData.isString() && (newData.val() == 'Sendiri' || newData.val() == 'Berjemaah')"
                },
                "note": {
                  ".validate": "newData.isString() && newData.val().length <= 2000"
                },
                "date": {
                  ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
                },
                "updatedAt": {
                  ".validate": "newData.isNumber() && newData.val() >= 0"
                },
                "$other": {
                  ".validate": false
                }
              },
              "Dhuhr": {
                ".validate": "newData.hasChildren([\"done\", \"date\", \"mode\"])",
                "done": {
                  ".validate": "newData.isBoolean()"
                },
                "mode": {
                  ".validate": "newData.isString() && (newData.val() == 'Sendiri' || newData.val() == 'Berjemaah')"
                },
                "note": {
                  ".validate": "newData.isString() && newData.val().length <= 2000"
                },
                "date": {
                  ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
                },
                "updatedAt": {
                  ".validate": "newData.isNumber() && newData.val() >= 0"
                },
                "$other": {
                  ".validate": false
                }
              },
              "Asr": {
                ".validate": "newData.hasChildren([\"done\", \"date\", \"mode\"])",
                "done": {
                  ".validate": "newData.isBoolean()"
                },
                "mode": {
                  ".validate": "newData.isString() && (newData.val() == 'Sendiri' || newData.val() == 'Berjemaah')"
                },
                "note": {
                  ".validate": "newData.isString() && newData.val().length <= 2000"
                },
                "date": {
                  ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
                },
                "updatedAt": {
                  ".validate": "newData.isNumber() && newData.val() >= 0"
                },
                "$other": {
                  ".validate": false
                }
              },
              "Maghrib": {
                ".validate": "newData.hasChildren([\"done\", \"date\", \"mode\"])",
                "done": {
                  ".validate": "newData.isBoolean()"
                },
                "mode": {
                  ".validate": "newData.isString() && (newData.val() == 'Sendiri' || newData.val() == 'Berjemaah')"
                },
                "note": {
                  ".validate": "newData.isString() && newData.val().length <= 2000"
                },
                "date": {
                  ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
                },
                "updatedAt": {
                  ".validate": "newData.isNumber() && newData.val() >= 0"
                },
                "$other": {
                  ".validate": false
                }
              },
              "Isha": {
                ".validate": "newData.hasChildren([\"done\", \"date\", \"mode\"])",
                "done": {
                  ".validate": "newData.isBoolean()"
                },
                "mode": {
                  ".validate": "newData.isString() && (newData.val() == 'Sendiri' || newData.val() == 'Berjemaah')"
                },
                "note": {
                  ".validate": "newData.isString() && newData.val().length <= 2000"
                },
                "date": {
                  ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
                },
                "updatedAt": {
                  ".validate": "newData.isNumber() && newData.val() >= 0"
                },
                "$other": {
                  ".validate": false
                }
              },
              "$other": {
                ".validate": false
              }
            }
          },
          "sunnah": {
            "plans": {
              "$id": {
                ".validate": "newData.hasChildren([\"name\", \"date\", \"rakaat\", \"repeat\", \"active\"])",
                "createdAt": {
                  ".validate": "newData.isNumber() && newData.val() >= 0"
                },
                "updatedAt": {
                  ".validate": "newData.isNumber() && newData.val() >= 0"
                },
                "date": {
                  ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
                },
                "repeat": {
                  ".validate": "newData.isString() && (newData.val() == 'once' || newData.val() == 'daily' || newData.val() == 'weekly' || newData.val() == 'monthly' || newData.val() == 'monthu' || newData.val() == 'alternate' || newData.val() == 'ayyam')"
                },
                "active": {
                  ".validate": "newData.isBoolean()"
                },
                "reminder": {
                  ".validate": "newData.isBoolean()"
                },
                "note": {
                  ".validate": "newData.isString() && newData.val().length <= 2000"
                },
                "name": {
                  ".validate": "newData.isString() && newData.val().length <= 200"
                },
                "rakaat": {
                  ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 100"
                },
                "time": {
                  ".validate": "newData.isString() && (newData.val() == '' || newData.val().matches(/^\\d{2}:\\d{2}$/))"
                },
                "$other": {
                  ".validate": false
                }
              }
            },
            "logs": {
              "$id": {
                ".validate": "newData.hasChildren([\"name\", \"date\", \"rakaat\", \"done\"])",
                "createdAt": {
                  ".validate": "newData.isNumber() && newData.val() >= 0"
                },
                "updatedAt": {
                  ".validate": "newData.isNumber() && newData.val() >= 0"
                },
                "name": {
                  ".validate": "newData.isString() && newData.val().length <= 200"
                },
                "date": {
                  ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
                },
                "rakaat": {
                  ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 100"
                },
                "note": {
                  ".validate": "newData.isString() && newData.val().length <= 2000"
                },
                "done": {
                  ".validate": "newData.isBoolean()"
                },
                "$other": {
                  ".validate": false
                }
              }
            },
            "$other": {
              ".validate": false
            }
          },
          "$other": {
            ".validate": false
          }
        },
        "fasting": {
          "plans": {
            "$id": {
              ".validate": "newData.hasChildren([\"type\", \"date\", \"repeat\", \"active\"])",
              "createdAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "updatedAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "date": {
                ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
              },
              "repeat": {
                ".validate": "newData.isString() && (newData.val() == 'once' || newData.val() == 'daily' || newData.val() == 'weekly' || newData.val() == 'monthly' || newData.val() == 'monthu' || newData.val() == 'alternate' || newData.val() == 'ayyam')"
              },
              "active": {
                ".validate": "newData.isBoolean()"
              },
              "reminder": {
                ".validate": "newData.isBoolean()"
              },
              "note": {
                ".validate": "newData.isString() && newData.val().length <= 2000"
              },
              "type": {
                ".validate": "newData.isString() && newData.val().length <= 200"
              },
              "$other": {
                ".validate": false
              }
            }
          },
          "logs": {
            "$id": {
              ".validate": "newData.hasChildren([\"type\", \"date\", \"status\"])",
              "createdAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "updatedAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "type": {
                ".validate": "newData.isString() && newData.val().length <= 200"
              },
              "date": {
                ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
              },
              "status": {
                ".validate": "newData.isString() && (newData.val() == 'Direncanakan' || newData.val() == 'Berlangsung' || newData.val() == 'Selesai' || newData.val() == 'Tidak selesai')"
              },
              "note": {
                ".validate": "newData.isString() && newData.val().length <= 2000"
              },
              "$other": {
                ".validate": false
              }
            }
          },
          "debt": {
            ".validate": "newData.hasChildren([\"total\"])",
            "total": {
              ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 100000"
            },
            "updatedAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "$other": {
              ".validate": false
            }
          },
          "$other": {
            ".validate": false
          }
        },
        "quran": {
          "bookmarks": {
            "$id": {
              ".validate": "newData.hasChildren([\"surah\", \"verse\"])",
              "createdAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "updatedAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "surah": {
                ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 114"
              },
              "verse": {
                ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 286"
              },
              "name": {
                ".validate": "newData.isString() && newData.val().length <= 200"
              },
              "date": {
                ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
              },
              "$other": {
                ".validate": false
              }
            }
          },
          "favorites": {
            "$id": {
              ".validate": "newData.isBoolean()"
            }
          },
          "lastRead": {
            ".validate": "newData.hasChildren([\"surah\", \"verse\"])",
            "surah": {
              ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 114"
            },
            "verse": {
              ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 286"
            },
            "name": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "date": {
              ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
            },
            "updatedAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "$other": {
              ".validate": false
            }
          },
          "readingHistory": {
            "$id": {
              ".validate": "newData.hasChildren([\"date\", \"amount\", \"unit\"])",
              "createdAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "updatedAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "name": {
                ".validate": "newData.isString() && newData.val().length <= 200"
              },
              "date": {
                ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
              },
              "amount": {
                ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 10000"
              },
              "unit": {
                ".validate": "newData.isString() && (newData.val() == 'Ayat' || newData.val() == 'Halaman' || newData.val() == 'Surah' || newData.val() == 'Juz')"
              },
              "note": {
                ".validate": "newData.isString() && newData.val().length <= 2000"
              },
              "$other": {
                ".validate": false
              }
            }
          },
          "memorization": {
            "$id": {
              ".validate": "newData.hasChildren([\"name\", \"date\", \"status\"])",
              "createdAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "updatedAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "name": {
                ".validate": "newData.isString() && newData.val().length <= 200"
              },
              "date": {
                ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
              },
              "status": {
                ".validate": "newData.isString() && (newData.val() == 'Hafalan baru' || newData.val() == 'Murajaah' || newData.val() == 'Lancar' || newData.val() == 'Perlu pengulangan')"
              },
              "note": {
                ".validate": "newData.isString() && newData.val().length <= 2000"
              },
              "$other": {
                ".validate": false
              }
            }
          },
          "$other": {
            ".validate": false
          }
        },
        "dhikr": {
          "custom": {
            "$id": {
              ".validate": "newData.hasChildren([\"name\", \"target\"])",
              "createdAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "updatedAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "name": {
                ".validate": "newData.isString() && newData.val().length <= 200"
              },
              "category": {
                ".validate": "newData.isString() && newData.val().length <= 200"
              },
              "target": {
                ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 100000"
              },
              "arabic": {
                ".validate": "newData.isString() && newData.val().length <= 2000"
              },
              "latin": {
                ".validate": "newData.isString() && newData.val().length <= 2000"
              },
              "meaning": {
                ".validate": "newData.isString() && newData.val().length <= 2000"
              },
              "source": {
                ".validate": "newData.isString() && newData.val().length <= 200"
              },
              "$other": {
                ".validate": false
              }
            }
          },
          "history": {
            "$id": {
              ".validate": "newData.hasChildren([\"name\", \"count\", \"date\"])",
              "createdAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "updatedAt": {
                ".validate": "newData.isNumber() && newData.val() >= 0"
              },
              "name": {
                ".validate": "newData.isString() && newData.val().length <= 200"
              },
              "count": {
                ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 1000000"
              },
              "target": {
                ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 100000"
              },
              "date": {
                ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
              },
              "$other": {
                ".validate": false
              }
            }
          },
          "favorites": {
            "$id": {
              ".validate": "newData.isBoolean()"
            }
          },
          "$other": {
            ".validate": false
          }
        },
        "calendar": {
          "$id": {
            ".validate": "newData.hasChildren([\"name\", \"date\", \"category\", \"repeat\"])",
            "createdAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "updatedAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "name": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "date": {
              ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
            },
            "time": {
              ".validate": "newData.isString() && (newData.val() == '' || newData.val().matches(/^\\d{2}:\\d{2}$/))"
            },
            "category": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "repeat": {
              ".validate": "newData.isString() && (newData.val() == 'once' || newData.val() == 'daily' || newData.val() == 'weekly' || newData.val() == 'monthly')"
            },
            "endDate": {
              ".validate": "newData.isString() && (newData.val() == '' || newData.val().length == 10)"
            },
            "reminder": {
              ".validate": "newData.isBoolean()"
            },
            "note": {
              ".validate": "newData.isString() && newData.val().length <= 2000"
            },
            "$other": {
              ".validate": false
            }
          }
        },
        "goals": {
          "$id": {
            ".validate": "newData.hasChildren([\"name\", \"target\", \"unit\", \"progress\", \"status\", \"date\"])",
            "createdAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "updatedAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "name": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "category": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "target": {
              ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 1000000"
            },
            "unit": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "progress": {
              ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 1000000"
            },
            "period": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "date": {
              ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
            },
            "endDate": {
              ".validate": "newData.isString() && (newData.val() == '' || newData.val().length == 10)"
            },
            "status": {
              ".validate": "newData.isString() && (newData.val() == 'Aktif' || newData.val() == 'Selesai' || newData.val() == 'Dijeda')"
            },
            "note": {
              ".validate": "newData.isString() && newData.val().length <= 2000"
            },
            "$other": {
              ".validate": false
            }
          }
        },
        "journal": {
          "$id": {
            ".validate": "newData.hasChildren([\"name\", \"date\", \"note\"])",
            "createdAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "updatedAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "name": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "date": {
              ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
            },
            "note": {
              ".validate": "newData.isString() && newData.val().length <= 2000"
            },
            "$other": {
              ".validate": false
            }
          }
        },
        "notifications": {
          "$id": {
            ".validate": "newData.hasChildren([\"title\", \"description\", \"date\", \"read\"])",
            "createdAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "updatedAt": {
              ".validate": "newData.isNumber() && newData.val() >= 0"
            },
            "title": {
              ".validate": "newData.isString() && newData.val().length <= 200"
            },
            "description": {
              ".validate": "newData.isString() && newData.val().length <= 2000"
            },
            "date": {
              ".validate": "newData.isString() && newData.val().length == 10 && newData.val().matches(/^\\d{4}-\\d{2}-\\d{2}$/)"
            },
            "read": {
              ".validate": "newData.isBoolean()"
            },
            "$other": {
              ".validate": false
            }
          }
        },
        "$other": {
          ".validate": false
        }
      }
    }
  }
}
=============================== END RULES =====================================
*/
