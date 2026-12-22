'use strict';
// P&L (estado de resultados) por mes hasta EBITDA.
//   Ventas    = venta de Andamios Rosas SIN IVA de cada renta no cancelada, en el mes en que inicia (igual que Reportes).
//               Ensenada: solo el 60% de la renta. Es lo vendido, no lo cobrado; lo pendiente se informa aparte.
//   Gasolina  = la de los traslados ya calculados, en el mes de su renta. Ensenada no cuenta: el traslado es del operador.
//   Publicidad y otros gastos = se capturan a mano (tabla gastos). Cada uno es de un mes, 'mensual' (se repite solo
//               desde su mes hasta `hasta`, o hasta hoy) o 'anual' (se reparte en 12 meses desde el mes en que se paga).
// Las casetas que se cobran al cliente como concepto se pagan en la caseta: ni son venta ni son gasto.
// Los montos viven solo en la base de datos: NUNCA en el código (el repositorio es público).
const { calcular } = require('./traslados');

// Un concepto sin capturar en un mes se marca como "falta dato" (no como $0) y deja el EBITDA incompleto.
// Los opcionales son para lo que no cabe en otro lado: si están vacíos no falta nada.
const CATEGORIAS = [
  { clave: 'meta', grupo: 'Publicidad y redes', nombre: 'Meta (Facebook e Instagram)' },
  { clave: 'google', grupo: 'Publicidad y redes', nombre: 'Google Ads' },
  { clave: 'tiktok', grupo: 'Publicidad y redes', nombre: 'TikTok' },
  { clave: 'community', grupo: 'Publicidad y redes', nombre: 'Community Manager' },
  { clave: 'otra_publicidad', grupo: 'Publicidad y redes', nombre: 'Otra publicidad', opcional: true },
  { clave: 'camioneta', grupo: 'Operación', nombre: 'Camioneta: seguro, servicio, llantas y tenencia' },
  { clave: 'equipo', grupo: 'Operación', nombre: 'Mantenimiento de andamios' },
  { clave: 'limpieza', grupo: 'Operación', nombre: 'Artículos de limpieza' },
  { clave: 'claude', grupo: 'Sistemas', nombre: 'Claude' },
  { clave: 'chatgpt', grupo: 'Sistemas', nombre: 'ChatGPT' },
  { clave: 'hostinger', grupo: 'Sistemas', nombre: 'Hostinger' },
  { clave: 'render', grupo: 'Sistemas', nombre: 'Render' },
  { clave: 'otro_sistema', grupo: 'Sistemas', nombre: 'Otros sistemas', opcional: true },
  { clave: 'celular', grupo: 'Administración', nombre: 'Celular' },
  { clave: 'contador', grupo: 'Administración', nombre: 'Contador' },
  { clave: 'seguro_rc', grupo: 'Administración', nombre: 'Seguro de responsabilidad civil' },
  { clave: 'comisiones', grupo: 'Administración', nombre: 'Comisiones bancarias' },
  { clave: 'otro', grupo: 'Administración', nombre: 'Otros gastos', opcional: true },
];
const r2 = n => Math.round(n * 100) / 100;
const esMes = s => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

