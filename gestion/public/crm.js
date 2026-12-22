'use strict';
// Apartado CRM: a quién contactar hoy, en qué va cada venta y quién debe. Se carga ANTES de app.js;
// usa sus ayudantes ($, $$, esc, mxn, api, act, abrirDlg…) y los de cotizaciones.js al ejecutarse.
let filtroCrm = 'hoy', sucursalCrm = 'todas', busquedaCrm = '', crm = null;
const CLASE_VENTA = { sin_datos: '', sin_respuesta: 'warn', confirmar: 'warn', sin_fecha: 'info', fecha_confirmada: 'info', ganada: 'ok', perdida: '' };
const badgesCrm = f => `<span class="badge ${CLASE_VENTA[f.venta]}">${esc(crm.opciones.venta[f.venta])}</span>${f.equipo ? ` <span class="badge ${f.vencida ? 'bad' : 'info'}">${esc(f.equipo)}</span>` : ''}${
  f.pago ? ` <span class="badge ${f.pago === 'Pagado' ? 'ok' : f.pago === 'Sin pago' ? 'bad' : 'warn'}">${esc(f.pago)}</span>` : ''}`;
function proximoTxt(f) {
  if (!f.proximo) return '';
  const d = Math.round((new Date(`${f.proximo}T00:00:00`) - new Date(`${crm.hoy}T00:00:00`)) / 86400000);
  const t = d < -1 ? `Atrasado ${-d} días` : d === -1 ? 'Atrasado 1 día' : d === 0 ? 'Contactar hoy' : d === 1 ? 'Contactar mañana' : `Contactar ${fechaCorta(f.proximo)}`;
  return `<div style="font-size:.85rem;font-weight:600;color:var(--${d <= 0 ? 'bad' : 'muted'})">${t}</div>`;
}
const rowCrm = f => `<div class="row" data-crm="${f.tipo}${f.id}"><div class="grow"><div class="t">${esc(f.nombre)} <span class="muted">${esc(f.folio || '')}</span> ${badgeSuc(f.sucursal)}</div>
  <div style="margin:3px 0">${badgesCrm(f)}</div>
  <div class="s">${[fechaCorta(f.fecha), f.origen, f.motivo, f.nota].filter(Boolean).map(esc).join(' · ')}</div></div>
  <div style="text-align:right">${f.total ? `<div class="money">${mxn(f.total)}</div>` : ''}${f.saldo > 0.5 ? `<div class="money" style="color:var(--bad);font-size:.85rem">Debe ${mxn(f.saldo)}</div>` : ''}${proximoTxt(f)}</div></div>`;

