'use strict';
// Apartado CRM: seguimiento de ventas. Cada renglón es una OPORTUNIDAD, no un cliente:
//   'c' = una cotización (con su renta, si ya se convirtió), 'p' = un prospecto sin cotización en el sistema,
//   'r' = una renta capturada sin cotización.
// Cada una lleva tres campos: Venta, Equipo y Pago. Equipo y Pago NO se capturan: salen de la renta y sus pagos,
// para que el CRM nunca contradiga a Rentas. Venta = "Ganada" con anticipo pagado o equipo entregado.
const VENTA = {
  sin_datos: 'Sin datos para cotizar', sin_respuesta: 'Cotizado sin respuesta', confirmar: 'Va a confirmar',
  sin_fecha: 'Aceptó sin fecha', fecha_confirmada: 'Fecha confirmada', ganada: 'Ganada', perdida: 'Perdida',
};
const ABIERTAS = ['sin_datos', 'sin_respuesta', 'confirmar', 'sin_fecha'];
const CON_FECHA = ['sin_respuesta', 'confirmar', 'sin_fecha']; // no se guardan sin fecha de próximo contacto
const EQUIPO = { apartada: 'Por entregar', activa: 'Entregado', devuelta: 'Recolectado' };
const MOTIVOS = ['Fuera de zona o flete', 'Precio', 'Quería comprar', 'Producto no disponible', 'Buscaba otro servicio', 'Canceló', 'No respondió', 'Otro'];
const ORIGENES = ['Anuncio Meta', 'Google Ads', 'Google búsqueda', 'Sitio web', 'Instagram', 'Recomendación o vista en obra', 'Cliente recurrente', 'Otro'];
const SEGMENTOS = ['B2B', 'B2C'];

