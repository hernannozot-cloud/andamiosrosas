'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mxn = n => { // enteros sin centavos; con centavos siempre 2 decimales
  const x = Number(n) || 0, d = Number.isInteger(x) ? 0 : 2;
  return x.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: d, maximumFractionDigits: d });
};
const hoyStr = () => new Date().toLocaleDateString('en-CA');
const fecha = s => s ? new Date(`${s}T00:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const fechaCorta = s => s ? new Date(`${s}T00:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' }) : '';

// ---------- WhatsApp ----------
// Un enlace de WhatsApp no puede elegir la cuenta: sale de la que esté abierta en el aparato. En computadora se usa
// WhatsApp Web (sale de la cuenta vinculada ahí, p. ej. la empresarial); en celular se abre la app instalada.
// Además, "Copiar mensaje" permite pegarlo en el chat de la app empresarial.
const esEscritorio = !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const enlaceWhatsApp = (telSinMas, msg) => esEscritorio
  ? `https://web.whatsapp.com/send?phone=${telSinMas}&text=${encodeURIComponent(msg)}`
  : `https://wa.me/${telSinMas}?text=${encodeURIComponent(msg)}`;
async function copiarTexto(texto, aviso = 'Mensaje copiado. Pégalo en el chat de WhatsApp Business.') {
  try { await navigator.clipboard.writeText(texto); } catch { // sin HTTPS (p. ej. desde el celular por Tailscale) no existe el portapapeles moderno
    const ta = document.createElement('textarea');
    ta.value = texto; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, texto.length);
    const ok = document.execCommand('copy'); ta.remove();
    if (!ok) { toast('No se pudo copiar. Selecciona el texto y cópialo a mano.', true); return; }
  }
  toast(aviso);
}

