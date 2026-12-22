'use strict';
// Traslados: kilómetros y gasolina de cada entrega. Las casetas se le cobran aparte al cliente: se anotan, pero no son costo. Una fila por cotización o renta (al convertir la cotización,
// la misma fila pasa a ser también de la renta). Todos los viajes salen de la bodega y regresan a ella.
// Una renta normal son 2 viajes redondos: entregar y recoger.
// La ubicación de la bodega se captura en el sistema y vive en la base de datos: NUNCA en el código (el repositorio es público).
//
// Servicios externos (gratuitos, sin cuenta; solo se usan al tocar un botón, máximo una consulta por segundo):
//   Nominatim (OpenStreetMap)      dirección escrita -> coordenadas. https://operations.osmfoundation.org/policies/nominatim/
//   routing.openstreetmap.de (OSRM) km por carretera.  https://www.fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/
// Solo reciben la dirección o las coordenadas, nunca el nombre ni el teléfono del cliente.
const URL_BUSCAR = process.env.GESTION_URL_BUSCAR || 'https://nominatim.openstreetmap.org/search';
const URL_RUTA = process.env.GESTION_URL_RUTA || 'https://routing.openstreetmap.de/routed-car/route/v1/driving';
const AGENTE = 'gestion-traslados/1.0';
const CORTOS = ['maps.app.goo.gl', 'goo.gl']; // únicos sitios que el servidor abre para seguir un enlace pegado
// km_l es el rendimiento REAL de la camioneta (ya con el ahorro del híbrido); por eso el ahorro empieza en 0.
const AJUSTES = { base_lat: null, base_lng: null, km_l: 18, precio_l: 23.69, ahorro: 0 };

function migrarTraslados(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS ajustes_traslado (clave TEXT PRIMARY KEY, valor REAL);
  CREATE TABLE IF NOT EXISTS traslados (
    id INTEGER PRIMARY KEY,
    cotizacion_id INTEGER UNIQUE REFERENCES cotizaciones(id) ON DELETE SET NULL,
    renta_id INTEGER UNIQUE REFERENCES rentas(id) ON DELETE SET NULL,
    lat REAL, lng REAL, lugar TEXT, km REAL NOT NULL, viajes INTEGER NOT NULL, casetas REAL NOT NULL DEFAULT 0,
    km_l REAL NOT NULL, precio_l REAL NOT NULL, ahorro REAL NOT NULL, actualizado TEXT NOT NULL
  );`);
}

const r2 = n => Math.round(n * 100) / 100;
// km = un viaje redondo. Se guardan rendimiento y precio de ese día para que el costo no cambie cuando suba la gasolina.
function calcular(t) {
  const kmTotal = Math.round(t.km * t.viajes * 10) / 10;
  const litros = kmTotal / t.km_l * (1 - t.ahorro / 100);
  return { km_total: kmTotal, litros: r2(litros), gasolina: r2(litros * t.precio_l) };
}

const enMexico = (lat, lng) => lat >= 14 && lat <= 33 && lng >= -119 && lng <= -86;
const NUM = '(-?\\d{1,3}\\.\\d+)', PAR = `${NUM}\\s*,\\s*\\+?${NUM}`;
const punto = m => (m && enMexico(Number(m[1]), Number(m[2])) ? { lat: Number(m[1]), lng: Number(m[2]) } : null);
const decodificar = s => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };

// Lee lo que se pegó: { punto }, { corto: url } (hay que abrirlo), { buscar: texto } o { error }.
function interpretar(entrada) {
  const s = String(entrada || '').trim();
  const url = /https?:\/\/[^\s<>"]+/i.exec(s)?.[0];
  if (!url) {
    const p = punto(new RegExp(`^\\(?\\s*${PAR}\\s*\\)?$`).exec(s));
    return p ? { punto: p } : s ? { buscar: s } : { error: 'Escribe la dirección o pega la ubicación' };
  }
  let u;
  try { u = new URL(url); } catch { return { error: 'El enlace no es válido' }; }
  if (CORTOS.includes(u.hostname)) return { corto: `https://${u.host}${u.pathname}${u.search}` };
  const plano = decodificar(url);
  // El pin (!3d…!4d) va antes que el centro del mapa (@…), que puede estar movido. En una ruta, el último pin es el destino.
  const pin = [...plano.matchAll(new RegExp(`!3d${NUM}!4d${NUM}`, 'g'))].at(-1);
  if (punto(pin)) return { punto: punto(pin) };
  for (const k of ['q', 'query', 'destination', 'daddr', 'll', 'coordinate']) {
    const p = punto(new RegExp(`^(?:loc:)?\\s*${PAR}`).exec(u.searchParams.get(k) || ''));
    if (p) return { punto: p };
  }
  const enRuta = punto(new RegExp(`/(?:search|place|dir/[^/]*)/${PAR}`).exec(plano));
  if (enRuta) return { punto: enRuta };
  const centro = punto(new RegExp(`@${PAR}`).exec(plano));
  if (centro) return { punto: centro, aproximado: true };
  const nombre = u.searchParams.get('q') || u.searchParams.get('query') || decodificar(/\/place\/([^/]+)/.exec(u.pathname)?.[1] || '');
  return nombre ? { buscar: nombre } : { error: 'Ese enlace no trae la ubicación. Márcala en el mapa.' };
}

