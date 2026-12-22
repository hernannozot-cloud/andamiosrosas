'use strict';
// Sección "Traslado y gasolina" de la ficha de una cotización ('c') o una renta ('r').
const NOTA_MAPA = 'Datos © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> (ODbL) · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">reportar error</a>';

// Buscador + mapa para elegir un punto. alElegir({ lat, lng, lugar }) se llama en cada cambio.
function selectorPunto(caja, inicial, textoInicial, alElegir) {
  caja.innerHTML = `<label>Dirección, coordenadas o enlace de la ubicación</label>
    <div style="display:flex;gap:8px"><input class="tx" value="${esc(textoInicial || '')}" placeholder="Pega aquí lo que te mandaron por WhatsApp">
      <button class="btn small" type="button">Buscar</button></div>
    <div class="res"></div><p class="muted av" style="margin:6px 0">Toca el mapa o arrastra el pin para ajustar el punto exacto.</p>
    <div class="mapa"></div>`;
  const mapa = L.map($('.mapa', caja), { attributionControl: true }).setView(inicial ? [inicial.lat, inicial.lng] : [19.29, -99.65], inicial ? 15 : 10);
  mapa.attributionControl.setPrefix(false);
  // OpenStreetMap exige saber desde qué sitio se piden los mapas; se manda solo el dominio, no la página.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: NOTA_MAPA, referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(mapa);
  L.Icon.Default.imagePath = 'leaflet/images/';
  let pin = null;
  const poner = (p, centrar) => {
    if (!pin) { pin = L.marker([p.lat, p.lng], { draggable: true }).addTo(mapa); pin.on('dragend', () => { const q = pin.getLatLng(); alElegir({ lat: q.lat, lng: q.lng, lugar: null }); }); }
    else pin.setLatLng([p.lat, p.lng]);
    if (centrar) mapa.setView([p.lat, p.lng], 16);
  };
  if (inicial) poner(inicial);
  mapa.on('click', e => { poner(e.latlng); alElegir({ lat: e.latlng.lat, lng: e.latlng.lng, lugar: null }); });
  setTimeout(() => mapa.invalidateSize(), 60); // el diálogo todavía se está acomodando
  const elegir = p => { poner(p, true); alElegir(p); };
  const buscar = () => act(async () => {
    const b = $('button', caja); b.disabled = true;
    try {
      const r = await api('POST', '/api/traslado/ubicar', { texto: $('.tx', caja).value });
      $('.res', caja).innerHTML = r.buscado ? r.puntos.map((p, i) => `<button type="button" class="opcion" data-i="${i}">${esc(p.lugar)}</button>`).join('') : '';
      $('.av', caja).textContent = r.buscado ? 'Elige el resultado correcto y ajusta el pin: por dirección suele caer en la calle, no en el número.'
        : r.aproximado ? 'El enlace solo traía el centro del mapa, no el pin. Revisa que el punto sea el correcto.' : 'Ubicación leída. Revisa que el pin esté en el lugar correcto.';
      $$('.opcion', caja).forEach(o => { o.onclick = () => { $$('.opcion', caja).forEach(x => x.classList.toggle('on', x === o)); elegir(r.puntos[o.dataset.i]); }; });
      if (!r.buscado) elegir(r.puntos[0]);
    } finally { b.disabled = false; }
  });
  $('button', caja).onclick = buscar;
  $('.tx', caja).onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); buscar(); } };
}

