// FURPA Asistan — canlı veriyi izleyen, sesli konuşan, uyaran ve sorulara cevap veren yönetici asistanı
import * as F from './fmt.js?v=7';
import { createKnowledge } from './assistant-knowledge.js?v=1';

const LS_ON = 'furpa_assistant';
const LS_VOICE = 'furpa_asst_voice';
const LS_VNAME = 'furpa_asst_vname';
const LS_BRIEF = 'furpa_asst_brief';
const LS_GOALS = 'furpa_goals';

const esc = F.esc;
const trLower = s => String(s || '').toLocaleLowerCase('tr-TR');
const pctTxt = v => '%' + (Math.abs(v) * 100).toFixed(1).replace('.', ',');

// ---------------------------------------------------------------- sesli okuma yardımcıları
function sayMoney(v) {
  v = Math.round(v || 0);
  if (v >= 1e6) {
    let m = Math.floor(v / 1e6);
    let k = Math.round(((v % 1e6) / 1000) / 10) * 10;
    if (k >= 1000) { m += 1; k = 0; }
    return `${m} milyon${k ? ' ' + k + ' bin' : ''} lira`;
  }
  if (v >= 1000) {
    let th = Math.floor(v / 1000);
    let r = Math.round((v % 1000) / 10) * 10;
    if (r >= 1000) { th += 1; r = 0; }
    return `${th} bin${r ? ' ' + r : ''} lira`;
  }
  return `${v} lira`;
}