let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = `toast show${err ? ' err' : ''}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.endsWith('/login')) { showLogin(); throw new Error('Sesión requerida'); }
  if (!res.ok) throw new Error(data.error || 'Ocurrió un error');
  return data;
}
// Ejecuta una acción mostrando el error como aviso en vez de romper la pantalla.
async function act(fn) { try { return await fn(); } catch (e) { toast(e.message, true); } }

// ---------- Diálogo ----------
const dlg = $('#dlg');
function abrirDlg(html) { $('#dlgBody').innerHTML = html; if (!dlg.open) dlg.showModal(); $$('.x', dlg).forEach(b => b.onclick = () => dlg.close()); }
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
const dlgHead = t => `<div class="dlg-head"><h2>${t}</h2><button class="x" aria-label="Cerrar">×</button></div>`;

// ---------- Sesión ----------
function showLogin() { $('#app').hidden = true; $('#login').hidden = false; dlg.open && dlg.close(); $('#pin').value = ''; $('#pin').focus(); }
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { await api('POST', '/api/login', { pin: $('#pin').value }); $('#loginError').textContent = ''; arrancar(); }
  catch (err) { $('#loginError').textContent = err.message; }
});
$('#logout').onclick = async () => { await api('POST', '/api/logout', {}).catch(() => {}); showLogin(); };

// ---------- Navegación ----------
const vistas = { resumen: vResumen, crm: vCrm, cotizaciones: vCotizaciones, rentas: vRentas, inventario: vInventario, clientes: vClientes, reportes: vReportes, pyg: vPyg, utilizacion: vUtilizacion, activos: vActivos };
let vista = 'resumen';
function ir(v) { vista = vistas[v] ? v : 'resumen'; location.hash = vista; $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.v === vista)); act(() => vistas[vista]()); }
$$('#nav button').forEach(b => b.onclick = () => ir(b.dataset.v));
async function arrancar() {
  $('#login').hidden = true; $('#app').hidden = false;
  ir(location.hash.slice(1) || 'resumen');
}
api('GET', '/api/me').then(r => r.ok ? arrancar() : showLogin()).catch(showLogin);
const refrescar = () => act(() => vistas[vista]());

// ---------- Helpers de renta ----------
function badgeRenta(r) {
  if (r.estado === 'apartada') return `<span class="badge info">Apartada · ${fechaCorta(r.fecha_inicio)}</span>`;
  if (r.estado === 'devuelta') return '<span class="badge">Devuelta</span>';
  if (r.estado === 'cancelada') return '<span class="badge">Cancelada</span>';
  if (r.vencida) return `<span class="badge bad">Vencida hace ${-r.restantes} d</span>`;
  if (r.restantes === 0) return '<span class="badge warn">Vence hoy</span>';
  if (r.restantes === 1) return '<span class="badge warn">Vence mañana</span>';
  return `<span class="badge ok">Faltan ${r.restantes} d</span>`;
}
const piezasTxt = r => [...r.grupos.map(g => `${g.cantidad} ${esc(g.tipo)}`), ...(r.conceptos || []).map(x => esc(x.concepto))].join(' · ');
function rowRenta(r, conFechas = false) { // conFechas: agrega el periodo y el total (vista por mes)
  return `<div class="row" data-renta="${r.id}"><div class="grow"><div class="t">${esc(r.cliente_nombre)} <span class="muted">${esc(r.folio)}</span> ${badgeSuc(r.sucursal)}</div>
    <div class="s">${conFechas ? `${fechaCorta(r.fecha_inicio)} → ${fechaCorta(r.fecha_fin)} · ${mxn(r.total)} · ` : ''}${piezasTxt(r)}</div></div><div style="text-align:right">${badgeRenta(r)}${r.facturada ? ' <span class="badge info">Factura</span>' : ''}
    ${r.saldo > 0 && r.estado !== 'cancelada' ? `<div class="money" style="color:var(--bad);font-size:.85rem">Debe ${mxn(r.saldo)}</div>` : ''}</div></div>`;
}
const enlazarRentas = root => $$('[data-renta]', root).forEach(el => el.onclick = () => abrirRenta(Number(el.dataset.renta)));
const stat = (n, l, cls = '') => `<div class="card stat ${cls}"><div class="n">${n}</div><div class="l">${l}</div></div>`;

// ---------- Resumen ----------
let sucursalRes = 'todas'; // filtro de sucursal del Resumen ('todas' = Toluca + Ensenada)
async function vResumen() {
  const d = await api('GET', `/api/resumen${sucursalRes === 'todas' ? '' : `?sucursal=${encodeURIComponent(sucursalRes)}`}`);
  $('#main').innerHTML = `
    <div class="toolbar"><h2 style="margin:0">Resumen <span class="muted">${fecha(d.hoy)}</span></h2>
      <select id="sucRes" style="width:auto" title="Sucursal"><option value="todas">Todas las sucursales</option>${SUCURSALES.map(s => `<option value="${s}" ${s === sucursalRes ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    <div class="grid">
      ${stat(d.activas, 'Rentas activas')}${stat(d.vencidas, 'Vencidas', d.vencidas ? 'bad' : '')}${stat(d.apartadas, 'Apartadas')}
      ${stat(d.cotizacionesPendientes, 'Cotizaciones pendientes')}
      ${stat(mxn(d.ventasTotal), 'Ventas totales', 'ok')}${stat(mxn(d.ventasMes), 'Ventas del mes')}
      ${stat(mxn(d.porCobrar), 'Por cobrar', d.porCobrar > 0.5 ? 'bad' : '')}${stat(mxn(d.cobradoMes), 'Cobrado este mes', 'ok')}
    </div>
    ${d.crm.contactar || d.crm.cobranza ? `<div class="card" style="margin-top:14px;border-left:4px solid var(--pink);display:flex;flex-wrap:wrap;gap:10px;align-items:center">
      <div class="grow" style="flex:1">${[d.crm.contactar ? `<b>${d.crm.contactar}</b> por contactar hoy` : '', d.crm.cobranza ? `<b style="color:var(--bad)">${mxn(d.crm.cobranzaMonto)}</b> por cobrar de equipo ya recogido (${d.crm.cobranza})` : ''].filter(Boolean).join(' · ')}</div>
      <button class="btn small primary" id="irCrm">Ver en CRM</button></div>` : ''}
    <div id="grafVentas" style="margin-top:14px"></div>
    <div class="cols">
      <div class="card"><h3 style="margin-top:0">Por regresar</h3>${d.porRegresar.map(r => rowRenta(r)).join('') || '<p class="muted">No hay rentas activas.</p>'}</div>
      <div class="card"><h3 style="margin-top:0">Próximas entregas (apartadas)</h3>${d.proximas.map(r => rowRenta(r)).join('') || '<p class="muted">Sin apartados.</p>'}
        <h3>Saldos pendientes</h3>${d.conSaldo.map(r => rowRenta(r)).join('') || '<p class="muted">Nadie te debe.</p>'}</div>
      <div class="card"><h3 style="margin-top:0">Disponibilidad hoy</h3>${d.tipos.map(t => `
        <div class="pick"><div class="grow"><div class="t">${esc(t.tipo)}</div>
        <div class="bar"><i style="width:${t.operativos ? Math.round(t.disponibles / t.operativos * 100) : 0}%"></i></div></div>
        <div class="money">${t.disponibles}<span class="muted"> / ${t.total}</span></div></div>`).join('')}</div>
    </div>`;
  enlazarRentas($('#main'));
  if ($('#irCrm')) $('#irCrm').onclick = () => { filtroCrm = 'hoy'; sucursalCrm = sucursalRes; ir('crm'); };
  $('#sucRes').onchange = e => { sucursalRes = e.target.value; refrescar(); };
  act(() => pintarGraficoVentas('#grafVentas', sucursalRes === 'todas' ? null : sucursalRes));
}

// ---------- Rentas ----------
let filtroRentas = 'activas', sucursalRentas = 'todas', mesRentas = ''; // mesRentas: 'AAAA-MM' de inicio; '' = todos
// Opciones para elegir un mes, del más reciente al más viejo. El elegido siempre aparece, aunque ya no tenga rentas.
const opcionesMes = (meses, elegido, texto = mesLargo) => [...new Set([...meses, ...(/^\d{4}-\d{2}$/.test(elegido) ? [elegido] : [])])].sort().reverse()
  .map(m => `<option value="${m}" ${m === elegido ? 'selected' : ''}>${texto(m)}</option>`).join('');
async function vRentas() {
  const todasR = await api('GET', '/api/rentas');
  // El filtro de sucursal aplica a todo el apartado: los conteos de cada estatus, la lista y la suma.
  const deSucursal = sucursalRentas === 'todas' ? todasR : todasR.filter(r => (r.sucursal || 'Toluca') === sucursalRentas);
  // Mes = el de inicio de la renta, igual que en Reportes y en el P&L. También aplica a los conteos, la lista y la suma.
  const rentas = mesRentas ? deSucursal.filter(r => r.fecha_inicio.startsWith(mesRentas)) : deSucursal;
  const porMes = {}; // las canceladas no cuentan
  for (const r of deSucursal) porMes[r.fecha_inicio.slice(0, 7)] = (porMes[r.fecha_inicio.slice(0, 7)] || 0) + (r.estado === 'cancelada' ? 0 : 1);
  const delMes = rentas.filter(r => r.estado !== 'cancelada'), sumaMes = k => delMes.reduce((t, r) => t + (Number(r[k]) || 0), 0);
  const tarjetasMes = mesRentas ? `<div class="grid">${stat(delMes.length, `Rentas que inician en ${mesLargo(mesRentas)}`)}${stat(mxn(sumaMes('total')), 'Total a clientes (con IVA)')}
      ${stat(mxn(sumaMes('venta_pyg')), 'Ventas sin IVA', 'ok')}</div>
    <p class="muted" style="margin:8px 0 12px">Cada renta cuenta completa en el mes en que inicia, sin las canceladas. "Ventas sin IVA" usa la misma regla que el P&amp;L: de Ensenada solo tu 60% y sin casetas cobradas aparte.</p>` : '';
  const filtros = {
    activas: ['Activas', r => r.estado === 'activa'], apartadas: ['Apartadas', r => r.estado === 'apartada'],
    saldo: ['Con saldo', r => r.saldo > 0 && r.estado !== 'cancelada'], devueltas: ['Devueltas', r => r.estado === 'devuelta'],
    todas: ['Todas', () => true],
  };
  const lista = rentas.filter(filtros[filtroRentas][1]);
  // Suma de la lista (las canceladas no cuentan). En Ensenada, "Andamios Rosas" es solo su 60% de la renta.
  const sumables = lista.filter(r => r.estado !== 'cancelada');
  const s = k => sumables.reduce((t, r) => t + (Number(r[k]) || 0), 0);
  const canceladas = lista.length - sumables.length;
  const hayEnsenada = sumables.some(r => r.sucursal === 'Ensenada');
  const sumaRentas = sumables.length ? `<div class="row" style="cursor:default;background:#fdf1f6;border-top:2px solid var(--pink);margin-top:4px">
      <div class="grow"><div class="t">SUMA · ${sumables.length} renta${sumables.length === 1 ? '' : 's'}${canceladas ? ` <span class="muted" style="font-weight:400">(sin ${canceladas} cancelada${canceladas === 1 ? '' : 's'})</span>` : ''}</div>
        <div class="s">Pagado ${mxn(s('pagado'))} · <span style="color:${s('saldo') > 0.5 ? 'var(--bad)' : 'inherit'}">Por cobrar ${mxn(Math.max(0, sumables.reduce((t, r) => t + Math.max(r.saldo, 0), 0)))}</span>${hayEnsenada ? ` · Ventas Andamios Rosas ${mxn(s('venta_ar'))}` : ''}</div></div>
      <div style="text-align:right"><div class="muted" style="font-size:.8rem">Total</div><div class="money" style="font-size:1.15rem"><b>${mxn(s('total'))}</b></div></div></div>` : '';
  $('#main').innerHTML = `
    <div class="toolbar"><h2 style="margin:0">Rentas</h2>
      <select id="sucRentas" style="width:auto" title="Sucursal"><option value="todas">Todas las sucursales</option>${SUCURSALES.map(s => `<option value="${s}" ${s === sucursalRentas ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <select id="mesRentas" style="width:auto" title="Mes de inicio de la renta"><option value="">Todos los meses</option>${opcionesMes(Object.keys(porMes), mesRentas, m => `${mesLargo(m)} (${porMes[m] || 0})`)}</select>
      <span class="spacer"></span><button id="nueva" class="btn primary">+ Nueva renta</button></div>
    ${tarjetasMes}
    <div class="toolbar">${Object.entries(filtros).map(([k, [n]]) => `<button class="chip ${k === filtroRentas ? 'on' : ''}" data-f="${k}">${n} (${rentas.filter(filtros[k][1]).length})</button>`).join('')}</div>
    <div class="card">${lista.length ? lista.map(r => rowRenta(r, !!mesRentas)).join('') + sumaRentas : '<p class="muted">No hay rentas en esta vista.</p>'}</div>`;
  $$('[data-f]').forEach(b => b.onclick = () => { filtroRentas = b.dataset.f; refrescar(); });
  $('#sucRentas').onchange = e => { sucursalRentas = e.target.value; refrescar(); };
  $('#mesRentas').onchange = e => { // al elegir un mes se ven todas las de ese mes, no solo las activas; al quitarlo se vuelve a las activas
    if (!mesRentas !== !e.target.value) filtroRentas = e.target.value ? 'todas' : 'activas';
    mesRentas = e.target.value; refrescar();
  };
  $('#nueva').onclick = () => act(nuevaRenta);
  enlazarRentas($('#main'));
}

async function abrirRenta(id) {
  const r = await act(() => api('GET', `/api/rentas/${id}`));
  if (!r) return;
  const tel = AR.normalizarTelefonoE164(r.cliente_telefono || '');
  let msg = `Hola ${r.cliente_nombre}, te escribimos de Andamios Rosas.`;
  if (r.estado === 'activa') msg += ` Tu renta ${r.folio} ${r.vencida ? 'venció' : 'vence'} el ${fecha(r.fecha_fin)}.`;
  if (r.saldo > 0) msg += ` Tienes un saldo pendiente de ${mxn(r.saldo)}.`;
  msg += ' ¿Coordinamos? ¡Gracias!';
  const wa = tel ? enlaceWhatsApp(tel.slice(1), msg) : null;
  // Nota de servicio por WhatsApp: resumen + enlace para que el cliente abra el PDF sin PIN.
  const enlaceNotaPdf = r.nota_enlace ? `${location.origin}${r.nota_enlace}` : '';
  const msgNota = [`Hola ${r.cliente_nombre}, te compartimos tu nota de servicio${r.nota_folio ? ` ${r.nota_folio}` : ''} de Andamios Rosas (renta ${r.folio}):`,
    `• Periodo: ${fecha(r.fecha_inicio)} al ${fecha(r.fecha_fin)} (${r.dias} día${r.dias === 1 ? '' : 's'})`,
    `• Total: ${mxn(r.total)}`, `• Pagado: ${mxn(r.pagado)}`, `• *Saldo: ${mxn(Math.max(r.saldo, 0))}*`,
    `Puedes ver y descargar la nota aquí: ${enlaceNotaPdf}`, '¡Gracias por tu preferencia!'].join('\n');
  const waNota = tel && enlaceNotaPdf ? enlaceWhatsApp(tel.slice(1), msgNota) : null;
  // Tipos de pieza para la sección "Equipo entregado": andamios primero, luego accesorios.
  const tiposEq = r.estado === 'cancelada' ? [] : [...(await act(() => api('GET', '/api/tipos')) || [])]
    .sort((a, b) => (a.categoria === 'andamio' ? 0 : 1) - (b.categoria === 'andamio' ? 0 : 1) || a.tipo.localeCompare(b.tipo));
  abrirDlg(`${dlgHead(`${esc(r.folio)} · ${esc(r.cliente_nombre)}`)}
    <p>${badgeRenta(r)} <span class="muted">${fecha(r.fecha_inicio)} → ${fecha(r.fecha_fin)} (${r.dias} día${r.dias > 1 ? 's' : ''})</span>
      <select id="sucRenta" style="width:auto;margin-left:6px" title="Sucursal">${SUCURSALES.map(s => `<option ${s === (r.sucursal || 'Toluca') ? 'selected' : ''}>${s}</option>`).join('')}</select></p>
    ${r.cliente_telefono ? `<p class="muted">📞 ${esc(r.cliente_telefono)}</p>` : ''}${r.direccion ? `<p class="muted">📍 ${esc(r.direccion)}</p>` : ''}
    <table><tr><th>Pieza</th><th class="r">Cant.</th><th class="r">$/día</th></tr>
      ${r.grupos.map(g => `<tr><td>${esc(g.tipo)}<div class="muted">${esc(g.codigos.join(', '))}</div></td><td class="r">${g.cantidad}</td><td class="r">${mxn(g.precio_dia)}</td></tr>`).join('')}</table>
    <table style="margin-top:10px">
      <tr><td>Subtotal (${r.dias} d)</td><td class="r money">${mxn(r.subtotal)}</td></tr>
      ${(r.conceptos || []).map(x => `<tr><td>${esc(x.concepto)}</td><td class="r money">${mxn(x.precio)}</td></tr>`).join('')}
      <tr><td>Cargo adicional${r.extra_concepto ? ` <span class="muted">(${esc(r.extra_concepto)})</span>` : ''}</td><td class="r money">${mxn(r.extra)}</td></tr>
      ${r.estado === 'cancelada' ? (r.iva ? `<tr><td>IVA (${r.iva_pct}%)</td><td class="r money">${mxn(r.iva)}</td></tr>` : '')
        : `<tr><td><label style="display:flex;gap:8px;align-items:center;margin:0;color:inherit;font-size:inherit;font-weight:400"><input type="checkbox" id="chkIva" class="chk" ${r.iva_pct > 0 ? 'checked' : ''}> Con IVA (16%) <span class="muted">· quítalo si paga en efectivo sin IVA</span></label></td><td class="r money">${mxn(r.iva)}</td></tr>`}
      <tr><td><b>Total</b></td><td class="r money">${mxn(r.total)}</td></tr>
      <tr><td>Pagado</td><td class="r money" style="color:var(--ok)">${mxn(r.pagado)}</td></tr>
      <tr><td><b>Saldo</b></td><td class="r money" style="color:${r.saldo > 0 ? 'var(--bad)' : 'var(--ok)'}">${mxn(r.saldo)}</td></tr></table>
    ${r.estado !== 'cancelada' ? '<div id="traslado"></div>' : ''}
    <h3>Pagos</h3>
    ${r.pagos.map(p => `<div class="row" style="cursor:default"><div class="grow"><div class="t">${mxn(p.monto)} <span class="badge">${esc(p.tipo)}</span></div>
      <div class="s">${fecha(p.fecha)}${p.nota ? ' · ' + esc(p.nota) : ''}</div></div>
      <select data-forma="${p.id}" style="width:auto" title="Forma de pago"><option value="">Forma: sin especificar</option>
        <option value="efectivo" ${p.forma === 'efectivo' ? 'selected' : ''}>Efectivo</option><option value="transferencia" ${p.forma === 'transferencia' ? 'selected' : ''}>Transferencia</option></select>
      <button class="btn small danger" data-delpago="${p.id}">Quitar</button></div>`).join('') || '<p class="muted">Sin pagos registrados.</p>'}
    ${r.estado !== 'cancelada' ? `<form id="fPago" class="f2" style="margin-top:8px">
      <div><label>Monto</label><input name="monto" type="number" step="0.01" min="0.01" required></div>
      <div><label>Tipo</label><select name="tipo"><option value="pago">Pago</option><option value="anticipo">Anticipo</option></select></div>
      <div><label>Forma de pago</label><select name="forma"><option value="efectivo">Efectivo</option><option value="transferencia">Transferencia</option></select></div><div></div>
      <div style="grid-column:1/-1"><button class="btn small primary" type="submit">Registrar pago</button>
        ${r.saldo > 0 ? `<button class="btn small" type="button" id="liquidar">Liquidar saldo (${mxn(r.saldo)})</button>` : ''}</div></form>` : ''}
    ${r.estado !== 'cancelada' ? `<h3>Factura</h3>
    <form id="fFactura" class="f2"><div style="grid-column:1/-1"><label style="display:flex;gap:8px;align-items:center;margin:0;color:inherit;font-size:inherit;font-weight:600"><input type="checkbox" name="facturada" class="chk" ${r.facturada ? 'checked' : ''}> Se generó factura a este cliente</label></div>
      <div><label>Folio de la factura (opcional)</label><input name="factura_folio" value="${esc(r.factura_folio || '')}" placeholder="Ej. A-123"></div>
      <div style="align-self:end"><button class="btn small" type="submit">Guardar factura</button></div></form>
    ${r.facturada && !(r.iva_pct > 0) ? '<p class="muted" style="color:var(--warn)">⚠ Marcaste factura, pero esta renta está sin IVA.</p>' : ''}` : ''}
    <h3>Cargo adicional y notas</h3>
    <form id="fExtra" class="f2"><div><label>Monto ($)</label><input name="extra" type="number" step="0.01" value="${r.extra}"></div>
      <div><label>Concepto</label><input name="extra_concepto" value="${esc(r.extra_concepto || '')}" placeholder="Traslado, daño, retraso…"></div>
      <div style="grid-column:1/-1"><label>Notas</label><textarea name="notas" rows="2">${esc(r.notas || '')}</textarea></div>
      <div style="grid-column:1/-1"><button class="btn small" type="submit">Guardar</button></div></form>
    ${tiposEq.length ? `<h3>Equipo entregado</h3>
      <p class="muted">Marca lo que realmente salió con esta renta y cuántas piezas. Esto define la <b>utilización</b> y el <b>inventario en renta</b>; la cantidad de arriba es solo para el precio.</p>
      <div id="equipoLista">${tiposEq.map(t => {
        const c = (r.equipo.find(e => e.tipo === t.tipo) || {}).cantidad || 0;
        return `<div class="pick" data-tipo="${esc(t.tipo)}"><input type="checkbox" class="chk" ${c ? 'checked' : ''} aria-label="${esc(t.tipo)}">
          ${t.foto ? `<img class="thumb" src="${t.foto}" alt="">` : '<div class="thumb"></div>'}
          <div class="grow"><div class="t">${esc(t.tipo)}</div></div>
          <div><input class="q" type="number" min="1" max="999" value="${c || ''}" placeholder="0" ${c ? '' : 'disabled'}></div></div>`;
      }).join('')}</div>
      <div style="margin-top:8px"><button class="btn small primary" id="guardarEquipo">Guardar equipo entregado</button></div>` : ''}
    <div class="actions">
      ${r.estado === 'apartada' ? '<button class="btn primary" id="entregar">Marcar entregada</button>' : ''}
      ${r.estado === 'activa' ? '<button class="btn primary" id="devolver">Registrar devolución</button>' : ''}
      ${r.estado === 'activa' ? '<button class="btn" type="button" id="extender">➕ Extender renta</button>' : ''}
      ${r.estado !== 'cancelada' ? `<a class="btn" id="notaServicio" href="/api/rentas/${r.id}/nota-servicio" target="_blank" rel="noopener">🧾 Nota de servicio${r.nota_folio ? ` ${esc(r.nota_folio)}` : ''}</a>` : ''}
      ${r.estado !== 'cancelada' && waNota ? `<a class="btn" id="notaWa" href="${waNota}" target="_blank" rel="noopener">📲 Nota por WhatsApp</a>` : ''}
      ${r.estado !== 'cancelada' && enlaceNotaPdf ? '<button class="btn" type="button" id="copiarNota">Copiar nota</button>' : ''}
      ${wa ? `<a class="btn" href="${wa}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
      <button class="btn" type="button" id="copiarMsgRenta">Copiar mensaje</button>
      ${r.estado === 'apartada' || r.estado === 'activa' ? '<button class="btn danger" id="cancelar">Cancelar renta</button>' : ''}
    </div>`);
  const reabrir = () => { abrirRenta(id); refrescar(); };
  if ($('#traslado', dlg)) seccionTraslado($('#traslado', dlg), 'r', id);
  // La primera vez se asigna el folio NS-####: al volver de la pestaña del PDF se refresca la ficha para mostrarlo.
  const nota = $('#notaServicio', dlg);
  if (nota && !r.nota_folio) nota.addEventListener('click', () => setTimeout(() => abrirRenta(id), 2500));
  const accion = (sel, fn) => { const el = $(sel, dlg); if (el) el.onclick = () => act(async () => { await fn(); reabrir(); }); };
  accion('#entregar', () => api('POST', `/api/rentas/${id}/entregar`, {}));
  accion('#devolver', () => api('POST', `/api/rentas/${id}/devolver`, {}));
  const btnExtender = $('#extender', dlg);
  if (btnExtender) btnExtender.onclick = () => extenderRenta(r);
  accion('#cancelar', async () => { if (!confirm('¿Cancelar esta renta? Las piezas quedarán libres. Si viene de una cotización, esta pasará a "No contratada".')) throw new Error('Cancelación abortada'); await api('POST', `/api/rentas/${id}/cancelar`, {}); });
  accion('#liquidar', () => api('POST', `/api/rentas/${id}/pagos`, { monto: r.saldo, tipo: 'pago', nota: 'Liquidación', forma: $('#fPago', dlg).elements.forma.value }));
  $('#copiarMsgRenta', dlg).onclick = () => copiarTexto(msg);
  const copiarNota = $('#copiarNota', dlg);
  if (copiarNota) copiarNota.onclick = () => copiarTexto(msgNota);
  const notaWa = $('#notaWa', dlg); // la primera vez el enlace asigna el folio NS-####: se refresca la ficha para mostrarlo
  if (notaWa && !r.nota_folio) notaWa.addEventListener('click', () => setTimeout(() => abrirRenta(id), 2500));
  const sucRenta = $('#sucRenta', dlg);
  if (sucRenta) sucRenta.onchange = () => act(async () => { await api('PATCH', `/api/rentas/${id}`, { sucursal: sucRenta.value }); toast(`Renta movida a ${sucRenta.value}`); reabrir(); });
  const chkIva = $('#chkIva', dlg);
  if (chkIva) chkIva.onchange = () => act(async () => { await api('PATCH', `/api/rentas/${id}`, { iva_pct: chkIva.checked ? 16 : 0 }); toast(chkIva.checked ? 'IVA agregado' : 'Sin IVA'); reabrir(); });
  $$('[data-forma]', dlg).forEach(s => s.onchange = () => act(async () => { await api('PATCH', `/api/pagos/${s.dataset.forma}`, { forma: s.value }); toast('Forma de pago actualizada'); reabrir(); }));
  const fFactura = $('#fFactura', dlg);
  if (fFactura) fFactura.onsubmit = e => { e.preventDefault(); act(async () => { await api('PATCH', `/api/rentas/${id}`, { facturada: fFactura.elements.facturada.checked, factura_folio: fFactura.elements.factura_folio.value }); toast('Factura guardada'); reabrir(); }); };
  $$('[data-delpago]', dlg).forEach(b => b.onclick = () => act(async () => { if (confirm('¿Quitar este pago?')) { await api('DELETE', `/api/pagos/${b.dataset.delpago}`); reabrir(); } }));
  const fPago = $('#fPago', dlg);
  if (fPago) fPago.onsubmit = e => { e.preventDefault(); const f = new FormData(fPago); act(async () => { await api('POST', `/api/rentas/${id}/pagos`, { monto: f.get('monto'), tipo: f.get('tipo'), forma: f.get('forma') }); reabrir(); }); };
  $('#fExtra', dlg).onsubmit = e => { e.preventDefault(); const f = new FormData(e.target); act(async () => { await api('PATCH', `/api/rentas/${id}`, Object.fromEntries(f)); toast('Guardado'); reabrir(); }); };
  const lista = $('#equipoLista', dlg);
  if (lista) {
    $$('.pick', lista).forEach(fila => {
      const chk = $('.chk', fila), q = $('.q', fila);
      chk.onchange = () => { // al marcar, propone lo cotizado (o 1); al desmarcar, la cantidad queda en blanco
        q.disabled = !chk.checked;
        q.value = chk.checked ? (q.value || (r.grupos.find(g => g.tipo === fila.dataset.tipo) || {}).cantidad || 1) : '';
      };
    });
    $('#guardarEquipo', dlg).onclick = () => act(async () => {
      const items = $$('.pick', lista).map(fila => ({ tipo: fila.dataset.tipo, cantidad: $('.chk', fila).checked ? parseInt($('.q', fila).value, 10) || 0 : 0 }));
      await api('PATCH', `/api/rentas/${id}/equipo`, { items });
      toast('Equipo entregado guardado'); reabrir();
    });
  }
}

// Extender una renta ya entregada: el cliente pide más días. Muestra cómo queda el total antes de guardar.
function extenderRenta(r) {
  const andamios = r.grupos.filter(g => g.categoria === 'andamio');
  const nAnd = andamios.reduce((s, g) => s + g.cantidad, 0);
  const precioActual = andamios.length ? andamios[0].precio_dia : 0;
  const sumaDiasF = (f, n) => { const d = new Date(`${f}T00:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
  abrirDlg(`${dlgHead(`Extender ${esc(r.folio)}`)}
    <p class="muted">${esc(r.cliente_nombre)} · termina el ${fecha(r.fecha_fin)} (${r.dias} día${r.dias > 1 ? 's' : ''}) · total actual ${mxn(r.total)}</p>
    <form id="fExt">
      <label>Días adicionales</label><input name="dias_extra" type="number" min="1" max="365" value="1" required>
      <p class="muted" id="extFin" style="margin:4px 0 0"></p>
      <h3>Precio</h3>
      <label style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="radio" name="modo" value="mismo" class="chk" checked> Mismo precio por día <span class="muted">(${mxn(precioActual)} por andamio)</span></label>
      <label style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="radio" name="modo" value="tabulador" class="chk"> Tabulador para el total de días <span class="muted" id="pTab"></span></label>
      <label style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="radio" name="modo" value="manual" class="chk"> Otro precio por andamio por día
        <input name="precio_andamio_dia" type="number" step="0.01" min="0" style="width:110px" placeholder="$"></label>
      <div class="total"><div class="muted">TOTAL DE LA RENTA</div><div class="n" id="extTotal">$0</div><div class="muted" id="extDet"></div></div>
      <p class="error" id="extErr"></p>
      <div class="actions"><button class="btn primary" type="submit" id="extOk">Extender renta</button><button class="btn" type="button" id="extVolver">Volver</button></div>
    </form>`);
  const form = $('#fExt', dlg);
  const val = n => form.elements[n].value;
  const modo = () => form.querySelector('input[name="modo"]:checked').value;
  function calc() {
    const extra = Math.max(1, parseInt(val('dias_extra'), 10) || 1), nuevos = r.dias + extra;
    const pTab = AR.precioAndamioPorDia(nuevos, nAnd || 1);
    $('#pTab', dlg).textContent = `(${mxn(pTab)} por andamio por día, ${nuevos} días)`;
    const m = modo(); let pAnd = precioActual;
    if (m === 'tabulador') pAnd = pTab;
    if (m === 'manual') pAnd = Number(val('precio_andamio_dia')) || 0;
    const otros = r.grupos.filter(g => g.categoria !== 'andamio').reduce((s, g) => s + g.cantidad * g.precio_dia, 0);
    const sub = (nAnd * pAnd + otros) * nuevos;
    const iva = Math.round((sub + r.extra + (r.servicios || 0)) * (r.iva_pct || 0)) / 100;
    const total = sub + r.extra + (r.servicios || 0) + iva;
    $('#extFin').textContent = `Nueva fecha de fin: ${fecha(sumaDiasF(r.fecha_inicio, nuevos))} (${nuevos} días en total)`;
    $('#extTotal').textContent = mxn(total);
    $('#extDet').textContent = `${total >= r.total ? '+' : ''}${mxn(total - r.total)} sobre lo actual · saldo después: ${mxn(total - r.pagado)}`;
    // Con un precio que dejaría el total por debajo de lo que ya se cobraba, no se permite guardar.
    const baja = total < r.total;
    $('#extOk').disabled = baja;
    $('#extErr').textContent = baja ? 'Con ese precio el total bajaría. Usa el mismo precio por día o uno más alto.' : '';
  }
  form.oninput = form.onchange = calc;
  calc();
  $('#extVolver', dlg).onclick = () => abrirRenta(r.id);
  form.onsubmit = async e => {
    e.preventDefault();
    const body = { dias_extra: Number(val('dias_extra')), modo: modo(), precio_andamio_dia: val('precio_andamio_dia'), forzar: !!form.dataset.forzar };
    try {
      await api('POST', `/api/rentas/${r.id}/extender`, body);
      toast('Renta extendida'); abrirRenta(r.id); refrescar();
    } catch (err) {
      $('#extErr').textContent = err.message;
      if (/^Conflicto/.test(err.message)) { // otra renta necesita las piezas: se puede extender de todos modos
        form.dataset.forzar = '1'; $('#extOk').textContent = 'Extender de todos modos';
      }
    }
  };
}

async function nuevaRenta() {
  const clientes = await api('GET', '/api/clientes');
  const st = { tipos: [], fetchId: 0 };
  abrirDlg(`${dlgHead('Nueva renta')}
    <form id="fNueva">
      <label>Sucursal</label>
      <select name="sucursal" required>${SUCURSALES.map(s => `<option ${s === (sucursalRentas !== 'todas' ? sucursalRentas : ultimaSucursal()) ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <label>Cliente</label>
      <select name="cliente_id"><option value="">➕ Cliente nuevo</option>${clientes.map(c => `<option value="${c.id}">${esc(c.nombre)}${c.telefono ? ' · ' + esc(c.telefono) : ''}</option>`).join('')}</select>
      <div id="nuevoCli" class="f2"><div><label>Nombre</label><input name="cnombre"></div><div><label>Teléfono / WhatsApp</label><input name="ctel" inputmode="tel"></div></div>
      <div class="f2"><div><label>Inicio</label><input name="fecha_inicio" type="date" value="${hoyStr()}" required></div>
        <div><label>Días de renta</label><input name="dias" type="number" min="1" max="365" value="5" required></div></div>
      <div class="f2"><div><label>Estatus</label><select name="estado"><option value="activa">Entrega inmediata (en obra)</option><option value="apartada">Apartar para esa fecha</option></select></div>
        <div><label>Dirección de entrega</label><input name="direccion"></div></div>
      <h3>Piezas <span id="dispInfo" class="muted"></span></h3>
      <div id="tipos"><p class="muted">Cargando…</p></div>
      <div class="f2"><div><label>Cargo adicional ($)</label><input name="extra" type="number" step="0.01" value="0"></div>
        <div><label>Concepto</label><input name="extra_concepto" placeholder="Traslado, etc."></div></div>
      <label>Notas</label><textarea name="notas" rows="2"></textarea>
      <label style="display:flex;gap:8px;align-items:center;margin-top:12px"><input type="checkbox" name="iva" style="width:auto"> Agregar IVA (16%)</label>
      <div class="total"><div class="muted">TOTAL ESTIMADO</div><div class="n" id="totalPrev">$0</div><div class="muted" id="totalDet"></div></div>
      <p class="error" id="nrErr"></p>
      <div class="actions"><button class="btn primary" type="submit">Guardar renta</button><button class="btn x" type="button">Cancelar</button></div>
    </form>`);
  const form = $('#fNueva');
  const val = n => form.elements[n].value;
  const toggleCli = () => { $('#nuevoCli').hidden = !!val('cliente_id'); };
  form.elements.cliente_id.onchange = toggleCli; toggleCli();

  function recalc() {
    const dias = Math.max(1, parseInt(val('dias'), 10) || 1);
    const filas = $$('.pick[data-tipo]', form).map(el => ({ el, t: st.tipos.find(x => x.tipo === el.dataset.tipo), q: parseInt($('.q', el).value, 10) || 0 }));
    const nAndamios = filas.filter(f => f.t.categoria === 'andamio').reduce((s, f) => s + f.q, 0);
    let sub = 0;
    for (const { el, t, q } of filas) {
      const auto = t.categoria === 'andamio' ? AR.precioAndamioPorDia(dias, nAndamios || 1) : t.renta_dia;
      const inp = $('.p', el); inp.placeholder = auto;
      const precio = inp.value !== '' ? Number(inp.value) : auto;
      sub += q * precio * dias;
    }
    const extra = Number(val('extra')) || 0;
    const iva = form.elements.iva.checked ? Math.round((sub + extra) * 16) / 100 : 0;
    $('#totalPrev').textContent = mxn(sub + extra + iva);
    $('#totalDet').textContent = `${mxn(sub)} de renta por ${dias} día${dias > 1 ? 's' : ''}${extra ? ` + ${mxn(extra)} adicional` : ''}${iva ? ` + ${mxn(iva)} de IVA` : ''}`;
  }
  async function cargarTipos() {
    const my = ++st.fetchId;
    const ini = val('fecha_inicio'), dias = Math.max(1, parseInt(val('dias'), 10) || 1);
    if (!ini) return;
    const suc = val('sucursal');
    const tipos = await act(() => api('GET', `/api/tipos?inicio=${ini}&dias=${dias}&sucursal=${encodeURIComponent(suc)}`));
    if (!tipos || my !== st.fetchId) return;
    const previos = Object.fromEntries($$('.pick[data-tipo]', form).map(el => [el.dataset.tipo, [$('.q', el).value, $('.p', el).value]]));
    st.tipos = tipos.filter(t => t.operativos > 0);
    $('#dispInfo').textContent = `(disponibles en ${suc} del ${fechaCorta(ini)} al ${fechaCorta(addDias(ini, dias))})`;
    $('#tipos').innerHTML = st.tipos.map(t => `<div class="pick" data-tipo="${esc(t.tipo)}">
      ${t.foto ? `<img class="thumb" src="${t.foto}" alt="">` : '<div class="thumb"></div>'}
      <div class="grow"><div class="t">${esc(t.tipo)}</div><div class="s ${t.disponibles ? '' : 'err'}">${t.disponibles} disponible${t.disponibles === 1 ? '' : 's'}</div></div>
      <div><label style="margin:0">Cant.</label><input class="q" type="number" min="0" max="${t.disponibles}" value="${previos[t.tipo]?.[0] || 0}"></div>
      <div><label style="margin:0">$/día</label><input class="p" type="number" step="0.01" min="0" value="${previos[t.tipo]?.[1] || ''}"></div></div>`).join('');
    $$('#tipos input', form).forEach(i => i.oninput = recalc);
    recalc();
  }
  const addDias = (s, n) => { const d = new Date(`${s}T00:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
  ['fecha_inicio', 'dias', 'sucursal'].forEach(n => form.elements[n].addEventListener('change', () => { cargarTipos(); }));
  form.elements.extra.oninput = recalc; form.elements.dias.oninput = recalc; form.elements.iva.onchange = recalc;
  await cargarTipos();

  form.onsubmit = async e => {
    e.preventDefault();
    const items = $$('.pick[data-tipo]', form).map(el => ({ tipo: el.dataset.tipo, cantidad: parseInt($('.q', el).value, 10) || 0, precio_dia: $('.p', el).value }));
    recordarSucursal(val('sucursal'));
    const body = {
      sucursal: val('sucursal'), cliente_id: val('cliente_id') || null, cliente: { nombre: val('cnombre'), telefono: val('ctel') },
      fecha_inicio: val('fecha_inicio'), dias: Number(val('dias')), estado: val('estado'), direccion: val('direccion'),
      extra: val('extra'), extra_concepto: val('extra_concepto'), notas: val('notas'), items, iva_pct: form.elements.iva.checked ? 16 : 0,
    };
    try { const r = await api('POST', '/api/rentas', body); dlg.close(); toast(`Renta ${r.folio} creada`); ir('rentas'); abrirRenta(r.id); }
    catch (err) { $('#nrErr').textContent = err.message; }
  };
}

// ---------- Inventario ----------
// Cada pieza es de una sucursal (Toluca o Ensenada). "Todas" suma las dos.
let sucursalInv = 'todas';
const qSucInv = (pre = '&') => (sucursalInv === 'todas' ? '' : `${pre}sucursal=${encodeURIComponent(sucursalInv)}`);
async function vInventario() {
  const tipos = (await api('GET', `/api/tipos${qSucInv('?')}`)).filter(t => sucursalInv === 'todas' || t.total > 0);
  $('#main').innerHTML = `<div class="toolbar"><h2 style="margin:0">Inventario</h2>
      <select id="sucInv" style="width:auto" title="Sucursal"><option value="todas">Todas las sucursales</option>${SUCURSALES.map(s => `<option value="${s}" ${s === sucursalInv ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    ${tipos.length ? '' : `<p class="muted">${esc(sucursalInv)} todavía no tiene piezas. Abre un tipo en "Todas las sucursales" y usa "Mover piezas".</p>`}
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr))">
    ${tipos.map(t => `<div class="card" data-tipo="${esc(t.tipo)}" style="cursor:pointer"><div class="row" style="border:0;padding:0;cursor:pointer">
      ${t.foto ? `<img class="thumb" src="${t.foto}" alt="">` : '<div class="thumb"></div>'}
      <div class="grow"><div class="t">${esc(t.tipo)}</div><div class="s">${t.total} piezas${sucursalInv === 'todas' ? ` · Toluca ${t.porSucursal.Toluca} · Ensenada ${t.porSucursal.Ensenada}` : ''}</div></div></div>
      <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap"><span class="badge ok">${t.disponibles} libres hoy</span>
        <span class="badge info">${t.rentados} en renta</span>${t.mantenimiento ? `<span class="badge warn">${t.mantenimiento} mantenimiento</span>` : ''}${t.baja ? `<span class="badge">${t.baja} baja</span>` : ''}</div></div>`).join('')}</div>
    ${tipos.length ? sumaInventario(tipos) : ''}`;
  $$('[data-tipo]', $('#main')).forEach(c => c.onclick = () => act(() => abrirTipo(c.dataset.tipo)));
  $('#sucInv').onchange = e => { sucursalInv = e.target.value; refrescar(); };
}
// Suma de las tarjetas del inventario (de la sucursal elegida): piezas, libres hoy, en renta, mantenimiento y baja,
// con el desglose andamios / accesorios.
function sumaInventario(tipos) {
  const s = (k, cat) => tipos.filter(t => !cat || t.categoria === cat).reduce((a, t) => a + (Number(t[k]) || 0), 0);
  const fila = (nombre, cat, fuerte) => `<tr${fuerte ? ' style="background:#fdf1f6;font-weight:700"' : ''}><td>${nombre}</td><td class="r">${s('total', cat)}</td>
    <td class="r" style="color:var(--ok)">${s('disponibles', cat)}</td><td class="r">${s('rentados', cat)}</td><td class="r">${s('mantenimiento', cat)}</td><td class="r">${s('baja', cat)}</td></tr>`;
  return `<div class="card tabla-scroll" style="margin-top:14px;border-top:3px solid var(--pink)"><h3 style="margin-top:0">SUMA${sucursalInv === 'todas' ? '' : ` · ${esc(sucursalInv)}`}</h3>
    <table><thead><tr><th></th><th class="r">Piezas</th><th class="r">Libres hoy</th><th class="r">En renta</th><th class="r">Mantenimiento</th><th class="r">Baja</th></tr></thead>
    <tbody>${fila('Andamios', 'andamio')}${fila('Accesorios', 'accesorio')}${fila('Total', null, true)}</tbody></table></div>`;
}
async function abrirTipo(tipo) {
  const qt = encodeURIComponent(tipo);
  const [activos, enCampo] = await Promise.all([api('GET', `/api/activos?tipo=${qt}${qSucInv()}`), api('GET', `/api/equipo-en-campo?tipo=${qt}${qSucInv()}`)]);
  const totalCampo = enCampo.reduce((s, x) => s + x.cantidad, 0);
  const otra = s => (s === 'Toluca' ? 'Ensenada' : 'Toluca');
  const deDefault = sucursalInv === 'todas' ? 'Toluca' : sucursalInv;
  abrirDlg(`${dlgHead(`${esc(tipo)}${sucursalInv === 'todas' ? '' : ` · ${esc(sucursalInv)}`}`)}<p class="muted">${activos.length} piezas. Cambia el estado de una pieza si está en mantenimiento o fuera de servicio, o su sucursal si se mandó a otra ciudad.</p>
    <h3 style="margin-top:6px">Mover piezas a otra sucursal</h3>
    <form id="fMover" class="f2"><div><label>Cantidad</label><input name="cantidad" type="number" min="1" value="1" required></div>
      <div><label>De → a</label><select name="de">${SUCURSALES.map(s => `<option value="${s}" ${s === deDefault ? 'selected' : ''}>${s} → ${otra(s)}</option>`).join('')}</select></div>
      <div style="grid-column:1/-1"><button class="btn small primary" type="submit">Mover piezas</button> <span class="muted">Solo se mueven piezas disponibles que no estén en una renta vigente.</span></div></form>
    <h3 style="margin-top:6px">En campo ahora: ${totalCampo}</h3>
    ${enCampo.map(x => `<div class="pick"><div class="grow"><div class="t">${esc(x.cliente)} <span class="muted">${esc(x.folio)}</span> ${badgeSuc(x.sucursal)}</div>
      <div class="s">Regresa el ${fecha(x.fecha_fin)}</div></div><div>${x.vencida ? '<span class="badge bad">Vencida</span> ' : ''}<span class="money">${x.cantidad}</span></div></div>`).join('') || '<p class="muted">Ninguna pieza de este tipo está en renta.</p>'}
    <p class="muted" style="margin-top:6px">Se calcula con el <b>equipo entregado</b> de cada renta activa.</p>
    <h3>Piezas</h3>
    ${activos.map(a => `<div class="pick"><div class="grow"><div class="t">${esc(a.codigo)}</div>
      <div class="s">${a.en_renta ? `En renta · ${esc(a.en_renta.nombre)} (${esc(a.en_renta.folio)})` : esc(a.ubicacion || '')}</div></div>
      <select data-suc="${a.id}" style="width:120px" title="Sucursal">${SUCURSALES.map(s => `<option ${a.sucursal === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <select data-act="${a.id}" style="width:150px">${['Disponible', 'Mantenimiento', 'Baja'].map(e => `<option ${a.estado === e ? 'selected' : ''}>${e}</option>`).join('')}</select></div>`).join('')}
    <form id="fAlta" class="f2" style="margin-top:14px"><div><label>Agregar pieza: código</label><input name="codigo" required placeholder="AR-AN-PL-031"></div>
      <div><label>Sucursal</label><select name="sucursal">${SUCURSALES.map(s => `<option ${s === deDefault ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div style="align-self:end"><button class="btn primary" type="submit">Agregar</button></div></form>`);
  $$('[data-act]', dlg).forEach(s => s.onchange = () => act(async () => { await api('PATCH', `/api/activos/${s.dataset.act}`, { estado: s.value }); toast('Actualizado'); refrescar(); }));
  $$('[data-suc]', dlg).forEach(s => s.onchange = () => act(async () => { await api('PATCH', `/api/activos/${s.dataset.suc}`, { sucursal: s.value }); toast(`Pieza movida a ${s.value}`); refrescar(); }));
  $('#fMover', dlg).onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target), de = f.get('de'), n = Number(f.get('cantidad'));
    act(async () => { await api('POST', '/api/activos/mover', { tipo, de, a: otra(de), cantidad: n }); toast(`${n} pieza${n === 1 ? '' : 's'} movida${n === 1 ? '' : 's'} a ${otra(de)}`); abrirTipo(tipo); refrescar(); });
  };
  $('#fAlta', dlg).onsubmit = e => { e.preventDefault(); const f = new FormData(e.target); act(async () => { await api('POST', '/api/activos', { codigo: f.get('codigo'), tipo, sucursal: f.get('sucursal') }); toast('Pieza agregada'); abrirTipo(tipo); refrescar(); }); };
}

// ---------- Clientes ----------
// Filtro de sucursal: un cliente aparece en las sucursales donde ha rentado o cotizado, con las rentas y saldos de esa ciudad.
// Los clientes sin rentas ni cotizaciones solo aparecen en "Todas".
let sucursalCli = 'todas';
async function vClientes() {
  const todosC = await api('GET', '/api/clientes');
  const cs = sucursalCli === 'todas' ? todosC
    : todosC.filter(c => (c.sucursales || []).includes(sucursalCli)).map(c => ({ ...c, ...c.porSucursal[sucursalCli] }));
  const sinSucursal = todosC.filter(c => !(c.sucursales || []).length).length;
  const p = paretoClientes(cs);
  const fila = c => `<div class="row" data-cli="${c.id}"><div class="grow"><div class="t">${c.lugar ? `<span class="muted">${c.lugar}.</span> ` : ''}${esc(c.nombre)} ${badgeTipo(c.tipo)} ${(c.sucursales || []).map(badgeSuc).join(' ')}</div>
      <div class="s">${c.rentas} renta${c.rentas === 1 ? '' : 's'} · ${esc(c.telefono || 'Sin teléfono')}</div></div>
      <div style="text-align:right"><div class="money">${mxn(c.venta)}</div>${c.lugar ? `<div class="s">${pct(c.pct)} · acum. ${pct(c.acumulado)}</div>` : ''}
        ${Math.abs(c.total - c.venta) > 0.5 ? `<div class="s">Cliente paga ${mxn(c.total)}</div>` : ''}${c.saldo > 0 ? `<div class="money" style="color:var(--bad);font-size:.85rem">Debe ${mxn(c.saldo)}</div>` : ''}</div></div>`;
  const grupo = (titulo, lista) => (lista.length ? `<div class="grupo-cli"><span>${titulo}</span><span>${lista.length} cliente${lista.length === 1 ? '' : 's'}</span></div>${lista.map(fila).join('')}` : '');
  $('#main').innerHTML = `<div class="toolbar"><h2 style="margin:0">Clientes</h2>
      <select id="sucCli" style="width:auto" title="Sucursal"><option value="todas">Todas las sucursales</option>${SUCURSALES.map(s => `<option value="${s}" ${s === sucursalCli ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <span class="spacer"></span><button id="nuevoCliente" class="btn primary">+ Nuevo cliente</button></div>
    ${sucursalCli !== 'todas' && sinSucursal ? `<p class="muted">${sinSucursal} cliente${sinSucursal === 1 ? '' : 's'} sin rentas ni cotizaciones solo aparece${sinSucursal === 1 ? '' : 'n'} en "Todas las sucursales".</p>` : ''}
    <p class="muted">Venta sin IVA de todas las rentas no canceladas, igual que en el P&amp;L (Ensenada: solo tu 60%).</p>
    <div class="card">${grupo(`Hacen el ${CORTE_PARETO}% de tus ventas`, p.principales)}${grupo('El resto de tus ventas', p.resto)}${grupo('Sin ventas todavía', p.sinVenta)
      || (cs.length ? '' : '<p class="muted">No hay clientes en esta vista.</p>')}</div>
    <div id="paretoCli" style="margin-top:14px"></div>
    <div id="tiposCli" style="margin-top:14px"></div>`;
  pintarPareto('#paretoCli', p);
  pintarTiposCliente('#tiposCli', cs);
  $('#sucCli').onchange = e => { sucursalCli = e.target.value; refrescar(); };
  const form = c => { abrirDlg(`${dlgHead(c ? 'Editar cliente' : 'Nuevo cliente')}<form id="fCli">
      <label>Nombre</label><input name="nombre" required value="${esc(c?.nombre || '')}">
      <label>Teléfono / WhatsApp</label><input name="telefono" inputmode="tel" value="${esc(c?.telefono || '')}">
      <label>Tipo de cliente</label><select name="tipo">${[['', 'Sin clasificar'], ['B2B', 'B2B · Empresa'], ['B2C', 'B2C · Particular']].map(([v, t]) => `<option value="${v}" ${v === (c?.tipo || '') ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <label>Dirección habitual</label><input name="direccion" value="${esc(c?.direccion || '')}">
      <label>Notas</label><textarea name="notas" rows="2">${esc(c?.notas || '')}</textarea>
      <div class="actions"><button class="btn primary" type="submit">Guardar</button></div></form>`);
    $('#fCli', dlg).onsubmit = e => { e.preventDefault(); const body = Object.fromEntries(new FormData(e.target));
      act(async () => { await api(c ? 'PATCH' : 'POST', c ? `/api/clientes/${c.id}` : '/api/clientes', body); dlg.close(); toast('Guardado'); refrescar(); }); };
  };
  $('#nuevoCliente').onclick = () => form(null);
  $$('[data-cli]').forEach(el => el.onclick = () => form(cs.find(c => c.id === Number(el.dataset.cli))));
}

// ---------- Reportes ----------
let periodo = 'todo';
function rango(p) {
  const n = new Date(), y = n.getFullYear(), m = n.getMonth();
  const f = d => d.toLocaleDateString('en-CA');
  if (/^\d{4}-\d{2}$/.test(p)) { const [a, b] = p.split('-').map(Number); return [`${p}-01`, f(new Date(a, b, 0))]; } // un mes elegido
  if (p === 'mes') return [f(new Date(y, m, 1)), f(new Date(y, m + 1, 0))];
  if (p === 'mespasado') return [f(new Date(y, m - 1, 1)), f(new Date(y, m, 0))];
  if (p === '30') return [f(new Date(n.getTime() - 29 * 86400000)), f(n)];
  if (p === 'anio') return [`${y}-01-01`, `${y}-12-31`];
  return ['2000-01-01', '2100-12-31'];
}

// Los gráficos se dibujan al ancho de la pantalla: se redibujan al girar el celular o cambiar el tamaño de la ventana.
let anchoPrevio = window.innerWidth, temporizadorRedibujo;
window.addEventListener('resize', () => {
  clearTimeout(temporizadorRedibujo);
  temporizadorRedibujo = setTimeout(() => {
    if (Math.abs(window.innerWidth - anchoPrevio) > 30 && ['resumen', 'cotizaciones', 'reportes', 'utilizacion', 'clientes'].includes(vista)) { anchoPrevio = window.innerWidth; refrescar(); }
  }, 300);
});