function migrarPyg(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS gastos (
    id INTEGER PRIMARY KEY, mes TEXT NOT NULL, categoria TEXT NOT NULL, monto REAL NOT NULL,
    frecuencia TEXT NOT NULL DEFAULT 'unico', hasta TEXT, nota TEXT, creada TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_gastos_mes ON gastos(mes);`);
}

const sumaMeses = (mes, n) => { const [y, m] = mes.split('-').map(Number), t = y * 12 + m - 1 + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
// Lo que le toca a cada mes: [{ mes, categoria, monto }]
function repartir(g, mesActual) {
  if (g.frecuencia === 'anual') return Array.from({ length: 12 }, (_, i) => ({ mes: sumaMeses(g.mes, i), categoria: g.categoria, monto: g.monto / 12 }));
  if (g.frecuencia !== 'mensual') return [{ mes: g.mes, categoria: g.categoria, monto: g.monto }];
  // Después de su último mes cuenta $0: ya se sabe que no se paga, no es un dato que falte.
  const lista = [];
  for (let m = g.mes; m <= mesActual; m = sumaMeses(m, 1)) {
    const terminado = !!g.hasta && m > g.hasta;
    lista.push({ mes: m, categoria: g.categoria, monto: terminado ? 0 : g.monto, terminado });
  }
  return lista;
}

// Solo lo que EMPIEZA con caseta o peaje: "Traslado y casetas" mezcla las dos cosas y se queda como venta.
const esCaseta = t => /^\s*(pago de |cobro de )?(casetas?|peajes?)\b/i.test(String(t || ''));
function casetasCobradas(r) {
  if (r.sucursal === 'Ensenada') return 0; // la logística de Ensenada ya está fuera de la venta
  return r.conceptos.filter(c => esCaseta(c.concepto)).reduce((s, c) => s + c.precio, 0) + (esCaseta(r.extra_concepto) ? r.extra : 0);
}

// rentas: completas, sin canceladas. traslados: Map renta_id -> fila. Devuelve los meses del año, hasta el mes actual.
function estadoResultados({ rentas, traslados, gastos, anio, mesActual }) {
  const delAnio = m => m.startsWith(`${anio}-`) && m <= mesActual;
  const rs = rentas.filter(r => delAnio(r.fecha_inicio.slice(0, 7))), gs = gastos.flatMap(g => repartir(g, mesActual)).filter(g => delAnio(g.mes));
  const primero = [...rs.map(r => r.fecha_inicio.slice(0, 7)), ...gs.map(g => g.mes)].sort()[0];
  const nuevo = mes => ({ mes, rentas: 0, toluca: 0, ensenada: 0, casetas: 0, ventas: 0, gasolina: 0, categorias: Object.fromEntries(CATEGORIAS.map(c => [c.clave, null])),
    gastos: 0, ebitda: 0, margen: null, porCobrar: 0, entregas: 0, conGasolina: 0, faltan: [], completo: true }); // categoría en null = sin capturar
  const meses = [];
  const ultimo = `${anio}-12` < mesActual ? `${anio}-12` : mesActual;
  if (primero) for (let m = Number(primero.slice(5)); m <= Number(ultimo.slice(5)); m++) meses.push(nuevo(`${anio}-${String(m).padStart(2, '0')}`));
  const porMes = new Map(meses.map(m => [m.mes, m])), sinGasolina = [];
  for (const r of rs) {
    const m = porMes.get(r.fecha_inicio.slice(0, 7));
    m.rentas++;
    m[r.sucursal === 'Ensenada' ? 'ensenada' : 'toluca'] += r.venta_ar_sin_iva;
    m.casetas += casetasCobradas(r);
    if (r.total > 0) m.porCobrar += r.venta_ar * Math.min(1, Math.max(r.saldo, 0) / r.total);
    if (r.sucursal === 'Ensenada') continue;
    m.entregas++;
    const t = traslados.get(r.id);
    if (t) { m.conGasolina++; m.gasolina += calcular(t).gasolina; }
    else sinGasolina.push({ id: r.id, folio: r.folio, cliente: r.cliente_nombre, fecha_inicio: r.fecha_inicio });
  }
  for (const g of gs) {
    const c = porMes.get(g.mes).categorias;
    c[g.categoria] = (c[g.categoria] || 0) + g.monto;
  }
  const cerrar = m => {
    for (const k of ['toluca', 'ensenada', 'casetas', 'gasolina', 'porCobrar']) m[k] = r2(m[k]);
    for (const [k, v] of Object.entries(m.categorias)) if (v !== null) m.categorias[k] = r2(v);
    m.ventas = r2(m.toluca + m.ensenada - m.casetas);
    m.gastos = r2(Object.values(m.categorias).reduce((s, v) => s + (v || 0), m.gasolina));
    m.ebitda = r2(m.ventas - m.gastos);
    m.margen = m.ventas > 0 ? m.ebitda / m.ventas : null;
    return m;
  };
  for (const m of meses.map(cerrar)) {
    m.faltan = CATEGORIAS.filter(c => !c.opcional && m.categorias[c.clave] === null).map(c => c.clave);
    m.completo = !m.faltan.length && m.conGasolina === m.entregas;
  }
  const total = nuevo('total');
  for (const m of meses) {
    for (const k of ['rentas', 'toluca', 'ensenada', 'casetas', 'gasolina', 'porCobrar', 'entregas', 'conGasolina']) total[k] += m[k];
    for (const [k, v] of Object.entries(m.categorias)) if (v !== null) total.categorias[k] = (total.categorias[k] || 0) + v;
  }
  total.faltan = CATEGORIAS.filter(c => meses.some(m => m.faltan.includes(c.clave))).map(c => c.clave);
  total.completo = meses.every(m => m.completo);
  return { anio, mesActual, meses, total: cerrar(total), sinGasolina };
}

function crearPyg({ all, get, run, hoy, bad, HttpError, todasRentas }) {
  function ver(anioPedido) {
    const mesActual = hoy().slice(0, 7), rentas = todasRentas().filter(r => r.estado !== 'cancelada');
    const gastos = all('SELECT id, mes, categoria, monto, frecuencia, hasta, nota FROM gastos ORDER BY mes DESC, id DESC');
    const anios = [...new Set([mesActual, ...rentas.map(r => r.fecha_inicio.slice(0, 7)), ...gastos.flatMap(g => repartir(g, mesActual)).map(g => g.mes)].filter(m => m <= mesActual).map(m => m.slice(0, 4)))].sort().reverse();
    const anio = anios.includes(anioPedido) ? anioPedido : anios[0];
    const traslados = new Map(all('SELECT * FROM traslados WHERE renta_id IS NOT NULL').map(t => [t.renta_id, t]));
    return { ...estadoResultados({ rentas, traslados, gastos, anio, mesActual }), anios, categorias: CATEGORIAS, detalle: gastos.filter(g => repartir(g, mesActual).some(x => !x.terminado && x.mes.startsWith(`${anio}-`))) };
  }
  function validar(b) {
    if (!esMes(b.mes)) throw bad('Elige el mes del gasto');
    if (b.mes > hoy().slice(0, 7)) throw bad('Ese mes todavía no empieza');
    if (!CATEGORIAS.some(c => c.clave === b.categoria)) throw bad('Elige el tipo de gasto');
    const monto = Number(b.monto);
    if (String(b.monto ?? '').trim() === '' || !Number.isFinite(monto) || monto < 0) throw bad('Escribe el monto (0 si ese mes no gastaste)');
    const frecuencia = b.frecuencia || 'unico';
    if (!['unico', 'mensual', 'anual'].includes(frecuencia)) throw bad('Elige cómo se paga');
    const hasta = frecuencia === 'mensual' && b.hasta ? b.hasta : null;
    if (hasta && (!esMes(hasta) || hasta < b.mes)) throw bad('El último mes no puede ser antes del primero');
    return [b.mes, b.categoria, r2(monto), frecuencia, hasta, String(b.nota ?? '').trim().slice(0, 300) || null];
  }
  const existe = id => { if (!get('SELECT id FROM gastos WHERE id = ?', id)) throw new HttpError(404, 'Gasto no encontrado'); };

  function rutas(route) {
    route('GET', /^\/api\/pyg$/, (ctx) => ver(ctx.query.get('anio')));
    route('POST', /^\/api\/gastos$/, (ctx) => {
      run('INSERT INTO gastos (mes, categoria, monto, frecuencia, hasta, nota, creada) VALUES (?,?,?,?,?,?,?)', ...validar(ctx.body), new Date().toISOString());
      return { ok: true };
    });
    route('PUT', /^\/api\/gastos\/(\d+)$/, (ctx, id) => {
      existe(id);
      run('UPDATE gastos SET mes = ?, categoria = ?, monto = ?, frecuencia = ?, hasta = ?, nota = ? WHERE id = ?', ...validar(ctx.body), id);
      return { ok: true };
    });
    route('DELETE', /^\/api\/gastos\/(\d+)$/, (ctx, id) => { existe(id); run('DELETE FROM gastos WHERE id = ?', id); return { ok: true }; });
  }
  return { rutas };
}

module.exports = { CATEGORIAS, migrarPyg, crearPyg, estadoResultados, casetasCobradas };
