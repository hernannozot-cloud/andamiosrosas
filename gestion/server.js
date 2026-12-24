'use strict';
// Gestión Andamios Rosas — servidor local (sin dependencias, Node 22+).
// Datos en SQLite (node:sqlite) fuera de OneDrive; acceso protegido con PIN.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { htmlCotizacion, htmlNotaServicio, generarPdf } = require('./cotizacion-pdf');
const { migrarCrm, crearCrm } = require('./crm');
const { migrarTraslados, crearTraslados } = require('./traslados');
const { migrarPyg, crearPyg, casetasCobradas } = require('./pyg');

require(path.join(__dirname, '..', 'sitio-web', 'logic.js')); // define globalThis.AR (tarifario)
const AR = globalThis.AR;

const DATA_DIR = process.env.GESTION_DATA_DIR || path.join(os.homedir(), 'AndamiosRosasData');
fs.mkdirSync(DATA_DIR, { recursive: true });
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
let config = {};
try { config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { /* primera vez */ }
let primeraVez = false;
if (!config.pin || !config.secret) {
  config.pin = config.pin || String(crypto.randomInt(100000, 1000000));
  config.secret = config.secret || crypto.randomBytes(32).toString('hex');
  config.port = config.port || 8810;
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
  primeraVez = true;
}
// En el servidor (Render) el PIN y la clave de sesiones pueden venir de variables de entorno;
// tienen prioridad sobre config.json y nunca se escriben en disco.
const PIN_ENV = (process.env.GESTION_PIN || '').trim();
if (PIN_ENV) config.pin = PIN_ENV;
if (process.env.GESTION_SECRET) config.secret = process.env.GESTION_SECRET;
const PORT = Number(process.env.PORT) || config.port;
// Detrás del proxy HTTPS de Render: la IP real y el protocolo vienen en encabezados del proxy.
const TRUST_PROXY = process.env.GESTION_TRUST_PROXY === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const FOTOS_DIR = path.join(__dirname, '..', 'sitio-web', 'assets', 'productos');
const DB_PATH = path.join(DATA_DIR, 'gestion.db');
// Con GESTION_DATA_DIR (servidor) solo se respalda dentro de esa carpeta; en la PC también en gestion/respaldos (OneDrive).
const BACKUP_DIRS = [path.join(DATA_DIR, 'respaldos'), ...(process.env.GESTION_DATA_DIR ? [] : [path.join(__dirname, 'respaldos')])];

// ---------- Base de datos ----------
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS activos (
  id INTEGER PRIMARY KEY, codigo TEXT UNIQUE NOT NULL, tipo TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'accesorio', valor REAL DEFAULT 0, renta_dia REAL DEFAULT 0,
  estado TEXT NOT NULL DEFAULT 'Disponible', condicion TEXT, ubicacion TEXT, notas TEXT
);
CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, telefono TEXT, direccion TEXT, notas TEXT
);
CREATE TABLE IF NOT EXISTS rentas (
  id INTEGER PRIMARY KEY, folio TEXT, cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  fecha_inicio TEXT NOT NULL, dias INTEGER NOT NULL, direccion TEXT,
  estado TEXT NOT NULL DEFAULT 'apartada', fecha_devolucion TEXT,
  extra REAL NOT NULL DEFAULT 0, extra_concepto TEXT, notas TEXT, creada TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS renta_activos (
  renta_id INTEGER NOT NULL REFERENCES rentas(id) ON DELETE CASCADE,
  activo_id INTEGER NOT NULL REFERENCES activos(id), precio_dia REAL NOT NULL,
  PRIMARY KEY (renta_id, activo_id)
);
CREATE TABLE IF NOT EXISTS pagos (
  id INTEGER PRIMARY KEY, renta_id INTEGER NOT NULL REFERENCES rentas(id) ON DELETE CASCADE,
  fecha TEXT NOT NULL, monto REAL NOT NULL, tipo TEXT NOT NULL DEFAULT 'pago', nota TEXT
);
CREATE INDEX IF NOT EXISTS idx_ra_activo ON renta_activos(activo_id);
CREATE INDEX IF NOT EXISTS idx_pagos_renta ON pagos(renta_id);
CREATE TABLE IF NOT EXISTS cotizaciones (
  id INTEGER PRIMARY KEY, folio TEXT UNIQUE, fecha TEXT NOT NULL,
  cliente_id INTEGER REFERENCES clientes(id), nombre TEXT NOT NULL, telefono TEXT, direccion TEXT,
  dias INTEGER NOT NULL, fecha_traslado TEXT, fecha_recoleccion TEXT,
  subtotal REAL NOT NULL DEFAULT 0, logistico REAL NOT NULL DEFAULT 0, iva_pct REAL NOT NULL DEFAULT 16,
  estatus TEXT NOT NULL DEFAULT 'Pendiente', notas TEXT,
  renta_id INTEGER REFERENCES rentas(id), creada TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS importaciones (nombre TEXT PRIMARY KEY, fecha TEXT NOT NULL);
-- Notas de servicio: una por renta, con su propio folio consecutivo (NS-0001). El contenido sale de la renta al momento de imprimir.
CREATE TABLE IF NOT EXISTS notas_servicio (
  id INTEGER PRIMARY KEY, folio TEXT UNIQUE NOT NULL, renta_id INTEGER NOT NULL UNIQUE REFERENCES rentas(id) ON DELETE CASCADE,
  fecha TEXT NOT NULL, creada TEXT NOT NULL
);
-- Equipo realmente entregado en cada renta (por tipo). Es lo que mide la utilización y el inventario en renta;
-- las piezas de renta_activos solo sirven para el precio.
CREATE TABLE IF NOT EXISTS renta_equipo (
  renta_id INTEGER NOT NULL REFERENCES rentas(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL, cantidad INTEGER NOT NULL CHECK (cantidad > 0),
  PRIMARY KEY (renta_id, tipo)
);
CREATE TABLE IF NOT EXISTS cotizacion_items (
  cotizacion_id INTEGER NOT NULL REFERENCES cotizaciones(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL, cantidad INTEGER NOT NULL, precio_dia REAL NOT NULL,
  PRIMARY KEY (cotizacion_id, tipo)
);
`);
// Migración: las rentas pueden llevar IVA (viene de la cotización).
// Migración: vigencia de cotizaciones pendientes (pasan solas a "No contratada" a los N días).
const colsCot = db.prepare('PRAGMA table_info(cotizaciones)').all().map(c => c.name);
if (!colsCot.includes('pendiente_desde')) {
  db.exec('ALTER TABLE cotizaciones ADD COLUMN pendiente_desde TEXT');
  db.exec('UPDATE cotizaciones SET pendiente_desde = fecha WHERE pendiente_desde IS NULL');
}
if (!colsCot.includes('cerrada_auto')) db.exec('ALTER TABLE cotizaciones ADD COLUMN cerrada_auto TEXT');
// Migración: sucursal de cada cotización (Toluca o Ensenada). Las que ya existían son de Toluca.
if (!colsCot.includes('sucursal')) db.exec("ALTER TABLE cotizaciones ADD COLUMN sucursal TEXT NOT NULL DEFAULT 'Toluca'");
const SUCURSALES = ['Toluca', 'Ensenada'];
// Migración: sucursal de cada renta. Toma la de su cotización (si viene de una); las demás son de Toluca.
if (!db.prepare('PRAGMA table_info(rentas)').all().some(c => c.name === 'sucursal')) {
  db.exec("ALTER TABLE rentas ADD COLUMN sucursal TEXT NOT NULL DEFAULT 'Toluca'");
  db.exec(`UPDATE rentas SET sucursal = (SELECT q.sucursal FROM cotizaciones q WHERE q.renta_id = rentas.id)
    WHERE EXISTS (SELECT 1 FROM cotizaciones q WHERE q.renta_id = rentas.id)`);
}
// Migración: sucursal de cada pieza del inventario. Lo que ya existía es de Toluca.
if (!db.prepare('PRAGMA table_info(activos)').all().some(c => c.name === 'sucursal')) {
  db.exec("ALTER TABLE activos ADD COLUMN sucursal TEXT NOT NULL DEFAULT 'Toluca'");
}
// Una sola vez: el equipo que se mandó de Toluca a Ensenada (6 andamios plegables, 1 juego de 4 llantas y 1 repisa).
// Se eligen piezas disponibles que no estén en una renta vigente, empezando por los códigos más altos.
if (!db.prepare("SELECT 1 FROM importaciones WHERE nombre = 'ensenada_inicial'").get()) {
  db.exec('BEGIN');
  try {
    for (const [tipo, n] of [['Andamio Plegable', 6], ['Llanta', 4], ['Repisa de Trabajo', 1]]) {
      const ids = db.prepare(`SELECT a.id FROM activos a WHERE a.tipo = ? AND a.estado = 'Disponible' AND a.sucursal = 'Toluca'
        AND a.id NOT IN (SELECT ra.activo_id FROM renta_activos ra JOIN rentas r ON r.id = ra.renta_id WHERE r.estado IN ('apartada','activa'))
        ORDER BY a.codigo DESC LIMIT ?`).all(tipo, n).map(x => x.id);
      for (const id of ids) db.prepare("UPDATE activos SET sucursal = 'Ensenada' WHERE id = ?").run(id);
      console.log(`Ensenada: ${ids.length} de ${n} "${tipo}" asignadas.`);
    }
    db.prepare("INSERT INTO importaciones (nombre, fecha) VALUES ('ensenada_inicial', ?)").run(new Date().toLocaleDateString('en-CA'));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// Migración: conceptos adicionales (trabajos como instalar lámparas o cambiar focos) en cotizaciones y rentas.
// Se guardan como JSON: [{ concepto, precio }], con el precio total del trabajo sin IVA (no se multiplica por días).
for (const tabla of ['cotizaciones', 'rentas']) {
  if (!db.prepare(`PRAGMA table_info(${tabla})`).all().some(c => c.name === 'conceptos')) db.exec(`ALTER TABLE ${tabla} ADD COLUMN conceptos TEXT`);
}
const leerConceptos = t => { try { const l = JSON.parse(t || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
const sumaConceptos = l => Math.round(l.reduce((s, x) => s + x.precio, 0) * 100) / 100;
function validarConceptos(lista) {
  if (!Array.isArray(lista)) throw bad('Conceptos inválidos');
  if (lista.length > 30) throw bad('Máximo 30 conceptos adicionales');
  return lista.map(x => ({ concepto: String(x?.concepto ?? '').trim(), precio: String(x?.precio ?? '').trim() }))
    .filter(x => x.concepto || x.precio)
    .map(x => {
      if (!x.concepto) throw bad('Escribe la descripción del concepto adicional');
      if (x.concepto.length > 300) throw bad('La descripción del concepto es muy larga (máximo 300 letras)');
      const precio = Number(x.precio);
      if (x.precio === '' || !Number.isFinite(precio) || precio < 0) throw bad(`Escribe el precio de "${x.concepto}"`);
      return { concepto: x.concepto, precio: Math.round(precio * 100) / 100 };
    });
}
const sucursalValida = s => { if (s && !SUCURSALES.includes(String(s))) throw bad('Sucursal inválida'); return s ? String(s) : null; };
if (!db.prepare('PRAGMA table_info(rentas)').all().some(c => c.name === 'iva_pct')) {
  db.exec('ALTER TABLE rentas ADD COLUMN iva_pct REAL NOT NULL DEFAULT 0');
}
// Migración: forma de pago por pago (efectivo / transferencia) y factura por renta.
if (!db.prepare('PRAGMA table_info(pagos)').all().some(c => c.name === 'forma')) {
  db.exec('ALTER TABLE pagos ADD COLUMN forma TEXT');
  // Los pagos importados traían la forma escrita en la nota ("Transferencia", "Efectivo", "Pagado en efectivo").
  db.exec("UPDATE pagos SET forma = 'transferencia' WHERE lower(COALESCE(nota, '')) LIKE '%transfer%'");
  db.exec("UPDATE pagos SET forma = 'efectivo' WHERE forma IS NULL AND lower(COALESCE(nota, '')) LIKE '%efectivo%'");
}
// Tipo de cliente: 'B2B' (empresa), 'B2C' (particular) o NULL (sin clasificar).
if (!db.prepare('PRAGMA table_info(clientes)').all().some(c => c.name === 'tipo')) db.exec('ALTER TABLE clientes ADD COLUMN tipo TEXT');
const colsRentas = db.prepare('PRAGMA table_info(rentas)').all().map(c => c.name);
if (!colsRentas.includes('facturada')) db.exec('ALTER TABLE rentas ADD COLUMN facturada INTEGER NOT NULL DEFAULT 0');
if (!colsRentas.includes('factura_folio')) db.exec('ALTER TABLE rentas ADD COLUMN factura_folio TEXT');
migrarCrm(db); // apartado CRM: prospectos, historial de contactos y campos de seguimiento en cotizaciones
migrarTraslados(db); // km, gasolina y casetas de cada entrega
migrarPyg(db); // gastos capturados por mes para el P&L
const FORMAS_PAGO = { efectivo: 'Efectivo', transferencia: 'Transferencia' };

const all = (sql, ...p) => db.prepare(sql).all(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);
// Transacción reentrante: la primera abre BEGIN; las anidadas usan SAVEPOINT.
let txProfundidad = 0;
function tx(fn) {
  const sp = `sp${txProfundidad}`;
  db.exec(txProfundidad === 0 ? 'BEGIN' : `SAVEPOINT ${sp}`);
  txProfundidad++;
  try {
    const r = fn();
    txProfundidad--;
    db.exec(txProfundidad === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return r;
  } catch (e) {
    txProfundidad--;
    db.exec(txProfundidad === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw e;
  }
}

// Carga inicial del inventario (exportado una sola vez desde el Excel).
if (get('SELECT COUNT(*) c FROM activos').c === 0) {
  const seed = path.join(DATA_DIR, 'inventario-inicial.json');
  if (fs.existsSync(seed)) {
    const rows = JSON.parse(fs.readFileSync(seed, 'utf8'));
    tx(() => rows.forEach(a => run(
      'INSERT OR IGNORE INTO activos (codigo,tipo,categoria,valor,renta_dia,estado,condicion,ubicacion,notas) VALUES (?,?,?,?,?,?,?,?,?)',
      a.codigo, a.tipo, /^andamio/i.test(a.tipo) ? 'andamio' : 'accesorio', a.valor || 0, a.renta_dia || 0,
      a.estado || 'Disponible', a.condicion || null, a.ubicacion || null, a.notas || null)));
    console.log(`Inventario inicial importado: ${rows.length} activos.`);
  }
}

// Carga inicial de cotizaciones históricas (exportadas una sola vez desde el Excel).
if (get('SELECT COUNT(*) c FROM cotizaciones').c === 0) {
  const seed = path.join(DATA_DIR, 'cotizaciones-iniciales.json');
  if (fs.existsSync(seed)) {
    const rows = JSON.parse(fs.readFileSync(seed, 'utf8'));
    tx(() => rows.forEach(q => {
      const id = Number(run(`INSERT OR IGNORE INTO cotizaciones (folio, fecha, nombre, direccion, dias, fecha_traslado, fecha_recoleccion,
        subtotal, logistico, iva_pct, estatus, notas, creada, pendiente_desde) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      q.folio, q.fecha, q.nombre, q.direccion || null, q.dias || 1, q.fecha_traslado || null, q.fecha_recoleccion || null,
      q.subtotal || 0, q.logistico || 0, q.iva_pct ?? 16, q.estatus || 'Pendiente', q.notas || null, new Date().toISOString(), q.fecha).lastInsertRowid);
      if (id && q.tipo && q.cantidad) {
        run('INSERT OR IGNORE INTO cotizacion_items (cotizacion_id, tipo, cantidad, precio_dia) VALUES (?,?,?,?)', id, q.tipo, q.cantidad, q.precio_dia || 0);
      }
    }));
    console.log(`Cotizaciones históricas importadas: ${rows.length}.`);
  }
}