function crearTraslados({ all, get, run, tx, bad, HttpError, pedir = (...a) => fetch(...a) }) {
  // Una consulta a la vez y al menos 1.1 s entre una y otra (lo piden los dos servicios).
  let turno = Promise.resolve(), ultima = 0;
  const consultar = (url, opciones = {}) => {
    const mia = turno.then(async () => {
      const espera = ultima + 1100 - Date.now();
      if (espera > 0) await new Promise(r => setTimeout(r, espera));
      ultima = Date.now();
      return pedir(url, { headers: { 'User-Agent': AGENTE, 'Accept-Language': 'es-MX' }, signal: AbortSignal.timeout(12000), ...opciones });
    });
    turno = mia.catch(() => {});
    return mia;
  };
  const json = async (url, aviso) => {
    try { const r = await consultar(url); if (r.ok) return await r.json(); } catch { /* se avisa abajo */ }
    throw new HttpError(502, aviso);
  };

  async function buscar(texto) {
    const q = new URLSearchParams({ format: 'jsonv2', limit: '5', countrycodes: 'mx', q: texto.slice(0, 200) });
    const l = await json(`${URL_BUSCAR}?${q}`, 'El buscador de direcciones no respondió. Pega la ubicación o márcala en el mapa.');
    const puntos = l.map(x => ({ lat: Number(x.lat), lng: Number(x.lon), lugar: x.display_name })).filter(p => enMexico(p.lat, p.lng));
    if (!puntos.length) throw bad('No encontré esa dirección. Prueba con calle y municipio, pega la ubicación o márcala en el mapa.');
    return { puntos, buscado: true };
  }
  async function ubicar(entrada) {
    let i = interpretar(entrada);
    for (let n = 0; i.corto && n < 3; n++) {
      let destino = null;
      try { destino = (await consultar(i.corto, { redirect: 'manual' })).headers.get('location'); } catch { /* se avisa abajo */ }
      if (!destino) throw new HttpError(502, 'No pude abrir ese enlace corto. Ábrelo, copia las coordenadas o marca el punto en el mapa.');
      i = interpretar(new URL(destino, i.corto).href);
    }
    if (i.punto) return { puntos: [{ ...i.punto, lugar: null }], aproximado: !!i.aproximado };
    if (i.buscar) return buscar(i.buscar);
    throw bad(i.error || 'No pude leer ese enlace. Marca el punto en el mapa.');
  }

  const ajustes = () => ({ ...AJUSTES, ...Object.fromEntries(all('SELECT clave, valor FROM ajustes_traslado').map(a => [a.clave, a.valor])) });
  const numero = (v, min, max, msg) => { const n = Number(v); if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < min || n > max) throw bad(msg); return n; };
  const coordenadas = b => {
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!enMexico(lat, lng)) throw bad('Esa ubicación no está en México');
    return { lat, lng };
  };
  function guardarAjustes(b) {
    const n = {
      km_l: numero(b.km_l, 1, 100, 'Escribe cuántos km por litro da la camioneta'),
      precio_l: numero(b.precio_l, 1, 200, 'Escribe el precio del litro de gasolina'),
      ahorro: numero(b.ahorro, 0, 90, 'El ahorro adicional va de 0 a 90%'),
    };
    if (b.lat !== undefined && b.lat !== null) { const p = coordenadas(b); n.base_lat = p.lat; n.base_lng = p.lng; }
    tx(() => { for (const [k, v] of Object.entries(n)) run('INSERT INTO ajustes_traslado (clave, valor) VALUES (?,?) ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor', k, v); });
    return ajustes();
  }

  // Km de un viaje redondo (la ida y la vuelta pueden ser distintas por los sentidos de las calles).
  async function ruta(b) {
    const d = coordenadas(b), a = ajustes();
    if (a.base_lat === null) throw bad('Primero guarda la ubicación de tu bodega');
    const base = `${a.base_lng},${a.base_lat}`;
    const r = await json(`${URL_RUTA}/${base};${d.lng},${d.lat};${base}?overview=false`, 'El servicio de rutas no respondió. Escribe los km a mano (los ves en Google Maps) o intenta de nuevo.');
    const tramos = r.routes?.[0]?.legs;
    if (r.code !== 'Ok' || tramos?.length !== 2) throw bad('No encontré ruta por carretera a ese punto. Revisa el mapa o escribe los km a mano.');
    const km = m => Math.round(m / 100) / 10;
    return { km: km(tramos[0].distance + tramos[1].distance), ida: km(tramos[0].distance), vuelta: km(tramos[1].distance) };
  }

  // La entrega, vista desde su cotización ('c') o desde su renta ('r').
  function entrega(tipo, id) {
    const e = tipo === 'c'
      ? get('SELECT id cotizacion_id, renta_id, sucursal, direccion FROM cotizaciones WHERE id = ?', id)
      : get(`SELECT r.id renta_id, r.sucursal, r.direccion, (SELECT q.id FROM cotizaciones q WHERE q.renta_id = r.id ORDER BY q.id DESC LIMIT 1) cotizacion_id
          FROM rentas r WHERE r.id = ?`, id);
    if (!e) throw new HttpError(404, tipo === 'c' ? 'Cotización no encontrada' : 'Renta no encontrada');
    const fila = get('SELECT * FROM traslados WHERE cotizacion_id = ? OR renta_id = ?', e.cotizacion_id, e.renta_id) || null;
    return { ...e, fila };
  }
  function ver(tipo, id) {
    const e = entrega(tipo, id);
    return { sucursal: e.sucursal, direccion: e.direccion, ajustes: ajustes(), traslado: e.fila && { ...e.fila, ...calcular(e.fila) } };
  }
  function guardar(tipo, id, b) {
    const e = entrega(tipo, id);
    // Un traslado ya guardado conserva su rendimiento y precio, salvo que se pida pasarlo a los actuales.
    const a = e.fila && !b.actualizar ? e.fila : ajustes();
    if (e.sucursal === 'Ensenada') throw bad('En Ensenada el traslado es del operador');
    const p = b.lat === null || b.lat === undefined ? { lat: null, lng: null } : coordenadas(b);
    const km = numero(b.km, 0.1, 5000, 'Escribe los km del viaje redondo');
    const viajes = numero(b.viajes, 1, 20, 'Los viajes redondos van de 1 a 20');
    if (!Number.isInteger(viajes)) throw bad('Los viajes redondos van de 1 a 20');
    const casetas = b.casetas === '' || b.casetas === undefined ? 0 : numero(b.casetas, 0, 50000, 'Monto de casetas inválido');
    tx(() => {
      if (e.fila) run('DELETE FROM traslados WHERE id = ?', e.fila.id);
      run(`INSERT INTO traslados (cotizacion_id, renta_id, lat, lng, lugar, km, viajes, casetas, km_l, precio_l, ahorro, actualizado) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        e.cotizacion_id, e.renta_id, p.lat, p.lng, String(b.lugar || '').trim().slice(0, 300) || null, km, viajes, casetas, a.km_l, a.precio_l, a.ahorro, new Date().toISOString());
    });
    return ver(tipo, id);
  }
  // Al convertir una cotización, su traslado queda también en la renta.
  const pasarARenta = (cotId, rentaId) => run('UPDATE traslados SET renta_id = ? WHERE cotizacion_id = ?', rentaId, cotId);

  function rutas(route) {
    route('POST', /^\/api\/traslado\/ubicar$/, (ctx) => ubicar(ctx.body.texto));
    route('POST', /^\/api\/traslado\/ruta$/, (ctx) => ruta(ctx.body));
    route('POST', /^\/api\/traslado\/ajustes$/, (ctx) => guardarAjustes(ctx.body));
    route('GET', /^\/api\/traslado\/([cr])\/(\d+)$/, (ctx, tipo, id) => ver(tipo, id));
    route('POST', /^\/api\/traslado\/([cr])\/(\d+)$/, (ctx, tipo, id) => guardar(tipo, id, ctx.body));
  }
  return { rutas, pasarARenta, ubicar, ruta };
}

module.exports = { migrarTraslados, crearTraslados, interpretar, calcular };
