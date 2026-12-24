'use strict';
// Clientes B2B (empresas) y B2C (particulares). Se carga ANTES de app.js; usa sus ayudantes ($, $$, esc, mxn, api, act...) y pct de pareto.js al pintar.
const TIPOS_CLIENTE = [
  { id: 'B2B', nombre: 'B2B · Empresas', clase: 'tc-b2b' },
  { id: 'B2C', nombre: 'B2C · Particulares', clase: 'tc-b2c' },
  { id: '', nombre: 'Sin clasificar', clase: 'tc-nd' },
];

// Clientes, rentas y venta de cada tipo, con su parte del total. Lo que no sea B2B ni B2C cuenta como sin clasificar.
function resumenTipos(clientes) {
  const tipoDe = c => (c.tipo === 'B2B' || c.tipo === 'B2C' ? c.tipo : '');
  const suma = (cs, k) => cs.reduce((s, c) => s + (Number(c[k]) || 0), 0);
  const parte = (n, total) => (total > 0 ? n / total * 100 : 0);
  const total = { clientes: clientes.length, rentas: suma(clientes, 'rentas'), venta: suma(clientes, 'venta') };
  const tipos = TIPOS_CLIENTE.map(t => {
    const cs = clientes.filter(c => tipoDe(c) === t.id);
    const x = { clientes: cs.length, rentas: suma(cs, 'rentas'), venta: suma(cs, 'venta') };
    return { ...t, ...x, ticket: x.rentas ? x.venta / x.rentas : 0,
      pct: { clientes: parte(x.clientes, total.clientes), rentas: parte(x.rentas, total.rentas), venta: parte(x.venta, total.venta) } };
  });
  return { total, tipos, sinClasificar: clientes.filter(c => !tipoDe(c)).sort((a, b) => b.venta - a.venta || String(a.nombre).localeCompare(String(b.nombre), 'es')) };
}

const badgeTipo = t => (t === 'B2B' || t === 'B2C' ? `<span class="tc-badge ${t === 'B2B' ? 'tc-b2b' : 'tc-b2c'}">${t}</span>` : '');

let listaTiposAbierta = false; // al clasificar se repinta la vista: la lista sigue abierta
function pintarTiposCliente(selector, clientes) {
  const cont = $(selector), r = resumenTipos(clientes);
  if (!clientes.length) { cont.innerHTML = ''; return; }
  const barra = (titulo, k, fmt) => {
    const partes = r.tipos.filter(t => t.pct[k] > 0);
    return `<div class="tc-fila"><div class="tc-cab"><span>${titulo}</span><b>${fmt(r.total[k])}</b></div>
      <div class="tc-barra" role="img" aria-label="${esc(`${titulo}: ${partes.map(t => `${t.nombre} ${pct(t.pct[k])}`).join(', ') || 'sin datos'}`)}">${partes.map(t =>
        `<span class="${t.clase}" style="width:${t.pct[k]}%" title="${esc(`${t.nombre}: ${fmt(t[k])} (${pct(t.pct[k])})`)}">${t.pct[k] >= 14 ? pct(t.pct[k]) : ''}</span>`).join('')}</div></div>`;
  };
  const n = r.sinClasificar.length;
  cont.innerHTML = `<div class="card"><h3 style="margin:0 0 8px">Clientes B2B y B2C</h3>
    ${barra('Ventas', 'venta', mxn)}${barra('Clientes', 'clientes', String)}${barra('Rentas', 'rentas', String)}
    <div class="tc-datos">${r.tipos.filter(t => t.id || t.clientes).map(t => `<div><div class="tc-nombre"><i class="${t.clase}"></i>${t.nombre}</div>
      <div class="money">${mxn(t.venta)}</div><div class="s">${t.clientes} cliente${t.clientes === 1 ? '' : 's'} · ${t.rentas} renta${t.rentas === 1 ? '' : 's'}</div>
      <div class="s">${t.rentas ? `${mxn(Math.round(t.ticket))} por renta` : 'Sin rentas'}</div></div>`).join('')}</div>
    ${n ? `<details id="tcLista" ${listaTiposAbierta ? 'open' : ''} style="margin-top:12px"><summary>Clasificar ${n} cliente${n === 1 ? '' : 's'} pendiente${n === 1 ? '' : 's'}</summary>
      ${r.sinClasificar.map(c => `<div class="tc-pend"><div class="grow"><div class="t">${esc(c.nombre)}</div><div class="s">${mxn(c.venta)} · ${c.rentas} renta${c.rentas === 1 ? '' : 's'}</div></div>
        ${['B2B', 'B2C'].map(t => `<button type="button" class="btn" data-tc="${t}" data-id="${c.id}" aria-label="${esc(`Marcar ${c.nombre} como ${t}`)}">${t}</button>`).join('')}</div>`).join('')}</details>` : ''}
    <p class="muted" style="margin:10px 0 0">Para cambiar un cliente ya clasificado, tócalo en el listado de arriba.</p></div>`;
  const det = $('#tcLista', cont);
  if (det) det.ontoggle = () => { listaTiposAbierta = det.open; };
  $$('[data-tc]', cont).forEach(b => b.onclick = () => act(async () => {
    const fila = b.closest('.tc-pend'), botones = $$('button', fila);
    botones.forEach(x => { x.disabled = true; });
    try { await api('PATCH', `/api/clientes/${b.dataset.id}`, { tipo: b.dataset.tc }); } catch (e) { botones.forEach(x => { x.disabled = false; }); throw e; }
    const y = window.scrollY;
    toast(`Marcado como ${b.dataset.tc}`);
    await refrescar();
    window.scrollTo(0, y);
  }));
}

if (typeof module !== 'undefined') module.exports = { resumenTipos };