// ---------- Fechas ----------
const fmt = d => d.toLocaleDateString('en-CA');
const hoy = () => fmt(new Date());
const parse = s => new Date(`${s}T00:00:00`);
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return fmt(d); };
const diffDays = (a, b) => Math.round((parse(a) - parse(b)) / 86400000); // a - b
const esFecha = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parse(s));

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => new HttpError(400, msg);

// ---------- Disponibilidad ----------
// Cada sucursal tiene su propio inventario: con `suc` ('Toluca' o 'Ensenada') solo cuentan sus piezas y sus rentas;
// sin `suc` se cuenta todo junto (vista "Todas").
function ocupados(tipo, inicio, dias, excluirRenta = 0, suc = null) {
  const fin = addDays(inicio, dias);
  const t = hoy();
  const set = new Set();
  const rows = all(`SELECT ra.activo_id, r.fecha_inicio, r.dias, r.estado
    FROM renta_activos ra JOIN rentas r ON r.id = ra.renta_id JOIN activos a ON a.id = ra.activo_id
    WHERE r.estado IN ('apartada','activa') AND a.tipo = ? AND r.id != ? AND (? IS NULL OR a.sucursal = ?)`, tipo, excluirRenta, suc, suc);
  for (const r of rows) {
    let finR = addDays(r.fecha_inicio, r.dias);
    if (r.estado === 'activa' && finR <= t) finR = addDays(t, 1); // vencida: sigue en obra
    if (r.fecha_inicio < fin && finR > inicio) set.add(r.activo_id);
  }
  return set;
}
function libres(tipo, inicio, dias, excluirRenta = 0, suc = null) {
  const busy = ocupados(tipo, inicio, dias, excluirRenta, suc);
  return all("SELECT * FROM activos WHERE tipo = ? AND estado = 'Disponible' AND (? IS NULL OR sucursal = ?) ORDER BY codigo", tipo, suc, suc)
    .filter(a => !busy.has(a.id));
}
// La disponibilidad y lo "en renta" salen del EQUIPO ENTREGADO de cada renta (renta_equipo), por cantidad de cada tipo.
const operativosTipo = (tipo, suc = null) => get("SELECT COUNT(*) n FROM activos WHERE tipo = ? AND estado = 'Disponible' AND (? IS NULL OR sucursal = ?)", tipo, suc, suc).n;
function usoMaximo(tipo, inicio, dias, excluirRenta = 0, suc = null) { // máximo de piezas del tipo en uso en un mismo día del periodo
  const fin = addDays(inicio, dias), t = hoy();
  const rows = all(`SELECT e.cantidad, r.fecha_inicio, r.dias, r.estado FROM renta_equipo e JOIN rentas r ON r.id = e.renta_id
    WHERE e.tipo = ? AND r.estado IN ('apartada','activa') AND r.id != ? AND (? IS NULL OR r.sucursal = ?)`, tipo, excluirRenta, suc, suc);
  const periodos = rows.map(r => {
    let finR = addDays(r.fecha_inicio, r.dias);
    if (r.estado === 'activa' && finR <= t) finR = addDays(t, 1); // vencida: sigue en obra
    return { ini: r.fecha_inicio, fin: finR, n: r.cantidad };
  }).filter(p => p.ini < fin && p.fin > inicio);
  let max = 0;
  for (let d = inicio; d < fin; d = addDays(d, 1)) max = Math.max(max, periodos.filter(p => p.ini <= d && d < p.fin).reduce((s, p) => s + p.n, 0));
  return max;
}
const disponiblesTipo = (tipo, inicio, dias, excluirRenta = 0, suc = null) =>
  Math.max(0, operativosTipo(tipo, suc) - usoMaximo(tipo, inicio, dias, excluirRenta, suc));
// Resumen por tipo de pieza. Con `suc`, los conteos son solo de esa sucursal (los tipos que no tiene salen en 0).
function tiposResumen(inicio = hoy(), dias = 1, suc = null) {
  const tipos = all(`SELECT tipo, categoria, SUM(? IS NULL OR sucursal = ?) total,
      SUM(estado = 'Disponible' AND (? IS NULL OR sucursal = ?)) operativos,
      SUM(estado = 'Mantenimiento' AND (? IS NULL OR sucursal = ?)) mantenimiento, SUM(estado = 'Baja' AND (? IS NULL OR sucursal = ?)) baja,
      SUM(sucursal = 'Toluca') pz_toluca, SUM(sucursal = 'Ensenada') pz_ensenada,
      MIN(renta_dia) renta_dia FROM activos GROUP BY tipo, categoria ORDER BY categoria, tipo`, suc, suc, suc, suc, suc, suc, suc, suc);
  const enRenta = new Map(all(`SELECT e.tipo, SUM(e.cantidad) n FROM renta_equipo e JOIN rentas r ON r.id = e.renta_id
      WHERE r.estado = 'activa' AND (? IS NULL OR r.sucursal = ?) GROUP BY e.tipo`, suc, suc).map(x => [x.tipo, x.n]));
  return tipos.map(t => ({
    ...t, rentados: enRenta.get(t.tipo) || 0,
    disponibles: disponiblesTipo(t.tipo, inicio, dias, 0, suc),
    porSucursal: { Toluca: t.pz_toluca, Ensenada: t.pz_ensenada },
    foto: fotoDe(t.tipo),
  }));
}
function fotoDe(tipo) {
  const t = tipo.toLowerCase();
  // Fotos propias del sistema (gestion/public/fotos): las plataformas de cada andamio no son la charola.
  const plataforma = !t.includes('plataforma') ? null : t.includes('plegable') ? 'plataforma-plegable.jpg'
    : t.includes('estandar') || t.includes('estándar') ? 'plataforma-estandar.jpg' : null;
  if (plataforma && fs.existsSync(path.join(PUBLIC_DIR, 'fotos', plataforma))) return `/fotos/${plataforma}`;
  const f = t.includes('andamio plegable') ? 'plegable.jpg'
    : t.includes('andamio estandar') || t.includes('andamio estándar') ? 'estandar.jpg'
    : t.includes('llanta') ? 'llantas.jpg'
    : t.includes('nivelador') ? 'niveladores.jpg'
    : t.includes('escalera') && t.includes('plegable') ? 'escalera.jpg'
    : t.includes('escalera') ? 'escalera-tradicional.jpg'
    : t.includes('repisa') || t.includes('charola') || t.includes('plataforma') ? 'charola.jpg' : null;
  return f && fs.existsSync(path.join(FOTOS_DIR, f)) ? `/img/${f}` : null;
}

// ---------- Rentas ----------
// Convenio de Ensenada: de la renta de piezas (sin IVA) a Andamios Rosas le toca el 60% y al operador el 40%;
// la logística (traslado, montaje, recolección y cualquier cargo adicional) es 100% del operador y NO es venta de
// Andamios Rosas. El IVA de la parte de Andamios Rosas se calcula aparte sobre su 60%. El operador cobra todo al cliente
// y entrega a Andamios Rosas su parte. En Toluca todo es venta de Andamios Rosas.
const PARTE_AR_ENSENADA = 0.6;
const r2 = n => Math.round(n * 100) / 100;
function parteAndamiosRosas(r, subtotal, total) {
  const adicional = r.extra + sumaConceptos(leerConceptos(r.conceptos));
  if (r.sucursal !== 'Ensenada') return { venta_ar_sin_iva: subtotal + adicional, venta_ar_iva: total - subtotal - adicional, venta_ar: total, parte_operador: 0, logistica_operador: 0 };
  const sinIva = r2(subtotal * PARTE_AR_ENSENADA), iva = r2(sinIva * (r.iva_pct || 0) / 100);
  return { venta_ar_sin_iva: sinIva, venta_ar_iva: iva, venta_ar: r2(sinIva + iva),
    parte_operador: r2(subtotal - sinIva), logistica_operador: r2(adicional) };
}
function rentaCompleta(r) {
  const piezas = all(`SELECT a.id, a.codigo, a.tipo, a.categoria, ra.precio_dia FROM renta_activos ra
    JOIN activos a ON a.id = ra.activo_id WHERE ra.renta_id = ? ORDER BY a.tipo, a.codigo`, r.id);
  const grupos = new Map();
  for (const p of piezas) {
    const g = grupos.get(p.tipo) || { tipo: p.tipo, categoria: p.categoria, cantidad: 0, precio_dia: p.precio_dia, codigos: [] };
    g.cantidad++; g.codigos.push(p.codigo); grupos.set(p.tipo, g);
  }
  const pagos = all('SELECT * FROM pagos WHERE renta_id = ? ORDER BY fecha, id', r.id);
  const subtotal = piezas.reduce((s, p) => s + p.precio_dia, 0) * r.dias;
  const conceptos = leerConceptos(r.conceptos), servicios = sumaConceptos(conceptos);
  const iva = Math.round((subtotal + r.extra + servicios) * (r.iva_pct || 0)) / 100;
  const total = subtotal + r.extra + servicios + iva;
  const ar = parteAndamiosRosas(r, subtotal, total);
  const pagado = pagos.reduce((s, p) => s + p.monto, 0);
  const fin = addDays(r.fecha_inicio, r.dias);
  const t = hoy();
  let restantes = null;
  if (r.estado === 'activa') restantes = diffDays(fin, t);
  return {
    ...r, cliente_nombre: r.cliente_nombre, cliente_telefono: r.cliente_telefono,
    fecha_fin: fin, restantes, vencida: r.estado === 'activa' && fin < t,
    grupos: [...grupos.values()], conceptos, servicios, pagos, subtotal, iva, total, pagado, saldo: Math.round((total - pagado) * 100) / 100, ...ar,
    equipo: all('SELECT tipo, cantidad FROM renta_equipo WHERE renta_id = ? ORDER BY tipo', r.id),
  };
}
const SELECT_RENTA = `SELECT r.*, c.nombre cliente_nombre, c.telefono cliente_telefono, c.direccion cliente_direccion,
    (SELECT n.folio FROM notas_servicio n WHERE n.renta_id = r.id) nota_folio, (SELECT n.fecha FROM notas_servicio n WHERE n.renta_id = r.id) nota_fecha
  FROM rentas r JOIN clientes c ON c.id = r.cliente_id`;