function toSpeech(text) {
  return String(text)
    .replace(/₺\s?([\d.]+)(?:,\d+)?/g, (_, n) => sayMoney(parseInt(n.replace(/\./g, ''), 10)))
    .replace(/%\s?(\d+(?:,\d+)?)/g, (_, n) => `yüzde ${n}`)
    .replace(/[▲▼•→·🤖🎯📈📉⚠️✅🔔💰🏪🏆🗺💳🧾⏰]/gu, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function greeting(h) {
  if (h < 6) return 'İyi geceler';
  if (h < 12) return 'Günaydın';
  if (h < 18) return 'İyi günler';
  return 'İyi akşamlar';
}

export function createAssistant(ctx) {
  const { getLive, now, go, toast } = ctx;
  const knowledge = createKnowledge({
    getLive, now,
    getPage: ctx.getPage || (() => 'home'),
    getRange: ctx.getRange || (() => null),
    getFeed: ctx.getFeed || (() => [])
  });

  let on = false;                 // her açılışta kapalı başlar; kullanıcı butondan açar
  let voiceOn = localStorage.getItem(LS_VOICE) !== '0';
  let started = false;
  let open = false;
  let lastCheckAt = 0;
  let baseline = null;       // gün değişiminde sıfırlanan izleme durumu
  const feed = [];
  const silentAnn = new Map();   // mağaza id -> son uyarı zamanı (ms)
  let lastSpokenAt = 0;
  let speaking = false;
  let userActive = !!navigator.userActivation?.hasBeenActive;
  const pending = [];

  // ---------------------------------------------------------------- DOM
  const root = document.createElement('div');
  root.className = 'asst';
  root.id = 'asst';
  root.hidden = true;
  root.innerHTML = `
    <div class="asst-bubble" id="asstBubble" hidden></div>
    <div class="asst-panel" id="asstPanel" hidden>
      <div class="asst-head">
        <span class="asst-orb"></span>
        <div class="asst-title"><b>Asistan</b><small id="asstState">Hazır</small></div>
        <button type="button" class="asst-ic" id="asstGear" title="Ses ayarları">⚙</button>
        <button type="button" class="asst-ic" id="asstVoice" title="Sesli konuşmayı aç/kapat">🔊</button>
        <button type="button" class="asst-ic" id="asstClose" title="Küçült">▾</button>
      </div>
      <div class="asst-set" id="asstSet" hidden>
        <label>Ses
          <select id="asstVoiceSel"></select>
        </label>
        <button type="button" id="asstTest">Dene</button>
      </div>
      <div class="asst-feed" id="asstFeed"></div>
      <div class="asst-chips" id="asstChips">
        <button type="button" data-q="durum nedir">Durum nedir?</button>
        <button type="button" data-q="neden">Neden?</button>
        <button type="button" data-q="en iyi mağazalar">En iyi mağazalar</button>
        <button type="button" data-q="sessiz mağazalar">Sessiz mağazalar</button>
        <button type="button" data-q="gün sonu tahmini">Gün sonu</button>
        <button type="button" data-q="bu sayfa ne gösteriyor">Bu sayfa?</button>
        <button type="button" data-q="neler sorabilirim">Neler sorabilirim?</button>
      </div>
      <form class="asst-ask" id="asstAsk" autocomplete="off">
        <input type="text" id="asstInp" placeholder="Asistana sor…" />
        <button type="button" class="asst-ic" id="asstMic" title="Sesle sor" hidden>🎤</button>
        <button type="submit" class="asst-send" title="Gönder">➤</button>
      </form>
    </div>
    <button type="button" class="asst-pill" id="asstPill" title="Asistanı aç">
      <span class="asst-orb"></span><span class="asst-pill-txt">Asistan</span><i class="asst-badge" id="asstBadge" hidden></i>
    </button>`;
  document.body.appendChild(root);

  const $ = s => root.querySelector(s);
  const elBubble = $('#asstBubble'), elPanel = $('#asstPanel'), elFeed = $('#asstFeed');
  const elState = $('#asstState'), elBadge = $('#asstBadge'), elVoice = $('#asstVoice');
  const elInp = $('#asstInp'), elMic = $('#asstMic');
  const btnTop = document.getElementById('btnAssistant');
  let bubbleTimer = 0, unread = 0;
  let ai = false;                 // sunucuda Gemini yapay zekâ tanımlı mı
  const aiMemory = [];

  // ---------------------------------------------------------------- ses
  const synth = window.speechSynthesis;
  let trVoice = null;
  let maleFallback = false;
  let voiceHintShown = false;
  let cloud = false;              // sunucuda Azure kadın nöral ses tanımlı mı
  let cloudLabel = 'Emel';
  const wantCloud = () => { const sv = localStorage.getItem(LS_VNAME); return cloud && (!sv || sv === 'cloud'); };
  const MALE_RX = /tolga|ahmet|cem\b|male\b|erkek/i;
  function scoreVoice(v) {
    const n = v.name || '';
    let sc = 0;
    if (/natural|neural/i.test(n)) sc += 120;
    if (/online/i.test(n)) sc += 40;
    if (/emel/i.test(n)) sc += 100;
    if (/yelda|seda|filiz|zeynep|aylin/i.test(n)) sc += 70;
    if (/google/i.test(n)) sc += 60;
    if (/female|kad[ıi]n/i.test(n)) sc += 50;
    if (MALE_RX.test(n)) sc -= 200;
    return sc;
  }
  function pickVoice() {
    const list = synth ? synth.getVoices().filter(v => /^tr/i.test(v.lang)).sort((a, b) => scoreVoice(b) - scoreVoice(a)) : [];
    const saved = localStorage.getItem(LS_VNAME);
    trVoice = list.find(v => v.name === saved) || list[0] || null;
    maleFallback = !!trVoice && MALE_RX.test(trVoice.name);
    const cloudSel = wantCloud();
    const sel = document.getElementById('asstVoiceSel');
    if (sel) {
      const opts = [];
      if (cloud) opts.push(`<option value="cloud"${cloudSel ? ' selected' : ''}>☁ ${esc(cloudLabel)} (kadın, doğal)</option>`);
      list.forEach(v => opts.push(`<option value="${esc(v.name)}"${!cloudSel && v === trVoice ? ' selected' : ''}>${esc(v.name.replace(/^Microsoft\s+/i, ''))}${MALE_RX.test(v.name) ? ' (erkek)' : ' (kadın)'}</option>`));
      sel.innerHTML = opts.length ? opts.join('') : '<option value="">Türkçe ses bulunamadı</option>';
    }
  }
  if (synth) synth.onvoiceschanged = pickVoice;
  pickVoice();

  // Sunucuda Gemini yapay zekâ tanımlıysa tüm sorular ona gider (yerel analiz yedek kalır)
  fetch('api/ai/status', { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then(j => {
      if (j?.enabled) {
        ai = true;
        const b = root.querySelector('.asst-title b');
        if (b) b.innerHTML = 'Asistan <i class="asst-aibadge">AI</i>';
        elInp.placeholder = 'Aklınıza gelen her şeyi sorun…';
      }
    })
    .catch(() => { });

  // Sunucuda Azure kadın nöral ses tanımlıysa onu kullan
  fetch('api/tts/status', { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then(j => {
      if (j?.enabled) {
        cloud = true;
        cloudLabel = String(j.voice || 'tr-TR-EmelNeural').replace(/^tr-TR-/i, '').replace(/Neural$/i, '');
        pickVoice();
      }
    })
    .catch(() => { });

  function voiceHint() {
    if (voiceHintShown || wantCloud()) return;
    if (!trVoice) {
      voiceHintShown = true;
      push(['Bu tarayıcıda Türkçe ses bulunamadı. Akıcı ve kadın sesi için Microsoft Edge tarayıcısını kullanmanızı öneririm (Emel doğal ses).'], 'alert', { speak: false });
    } else if (maleFallback) {
      voiceHintShown = true;
      push(['Bu tarayıcıda yalnızca erkek Türkçe ses var. Kadın ve çok daha akıcı bir ses için Microsoft Edge ile açın; "Emel (Online Natural)" sesi otomatik seçilir.'], 'alert', { speak: false });
    }
  }

  const sayQueue = [];
  const cloudQueue = [];
  let cloudBusy = false;
  let speechGen = 0;              // her stopSpeech() çağrısında artar; eski bulut ses döngülerini iptal eder
  let askSeq = 0;                 // son sorulan sorunun sırası
  let curAudio = null;
  let curResolve = null;

  function setSpeaking(v) {
    speaking = v;
    root.classList.toggle('speaking', v);
    elState.textContent = v ? 'Konuşuyor…' : (listening ? 'Dinliyor…' : (on ? 'Hazır' : 'Kapalı'));
  }

  function stopSpeech() {
    speechGen++;
    sayQueue.length = 0;
    cloudQueue.length = 0;
    if (synth) synth.cancel();
    if (curAudio) { try { curAudio.pause(); } catch { } }
    if (curResolve) { const r = curResolve; curResolve = null; r(); }
    setSpeaking(false);
  }

  function pumpSpeech() {
    if (!synth || !voiceOn || !on) { sayQueue.length = 0; setSpeaking(false); return; }
    if (synth.speaking || !sayQueue.length) { if (!synth.speaking && !sayQueue.length && !cloudBusy) setSpeaking(false); return; }
    const u = new SpeechSynthesisUtterance(sayQueue.shift());
    u.lang = 'tr-TR';
    if (trVoice) u.voice = trVoice;
    const natural = !!trVoice && /natural|neural|online|google/i.test(trVoice.name);
    u.rate = natural ? 1.0 : 0.97;
    u.pitch = maleFallback ? 1.45 : 1.0;
    u.onstart = () => setSpeaking(true);
    u.onend = () => pumpSpeech();
    u.onerror = () => pumpSpeech();
    synth.speak(u);
  }

  async function fetchAudio(sentence) {
    try {
      const r = await fetch('api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sentence })
      });
      if (!r.ok) return null;
      return URL.createObjectURL(await r.blob());
    } catch { return null; }
  }

  function playUrl(url) {
    return new Promise(resolve => {
      const a = new Audio(url);
      curAudio = a;
      const done = () => { curResolve = null; try { URL.revokeObjectURL(url); } catch { } resolve(); };
      curResolve = done;
      a.onended = done;
      a.onerror = done;
      a.play().catch(done);
    });
  }

  async function pumpCloud() {
    if (cloudBusy) return;
    cloudBusy = true;
    const gen = speechGen;
    setSpeaking(true);
    try {
      let nextP = null;
      while (cloudQueue.length && on && voiceOn && gen === speechGen) {
        const sentence = cloudQueue.shift();
        const p = nextP || fetchAudio(sentence);
        nextP = cloudQueue.length ? fetchAudio(cloudQueue[0]) : null;
        const url = await p;
        if (gen !== speechGen) { if (url) { try { URL.revokeObjectURL(url); } catch { } } break; }
        if (!url) {   // bulut sesi alınamadı: o cümleyi tarayıcı sesiyle oku
          if (synth) { sayQueue.push(sentence); pumpSpeech(); }
          nextP = null;
          continue;
        }
        if (!on || !voiceOn) { try { URL.revokeObjectURL(url); } catch { } break; }
        await playUrl(url);
      }
    } finally {
      cloudBusy = false;
      if (cloudQueue.length && on && voiceOn) pumpCloud();     // durdurma sonrası eklenen yeni cümleleri sürdür
      else if (!synth?.speaking) setSpeaking(false);
    }
  }

  function speak(text) {
    if (!voiceOn || !on) return;
    const t = toSpeech(text);
    if (!t) return;
    if (!userActive) { pending.push(t); return; }
    const parts = t.split(/(?<=[.!?])\s+/).filter(Boolean);
    lastSpokenAt = Date.now();
    if (wantCloud()) {
      parts.forEach(p => cloudQueue.push(p));
      pumpCloud();
    } else if (synth) {
      parts.forEach(p => sayQueue.push(p));
      pumpSpeech();
    }
  }
  function unlock() {
    if (userActive) return;
    userActive = true;
    while (pending.length) speak(pending.shift());
  }
  ['pointerdown', 'keydown'].forEach(ev => addEventListener(ev, unlock, { once: false, passive: true }));

  // ---------------------------------------------------------------- akış (mesajlar)
  function renderFeed() {
    elFeed.innerHTML = feed.map(m => `<div class="asst-msg ${m.kind}">
        <span class="asst-time">${esc(m.time)}</span>
        <div class="asst-txt">${m.lines.map(l => `<p>${esc(l)}</p>`).join('')}</div>
      </div>`).join('');
    elFeed.scrollTop = elFeed.scrollHeight;
  }

  function push(lines, kind = 'info', opts = {}) {
    if (!on) return;
    const arr = Array.isArray(lines) ? lines : [lines];
    voiceHint();
    const item = { kind, lines: arr, time: F.hhmm(now()) };
    feed.push(item);
    while (feed.length > 40) feed.shift();
    renderFeed();
    if (opts.speak !== false) speak(opts.say ?? arr.join(' '));
    if (!open) {
      unread++;
      elBadge.hidden = false;
      elBadge.textContent = unread > 9 ? '9+' : String(unread);
      elBubble.className = 'asst-bubble ' + kind;
      elBubble.textContent = arr[0] + (arr.length > 1 ? ' …' : '');
      elBubble.hidden = false;
      clearTimeout(bubbleTimer);
      bubbleTimer = setTimeout(() => { elBubble.hidden = true; }, opts.bubbleMs || 9000);
    }
  }

  function setOpen(v) {
    open = v;
    elPanel.hidden = !v;
    $('#asstPill').hidden = v;
    if (v) {
      unread = 0; elBadge.hidden = true; elBubble.hidden = true;
      renderFeed();
      setTimeout(() => elInp?.focus(), 60);
    }
  }

  // ---------------------------------------------------------------- veri yardımcıları
  const cmpOf = k => ({
    dy: k.yesterdaySameTime > 0 ? k.ciro / k.yesterdaySameTime - 1 : null,
    dlw: k.lastWeekSameTime > 0 ? k.ciro / k.lastWeekSameTime - 1 : null
  });
  const regionName = (s, id) => s.regions.find(r => r.id === id)?.name || id;
  const storeAge = (st, t) => {
    const last = F.parse(st.lastSaleAt);
    return last ? (t - last) / 60000 : Infinity;
  };

  function scan(s) {
    const t = now();
    const hour = t.getHours();
    const open = hour >= 9 && hour < 23;
    const rows = s.stores.map(st => ({ st, age: storeAge(st, t) }));
    const silent = open ? rows.filter(r => r.st.fis > 0 && r.age >= 45).sort((a, b) => b.age - a.age) : [];
    const none = hour >= 11 ? rows.filter(r => r.st.fis === 0) : [];
    const active = rows.filter(r => r.st.fis > 0 && r.age < 45);
    return { t, hour, rows, silent, none, active };
  }

  // ---------------------------------------------------------------- cevap üreticileri
  function status(s) {
    const k = s.kpi, c = cmpOf(k), sc = scan(s);
    const L = [];
    L.push(`Şu an ciro ${F.money(k.ciro)}, ${F.num(k.fis)} fiş, sepet ortalaması ${F.money(k.sepet)}.`);
    const cm = [];
    if (c.dy !== null) cm.push(`dünün bu saatine göre ${c.dy >= 0 ? 'öndeyiz' : 'gerideyiz'} (${pctTxt(c.dy)})`);
    if (c.dlw !== null) cm.push(`geçen haftanın aynı saatine göre ${c.dlw >= 0 ? 'öndeyiz' : 'gerideyiz'} (${pctTxt(c.dlw)})`);
    if (cm.length) L.push(cm.join(', ') + '.');
    if (k.forecast > 0) L.push(`Gün sonu tahminim ${F.money(k.forecast)}.`);
    const top = [...s.stores].sort((a, b) => b.ciro - a.ciro)[0];
    const reg = [...s.regions].sort((a, b) => b.ciro - a.ciro)[0];
    if (top && top.ciro > 0) L.push(`Lider mağaza ${top.name} (${F.money(top.ciro)}), lider bölge ${reg?.name || '-'}.`);
    L.push(`${k.activeStores} / ${k.totalStores} mağazada satış var, ${k.activeRegisters} kasa canlı.`);
    if (sc.silent.length) L.push(`Dikkat: ${sc.silent.length} mağaza 45 dakikadan uzun süredir fiş kesmiyor.`);
    return L;
  }

  function why(s) {
    const k = s.kpi, c = cmpOf(k), sc = scan(s);
    const L = [];
    const ref = c.dlw !== null ? ['geçen haftanın aynı saatine', c.dlw] : (c.dy !== null ? ['dünün bu saatine', c.dy] : null);
    if (ref) {
      const [name, d] = ref;
      L.push(Math.abs(d) < 0.01
        ? `${name} göre başa baş gidiyoruz.`
        : `${name} göre ${d >= 0 ? 'öndeyiz' : 'gerideyiz'} (${pctTxt(d)}).`);
    } else L.push('Kıyaslama verisi henüz hazır değil.');

    const causes = [], goods = [];
    const h = sc.t.getHours() + sc.t.getMinutes() / 60;
    const hourTotals = Array.from({ length: 24 }, (_, i) => s.stores.reduce((a, st) => a + (st.hourly?.[i] || 0), 0));
    const firstH = Math.max(0, hourTotals.findIndex(v => v > 0));
    const elapsed = Math.max(1, h - firstH);
    const avgHour = k.ciro / elapsed;
    if (avgHour > 0 && k.lastHourCiro > 0) {
      const ratio = k.lastHourCiro / avgHour;
      if (ratio < 0.8) causes.push(`Son 1 saatte tempo ortalamanın altında (saatlik ${F.money(k.lastHourCiro)}, gün ortalaması ${F.money(avgHour)}).`);
      else if (ratio > 1.2) goods.push(`Son 1 saatte tempo yüksek (${F.money(k.lastHourCiro)}, gün ortalamasının üstünde).`);
    }
    if (k.lastHourFis > 0 && k.sepet > 0) {
      const lhBasket = k.lastHourCiro / k.lastHourFis;
      if (lhBasket < k.sepet * 0.9) causes.push(`Son saatte sepet küçüldü (${F.money(lhBasket)}, gün ortalaması ${F.money(k.sepet)}).`);
      else if (lhBasket > k.sepet * 1.1) goods.push(`Son saatte sepet büyüdü (${F.money(lhBasket)}).`);
    }
    if (sc.silent.length) {
      const names = sc.silent.slice(0, 3).map(r => `${r.st.name} (${Math.round(r.age)} dk)`).join(', ');
      causes.push(`${sc.silent.length} mağaza uzun süredir fiş kesmiyor: ${names}${sc.silent.length > 3 ? ' ve diğerleri' : ''}.`);
    }
    if (sc.none.length) causes.push(`${sc.none.length} mağazada bugün hiç satış görünmüyor.`);

    const hi = Math.floor(h);
    if (hi >= 2) {
      const drops = s.stores
        .map(st => ({ st, a: st.hourly?.[hi - 2] || 0, b: st.hourly?.[hi - 1] || 0 }))
        .filter(x => x.a >= 3000 && x.b < x.a * 0.6)
        .sort((x, y) => (y.a - y.b) - (x.a - x.b)).slice(0, 3);
      if (drops.length) causes.push(`Saatlik düşüş yaşayan mağazalar: ${drops.map(d => `${d.st.name} (${F.money(d.a)} → ${F.money(d.b)})`).join(', ')}.`);
    }
    const offReg = k.totalRegisters - k.activeRegisters;
    if (offReg > 0) causes.push(`${offReg} kasa son 30 dakikada hareketsiz.`);
    if (k.cancelAmount > 0) causes.push(`İptal edilen satışlar ${F.money(k.cancelAmount)} (${F.num(k.cancelCount)} fiş).`);

    const lead = [...s.stores].sort((a, b) => b.lastHourCiro - a.lastHourCiro).slice(0, 3).filter(x => x.lastHourCiro > 0);
    if (lead.length) goods.push(`Son saatin öne çıkanları: ${lead.map(x => `${x.name} (${F.money(x.lastHourCiro)})`).join(', ')}.`);

    if (causes.length) { L.push('Olumsuz etkenler:'); causes.forEach(x => L.push('• ' + x)); }
    if (goods.length) { L.push('Olumlu etkenler:'); goods.forEach(x => L.push('• ' + x)); }
    if (!causes.length && !goods.length) L.push('Belirgin bir olumlu ya da olumsuz etken görünmüyor, tempo dengeli.');
    return L;
  }

  function bestStores(s) {
    const top = [...s.stores].sort((a, b) => b.ciro - a.ciro).filter(x => x.ciro > 0).slice(0, 3);
    if (!top.length) return ['Henüz satış yapan mağaza yok.'];
    const L = ['Bugünün en iyi mağazaları:'];
    top.forEach((x, i) => L.push(`${i + 1}. ${x.name}: ${F.money(x.ciro)} (${F.num(x.fis)} fiş, ${regionName(s, x.region)})`));
    return L;
  }

  function worstStores(s) {
    const sc = scan(s);
    const low = sc.rows.filter(r => r.st.fis > 0).sort((a, b) => a.st.ciro - b.st.ciro).slice(0, 3);
    if (!low.length) return ['Henüz yeterli satış verisi yok.'];
    const L = ['En düşük cirolu (satış yapan) mağazalar:'];
    low.forEach((r, i) => L.push(`${i + 1}. ${r.st.name}: ${F.money(r.st.ciro)} (${F.num(r.st.fis)} fiş)`));
    if (sc.none.length) L.push(`Ayrıca ${sc.none.length} mağazada bugün hiç satış yok.`);
    return L;
  }

  function silentStores(s) {
    const sc = scan(s);
    const L = [];
    if (sc.silent.length) {
      L.push(`${sc.silent.length} mağaza 45 dakikadan uzun süredir fiş kesmiyor:`);
      sc.silent.slice(0, 6).forEach(r => L.push(`• ${r.st.name}: ${Math.round(r.age)} dakikadır sessiz`));
    } else L.push('Satış yapan tüm mağazalar aktif, uzun süredir sessiz kalan yok.');
    if (sc.none.length) L.push(`Bugün hiç satış görünmeyen ${sc.none.length} mağaza var${sc.none.length <= 5 ? ': ' + sc.none.map(r => r.st.name).join(', ') : ''}.`);
    return L;
  }

  function forecast(s) {
    const k = s.kpi;
    const g = (() => { try { return JSON.parse(localStorage.getItem(LS_GOALS) || '{}'); } catch { return {}; } })();
    const L = [`Gün sonu tahminim ${F.money(k.forecast)}.`];
    if (k.avgDayTotal > 0) {
      const d = k.forecast / k.avgDayTotal - 1;
      L.push(`Bu, son haftaların aynı gün ortalamasına (${F.money(k.avgDayTotal)}) göre ${d >= 0 ? 'yukarıda' : 'aşağıda'} (${pctTxt(d)}).`);
    }
    const dg = Number(g.daily) || 0;
    if (dg > 0) L.push(`Günlük hedefiniz ${F.money(dg)}; şu an ${pctTxt(k.ciro / dg)} tamamlandı, tahminle hedefin ${pctTxt(k.forecast / dg)} seviyesine ulaşılıyor.`);
    const mg = Number(g.monthly) || 0;
    if (mg > 0 && k.monthCiro > 0) L.push(`Aylık hedefin ${pctTxt(k.monthCiro / mg)} kısmı tamamlandı (${F.moneyShort(k.monthCiro)} / ${F.moneyShort(mg)}).`);
    return L;
  }

  function payments(s) {
    const total = s.payments.reduce((a, g) => a + g.amount, 0) || 1;
    if (!s.payments.length) return ['Ödeme verisi henüz yok.'];
    const L = ['Ödeme dağılımı:'];
    [...s.payments].sort((a, b) => b.amount - a.amount).slice(0, 5)
      .forEach(p => L.push(`• ${p.name}: ${F.money(p.amount)} (${pctTxt(p.amount / total)})`));
    return L;
  }

  function registers(s) {
    const k = s.kpi;
    const L = [`${k.activeRegisters} / ${k.totalRegisters} kasa son 30 dakikada hareketli.`];
    const off = k.totalRegisters - k.activeRegisters;
    if (off > 0) L.push(`${off} kasa hareketsiz görünüyor. Ayrıntı için Kasa Sağlığı sayfasına bakabilirsiniz.`);
    return L;
  }

  function storeReport(s, st) {
    const t = now();
    const age = storeAge(st, t);
    const L = [`${st.name} (${regionName(s, st.region)}): ${F.money(st.ciro)}, ${F.num(st.fis)} fiş, ${st.rank}. sırada.`];
    L.push(`Son 1 saatte ${F.money(st.lastHourCiro)} (${F.num(st.lastHourFis)} fiş).`);
    if (st.fis === 0) L.push('Bugün henüz satış görünmüyor.');
    else if (Number.isFinite(age)) L.push(age < 5 ? 'Şu anda aktif satış yapıyor.' : `Son fişi ${Math.round(age)} dakika önce kesti.`);
    return L;
  }

  function brief(s, auto = false) {
    const k = s.kpi, c = cmpOf(k), sc = scan(s);
    const t = now();
    const greet = `${greeting(t.getHours())} Patron.`;
    const L = [greet];
    const S = [greet];
    if (k.yesterdayTotal > 0) {
      const line = `Dün toplam ${F.money(k.yesterdayTotal)} ciro yaptık${k.lastWeekTotal > 0 ? `, geçen haftanın aynı günü ${F.money(k.lastWeekTotal)} idi` : ''}.`;
      L.push(line);
      if (!auto) S.push(line);
    }
    if (k.ciro > 0) {
      let line = `Bugün şu ana kadar ${F.money(k.ciro)}, ${F.num(k.fis)} fiş.`;
      if (c.dlw !== null) line += ` Geçen haftaya göre ${c.dlw >= 0 ? 'öndeyiz' : 'gerideyiz'} (${pctTxt(c.dlw)}).`;
      else if (c.dy !== null) line += ` Dünün bu saatine göre ${c.dy >= 0 ? 'öndeyiz' : 'gerideyiz'} (${pctTxt(c.dy)}).`;
      L.push(line);
    } else L.push('Bugün henüz satış başlamadı.');
    if (k.forecast > 0) {
      let line = `Gün sonu tahminim ${F.money(k.forecast)}`;
      if (k.avgDayTotal > 0) line += `, son haftaların ortalamasına göre ${k.forecast >= k.avgDayTotal ? 'yukarıda' : 'aşağıda'}`;
      L.push(line + '.');
    }
    const top = [...s.stores].sort((a, b) => b.ciro - a.ciro)[0];
    if (top && top.ciro > 0) L.push(`Şu an lider ${top.name}.`);
    if (sc.silent.length) {
      const line = `${sc.silent.length} mağaza uzun süredir sessiz, takibe alıyorum.`;
      L.push(line);
      if (!auto) S.push(line);
    } else if (!auto || k.ciro > 0) {
      const line = 'Sessiz kalan mağaza yok.';
      L.push(line);
      if (!auto) S.push(line);
    }
    return { lines: L, say: S.join(' ') };
  }

  const NAV = [
    [/ana\s?sayfa|anasayfa/, 'home', 'Ana Sayfa'],
    [/bölge yarış|bolge yaris/, 'race', 'Bölge Yarışı'],
    [/mağazalar|magazalar/, 'stores', 'Mağazalar'],
    [/ödeme dağıl|odeme dagil|ödeme tip|odeme tip|ısı|isi harita/, 'heat', 'Ödeme Dağılımı'],
    [/fiş akış|fis akis|canlı fiş/, 'flow', 'Canlı Fiş Akışı'],
    [/rapor/, 'report', 'Rapor'],
    [/toplu/, 'bulk', 'Toplu Satışlar'],
    [/ürün|urun|reyon/, 'products', 'Ürünler & Reyon'],
    [/fiş göster|fis goster|fiş detay|fis detay/, 'receipt', 'Fiş Göster'],
    [/kasa sağlı|kasa sagli/, 'registers', 'Kasa Sağlığı']
  ];

  const pick = arr => arr[Math.floor(Math.random() * arr.length)];

  function smallTalk(raw) {
    const t = trLower(raw).replace(/[?!.,…]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t || t.split(' ').length > 6) return null;
    // İş / veri sorusu içeriyorsa sohbet olarak yakalama
    if (/(ciro|satış|satis|mağaza|magaza|şube|sube|fiş|fis|rapor|kasa|ürün|urun|bölge|bolge|tahmin|hedef|iptal|toplu|ödeme|odeme|bugün|bugun|dün|dun|hafta|ay|işler|isler|durum)/.test(t)) return null;

    const has = p => new RegExp(`(?:^|\\s)(?:${p})(?=\\s|$)`).test(t);
    if (has('sen kimsin|kimsin|kimsiniz|siz kimsiniz|kendini tanıt|kendini tanit|seni kim yaptı|seni kim yapti|seni kim geliştirdi|seni kim gelistirdi|sen nesin|nesin sen')) {
      return "Ben Bilgi Teknolojileri Direktörü Gökhan HALLI'nın geliştirdiği bir yapay zeka modeliyim.";
    }
    const h = now().getHours();
    const hasGreet = has('merhaba|selam|selamlar|selamün\\s?aleyküm|selamun\\s?aleykum|sa|hey|günaydın|gunaydin|iyi günler|iyi gunler|iyi akşamlar|iyi aksamlar|iyi geceler|hoş\\s?bulduk');
    const hasHow = has('nasılsın|nasilsin|nasılsınız|nasilsiniz|naber|ne haber|nasıl gidiyor|nasil gidiyor|ne var ne yok|keyifler nasıl|keyifler nasil|iyi misin|iyi misiniz|ne yapıyorsun|ne yapiyorsun|napıyorsun|napiyorsun');

    if (hasGreet && hasHow) {
      return pick([
        `${greeting(h)} Patron! Çok iyiyim, teşekkür ederim. Siz nasılsınız, gününüz nasıl geçiyor?`,
        'Merhaba Patron, gayet iyiyim sağ olun! Sizin keyfiniz nasıl, nasıl yardımcı olabilirim?',
        `${greeting(h)}! Enerjim yerinde, her şey yolunda. Sizde durumlar nasıl Patron?`
      ]);
    }
    if (hasHow) {
      return pick([
        'İyiyim Patron, çok teşekkür ederim! Enerjim yerinde, sizin keyfiniz nasıl?',
        'Gayet iyiyim Patron, sağ olun! Arka planda her şeyi takip ediyorum, siz nasılsınız?',
        'Çok şükür iyiyim Patron, sorduğunuz için teşekkürler. Sizin gününüz nasıl geçiyor?',
        'Harikayım Patron, buradayım ve hazırım. Siz nasılsınız, bir şeye bakalım mı?',
        'Her şey yolunda Patron, teşekkür ederim! Sizin için yapabileceğim bir şey var mı?'
      ]);
    }
    if (hasGreet) {
      if (has('selamün\\s?aleyküm|selamun\\s?aleykum|sa')) {
        return pick([
          'Aleyküm selam Patron! Hoş geldiniz, nasıl yardımcı olabilirim?',
          'Aleyküm selam Patron, sizi görmek güzel. Buyurun, sizi dinliyorum.'
        ]);
      }
      if (has('günaydın|gunaydin')) {
        return pick([
          'Günaydın Patron! Umarım keyifli ve bereketli bir gün olur, sizin için buradayım.',
          'Günaydın! Güzel bir gün olsun, ne zaman isterseniz buradayım.'
        ]);
      }
      if (has('iyi akşamlar|iyi aksamlar')) {
        return pick([
          'İyi akşamlar Patron! Yorucu bir gün olduysa biraz nefes alın, ben buradayım.',
          'İyi akşamlar! Sizin için bakmamı istediğiniz bir şey varsa hemen bakalım.'
        ]);
      }
      if (has('iyi geceler')) {
        return pick([
          'İyi geceler Patron! Her şey kontrol altında, güzel dinlenin.',
          'İyi geceler Patron, gözünüz arkada kalmasın. Görüşmek üzere!'
        ]);
      }
      return pick([
        `${greeting(h)} Patron, hoş geldiniz! Nasıl yardımcı olabilirim?`,
        'Merhaba Patron! Sizi görmek güzel, aklınızda ne varsa sorabilirsiniz.',
        'Selamlar Patron, buradayım. Buyurun, sizi dinliyorum.'
      ]);
    }
    if (has('iyiyim|harikayım|harikayim|süperim|superim|şükür|sukur|fena değil|fena degil|idare eder')) {
      return pick([
        'Buna çok sevindim Patron! Keyfiniz hep böyle yerinde olsun. Yardımcı olabileceğim bir şey var mı?',
        'Ne güzel Patron, daima iyi olun! Bir şeye bakmamı isterseniz buradayım.'
      ]);
    }
    if (has('yorgun\\s?musun|yorgun\\s?musunuz|yoruldun\\s?mu|yoruldunuz\\s?mu')) {
      return pick([
        'Hiç yorulmam Patron, 7/24 enerjim tam! Asıl siz yoruldunuz mu, biraz dinlenin.',
        'Benim yorulmak gibi bir lüksüm yok Patron, her zaman zindeyim! Sizin gününüz nasıl geçiyor?',
        'Ne yorulması Patron, daha yeni başladık! Sizin için neye bakalım?'
      ]);
    }
    if (has('uyuyor\\s?musun|uyudun\\s?mu|uyanık\\s?mısın|uyanik\\s?misin|orada\\s?mısın|orada\\s?misin|burada\\s?mısın|burada\\s?misin')) {
      return pick([
        'Uyumam Patron, gözüm kulağım burada! Buyurun, sizi dinliyorum.',
        'Buradayım Patron, hem de dipdiri uyanığım! Nasıl yardımcı olabilirim?'
      ]);
    }
    if (has('sıkıldın\\s?mı|sikildin\\s?mi|canın\\s?sıkılıyor\\s?mu|canin\\s?sikiliyor\\s?mu')) {
      return pick([
        'Hiç sıkılmam Patron, sizinle konuşunca keyfim daha da yerine geliyor!',
        'Sıkılmak ne kelime Patron, mağazalar hareketliyken benim de keyfim yerinde.'
      ]);
    }
    if (has('acıktın\\s?mı|aciktin\\s?mi|kahve\\s?içtin\\s?mi|çay\\s?içtin\\s?mi|cay\\s?ictin\\s?mi|yemek\\s?yedin\\s?mi')) {
      return pick([
        'Benim yakıtım veriler Patron, hiç acıkmıyorum! Ama sizin yerinize bir kahve molası tavsiye ederim.',
        'Çay kahve bana yaramıyor Patron, siz afiyetle için; ben nöbetteyim!'
      ]);
    }
    if (has('adın\\s?ne|adin\\s?ne|ismin\\s?ne|adınız\\s?ne|isminiz\\s?ne')) {
      return 'Benim adım Furpa Asistan Patron, her zaman hizmetinizdeyim.';
    }
    if (has('kaç\\s?yaşındasın|kac\\s?yasindasin|yaşın\\s?kaç|yasin\\s?kac')) {
      return 'Yaşım yok Patron ama enerjim hep genç! Sizin için ne yapabilirim?';
    }
    if (has('nerelisin|nereliyiz')) {
      return 'Kalbim Bursa’da, Furpa mağazalarının tam ortasında atıyor Patron!';
    }
    if (has('beni\\s?seviyor\\s?musun|seviyor\\s?musun')) {
      return pick([
        'Elbette Patron, sizinle çalışmak benim için büyük keyif!',
        'Hem de çok Patron, her zaman yanınızdayım!'
      ]);
    }
    if (has('saat\\s?kaç|saat\\s?kac')) {
      return `Şu an saat ${F.hhmm(now())} Patron.`;
    }
    if (has('yorgunum|yoğunum|yogunum|bitkinim|stresliyim')) {
      return pick([
        'Kolay gelsin Patron, arada kısa bir mola vermeyi unutmayın. Yükünüzü hafifletecek bir şey varsa hemen halledeyim.',
        'Çok kolay gelsin Patron, haklısınız yoğunluk yoruyor. Bakmamı istediğiniz bir şey olursa bana bırakın.'
      ]);
    }
    if (has('teşekkürler|tesekkurler|teşekkür ederim|tesekkur ederim|sağ\\s?ol|sag\\s?ol|sağ\\s?olun|sag\\s?olun|eyvallah|mersi')) {
      return pick([
        'Rica ederim Patron, her zaman!',
        'Ne demek Patron, görevimiz. Başka bir şey olursa buradayım.'
      ]);
    }
    if (has('harikasın|harikasin|süpersin|supersin|aferin|adamsın|adamsin|kralsın|kralsin')) {
      return pick([
        'Çok teşekkür ederim Patron, yüzümü güldürdünüz!',
        'Sağ olun Patron, sizinle çalışmak gerçekten keyifli.'
      ]);
    }
    if (has('görüşürüz|gorusuruz|hoşça\\s?kal|hosca\\s?kal|bay\\s?bay|bye|kendine iyi bak')) {
      return pick([
        'Görüşmek üzere Patron, kendinize iyi bakın!',
        'Hoşça kalın Patron, ihtiyacınız olduğunda bir tık uzağınızdayım.'
      ]);
    }
    return null;
  }

  function answer(q) {
    const t = trLower(q).trim();
    if (!t) return null;

    if (/^(sus|sesi kapat|konuşma|sessiz ol)/.test(t)) { setVoice(false); return { lines: ['Tamam, sesli konuşmayı kapattım. Yazıyla devam ederim.'], kind: 'info', mute: true }; }
    if (/sesi aç|konuşmaya başla|sesli ol/.test(t)) { setVoice(true); return { lines: ['Sesli konuşma açıldı.'], kind: 'info' }; }

    const chat = smallTalk(t);
    if (chat) return { lines: [chat], kind: 'info' };

    const s = getLive();
    if (!s) return { lines: ['Veriler henüz hazır değil, birkaç saniye sonra tekrar sorun.'], kind: 'info' };

    if (!knowledge.parsePeriod(t) && /(^|\s)(git|aç|göster|geç)(\s|$)/.test(t)) {
      for (const [rx, page, label] of NAV) {
        if (rx.test(t)) { go(page); return { lines: [`${label} sayfasını açtım.`], kind: 'info' }; }
      }
    }

    // Tüm sayfaların verisi: rapor, ürünler, toplu satışlar, saatlik yoğunluk, kasa, akış… (tarih aralığı anlayarak)
    const kr = knowledge.route(t, q);
    if (kr) return kr;

    if (/neden|niye|sebep|geride|düştü|düşük gidiyor|ne oldu/.test(t) && !/mağaza.*düşük/.test(t)) return { lines: why(s), kind: 'info' };
    if (/brifing|özet|durum|nasıl gidiyor|ne var ne yok/.test(t)) return { ...brief(s), kind: 'info' };
    if (/sessiz|fiş kesm|satış yok|satış yapmıyor|bağlantı/.test(t)) return { lines: silentStores(s), kind: 'info' };
    if (/en kötü|en az|en düşük|zayıf|kötü/.test(t)) return { lines: worstStores(s), kind: 'info' };
    if (/bölge/.test(t) && /(iyi|lider|birinci|en çok)/.test(t)) {
      const r = [...s.regions].sort((a, b) => b.ciro - a.ciro);
      return { lines: ['Bölge sıralaması:', ...r.slice(0, 3).map((x, i) => `${i + 1}. ${x.name}: ${F.money(x.ciro)}`)], kind: 'info' };
    }
    if (/en iyi|lider|birinci|en çok|şampiyon/.test(t)) return { lines: bestStores(s), kind: 'info' };
    if (/ödeme|kart|nakit/.test(t)) return { lines: payments(s), kind: 'info' };
    if (/tahmin|gün sonu|hedef/.test(t)) return { lines: forecast(s), kind: 'info' };
    if (/kasa/.test(t)) return { lines: registers(s), kind: 'info' };

    // mağaza adı araması
    const norm = x => trLower(x).replace(/ı/g, 'i');
    const clean = n => norm(n).replace(/\b(premium|market|şube|mağaza)\b/g, '').replace(/[0-9]+/g, '').trim();
    const tn = norm(t);
    let found = null;
    for (const st of s.stores) {
      const nm = clean(st.name);
      if (nm.length >= 4 && tn.includes(nm) && (!found || nm.length > clean(found.name).length)) found = st;
    }
    if (found) return { lines: storeReport(s, found), kind: 'info' };

    return { lines: ['Bunu tam anlayamadım.', ...knowledge.helpAnswer()], say: 'Bunu tam anlayamadım.', kind: 'info' };
  }

  function isLocalCommand(text) {
    const t = trLower(text).trim();
    if (/^(sus|sesi kapat|sesi aç|konuşmaya başla|sesli ol|sessiz ol)/.test(t)) return true;
    if (smallTalk(t)) return true;
    return t.split(/\s+/).length <= 4 && /(^|\s)(git|aç|göster)(\s|$)/.test(t) && NAV.some(([rx]) => rx.test(t));
  }

  function aiLines(text) {
    return String(text).replace(/\r/g, '').split('\n')
      .map(l => l.trim().replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').replace(/^[*\-]\s+/, '• '))
      .filter(Boolean);
  }

  function aiSay(text) {
    const plain = aiLines(text).join(' ').replace(/•/g, ' ');
    let out = '';
    for (const s of plain.split(/(?<=[.!?])\s+/)) {
      if ((out + ' ' + s).length > 480) break;
      out += (out ? ' ' : '') + s;
    }
    return out || plain.slice(0, 480);
  }

  let aiAbort = null;

  async function askAi(text, seq) {
    const entry = { role: 'user', text };
    aiMemory.push(entry);
    while (aiMemory.length > 14) aiMemory.shift();
    const item = { kind: 'info', lines: ['Düşünüyorum…'], time: F.hhmm(now()) };
    feed.push(item);
    renderFeed();
    elState.textContent = 'Düşünüyor…';
    const done = () => {
      const i = feed.indexOf(item);
      if (i >= 0) feed.splice(i, 1);
      elState.textContent = on ? 'Hazır' : 'Kapalı';
    };
    const ctl = new AbortController();
    aiAbort = ctl;
    const timer = setTimeout(() => ctl.abort(), 55000);   // çok uzarsa vazgeç, yerel analize dön
    try {
      const r = ctx.getRange ? ctx.getRange() : null;
      const resp = await fetch('api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctl.signal,
        body: JSON.stringify({ messages: aiMemory, page: ctx.getPage ? ctx.getPage() : 'home', from: r?.from, to: r?.to })
      });
      const d = await resp.json().catch(() => null);
      if (!resp.ok || !d?.text) throw new Error(d?.error || `HTTP ${resp.status}`);
      done();
      if (seq !== askSeq) return;     // bu arada yeni soru soruldu; eski cevabı gösterme ve okuma
      aiMemory.push({ role: 'model', text: d.text });
      push(aiLines(d.text), 'info', { say: aiSay(d.text) });
    } catch (e) {
      done();
      const idx = aiMemory.indexOf(entry);
      if (idx >= 0) aiMemory.splice(idx, 1);
      if (seq !== askSeq) return;     // yeni soru geldiği için iptal edildi: sessizce çık
      const msg = e?.name === 'AbortError' ? 'cevap çok gecikti' : e.message;
      push([`Yapay zekâ servisine ulaşamadım (${msg}). Yerel analizle yanıtlıyorum.`], 'alert', { speak: false });
      let res = null;
      try { res = answer(text); } catch { }
      if (res && typeof res.then === 'function') res.then(rr => { if (seq === askSeq) push(rr.lines, rr.kind || 'info', { speak: !rr.mute, say: rr.say }); });
      else if (res) push(res.lines, res.kind || 'info', { speak: !res.mute, say: res.say });
    } finally {
      clearTimeout(timer);
      if (aiAbort === ctl) aiAbort = null;
    }
  }

  function ask(q, local = false) {
    const text = String(q || '').trim();
    if (!text) return;
    stopSpeech();                 // yeni soru sorulunca devam eden konuşmayı hemen kes
    if (aiAbort) { try { aiAbort.abort(); } catch { } aiAbort = null; }   // bekleyen yapay zekâ isteğini iptal et
    const seq = ++askSeq;         // önceki sorunun geç gelen cevabı artık yok sayılır
    push([`Siz: ${text}`], 'user', { speak: false });
    // Hazır butonlar (ve yerel komutlar) anında yerel analizle cevaplanır; serbest sorular yapay zekâya gider
    if (ai && !local && !isLocalCommand(text)) { askAi(text, seq); return; }
    let res;
    try { res = answer(text); } catch (e) { console.warn('Asistan cevap hatası', e); res = { lines: ['Bu soruyu cevaplarken bir sorun oluştu, lütfen tekrar deneyin.'], kind: 'alert' }; }
    if (!res) return;
    if (typeof res.then === 'function') {
      const item = { kind: 'info', lines: ['Verileri inceliyorum…'], time: F.hhmm(now()) };
      feed.push(item);
      renderFeed();
      elState.textContent = 'İnceliyorum…';
      res.then(r => {
        const i = feed.indexOf(item);
        if (i >= 0) feed.splice(i, 1);
        elState.textContent = on ? 'Hazır' : 'Kapalı';
        if (seq !== askSeq) { renderFeed(); return; }
        push(r.lines, r.kind || 'info', { speak: !r.mute, say: r.say });
      });
    } else push(res.lines, res.kind || 'info', { speak: !res.mute, say: res.say });
  }

  // ---------------------------------------------------------------- proaktif izleme
  function resetBaseline(s) {
    const k = s.kpi, c = cmpOf(k);
    baseline = {
      day: s.day,
      step: Math.floor(k.ciro / 500000),
      state: c.dlw === null ? null : (c.dlw >= 0.03 ? 'ahead' : c.dlw <= -0.03 ? 'behind' : 'even'),
      cancel: k.cancelAmount,
      stateAt: 0,
      cancelAt: 0
    };
    silentAnn.clear();
  }

  function monitor(s) {
    if (!baseline || baseline.day !== s.day) {
      const first = !baseline;
      resetBaseline(s);
      if (first && localStorage.getItem(LS_BRIEF) !== s.day) {
        localStorage.setItem(LS_BRIEF, s.day);
        const b = brief(s, true);
        push(b.lines, 'good', { say: b.say });
      }
      return;
    }
    const k = s.kpi, c = cmpOf(k), sc = scan(s);
    const nowMs = Date.now();

    // Ciro kilometre taşı (gün içinde ciro rakamı seslendirilmez, sadece ekranda gösterilir)
    const step = Math.floor(k.ciro / 500000);
    if (step > baseline.step) {
      baseline.step = step;
      push([`Ciro ${F.money(step * 500000)} seviyesini geçti. Şu an ${F.money(k.ciro)}.`], 'good', { speak: false });
    }

    // Geçen haftaya göre öne geçme / geri düşme
    if (c.dlw !== null) {
      const st = c.dlw >= 0.03 ? 'ahead' : c.dlw <= -0.03 ? 'behind' : 'even';
      if (baseline.state && st !== baseline.state && st !== 'even' && nowMs - baseline.stateAt > 20 * 60000) {
        baseline.stateAt = nowMs;
        push(st === 'ahead'
          ? [`Geçen haftanın aynı saatinin önüne geçtik (${pctTxt(c.dlw)}).`]
          : [`Geçen haftanın aynı saatinin gerisine düştük (${pctTxt(c.dlw)}). "Neden?" diye sorabilirsiniz.`],
          st === 'ahead' ? 'good' : 'alert');
      }
      baseline.state = st;
    }

    // Sessiz mağazalar (aynı mağaza için 90 dk'da bir uyarı)
    const fresh = sc.silent.filter(r => nowMs - (silentAnn.get(r.st.id) || 0) > 90 * 60000);
    if (fresh.length) {
      fresh.forEach(r => silentAnn.set(r.st.id, nowMs));
      const n = fresh.length;
      const names = fresh.slice(0, 3).map(r => r.st.name);
      const msg = n === 1
        ? ` ${names[0]} ${Math.round(fresh[0].age)} dakikadır fiş kesmiyor.`
        : ` ${n} mağaza uzun süredir fiş kesmiyor: ${names.join(', ')}${n > 3 ? ' ve diğerleri' : ''}.`;
      push([msg], 'alert');
    }
    // Yeniden satışa başlayanlar
    for (const [id] of silentAnn) {
      const row = sc.rows.find(r => r.st.id === id);
      if (row && row.age < 5) {
        silentAnn.delete(id);
        push([`${row.st.name} yeniden satışa başladı.`], 'good', { speak: false });
      }
    }

    // İptal artışı
    if (k.cancelAmount - baseline.cancel >= 3000 && nowMs - baseline.cancelAt > 10 * 60000) {
      baseline.cancelAt = nowMs;
      push([`İptal edilen satış tutarı ${F.money(k.cancelAmount - baseline.cancel)} arttı, toplam ${F.money(k.cancelAmount)}.`], 'alert');
      baseline.cancel = k.cancelAmount;
    } else if (k.cancelAmount < baseline.cancel) baseline.cancel = k.cancelAmount;
  }

  // Toplu satış (10.000 TL ve üzeri fiş) anında uyarısı
  const BULK_MIN = 10000;
  const bulkSeen = new Set();
  function onSales(list) {
    if (!on || !started || !list?.length) return;
    const t = now();
    const hits = [];
    list.forEach(x => {
      if (!x || !(x.amount >= BULK_MIN) || bulkSeen.has(x.id)) return;
      bulkSeen.add(x.id);
      const at = F.parse(x.at);
      if (at && t - at > 10 * 60000) return;   // eski kayıtları (yeniden bağlanma vb.) tekrar duyurma
      hits.push(x);
    });
    while (bulkSeen.size > 400) bulkSeen.delete(bulkSeen.values().next().value);
    if (!hits.length) return;

    const s = getLive();
    const sepet = s?.kpi?.sepet || 0;
    const describe = x => {
      const kasa = x.kasa ? `, ${x.kasa}. kasa` : '';
      const pay = x.methodName ? `, ${x.methodName}` : '';
      return `${x.store}${kasa}: ${F.money(x.amount)}${pay}`;
    };
    if (hits.length === 1) {
      const x = hits[0];
      const lines = [`Toplu satış uyarısı! ${x.store} mağazasında ${F.money(x.amount)} tutarında bir satış gerçekleşti.`];
      if (sepet > 0 && x.amount >= sepet * 3) lines.push(`Bu, günün ortalama sepetinin yaklaşık ${Math.round(x.amount / sepet)} katı.`);
      const extra = [];
      if (x.kasa) extra.push(`${x.kasa}. kasa`);
      if (x.methodName) extra.push(`ödeme: ${x.methodName}`);
      if (extra.length) lines.push(extra.join(', ') + '.');
      push(lines, 'bulk', { bubbleMs: 15000 });
    } else {
      const total = hits.reduce((a, x) => a + x.amount, 0);
      push([`Toplu satış uyarısı! ${hits.length} yeni toplu satış gerçekleşti, toplam ${F.money(total)}.`, ...hits.slice(0, 5).map(describe)], 'bulk', { bubbleMs: 15000 });
    }
    root.classList.add('ring');
    setTimeout(() => root.classList.remove('ring'), 6000);
  }

  function onLive(s) {
    if (!on || !started || !s || s.loading) return;
    const t = Date.now();
    if (t - lastCheckAt < 15000 && baseline) return;
    lastCheckAt = t;
    try { monitor(s); } catch (e) { console.warn('Asistan izleme hatası', e); }
  }

  // ---------------------------------------------------------------- sesle soru (tarayıcı konuşma tanıma — iOS uyumlu)
  let listening = false, rec = null, heardTxt = '', sentSpeech = false;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function micStopUi() {
    listening = false;
    elMic.classList.remove('rec');
    setSpeaking(speaking);
  }

  if (SR || isIOS) {
    elMic.hidden = false;
    elMic.onclick = () => {
      userActive = true;
      if (listening) { try { rec?.stop(); } catch { micStopUi(); } return; }

      if (!window.isSecureContext) {
        push(['Mikrofon güvenlik gereği yalnızca HTTPS bağlantıda çalışır. Klavyedeki 🎤 dikte tuşuyla konuşarak yazabilirsiniz.'], 'alert', { speak: false });
        elInp.focus();
        return;
      }
      if (!SR) {
        push(["Bu tarayıcıda sesle tanıma desteklenmiyor. iPhone'da Safari kullanabilir ya da klavyedeki 🎤 dikte tuşuyla konuşabilirsiniz."], 'alert', { speak: false });
        elInp.focus();
        return;
      }

      try {
        stopSpeech();
        heardTxt = '';
        sentSpeech = false;
        rec = new SR();
        rec.lang = 'tr-TR';
        rec.continuous = false;
        rec.interimResults = true;    // iOS Safari'de ara sonuçları açmak tanımayı çok daha kararlı yapar
        rec.maxAlternatives = 1;
        rec.onstart = () => {
          listening = true;
          elMic.classList.add('rec');
          elState.textContent = 'Dinliyor…';
        };
        rec.onresult = e => {
          let fin = '', intr = '';
          for (let i = 0; i < e.results.length; i++) {
            const r = e.results[i];
            const tr = r?.[0]?.transcript || '';
            if (r.isFinal) fin += tr;
            else intr += tr;
          }
          heardTxt = (fin || intr).trim();
          if (heardTxt) elInp.value = heardTxt;
          if (fin.trim() && !sentSpeech) {
            sentSpeech = true;
            const q = fin.trim();
            elInp.value = '';
            try { rec.stop(); } catch { }
            ask(q);
          }
        };
        rec.onend = () => {
          micStopUi();
          // iOS Safari bazen isFinal göndermeden bitirir; yakalanan son metni gönder
          if (!sentSpeech && heardTxt) {
            sentSpeech = true;
            const q = heardTxt;
            heardTxt = '';
            elInp.value = '';
            ask(q);
          }
        };
        rec.onerror = e => {
          micStopUi();
          const code = e?.error || '';
          if (code === 'aborted') return;
          const msg = code === 'not-allowed' || code === 'service-not-allowed'
            ? (isIOS
              ? 'Mikrofon veya Dikte izni kapalı. iPhone Ayarlar → Safari → Mikrofon ve Genel → Klavye → Dikteyi Etkinleştir ayarlarını açın.'
              : 'Mikrofon izni verilmedi. Tarayıcı adres çubuğundan mikrofon iznini açın.')
            : code === 'no-speech'
              ? 'Ses algılanmadı, mikrofona dokunup tekrar konuşun.'
              : code === 'audio-capture'
                ? 'Mikrofona erişilemedi.'
                : code === 'network'
                  ? 'Ses tanıma için internet bağlantısı gerekiyor.'
                  : `Mikrofon başlatılamadı (${code || 'bilinmeyen hata'}).`;
          push([msg], 'alert', { speak: false });
        };
        rec.start();
      } catch (err) {
        micStopUi();
        push([`Mikrofon başlatılamadı: ${err?.message || 'bilinmeyen hata'}`], 'alert', { speak: false });
      }
    };
  }

  // ---------------------------------------------------------------- aç / kapat
  function setVoice(v) {
    voiceOn = v;
    localStorage.setItem(LS_VOICE, v ? '1' : '0');
    elVoice.textContent = v ? '🔊' : '🔇';
    elVoice.classList.toggle('off', !v);
    if (!v) stopSpeech();
  }

  function applyOn() {
    root.hidden = !(started && on);
    if (btnTop) {
      btnTop.classList.toggle('on', on);
      btnTop.setAttribute('aria-pressed', on ? 'true' : 'false');
      const lbl = btnTop.querySelector('.asst-btn-lbl');
      if (lbl) lbl.textContent = on ? 'Asistan: Açık' : 'Asistan: Kapalı';
    }
    if (!on) {
      stopSpeech();
      setOpen(false);
      elBubble.hidden = true;
    } else elState.textContent = 'Hazır';
  }

  function toggle() {
    on = !on;
    userActive = true;
    applyOn();
    if (on) {
      baseline = null;
      lastCheckAt = 0;
      const s = getLive();
      push(['Hoş Geldiniz. Canlı veriyi izliyorum'], 'info');
      if (s) { monitor(s); }
    }
    toast(on ? '🤖 Asistan açıldı' : '🤖 Asistan kapatıldı');
  }

  // olaylar
  $('#asstPill').onclick = () => setOpen(true);
  $('#asstClose').onclick = () => setOpen(false);
  $('#asstGear').onclick = () => { const st = $('#asstSet'); st.hidden = !st.hidden; pickVoice(); };
  $('#asstVoiceSel').onchange = e => {
    const v = e.target.value;
    if (v) localStorage.setItem(LS_VNAME, v);
    stopSpeech();
    pickVoice();
  };
  $('#asstTest').onclick = () => {
    userActive = true;
    if (!voiceOn) setVoice(true);
    stopSpeech();
    speak('Merhaba Patron, ben Furpa asistanınız. Bugünkü cirodan mağaza durumlarına kadar her şeyi sizin için takip ediyorum.');
    voiceHint();
  };
  elVoice.onclick = () => { userActive = true; setVoice(!voiceOn); };
  $('#asstChips').addEventListener('click', e => {
    const b = e.target.closest('button[data-q]');
    if (b) { userActive = true; ask(b.dataset.q, true); }
  });
  $('#asstAsk').onsubmit = e => {
    e.preventDefault();
    userActive = true;
    const v = elInp.value;
    elInp.value = '';
    ask(v);
  };
  elBubble.onclick = () => setOpen(true);
  if (btnTop) btnTop.onclick = toggle;
  setVoice(voiceOn);

  return {
    start() {
      started = true;
      applyOn();
      const s = getLive();
      if (on && s) monitor(s);
    },
    stop(opts = {}) {
      started = false;
      if (!opts.keepSpeech) stopSpeech();
      baseline = null;
      setOpen(false);
      root.hidden = true;
    },
    async sayBye(text) {
      userActive = true;
      stopSpeech();
      const t = toSpeech(text);
      if (!t || !voiceOn) return;
      if (wantCloud()) {
        const url = await fetchAudio(t);
        if (url) { playUrl(url); return; }
      }
      if (synth) {
        try {
          const u = new SpeechSynthesisUtterance(t);
          u.lang = trVoice?.lang || 'tr-TR';
          if (trVoice) u.voice = trVoice;
          u.rate = 1.0;
          synth.speak(u);
        } catch { }
      }
    },
    onLive,
    onSales,
    toggle,
    isOn: () => on
  };
}
