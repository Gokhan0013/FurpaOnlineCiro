// Ürünler & Reyon (En Çok Satan Ürünler + Mikro Reyon/Ana Grup Dağılımı)
import * as F from './fmt.js?v=7';

export function renderProductsView(box, state, handlers) {
  const { data, sortBy, category, query } = state;
  const cats = data.categories || [];
  const rawList = sortBy === 'qty' ? (data.topByQty || []) : (data.topByAmount || []);
  const q = (query || '').trim().toLowerCase();

  const filtered = rawList.filter(it => {
    if (category !== 'all' && it.category !== category) return false;
    if (q && !(`${it.name} ${it.code} ${it.category}`.toLowerCase().includes(q))) return false;
    return true;
  });

  const topCat = cats[0];
  const topProd = (data.topByAmount || [])[0];
  const maxCatAmt = Math.max(1, ...cats.map(c => c.amount || 0));

  const catRows = cats.map((c, idx) => {
    const pct = Math.max(2, Math.round((c.amount / maxCatAmt) * 100));
    const on = category === c.name ? ' on' : '';
    return `<button type="button" class="pr-cat-row${on}" data-cat="${F.esc(c.name)}">
      <div class="pr-cat-top">
        <span class="pr-cat-name"><i class="pr-cat-dot" style="background:hsl(${(idx * 47 + 195) % 360} 82% 60%)"></i>${F.esc(c.name)}</span>
        <span class="pr-cat-val"><b>${F.moneyShort(c.amount)}</b> <small>%${c.share.toFixed(1).replace('.', ',')}</small></span>
      </div>
      <div class="pr-cat-track"><i style="width:${pct}%;background:hsl(${(idx * 47 + 195) % 360} 82% 58%)"></i></div>
    </button>`;
  }).join('');

  const rowsHtml = filtered.length
    ? filtered.map((p, idx) => `<tr>
        <td class="num">${idx + 1}</td>
        <td>
          <div class="pr-prod-name">${F.esc(p.name)}</div>
          <div class="pr-prod-code">${F.esc(p.code || '—')}</div>
        </td>
        <td><span class="pr-badge">${F.esc(p.category)}</span></td>
        <td class="num">${F.num(p.qty)}</td>
        <td class="num">${F.num(p.fisCount)}</td>
        <td class="num"><b>${F.money(p.amount)}</b></td>
      </tr>`).join('')
    : `<tr><td colspan="6" class="pr-none">Seçili filtreye uygun ürün bulunamadı.</td></tr>`;

  box.innerHTML = `
    <div class="pr-kpis">
      <div class="card pr-kpi"><span>Toplam Ürün Cirosu</span><strong>${F.money(data.totalAmount || 0)}</strong><small>${F.num(data.productCount || 0)} farklı ürün</small></div>
      <div class="card pr-kpi"><span>Toplam Miktar</span><strong>${F.num(data.totalQty || 0)}</strong><small>satılan birim / kg</small></div>
      <div class="card pr-kpi"><span>Lider Reyon</span><strong>${F.esc(topCat ? topCat.name : '—')}</strong><small>${topCat ? `${F.moneyShort(topCat.amount)} · %${topCat.share.toFixed(1).replace('.', ',')}` : 'veri yok'}</small></div>
      <div class="card pr-kpi"><span>Lider Ürün</span><strong>${F.esc(topProd ? topProd.name : '—')}</strong><small>${topProd ? `${F.money(topProd.amount)} · ${F.num(topProd.qty)} adet` : 'veri yok'}</small></div>
    </div>

    <div class="pr-grid">
      <div class="card panel pr-cat-card">
        <div class="panel-head">
          <h2>Reyon / Kategori Dağılımı <small>${category === 'all' ? 'tüm reyonlar' : F.esc(category)}</small></h2>
          ${category !== 'all' ? '<button type="button" class="btn-light pr-clear" id="prClearCat">Tümü</button>' : ''}
        </div>
        <div class="pr-cats">${catRows || '<div class="pr-none">Kategori verisi yok.</div>'}</div>
      </div>

      <div class="card panel pr-list-card">
        <div class="panel-head">
          <h2>En Çok Satan Ürünler <small>ilk 30</small></h2>
          <div class="pr-tools">
            <input type="search" class="pr-search" id="prSearch" placeholder="Ürün veya kod ara…" value="${F.esc(query || '')}" />
            <div class="seg" id="prSort">
              <button type="button" data-s="amount" class="${sortBy === 'amount' ? 'on' : ''}">Ciro</button>
              <button type="button" data-s="qty" class="${sortBy === 'qty' ? 'on' : ''}">Miktar</button>
            </div>
          </div>
        </div>
        <div class="pr-table-wrap">
          <table class="pr-table">
            <thead>
              <tr>
                <th class="num">#</th>
                <th>Ürün</th>
                <th>Reyon</th>
                <th class="num">Miktar</th>
                <th class="num">Fiş</th>
                <th class="num">Ciro</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    </div>`;

  box.querySelectorAll('.pr-cat-row').forEach(btn => {
    btn.onclick = () => {
      const cat = btn.dataset.cat;
      handlers.onCategoryChange(category === cat ? 'all' : cat);
    };
  });
  const clr = box.querySelector('#prClearCat');
  if (clr) clr.onclick = () => handlers.onCategoryChange('all');
  box.querySelectorAll('#prSort button').forEach(b => {
    b.onclick = () => handlers.onSortChange(b.dataset.s);
  });
  const inp = box.querySelector('#prSearch');
  if (inp) {
    inp.oninput = () => handlers.onQueryChange(inp.value, inp.selectionStart ?? inp.value.length);
  }
}