const rentaPorId = id => {
  const r = get(`${SELECT_RENTA} WHERE r.id = ?`, id);
  if (!r) throw new HttpError(404, 'Renta no encontrada');
  return rentaCompleta(r);
};
const todasRentas = () => all(`${SELECT_RENTA} ORDER BY r.fecha_inicio DESC, r.id DESC`).map(rentaCompleta);

function crearRenta(b) {
  const dias = Number(b.dias);
  if (!esFecha(b.fecha_inicio)) throw bad('Fecha de inicio inválida');
  if (!Number.isInteger(dias) || dias < 1 || dias > 365) throw bad('Días de renta inválidos');
  const estado = b.estado === 'activa' ? 'activa' : 'apartada';
  const lineas = (Array.isArray(b.items) ? b.items : []).filter(i => Number(i.cantidad) > 0);
  const conceptos = b.conceptos === undefined ? [] : validarConceptos(b.conceptos);
  if (!lineas.length && !conceptos.length) throw bad('Agrega al menos una pieza');
  const extra = Number(b.extra) || 0;
  const sucursal = sucursalValida(b.sucursal) || 'Toluca';
  return tx(() => {
    let clienteId = Number(b.cliente_id);
    if (!clienteId) {
      const nombre = String(b.cliente?.nombre || '').trim();
      if (!nombre) throw bad('Falta el cliente');
      clienteId = Number(run('INSERT INTO clientes (nombre, telefono, direccion) VALUES (?,?,?)',
        nombre, String(b.cliente?.telefono || '').trim() || null, b.direccion || null).lastInsertRowid);
    } else if (!get('SELECT id FROM clientes WHERE id = ?', clienteId)) throw bad('Cliente no encontrado');

    const tiposInfo = lineas.map(l => {
      const cant = Number(l.cantidad);
      if (!Number.isInteger(cant)) throw bad('Cantidad inválida');
      const tipo = String(l.tipo);
      const hay = disponiblesTipo(tipo, b.fecha_inicio, dias, 0, sucursal);
      if (hay < cant) throw bad(`En ${sucursal} solo hay ${hay} de "${tipo}" disponibles del ${b.fecha_inicio} al ${addDays(b.fecha_inicio, dias)}`);
      // Las piezas (códigos) solo se asignan como referencia y para el precio: primero las libres en esas fechas (de la misma sucursal).
      const libresIds = libres(tipo, b.fecha_inicio, dias, 0, sucursal);
      const todas = all("SELECT * FROM activos WHERE tipo = ? AND estado = 'Disponible' AND sucursal = ? ORDER BY codigo", tipo, sucursal);
      const piezas = [...libresIds, ...todas.filter(a => !libresIds.some(x => x.id === a.id))].slice(0, cant);
      return { l, cant, piezas };
    });
    const totalAndamios = tiposInfo.filter(t => t.piezas[0].categoria === 'andamio').reduce((s, t) => s + t.cant, 0);
    const ivaPct = Number(b.iva_pct) > 0 ? Number(b.iva_pct) : 0;
    const rid = Number(run(`INSERT INTO rentas (cliente_id, fecha_inicio, dias, direccion, estado, extra, extra_concepto, notas, iva_pct, creada, sucursal, conceptos)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, clienteId, b.fecha_inicio, dias, b.direccion || null, estado, extra,
      b.extra_concepto || null, b.notas || null, ivaPct, new Date().toISOString(), sucursal, JSON.stringify(conceptos)).lastInsertRowid);
    run('UPDATE rentas SET folio = ? WHERE id = ?', `R-${String(rid).padStart(4, '0')}`, rid);
    for (const { l, piezas } of tiposInfo) {
      const esAndamio = piezas[0].categoria === 'andamio';
      const manual = l.precio_dia !== undefined && l.precio_dia !== null && l.precio_dia !== '' ? Number(l.precio_dia) : null;
      if (manual !== null && !(manual >= 0)) throw bad('Precio inválido');
      for (const p of piezas) {
        const precio = manual !== null ? manual : esAndamio ? AR.precioAndamioPorDia(dias, totalAndamios) : p.renta_dia;
        run('INSERT INTO renta_activos (renta_id, activo_id, precio_dia) VALUES (?,?,?)', rid, p.id, precio);
      }
      // El equipo entregado arranca igual a lo cotizado; se ajusta después en la ficha de la renta.
      run(`INSERT INTO renta_equipo (renta_id, tipo, cantidad) VALUES (?,?,?)
        ON CONFLICT (renta_id, tipo) DO UPDATE SET cantidad = cantidad + excluded.cantidad`, rid, piezas[0].tipo, piezas.length);
    }
    return rid;
  });
}

// ---------- Cotizaciones ----------
const ESTATUS_COT = ['Pendiente', 'Contratada', 'No contratada'];
// Una cotización Pendiente pasa sola a "No contratada" cuando se cumplen N días naturales
// desde que quedó pendiente (su fecha, o el día en que se reabrió). Configurable en config.json.
// Excepción: si en el CRM tiene un próximo contacto de hoy en adelante, sigue viva hasta que pase esa fecha.
const DIAS_VIGENCIA_COT = Number(config.diasVigenciaCotizacion) > 0 ? Number(config.diasVigenciaCotizacion) : 15;
function expirarCotizaciones() {
  const t = hoy();
  const r = run("UPDATE cotizaciones SET estatus = 'No contratada', cerrada_auto = ? WHERE estatus = 'Pendiente' AND renta_id IS NULL AND pendiente_desde <= ? AND (proximo_contacto IS NULL OR proximo_contacto < ?)",
    t, addDays(t, -DIAS_VIGENCIA_COT), t);
  if (r.changes) console.log(`${r.changes} cotización(es) pasaron a "No contratada" por cumplir ${DIAS_VIGENCIA_COT} días.`);
  return r.changes;
}
function cotizacionCompleta(c) {
  const items = all('SELECT tipo, cantidad, precio_dia FROM cotizacion_items WHERE cotizacion_id = ? ORDER BY tipo', c.id);
  const conceptos = leerConceptos(c.conceptos), servicios = sumaConceptos(conceptos);
  const iva = Math.round((c.subtotal + c.logistico + servicios) * c.iva_pct) / 100;
  let vence = c.estatus === 'Pendiente' ? addDays(c.pendiente_desde || c.fecha, DIAS_VIGENCIA_COT) : null;
  if (vence && c.proximo_contacto && c.proximo_contacto >= vence) vence = addDays(c.proximo_contacto, 1);
  return { ...c, items, conceptos, servicios, iva, total: c.subtotal + c.logistico + servicios + iva, vence, restantes: vence ? diffDays(vence, hoy()) : null, dias_vigencia: DIAS_VIGENCIA_COT };
}
function cotizacionPorId(id) {
  expirarCotizaciones();
  const c = get('SELECT * FROM cotizaciones WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'Cotización no encontrada');
  return cotizacionCompleta(c);
}
const todasCotizaciones = () => { expirarCotizaciones(); return all('SELECT * FROM cotizaciones ORDER BY fecha DESC, id DESC').map(cotizacionCompleta); };
const siguienteFolio = () => `COT${String(get('SELECT COALESCE(MAX(CAST(SUBSTR(folio, 4) AS INTEGER)), 0) n FROM cotizaciones').n + 1).padStart(3, '0')}`;

// Valida los datos de una cotización (nueva o editada) y calcula precios y subtotal.
function prepararCotizacion(b) {
  const dias = Number(b.dias);
  if (!Number.isInteger(dias) || dias < 1 || dias > 365) throw bad('Días de renta inválidos');
  const nombre = String(b.nombre || '').trim();
  if (!nombre) throw bad('Falta el nombre del cliente');
  const fecha = esFecha(b.fecha) ? b.fecha : hoy();
  for (const f of ['fecha_traslado', 'fecha_recoleccion']) if (b[f] && !esFecha(b[f])) throw bad('Fecha inválida');
  const logistico = Number(b.logistico) || 0;
  if (logistico < 0) throw bad('La logística no puede ser negativa');
  const ivaPct = b.iva_pct !== undefined && b.iva_pct !== null && b.iva_pct !== '' && Number.isFinite(Number(b.iva_pct)) ? Number(b.iva_pct) : 16;
  const porTipo = new Map();
  for (const i of Array.isArray(b.items) ? b.items : []) {
    const cant = Number(i.cantidad);
    if (!(cant > 0)) continue;
    if (!Number.isInteger(cant)) throw bad('Cantidad inválida');
    const prev = porTipo.get(String(i.tipo));
    porTipo.set(String(i.tipo), { ...i, cantidad: (prev?.cantidad || 0) + cant });
  }
  const conceptos = b.conceptos === undefined ? null : validarConceptos(b.conceptos); // null = no se enviaron (al editar se conservan)
  if (!porTipo.size && !conceptos?.length) throw bad('Agrega al menos una pieza o un concepto adicional');
  const lineas = [...porTipo.entries()].map(([tipo, l]) => {
    const info = get('SELECT categoria, MIN(renta_dia) renta_dia FROM activos WHERE tipo = ?', tipo);
    if (!info?.categoria) throw bad(`Tipo de pieza desconocido: ${tipo}`);
    return { tipo, cantidad: l.cantidad, categoria: info.categoria, renta_dia: info.renta_dia, manual: l.precio_dia };
  });
  const nAndamios = lineas.filter(l => l.categoria === 'andamio').reduce((s, l) => s + l.cantidad, 0);
  let subtotal = 0;
  for (const l of lineas) {
    const manual = l.manual !== undefined && l.manual !== null && l.manual !== '' ? Number(l.manual) : null;
    if (manual !== null && !(manual >= 0)) throw bad('Precio inválido');
    l.precio = manual !== null ? manual : l.categoria === 'andamio' ? AR.precioAndamioPorDia(dias, nAndamios) : l.renta_dia;
    subtotal += l.cantidad * l.precio * dias;
  }
  const clienteId = Number(b.cliente_id) || null;
  if (clienteId && !get('SELECT id FROM clientes WHERE id = ?', clienteId)) throw bad('Cliente no encontrado');
  // Sin sucursal: la nueva queda en Toluca y la editada conserva la suya.
  const sucursal = sucursalValida(b.sucursal);
  return { dias, nombre, fecha, logistico, ivaPct, lineas, subtotal, conceptos, clienteId, sucursal,
    telefono: String(b.telefono || '').trim() || null, direccion: b.direccion || null,
    traslado: b.fecha_traslado || null, recoleccion: b.fecha_recoleccion || null, notas: b.notas || null };
}

function crearCotizacion(b) {
  const d = prepararCotizacion(b);
  return tx(() => {
    const id = Number(run(`INSERT INTO cotizaciones (folio, fecha, cliente_id, nombre, telefono, direccion, dias, fecha_traslado, fecha_recoleccion,
      subtotal, logistico, iva_pct, estatus, notas, creada, pendiente_desde, sucursal, conceptos) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    siguienteFolio(), d.fecha, d.clienteId, d.nombre, d.telefono, d.direccion, d.dias, d.traslado, d.recoleccion, d.subtotal, d.logistico, d.ivaPct,
    'Pendiente', d.notas, new Date().toISOString(), d.fecha, d.sucursal || 'Toluca', JSON.stringify(d.conceptos || [])).lastInsertRowid); // toda cotización nueva nace Pendiente
    for (const l of d.lineas) run('INSERT INTO cotizacion_items (cotizacion_id, tipo, cantidad, precio_dia) VALUES (?,?,?,?)', id, l.tipo, l.cantidad, l.precio);
    crm.vincularProspecto(id, b.prospecto_id, d.telefono);
    return id;
  });
}