async function vCrm() {
  crm = await api('GET', `/api/crm${sucursalCrm === 'todas' ? '' : `?sucursal=${encodeURIComponent(sucursalCrm)}`}`);
  const porClave = new Map(crm.filas.map(f => [f.tipo + f.id, f]));
  const al = Object.fromEntries(Object.entries(crm.alertas).map(([k, l]) => [k, l.map(c => porClave.get(c))]));
  const suma = (l, k) => l.reduce((s, f) => s + f[k], 0);
  const V = crm.opciones.venta;
  const seguimiento = crm.filas.filter(f => crm.opciones.conFecha.includes(f.venta));
  const cuenta = k => crm.filas.filter(f => f.venta === k).length;
  $('#main').innerHTML = `
    <div class="toolbar"><h2 style="margin:0">CRM</h2>
      <select id="sucCrm" style="width:auto" title="Sucursal"><option value="todas">Todas las sucursales</option>${SUCURSALES.map(s => `<option ${s === sucursalCrm ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <span class="spacer"></span><button id="cargarCrm" class="btn">Cargar clientes</button><button id="nuevoPros" class="btn primary">+ Nuevo prospecto</button></div>
    <div class="grid">
      ${stat(al.contactar.length, 'Por contactar hoy', al.contactar.length ? 'bad' : 'ok')}
      ${stat(mxn(suma(seguimiento, 'total')), `Cotizado sin cerrar (${seguimiento.length})`)}
      ${stat(mxn(suma(al.cobranza, 'saldo')), `Recolectado sin liquidar (${al.cobranza.length})`, al.cobranza.length ? 'bad' : 'ok')}
      ${stat(mxn(suma(al.expuestos, 'saldo')), `Entregado sin ningún pago (${al.expuestos.length})`, al.expuestos.length ? 'bad' : 'ok')}</div>
    <div class="toolbar" style="margin-top:14px"><button class="chip ${filtroCrm === 'hoy' ? 'on' : ''}" data-f="hoy">Pendientes de hoy</button>
      ${Object.entries(V).map(([k, n]) => `<button class="chip ${k === filtroCrm ? 'on' : ''}" data-f="${k}">${esc(n)} (${cuenta(k)})</button>`).join('')}
      <button class="chip ${filtroCrm === 'todas' ? 'on' : ''}" data-f="todas">Todas (${crm.filas.length})</button>
      <input id="buscarCrm" placeholder="Buscar por nombre, folio o teléfono" value="${esc(busquedaCrm)}" style="max-width:280px"></div>
    <div id="listaCrm"></div>`;
  const pintar = () => {
    const q = busquedaCrm.trim().toLowerCase(), qTel = q.replace(/\D/g, '');
    const coincide = f => !q || `${f.nombre} ${f.folio || ''} ${f.renta_folio || ''}`.toLowerCase().includes(q) || (qTel.length >= 4 && String(f.telefono || '').replace(/\D/g, '').includes(qTel));
    const seccion = (titulo, ayuda, l, vacio) => `<div class="card" style="margin-bottom:14px"><h3 style="margin-top:0">${titulo} (${l.length})</h3><p class="muted" style="margin:0">${ayuda}</p>
      ${l.map(rowCrm).join('') || `<p class="muted">${vacio}</p>`}</div>`;
    if (filtroCrm === 'hoy' && !q) {
      $('#listaCrm').innerHTML = seccion('Cobrar: ya recogiste el equipo', 'El equipo regresó y falta dinero. Es lo más urgente.', al.cobranza, 'Nadie te debe con el equipo recogido.')
        + seccion('En obra y sin ningún pago', 'El cliente tiene tu equipo y no ha pagado nada.', al.expuestos, 'Todos los equipos en obra tienen al menos un pago.')
        + seccion('Contactar hoy', 'Cotizaciones y prospectos con fecha de contacto cumplida, primero las más recientes.', al.contactar, 'No tienes contactos pendientes para hoy.');
    } else { // al buscar se revisa todo, sin importar el filtro
      const l = crm.filas.filter(f => coincide(f) && (q || filtroCrm === 'todas' || f.venta === filtroCrm));
      $('#listaCrm').innerHTML = `<div class="card">${l.map(rowCrm).join('') || '<p class="muted">No hay nada en esta vista.</p>'}</div>`;
    }
    $$('[data-crm]', $('#listaCrm')).forEach(el => el.onclick = () => { const f = porClave.get(el.dataset.crm); if (f.tipo === 'r') abrirRenta(f.id); else act(() => abrirCrm(f)); });
  };
  pintar();
  $$('[data-f]', $('#main')).forEach(b => b.onclick = () => { filtroCrm = b.dataset.f; busquedaCrm = ''; refrescar(); });
  $('#buscarCrm').oninput = e => { busquedaCrm = e.target.value; pintar(); };
  $('#sucCrm').onchange = e => { sucursalCrm = e.target.value; refrescar(); };
  $('#nuevoPros').onclick = () => act(() => abrirCrm(null));
  $('#cargarCrm').onclick = cargarClientesCrm;
}

const opcionesCrm = (lista, actual, vacio) => `<option value="">${vacio}</option>${lista.map(o => `<option ${o === actual ? 'selected' : ''}>${esc(o)}</option>`).join('')}`;

// Ficha de seguimiento. Sin argumento: prospecto nuevo. f.tipo 'c' = cotización, 'p' = prospecto sin cotizar.
async function abrirCrm(f) {
  const o = crm.opciones, esPros = !f || f.tipo === 'p', conRenta = !!f?.renta_id;
  const historial = f ? await api('GET', `/api/crm/${f.tipo}/${f.id}/historial`) : [];
  const estados = [...(esPros ? ['sin_datos'] : []), ...o.conFecha, 'perdida'];
  const tel = AR.normalizarTelefonoE164(f?.telefono || '');
  const saludo = f ? (conRenta && f.saldo > 0.5 ? `Hola ${f.nombre}, te escribimos de Andamios Rosas. Tienes un saldo pendiente de ${mxn(f.saldo)} de tu renta ${f.renta_folio}. ¿Cómo te queda mejor liquidarlo?`
    : f.folio ? `Hola ${f.nombre}, te escribimos de Andamios Rosas por tu cotización ${f.folio}. ¿Te la confirmo o tienes alguna duda?`
      : `Hola ${f.nombre}, te escribimos de Andamios Rosas. Para cotizarte necesito: cuántos andamios, cuántos días y la ubicación. ¿Me los compartes?`) : '';
  const wa = tel ? enlaceWhatsApp(tel.slice(1), saludo) : null;
  const motivoActual = o.motivos.includes(f?.motivo) ? f.motivo : '';
  // Una fecha ya cumplida no se propone: al guardar hay que decidir cuándo toca el siguiente contacto.
  const proximo = f?.proximo && f.proximo > crm.hoy ? f.proximo : '';
  abrirDlg(`${dlgHead(f ? `${f.folio ? `${esc(f.folio)} · ` : ''}${esc(f.nombre)}` : 'Nuevo prospecto')}
    ${f ? `<p>${badgeSuc(f.sucursal)} ${badgesCrm(f)}</p>${f.telefono ? `<p class="muted">📞 ${esc(f.telefono)}</p>` : ''}` : ''}
    ${conRenta ? `<p class="muted">Total ${mxn(f.total)} · Pagado ${mxn(f.pagado)} · <b style="color:var(--${f.saldo > 0.5 ? 'bad' : 'ok'})">Saldo ${mxn(f.saldo)}</b><br>Venta, equipo y pago se actualizan solos con lo que registres en la renta.</p>` : ''}
    <form id="fCrm">
      ${esPros ? `<div class="f2"><div><label>Nombre</label><input name="nombre" required maxlength="200" value="${esc(f?.nombre || '')}"></div>
        <div><label>Teléfono / WhatsApp</label><input name="telefono" inputmode="tel" value="${esc(f?.telefono || '')}"></div></div>
      <div class="f2"><div><label>Sucursal</label><select name="sucursal">${SUCURSALES.map(s => `<option ${s === (f?.sucursal || (sucursalCrm !== 'todas' ? sucursalCrm : ultimaSucursal())) ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
        <div><label>Zona o ciudad (opcional)</label><input name="zona" maxlength="100" value="${esc(f?.zona || '')}"></div></div>` : ''}
      ${conRenta ? '' : `<div class="f2"><div><label>Venta</label><select name="venta">${estados.map(k => `<option value="${k}" ${k === (f?.venta || 'sin_datos') ? 'selected' : ''}>${esc(o.venta[k])}</option>`).join('')}</select></div>
        <div id="cajaProximo"><label>Próximo contacto <span id="proxOpc"></span></label><input name="proximo_contacto" type="date" min="${crm.hoy}" value="${proximo}"></div>
        <div id="cajaMotivo"><label>Motivo de la pérdida</label><select name="motivo_perdida">${opcionesCrm(o.motivos, motivoActual, 'Elige…')}</select></div></div>
      <div id="atajos" class="toolbar" style="margin:8px 0 0">${[['Mañana', 1], ['En 3 días', 3], ['En 1 semana', 7]].map(([n, d]) => `<button type="button" class="chip" data-dias="${d}">${n}</button>`).join('')}</div>`}
      <div class="f2"><div><label>¿Cómo llegó?</label><select name="origen">${opcionesCrm(o.origenes, f?.origen, 'Sin identificar')}</select></div>
        <div><label>Segmento</label><select name="segmento">${opcionesCrm(o.segmentos, f?.segmento, 'Sin definir')}</select></div></div>
      <label>¿Qué pasó en este contacto?</label><textarea name="nota" rows="2" maxlength="1000" placeholder="Ej. Le marqué, decide el viernes"></textarea>
      <p class="error" id="crmErr"></p>
      <div class="actions"><button class="btn primary" type="submit">Guardar</button>
        ${wa ? `<a class="btn" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
        ${conRenta ? '<button class="btn" type="button" id="irRenta">Abrir renta y pagos</button>' : ''}
        ${f?.tipo === 'c' ? '<button class="btn" type="button" id="irCot">Abrir cotización</button>' : ''}
        ${f?.tipo === 'p' ? '<button class="btn" type="button" id="cotizarPros">Cotizar</button><button class="btn danger" type="button" id="borrarPros">Eliminar</button>' : ''}</div>
      ${!conRenta && f?.tipo === 'c' ? '<p class="muted">¿Ya confirmó fecha? Abre la cotización y usa <b>Convertir en renta</b>: así apartas el equipo.</p>' : ''}
    </form>
    ${historial.length ? `<h3>Historial</h3>${historial.map(h => `<div class="pick"><div class="grow"><div>${esc(h.nota || 'Cambio de estado')}</div>
      <div class="muted">${fecha(h.fecha)}${h.venta ? ` · ${esc(o.venta[h.venta] || h.venta)}` : ''}</div></div></div>`).join('')}` : ''}`);
  const form = $('#fCrm', dlg), el = form.elements;
  if (!conRenta) {
    const ajustar = () => {
      const v = el.venta.value, perdida = v === 'perdida', obligatoria = o.conFecha.includes(v);
      $('#cajaProximo', form).hidden = $('#atajos', form).hidden = perdida; $('#cajaMotivo', form).hidden = !perdida;
      el.proximo_contacto.required = obligatoria; el.motivo_perdida.required = perdida;
      $('#proxOpc', form).textContent = obligatoria ? '(obligatorio)' : '(opcional)';
    };
    el.venta.onchange = ajustar; ajustar();
    $$('[data-dias]', form).forEach(b => b.onclick = () => { el.proximo_contacto.value = sumaDias(crm.hoy, Number(b.dataset.dias)); });
  }
  form.onsubmit = async e => {
    e.preventDefault();
    try {
      await api('POST', !f ? '/api/crm/p' : `/api/crm/${f.tipo}/${f.id}`, Object.fromEntries(new FormData(form)));
      dlg.close(); toast('Guardado'); refrescar();
    } catch (err) { $('#crmErr', dlg).textContent = err.message; }
  };
  const clic = (sel, fn) => { const b = $(sel, dlg); if (b) b.onclick = () => act(fn); };
  clic('#irRenta', () => abrirRenta(f.renta_id));
  clic('#irCot', () => abrirCotizacion(f.id));
  clic('#cotizarPros', () => formularioCotizacion(null, f));
  clic('#borrarPros', async () => {
    if (!confirm(`¿Eliminar a ${f.nombre} del CRM? No se puede deshacer.`)) return;
    await api('DELETE', `/api/crm/p/${f.id}`); dlg.close(); toast('Prospecto eliminado'); refrescar();
  });
}

// ---------- Cargar clientes desde un CSV ----------
function leerCsv(t) { // comillas, comas y saltos de línea dentro de celdas
  const filas = [[]]; let celda = '', comillas = false;
  t = t.replace(/^\ufeff/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (comillas) { if (c !== '"') celda += c; else if (t[i + 1] === '"') { celda += '"'; i++; } else comillas = false; }
    else if (c === '"') comillas = true;
    else if (c === ',' || c === '\n') { filas.at(-1).push(celda.replace(/\r$/, '')); celda = ''; if (c === '\n') filas.push([]); }
    else celda += c;
  }
  filas.at(-1).push(celda);
  const [enc, ...resto] = filas.filter(f => f.some(x => x.trim()));
  return (resto || []).map(f => Object.fromEntries(enc.map((k, i) => [k, f[i] ?? ''])));
}
function cargarClientesCrm() {
  abrirDlg(`${dlgHead('Cargar clientes')}
    <p class="muted">Elige el archivo CSV de tu hoja de clientes. Primero verás qué cambiaría; nada se guarda hasta que confirmes. No toca rentas ni pagos, y si lo cargas dos veces no duplica.</p>
    <input type="file" id="csvCrm" accept=".csv,text/csv"><div id="previaCrm"></div>`);
  $('#csvCrm', dlg).onchange = e => act(async () => {
    const archivo = e.target.files[0]; if (!archivo) return;
    const filas = leerCsv(await archivo.text());
    const r = await api('POST', '/api/crm/importar', { filas });
    $('#previaCrm', dlg).innerHTML = `<h3>Esto es lo que se cargaría</h3>
      <table><tr><td>Filas en el archivo</td><td class="r">${r.filas}</td></tr><tr><td>Coinciden con cotizaciones del sistema</td><td class="r">${r.cotizaciones}</td></tr>
      <tr><td>Prospectos nuevos</td><td class="r">${r.prospectos}</td></tr><tr><td>Ya estaban cargados</td><td class="r">${r.yaEstaban}</td></tr></table>
      ${r.revisar.length ? `<h3>Revisa a mano (${r.revisar.length})</h3><div style="max-height:220px;overflow:auto">${r.revisar.map(x => `<div class="pick">${esc(x)}</div>`).join('')}</div>
        <button class="btn small" type="button" id="copiarRevisar" style="margin-top:8px">Copiar esta lista</button>` : ''}
      <div class="actions"><button class="btn primary" id="aplicarCrm">Guardar en el CRM</button></div>`;
    const cop = $('#copiarRevisar', dlg);
    if (cop) cop.onclick = () => copiarTexto(r.revisar.join('\n'), 'Lista copiada');
    $('#aplicarCrm', dlg).onclick = ev => act(async () => {
      ev.target.disabled = true;
      try { const g = await api('POST', '/api/crm/importar', { filas, aplicar: true }); dlg.close(); toast(`${g.cotizaciones + g.prospectos} clientes cargados`); refrescar(); }
      finally { ev.target.disabled = false; }
    });
  });
}
