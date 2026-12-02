/* Mis finanzas — almacenamiento local (sin internet) + sincronización con Supabase.
   Expone window.claude.use('db' | 'dictation' | 'user') con la misma forma que usaba la app. */
(function () {
  'use strict';
  const SB_URL = 'https://ahcwuswzinvsqqrqhzul.supabase.co';
  const SB_KEY = 'sb_publishable_6pqScyRh-ffFY7eqCit2mw_-1A0bEBr';
  const LS_SESS = 'fin_sess', LS_PULL = 'fin_lastpull', LS_CONS = 'fin_consent';
  const POLICY_V = '2026-11-30-v2', POLICY_URL = 'politica-privacidad.html';
  const DBNAME = 'mis-finanzas', STORE = 'docs';

  // ---------- utilidades ----------
  const ls = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} }
  };
  const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const deep = (o) => JSON.parse(JSON.stringify(o));
  const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
  function merge(a, b) { const r = Object.assign({}, a); for (const k in b) { r[k] = isObj(b[k]) && isObj(a[k]) ? merge(a[k], b[k]) : b[k]; } return r; }

  // ---------- IndexedDB ----------
  let idb = null;
  function openIDB() {
    return new Promise((res) => {
      try {
        const rq = indexedDB.open(DBNAME, 1);
        rq.onupgradeneeded = () => { rq.result.createObjectStore(STORE, { keyPath: 'k' }); };
        rq.onsuccess = () => { idb = rq.result; res(idb); };
        rq.onerror = () => res(null);
      } catch (_) { res(null); }
    });
  }
  function idbAll() {
    return new Promise((res) => {
      if (!idb) return res([]);
      try { const rq = idb.transaction(STORE).objectStore(STORE).getAll(); rq.onsuccess = () => res(rq.result || []); rq.onerror = () => res([]); } catch (_) { res([]); }
    });
  }
  const pendingPuts = new Map();
  let flushT = null;
  function idbPut(rec) { pendingPuts.set(rec.k, rec); clearTimeout(flushT); flushT = setTimeout(flushIDB, 50); }
  function flushIDB() {
    if (!idb || !pendingPuts.size) return;
    try { const tx = idb.transaction(STORE, 'readwrite'), st = tx.objectStore(STORE); for (const r of pendingPuts.values()) st.put(r); pendingPuts.clear(); } catch (_) {}
  }
  function idbClear() { return new Promise((res) => { if (!idb) return res(); try { const tx = idb.transaction(STORE, 'readwrite'); tx.objectStore(STORE).clear(); tx.oncomplete = () => res(); tx.onerror = () => res(); } catch (_) { res(); } }); }

  // ---------- memoria + oyentes ----------
  const mem = new Map(); // k -> {k,col,id,data,deleted,client_ts,dirty}
  const colListeners = new Map(), docListeners = new Map();
  let notifyQ = new Set(), notifyT = null;
  function touch(col, k) { notifyQ.add('c:' + col); notifyQ.add('d:' + k); if (!notifyT) notifyT = setTimeout(runNotify, 0); }
  function runNotify() {
    notifyT = null; const q = notifyQ; notifyQ = new Set();
    for (const key of q) {
      if (key.startsWith('c:')) { const col = key.slice(2); const ls_ = colListeners.get(col); if (ls_) { const snap = colSnap(col); ls_.forEach((f) => { try { f(snap); } catch (e) { console.error(e); } }); } }
      else { const k = key.slice(2); const ls_ = docListeners.get(k); if (ls_) { const snap = docSnap(k); ls_.forEach((f) => { try { f(snap); } catch (e) { console.error(e); } }); } }
    }
    updateStatus();
  }
  const meta = { fromCache: false, hasPendingWrites: false };
  function mkDocSnap(id, rec) { const d = rec && !rec.deleted ? rec.data : undefined; return { id, exists: !!d, data: () => (d ? deep(d) : undefined), metadata: meta }; }
  function docSnap(k) { const rec = mem.get(k); return mkDocSnap(k.split('/').pop(), rec); }
  function colSnap(col) {
    const docs = []; for (const r of mem.values()) if (r.col === col && !r.deleted) docs.push(mkDocSnap(r.id, r));
    docs.sort((a, b) => (a.id < b.id ? -1 : 1));
    return { docs, size: docs.length, empty: !docs.length, metadata: meta, docChanges: () => [] };
  }
  function write(col, id, data, deleted) {
    const k = col + '/' + id, now = Date.now();
    const rec = { k, col, id, data: deleted ? {} : deep(data), deleted: !!deleted, client_ts: now, dirty: true };
    mem.set(k, rec); idbPut(rec); touch(col, k); scheduleSync(800);
  }
  function splitPath(p) { const s = String(p).split('/').filter(Boolean); return s; }

  function docRef(col, id) {
    const k = col + '/' + id;
    return {
      id, path: k,
      async get() { return docSnap(k); },
      async set(data) { write(col, id, data, false); },
      async update(data) { const cur = mem.get(k); if (!cur || cur.deleted) throw { code: 'invalid_argument', message: 'no existe' }; write(col, id, merge(cur.data, data), false); },
      async delete() { write(col, id, null, true); },
      onSnapshot(next) { let s = docListeners.get(k); if (!s) docListeners.set(k, (s = new Set())); s.add(next); setTimeout(() => next(docSnap(k)), 0); return () => s.delete(next); },
      collection(sub) { return colRef(k + '/' + sub); }
    };
  }
  function colRef(col) {
    return {
      path: col,
      doc(id) { return docRef(col, id || rid()); },
      async add(data) { const r = docRef(col, rid()); await r.set(data); return r; },
      async get() { return colSnap(col); },
      where() { return this; }, orderBy() { return this; }, limit() { return this; },
      onSnapshot(next) { let s = colListeners.get(col); if (!s) colListeners.set(col, (s = new Set())); s.add(next); setTimeout(() => next(colSnap(col)), 0); return () => s.delete(next); }
    };
  }
  const DB = {
    doc(p) { const s = splitPath(p); return docRef(s.slice(0, -1).join('/'), s[s.length - 1]); },
    collection(p) { return colRef(splitPath(p).join('/')); }
  };

  // ---------- autenticación ----------
  let sess = ls.get(LS_SESS);
  async function authReq(path, body) {
    const r = await fetch(SB_URL + '/auth/v1/' + path, { method: 'POST', headers: { apikey: SB_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.msg || j.error_description || j.message || ('Error ' + r.status));
    return j;
  }
  function saveSess(j) {
    if (!j || !j.access_token) return false;
    sess = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000, user: { id: j.user && j.user.id, email: j.user && j.user.email } };
    ls.set(LS_SESS, sess); return true;
  }
  // ---------- entrar con Google (OAuth con PKCE: el código solo sirve a este navegador) ----------
  const LS_PKCE = 'fin_pkce';
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  async function googleStart() {
    const v = b64u(crypto.getRandomValues(new Uint8Array(48)));
    const ch = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
    ls.set(LS_PKCE, { v, at: Date.now() });
    const back = location.origin + location.pathname;
    location.assign(SB_URL + '/auth/v1/authorize?provider=google&redirect_to=' + encodeURIComponent(back) + '&code_challenge=' + ch + '&code_challenge_method=s256&prompt=select_account');
  }
  async function googleReturn() {
    const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
    const code = q.get('code'), err = q.get('error_description') || h.get('error_description');
    if (!code && !err) return null;
    const clean = () => history.replaceState(null, '', location.pathname + (location.hash && !h.get('error') ? location.hash : ''));
    if (err) { clean(); return 'Google no dejó entrar: ' + err.replace(/\+/g, ' '); }
    const pk = ls.get(LS_PKCE); ls.del(LS_PKCE); clean();
    if (!pk || !pk.v) return 'Abre la app y vuelve a tocar “Continuar con Google”.';
    try { const j = await authReq('token?grant_type=pkce', { auth_code: code, code_verifier: pk.v }); return saveSess(j) ? true : 'No se pudo entrar con Google.'; }
    catch (e) { return 'No se pudo entrar con Google: ' + (e.message || e); }
  }
  async function googleEnabled() {
    try { const r = await fetch(SB_URL + '/auth/v1/settings', { headers: { apikey: SB_KEY } }); const j = await r.json(); return !!(j.external && j.external.google); } catch (_) { return false; }
  }
  async function refresh() {
    if (!sess || !sess.refresh_token) throw new Error('sin sesión');
    const j = await authReq('token?grant_type=refresh_token', { refresh_token: sess.refresh_token });
    saveSess(j);
  }
  async function token() {
    if (!sess) throw new Error('sin sesión');
    if (Date.now() > sess.expires_at - 60000) await refresh();
    return sess.access_token;
  }
  async function api(path, opts = {}, retry = true) {
    const t = await token();
    const r = await fetch(SB_URL + '/rest/v1/' + path, Object.assign({}, opts, { headers: Object.assign({ apikey: SB_KEY, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, opts.headers || {}) }));
    if (r.status === 401 && retry) { await refresh(); return api(path, opts, false); }
    if (!r.ok) { const tx = await r.text().catch(() => ''); throw new Error('HTTP ' + r.status + ' ' + tx.slice(0, 120)); }
    return r;
  }

  // ---------- privacidad: autorización (Ley 1581), exportar y borrar cuenta ----------
  let consentAt = null;
  async function recordConsent() {
    await api('consents', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ version: POLICY_V, user_agent: navigator.userAgent.slice(0, 200) }) });
    consentAt = new Date().toISOString(); ls.set(LS_CONS, { v: POLICY_V, at: consentAt, uid: sess && sess.user && sess.user.id, sent: true });
  }
  async function ensureConsent() {
    if (!sess || !navigator.onLine) return;
    const loc = ls.get(LS_CONS);
    if (loc && loc.sent && loc.v === POLICY_V && loc.uid === (sess.user && sess.user.id)) { consentAt = loc.at; return; }
    try {
      const r = await api('consents?select=accepted_at&version=eq.' + POLICY_V + '&order=accepted_at.desc&limit=1');
      const rows = await r.json();
      if (rows.length) { consentAt = rows[0].accepted_at; ls.set(LS_CONS, { v: POLICY_V, at: consentAt, uid: sess.user.id, sent: true }); return; }
      if (loc && loc.pending === POLICY_V) { await recordConsent(); return; }
      await consentUI();
    } catch (e) { console.warn('consent', e); }
  }
  function consentUI() {
    return new Promise((resolve) => {
      const w = document.createElement('div'); w.id = 'consent';
      w.innerHTML = `<style>#consent{position:fixed;inset:0;z-index:60;background:#0b161cdd;display:grid;place-items:center;padding:max(20px,env(safe-area-inset-top)) 20px max(20px,env(safe-area-inset-bottom));overflow-y:auto;font:16px/1.5 Overpass,system-ui,sans-serif}
        #consent .b{width:min(440px,100%);background:#13242e;color:#eef6f8;border-radius:20px;padding:22px;display:grid;gap:12px;box-shadow:0 20px 60px #0008}
        #consent h2{margin:0;font-size:21px}#consent p{margin:0;opacity:.85;font-size:15px}#consent a{color:#7ac6e0}
        #consent button{min-height:48px;border-radius:12px;border:0;font-weight:800;font-size:16px;cursor:pointer}#consent .p{background:#ff4fa7;color:#fff}#consent .g{background:none;color:#eef6f8;border:1px solid #ffffff44}</style>
        <div class="b" role="dialog" aria-modal="true" aria-labelledby="cs-t"><h2 id="cs-t">Tus datos, protegidos</h2>
        <p>Para seguir usando Finanzas by Rayito necesitamos tu autorización para tratar tus datos según la Ley 1581 de 2012 (Habeas Data). Solo se usan para mostrarte tus finanzas: no se venden, no se comparten y no hay publicidad.</p>
        <p><a href="${POLICY_URL}" target="_blank" rel="noopener">Leer la Política de tratamiento de datos</a></p>
        <button class="p" type="button" id="cs-ok">Acepto</button><button class="g" type="button" id="cs-no">No acepto y salir</button></div>`;
      document.body.appendChild(w);
      w.querySelector('#cs-ok').onclick = async () => { const b = w.querySelector('#cs-ok'); b.disabled = true; b.textContent = 'Guardando…'; try { await recordConsent(); w.remove(); resolve(); } catch (e) { b.disabled = false; b.textContent = 'No se pudo guardar. Intenta de nuevo'; } };
      w.querySelector('#cs-no').onclick = () => window.FIN_SYNC.logout();
    });
  }
  function exportData() {
    const out = { app: 'Finanzas by Rayito', exportado: new Date().toISOString(), cuenta: sess && sess.user && sess.user.email, datos: {} };
    for (const r of mem.values()) { if (r.deleted) continue; (out.datos[r.col] = out.datos[r.col] || {})[r.id] = r.data; }
    const name = 'mis-datos-finanzas-' + new Date().toISOString().slice(0, 10) + '.json';
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    try { const file = new File([blob], name, { type: 'application/json' }); if (navigator.canShare && navigator.canShare({ files: [file] }) && /iphone|ipad|ipod|android/i.test(navigator.userAgent)) { navigator.share({ files: [file], title: 'Mis datos · Finanzas by Rayito' }).catch(() => {}); return; } } catch (_) {}
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  async function deleteAccount() {
    if (!navigator.onLine) throw new Error('Necesitas internet para borrar tu cuenta.');
    await api('rpc/delete_my_account', { method: 'POST', body: '{}' });
    sess = null; ls.del(LS_SESS); ls.del(LS_PULL); ls.del(LS_CONS); mem.clear(); await idbClear();
  }

  // ---------- voz: grabar y convertir a texto en el servidor (funciona en iPhone, Samsung y todos) ----------
  function pickMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/aac']) if (MediaRecorder.isTypeSupported(m)) return m;
    return '';
  }
  function voiceErr(code, msg) { const e = new Error(msg || code); e.code = code; return e; }
  window.FIN_VOICE = {
    supported: () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder),
    // Graba hasta que la persona deja de hablar (o toca otra vez). Devuelve { done: Promise<Blob>, stop() }
    // Graba la voz. Toque: se detiene sola al terminar de hablar. opts.manual (mantener presionado): hasta soltar.
    // Aísla la voz: procesamiento del propio celular (supresión de ruido, cancelación de eco, aislamiento de voz si existe)
    // + filtro de banda de voz, realce de claridad, compresor y una compuerta que baja el ruido entre palabras.
    record(opts = {}) {
      const AC = window.AudioContext || window.webkitAudioContext;
      let ac = null; try { ac = AC ? new AC() : null; } catch (_) {}
      if (ac && ac.state === 'suspended') ac.resume().catch(() => {});
      let mr = null, stream = null, iv = 0, stopped = false, forceStop = null, manualStop = false, chunks = [], recType = '';
      const done = (async () => {
        const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 } };
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: Object.assign({ voiceIsolation: true }, base) }); }
        catch (e) {
          if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) { if (ac) ac.close().catch(() => {}); throw voiceErr('denied'); }
          try { stream = await navigator.mediaDevices.getUserMedia({ audio: base }); }
          catch (e2) { if (ac) ac.close().catch(() => {}); throw voiceErr(e2 && (e2.name === 'NotAllowedError' || e2.name === 'SecurityError') ? 'denied' : 'nomic'); }
        }
        let recStream = stream, an = null, gate = null;
        if (ac) {
          try {
            if (ac.state !== 'running') await Promise.race([ac.resume(), new Promise((r) => setTimeout(r, 300))]);
            if (ac.state === 'running') {
              const src = ac.createMediaStreamSource(stream);
              const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 110; hp.Q.value = 0.7;   // quita ruido grave: carros, viento, motor
              const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7200; lp.Q.value = 0.7;   // quita siseo agudo
              an = ac.createAnalyser(); an.fftSize = 1024; src.connect(hp); hp.connect(lp); lp.connect(an);
              if (ac.createMediaStreamDestination) {
                const pk = ac.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 2500; pk.Q.value = 0.8; pk.gain.value = 3; // claridad de la voz
                const comp = ac.createDynamicsCompressor(); comp.threshold.value = -28; comp.knee.value = 18; comp.ratio.value = 3.5; comp.attack.value = 0.004; comp.release.value = 0.18;
                gate = null; // sin compuerta: nunca se baja el volumen de tu voz
                const dest = ac.createMediaStreamDestination();
                lp.connect(pk); pk.connect(comp); comp.connect(dest);
                recStream = dest.stream;
              }
            }
          } catch (_) { recStream = stream; gate = null; }
        }
        const mime = pickMime();
        try { mr = mime ? new MediaRecorder(recStream, { mimeType: mime }) : new MediaRecorder(recStream); }
        catch (_) { recStream = stream; gate = null; mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); }
        mr.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
        const ended = new Promise((res) => { mr.onstop = res; });
        mr.start(250); recType = (mr.mimeType || mime || 'audio/webm').split(';')[0];
        const t0 = performance.now(), MAX = opts.manual ? 60000 : 25000; let spoke = false, lastVoice = t0, floor = null, peak = 0;
        const stopNow = (byUser) => { if (byUser) manualStop = true; if (forceStop === null) return; forceStop = null; clearInterval(iv); try { mr.state !== 'inactive' && mr.stop(); } catch (_) {} };
        forceStop = stopNow;
        if (stopped) stopNow(true); // tocaron "detener" antes de que arrancara el micrófono
        if (an) {
          const buf = new Float32Array(an.fftSize);
          iv = setInterval(() => {
            if (forceStop === null) return;
            an.getFloatTimeDomainData(buf); let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
            const rms = Math.sqrt(sum / buf.length), now = performance.now();
            if (floor === null) floor = Math.min(rms, 0.006);
            // el ruido de fondo es el nivel más bajo que se oye: baja de inmediato y sube muy despacio
            floor = rms < floor ? rms : floor * 1.004 + 0.00002;
            const loud = rms > Math.max(0.012, floor * 2.2);                  // la voz cercana sobresale del ruido de fondo
            if (loud) { spoke = true; lastVoice = now; } if (rms > peak) peak = rms;
            opts.onLevel && opts.onLevel(Math.min(1, rms / 0.12));
            if (!opts.manual && ((spoke && now - lastVoice > 1500) || (!spoke && now - t0 > 8000))) return stopNow(false);
            if (now - t0 > MAX) stopNow(false);
          }, 50);
        } else setTimeout(() => stopNow(false), opts.manual ? 60000 : 9000);
        await ended;
        stream.getTracks().forEach((t) => t.stop()); if (ac) ac.close().catch(() => {});
        const out = new Blob(chunks, { type: (mr.mimeType || mime || 'audio/webm').split(';')[0] });
        out.spoke = !an || spoke || manualStop || peak > 0.02; // sin voz detectada no se envía (evita textos inventados)
        return out;
      })();
      // snapshot(): lo grabado hasta ahora (para mostrar el texto mientras hablas)
      return { done, manual: !!opts.manual, snapshot: () => (chunks.length ? new Blob(chunks, { type: recType || 'audio/webm' }) : null), stop: () => { if (forceStop) forceStop(true); else { stopped = true; manualStop = true; } } };
    },
    // Muestra lo que vas diciendo mientras grabas: cada ~2,5 s transcribe lo grabado hasta ahora (máx. 3 veces por grabación).
    live(rec, hints, onText) {
      let busy = false, n = 0, off = false;
      const tick = async () => {
        if (off || busy || n >= 3 || !navigator.onLine) return;
        const b = rec.snapshot && rec.snapshot(); if (!b || b.size < 6000) return;
        busy = true; n++;
        try { const t = await this.transcribe(b, hints, true); if (!off && t) onText(t); }
        catch (e) { if (e && e.code === 'busy') off = true; }
        busy = false;
      };
      const iv = setInterval(tick, 2500);
      return () => { off = true; clearInterval(iv); };
    },
    // Toque = graba y se detiene sola; mantener presionado = graba hasta soltar (para lugares con mucho ruido).
    bindButton(btn, start) {
      let t = 0, held = false, down = false;
      btn.style.webkitTouchCallout = 'none'; btn.style.userSelect = 'none'; btn.style.webkitUserSelect = 'none'; btn.style.touchAction = 'none';
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
      btn.addEventListener('pointerdown', (e) => { if (e.button > 0) return; down = true; held = false; clearTimeout(t); t = setTimeout(() => { if (down) { held = true; start(true); } }, 380); });
      const up = () => { if (!down) return; down = false; clearTimeout(t); if (held) start('release'); };
      btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up); btn.addEventListener('pointerleave', up);
      btn.addEventListener('click', (e) => { if (held) { held = false; e.preventDefault(); e.stopImmediatePropagation(); return; } start(false); }, true);
    },
    async transcribe(blob, hints, partial) {
      if (!navigator.onLine) throw voiceErr('offline');
      if (!sess) throw voiceErr('nosess');
      if (blob && blob.spoke === false) return '';
      const fd = new FormData(); fd.append('audio', blob, blob.type.includes('mp4') || blob.type.includes('aac') ? 'voz.m4a' : 'voz.webm');
      if (hints) fd.append('hints', String(hints).slice(0, 600));
      if (partial) fd.append('partial', '1');
      const call = async () => fetch(SB_URL + '/functions/v1/transcribir', { method: 'POST', headers: { apikey: SB_KEY, Authorization: 'Bearer ' + (await token()) }, body: fd });
      let r; try { r = await call(); if (r.status === 401) { await refresh(); r = await call(); } } catch (_) { throw voiceErr('offline'); }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw voiceErr(j.error || ('http' + r.status));
      return String(j.text || '').trim();
    }
  };

  // ---------- sincronización ----------
  let syncing = false, syncT = null, lastErr = '', lastOk = 0;
  function scheduleSync(ms) { clearTimeout(syncT); syncT = setTimeout(sync, ms || 0); }
  const pendingCount = () => { let n = 0; for (const r of mem.values()) if (r.dirty) n++; return n; };
  async function sync() {
    if (syncing || !sess) return; if (!navigator.onLine) { updateStatus(); return; }
    syncing = true; updateStatus();
    try {
      // subir
      const dirty = [...mem.values()].filter((r) => r.dirty);
      for (let i = 0; i < dirty.length; i += 200) {
        const batch = dirty.slice(i, i + 200);
        await api('docs?on_conflict=user_id,col,id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(batch.map((r) => ({ col: r.col, id: r.id, data: r.data, deleted: r.deleted, client_ts: r.client_ts }))) });
        for (const r of batch) { const cur = mem.get(r.k); if (cur && cur.client_ts === r.client_ts) { cur.dirty = false; idbPut(cur); } }
      }
      // bajar
      let last = ls.get(LS_PULL) || '1970-01-01T00:00:00Z', more = true, changed = false;
      while (more) {
        const r = await api('docs?select=col,id,data,deleted,client_ts,updated_at&updated_at=gt.' + encodeURIComponent(last) + '&order=updated_at.asc&limit=1000');
        const rows = await r.json();
        for (const row of rows) {
          const k = row.col + '/' + row.id, cur = mem.get(k);
          if (cur && cur.dirty && cur.client_ts > (row.client_ts || 0)) { last = row.updated_at; continue; }
          const rec = { k, col: row.col, id: row.id, data: row.data || {}, deleted: !!row.deleted, client_ts: row.client_ts || 0, dirty: false };
          if (!cur || cur.client_ts !== rec.client_ts || cur.deleted !== rec.deleted || JSON.stringify(cur.data) !== JSON.stringify(rec.data)) { mem.set(k, rec); idbPut(rec); touch(rec.col, k); changed = true; }
          last = row.updated_at;
        }
        ls.set(LS_PULL, last); more = rows.length === 1000;
      }
      lastErr = ''; lastOk = Date.now();
    } catch (e) { lastErr = String(e && e.message || e); console.warn('sync', e); }
    syncing = false; updateStatus();
    if (pendingCount() && navigator.onLine && !lastErr) scheduleSync(1500);
  }
  addEventListener('online', () => { scheduleSync(300); if (!consentAt) ensureConsent(); });
  addEventListener('offline', updateStatus);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(200); });
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 25000);

  // ---------- estado visible ----------
  function statusText() {
    const n = pendingCount();
    if (!navigator.onLine) return { t: n ? 'Sin conexión · ' + n + ' por subir' : 'Sin conexión · guardado en el celular', c: '#d9822b' };
    if (syncing) return { t: 'Sincronizando…', c: '#7cc7e0' };
    if (lastErr) return { t: n ? 'No se pudo subir · ' + n + ' pendientes' : 'Error de conexión', c: '#ff7070' };
    return { t: n ? n + ' por subir' : 'Sincronizado', c: '#4fd18b' };
  }
  function updateStatus() {
    const el = document.getElementById('syncpill'); if (!el) return;
    const s = statusText(); el.querySelector('span').textContent = s.t; el.querySelector('i').style.background = s.c;
    const a = document.getElementById('acc-email'); if (a && sess) a.textContent = sess.user && sess.user.email || '';
    const b = document.getElementById('acc-sync'); if (b) b.textContent = s.t + (lastOk ? ' · última vez ' + new Date(lastOk).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }) : '');
  }
  window.FIN_SYNC = { exportData, deleteAccount, policyUrl: POLICY_URL, consent: () => consentAt ? { v: POLICY_V, at: consentAt } : null, now: () => sync(), status: statusText, email: () => sess && sess.user && sess.user.email, async logout() { sess = null; ls.del(LS_SESS); ls.del(LS_PULL); ls.del(LS_CONS); mem.clear(); await idbClear(); location.reload(); } };

  // ---------- pantalla de inicio de sesión ----------
  function loginUI(firstMsg) {
    return new Promise((resolve) => {
      const w = document.createElement('div');
      w.id = 'login';
      w.innerHTML = `<style>#login{position:fixed;inset:0;z-index:50;background:#13242e;color:#eef6f8;display:grid;place-items:center;padding:max(20px,env(safe-area-inset-top)) max(20px,env(safe-area-inset-right)) max(20px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left));overflow-y:auto;-webkit-overflow-scrolling:touch;font:16px/1.5 Overpass,system-ui,sans-serif}
        #login form{width:min(380px,100%);display:grid;gap:12px}#login h1{font-size:34px;line-height:1.05;margin:0 0 4px}#login p{margin:0;opacity:.8}
        #login input{min-height:48px;border-radius:12px;border:1px solid #ffffff33;background:#ffffff14;color:#fff;padding:0 14px;font-size:16px}
        #login button{min-height:48px;border-radius:12px;border:0;font-weight:800;font-size:16px;cursor:pointer}#login .p{background:#ff4fa7;color:#fff}#login .g{background:none;color:#eef6f8;border:1px solid #ffffff44}
        #login .m{min-height:22px;font-size:14px;color:#ffb3b3}#login .ck{display:flex;gap:10px;align-items:flex-start;font-size:14px;opacity:.9;cursor:pointer}#login .ck input{min-height:0;width:20px;height:20px;margin:2px 0 0;accent-color:#ff4fa7;flex:none}#login a{color:#7ac6e0}#login .gg{background:#fff;color:#1f1f1f;display:flex;align-items:center;justify-content:center;gap:10px}#login .gg svg{width:20px;height:20px;flex:none}#login .or{display:flex;align-items:center;gap:10px;font-size:13px;opacity:.6}#login .or:before,#login .or:after{content:'';flex:1;height:1px;background:#ffffff33}</style>
        <form autocomplete="on"><h1>Finanzas <small style="font-size:13px;font-weight:500;opacity:.65">by Rayito</small></h1><p>Entra con tu cuenta. Tus datos se guardan en tu celular y se sincronizan cuando hay internet.</p>
        <div id="lgg" style="display:none;gap:12px"><button class="gg" type="button" id="lgoogle"><svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>Continuar con Google</button><div class="or">o con tu correo</div></div>
        <input type="email" name="email" placeholder="Correo" required autocomplete="email"><input type="password" name="pw" placeholder="Contraseña" required minlength="6" autocomplete="current-password">
        <label class="ck"><input type="checkbox" name="ok"> <span>Para crear cuenta: acepto la <a href="${POLICY_URL}" target="_blank" rel="noopener">Política de tratamiento de datos</a> (Ley 1581 de 2012).</span></label>
        <div class="m" id="lmsg"></div><button class="p" type="submit">Entrar</button><button class="g" type="button" id="lsign">Crear cuenta nueva</button></form>`;
      document.body.appendChild(w);
      const f = w.querySelector('form'), msg = w.querySelector('#lmsg');
      if (firstMsg) msg.textContent = firstMsg;
      googleEnabled().then((on) => { if (on) w.querySelector("#lgg").style.display = "grid"; });
      w.querySelector('#lgoogle').onclick = () => { if (!navigator.onLine) { msg.textContent = 'Necesitas internet para entrar con Google.'; return; } msg.textContent = 'Abriendo Google…'; googleStart().catch((e) => { msg.textContent = 'No se pudo abrir Google: ' + (e.message || e); }); };
      async function go(signup) {
        const email = f.email.value.trim(), pw = f.pw.value;
        if (!email || pw.length < 6) { msg.textContent = 'Escribe tu correo y tu contraseña.'; return; }
        if (signup && pw.length < 8) { msg.textContent = 'Para tu seguridad, la contraseña nueva debe tener al menos 8 caracteres.'; return; }
        if (signup && !f.ok.checked) { msg.textContent = 'Para crear la cuenta debes aceptar la Política de tratamiento de datos.'; return; }
        if (!navigator.onLine) { msg.textContent = 'Para entrar la primera vez necesitas internet.'; return; }
        msg.textContent = signup ? 'Creando tu cuenta…' : 'Entrando…';
        try {
          const j = signup ? await authReq('signup', { email, password: pw }) : await authReq('token?grant_type=password', { email, password: pw });
          if (signup) ls.set(LS_CONS, { pending: POLICY_V });
          if (saveSess(j)) { w.remove(); resolve(); }
          else msg.textContent = 'Cuenta creada. Revisa tu correo, confirma tu cuenta y luego toca “Entrar”.';
        } catch (e) { const t = String(e.message || e); msg.textContent = /confirm/i.test(t) ? 'Primero confirma tu correo (revisa tu bandeja y spam).' : /invalid/i.test(t) ? 'Correo o contraseña incorrectos.' : /registered|exists/i.test(t) ? 'Ese correo ya tiene cuenta: toca “Entrar”.' : 'No se pudo: ' + t; }
      }
      f.addEventListener('submit', (e) => { e.preventDefault(); go(false); });
      w.querySelector('#lsign').onclick = () => go(true);
    });
  }

  // ---------- dictado (Web Speech API) ----------
  function makeDictation() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR) return null;
    let rec = null, P = null, Fi = null, St = null;
    return {
      start() { return new Promise((res, rej) => { try { rec = new SR(); rec.lang = 'es-CO'; rec.interimResults = true; rec.continuous = false;
        rec.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) Fi && Fi({ text: t }); else P && P({ text: t }); } };
        rec.onerror = (e) => { St && St({ state: 'idle', reason: e.error }); if (e.error === 'not-allowed') rej({ code: 'not_granted' }); };
        rec.onend = () => St && St({ state: 'idle', reason: 'stopped' });
        rec.start(); St && St({ state: 'listening' }); res(); } catch (e) { rej(e); } }); },
      async stop() { try { rec && rec.stop(); } catch (_) {} },
      onPartial(f) { P = f; }, onFinal(f) { Fi = f; }, onState(f) { St = f; }
    };
  }

  // ---------- arranque ----------
  const ready = (async () => {
    await openIDB();
    for (const r of await idbAll()) mem.set(r.k, r);
    const gr = await googleReturn();
    if (!sess) await loginUI(typeof gr === 'string' ? gr : '');
    scheduleSync(100);
    setTimeout(ensureConsent, 600);
    return DB;
  })();
  window.FIN_API = { ready, api, uid: () => sess && sess.user && sess.user.id, email: () => sess && sess.user && sess.user.email };
  window.claude = {
    use(name) {
      if (name === 'db') return ready;
      if (name === 'dictation') return Promise.resolve(makeDictation());
      if (name === 'user') return ready.then(() => ({ id: async () => sess && sess.user && sess.user.id }));
      return Promise.resolve(null);
    }
  };
  setInterval(updateStatus, 15000);
})();