// Edición completa de una cotización. Conserva folio, estatus y vigencia.
// Si ya se convirtió en renta, lo que cambie aquí (días, precios, logística, IVA) se aplica también a la renta, para que
// lo cotizado y lo cobrado cuadren. También se pueden cambiar las cantidades de piezas: la renta toma las nuevas cantidades
// y el equipo entregado sube o baja lo mismo que cambió lo cotizado (si se ajustó a mano en la renta, ese ajuste se conserva).
function actualizarCotizacion(id, b) {
  const c = get('SELECT * FROM cotizaciones WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'Cotización no encontrada');
  const d = prepararCotizacion(b);
  // Una renta apartada (aún no entregada) sigue la fecha de traslado de su cotización: si la mueves, la renta se mueve con ella,
  // y se revisa que el equipo esté disponible en las nuevas fechas. Una renta ya entregada conserva su fecha de inicio.
  let nuevoInicio = null, ren = null, equipoNuevo = null;
  const nuevas = new Map(d.lineas.map(l => [l.tipo, l.cantidad]));
  const conceptosJson = d.conceptos ? JSON.stringify(d.conceptos) : c.conceptos;
  const sucRenta = d.sucursal || c.sucursal || 'Toluca'; // la renta queda en la sucursal de la cotización y usa su inventario
  if (c.renta_id) {
    ren = get('SELECT estado, fecha_inicio, dias FROM rentas WHERE id = ?', c.renta_id);
    const antes = new Map(all('SELECT tipo, cantidad FROM cotizacion_items WHERE cotizacion_id = ?', id).map(i => [i.tipo, i.cantidad]));
    equipoNuevo = new Map(all('SELECT tipo, cantidad FROM renta_equipo WHERE renta_id = ?', c.renta_id).map(e => [e.tipo, e.cantidad]));
    for (const tipo of new Set([...antes.keys(), ...nuevas.keys()])) {
      const delta = (nuevas.get(tipo) || 0) - (antes.get(tipo) || 0);
      if (delta) equipoNuevo.set(tipo, Math.max(0, (equipoNuevo.get(tipo) || 0) + delta));
    }
    const subio = tipo => (nuevas.get(tipo) || 0) > (antes.get(tipo) || 0);
    let inicio = ren.fecha_inicio;
    if (ren.estado === 'apartada') {
      inicio = d.traslado && d.traslado !== ren.fecha_inicio ? d.traslado : ren.fecha_inicio;
      if (inicio !== ren.fecha_inicio) nuevoInicio = inicio;
    }
    // En rentas vigentes se revisa que alcance el equipo: los tipos que suben y, si la renta apartada cambia de fechas, todos.
    if (ren.estado === 'apartada' || ren.estado === 'activa') {
      const cambiaFechas = ren.estado === 'apartada' && (inicio !== ren.fecha_inicio || d.dias !== ren.dias);
      for (const [tipo, n] of equipoNuevo) {
        if (n > 0 && (cambiaFechas || subio(tipo))) {
          const hay = disponiblesTipo(tipo, inicio, d.dias, c.renta_id, sucRenta);
          if (hay < n) throw bad(`En ${sucRenta} solo hay ${hay} de "${tipo}" disponibles del ${inicio} al ${addDays(inicio, d.dias)} (necesitas ${n})`);
        }
      }
    }
  }
  tx(() => {
    run(`UPDATE cotizaciones SET fecha = ?, cliente_id = ?, nombre = ?, telefono = ?, direccion = ?, dias = ?, fecha_traslado = ?, fecha_recoleccion = ?,
      subtotal = ?, logistico = ?, iva_pct = ?, notas = ?, sucursal = ?, conceptos = ? WHERE id = ?`,
    d.fecha, d.clienteId, d.nombre, d.telefono, d.direccion, d.dias, d.traslado, d.recoleccion, d.subtotal, d.logistico, d.ivaPct, d.notas,
    d.sucursal || c.sucursal || 'Toluca', conceptosJson, id);
    run('DELETE FROM cotizacion_items WHERE cotizacion_id = ?', id);
    for (const l of d.lineas) run('INSERT INTO cotizacion_items (cotizacion_id, tipo, cantidad, precio_dia) VALUES (?,?,?,?)', id, l.tipo, l.cantidad, l.precio);
    if (c.renta_id) {
      const r = get('SELECT extra_concepto FROM rentas WHERE id = ?', c.renta_id);
      run('UPDATE rentas SET dias = ?, iva_pct = ?, extra = ?, extra_concepto = ?, direccion = COALESCE(?, direccion), fecha_inicio = COALESCE(?, fecha_inicio), sucursal = ?, conceptos = ? WHERE id = ?',
        d.dias, d.ivaPct > 0 ? d.ivaPct : 0, d.logistico,
        d.logistico > 0 ? (r?.extra_concepto || `Traslado, montaje, desmontaje y recolección (${c.folio})`) : null, d.direccion, nuevoInicio,
        d.sucursal || c.sucursal || 'Toluca', conceptosJson, c.renta_id);
      // Piezas (códigos) de la renta: tantas por tipo como diga la cotización. Se quitan las sobrantes y se agregan las que falten,
      // primero las libres en esas fechas (igual que al crear la renta).
      const inicio = nuevoInicio || ren.fecha_inicio;
      const asignadas = all(`SELECT ra.activo_id, a.tipo FROM renta_activos ra JOIN activos a ON a.id = ra.activo_id
        WHERE ra.renta_id = ? ORDER BY a.codigo DESC`, c.renta_id);
      for (const tipo of new Set([...asignadas.map(x => x.tipo), ...nuevas.keys()])) {
        const tiene = asignadas.filter(x => x.tipo === tipo).map(x => x.activo_id), quiere = nuevas.get(tipo) || 0;
        for (const aid of tiene.slice(0, Math.max(0, tiene.length - quiere))) {
          run('DELETE FROM renta_activos WHERE renta_id = ? AND activo_id = ?', c.renta_id, aid);
        }
        if (quiere > tiene.length) {
          const ya = new Set(tiene), libresT = libres(tipo, inicio, d.dias, c.renta_id, sucRenta).filter(a => !ya.has(a.id));
          const resto = all("SELECT * FROM activos WHERE tipo = ? AND estado = 'Disponible' AND sucursal = ? ORDER BY codigo", tipo, sucRenta)
            .filter(a => !ya.has(a.id) && !libresT.some(x => x.id === a.id));
          const extra = [...libresT, ...resto].slice(0, quiere - tiene.length);
          if (extra.length < quiere - tiene.length) throw bad(`No hay suficientes piezas de "${tipo}" en el inventario (necesitas ${quiere})`);
          const precio = d.lineas.find(l => l.tipo === tipo).precio;
          for (const a of extra) run('INSERT INTO renta_activos (renta_id, activo_id, precio_dia) VALUES (?,?,?)', c.renta_id, a.id, precio);
        }
      }
      run('DELETE FROM renta_equipo WHERE renta_id = ?', c.renta_id);
      for (const [tipo, n] of equipoNuevo) if (n > 0) run('INSERT INTO renta_equipo (renta_id, tipo, cantidad) VALUES (?,?,?)', c.renta_id, tipo, n);
      for (const l of d.lineas) {
        run('UPDATE renta_activos SET precio_dia = ? WHERE renta_id = ? AND activo_id IN (SELECT id FROM activos WHERE tipo = ?)', l.precio, c.renta_id, l.tipo);
      }
    }
  });
}

// ---------- Reportes ----------
// sucursal: 'Toluca' o 'Ensenada' para ver solo esa; vacío = total de las dos (y además el desglose por sucursal).
function reportes(desde, hasta, sucursal = null) {
  const vigentes = todasRentas().filter(r => r.estado !== 'cancelada');
  const enPeriodo = vigentes.filter(r => r.fecha_inicio >= desde && r.fecha_inicio <= hasta);
  const rentas = sucursal ? enPeriodo.filter(r => r.sucursal === sucursal) : enPeriodo;
  const fSuc = sucursal ? ' AND r.sucursal = ?' : '', pSuc = sucursal ? [sucursal] : [];
  const cobrado = get(`SELECT COALESCE(SUM(monto),0) s FROM pagos p JOIN rentas r ON r.id = p.renta_id WHERE r.estado != ? AND p.fecha BETWEEN ? AND ?${fSuc}`,
    'cancelada', desde, hasta, ...pSuc).s;
  // Ingreso por tipo de pieza: en Ensenada solo cuenta el 60% de Andamios Rosas.
  const masRentado = all(`SELECT a.tipo, a.categoria, COUNT(*) piezas, SUM(r.dias) pz_dia,
      SUM(ra.precio_dia * r.dias * CASE WHEN r.sucursal = 'Ensenada' THEN ${PARTE_AR_ENSENADA} ELSE 1 END) ingreso
    FROM renta_activos ra JOIN rentas r ON r.id = ra.renta_id JOIN activos a ON a.id = ra.activo_id
    WHERE r.estado != 'cancelada' AND r.fecha_inicio BETWEEN ? AND ?${fSuc} GROUP BY a.tipo, a.categoria ORDER BY pz_dia DESC`, desde, hasta, ...pSuc);
  const suma = (rs, k) => r2(rs.reduce((t, r) => t + r[k], 0));
  const porSucursal = SUCURSALES.map(s => {
    const rs = enPeriodo.filter(r => r.sucursal === s);
    return { sucursal: s, rentas: rs.length,
      clientes: suma(rs, 'total'), // lo que pagan los clientes (con IVA y logística)
      facturado: suma(rs, 'venta_ar'), ventaSinIva: suma(rs, 'venta_ar_sin_iva'), // venta de Andamios Rosas
      operador: suma(rs, 'parte_operador'), logistica: suma(rs, 'logistica_operador'),
      cobrado: get(`SELECT COALESCE(SUM(monto),0) s FROM pagos p JOIN rentas r ON r.id = p.renta_id WHERE r.estado != 'cancelada' AND p.fecha BETWEEN ? AND ? AND r.sucursal = ?`, desde, hasta, s).s,
      porCobrar: rs.reduce((t, r) => t + Math.max(r.saldo, 0), 0) };
  });
  // Convenio de Ensenada en el periodo (solo si se ve Ensenada o el total).
  const rsE = sucursal === 'Toluca' ? [] : enPeriodo.filter(r => r.sucursal === 'Ensenada');
  const convenio = rsE.length ? {
    rentas: rsE.length, rentaSinIva: suma(rsE, 'subtotal'), parteAR: suma(rsE, 'venta_ar_sin_iva'), ivaAR: suma(rsE, 'venta_ar_iva'),
    parteOperador: suma(rsE, 'parte_operador'), logistica: suma(rsE, 'logistica_operador'),
    totalOperador: r2(suma(rsE, 'parte_operador') + suma(rsE, 'logistica_operador')), clientes: suma(rsE, 'total'),
  } : null;
  const clientes = new Map();
  for (const r of rentas) {
    const c = clientes.get(r.cliente_id) || { nombre: r.cliente_nombre, rentas: 0, total: 0, pagado: 0 };
    c.rentas++; c.total += r.total; c.pagado += r.pagado; clientes.set(r.cliente_id, c);
  }
  const facturado = rentas.reduce((s, r) => s + r.venta_ar, 0); // ventas de Andamios Rosas (sin la parte del operador de Ensenada)
  // Lo cobrado en el periodo por forma de pago (lo que no tiene forma capturada queda en "sin")
  const porForma = { efectivo: 0, transferencia: 0, sin: 0 };
  for (const x of all(`SELECT COALESCE(p.forma, 'sin') forma, SUM(p.monto) monto FROM pagos p JOIN rentas r ON r.id = p.renta_id
    WHERE r.estado != 'cancelada' AND p.fecha BETWEEN ? AND ?${fSuc} GROUP BY 1`, desde, hasta, ...pSuc)) porForma[x.forma] = x.monto;
  const conFactura = rentas.filter(r => r.facturada);
  const pagadas = rentas.filter(r => r.saldo <= 0.5), conSaldo = rentas.filter(r => r.saldo > 0.5);
  const orden = [...rentas].sort((a, b) => a.fecha_inicio.localeCompare(b.fecha_inicio) || a.id - b.id);
  return {
    desde, hasta, sucursal, porSucursal, convenio, rentas: rentas.length,
    meses: [...new Set(vigentes.map(r => r.fecha_inicio.slice(0, 7)))].sort().reverse(), // para elegir un mes
    facturado, cobrado, clientes: suma(rentas, 'total'),
    iva: suma(rentas, 'venta_ar_iva'), sinIva: suma(rentas, 'venta_ar_sin_iva'),
    porCobrar: rentas.reduce((s, r) => s + Math.max(r.saldo, 0), 0),
    ticket: rentas.length ? facturado / rentas.length : 0,
    diasRentados: rentas.reduce((s, r) => s + r.dias, 0),
    primera: orden[0]?.fecha_inicio || null, ultima: orden.at(-1)?.fecha_inicio || null,
    estadoPago: { pagadas: { n: pagadas.length, importe: pagadas.reduce((s, r) => s + r.total, 0) },
      pendientes: { n: conSaldo.length, importe: conSaldo.reduce((s, r) => s + r.saldo, 0) } },
    porForma,
    facturas: { n: conFactura.length, importe: conFactura.reduce((s, r) => s + r.total, 0), sinFactura: rentas.length - conFactura.length },
    conIva: rentas.filter(r => r.iva_pct > 0).length, sinIvaN: rentas.filter(r => !(r.iva_pct > 0)).length,
    detalle: orden.map(r => ({
      id: r.id, folio: r.folio, sucursal: r.sucursal, cliente: r.cliente_nombre, telefono: r.cliente_telefono, estado: r.estado,
      fecha_inicio: r.fecha_inicio, fecha_fin: r.fecha_fin, dias: r.dias,
      piezas: [...r.grupos.map(g => `${g.cantidad} ${g.tipo}`), ...r.conceptos.map(x => x.concepto)].join(' · '),
      cobrado: r.subtotal + r.extra + r.servicios, iva: r.iva, total: r.total, pagado: r.pagado, saldo: r.saldo,
      venta_ar: r.venta_ar, operador: r2(r.parte_operador + r.logistica_operador),
      forma_pago: [...new Set(r.pagos.map(p => FORMAS_PAGO[p.forma] || p.nota).filter(Boolean))].join(', '),
      facturada: !!r.facturada, factura_folio: r.factura_folio, con_iva: r.iva_pct > 0,
    })),
    masRentado, mejoresClientes: [...clientes.values()].sort((a, b) => b.total - a.total).slice(0, 10),
  };
}

// ---------- Importación única de ventas históricas (desde el Excel) ----------
// Cada venta del "Reporte de Ventas" se vuelve una renta con su IVA y sus pagos, y se vincula a su cotización.
const sinAcentos = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/\s+/).filter(p => p.length > 2);
const nombresParecidos = (a, b) => { const x = sinAcentos(a), y = sinAcentos(b); return x.some(p => y.some(q => p === q || p.startsWith(q) || q.startsWith(p))); };
function importarVentas(ventas) {
  const t = hoy();
  const orden = [...ventas].sort((a, b) => a.fecha_inicio.localeCompare(b.fecha_inicio));
  return tx(() => {
    for (const v of orden) {
      const rid = crearRenta({
        cliente_id: get('SELECT id FROM clientes WHERE lower(nombre) = lower(?)', v.cliente)?.id || null,
        cliente: { nombre: v.cliente, telefono: v.telefono },
        fecha_inicio: v.fecha_inicio, dias: v.dias, estado: 'apartada',
        items: [{ tipo: v.tipo, cantidad: v.cantidad, precio_dia: v.cobrado / (v.cantidad * v.dias) }], // el "cobrado" ya incluye accesorios/traslado
        iva_pct: v.iva > 0 ? 16 : 0,
        notas: `${v.folio_cotizacion ? `Cotización ${v.folio_cotizacion} · ` : ''}Importada del Excel (reporte de ventas)`,
      });
      const fin = addDays(v.fecha_inicio, v.dias);
      if (fin <= t) run("UPDATE rentas SET estado = 'devuelta', fecha_devolucion = ? WHERE id = ?", fin, rid);
      else run("UPDATE rentas SET estado = 'activa' WHERE id = ?", rid);
      const total = rentaPorId(rid).total, p = v.pago || { modo: 'ninguno' };
      const pagos = p.modo === 'completo' ? [total] : p.modo === 'faltan' ? [Math.round((total - p.valor) * 100) / 100] : p.modo === 'montos' ? p.valor : [];
      for (const monto of pagos) {
        const forma = /transfer/i.test(p.nota || '') ? 'transferencia' : /efectivo/i.test(p.nota || '') ? 'efectivo' : null;
        if (monto > 0) run('INSERT INTO pagos (renta_id, fecha, monto, tipo, nota, forma) VALUES (?,?,?,?,?,?)', rid, v.fecha_inicio, monto, 'pago', p.nota || null, forma);
      }
      // Solo se liga si el cliente coincide: en el Excel algunos números de cotización de la hoja de ventas están recorridos.
      const cot = v.folio_cotizacion && get('SELECT id, nombre FROM cotizaciones WHERE folio = ? AND renta_id IS NULL', v.folio_cotizacion);
      if (cot && nombresParecidos(cot.nombre, v.cliente)) {
        run("UPDATE cotizaciones SET estatus = 'Contratada', renta_id = ?, cliente_id = ?, cerrada_auto = NULL WHERE id = ?",
          rid, get('SELECT cliente_id FROM rentas WHERE id = ?', rid).cliente_id, cot.id);
      }
    }
    return orden.length;
  });
}
function importarVentasIniciales() {
  if (get("SELECT 1 x FROM importaciones WHERE nombre = 'ventas'")) return;
  const archivo = path.join(DATA_DIR, 'ventas-iniciales.json');
  if (!fs.existsSync(archivo)) return;
  if (get('SELECT COUNT(*) c FROM rentas').c > 0) { console.log('Ventas iniciales NO importadas: ya hay rentas capturadas en el sistema.'); return; }
  try {
    const n = tx(() => {
      const total = importarVentas(JSON.parse(fs.readFileSync(archivo, 'utf8')));
      run("INSERT INTO importaciones (nombre, fecha) VALUES ('ventas', ?)", hoy());
      return total;
    });
    console.log(`Ventas históricas importadas: ${n} rentas.`);
  } catch (e) { console.error('No se pudieron importar las ventas (no se guardó nada):', e.message); }
}

