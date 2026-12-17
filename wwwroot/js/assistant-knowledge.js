// FURPA Asistan — bilgi katmanı: tüm sayfaların verisini (rapor, toplu satışlar, ürünler, kasa, akış, saatlik yoğunluk)
// tarih aralığı anlayarak okur, karşılaştırır ve Türkçe yorumlar.
import * as F from './fmt.js?v=7';

const MONTHS = { ocak: 0, şubat: 1, mart: 2, nisan: 3, mayıs: 4, haziran: 5, temmuz: 6, ağustos: 7, eylül: 8, ekim: 9, kasım: 10, aralık: 11 };
const MONTH_NAMES = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const DAY_NAMES = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const W = w => new RegExp(`(^|[^a-zçğıöşü0-9])(?:${w})(?=$|[^a-zçğıöşü0-9])`);
const pctTxt = v => '%' + (Math.abs(v) * 100).toFixed(1).replace('.', ',');
const sum = a => (a || []).reduce((x, y) => x + (y || 0), 0);

const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDate = d => `${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
const dayName = d => DAY_NAMES[d.getDay()];

const PAGE_HELP = {
  home: 'Ana Sayfa: bugünkü ciro, fiş sayısı, sepet ortalaması ve gün sonu tahmini kartları; saatlik ciro grafiği; bölge yarışı; ödeme dağılımı; mağaza akış ağı ve ciro liderleri. Döviz ve altın şeridi de burada.',
  race: 'Bölge Yarışı: bölgelerin ciro sıralaması ve aralarındaki fark, canlı olarak.',
  stores: 'Mağazalar: tüm mağazaların ciro, fiş, son satış zamanı ve saatlik performansı; satır açılınca ayrıntı görünür.',
  heat: 'Isı Haritası: mağaza ve saat bazında ciro yoğunluğu; hangi saatte hangi mağaza yanıyor.',
  flow: 'Canlı Fiş Akışı: kasalardan düşen son fişler, tutarları ve ödeme tipleri; ödeme kalemlerinin özeti.',
  report: 'Rapor: seçilen tarih aralığında gün ve mağaza kırılımı, hava durumu ile birlikte.',
  bulk: 'Toplu Satışlar: 10.000 TL ve üzeri büyük fişler; bölge ve mağaza özeti, fiş ve ödeme detayı.',
  products: 'Ürünler & Reyon: en çok satan ürünler ve Mikro ana gruplara göre reyon payları.',
  registers: 'Kasa Sağlığı: kasaların son fiş zamanı, sürüm ve veritabanı boyutu; sorunlu kasalar.'
};

export function createKnowledge(ctx) {
  const { getLive, now, getPage, getRange, getFeed } = ctx;
  const cache = new Map();
  let last = null;   // { topic, per } — "peki dün?" gibi devam soruları için

  async function api(url, today) {
    const ttl = today ? 20000 : 10 * 60000;
    const c = cache.get(url);
    if (c && Date.now() - c.at < ttl) return c.data;
    const r = await fetch(url, { cache: 'no-store' });
    const d = await r.json().catch(() => null);
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    cache.set(url, { at: Date.now(), data: d });
    if (cache.size > 60) cache.delete(cache.keys().next().value);
    return d;
  }

  // ------------------------------------------------------------ dönem anlama
  function mkPeriod(from, to) {
    const today = startOfDay(now());
    if (to > today) to = today;
    if (from > today) return { error: 'Bu tarih henüz gelmedi.' };
    if (to < from) [from, to] = [to, from];
    const len = Math.round((to - from) / 864e5) + 1;
    const label = len === 1 ? fmtDate(from) : `${fmtDate(from)} – ${fmtDate(to)}`;
    return { from, to, len, label, includesToday: ymd(to) === ymd(today), isToday: len === 1 && ymd(from) === ymd(today) };
  }

  function parsePeriod(t) {
    const today = startOfDay(now());
    const found = [];
    const push = (y, m, d, hasYear) => {
      if (m < 0 || m > 11 || d < 1 || d > 31) return;
      let dt = new Date(y, m, d);
      if (dt.getMonth() !== m) return;
      if (!hasYear && dt > today) dt = new Date(y - 1, m, d);
      found.push(dt);
    };
    let tt = t;
    for (const m of t.matchAll(/(\d{1,2})\s*[-–]\s*(\d{1,2})\s*(ocak|şubat|mart|nisan|mayıs|haziran|temmuz|ağustos|eylül|ekim|kasım|aralık)\w*(?:\s+(\d{4}))?/g)) {
      push(+m[4] || today.getFullYear(), MONTHS[m[3]], +m[1], !!m[4]);
      push(+m[4] || today.getFullYear(), MONTHS[m[3]], +m[2], !!m[4]);
      tt = tt.replace(m[0], ' ');
    }
    for (const m of tt.matchAll(/(\d{1,2})\s*(ocak|şubat|mart|nisan|mayıs|haziran|temmuz|ağustos|eylül|ekim|kasım|aralık)\w*(?:\s+(\d{4}))?/g))
      push(+m[3] || today.getFullYear(), MONTHS[m[2]], +m[1], !!m[3]);
    for (const m of tt.matchAll(/(?<![\d.,])(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?(?![\d])/g))
      push(+m[3] || today.getFullYear(), +m[2] - 1, +m[1], !!m[3]);
    if (found.length >= 2) {
      const sorted = found.sort((a, b) => a - b);
      return mkPeriod(sorted[0], sorted[sorted.length - 1]);
    }
    if (found.length === 1) return mkPeriod(found[0], found[0]);

    if (W('evvelsi gün|önceki gün')?.test(t)) return mkPeriod(addDays(today, -2), addDays(today, -2));
    if (W('dün|dünkü|dünün')?.test(t)) return mkPeriod(addDays(today, -1), addDays(today, -1));
    if (W('bugün|bugünkü|bugünün|şu an|şimdi|anlık')?.test(t)) return mkPeriod(today, today);
    const dow = (today.getDay() + 6) % 7;   // Pazartesi = 0
    const monday = addDays(today, -dow);
    if (/bu hafta/.test(t)) return mkPeriod(monday, today);
    if (/(geçen|geçtiğimiz|önceki) hafta/.test(t)) return mkPeriod(addDays(monday, -7), addDays(monday, -1));
    if (/(geçen|geçtiğimiz|önceki) ay/.test(t)) {
      const f = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      return mkPeriod(f, new Date(today.getFullYear(), today.getMonth(), 0));
    }
    if (/bu ay|ay başından/.test(t)) return mkPeriod(new Date(today.getFullYear(), today.getMonth(), 1), today);
    if (/bu yıl|yıl başından/.test(t)) return mkPeriod(new Date(today.getFullYear(), 0, 1), today);
    let m = t.match(/son\s+(\d{1,3})\s*(gün|hafta|ay)/);
    if (m) {
      const n = +m[1] * (m[2] === 'hafta' ? 7 : m[2] === 'ay' ? 30 : 1);
      return mkPeriod(addDays(today, -(n - 1)), today);
    }
    if (/son hafta/.test(t)) return mkPeriod(addDays(today, -6), today);
    if (/son ay/.test(t)) return mkPeriod(addDays(today, -29), today);
    return null;
  }

  // ------------------------------------------------------------ konu tespiti
  function detectTopic(t) {
    if (/neler sorabilirim|ne yapabilirsin|yardım|neler biliyorsun|sen kimsin/.test(t)) return 'help';
    if (/bu sayfa|sayfada ne|ne gösteriyor|ne işe yarar|sayfayı anlat|burada ne var/.test(t)) return 'page';
    if (/son fiş|son satış|akış|en büyük fiş|az önce|şimdi kesilen/.test(t) && !/mağaza/.test(t)) return 'flow';
    if (/hangi saat|saatlik|yoğun|ısı harita|saat bazında/.test(t) && !/gün sonu|tahmin/.test(t)) return 'hours';
    if (/kasa|sürüm|versiyon|veritabanı boyut/.test(t)) return 'registers';
    if (/toplu|büyük satış|büyük fiş|10\.?000/.test(t)) return 'bulk';
    if (/ürün|reyon|kategori|sattık|satılan|en çok satan|adet|miktar|stok/.test(t)) return 'products';
    if (/ödeme|nakit|kredi|kart tipi|yemek kartı|yemek çeki/.test(t)) return 'payments';
    if (/neden|niye|sebep|ne oldu|geride|düştü|arttı|yükseldi/.test(t)) return 'why';
    if (/en kötü|en az|en düşük|zayıf|kötü/.test(t) && /mağaza|şube|bölge/.test(t)) return 'worst';
    if (/en iyi|lider|birinci|şampiyon|en çok/.test(t) && /mağaza|şube|bölge/.test(t)) return 'best';
    if (/karşılaştır|kıyasla|göre nasıl|fark|trend|hava|yağmur|günlük|haftalık|aylık|en iyi gün|en kötü gün|rapor|ciro|toplam|kaç lira|ne kadar/.test(t)) return 'report';
    return null;
  }

  const STOP = new Set(('ürün ürünler ürünü reyon reyonu reyonlar kategori kategoriler en çok satan satılan sat sattık sattığımız satıldı ne nedir kadar kaç adet miktar ' +
    'bugün dün geçen hafta ay bu son gün yıl önceki geçtiğimiz bana söyle göster listele neler hangi hangisi var mı mi mu mü ve ile için olan toplam ciro lira tl ' +
    'bir iki üç ilk sırada ise de da kasım aralık ocak şubat mart nisan mayıs haziran temmuz ağustos eylül ekim peki şu an anlık dönem içinde').split(/\s+/));
  function extractTerm(t) {
    const words = t.replace(/[0-9.,/?!:;()"']/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !STOP.has(w));
    return words.slice(0, 2).join(' ');
  }

  // ------------------------------------------------------------ yardımcılar
  const storeNameOf = (s, id) => s?.stores?.find(x => x.id === id)?.name || `Mağaza ${id}`;
  const regionIdOf = (s, id) => s?.stores?.find(x => x.id === id)?.region;
  const regionNameOf = (s, rid) => s?.regions?.find(r => r.id === rid)?.name || rid || 'Diğer';

  function findStore(s, t) {
    const norm = x => String(x).toLocaleLowerCase('tr-TR').replace(/ı/g, 'i');
    const clean = n => norm(n).replace(/\b(premium|market|şube|mağaza)\b/g, '').replace(/[0-9]+/g, '').trim();
    const tn = norm(t);
    let found = null;
    for (const st of s?.stores || []) {
      const nm = clean(st.name);
      if (nm.length >= 4 && tn.includes(nm) && (!found || nm.length > clean(found.name).length)) found = st;
    }
    return found;
  }

  const getReport = (from, to) => api(`api/report?from=${ymd(from)}&to=${ymd(to)}`, ymd(to) === ymd(startOfDay(now())));

  function storeTotals(rep) {
    return Object.entries(rep.stores || {}).map(([id, v]) => ({ id, ciro: sum(v.ciro), fis: sum(v.fis) }))
      .filter(x => x.ciro > 0).sort((a, b) => b.ciro - a.ciro);
  }

  // ------------------------------------------------------------ rapor analizi
  async function reportAnalysis(per, intent) {
    const s = getLive();
    const len = per.len;
    let pf, pt, pLabel;
    if (len === 1) { pf = pt = addDays(per.from, -7); pLabel = 'geçen haftanın aynı günü'; }
    else { pt = addDays(per.from, -1); pf = addDays(pt, -(len - 1)); pLabel = `önceki ${len} gün`; }

    const [cur, prev] = await Promise.all([getReport(per.from, per.to), getReport(pf, pt).catch(() => null)]);
    const total = sum(cur.total.ciro), fis = sum(cur.total.fis);
    const L = [];
    if (total <= 0) return [`${per.label} için satış verisi bulunamadı.`];

    L.push(len === 1
      ? `${per.label} (${dayName(per.from)}): ciro ${F.money(total)}, ${F.num(fis)} fiş, sepet ortalaması ${F.money(fis ? total / fis : 0)}.`
      : `${per.label}: toplam ciro ${F.money(total)}, ${F.num(fis)} fiş, sepet ${F.money(fis ? total / fis : 0)}, günlük ortalama ${F.money(total / len)}.`);

    let prevTot = 0, deltas = null;
    if (prev) {
      prevTot = sum(prev.total.ciro);
      if (prevTot > 0) {
        const d = total / prevTot - 1;
        L.push(`${pLabel} (${F.money(prevTot)}) göre ${d >= 0 ? 'yukarıda' : 'aşağıda'}: ${pctTxt(d)} (${d >= 0 ? '+' : '−'}${F.money(Math.abs(total - prevTot))}).`);
        const pm = new Map(storeTotals(prev).map(x => [x.id, x.ciro]));
        deltas = storeTotals(cur).map(x => ({ id: x.id, d: x.ciro - (pm.get(x.id) || 0) }));
        pm.forEach((v, id) => { if (!deltas.some(x => x.id === id)) deltas.push({ id, d: -v }); });
      }
    }

    if (len > 1) {
      const days = cur.dates.map((dt, i) => ({ date: parseYmd(dt), v: cur.total.ciro[i] })).filter(x => x.v > 0);
      if (days.length > 1) {
        const hi = days.reduce((a, b) => (b.v > a.v ? b : a));
        const lo = days.reduce((a, b) => (b.v < a.v ? b : a));
        L.push(`En yüksek gün ${dayName(hi.date)} ${fmtDate(hi.date).replace(/ \d{4}$/, '')} (${F.money(hi.v)}), en düşük gün ${dayName(lo.date)} ${fmtDate(lo.date).replace(/ \d{4}$/, '')} (${F.money(lo.v)}).`);
      }
      if (len >= 14) {
        const by = Array.from({ length: 7 }, () => ({ s: 0, n: 0 }));
        cur.dates.forEach((dt, i) => { const v = cur.total.ciro[i]; if (v > 0) { const g = by[parseYmd(dt).getDay()]; g.s += v; g.n++; } });
        const avgs = by.map((g, i) => ({ i, a: g.n ? g.s / g.n : 0 })).filter(x => x.a > 0).sort((a, b) => b.a - a.a);
        if (avgs.length >= 3) L.push(`Haftanın en güçlü günü ${DAY_NAMES[avgs[0].i]} (ortalama ${F.money(avgs[0].a)}), en zayıf günü ${DAY_NAMES[avgs[avgs.length - 1].i]} (${F.money(avgs[avgs.length - 1].a)}).`);
        const a1 = sum(cur.total.ciro.slice(0, 7)) / 7, a2 = sum(cur.total.ciro.slice(-7)) / 7;
        if (a1 > 0) L.push(`Dönemin son 7 gününün günlük ortalaması ilk 7 güne göre ${a2 >= a1 ? 'yüksek' : 'düşük'} (${pctTxt(a2 / a1 - 1)}), eğilim ${a2 >= a1 ? 'yukarı' : 'aşağı'}.`);
      }
    }

    const tops = storeTotals(cur);
    if (tops.length) {
      L.push(`En yüksek cirolu mağazalar: ${tops.slice(0, 3).map(x => `${storeNameOf(s, x.id)} (${F.moneyShort(x.ciro)}, ${pctTxt(x.ciro / total)})`).join(', ')}.`);
    }
    if (deltas && deltas.length) {
      const up = [...deltas].sort((a, b) => b.d - a.d).filter(x => x.d > 0).slice(0, 2);
      const dn = [...deltas].sort((a, b) => a.d - b.d).filter(x => x.d < 0).slice(0, 2);
      if (up.length) L.push(`En çok artan: ${up.map(x => `${storeNameOf(s, x.id)} (+${F.moneyShort(x.d)})`).join(', ')}.`);
      if (dn.length) L.push(`En çok düşen: ${dn.map(x => `${storeNameOf(s, x.id)} (−${F.moneyShort(Math.abs(x.d))})`).join(', ')}.`);
      if (intent === 'why' && prevTot > 0) {
        const diff = total - prevTot;
        const main = diff < 0 ? dn[0] : up[0];
        if (main) L.push(`Değişimin ana nedeni ${storeNameOf(s, main.id)}: farkın yaklaşık ${pctTxt(Math.min(1, Math.abs(main.d / diff)))} kadarını o oluşturuyor.`);
      }
    }

    const wd = cur.weather?.days;
    if (!cur.weather?.error && wd?.length && len >= 5) {
      const idx = new Map(cur.dates.map((dt, i) => [dt, i]));
      const rainy = [], dry = [];
      wd.forEach(w => { const i = idx.get(w.date); if (i === undefined) return; const v = cur.total.ciro[i]; if (v <= 0) return; (w.rain >= 1 ? rainy : dry).push(v); });
      if (rainy.length >= 2 && dry.length >= 2) {
        const ar = sum(rainy) / rainy.length, ad = sum(dry) / dry.length;
        L.push(`Hava etkisi: yağmurlu ${rainy.length} günün ortalaması ${F.money(ar)}, kuru ${dry.length} günün ortalaması ${F.money(ad)} (${ar >= ad ? 'yağmurda daha yüksek' : 'yağmurda ' + pctTxt(ar / ad - 1) + ' daha düşük'}).`);
      }
    }
    return L;
  }

  async function storesRanking(per, kind) {
    const s = getLive();
    const rep = await getReport(per.from, per.to);
    const tot = storeTotals(rep);
    if (!tot.length) return [`${per.label} için satış verisi bulunamadı.`];
    const L = [];
    if (kind === 'region') {
      const m = new Map();
      tot.forEach(x => { const r = regionNameOf(s, regionIdOf(s, x.id)); m.set(r, (m.get(r) || 0) + x.ciro); });
      const arr = [...m.entries()].sort((a, b) => b[1] - a[1]);
      L.push(`${per.label} bölge sıralaması:`);
      arr.forEach(([n, v], i) => L.push(`${i + 1}. ${n}: ${F.money(v)}`));
      return L;
    }
    const list = kind === 'worst' ? [...tot].reverse().slice(0, 5) : tot.slice(0, 5);
    L.push(kind === 'worst' ? `${per.label} en düşük cirolu mağazalar:` : `${per.label} en iyi mağazalar:`);
    list.forEach((x, i) => L.push(`${i + 1}. ${storeNameOf(s, x.id)}: ${F.money(x.ciro)} (${F.num(x.fis)} fiş)`));
    return L;
  }

  async function storePeriod(per, st) {
    const s = getLive();
    const len = per.len;
    const pt = len === 1 ? addDays(per.from, -7) : addDays(per.from, -1);
    const pf = len === 1 ? pt : addDays(pt, -(len - 1));
    const [cur, prev] = await Promise.all([getReport(per.from, per.to), getReport(pf, pt).catch(() => null)]);
    const me = cur.stores?.[st.id];
    const tot = me ? sum(me.ciro) : 0;
    if (tot <= 0) return [`${st.name} için ${per.label} döneminde satış görünmüyor.`];
    const L = [`${st.name}, ${per.label}: ciro ${F.money(tot)}, ${F.num(sum(me.fis))} fiş.`];
    const rank = storeTotals(cur).findIndex(x => x.id === st.id) + 1;
    if (rank) L.push(`Bu dönemde ${storeTotals(cur).length} mağaza içinde ${rank}. sırada.`);
    const pv = prev?.stores?.[st.id] ? sum(prev.stores[st.id].ciro) : 0;
    if (pv > 0) L.push(`${len === 1 ? 'Geçen haftanın aynı gününe' : 'Önceki döneme'} göre ${tot >= pv ? 'yukarıda' : 'aşağıda'}: ${pctTxt(tot / pv - 1)}.`);
    if (len > 1) {
      const days = cur.dates.map((dt, i) => ({ dt: parseYmd(dt), v: me.ciro[i] })).filter(x => x.v > 0);
      if (days.length > 1) {
        const hi = days.reduce((a, b) => (b.v > a.v ? b : a));
        L.push(`En iyi günü ${dayName(hi.dt)} ${fmtDate(hi.dt).replace(/ \d{4}$/, '')} (${F.money(hi.v)}); günlük ortalaması ${F.money(tot / days.length)}.`);
      }
    }
    return L;
  }

  // ------------------------------------------------------------ ürünler
  async function productsAnswer(per, term) {
    if (per.len > 90) return ['Ürün analizi en fazla 90 günlük aralık için yapılabiliyor. Daha kısa bir dönem söyler misiniz?'];
    const d = await api(`api/products?from=${ymd(per.from)}&to=${ymd(per.to)}${term ? '&q=' + encodeURIComponent(term) : ''}`, per.includesToday);
    const L = [];
    if (term) {
      if (!d.searchCount) return [`${per.label} döneminde "${term}" ile eşleşen satış bulunamadı.`];
      L.push(`${per.label}, "${term}" ile eşleşen ${F.num(d.searchCount)} ürün: ciro ${F.money(d.searchAmount)}, ${F.num(d.searchQty)} adet/kg.`);
      if (d.totalAmount > 0) L.push(`Bu, toplam ürün cirosunun ${pctTxt(d.searchAmount / d.totalAmount)} kadarı.`);
    } else {
      L.push(`${per.label}: ürün cirosu ${F.money(d.totalAmount)}, ${F.num(d.totalQty)} birim, ${F.num(d.productCount)} farklı ürün.`);
      const cats = (d.categories || []).slice(0, 4);
      if (cats.length) L.push(`Reyonlar: ${cats.map(c => `${c.name} ${F.moneyShort(c.amount)} (%${String(c.share).replace('.', ',')})`).join(', ')}.`);
    }
    const byA = (d.topByAmount || []).slice(0, 5);
    if (byA.length) {
      L.push('Ciroya göre ilk ürünler:');
      byA.forEach((p, i) => L.push(`${i + 1}. ${p.name}: ${F.money(p.amount)} (${F.num(p.qty)} adet, ${p.category})`));
    }
    const byQ = (d.topByQty || []).slice(0, 3);
    if (byQ.length && !term) L.push(`Miktara göre öne çıkanlar: ${byQ.map(p => `${p.name} (${F.num(p.qty)})`).join(', ')}.`);
    return L;
  }

  // ------------------------------------------------------------ toplu satışlar
  async function bulkAnswer(per) {
    const d = await api(`api/bulk?from=${ymd(per.from)}&to=${ymd(per.to)}&min=10000`, per.includesToday);
    if (!d.totalCount) return [`${per.label} döneminde 10.000 TL ve üzeri toplu satış yok.`];
    const L = [`${per.label}: ${F.num(d.totalCount)} toplu satış, toplam ${F.money(d.totalAmount)}${d.overallCiro > 0 ? ` (genel cironun ${pctTxt(d.totalAmount / d.overallCiro)} kadarı)` : ''}, ortalama ${F.money(d.totalAmount / d.totalCount)}.`];
    const st = (d.stores || []).slice(0, 3);
    if (st.length) L.push(`En çok toplu satış yapan mağazalar: ${st.map(x => `${x.name} (${x.count} fiş, ${F.moneyShort(x.amount)})`).join(', ')}.`);
    const big = [...(d.sales || [])].sort((a, b) => b.amount - a.amount)[0];
    if (big) {
      const when = new Date(big.at);
      L.push(`En büyük satış: ${big.store}, ${F.money(big.amount)} (${fmtDate(when)} ${F.hhmm(when)}${big.kasa ? `, ${big.kasa}. kasa` : ''}${big.cashier ? `, kasiyer ${big.cashier}` : ''}${big.customer ? `, müşteri ${big.customer}` : ''}, ${big.methodName || 'ödeme belirsiz'}).`);
    }
    const pay = (d.payments || []).slice(0, 2);
    if (pay.length) L.push(`Ödeme tipi: ${pay.map(p => `${p.name} ${F.moneyShort(p.amount)}`).join(', ')}.`);
    const reg = (d.regions || []).filter(r => r.count > 0).slice(0, 2);
    if (reg.length) L.push(`Bölgeler: ${reg.map(r => `${r.name} (${r.count} fiş, ${F.moneyShort(r.amount)})`).join(', ')}.`);
    return L;
  }

  // ------------------------------------------------------------ ödeme (dönemsel)
  async function paymentsAnswer(per) {
    const d = await api(`api/history?from=${ymd(per.from)}&to=${ymd(per.to)}`, per.includesToday);
    const pays = d.payments || [];
    if (!pays.length) return [`${per.label} için ödeme verisi bulunamadı.`];
    const total = sum(pays.map(p => p.amount)) || 1;
    const L = [`${per.label} ödeme dağılımı:`];
    [...pays].sort((a, b) => b.amount - a.amount).slice(0, 5).forEach(p => {
      L.push(`• ${p.name}: ${F.money(p.amount)} (${pctTxt(p.amount / total)})`);
      const it = [...(p.items || [])].sort((a, b) => b.amount - a.amount)[0];
      if (it && p.items.length > 1) L.push(`   en çok kullanılan: ${it.name} (${F.moneyShort(it.amount)})`);
    });
    return L;
  }

  // ------------------------------------------------------------ saatlik yoğunluk
  async function hoursAnswer(per, st) {
    const s = getLive();
    let slots, stores, label;
    if (!per || per.isToday) {
      if (!s) return ['Veriler henüz hazır değil.'];
      slots = s.slots; stores = s.stores; label = 'Bugün';
    } else {
      const d = await api(`api/history?from=${ymd(per.from)}&to=${ymd(per.to)}`, per.includesToday);
      slots = d.slots; stores = d.stores; label = per.label;
    }
    const L = [];
    let hours;
    if (st) {
      const me = (stores || []).find(x => x.id === st.id);
      hours = (me?.hourly || []).map((v, h) => ({ h, v }));
      label = `${st.name}, ${label.toLowerCase()}`;
    } else {
      hours = Array.from({ length: 24 }, (_, h) => ({
        h, v: sum([0, 1, 2, 3].map(k => sum(slots.amount[h * 4 + k] || [])))
      }));
    }
    hours = hours.filter(x => x.v > 0);
    if (!hours.length) return [`${label} için saatlik veri bulunamadı.`];
    const top = [...hours].sort((a, b) => b.v - a.v).slice(0, 3);
    const tot = sum(hours.map(x => x.v));
    L.push(`${label}: en yoğun saatler ${top.map(x => `${String(x.h).padStart(2, '0')}:00–${String(x.h + 1).padStart(2, '0')}:00 (${F.moneyShort(x.v)}, ${pctTxt(x.v / tot)})`).join(', ')}.`);
    const quiet = [...hours].filter(x => x.h >= 9 && x.h <= 21).sort((a, b) => a.v - b.v)[0];
    if (quiet) L.push(`Mesai içindeki en sakin saat ${String(quiet.h).padStart(2, '0')}:00 (${F.moneyShort(quiet.v)}).`);
    const morning = sum(hours.filter(x => x.h < 12).map(x => x.v)), eve = sum(hours.filter(x => x.h >= 17).map(x => x.v));
    L.push(`Ciroda öğlene kadar pay ${pctTxt(morning / tot)}, 17:00 sonrası pay ${pctTxt(eve / tot)}.`);
    return L;
  }

  // ------------------------------------------------------------ kasalar
  function registersAnswer() {
    const s = getLive();
    if (!s) return ['Veriler henüz hazır değil.'];
    const regs = s.registers || [];
    const k = s.kpi;
    const L = [`${k.activeRegisters} / ${k.totalRegisters} kasa son 30 dakikada hareketli.`];
    const t = now();
    const aged = regs.map(r => ({ r, age: r.lastSaleAt ? (t - F.parse(r.lastSaleAt)) / 60000 : Infinity }));
    const hour = t.getHours();
    const stale = (hour >= 9 && hour < 23) ? aged.filter(x => x.age >= 45 && x.r.count > 0).sort((a, b) => b.age - a.age) : [];
    if (stale.length) {
      L.push(`${stale.length} kasa 45 dakikadan uzun süredir fiş kesmedi, en uzunları:`);
      stale.slice(0, 4).forEach(x => L.push(`• ${x.r.store}, ${x.r.kasa}. kasa: ${Math.round(x.age)} dakika`));
    } else L.push('Satış yapmış kasaların hepsi aktif görünüyor.');
    const never = regs.filter(r => !r.count).length;
    if (never) L.push(`${never} kasada bugün hiç fiş yok.`);
    const ver = new Map();
    regs.forEach(r => { if (r.version) ver.set(r.version, (ver.get(r.version) || 0) + 1); });
    if (ver.size > 1) {
      const arr = [...ver.entries()].sort((a, b) => b[1] - a[1]);
      L.push(`Yazılım sürümleri: ${arr.slice(0, 3).map(([v, n]) => `${v} (${n} kasa)`).join(', ')}. Çoğunluk ${arr[0][0]}; farklı sürümdeki ${regs.length - arr[0][1]} kasa güncellenmeyi bekliyor olabilir.`);
    } else if (ver.size === 1) L.push(`Tüm kasalar aynı sürümde (${[...ver.keys()][0]}).`);
    const topR = [...regs].sort((a, b) => b.amount - a.amount).slice(0, 3);
    if (topR.length && topR[0].amount > 0) L.push(`En yüksek cirolu kasalar: ${topR.map(r => `${r.store} ${r.kasa}. kasa (${F.moneyShort(r.amount)})`).join(', ')}.`);
    return L;
  }

  // ------------------------------------------------------------ canlı akış
  function flowAnswer() {
    const feed = (getFeed() || []).slice(0, 40);
    if (!feed.length) return ['Akışta henüz fiş görünmüyor.'];
    const L = [`Akıştaki son ${feed.length} fişin toplamı ${F.money(sum(feed.map(x => x.amount)))}, ortalama ${F.money(sum(feed.map(x => x.amount)) / feed.length)}.`];
    L.push('En son fişler:');
    feed.slice(0, 4).forEach(x => L.push(`• ${F.hhmm(F.parse(x.at))} ${x.store}${x.kasa ? ', ' + x.kasa + '. kasa' : ''}: ${F.money(x.amount)} (${x.methodName || x.method || '—'})`));
    const big = feed.reduce((a, b) => (b.amount > a.amount ? b : a));
    L.push(`Bu akıştaki en büyük fiş: ${big.store}, ${F.money(big.amount)}.`);
    const m = new Map();
    feed.forEach(x => { const n = x.methodName || x.method || '—'; m.set(n, (m.get(n) || 0) + 1); });
    const arr = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    L.push(`Ödeme tipleri: ${arr.map(([n, c]) => `${n} (${c} fiş)`).join(', ')}.`);
    return L;
  }

  // ------------------------------------------------------------ sayfa & yardım
  function pageAnswer() {
    const page = getPage();
    const L = [PAGE_HELP[page] || 'Bu sayfa canlı ciro verilerini gösterir.'];
    const r = getRange();
    L.push(r ? `Şu an ${r.from === r.to ? r.from : r.from + ' – ' + r.to} tarih aralığı görüntüleniyor.` : 'Şu an canlı (bugün) veri görüntüleniyor.');
    L.push('Bu sayfayla ilgili ayrıntıyı bana sorabilirsiniz; ör. "geçen hafta ürünler", "dünkü toplu satışlar", "bu ay neden düştü".');
    return L;
  }

  function helpAnswer() {
    return [
      'Her sayfanın verisini okuyabilir, tarih aralığı verirseniz o döneme göre cevaplarım. Örnekler:',
      '• "Geçen hafta ciro nasıldı, neden düştü?" (rapor, karşılaştırma, hava etkisi)',
      '• "Dün en çok ne sattık?", "Bu ay süt ürünleri ne kadar?" (ürün ve reyon)',
      '• "Geçen ay toplu satışlar" (en büyük fiş, mağaza, ödeme)',
      '• "En yoğun saat hangisi?", "Özlüce geçen hafta nasıl?" (saat ve mağaza)',
      '• "Kasa durumu", "son fişler", "bu sayfa ne gösteriyor?"',
      '• Tarih verebilirsiniz: "15 Kasım", "1-30 Kasım", "son 14 gün", "bu hafta".'
    ];
  }

  // ------------------------------------------------------------ yönlendirme
  /** Soru bu katmanın alanındaysa Promise|{lines,kind} döner, değilse null. */
  function route(t, orig) {
    const s = getLive();
    let per = parsePeriod(t);
    let topic = detectTopic(t);
    const follow = /^(peki|ya|aynı|bir de)\b/.test(t);

    if (topic === 'help') return { lines: helpAnswer(), kind: 'info' };
    if (topic === 'page') return { lines: pageAnswer(), kind: 'info' };

    const store = s ? findStore(s, t) : null;
    if (!topic && store && per) topic = 'storeperiod';
    const recent = last && Date.now() - last.at < 3 * 60000 && t.split(/\s+/).length <= 4;
    if (!topic && per && recent) topic = last.topic;                         // "peki dün?"
    if (topic === 'storeperiod' && !store) topic = 'report';
    if (topic && !per && follow && recent && last?.per) per = last.per;
    if (per?.error) return { lines: [per.error], kind: 'info' };

    // Canlı (bugün) sorular için mevcut hızlı cevaplar yeterliyse eski işleyicilere bırak
    const range = getRange();
    if (!per && range && ['why', 'best', 'worst', 'payments', 'hours'].includes(topic)) per = mkPeriod(parseYmd(range.from), parseYmd(range.to));
    const liveOnly = !per || per.isToday;
    const defPer = () => per || (range ? mkPeriod(parseYmd(range.from), parseYmd(range.to)) : mkPeriod(startOfDay(now()), startOfDay(now())));

    const run = (name, fn) => {
      last = { topic: name, per: per || last?.per || null, at: Date.now() };
      return Promise.resolve().then(fn).then(lines => ({ lines, kind: 'info' }))
        .catch(e => ({ lines: [`Bu veriyi alamadım: ${e?.message || 'bağlantı hatası'}.`], kind: 'alert' }));
    };

    switch (topic) {
      case 'flow': return { lines: flowAnswer(), kind: 'info' };
      case 'registers': return { lines: registersAnswer(), kind: 'info' };
      case 'hours': { const p = per; return run('hours', () => hoursAnswer(p, store)); }
      case 'products': { const p = defPer(); return run('products', () => productsAnswer(p, extractTerm(t))); }
      case 'bulk': { const p = defPer(); return run('bulk', () => bulkAnswer(p)); }
      case 'payments': if (!liveOnly) return run('payments', () => paymentsAnswer(per)); return null;
      case 'storeperiod': return run('storeperiod', () => storePeriod(per, store));
      case 'why': if (!liveOnly) return run('why', () => reportAnalysis(per, 'why')); return null;
      case 'best': case 'worst':
        if (!liveOnly) { const kind = /bölge/.test(t) ? 'region' : topic; return run(topic, () => storesRanking(per, kind)); }
        return null;
      case 'report': {
        if (store && per) return run('storeperiod', () => storePeriod(per, store));
        const p = per || (range ? defPer() : (/rapor|günlük|haftalık|aylık|trend|karşılaştır|kıyasla|hava|en iyi gün|en kötü gün/.test(t) ? mkPeriod(addDays(startOfDay(now()), -6), startOfDay(now())) : null));
        if (!p || p.isToday) return null;
        return run('report', () => reportAnalysis(p, 'report'));
      }
      default:
        if (store && per && !per.isToday) return run('storeperiod', () => storePeriod(per, store));
        if (per && !per.isToday) return run('report', () => reportAnalysis(per, 'report'));
        return null;
    }
  }

  return { route, parsePeriod, helpAnswer };
}