// cobrado = lo que se le cobra al cliente de traslado, sin IVA (solo en cotizaciones).
async function seccionTraslado(caja, tipo, id, cobrado = null) {
  const url = `/api/traslado/${tipo}/${id}`;
  const d = await act(() => api('GET', url));
  if (!d || !caja.isConnected) return;
  if (d.sucursal === 'Ensenada') { caja.innerHTML = ''; return; }
  const a = d.ajustes, t = d.traslado, hayBase = a.base_lat !== null;
  const kms = n => `${Number(n).toLocaleString('es-MX', { maximumFractionDigits: 1 })} km`;
  const queda = t && cobrado !== null ? cobrado - t.gasolina : null;
  const maps = t && t.lat !== null && hayBase ? `https://www.google.com/maps/dir/?api=1&origin=${a.base_lat},${a.base_lng}&destination=${t.lat},${t.lng}&travelmode=driving` : null;
  caja.innerHTML = `<h3>Traslado y gasolina</h3>
    ${t ? `<table>
      <tr><td>Recorrido <span class="muted">(${t.viajes} viaje${t.viajes === 1 ? '' : 's'} redondo${t.viajes === 1 ? '' : 's'} de ${kms(t.km)})</span></td><td class="r money">${kms(t.km_total)}</td></tr>
      <tr><td>Gasolina <span class="muted">(${t.litros} L a ${mxn(t.precio_l)}, ${t.km_l} km/L${t.ahorro ? `, ahorro ${t.ahorro}%` : ''})</span></td><td class="r money">${mxn(t.gasolina)}</td></tr>
      ${queda !== null ? `<tr><td>Cobras ${mxn(cobrado)} de traslado y maniobras, sin IVA. ${queda < 0 ? 'Te falta' : 'Te queda'} después de gasolina</td><td class="r money" style="color:${queda < 0 ? 'var(--bad)' : 'var(--ok)'}">${mxn(Math.abs(queda))}</td></tr>` : ''}
      ${t.casetas ? `<tr><td>Casetas <span class="muted">(se cobran aparte al cliente)</span></td><td class="r money">${mxn(t.casetas)}</td></tr>` : ''}</table>` : '<p class="muted">Aún no se calcula el recorrido de esta entrega.</p>'}
    <div class="actions" style="margin-top:8px">
      <button class="btn small ${t ? '' : 'primary'}" type="button" id="trEditar">${t ? 'Cambiar ubicación, km o casetas' : hayBase ? 'Calcular km y gasolina' : 'Primero ubica tu bodega'}</button>
      ${maps ? `<a class="btn small" href="${maps}" target="_blank" rel="noopener">Ver ruta en Google Maps</a>` : ''}
      ${hayBase ? '<button class="btn small" type="button" id="trAjustes">Bodega y gasolina</button>' : ''}</div>
    <div id="trForm"></div>`;
  const recargar = () => seccionTraslado(caja, tipo, id, cobrado);
  const zona = $('#trForm', caja);

  function formAjustes() {
    let base = hayBase ? { lat: a.base_lat, lng: a.base_lng } : null;
    zona.innerHTML = `<form class="panel"><b>Tu bodega (de aquí salen todos los viajes)</b><div class="sel"></div>
      <div class="f2"><div><label>Rendimiento real (km por litro)</label><input name="km_l" type="number" step="0.1" value="${a.km_l}"></div>
        <div><label>Precio de la gasolina ($ por litro)</label><input name="precio_l" type="number" step="0.01" value="${a.precio_l}"></div></div>
      <label>Ahorro adicional por híbrida (%)</label><input name="ahorro" type="number" step="1" value="${a.ahorro}">
      <p class="muted" style="margin:4px 0 0">Déjalo en 0 si el rendimiento de arriba ya es el de la híbrida; si no, el ahorro se contaría dos veces. Los traslados ya guardados conservan los datos con los que se calcularon.</p>
      <div class="actions"><button class="btn small primary" type="submit">Guardar</button></div></form>`;
    selectorPunto($('.sel', zona), base, '', p => { base = p; });
    const f = $('form', zona);
    f.onsubmit = e => { e.preventDefault(); act(async () => {
      if (!base) throw new Error('Marca tu bodega en el mapa');
      await api('POST', '/api/traslado/ajustes', { ...base, ...Object.fromEntries(new FormData(f)) });
      toast('Guardado'); recargar();
    }); };
  }

  function formTraslado() {
    let p = t && t.lat !== null ? { lat: t.lat, lng: t.lng, lugar: t.lugar } : null, pedido = 0;
    zona.innerHTML = `<form class="panel"><b>¿Dónde se entrega?</b><div class="sel"></div>
      <div class="f2"><div><label>Km del viaje redondo (ida y vuelta)</label><input name="km" type="number" step="0.1" min="0.1" value="${t ? t.km : ''}" placeholder="Se llena al ubicar el punto"></div>
        <div><label>Viajes redondos (entregar y recoger = 2)</label><input name="viajes" type="number" min="1" max="20" value="${t ? t.viajes : 2}"></div></div>
      <p class="muted" id="trRuta" style="margin:4px 0 0"></p>
      <label>Casetas de todos los viajes ($, opcional)</label><input name="casetas" type="number" step="0.01" min="0" value="${t ? t.casetas : 0}">
      <p class="muted" style="margin:4px 0 0">Solo es una nota: no se resta de lo que te queda ni se suma a la cotización. Para cobrarlas, agrégalas como concepto adicional.</p>
      ${t && ['km_l', 'precio_l', 'ahorro'].some(k => t[k] !== a[k]) ? `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="chk" name="actualizar" value="1"> Recalcular con los datos actuales (${a.km_l} km/L, ${mxn(a.precio_l)} por litro${a.ahorro ? `, ahorro ${a.ahorro}%` : ''})</label>` : ''}
      <div class="actions"><button class="btn small primary" type="submit">Guardar traslado</button></div></form>`;
    const f = $('form', zona), aviso = $('#trRuta', zona), guardar = $('[type=submit]', f);
    selectorPunto($('.sel', zona), p, t?.lugar || d.direccion || '', async q => {
      p = q; const mio = ++pedido;
      f.elements.km.value = ''; aviso.textContent = 'Calculando la ruta…'; guardar.disabled = true;
      try {
        const r = await api('POST', '/api/traslado/ruta', { lat: q.lat, lng: q.lng });
        if (mio !== pedido) return;
        f.elements.km.value = r.km; aviso.textContent = `Ida ${kms(r.ida)}, regreso ${kms(r.vuelta)}. Es la ruta más rápida sin tráfico y puede usar autopista de cuota.`;
      } catch (e) { if (mio === pedido) aviso.textContent = e.message; }
      finally { if (mio === pedido) guardar.disabled = false; }
    });
    f.onsubmit = e => { e.preventDefault(); act(async () => {
      await api('POST', url, { ...(p || {}), ...Object.fromEntries(new FormData(f)) });
      toast('Traslado guardado'); recargar();
    }); };
  }
  $('#trEditar', caja).onclick = () => (hayBase ? formTraslado() : formAjustes());
  if ($('#trAjustes', caja)) $('#trAjustes', caja).onclick = formAjustes;
}