// suc: 'Toluca' o 'Ensenada' para ver solo esa sucursal; null = las dos juntas.
function resumen(suc = null) {
  expirarCotizaciones();
  const rentas = todasRentas().filter(r => r.estado !== 'cancelada' && (!suc || r.sucursal === suc));
  const activas = rentas.filter(r => r.estado === 'activa');
  const mes = hoy().slice(0, 7);
  return {
    hoy: hoy(), sucursal: suc,
    activas: activas.length,
    vencidas: activas.filter(r => r.vencida).length,
    apartadas: rentas.filter(r => r.estado === 'apartada').length,
    cotizacionesPendientes: get("SELECT COUNT(*) c FROM cotizaciones WHERE estatus = 'Pendiente' AND (? IS NULL OR sucursal = ?)", suc, suc).c,
    ventasTotal: rentas.reduce((s, r) => s + r.venta_ar, 0), // ventas de Andamios Rosas (Ensenada: solo su 60%)
    ventasMes: rentas.filter(r => r.fecha_inicio.slice(0, 7) === mes).reduce((s, r) => s + r.venta_ar, 0),
    porCobrar: rentas.reduce((s, r) => s + Math.max(r.saldo, 0), 0),
    cobradoMes: get("SELECT COALESCE(SUM(p.monto),0) s FROM pagos p JOIN rentas r ON r.id = p.renta_id WHERE r.estado != 'cancelada' AND substr(p.fecha,1,7) = ? AND (? IS NULL OR r.sucursal = ?)", mes, suc, suc).s,
    porRegresar: activas.sort((a, b) => a.fecha_fin.localeCompare(b.fecha_fin)).slice(0, 12),
    proximas: rentas.filter(r => r.estado === 'apartada').sort((a, b) => a.fecha_inicio.localeCompare(b.fecha_inicio)).slice(0, 8),
    crm: crm.resumenCrm(suc),
    conSaldo: rentas.filter(r => r.saldo > 0 && r.estado !== 'apartada').sort((a, b) => b.saldo - a.saldo).slice(0, 8),
    tipos: tiposResumen(hoy(), 1, suc).filter(t => !suc || t.total > 0),
  };
}

