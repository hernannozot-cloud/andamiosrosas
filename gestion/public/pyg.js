'use strict';
// Apartado P&L: ventas, gasolina, publicidad y otros gastos por mes, hasta EBITDA.
// Se carga ANTES de app.js; usa sus ayudantes ($, esc, mxn, api, stat, abrirDlg, enlazarRentas…) al ejecutarse.
let anioPyg = null; // null = el año en curso
const mesLargo = m => { const [y, n] = m.split('-').map(Number); return new Date(y, n - 1, 1).toLocaleDateString('es-MX', { month: 'long', year: 'numeric' }); };

async function vPyg() {
  const d = await api('GET', `/api/pyg${anioPyg ? `?anio=${anioPyg}` : ''}`);
  const t = d.total, pct = x => (x === null ? '—' : `${(x * 100).toFixed(1)}%`);
  const cols = [...d.meses, t];
  const celda = (v, resta) => (Math.abs(v) < 0.005 ? '<span class="muted">—</span>' : resta ? `−${mxn(v)}` : mxn(v));
  const fila = (nombre, valor, { resta = false, cls = '' } = {}) => `<tr class="${cls}"><td>${nombre}</td>${cols.map(m => `<td class="r money">${celda(valor(m), resta)}</td>`).join('')}</tr>`;
  const grupo = n => `<tr class="grupo"><td colspan="${cols.length + 1}">${n}</td></tr>`;
  const falta = '<span class="falta">falta dato</span>';
  // Cada mes sin capturar se puede tocar para llenarlo. En el total solo se suma lo capturado.
  const filaCat = c => `<tr><td>${esc(c.nombre)}</td>${cols.map(m => {
    const v = m.categorias[c.clave], abre = m === t ? '' : ` data-mes="${m.mes}" data-cat="${c.clave}"`;
    return `<td class="r money"${v === null && !c.opcional ? abre : ''}>${v === null ? (c.opcional ? celda(0) : falta) : v === 0 ? mxn(0) : celda(v, true)}</td>`;
  }).join('')}</tr>`;
  const filaGas = `<tr><td>Gasolina de entregas</td>${cols.map(m => `<td class="r money">${m.entregas && !m.conGasolina ? falta : celda(m.gasolina, true)}${m.conGasolina && m.conGasolina < m.entregas ? `<div class="falta">${m.conGasolina} de ${m.entregas} rentas</div>` : ''}</td>`).join('')}</tr>`;
  const marca = '<div class="falta">incompleto</div>', incompleto = m => (m.completo ? '' : marca);
  // Subtotal de lo capturado en el grupo; la gasolina va en Operación. Si no hay nada capturado, falta el dato.
  const filaSubtotal = (n, cats) => `<tr class="subtotal"><td>Subtotal ${n.toLowerCase()}</td>${cols.map(m => {
    const gas = n === 'Operación', montos = cats.map(c => m.categorias[c.clave]).filter(v => v !== null);
    if (gas && m.conGasolina) montos.push(m.gasolina);
    const faltan = cats.some(c => m.faltan.includes(c.clave)) || (gas && m.conGasolina < m.entregas);
    const suma = Math.round(montos.reduce((s, v) => s + v, 0) * 100) / 100;
    return `<td class="r money">${!montos.length && faltan ? falta : (montos.length && !suma ? mxn(0) : celda(suma, true)) + (faltan ? marca : '')}</td>`;
  }).join('')}</tr>`;
  const grupos = [...new Set(d.categorias.map(c => c.grupo))].map(n => {
    const cats = d.categorias.filter(c => c.grupo === n);
    return grupo(n) + (n === 'Operación' ? filaGas : '') + cats.map(filaCat).join('') + filaSubtotal(n, cats);
  }).join('');
  const colorE = v => `style="color:${v < 0 ? 'var(--bad)' : 'var(--ok)'}"`;
  const tabla = `<div class="card tabla-scroll"><table class="detalle pyg"><thead><tr><th>Concepto</th>
      ${d.meses.map(m => `<th class="r">${etiquetaCubeta(m.mes, 'mes')}${m.mes === d.mesActual ? '<br>en curso' : ''}</th>`).join('')}<th class="r">Total ${d.anio}</th></tr></thead><tbody>
    ${grupo('Ventas sin IVA')}${fila('Toluca', m => m.toluca)}${fila('Ensenada <span class="muted">(tu 60%)</span>', m => m.ensenada)}
    ${t.casetas > 0 ? fila('Casetas cobradas aparte', m => m.casetas, { resta: true }) : ''}
    ${fila('Subtotal ventas', m => m.ventas, { cls: 'subtotal' })}
    ${grupos}
    ${fila('Total de gastos', m => m.gastos, { resta: true, cls: 'subtotal' })}</tbody>
    <tfoot><tr><th>EBITDA</th>${cols.map(m => `<th class="r" ${m.completo || m.ebitda < 0 ? colorE(m.ebitda) : ''}>${mxn(m.ebitda)}${incompleto(m)}</th>`).join('')}</tr>
      <tr><td>Margen EBITDA</td>${cols.map(m => `<td class="r">${pct(m.margen)}</td>`).join('')}</tr>
      <tr><td class="muted">Por cobrar de esas ventas, con IVA</td>${cols.map(m => `<td class="r muted">${celda(m.porCobrar)}</td>`).join('')}</tr></tfoot></table></div>`;
  const faltaGas = t.entregas - t.conGasolina;
  const avisos = [
    faltaGas ? `<p style="margin:4px 0">Gasolina calculada en <b>${t.conGasolina} de ${t.entregas}</b> rentas de Toluca.</p>
      <details><summary>${faltaGas === 1 ? 'Ver la que falta' : `Ver las ${faltaGas} que faltan`}</summary>${d.sinGasolina.map(r => `<div class="row" data-renta="${r.id}"><div class="grow"><div class="t">${esc(r.cliente)}</div>
        <div class="s">${esc(r.folio)} · ${fecha(r.fecha_inicio)}</div></div><span class="muted">Abrir</span></div>`).join('')}</details>` : '',
    t.faltan.length ? `<p style="margin:4px 0"><b>${t.faltan.length}</b> ${t.faltan.length === 1 ? 'concepto tiene' : 'conceptos tienen'} meses sin capturar.
      Toca "falta dato" en la tabla para llenarlo. Si no tienes ese gasto, captúralo en $0 y elige "Cada mes".</p>` : '',
  ].join('');
  // Por concepto, de mayor a menor según lo que pesa al mes: el promedio de los meses en que tuvo gasto (un pago anual cuenta entre 12).
  const alMes = c => { const v = d.meses.map(m => m.categorias[c.clave]).filter(x => x > 0); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0; };
  const pesoGasto = g => (g.frecuencia === 'anual' ? g.monto / 12 : g.monto), centavos = n => mxn(Math.round(n * 100) / 100);
  const filaGasto = g => `<div class="row" data-gasto="${g.id}"><div class="grow"><div class="s">${mesLargo(g.mes)}${g.frecuencia === 'anual' ? ` · pago anual, ${centavos(g.monto / 12)} por mes` : g.frecuencia === 'mensual' ? (g.hasta ? ` a ${mesLargo(g.hasta)} · cada mes` : ' en adelante · cada mes') : ''}${g.nota ? ` · ${esc(g.nota)}` : ''}</div></div><div>${mxn(g.monto)}</div></div>`;
  const gastosAgrupados = d.detalle.length ? d.categorias.map(c => ({ c, mes: alMes(c), lista: d.detalle.filter(g => g.categoria === c.clave) }))
    .filter(x => x.lista.length).sort((a, b) => b.mes - a.mes)
    .map(x => `<div class="grupo-gasto"><span>${esc(x.c.nombre)}</span><span class="money">${centavos(x.mes)} al mes<div class="muted" style="font-weight:400">${mxn(t.categorias[x.c.clave] || 0)} en ${d.anio}</div></span></div>${x.lista.sort((a, b) => pesoGasto(b) - pesoGasto(a) || b.mes.localeCompare(a.mes)).map(filaGasto).join('')}`).join('')
    : '<p class="muted">Aún no capturas gastos. La gasolina se toma sola de cada entrega.</p>';
  $('#main').innerHTML = `<div class="toolbar"><h2 style="margin:0">P&amp;L</h2><span class="spacer"></span>
      <select id="anioPyg" style="width:auto" title="Año">${d.anios.map(a => `<option ${a === d.anio ? 'selected' : ''}>${a}</option>`).join('')}</select>
      <button class="btn" onclick="window.print()">Imprimir / PDF</button><button class="btn primary" id="nuevoGasto">Agregar gasto</button></div>
    <div class="grid">${stat(mxn(t.ventas), `Ventas ${d.anio} sin IVA`)}${stat(mxn(t.gastos), t.completo ? 'Gastos' : 'Gastos capturados')}${stat(mxn(t.ebitda), t.completo ? 'EBITDA' : 'EBITDA incompleto', t.ebitda < 0 ? 'bad' : t.completo ? 'ok' : '')}${stat(pct(t.margen), 'Margen EBITDA')}</div>
    ${avisos ? `<div class="card" style="margin-top:14px;border-left:4px solid var(--warn)"><h3 style="margin:0 0 4px">EBITDA incompleto: faltan gastos por restar</h3>${avisos}</div>` : ''}
    <h3>Resultado por mes</h3>${d.meses.length ? tabla : '<div class="card"><p class="muted">Aún no hay ventas ni gastos en este año.</p></div>'}
    <p class="muted">Ventas = lo vendido, por mes de inicio de la renta, aunque falte cobrarlo. Las casetas que cobras aparte no cuentan si el concepto empieza con "Casetas".
      No incluye un pago por tu trabajo: el EBITDA es lo que queda antes de pagarte a ti, impuestos y compra de equipo.</p>
    <h3>Gastos capturados <span class="muted">de mayor a menor por lo que pesan al mes</span></h3><div class="card">${gastosAgrupados}</div>`;
  $('#anioPyg').onchange = e => { anioPyg = e.target.value; refrescar(); };
  $('#nuevoGasto').onclick = () => formGasto(d, null);
  $$('[data-cat]').forEach(el => { el.onclick = () => formGasto(d, null, el.dataset.mes, el.dataset.cat); });
  $$('[data-gasto]').forEach(el => { el.onclick = () => formGasto(d, d.detalle.find(g => g.id === Number(el.dataset.gasto))); });
  enlazarRentas($('#main'));
}