// Se llama junto con las demás migraciones. Solo agrega; no cambia datos existentes.
function migrarCrm(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS prospectos (
    id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, telefono TEXT, sucursal TEXT NOT NULL DEFAULT 'Toluca', zona TEXT,
    fecha TEXT NOT NULL, venta TEXT NOT NULL DEFAULT 'sin_datos', proximo_contacto TEXT, motivo_perdida TEXT,
    origen TEXT, segmento TEXT, cotizacion_id INTEGER REFERENCES cotizaciones(id) ON DELETE SET NULL,
    clave_carga TEXT UNIQUE, creada TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS seguimientos (
    id INTEGER PRIMARY KEY, cotizacion_id INTEGER REFERENCES cotizaciones(id) ON DELETE CASCADE,
    prospecto_id INTEGER REFERENCES prospectos(id) ON DELETE CASCADE,
    fecha TEXT NOT NULL, venta TEXT, nota TEXT, creada TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_seg_cot ON seguimientos(cotizacion_id);
  CREATE INDEX IF NOT EXISTS idx_seg_pro ON seguimientos(prospecto_id);`);
  const cols = db.prepare('PRAGMA table_info(cotizaciones)').all().map(c => c.name);
  for (const c of ['seguimiento', 'proximo_contacto', 'motivo_perdida', 'origen', 'segmento']) {
    if (!cols.includes(c)) db.exec(`ALTER TABLE cotizaciones ADD COLUMN ${c} TEXT`);
  }
}

const tel10 = t => { const d = String(t || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const texto = (v, max = 300) => String(v ?? '').trim().slice(0, max) || null;

function crearCrm({ all, get, run, tx, hoy, addDays, esFecha, bad, HttpError, todasCotizaciones, todasRentas, sucursalValida, nombresParecidos }) {
  const pagoDe = r => (r.saldo <= 0.5 ? 'Pagado' : r.pagado > 0 ? 'Anticipo o parcial' : 'Sin pago');
  const camposRenta = r => ({
    venta: r.estado === 'apartada' && !(r.pagado > 0) ? 'fecha_confirmada' : 'ganada',
    equipo: EQUIPO[r.estado], pago: pagoDe(r), total: r.total, pagado: r.pagado, saldo: Math.max(r.saldo, 0),
    renta_id: r.id, renta_folio: r.folio, fecha_inicio: r.fecha_inicio, fecha_fin: r.fecha_fin, vencida: r.vencida,
  });
  const ventaCot = c => (c.estatus === 'No contratada' ? 'perdida'
    : c.estatus === 'Contratada' ? 'sin_fecha' // contratada pero sin renta: aceptó y falta apartar la fecha
    : CON_FECHA.includes(c.seguimiento) ? c.seguimiento : 'sin_respuesta');

  function oportunidades(suc = null) {
    const rentas = new Map(todasRentas().filter(r => r.estado !== 'cancelada').map(r => [r.id, r]));
    const ultimas = new Map(); // última nota de cada cotización o prospecto
    for (const s of all('SELECT cotizacion_id, prospecto_id, nota FROM seguimientos WHERE nota IS NOT NULL ORDER BY id')) {
      ultimas.set(s.cotizacion_id ? `c${s.cotizacion_id}` : `p${s.prospecto_id}`, s.nota);
    }
    const filas = [], conCotizacion = new Set();
    for (const c of todasCotizaciones()) {
      const r = c.renta_id ? rentas.get(c.renta_id) : null;
      if (r) conCotizacion.add(r.id);
      const f = { tipo: 'c', id: c.id, folio: c.folio, nombre: c.nombre, telefono: c.telefono || r?.cliente_telefono || null, sucursal: c.sucursal,
        fecha: c.fecha, origen: c.origen, segmento: c.segmento, nota: ultimas.get(`c${c.id}`) || null,
        venta: ventaCot(c), equipo: null, pago: null, total: c.total, saldo: 0, renta_id: null, proximo: null, motivo: null, ...(r ? camposRenta(r) : {}) };
      if (ABIERTAS.includes(f.venta)) f.proximo = c.proximo_contacto || addDays(c.pendiente_desde || c.fecha, 1); // nunca sin fecha
      if (f.venta === 'perdida') f.motivo = c.motivo_perdida || (c.cerrada_auto ? `Venció a los ${c.dias_vigencia} días sin cerrar` : 'Sin motivo capturado');
      filas.push(f);
    }
    for (const r of rentas.values()) {
      if (conCotizacion.has(r.id)) continue;
      filas.push({ tipo: 'r', id: r.id, folio: r.folio, nombre: r.cliente_nombre, telefono: r.cliente_telefono, sucursal: r.sucursal,
        fecha: r.fecha_inicio, origen: null, segmento: null, nota: null, proximo: null, motivo: null, ...camposRenta(r) });
    }
    for (const p of all('SELECT * FROM prospectos WHERE cotizacion_id IS NULL')) {
      filas.push({ tipo: 'p', id: p.id, folio: null, nombre: p.nombre, telefono: p.telefono, sucursal: p.sucursal, zona: p.zona, fecha: p.fecha,
        origen: p.origen, segmento: p.segmento, nota: ultimas.get(`p${p.id}`) || null, venta: p.venta, equipo: null, pago: null, total: 0, saldo: 0,
        renta_id: null, motivo: p.motivo_perdida,
        proximo: ABIERTAS.includes(p.venta) ? p.proximo_contacto || (CON_FECHA.includes(p.venta) ? addDays(p.fecha, 1) : null) : null });
    }
    return (suc ? filas.filter(f => f.sucursal === suc) : filas).sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
  }
  // Alertas: a quién escribirle hoy, quién debe con el equipo ya recogido y quién tiene el equipo sin haber pagado nada.
  function alertas(filas) {
    const t = hoy();
    return {
      contactar: filas.filter(f => f.proximo && f.proximo <= t).sort((a, b) => b.proximo.localeCompare(a.proximo) || b.total - a.total),
      cobranza: filas.filter(f => f.equipo === 'Recolectado' && f.pago !== 'Pagado').sort((a, b) => b.saldo - a.saldo),
      expuestos: filas.filter(f => f.equipo === 'Entregado' && f.pago === 'Sin pago').sort((a, b) => b.saldo - a.saldo),
    };
  }
  function resumenCrm(suc) {
    const a = alertas(oportunidades(suc));
    return { contactar: a.contactar.length, cobranza: a.cobranza.length, cobranzaMonto: a.cobranza.reduce((s, f) => s + f.saldo, 0) };
  }

  const anotar = (tipo, id, venta, nota) => run(`INSERT INTO seguimientos (${tipo === 'c' ? 'cotizacion_id' : 'prospecto_id'}, fecha, venta, nota, creada) VALUES (?,?,?,?,?)`,
    id, hoy(), venta, nota, new Date().toISOString());
  const opcion = (v, lista, nombre) => { const s = texto(v); if (s && !lista.includes(s)) throw bad(`${nombre} inválido`); return s; };

  function validarVenta(b, permitidas) {
    const venta = String(b.venta || '');
    if (!permitidas.includes(venta)) throw bad('Estado de venta inválido');
    const proximo = texto(b.proximo_contacto);
    if (proximo && !esFecha(proximo)) throw bad('Fecha de próximo contacto inválida');
    if (CON_FECHA.includes(venta) && !proximo) throw bad('Pon la fecha de próximo contacto');
    if (ABIERTAS.includes(venta) && proximo && proximo < hoy()) throw bad('La fecha de próximo contacto ya pasó');
    const motivo = opcion(b.motivo_perdida, MOTIVOS, 'Motivo');
    if (venta === 'perdida' && !motivo) throw bad('Elige el motivo de la pérdida');
    return { venta, proximo: ABIERTAS.includes(venta) ? proximo : null, motivo: venta === 'perdida' ? motivo : null };
  }

  function seguirCotizacion(id, b) {
    const c = get('SELECT * FROM cotizaciones WHERE id = ?', id);
    if (!c) throw new HttpError(404, 'Cotización no encontrada');
    const origen = opcion(b.origen, ORIGENES, 'Origen'), segmento = opcion(b.segmento, SEGMENTOS, 'Segmento'), nota = texto(b.nota, 1000);
    tx(() => {
      run('UPDATE cotizaciones SET origen = ?, segmento = ? WHERE id = ?', origen, segmento, id);
      if (c.renta_id) { if (nota) anotar('c', id, null, nota); return; } // con renta, el estado sale de la renta y sus pagos
      const v = validarVenta(b, [...CON_FECHA, 'perdida']);
      const estatus = v.venta === 'perdida' ? 'No contratada' : v.venta === 'sin_fecha' && c.estatus === 'Contratada' ? 'Contratada' : 'Pendiente';
      const reabierta = estatus === 'Pendiente' && c.estatus !== 'Pendiente';
      run('UPDATE cotizaciones SET estatus = ?, seguimiento = ?, proximo_contacto = ?, motivo_perdida = ?, pendiente_desde = ?, cerrada_auto = ? WHERE id = ?',
        estatus, v.venta === 'perdida' ? c.seguimiento : v.venta, v.proximo, v.motivo, reabierta ? hoy() : c.pendiente_desde,
        estatus === c.estatus && !v.motivo ? c.cerrada_auto : null, id);
      if (nota || v.venta !== ventaCot(c)) anotar('c', id, v.venta, nota);
    });
  }

  function datosProspecto(b) {
    const nombre = texto(b.nombre, 200);
    if (!nombre) throw bad('Falta el nombre');
    return { nombre, telefono: texto(b.telefono, 40), sucursal: sucursalValida(b.sucursal) || 'Toluca', zona: texto(b.zona, 100),
      origen: opcion(b.origen, ORIGENES, 'Origen'), segmento: opcion(b.segmento, SEGMENTOS, 'Segmento'),
      ...validarVenta(b, [...ABIERTAS, 'perdida']) };
  }
  const prospectoPorTel = (tel, excluir = 0) => (tel10(tel)
    ? all('SELECT * FROM prospectos WHERE cotizacion_id IS NULL AND id != ? ORDER BY id DESC', excluir).find(p => tel10(p.telefono) === tel10(tel)) : null);
  function guardarProspecto(id, b) {
    const antes = id ? get('SELECT * FROM prospectos WHERE id = ?', id) : null;
    if (id && !antes) throw new HttpError(404, 'Prospecto no encontrado');
    const d = datosProspecto(b), nota = texto(b.nota, 1000);
    const repetido = prospectoPorTel(d.telefono, id || 0);
    if (repetido) throw bad(`Ese teléfono ya está en el CRM: ${repetido.nombre}`);
    return tx(() => {
      const v = [d.nombre, d.telefono, d.sucursal, d.zona, d.venta, d.proximo, d.motivo, d.origen, d.segmento];
      if (id) run('UPDATE prospectos SET nombre = ?, telefono = ?, sucursal = ?, zona = ?, venta = ?, proximo_contacto = ?, motivo_perdida = ?, origen = ?, segmento = ? WHERE id = ?', ...v, id);
      else {
        id = Number(run(`INSERT INTO prospectos (nombre, telefono, sucursal, zona, venta, proximo_contacto, motivo_perdida, origen, segmento, fecha, creada)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`, ...v, hoy(), new Date().toISOString()).lastInsertRowid);
      }
      if (nota || (antes && antes.venta !== d.venta)) anotar('p', id, d.venta, nota);
      return id;
    });
  }
  // Al cotizar a un prospecto (desde su ficha o porque coincide el teléfono), deja de ser renglón propio: sigue como cotización.
  function vincularProspecto(cotId, prospectoId, telefono) {
    const p = prospectoId ? get('SELECT * FROM prospectos WHERE id = ? AND cotizacion_id IS NULL', Number(prospectoId)) : prospectoPorTel(telefono);
    if (!p) return;
    run('UPDATE prospectos SET cotizacion_id = ? WHERE id = ?', cotId, p.id);
    run('UPDATE cotizaciones SET origen = COALESCE(origen, ?), segmento = COALESCE(segmento, ?) WHERE id = ?', p.origen, p.segmento, cotId);
  }

  // ---------- Carga de clientes desde un CSV (la hoja de WhatsApp) ----------
  // Solo llena lo que está vacío y nunca cambia rentas, pagos ni cotizaciones ya cerradas, así que se puede repetir sin duplicar.
  // Lo que no cuadra con el sistema se regresa en "revisar" en lugar de adivinar.
  const limpiar = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  const fechaCsv = s => {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(s || '').trim());
    const f = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : String(s || '').trim().slice(0, 10);
    return esFecha(f) ? f : null;
  };
  const deLista = (v, lista) => lista.find(x => limpiar(x) === limpiar(v)) || null;
  // Las letras son la lista de estados de Hernan (a = pidió información sin dar datos … i = recolectado y pagado).
  const ESTADOS_CSV = { a: 'sin_datos', b: 'sin_respuesta', c: 'confirmar', d: 'sin_fecha', e: 'ganada', f: 'ganada', g: 'ganada', h: 'ganada', i: 'ganada', 'pago por confirmar': 'ganada' };
  function cargar(filas) {
    const res = { filas: filas.length, cotizaciones: 0, prospectos: 0, yaEstaban: 0, revisar: [] };
    const cots = all('SELECT * FROM cotizaciones ORDER BY id');
    const veces = new Map();
    for (const cruda of filas) {
      const f = Object.fromEntries(Object.entries(cruda || {}).map(([k, v]) => [limpiar(k).replaceAll('_', ' '), v]));
      const tel = texto(f.telefono, 40);
      const nombre = texto(f.nombre, 200) || (tel ? `Sin nombre ${tel}` : null);
      if (!nombre) continue;
      const [estado, detalle] = String(f.venta || f['estado propuesto'] || '').split(':');
      const venta = ESTADOS_CSV[limpiar(estado)] || Object.keys(VENTA).find(k => limpiar(VENTA[k]) === limpiar(estado));
      if (!venta) { res.revisar.push(`${nombre}: estado de venta desconocido "${texto(estado) || 'vacío'}"`); continue; }
      const origen = deLista(f.origen, ORIGENES), segmento = deLista(f.segmento, SEGMENTOS), zona = texto(f.zona || f.ciudad, 100);
      const motivo = venta === 'perdida' ? deLista(f['motivo de perdida'] || detalle, MOTIVOS) || 'Otro' : null;
      let proximo = ABIERTAS.includes(venta) ? fechaCsv(f['proximo contacto']) : null;
      if (proximo && proximo < hoy()) proximo = hoy();
      const nota = [texto(f.notas || f.nota, 1000), texto(f['por verificar']) && `Por verificar: ${texto(f['por verificar'])}`].filter(Boolean).join(' · ') || null;

      const folios = [...new Set(String(f.cotizacion || '').toUpperCase().match(/COT\d+/g) || [])];
      let mias = cots.filter(c => folios.includes(c.folio));
      const faltan = folios.filter(x => !mias.some(c => c.folio === x));
      if (faltan.length) res.revisar.push(`${nombre}: ${faltan.join(', ')} no está en el sistema`);
      if (!folios.length && tel10(tel)) mias = cots.filter(c => tel10(c.telefono) === tel10(tel));
      if (mias.length) {
        const ult = mias.at(-1);
        const otro = mias.find(c => tel10(c.telefono) !== (tel10(tel) || '-') && !nombresParecidos(c.nombre, nombre));
        if (otro) res.revisar.push(`${nombre}: en el sistema la ${otro.folio} está a nombre de ${otro.nombre}`);
        for (const c of mias) run('UPDATE cotizaciones SET origen = COALESCE(origen, ?), segmento = COALESCE(segmento, ?), telefono = COALESCE(telefono, ?) WHERE id = ?', origen, segmento, tel, c.id);
        if (nota && !get('SELECT 1 x FROM seguimientos WHERE cotizacion_id = ? AND nota = ?', ult.id, nota)) anotar('c', ult.id, null, nota);
        const conRenta = mias.some(c => c.renta_id);
        if (venta === 'ganada' && !conRenta) res.revisar.push(`${nombre} (${ult.folio}): en WhatsApp es venta, pero no tiene renta en el sistema`);
        if (!ult.renta_id && ult.estatus === 'Pendiente' && !ult.seguimiento) {
          if (CON_FECHA.includes(venta)) run('UPDATE cotizaciones SET seguimiento = ?, proximo_contacto = COALESCE(proximo_contacto, ?) WHERE id = ?', venta, proximo, ult.id);
          if (venta === 'perdida') run("UPDATE cotizaciones SET estatus = 'No contratada', motivo_perdida = ? WHERE id = ?", motivo, ult.id);
        } else if (!ult.renta_id && ult.estatus === 'No contratada') {
          if (venta === 'perdida') run('UPDATE cotizaciones SET motivo_perdida = COALESCE(motivo_perdida, ?) WHERE id = ?', motivo, ult.id);
          else if (proximo) res.revisar.push(`${nombre} (${ult.folio}): hay que contactarlo, pero el sistema ya la cerró como No contratada`);
        }
        res.cotizaciones++;
        continue;
      }
      if (venta === 'ganada' || venta === 'fecha_confirmada') { res.revisar.push(`${nombre}: en WhatsApp es venta, pero no encontré su cotización ni su renta`); continue; }
      const base = texto(f['id cliente'], 40) || tel10(tel) || limpiar(nombre);
      const n = (veces.get(base) || 0) + 1; veces.set(base, n);
      const clave = `${base}#${n}`;
      if (get('SELECT 1 x FROM prospectos WHERE clave_carga = ?', clave) || prospectoPorTel(tel)) { res.yaEstaban++; continue; }
      const pid = Number(run(`INSERT INTO prospectos (nombre, telefono, sucursal, zona, fecha, venta, proximo_contacto, motivo_perdida, origen, segmento, clave_carga, creada)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, nombre, tel, limpiar(zona) === 'ensenada' ? 'Ensenada' : 'Toluca', zona, fechaCsv(f['primer contacto visto'] || f['primer contacto en periodo']) || hoy(),
      venta, proximo, motivo, origen, segmento, clave, new Date().toISOString()).lastInsertRowid);
      if (nota) anotar('p', pid, venta, nota);
      res.prospectos++;
    }
    return res;
  }
  // Sin "aplicar" hace todo dentro de una transacción y la deshace: la vista previa es exactamente lo que se guardaría.
  function importar(b) {
    if (!Array.isArray(b.filas) || !b.filas.length) throw bad('El archivo no tiene clientes');
    if (b.filas.length > 5000) throw bad('Máximo 5,000 clientes por archivo');
    let previa = null;
    try {
      return tx(() => { const r = cargar(b.filas); if (!b.aplicar) { previa = r; throw new Error('solo vista previa'); } return { ...r, aplicado: true }; });
    } catch (e) { if (previa) return { ...previa, aplicado: false }; throw e; }
  }

  function rutas(route) {
    route('GET', /^\/api\/crm$/, (ctx) => {
      const filas = oportunidades(sucursalValida(ctx.query.get('sucursal'))), a = alertas(filas);
      const claves = l => l.map(f => f.tipo + f.id);
      return { hoy: hoy(), filas, alertas: { contactar: claves(a.contactar), cobranza: claves(a.cobranza), expuestos: claves(a.expuestos) },
        opciones: { venta: VENTA, conFecha: CON_FECHA, motivos: MOTIVOS, origenes: ORIGENES, segmentos: SEGMENTOS } };
    });
    route('GET', /^\/api\/crm\/([cp])\/(\d+)\/historial$/, (ctx, tipo, id) => (tipo === 'c'
      ? all('SELECT * FROM seguimientos WHERE cotizacion_id = ? OR prospecto_id IN (SELECT id FROM prospectos WHERE cotizacion_id = ?) ORDER BY id DESC', id, id)
      : all('SELECT * FROM seguimientos WHERE prospecto_id = ? ORDER BY id DESC', id)));
    route('POST', /^\/api\/crm\/c\/(\d+)$/, (ctx, id) => { seguirCotizacion(id, ctx.body); return { ok: true }; });
    route('POST', /^\/api\/crm\/p$/, (ctx) => ({ id: guardarProspecto(null, ctx.body) }));
    route('POST', /^\/api\/crm\/p\/(\d+)$/, (ctx, id) => ({ id: guardarProspecto(id, ctx.body) }));
    route('DELETE', /^\/api\/crm\/p\/(\d+)$/, (ctx, id) => {
      if (!run('DELETE FROM prospectos WHERE id = ? AND cotizacion_id IS NULL', id).changes) throw new HttpError(404, 'Prospecto no encontrado');
      return { ok: true };
    });
    route('POST', /^\/api\/crm\/importar$/, (ctx) => importar(ctx.body));
  }
  return { rutas, resumenCrm, vincularProspecto };
}

module.exports = { migrarCrm, crearCrm };