// ---------- Autenticación ----------
const firma = exp => crypto.createHmac('sha256', config.secret).update(String(exp)).digest('hex');
const nuevaSesion = () => { const exp = Date.now() + 30 * 86400000; return `${exp}.${firma(exp)}`; };
function sesionValida(req) {
  const m = /(?:^|;\s*)ar_sid=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return false;
  const [exp, sig] = m[1].split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const esperado = firma(exp);
  return sig.length === esperado.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(esperado));
}
// Límite de intentos: 5 fallos seguidos por IP bloquean esa IP 1 minuto (y cada fallo extra lo renueva);
// además, 30 fallos en total en 15 minutos (de cualquier IP) bloquean el acceso con PIN 15 minutos.
// Las sesiones ya abiertas siguen funcionando durante el bloqueo.
const intentos = new Map(); // ip -> {n, hasta}
let fallosGlobales = [];
let bloqueoGlobalHasta = 0;
function pinCorrecto(ip, pin) {
  const ahora = Date.now();
  if (ahora < bloqueoGlobalHasta) throw new HttpError(429, 'Demasiados intentos fallidos. Espera 15 minutos.');
  const reg = intentos.get(ip) || { n: 0, hasta: 0 };
  if (reg.n >= 5 && ahora < reg.hasta) throw new HttpError(429, 'Demasiados intentos. Espera un minuto.');
  const a = Buffer.from(String(pin || '')), b = Buffer.from(config.pin);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (ok) { intentos.delete(ip); return true; }
  intentos.set(ip, { n: reg.n + 1, hasta: ahora + 60000 });
  fallosGlobales = fallosGlobales.filter(t => t > ahora - 15 * 60000);
  fallosGlobales.push(ahora);
  if (fallosGlobales.length >= 30) { bloqueoGlobalHasta = ahora + 15 * 60000; fallosGlobales = []; console.warn('Acceso con PIN bloqueado 15 min por exceso de intentos fallidos.'); }
  if (intentos.size > 10000) intentos.clear(); // evita crecer sin límite
  return false;
}
function ipCliente(req) {
  if (TRUST_PROXY) {
    const real = req.headers['x-real-ip'];
    if (real) return String(real).trim();
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return req.socket.remoteAddress;
}
const esHttps = req => TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const cookieSesion = (req, valor, maxAge) => `ar_sid=${valor}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${esHttps(req) ? '; Secure' : ''}`;

// ---------- Rutas API ----------
const ESTADOS_ACTIVO = ['Disponible', 'Mantenimiento', 'Baja'];
const routes = [];
const route = (method, re, fn, publica = false, opciones = {}) => routes.push({ method, re, fn, publica, ...opciones });

route('POST', /^\/api\/login$/, (ctx) => {
  if (!pinCorrecto(ctx.ip, ctx.body.pin)) throw new HttpError(401, 'PIN incorrecto');
  ctx.setCookie = cookieSesion(ctx.req, nuevaSesion(), 30 * 86400);
  return { ok: true };
}, true);
route('POST', /^\/api\/logout$/, (ctx) => { ctx.setCookie = cookieSesion(ctx.req, '', 0); return { ok: true }; }, true);

// ---------- Respaldo y restauración de la base completa ----------
// Descargar: copia consistente en un solo archivo (VACUUM INTO junta la base y su -wal).
route('GET', /^\/api\/respaldo$/, () => {
  const tmp = path.join(os.tmpdir(), `gestion-descarga-${crypto.randomBytes(6).toString('hex')}.db`);
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const buf = fs.readFileSync(tmp);
    return { raw: buf, headers: { 'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="gestion-${hoy()}.db"` } };
  } finally { fs.rm(tmp, { force: true }, () => {}); }
});
// Restaurar: reemplaza TODA la base por el archivo subido (p. ej. la base de la PC al pasarse a Render).
// Requiere sesión y volver a escribir el PIN. Antes guarda la base actual en respaldos/. Después el servidor
// se reinicia solo (Render lo vuelve a levantar); en la PC hay que volver a abrir iniciar-gestion.bat.
route('POST', /^\/api\/restaurar$/, (ctx) => {
  if (!pinCorrecto(ctx.ip, ctx.req.headers['x-pin'])) throw new HttpError(401, 'PIN incorrecto');
  const buf = ctx.body;
  if (!Buffer.isBuffer(buf) || buf.length < 512 || buf.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0') {
    throw bad('El archivo no es una base de datos del sistema (.db).');
  }
  const tmp = path.join(DATA_DIR, 'restaurar-pendiente.db');
  fs.writeFileSync(tmp, buf);
  try {
    const prueba = new DatabaseSync(tmp, { readOnly: true });
    try {
      const integridad = prueba.prepare('PRAGMA integrity_check').get();
      if (Object.values(integridad)[0] !== 'ok') throw bad('El archivo está dañado.');
      const tablas = prueba.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(t => t.name);
      if (!['activos', 'rentas', 'clientes', 'cotizaciones'].every(t => tablas.includes(t))) throw bad('El archivo no es una base del sistema de gestión.');
      ctx.resumenRestaurado = {
        activos: prueba.prepare('SELECT COUNT(*) n FROM activos').get().n,
        rentas: prueba.prepare('SELECT COUNT(*) n FROM rentas').get().n,
        cotizaciones: prueba.prepare('SELECT COUNT(*) n FROM cotizaciones').get().n,
      };
    } finally { prueba.close(); }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    if (e instanceof HttpError) throw e;
    throw bad('No se pudo leer el archivo como base de datos.');
  }
  const dirResp = path.join(DATA_DIR, 'respaldos');
  fs.mkdirSync(dirResp, { recursive: true });
  const sello = new Date().toISOString().replace(/[:.]/g, '-');
  db.exec(`VACUUM INTO '${path.join(dirResp, `antes-de-restaurar-${sello}.db`).replace(/'/g, "''")}'`);
  db.close();
  for (const ext of ['-wal', '-shm']) fs.rmSync(DB_PATH + ext, { force: true });
  fs.renameSync(tmp, DB_PATH);
  console.log('Base restaurada desde un archivo subido. Reiniciando...');
  setTimeout(() => process.exit(1), 300); // código 1: Render reinicia el servicio
  return { ok: true, ...ctx.resumenRestaurado };
}, false, { binario: true });
route('GET', /^\/api\/me$/, (ctx) => ({ ok: sesionValida(ctx.req) }), true);

route('GET', /^\/api\/resumen$/, (ctx) => resumen(sucursalValida(ctx.query.get('sucursal'))));
route('GET', /^\/api\/tipos$/, (ctx) => {
  const inicio = esFecha(ctx.query.get('inicio')) ? ctx.query.get('inicio') : hoy();
  const dias = Math.max(1, Number(ctx.query.get('dias')) || 1);
  return tiposResumen(inicio, dias, sucursalValida(ctx.query.get('sucursal')));
});
route('GET', /^\/api\/activos$/, (ctx) => {
  const tipo = ctx.query.get('tipo'), suc = sucursalValida(ctx.query.get('sucursal'));
  const rows = all('SELECT * FROM activos WHERE (? IS NULL OR tipo = ?) AND (? IS NULL OR sucursal = ?) ORDER BY tipo, codigo', tipo, tipo, suc, suc);
  return rows.map(a => ({ ...a, en_renta: null })); // lo "en renta" se mide por cantidad (equipo entregado), no por pieza
});
// Rentas activas que tienen en campo piezas de un tipo (según el equipo entregado). Opcional: ?sucursal=.
route('GET', /^\/api\/equipo-en-campo$/, (ctx) => {
  const t = hoy(), suc = sucursalValida(ctx.query.get('sucursal'));
  return all(`SELECT r.folio, r.sucursal, c.nombre cliente, e.cantidad, r.fecha_inicio, r.dias FROM renta_equipo e
    JOIN rentas r ON r.id = e.renta_id JOIN clientes c ON c.id = r.cliente_id
    WHERE e.tipo = ? AND r.estado = 'activa' AND (? IS NULL OR r.sucursal = ?) ORDER BY r.fecha_inicio`, String(ctx.query.get('tipo') || ''), suc, suc)
    .map(x => ({ ...x, fecha_fin: addDays(x.fecha_inicio, x.dias), vencida: addDays(x.fecha_inicio, x.dias) < t }));
});
// Pasar piezas de una sucursal a otra: mueve `cantidad` piezas disponibles del tipo, que no estén en una renta vigente.
route('POST', /^\/api\/activos\/mover$/, (ctx) => {
  const b = ctx.body, tipo = String(b.tipo || ''), de = sucursalValida(b.de), a = sucursalValida(b.a), n = Number(b.cantidad);
  if (!de || !a || de === a) throw bad('Elige dos sucursales distintas');
  if (!Number.isInteger(n) || n < 1) throw bad('Cantidad inválida');
  const ids = all(`SELECT x.id FROM activos x WHERE x.tipo = ? AND x.estado = 'Disponible' AND x.sucursal = ?
    AND x.id NOT IN (SELECT ra.activo_id FROM renta_activos ra JOIN rentas r ON r.id = ra.renta_id WHERE r.estado IN ('apartada','activa'))
    ORDER BY x.codigo DESC LIMIT ?`, tipo, de, n).map(x => x.id);
  if (ids.length < n) throw bad(`En ${de} solo hay ${ids.length} de "${tipo}" disponibles para mover`);
  tx(() => ids.forEach(id => run('UPDATE activos SET sucursal = ? WHERE id = ?', a, id)));
  return { ok: true, movidas: ids.length };
});
route('POST', /^\/api\/activos$/, (ctx) => {
  const b = ctx.body;
  const codigo = String(b.codigo || '').trim(), tipo = String(b.tipo || '').trim();
  if (!codigo || !tipo) throw bad('Código y tipo son obligatorios');
  if (get('SELECT id FROM activos WHERE codigo = ?', codigo)) throw bad('Ese código ya existe');
  const base = get('SELECT categoria, renta_dia, valor FROM activos WHERE tipo = ? LIMIT 1', tipo);
  run('INSERT INTO activos (codigo,tipo,categoria,valor,renta_dia,estado,condicion,ubicacion,notas,sucursal) VALUES (?,?,?,?,?,?,?,?,?,?)',
    codigo, tipo, base?.categoria || (/^andamio/i.test(tipo) ? 'andamio' : 'accesorio'),
    Number(b.valor) || base?.valor || 0, Number(b.renta_dia) || base?.renta_dia || 0, 'Disponible', b.condicion || null, b.ubicacion || 'Bodega', b.notas || null,
    sucursalValida(b.sucursal) || 'Toluca');
  return { ok: true };
});
route('PATCH', /^\/api\/activos\/(\d+)$/, (ctx, id) => {
  const b = ctx.body;
  if (b.estado !== undefined && !ESTADOS_ACTIVO.includes(b.estado)) throw bad('Estado inválido');
  const a = get('SELECT * FROM activos WHERE id = ?', id);
  if (!a) throw new HttpError(404, 'Activo no encontrado');
  run('UPDATE activos SET estado = ?, condicion = ?, ubicacion = ?, notas = ?, renta_dia = ?, sucursal = ? WHERE id = ?',
    b.estado ?? a.estado, b.condicion ?? a.condicion, b.ubicacion ?? a.ubicacion, b.notas ?? a.notas,
    b.renta_dia !== undefined ? Number(b.renta_dia) || 0 : a.renta_dia, sucursalValida(b.sucursal) || a.sucursal, id);
  return { ok: true };
});

// Cada cliente trae sus números totales y por sucursal. Un cliente "es" de las sucursales donde ha rentado o cotizado.
route('GET', /^\/api\/clientes$/, () => {
  const rentas = todasRentas().filter(r => r.estado !== 'cancelada');
  const cotSuc = new Map();
  for (const q of all('SELECT DISTINCT cliente_id, sucursal FROM cotizaciones WHERE cliente_id IS NOT NULL')) {
    if (!cotSuc.has(q.cliente_id)) cotSuc.set(q.cliente_id, new Set());
    cotSuc.get(q.cliente_id).add(q.sucursal || 'Toluca');
  }
  // venta: la misma regla del P&L (sin IVA, Ensenada al 60%, sin casetas cobradas aparte). total: lo que paga el cliente.
  const numeros = rs => ({ rentas: rs.length, venta: r2(rs.reduce((s, r) => s + r.venta_ar_sin_iva - casetasCobradas(r), 0)), total: rs.reduce((s, r) => s + r.total, 0), saldo: rs.reduce((s, r) => s + Math.max(r.saldo, 0), 0) });
  return all('SELECT * FROM clientes ORDER BY nombre COLLATE NOCASE').map(c => {
    const rs = rentas.filter(r => r.cliente_id === c.id);
    const sucursales = SUCURSALES.filter(s => rs.some(r => r.sucursal === s) || cotSuc.get(c.id)?.has(s));
    return { ...c, ...numeros(rs), sucursales,
      porSucursal: Object.fromEntries(SUCURSALES.map(s => [s, numeros(rs.filter(r => r.sucursal === s))])) };
  });
});
const tipoCliente = t => {
  if (t === null || t === '') return null;
  if (!['B2B', 'B2C'].includes(t)) throw bad('Tipo de cliente inválido');
  return t;
};
route('POST', /^\/api\/clientes$/, (ctx) => {
  const nombre = String(ctx.body.nombre || '').trim();
  if (!nombre) throw bad('El nombre es obligatorio');
  return { id: Number(run('INSERT INTO clientes (nombre, telefono, direccion, notas, tipo) VALUES (?,?,?,?,?)', nombre,
    String(ctx.body.telefono || '').trim() || null, ctx.body.direccion || null, ctx.body.notas || null, tipoCliente(ctx.body.tipo ?? null)).lastInsertRowid) };
});
route('PATCH', /^\/api\/clientes\/(\d+)$/, (ctx, id) => {
  const c = get('SELECT * FROM clientes WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'Cliente no encontrado');
  const b = ctx.body, nombre = String(b.nombre ?? c.nombre).trim();
  if (!nombre) throw bad('El nombre es obligatorio');
  run('UPDATE clientes SET nombre = ?, telefono = ?, direccion = ?, notas = ?, tipo = ? WHERE id = ?', nombre,
    b.telefono ?? c.telefono, b.direccion ?? c.direccion, b.notas ?? c.notas, b.tipo !== undefined ? tipoCliente(b.tipo) : c.tipo, id);
  return { ok: true };
});

// venta_pyg: lo que esa renta suma a las ventas del P&L (sin IVA, Ensenada al 60%, sin casetas cobradas aparte).
route('GET', /^\/api\/rentas$/, () => todasRentas().map(r => ({ ...r, venta_pyg: r2(r.venta_ar_sin_iva - casetasCobradas(r)) })));
route('GET', /^\/api\/rentas\/(\d+)$/, (ctx, id) => ({ ...rentaPorId(id), nota_enlace: enlaceNota(id) }));
route('POST', /^\/api\/rentas$/, (ctx) => rentaPorId(crearRenta(ctx.body)));
route('PATCH', /^\/api\/rentas\/(\d+)$/, (ctx, id) => {
  const r = get('SELECT * FROM rentas WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Renta no encontrada');
  const b = ctx.body;
  const extra = b.extra !== undefined ? Number(b.extra) : r.extra;
  if (!Number.isFinite(extra)) throw bad('Monto inválido');
  const dias = b.dias !== undefined ? Number(b.dias) : r.dias;
  if (!Number.isInteger(dias) || dias < 1 || dias > 365) throw bad('Días inválidos');
  // IVA: el cliente puede decidir pagar en efectivo (sin IVA) o con IVA después de cotizar; se puede cambiar aquí.
  const iva = b.iva_pct !== undefined ? Number(b.iva_pct) : r.iva_pct;
  if (!Number.isFinite(iva) || iva < 0 || iva > 100) throw bad('IVA inválido');
  const facturada = b.facturada !== undefined ? (b.facturada ? 1 : 0) : r.facturada;
  const sucursal = sucursalValida(b.sucursal) || r.sucursal;
  run('UPDATE rentas SET extra = ?, extra_concepto = ?, notas = ?, dias = ?, direccion = ?, iva_pct = ?, facturada = ?, factura_folio = ?, sucursal = ? WHERE id = ?', extra,
    b.extra_concepto ?? r.extra_concepto, b.notas ?? r.notas, dias, b.direccion ?? r.direccion, iva, facturada,
    b.factura_folio !== undefined ? (String(b.factura_folio).trim() || null) : r.factura_folio, sucursal, id);
  // La cotización de origen sigue a su renta, para que las dos digan la misma sucursal.
  if (b.sucursal) run('UPDATE cotizaciones SET sucursal = ? WHERE renta_id = ?', sucursal, id);
  return rentaPorId(id);
});
// Equipo entregado (casillas con cantidad por tipo de andamio y accesorio). Cantidad 0 = casilla sin marcar.
route('PATCH', /^\/api\/rentas\/(\d+)\/equipo$/, (ctx, id) => {
  const r = get('SELECT * FROM rentas WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Renta no encontrada');
  if (r.estado === 'cancelada') throw bad('La renta está cancelada');
  const tipos = new Set(all('SELECT DISTINCT tipo FROM activos').map(x => x.tipo));
  const limpio = new Map();
  for (const i of Array.isArray(ctx.body.items) ? ctx.body.items : []) {
    const c = Number(i.cantidad);
    if (!tipos.has(i.tipo)) throw bad(`Tipo de pieza desconocido: ${i.tipo}`);
    if (!Number.isInteger(c) || c < 0 || c > 999) throw bad('Cantidad inválida');
    limpio.set(i.tipo, c);
  }
  if (r.estado !== 'devuelta') { // en rentas vigentes no se puede entregar más de lo que hay libre en esas fechas
    for (const [tipo, c] of limpio) {
      const hay = disponiblesTipo(tipo, r.fecha_inicio, r.dias, r.id, r.sucursal);
      if (c > hay) throw bad(`En ${r.sucursal} solo hay ${hay} de "${tipo}" disponibles del ${r.fecha_inicio} al ${addDays(r.fecha_inicio, r.dias)}`);
    }
  }
  tx(() => {
    run('DELETE FROM renta_equipo WHERE renta_id = ?', id);
    for (const [tipo, c] of limpio) if (c > 0) run('INSERT INTO renta_equipo (renta_id, tipo, cantidad) VALUES (?,?,?)', id, tipo, c);
  });
  return rentaPorId(id);
});
// Nota de servicio de una renta (PDF). La primera vez se le asigna su folio NS-#### y la fecha; después se reimprime
// con el mismo folio y los datos actuales de la renta (equipo entregado, importes y pagos).
route('GET', /^\/api\/rentas\/(\d+)\/nota-servicio$/, (ctx, id) => pdfNotaServicio(ctx, id));
// Enlace para mandar la nota por WhatsApp: el cliente abre el PDF sin PIN. Lleva una firma (HMAC con la clave del
// sistema) que no se puede adivinar, así que solo funciona el enlace exacto de esa renta. Empieza con "k" para que
// el ruteador no la convierta en número.
const firmaNota = id => 'k' + crypto.createHmac('sha256', config.secret).update(`nota:${id}`).digest('hex').slice(0, 24);
const enlaceNota = id => `/api/n/${id}/${firmaNota(id)}`;
route('GET', /^\/api\/n\/(\d+)\/(k[a-f0-9]{24})$/, (ctx, id, tok) => {
  const esperado = firmaNota(id);
  if (String(tok).length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(String(tok)), Buffer.from(esperado))) {
    throw new HttpError(404, 'Nota no encontrada');
  }
  return pdfNotaServicio(ctx, id);
}, true);
async function pdfNotaServicio(ctx, id) {
  const r0 = get('SELECT id, estado FROM rentas WHERE id = ?', id);
  if (!r0) throw new HttpError(404, 'Renta no encontrada');
  if (r0.estado === 'cancelada') throw bad('La renta está cancelada');
  if (!get('SELECT 1 x FROM notas_servicio WHERE renta_id = ?', id)) {
    tx(() => {
      const n = get("SELECT COALESCE(MAX(CAST(SUBSTR(folio, 4) AS INTEGER)), 0) n FROM notas_servicio").n + 1;
      run('INSERT INTO notas_servicio (folio, renta_id, fecha, creada) VALUES (?,?,?,?)', `NS-${String(n).padStart(4, '0')}`, id, hoy(), new Date().toISOString());
    });
  }
  const r = rentaPorId(id);
  const html = htmlNotaServicio(r);
  const nombre = `${r.nota_folio} ${r.cliente_nombre} ANDAMIOS ROSAS`.replace(/[^\p{L}\p{N} ._-]/gu, '').trim();
  const ascii = nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, '');
  const disp = ctx.query.get('descargar') ? 'attachment' : 'inline';
  try {
    const pdf = await generarPdf(html);
    return { raw: pdf, headers: { 'Content-Type': 'application/pdf',
      'Content-Disposition': `${disp}; filename="${ascii}.pdf"; filename*=UTF-8''${encodeURIComponent(nombre)}.pdf` } };
  } catch (e) { // sin navegador disponible: se entrega la versión imprimible
    console.error('PDF:', e.message);
    return { raw: html.replace('</body>', '<script>onload=()=>print()</script></body>'), headers: { 'Content-Type': 'text/html; charset=utf-8' } };
  }
}
route('POST', /^\/api\/rentas\/(\d+)\/entregar$/, (ctx, id) => {
  const r = get('SELECT * FROM rentas WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Renta no encontrada');
  if (r.estado !== 'apartada') throw bad('Solo se puede entregar una renta apartada');
  run("UPDATE rentas SET estado = 'activa' WHERE id = ?", id);
  return rentaPorId(id);
});
route('POST', /^\/api\/rentas\/(\d+)\/devolver$/, (ctx, id) => {
  const r = get('SELECT * FROM rentas WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Renta no encontrada');
  if (r.estado !== 'activa') throw bad('Solo se puede devolver una renta activa');
  const fecha = esFecha(ctx.body.fecha) ? ctx.body.fecha : hoy();
  run("UPDATE rentas SET estado = 'devuelta', fecha_devolucion = ? WHERE id = ?", fecha, id);
  return rentaPorId(id);
});
route('POST', /^\/api\/rentas\/(\d+)\/cancelar$/, (ctx, id) => {
  const r = get('SELECT * FROM rentas WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Renta no encontrada');
  if (r.estado === 'devuelta') throw bad('No se puede cancelar una renta ya devuelta');
  tx(() => {
    run("UPDATE rentas SET estado = 'cancelada' WHERE id = ?", id);
    // Si venía de una cotización, esta deja de estar contratada (el cliente ya no la quiso) y se puede volver a abrir.
    run("UPDATE cotizaciones SET estatus = 'No contratada', renta_id = NULL, cerrada_auto = NULL, motivo_perdida = 'Canceló' WHERE renta_id = ?", id);
  });
  return rentaPorId(id);
});
// Extender una renta ya entregada (activa) que el cliente necesita por más días: suma días y ajusta el precio a pagar.
// modo: "mismo" (el mismo precio por día), "tabulador" (precio del tabulador para el nuevo total de días) o
// "manual" (un precio por andamio por día que se captura). Los accesorios conservan su precio por día.
route('POST', /^\/api\/rentas\/(\d+)\/extender$/, (ctx, id) => {
  const r = get('SELECT * FROM rentas WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Renta no encontrada');
  if (r.estado !== 'activa') throw bad('Solo se puede extender una renta activa (ya entregada y sin devolver)');
  const b = ctx.body;
  const extra = Number(b.dias_extra);
  if (!Number.isInteger(extra) || extra < 1 || extra > 365) throw bad('Días adicionales inválidos');
  const nuevos = r.dias + extra;
  if (nuevos > 365) throw bad('La renta no puede pasar de 365 días');
  const modo = ['mismo', 'tabulador', 'manual'].includes(b.modo) ? b.modo : 'mismo';
  const piezas = all(`SELECT ra.activo_id, ra.precio_dia, a.categoria FROM renta_activos ra
    JOIN activos a ON a.id = ra.activo_id WHERE ra.renta_id = ?`, id);
  const nAndamios = piezas.filter(p => p.categoria === 'andamio').length;
  let precioAndamio = null;
  if (modo === 'tabulador') precioAndamio = AR.precioAndamioPorDia(nuevos, nAndamios || 1);
  if (modo === 'manual') {
    precioAndamio = Number(b.precio_andamio_dia);
    if (!(precioAndamio >= 0)) throw bad('Precio por día inválido');
  }
  const precioNuevo = p => (precioAndamio !== null && p.categoria === 'andamio' ? precioAndamio : p.precio_dia);
  const subViejo = piezas.reduce((s, p) => s + p.precio_dia, 0) * r.dias;
  const subNuevo = piezas.reduce((s, p) => s + precioNuevo(p), 0) * nuevos;
  if (subNuevo < subViejo) throw bad('Con ese precio el total bajaría; usa el mismo precio por día o uno más alto');
  // ¿Otra renta necesita estas piezas en los días extra? (se puede extender de todos modos con "forzar")
  const finActual = addDays(r.fecha_inicio, r.dias), nuevoFin = addDays(r.fecha_inicio, nuevos), t = hoy();
  const desde = finActual < t ? t : finActual, diasVentana = diffDays(nuevoFin, desde);
  if (diasVentana > 0 && !b.forzar) {
    for (const e of all('SELECT tipo, cantidad FROM renta_equipo WHERE renta_id = ?', id)) {
      if (disponiblesTipo(e.tipo, desde, diasVentana, id, r.sucursal) < e.cantidad) {
        throw bad(`Conflicto: otra renta necesita "${e.tipo}" entre el ${desde} y el ${nuevoFin}`);
      }
    }
  }
  tx(() => {
    run('UPDATE rentas SET dias = ?, notas = COALESCE(notas || \' · \', \'\') || ? WHERE id = ?', nuevos,
      `Extendida +${extra} d el ${t} (de ${r.dias} a ${nuevos} días, termina el ${nuevoFin}; precio: ${modo})`, id);
    if (precioAndamio !== null) {
      run(`UPDATE renta_activos SET precio_dia = ? WHERE renta_id = ? AND activo_id IN
        (SELECT id FROM activos WHERE categoria = 'andamio')`, precioAndamio, id);
    }
  });
  return rentaPorId(id);
});
route('POST', /^\/api\/rentas\/(\d+)\/pagos$/, (ctx, id) => {
  if (!get('SELECT id FROM rentas WHERE id = ?', id)) throw new HttpError(404, 'Renta no encontrada');
  const monto = Number(ctx.body.monto);
  if (!(monto > 0)) throw bad('Monto inválido');
  const fecha = esFecha(ctx.body.fecha) ? ctx.body.fecha : hoy();
  const forma = ctx.body.forma ? String(ctx.body.forma) : null;
  if (forma && !FORMAS_PAGO[forma]) throw bad('Forma de pago inválida (efectivo o transferencia)');
  run('INSERT INTO pagos (renta_id, fecha, monto, tipo, nota, forma) VALUES (?,?,?,?,?,?)', id, fecha, monto,
    ctx.body.tipo === 'anticipo' ? 'anticipo' : 'pago', ctx.body.nota || null, forma);
  return rentaPorId(id);
});
route('PATCH', /^\/api\/pagos\/(\d+)$/, (ctx, id) => { // cambiar la forma de pago de un pago ya registrado
  const p = get('SELECT renta_id FROM pagos WHERE id = ?', id);
  if (!p) throw new HttpError(404, 'Pago no encontrado');
  const forma = ctx.body.forma ? String(ctx.body.forma) : null;
  if (forma && !FORMAS_PAGO[forma]) throw bad('Forma de pago inválida (efectivo o transferencia)');
  run('UPDATE pagos SET forma = ? WHERE id = ?', forma, id);
  return rentaPorId(p.renta_id);
});
route('DELETE', /^\/api\/pagos\/(\d+)$/, (ctx, id) => {
  const p = get('SELECT renta_id FROM pagos WHERE id = ?', id);
  if (!p) throw new HttpError(404, 'Pago no encontrado');
  run('DELETE FROM pagos WHERE id = ?', id);
  return rentaPorId(p.renta_id);
});
route('GET', /^\/api\/reportes$/, (ctx) => {
  const desde = ctx.query.get('desde'), hasta = ctx.query.get('hasta');
  if (!esFecha(desde) || !esFecha(hasta)) throw bad('Periodo inválido');
  return reportes(desde, hasta, sucursalValida(ctx.query.get('sucursal')));
});

// Ventas de Andamios Rosas agrupadas por mes de inicio de la renta (con IVA; en Ensenada solo su 60% de la renta).
// "cobrado" + "porCobrar" = total, repartidos en la misma proporción que lo pagado por el cliente. Opcional: ?sucursal=Toluca|Ensenada.
route('GET', /^\/api\/ventas-mensuales$/, (ctx) => {
  const suc = sucursalValida(ctx.query.get('sucursal'));
  const meses = new Map();
  for (const r of todasRentas().filter(x => x.estado !== 'cancelada' && (!suc || x.sucursal === suc))) {
    const k = r.fecha_inicio.slice(0, 7);
    const b = meses.get(k) || { mes: k, rentas: 0, total: 0, sinIva: 0, iva: 0, cobrado: 0, porCobrar: 0 };
    const fracPend = r.total > 0 ? Math.min(1, Math.max(r.saldo, 0) / r.total) : 0;
    const pendiente = r2(r.venta_ar * fracPend);
    b.rentas++; b.total += r.venta_ar; b.sinIva += r.venta_ar_sin_iva; b.iva += r.venta_ar_iva;
    b.porCobrar += pendiente; b.cobrado += r.venta_ar - pendiente;
    meses.set(k, b);
  }
  return [...meses.values()].sort((a, b) => a.mes.localeCompare(b.mes));
});
// Valor en activos: valor de compra (sin IVA) de la flota por tipo, lo que está en renta, disponible, en mantenimiento
// o dado de baja, y cuánto de la inversión llevan recuperado las ventas (sin IVA). El IVA se calcula al 16%.
route('GET', /^\/api\/valor-activos$/, () => {
  const enRenta = new Map(all(`SELECT e.tipo, SUM(e.cantidad) n FROM renta_equipo e JOIN rentas r ON r.id = e.renta_id
    WHERE r.estado = 'activa' GROUP BY e.tipo`).map(x => [x.tipo, x.n]));
  const tipos = all(`SELECT tipo, categoria, COUNT(*) piezas, SUM(valor) valor,
      SUM(estado = 'Disponible') operativas, SUM(estado = 'Mantenimiento') mantenimiento, SUM(estado = 'Baja') baja,
      SUM(CASE WHEN estado = 'Mantenimiento' THEN valor ELSE 0 END) valor_mantenimiento,
      SUM(CASE WHEN estado = 'Baja' THEN valor ELSE 0 END) valor_baja
    FROM activos GROUP BY tipo, categoria ORDER BY (categoria = 'andamio') DESC, valor DESC`).map(t => {
    const unitario = t.piezas ? t.valor / t.piezas : 0, rentadas = Math.min(enRenta.get(t.tipo) || 0, t.piezas);
    return { ...t, unitario, en_renta: rentadas, valor_en_renta: rentadas * unitario };
  });
  const suma = k => tipos.reduce((s, t) => s + t[k], 0);
  const valor = suma('valor');
  const ventasSinIva = todasRentas().filter(r => r.estado !== 'cancelada').reduce((s, r) => s + r.venta_ar_sin_iva - (r.sucursal === 'Ensenada' ? 0 : r.servicios), 0);
  return {
    tipos, valor, valorConIva: valor * 1.16, piezas: suma('piezas'), enRenta: suma('en_renta'), valorEnRenta: suma('valor_en_renta'),
    valorMantenimiento: suma('valor_mantenimiento'), valorBaja: suma('valor_baja'), piezasMantenimiento: suma('mantenimiento'), piezasBaja: suma('baja'),
    ventasSinIva, recuperado: valor ? ventasSinIva / valor : 0,
  };
});
// Utilización de la flota: andamios rentados por día (solo Estándar y Plegable; los accesorios no cuentan).
// Un andamio cuenta como "en uso" desde el día de inicio hasta el día anterior a su fin/devolución; una renta
// activa y vencida sigue en uso hasta hoy. La serie arranca el día de la primera renta y llega hasta hoy.
// Opcional ?sucursal=Toluca|Ensenada: solo la flota de esa sucursal (su inventario actual) y sus rentas.
route('GET', /^\/api\/utilizacion$/, (ctx) => {
  const t = hoy(), suc = sucursalValida(ctx.query.get('sucursal'));
  const flota = tipo => get("SELECT COUNT(*) n FROM activos WHERE tipo = ? AND estado != 'Baja' AND (? IS NULL OR sucursal = ?)", tipo, suc, suc).n;
  // Se mide con el EQUIPO ENTREGADO (casillas de la ficha de la renta), no con las piezas del precio.
  const filas = all(`SELECT r.id, r.fecha_inicio, r.dias, r.estado, r.fecha_devolucion, e.tipo, e.cantidad n
    FROM renta_equipo e JOIN rentas r ON r.id = e.renta_id
    WHERE r.estado IN ('activa','devuelta') AND e.tipo IN ('Andamio Estandar','Andamio Plegable') AND (? IS NULL OR r.sucursal = ?)`, suc, suc);
  const porDia = new Map();
  let desde = t;
  for (const f of filas) {
    const fin = f.estado === 'devuelta' ? (f.fecha_devolucion || addDays(f.fecha_inicio, f.dias)) : addDays(f.fecha_inicio, f.dias);
    const ultimo = f.estado === 'activa' && fin <= t ? t : addDays(fin, -1);
    if (f.fecha_inicio < desde) desde = f.fecha_inicio;
    for (let d = f.fecha_inicio; d <= ultimo && d <= t; d = addDays(d, 1)) {
      const reg = porDia.get(d) || { e: 0, p: 0 };
      if (f.tipo === 'Andamio Estandar') reg.e += f.n; else reg.p += f.n;
      porDia.set(d, reg);
    }
  }
  const dias = [];
  for (let d = desde; d <= t; d = addDays(d, 1)) dias.push({ f: d, ...(porDia.get(d) || { e: 0, p: 0 }) });
  return { sucursal: suc, flota: { e: flota('Andamio Estandar'), p: flota('Andamio Plegable') }, desde, hasta: t, dias };
});
route('GET', /^\/api\/cotizaciones$/, () => todasCotizaciones());
route('GET', /^\/api\/cotizaciones\/(\d+)$/, (ctx, id) => cotizacionPorId(id));
route('POST', /^\/api\/cotizaciones$/, (ctx) => cotizacionPorId(crearCotizacion(ctx.body)));
route('PUT', /^\/api\/cotizaciones\/(\d+)$/, (ctx, id) => { actualizarCotizacion(id, ctx.body); return cotizacionPorId(id); });
route('PATCH', /^\/api\/cotizaciones\/(\d+)$/, (ctx, id) => {
  const c = get('SELECT * FROM cotizaciones WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'Cotización no encontrada');
  const b = ctx.body;
  if (b.estatus !== undefined && !ESTATUS_COT.includes(b.estatus)) throw bad('Estatus inválido');
  const estatus = b.estatus ?? c.estatus;
  // Si el cliente se echa para atrás después de contratar: la cotización vuelve a Pendiente o pasa a No contratada y la renta
  // apartada se cancela (las piezas quedan libres). Una renta ya entregada o devuelta no se puede deshacer desde aquí.
  if (c.renta_id && estatus !== 'Contratada') {
    const ren = get('SELECT estado FROM rentas WHERE id = ?', c.renta_id);
    if (ren?.estado === 'activa') throw bad('El equipo ya se entregó: registra la devolución desde la renta (o cancélala allí si no se usó)');
    if (ren?.estado === 'devuelta') throw bad('La renta ya se realizó y no se puede deshacer');
    tx(() => {
      if (ren?.estado === 'apartada') {
        run("UPDATE rentas SET estado = 'cancelada', notas = COALESCE(notas || ' · ', '') || ? WHERE id = ?",
          `Cancelada el ${hoy()}: la cotización ${c.folio} pasó a ${estatus}`, c.renta_id);
      }
      run('UPDATE cotizaciones SET renta_id = NULL WHERE id = ?', id);
    });
    c.renta_id = null;
  }
  // Al reabrir una cotización (volver a Pendiente) empieza de nuevo su vigencia de N días.
  const reabierta = estatus === 'Pendiente' && c.estatus !== 'Pendiente';
  // IVA: se puede activar o quitar mientras la cotización no se haya convertido en renta (el cliente decide cómo paga).
  const iva = b.iva_pct !== undefined ? Number(b.iva_pct) : c.iva_pct;
  if (!Number.isFinite(iva) || iva < 0 || iva > 100) throw bad('IVA inválido');
  if (iva !== c.iva_pct && c.renta_id) throw bad('Ya se convirtió en renta: cambia el IVA desde la renta');
  run('UPDATE cotizaciones SET estatus = ?, notas = ?, telefono = ?, direccion = ?, pendiente_desde = ?, cerrada_auto = ?, iva_pct = ?, motivo_perdida = ? WHERE id = ?',
    estatus, b.notas ?? c.notas, b.telefono ?? c.telefono, b.direccion ?? c.direccion,
    reabierta ? hoy() : c.pendiente_desde, estatus !== c.estatus ? null : c.cerrada_auto, iva, estatus !== c.estatus ? null : c.motivo_perdida, id);
  return cotizacionPorId(id);
});
route('DELETE', /^\/api\/cotizaciones\/(\d+)$/, (ctx, id) => {
  const c = get('SELECT renta_id FROM cotizaciones WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'Cotización no encontrada');
  // Una cotización ya convertida también se puede borrar: solo se borra la cotización; su renta (y sus pagos) se conservan.
  run('DELETE FROM cotizaciones WHERE id = ?', id);
  return { ok: true };
});
route('GET', /^\/api\/cotizaciones\/(\d+)\/pdf$/, async (ctx, id) => {
  const c = cotizacionPorId(id);
  const html = htmlCotizacion(c);
  const nombre = `${c.folio} ${c.nombre} ANDAMIOS ROSAS`.replace(/[^\p{L}\p{N} ._-]/gu, '').trim();
  const ascii = nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, '');
  const disp = ctx.query.get('descargar') ? 'attachment' : 'inline';
  try {
    const pdf = await generarPdf(html);
    return { raw: pdf, headers: { 'Content-Type': 'application/pdf',
      'Content-Disposition': `${disp}; filename="${ascii}.pdf"; filename*=UTF-8''${encodeURIComponent(nombre)}.pdf` } };
  } catch (e) { // sin Edge/Chrome disponible: se entrega la versión imprimible
    console.error('PDF:', e.message);
    return { raw: html.replace('</body>', '<script>onload=()=>print()</script></body>'), headers: { 'Content-Type': 'text/html; charset=utf-8' } };
  }
});
route('POST', /^\/api\/cotizaciones\/(\d+)\/convertir$/, (ctx, id) => {
  const c = cotizacionPorId(id);
  if (c.renta_id) throw bad('Esta cotización ya se convirtió en renta');
  const clienteId = c.cliente_id || get('SELECT id FROM clientes WHERE lower(nombre) = lower(?)', c.nombre)?.id || null;
  const rid = crearRenta({
    cliente_id: clienteId, cliente: { nombre: c.nombre, telefono: c.telefono },
    fecha_inicio: esFecha(ctx.body.fecha_inicio) ? ctx.body.fecha_inicio : (c.fecha_traslado || hoy()),
    dias: c.dias, estado: ctx.body.estado === 'activa' ? 'activa' : 'apartada', direccion: c.direccion,
    items: c.items.map(i => ({ tipo: i.tipo, cantidad: i.cantidad, precio_dia: i.precio_dia })),
    extra: c.logistico, extra_concepto: c.logistico ? `Traslado, montaje, desmontaje y recolección (${c.folio})` : null, iva_pct: c.iva_pct,
    notas: `Cotización ${c.folio}${c.notas ? ' · ' + c.notas : ''}`, sucursal: c.sucursal, conceptos: c.conceptos,
  });
  const cli = get('SELECT cliente_id FROM rentas WHERE id = ?', rid).cliente_id;
  run("UPDATE cotizaciones SET estatus = 'Contratada', renta_id = ?, cliente_id = ?, cerrada_auto = NULL WHERE id = ?", rid, cli, id);
  traslados.pasarARenta(id, rid);
  return { renta: rentaPorId(rid), cotizacion: cotizacionPorId(id) };
});

// ---------- CRM ----------
const crm = crearCrm({ all, get, run, tx, hoy, addDays, esFecha, bad, HttpError, todasCotizaciones, todasRentas, sucursalValida, nombresParecidos });
crm.rutas(route);

// ---------- Traslados (km y gasolina) ----------
const traslados = crearTraslados({ all, get, run, tx, bad, HttpError });
traslados.rutas(route);

// ---------- P&L (ventas, gasolina, publicidad y otros gastos) ----------
crearPyg({ all, get, run, hoy, bad, HttpError, todasRentas }).rutas(route);

// ---------- Servidor HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(JSON.stringify(data));
}
function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('No encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}
function readBody(req, binario = false) {
  const limite = binario ? 200e6 : 1e6; // la base completa puede pesar varios MB
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limite) { reject(new HttpError(413, 'Solicitud muy grande')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (binario) return resolve(Buffer.concat(chunks));
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(bad('JSON inválido')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (esHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    if (p.startsWith('/api/')) {
      const ctx = { req, ip: ipCliente(req), query: url.searchParams, body: {}, setCookie: null };
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(p);
        if (!m) continue;
        if (!r.publica && !sesionValida(req)) throw new HttpError(401, 'Sesión requerida');
        if (req.method !== 'GET' && req.method !== 'DELETE') ctx.body = await readBody(req, r.binario);
        const out = await r.fn(ctx, ...m.slice(1).map(Number).map((n, i) => (isNaN(n) ? m[i + 1] : n)));
        if (out && out.raw) { // respuesta binaria/HTML (PDF de cotización)
          res.writeHead(200, { 'Cache-Control': 'no-store', ...out.headers });
          return res.end(out.raw);
        }
        return sendJson(res, 200, out, ctx.setCookie ? { 'Set-Cookie': ctx.setCookie } : {});
      }
      throw new HttpError(404, 'Ruta no encontrada');
    }
    if (p === '/logic.js') return sendFile(res, path.join(__dirname, '..', 'sitio-web', 'logic.js'));
    if (p.startsWith('/img/')) {
      const f = path.basename(p);
      return sendFile(res, path.join(FOTOS_DIR, f));
    }
    const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const file = path.join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); } // solo archivos de public/
    return sendFile(res, file);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    sendJson(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Error interno' });
  }
});

// ---------- Respaldos diarios ----------
function respaldar() {
  const nombre = `gestion-${hoy()}.db`;
  for (const dir of BACKUP_DIRS) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const destino = path.join(dir, nombre);
      if (!fs.existsSync(destino)) db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
      fs.readdirSync(dir).filter(f => /^gestion-.*\.db$/.test(f)).sort().slice(0, -30).forEach(f => fs.unlinkSync(path.join(dir, f)));
    } catch (e) { console.error('No se pudo respaldar en', dir, e.message); }
  }
}
respaldar();
setInterval(respaldar, 6 * 3600 * 1000).unref();
// Una sola vez: las rentas que ya existían reciben como equipo entregado lo que traían cotizado (por tipo).
function llenarEquipoInicial() {
  if (get("SELECT 1 x FROM importaciones WHERE nombre = 'equipo_inicial'")) return;
  tx(() => {
    run(`INSERT OR IGNORE INTO renta_equipo (renta_id, tipo, cantidad)
      SELECT ra.renta_id, a.tipo, COUNT(*) FROM renta_activos ra JOIN activos a ON a.id = ra.activo_id GROUP BY ra.renta_id, a.tipo`);
    run("INSERT INTO importaciones (nombre, fecha) VALUES ('equipo_inicial', ?)", hoy());
  });
  console.log('Equipo entregado inicializado en las rentas existentes.');
}
llenarEquipoInicial();
importarVentasIniciales();
expirarCotizaciones();
setInterval(expirarCotizaciones, 30 * 60 * 1000).unref(); // además se revisa al abrir cotizaciones y el resumen

server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log('\n=== Gestión Andamios Rosas ===');
  console.log(`En esta computadora:  http://localhost:${PORT}`);
  ips.forEach(ip => console.log(`En tu celular (misma Wi-Fi):  http://${ip}:${PORT}`));
  console.log(PIN_ENV ? '\nPIN de acceso: el de la variable GESTION_PIN'
    : primeraVez ? `\nPIN de acceso (guárdalo): ${config.pin}` : `\nPIN de acceso: está en ${CONFIG_PATH}`);
  console.log('Para cerrar el sistema: Ctrl+C\n');
});