function formGasto(d, g, mes = null, cat = null) {
  const meses = []; // los últimos 24, y el del gasto si es más viejo
  let [y, m] = d.mesActual.split('-').map(Number);
  for (let i = 0; i < 24; i++) { meses.push(`${y}-${String(m).padStart(2, '0')}`); if (--m < 1) { m = 12; y--; } }
  const elegido = g?.mes || mes || (d.anio === d.mesActual.slice(0, 4) ? d.mesActual : `${d.anio}-12`);
  for (const x of [elegido, g?.hasta]) if (x && !meses.includes(x)) meses.push(x);
  const opciones = sel => meses.map(x => `<option value="${x}" ${x === sel ? 'selected' : ''}>${mesLargo(x)}</option>`).join('');
  abrirDlg(`${dlgHead(g ? 'Editar gasto' : 'Agregar gasto')}<form id="fGasto">
    <div class="f2"><div><label>Mes</label><select name="mes">${opciones(elegido)}</select></div>
      <div><label>Monto ($)</label><input name="monto" type="number" step="0.01" min="0" required value="${g ? g.monto : ''}"></div></div>
    <label>Tipo de gasto</label><select name="categoria">${[...new Set(d.categorias.map(c => c.grupo))].map(n => `<optgroup label="${n}">${d.categorias.filter(c => c.grupo === n)
      .map(c => `<option value="${c.clave}" ${c.clave === (g?.categoria || cat) ? 'selected' : ''}>${esc(c.nombre)}</option>`).join('')}</optgroup>`).join('')}</select>
    <label>¿Cómo se paga?</label><select name="frecuencia">${[['unico', 'Solo ese mes'], ['mensual', 'Cada mes: se repite solo desde ese mes'], ['anual', 'Una vez al año: se reparte en 12 meses']]
      .map(([k, n]) => `<option value="${k}" ${k === g?.frecuencia ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <div id="cajaHasta"><label>Último mes que lo pagas (después cuenta $0)</label><select name="hasta"><option value="">Sigue activo</option>${opciones(g?.hasta)}</select></div>
    <label>Nota (opcional)</label><input name="nota" maxlength="300" value="${esc(g?.nota || '')}">
    <p class="muted" style="margin:8px 0 0">No captures aquí la gasolina de las entregas (se toma sola), las casetas ni la compra de andamios, que es inversión. De la camioneta y el celular, solo la parte que usas para trabajar. Si te facturan el gasto y acreditas el IVA, escríbelo sin IVA.</p>
    <div class="actions"><button class="btn primary" type="submit">Guardar</button>${g ? '<button class="btn danger" type="button" id="borrarGasto">Eliminar</button>' : ''}</div></form>`);
  const f = $('#fGasto', dlg), ajustar = () => { $('#cajaHasta', f).hidden = f.elements.frecuencia.value !== 'mensual'; };
  f.elements.frecuencia.onchange = ajustar; ajustar();
  f.onsubmit = e => { e.preventDefault(); act(async () => {
    await api(g ? 'PUT' : 'POST', g ? `/api/gastos/${g.id}` : '/api/gastos', Object.fromEntries(new FormData(f)));
    dlg.close(); toast('Gasto guardado'); refrescar();
  }); };
  if (g) $('#borrarGasto', dlg).onclick = () => act(async () => {
    if (!confirm('¿Eliminar este gasto? No se puede deshacer.')) return;
    await api('DELETE', `/api/gastos/${g.id}`); dlg.close(); toast('Gasto eliminado'); refrescar();
  });
}
