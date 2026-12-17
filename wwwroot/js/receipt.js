// FURPA Online — Şube ve Fiş Seçimi ile Fiş Detayı Görüntüleme
import * as F from './fmt.js?v=7';
import { PAY_COLORS } from './charts.js?v=37';

function dmyTime(iso) {
  const d = F.parse(iso);
  if (!d) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${dd}.${mm}.${d.getFullYear()} ${hh}:${mi}:${ss}`;
}

function hhmm(iso) {
  const d = F.parse(iso);
  if (!d) return '—';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function qtyFmt(q, unit) {
  const n = Number(q) || 0;
  const u = (unit || '').toUpperCase();
  if (u === 'KG' || u === 'GR' || u === 'LT' || !Number.isInteger(n))
    return `${n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} ${F.esc(u || 'ADET')}`;
  return `${n.toLocaleString('tr-TR')} ${F.esc(u || 'ADET')}`;
}

function renderDetailCard(d, loading, error) {
  const closeBtn = `<button type="button" class="icon-btn rc-close" id="rcCloseDetail" title="Fiş detayını kapat" aria-label="Kapat">✕</button>`;
  if (loading) {
    return `<div class="card panel rc-detail-card">
      <div class="rc-detail-head"><b>Fiş Detayı</b>${closeBtn}</div>
      <div class="bk-loading"><span class="range-spin" style="display:inline-block"></span> Fiş kalemleri ve ödeme detayları okunuyor…</div>
    </div>`;
  }
  if (error) {
    return `<div class="card panel rc-detail-card">
      <div class="rc-detail-head"><b>Fiş Detayı</b>${closeBtn}</div>
      <small style="color:var(--down)">Fiş detayı alınamadı: ${F.esc(error)}</small>
    </div>`;
  }
  if (!d) return '';

  const totalDisc = (d.discount || 0) + (d.itemDiscount || 0);
  const metaRows = [
    ['Şube / Kasa', `${F.esc(d.store)} (${F.esc(d.market)}) · Kasa ${F.esc(d.kasa || '—')}`],
    ['Bölge', F.esc(d.regionName || '—')],
    ['Fiş Numarası', F.esc(d.receiptNo || '#' + d.id)],
    d.invoiceNo ? ['Fatura / E-Belge', `<b>${F.esc(d.invoiceNo)}</b>${d.docType ? ` (${F.esc(d.docType)})` : ''}`] : null,
    d.inquiryLink ? ['Fiş / E-Belge Linki', /^https?:\/\//i.test(d.inquiryLink) ? `<a href="${F.esc(d.inquiryLink)}" target="_blank" rel="noopener noreferrer" class="rc-link">Fiş Linkini Aç ↗</a>` : F.esc(d.inquiryLink)] : null,
    ['Satış Zamanı', dmyTime(d.at)],
    ['Kasiyer', F.esc(d.cashier || '—')],
    d.customer ? ['Müşteri / VKN', `<b>${F.esc(d.customer)}</b>`] : null,
    totalDisc > 0.01 ? ['Brüt / İndirim', `${F.money2(d.originalAmount)} · <span class="down">−${F.money2(totalDisc)} indirim</span>`] : null
  ].filter(Boolean);

  const payCards = (d.payments || []).map(p => {
    const col = PAY_COLORS[p.groupKey] || '#888';
    const extras = [
      p.acquirer ? `POS/Banka: <b>${F.esc(p.acquirer)}</b>` : '',
      p.cardNo ? `Kart: <b>${F.esc(p.cardNo)}</b>` : '',
      p.authCode ? `Onay: <b>${F.esc(p.authCode)}</b>` : '',
      p.batchNo ? `Yığın: ${F.esc(p.batchNo)}` : '',
      p.checkNo ? `Çek/Ref: <b>${F.esc(p.checkNo)}</b>` : ''
    ].filter(Boolean).join(' · ');
    return `<div class="bk-pay-card" style="border-left:3px solid ${col}">
      <div class="bk-pay-top">
        <span><i style="background:${col}"></i><b>${F.esc(p.methodName)}</b> <small>(${F.esc(p.groupName)})</small></span>
        <strong>${F.money2(p.amount)}</strong>
      </div>
      ${extras ? `<div class="bk-pay-sub">${extras}</div>` : ''}
    </div>`;
  }).join('') || '<small class="mut">Bu fişe ait ödeme satırı bulunamadı.</small>';

  const itemRows = (d.items || []).map((it, i) => `<tr>
    <td class="num">${i + 1}</td>
    <td><span class="bk-code">${F.esc(it.code || '—')}</span>${it.barcode ? `<small class="bk-bar">${F.esc(it.barcode)}</small>` : ''}</td>
    <td><b>${F.esc(it.name)}</b></td>
    <td class="num">${qtyFmt(it.qty, it.unit)}</td>
    <td class="num">${F.money2(it.unitPrice)}</td>
    <td class="num">${it.discount > 0.005 ? `<span class="down">−${F.money2(it.discount)}</span>` : '—'}</td>
    <td class="num">%${it.vat}</td>
    <td class="num"><b>${F.money2(it.total)}</b></td>
  </tr>`).join('');

  return `<div class="card panel rc-detail-card">
    <div class="rc-detail-head">
      <b>🧾 Fiş Detayı — ${F.esc(d.store)} · Fiş ${F.esc(d.receiptNo || '#' + d.id)}</b>
      ${closeBtn}
    </div>
    <div class="sd-wrap bk-detail" style="--c:var(--acc)">
      <div class="bk-detail-grid">
        <div class="bk-side">
          <div class="bk-sec-title">🧾 Fiş &amp; Belge Bilgileri</div>
          <dl class="bk-meta">${metaRows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
          <div class="bk-sec-title" style="margin-top:14px">💳 Ödeme Detayı <span>${(d.payments || []).length} işlem</span></div>
          <div class="bk-pays">${payCards}</div>
          <div class="bk-net"><span>Fiş Genel Toplamı</span><strong>${F.money2(d.amount)}</strong></div>
        </div>
        <div class="bk-items">
          <div class="bk-sec-title">🛒 Fiş Kalemleri (Ürün Detayı) <span>${(d.items || []).length} kalem</span></div>
          <div class="table-wrap">
            <table class="tbl bk-tbl">
              <thead>
                <tr>
                  <th class="num">#</th>
                  <th>Kod / Barkod</th>
                  <th>Ürün Adı</th>
                  <th class="num">Miktar</th>
                  <th class="num">Birim Fiyat</th>
                  <th class="num">İndirim</th>
                  <th class="num">KDV</th>
                  <th class="num">Tutar</th>
                </tr>
              </thead>
              <tbody>${itemRows || '<tr><td colspan="8" style="text-align:center;color:var(--mut)">Bu fişte ürün satırı bulunamadı.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

export function renderReceiptView(box, state, stores, today, handlers) {
  const sortedStores = [...(stores || [])].sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  const q = (state.query || '').trim().toLocaleLowerCase('tr-TR');
  const payFilter = state.pay || 'all';
  const allReceipts = state.receipts || [];

  // Ödeme tipi seçeneklerini sunucudan gelen tam gün özetinden (paySummary) al
  const payList = (state.paySummary && state.paySummary.length)
    ? state.paySummary.map(x => [x.name, x.count])
    : (() => {
        const m = new Map();
        allReceipts.forEach(r => {
          const names = (r.payNames && r.payNames.length) ? r.payNames : (r.payName && r.payName !== '—' ? [r.payName] : []);
          names.forEach(n => m.set(n, (m.get(n) || 0) + 1));
        });
        return [...m.entries()].sort((a, b) => b[1] - a[1]);
      })();
  const totalPayCount = payList.reduce((a, [, c]) => a + c, 0) || allReceipts.length;

  const isAll = state.market === 'all';
  const filtered = allReceipts.filter(r => {
    if (payFilter !== 'all') {
      const names = (r.payNames && r.payNames.length) ? r.payNames : [r.payName];
      if (!names.includes(payFilter)) return false;
    }
    if (!q) return true;
    return String(r.receiptNo || '').toLocaleLowerCase('tr-TR').includes(q)
      || String(r.store || '').toLocaleLowerCase('tr-TR').includes(q)
      || String(r.invoiceNo || '').toLocaleLowerCase('tr-TR').includes(q)
      || String(r.kasa || '').toLocaleLowerCase('tr-TR').includes(q)
      || String(r.cari || '').toLocaleLowerCase('tr-TR').includes(q)
      || String(r.cekNo || '').toLocaleLowerCase('tr-TR').includes(q)
      || String(r.cashier || '').toLocaleLowerCase('tr-TR').includes(q)
      || String(r.payName || '').toLocaleLowerCase('tr-TR').includes(q)
      || String(r.amount || '').includes(q);
  });

  const storeOpts = `<option value="">— Şube seçin —</option>`
    + `<option value="all"${isAll ? ' selected' : ''}>Tüm Şubeler</option>`
    + sortedStores.map(s =>
      `<option value="${F.esc(s.id)}"${state.market === s.id ? ' selected' : ''}>${F.esc(s.name)} (${F.esc(s.id)})</option>`
    ).join('');

  const payOpts = `<option value="all"${payFilter === 'all' ? ' selected' : ''}>Tüm Ödeme Tipleri (${totalPayCount})</option>`
    + payList.map(([name, cnt]) =>
      `<option value="${F.esc(name)}"${payFilter === name ? ' selected' : ''}>${F.esc(name)} (${cnt})</option>`
    ).join('');

  const receiptOpts = !state.market
    ? '<option value="">Önce şube seçin…</option>'
    : state.loadingList
      ? '<option value="">Fişler yükleniyor…</option>'
      : filtered.length === 0
        ? '<option value="">Eşleşen fiş bulunamadı</option>'
        : `<option value="">— Fiş seçin (${filtered.length} fiş) —</option>` + filtered.map(r => {
            const st = isAll && r.store ? ` · ${r.store}` : '';
            const kasa = r.kasa ? ` · Kasa ${r.kasa}` : '';
            const pay = r.payName && r.payName !== '—' ? ` · ${r.payName}` : '';
            const ref = r.isRefund ? ' [İADE]' : '';
            return `<option value="${F.esc(r.uuid)}"${state.uuid === r.uuid ? ' selected' : ''}>${hhmm(r.at)}${F.esc(st)} · Fiş ${F.esc(r.receiptNo)}${F.esc(kasa)}${F.esc(pay)} · ${F.money2(r.amount)}${ref}</option>`;
          }).join('');

  const barHtml = `<div class="card panel rc-bar-card">
    <div class="panel-head">
      <h2>Fiş Göster <small>şube, ödeme tipi ve fiş seçerek tüm ürün &amp; ödeme detayını görüntüleyin</small></h2>
      ${state.market ? `<button type="button" class="btn-light rc-ref" id="rcRefresh" title="Fiş listesini yenile">↻ Yenile</button>` : ''}
    </div>
    <div class="rc-controls">
      <label class="rc-field">
        <span>Şube Seçimi</span>
        <select id="rcStore">${storeOpts}</select>
      </label>
      <label class="rc-field">
        <span>Tarih</span>
        <input type="date" id="rcDate" value="${F.esc(state.date || today)}" max="${F.esc(today)}" />
      </label>
      <label class="rc-field">
        <span>Ödeme Tipi</span>
        <select id="rcPay"${!state.market || state.loadingList ? ' disabled' : ''}>${payOpts}</select>
      </label>
      <label class="rc-field">
        <span>Fiş Seçimi</span>
        <select id="rcReceipt"${!state.market || state.loadingList ? ' disabled' : ''}>${receiptOpts}</select>
      </label>
      <label class="rc-field">
        <span>Hızlı Filtre</span>
        <input type="search" id="rcSearch" value="${F.esc(state.query || '')}" placeholder="Fiş no, kasa, tutar…"${!state.market ? ' disabled' : ''} />
      </label>
    </div>
    ${state.listError ? `<div class="rc-err">${F.esc(state.listError)}</div>` : ''}
  </div>`;

  const detailHtml = state.uuid
    ? renderDetailCard(state.detail, state.loadingDetail, state.detailError)
    : '';

  let listHtml = '';
  if (state.market && !state.loadingList && !state.listError) {
    if (filtered.length === 0) {
      listHtml = `<div class="card panel rp-empty">
        <h3>Seçili şubede fiş bulunamadı</h3>
        <p>${F.esc(state.date || today)} tarihinde eşleşen satış fişi yok. Farklı bir tarih veya şube seçebilirsiniz.</p>
      </div>`;
    } else {
      const rows = filtered.slice(0, 200).map(r => {
        const col = PAY_COLORS[r.payGroup] || '#888';
        const link = r.inquiryLink && /^https?:\/\//i.test(r.inquiryLink)
          ? ` <a href="${F.esc(r.inquiryLink)}" target="_blank" rel="noopener noreferrer" class="rc-link" onclick="event.stopPropagation()" title="Fiş Linkini Aç">↗</a>`
          : '';
        return `<tr class="rc-row${state.uuid === r.uuid ? ' on' : ''}" data-uuid="${F.esc(r.uuid)}">
        <td class="num">${hhmm(r.at)}</td>
        ${isAll ? `<td>${F.esc(r.store || r.market || '—')}</td>` : ''}
        <td><b>${F.esc(r.receiptNo)}</b>${r.invoiceNo ? ` <small class="mut">(${F.esc(r.invoiceNo)})</small>` : ''}${r.isRefund ? ' <span class="rc-refund">İADE</span>' : ''}${link}</td>
        <td>${r.kasa ? `Kasa ${F.esc(r.kasa)}` : '—'}</td>
        <td><span class="rc-pay-pill"><i style="background:${col}"></i>${F.esc(r.payName || '—')}</span></td>
        <td>${F.esc(r.cari || '—')}</td>
        <td>${F.esc(r.cashier || '—')}</td>
        <td class="num"><b>${F.money2(r.amount)}</b></td>
      </tr>`;
      }).join('');
      listHtml = `<div class="card panel">
        <div class="panel-head">
          <h2>${isAll ? 'Tüm Şube Fişleri' : 'Şube Fişleri'} <small>${filtered.length} fiş listeleniyor${filtered.length > 200 ? ' (ilk 200)' : ''} · satıra tıklayarak da seçebilirsiniz</small></h2>
        </div>
        <div class="table-wrap rc-list-wrap">
          <table class="tbl rc-tbl">
            <thead>
              <tr>
                <th class="num">Saat</th>
                ${isAll ? '<th>Şube</th>' : ''}
                <th>Fiş / Belge No</th>
                <th>Kasa</th>
                <th>Ödeme Yöntemi</th>
                <th>Cari</th>
                <th>Kasiyer</th>
                <th class="num">Tutar</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
    }
  } else if (state.market && state.loadingList) {
    listHtml = `<div class="card panel rp-empty">
      <span class="range-spin" style="display:inline-block"></span>
      <h3>Fişler yükleniyor…</h3>
    </div>`;
  }

  box.innerHTML = `${barHtml}${detailHtml}${listHtml}`;

  box.querySelector('#rcStore')?.addEventListener('change', e => handlers.onMarketChange(e.target.value));
  box.querySelector('#rcDate')?.addEventListener('change', e => {
    if (e.target.value) handlers.onDateChange(e.target.value);
  });
  box.querySelector('#rcPay')?.addEventListener('change', e => handlers.onPayChange(e.target.value));
  box.querySelector('#rcReceipt')?.addEventListener('change', e => handlers.onReceiptChange(e.target.value));
  box.querySelector('#rcRefresh')?.addEventListener('click', () => handlers.onRefresh());
  box.querySelector('#rcCloseDetail')?.addEventListener('click', () => handlers.onCloseDetail());

  const sInp = box.querySelector('#rcSearch');
  if (sInp) {
    sInp.addEventListener('input', () => {
      handlers.onQueryChange(sInp.value, sInp.selectionStart);
    });
  }

  box.querySelector('.rc-tbl tbody')?.addEventListener('click', e => {
    const tr = e.target.closest('tr.rc-row');
    if (!tr) return;
    handlers.onReceiptChange(tr.dataset.uuid);
    box.querySelector('.rc-detail-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}
