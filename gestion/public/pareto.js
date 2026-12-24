'use strict';
// Pareto de clientes: quiénes hacen el 80% de las ventas. Se carga ANTES de app.js; usa sus ayudantes ($, $$, esc, mxn) al pintar.
// venta = la misma del P&L: sin IVA, Ensenada solo su 60%, sin casetas cobradas aparte.
const CORTE_PARETO = 80;

// Ordena de más a menos venta y agrega lugar, porcentaje y acumulado. El cliente con el que se cruza el 80% entra en el grupo principal.
function paretoClientes(clientes) {
  const nombre = (a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es', { sensitivity: 'base' });
  const conVenta = clientes.filter(c => c.venta > 0.005).sort((a, b) => b.venta - a.venta || nombre(a, b));
  const total = conVenta.reduce((s, c) => s + c.venta, 0);
  let suma = 0;
  const lista = conVenta.map((c, i) => {
    const principal = suma / total * 100 < CORTE_PARETO - 1e-9;
    suma += c.venta;
    return { ...c, lugar: i + 1, pct: c.venta / total * 100, acumulado: suma / total * 100, principal };
  });
  return { total, principales: lista.filter(c => c.principal), resto: lista.filter(c => !c.principal), sinVenta: clientes.filter(c => !(c.venta > 0.005)).sort(nombre) };
}
const pct = n => `${n > 0 && n < 0.1 ? '<0.1' : n.toFixed(1).replace(/\.0$/, '')}%`;

// Barras (parte de cada cliente) y línea (acumulado) comparten un solo eje: porcentaje de la venta total.
function svgPareto(lista, W) {
  const L = 38, R = 10, T = 18, pw = W - L - R, n = lista.length, bw = pw / n;
  const conNombres = bw >= 20, B = conNombres ? 88 : 24, ph = 230, H = T + ph + B;
  const barra = Math.min(bw * 0.76, 48), cada = Math.ceil(n / Math.max(4, Math.floor(pw / 30)));
  const yv = v => T + ph - v / 100 * ph, xc = i => L + (i + 0.5) * bw;
  const corto = s => (s.length > 15 ? `${s.slice(0, 14).trim()}…` : s);
  let g = '';
  for (const v of [0, 20, 40, 60, 80, 100]) g += `<line x1="${L}" x2="${W - R}" y1="${yv(v)}" y2="${yv(v)}" class="${v === CORTE_PARETO ? 'pa-corte' : 'gr-grid'}"/><text x="${L - 6}" y="${yv(v) + 3}" text-anchor="end">${v}%</text>`;
  lista.forEach((c, i) => {
    const x = xc(i), y = yv(c.pct);
    g += `<rect class="${c.principal ? 'pa-a' : 'pa-b'}" x="${(x - barra / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barra.toFixed(1)}" height="${(T + ph - y).toFixed(1)}" rx="${Math.min(2, barra / 4).toFixed(1)}"/>`;
    if (conNombres) g += `<text transform="translate(${(x + 4).toFixed(1)} ${T + ph + 12}) rotate(-50)" text-anchor="end">${esc(corto(`${c.lugar}. ${c.nombre}`))}</text>`;
    else if (i % cada === 0) g += `<text x="${x.toFixed(1)}" y="${T + ph + 15}" text-anchor="middle">${c.lugar}</text>`;
  });
  g += `<polyline class="gu-line" points="${lista.map((c, i) => `${xc(i).toFixed(1)},${yv(c.acumulado).toFixed(1)}`).join(' ')}"/>`;
  if (bw >= 12) g += lista.map((c, i) => `<circle class="gu-dot" cx="${xc(i).toFixed(1)}" cy="${yv(c.acumulado).toFixed(1)}" r="3"/>`).join('');
  g += lista.map((c, i) => `<rect class="pa-toque" data-pa="${i}" x="${(L + i * bw).toFixed(1)}" y="${T}" width="${bw.toFixed(1)}" height="${ph + B}"/>`).join('');
  return `<svg class="grafico" viewBox="0 0 ${W} ${H}" role="img" aria-label="Pareto de ventas por cliente">${g}</svg>`;
}

function pintarPareto(selector, p) {
  const cont = $(selector), lista = [...p.principales, ...p.resto];
  if (!lista.length) { cont.innerHTML = '<div class="card"><h3 style="margin:0 0 6px">Pareto de ventas</h3><p class="muted">Aún no hay ventas en esta vista.</p></div>'; return; }
  const n = p.principales.length, a = p.principales[n - 1].acumulado;
  cont.innerHTML = `<div class="card"><h3 style="margin:0 0 4px">Pareto de ventas</h3>
    <p style="margin:0 0 8px"><b>${n} de ${lista.length} cliente${lista.length === 1 ? '' : 's'}</b> con venta (${pct(n / lista.length * 100)}) ${n === 1 ? 'hace' : 'hacen'} el <b>${pct(a)}</b> de tus ventas.</p>
    ${svgPareto(lista, Math.max(300, Math.round(cont.clientWidth - 34)))}
    <div class="leyenda"><span class="pa-a">Hacen el 80%</span><span class="pa-b">El resto</span><span class="gu-l">Acumulado</span></div>
    <p class="muted" id="paDetalle" aria-live="polite" style="margin:6px 0 0">Toca una barra para ver el cliente. Los números son los lugares del listado.</p></div>`;
  $$('[data-pa]', cont).forEach(r => {
    const ver = () => {
      const c = lista[Number(r.dataset.pa)];
      $$('.pa-toque.on', cont).forEach(x => x.classList.remove('on'));
      r.classList.add('on');
      $('#paDetalle', cont).innerHTML = `<b>${c.lugar}. ${esc(c.nombre)}</b>: ${mxn(c.venta)} · ${pct(c.pct)} de la venta · acumulado ${pct(c.acumulado)}`;
    };
    r.onmouseenter = ver; r.onclick = ver;
  });
}

if (typeof module !== 'undefined') module.exports = { paretoClientes, pct };
