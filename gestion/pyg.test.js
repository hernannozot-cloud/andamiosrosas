'use strict';
// node --test gestion/pyg.test.js  (datos inventados)
const test = require('node:test');
const assert = require('node:assert');
const { estadoResultados, casetasCobradas } = require('./pyg');

const renta = (id, fecha_inicio, x = {}) => ({ id, folio: `R-${id}`, cliente_nombre: 'Prueba', fecha_inicio, sucursal: 'Toluca', conceptos: [], extra: 0, extra_concepto: null,
  venta_ar_sin_iva: 1000, venta_ar: 1160, total: 1160, saldo: 0, ...x });
const traslado = { km: 45, viajes: 2, casetas: 300, km_l: 18, precio_l: 24, ahorro: 0 }; // $120 de gasolina
const calc = (rentas, traslados = [], gastos = [], anio = '2026') => estadoResultados({ rentas, traslados: new Map(traslados), gastos, anio, mesActual: '2026-04' });

test('ventas sin IVA menos gasolina, publicidad y otros gastos', () => {
  const d = calc([renta(1, '2026-02-10', { saldo: 580 }), renta(2, '2026-02-20', { sucursal: 'Ensenada', venta_ar_sin_iva: 600, venta_ar: 696, total: 1500 })],
    [[1, traslado], [2, traslado]], [{ mes: '2026-02', categoria: 'meta', monto: 200 }, { mes: '2026-02', categoria: 'otro', monto: 80 }]);
  const feb = d.meses[0];
  assert.equal(feb.ventas, 1600);
  assert.equal(feb.gasolina, 120); // la de Ensenada es del operador; las casetas anotadas no se restan
  assert.equal(feb.gastos, 400);
  assert.equal(feb.ebitda, 1200);
  assert.equal(feb.margen, 0.75);
  assert.equal(feb.porCobrar, 580);
  assert.equal(feb.entregas, 1);
});

test('las casetas cobradas al cliente no inflan la venta', () => {
  const r = renta(1, '2026-03-01', { venta_ar_sin_iva: 1300, conceptos: [{ concepto: 'Casetas', precio: 300 }, { concepto: 'Traslado y casetas', precio: 50 }] });
  assert.equal(casetasCobradas(r), 300);
  assert.equal(calc([r]).total.ventas, 1000);
  assert.equal(casetasCobradas({ ...r, sucursal: 'Ensenada' }), 0);
  assert.equal(casetasCobradas(renta(1, '2026-03-01', { extra: 90, extra_concepto: 'casetas a CDMX' })), 90);
});

test('avisa lo que falta; $0 cuenta como capturado', () => {
  const d = calc([renta(1, '2026-02-10')], [], [{ mes: '2026-03', categoria: 'google', monto: 0 }]);
  assert.deepEqual(d.meses.map(m => m.mes), ['2026-02', '2026-03', '2026-04']); // meses sin movimiento también salen
  assert.equal(d.meses[1].categorias.google, 0);
  assert.deepEqual(d.meses.map(m => m.faltan.includes('google')), [true, false, true]);
  assert.ok(d.total.faltan.includes('google') && !d.total.faltan.includes('otro')); // los opcionales no faltan
  assert.equal(d.total.completo, false);
  assert.equal(d.sinGasolina[0].id, 1);
});

test('separa años, deja fuera meses futuros y suma igual que los meses', () => {
  const rentas = [renta(1, '2025-12-31'), renta(2, '2026-01-01'), renta(3, '2026-05-01')];
  assert.equal(calc(rentas).total.rentas, 1);
  assert.deepEqual(calc(rentas, [], [], '2025').meses.map(m => m.mes), ['2025-12']);
  const vacio = calc([]);
  assert.deepEqual([vacio.meses.length, vacio.total.ebitda, vacio.total.margen], [0, 0, null]);
});

test('un pago anual se reparte en 12 meses y cruza de año', () => {
  const g = [{ mes: '2025-11', categoria: 'hostinger', monto: 1200, frecuencia: 'anual' }];
  assert.deepEqual(calc([], [], g, '2025').meses.map(m => [m.mes, m.gastos]), [['2025-11', 100], ['2025-12', 100]]);
  assert.equal(calc([], [], g).total.gastos, 400); // enero a abril; lo de mayo en adelante aún no cuenta
});

test('un gasto mensual se repite hasta el mes actual o hasta que se cancela', () => {
  const g = { mes: '2025-12', categoria: 'hostinger', monto: 50, frecuencia: 'mensual', hasta: null };
  assert.equal(calc([], [], [g]).total.gastos, 200);
  assert.equal(calc([], [], [{ ...g, hasta: '2026-02' }]).total.gastos, 100);
});

test('queda completo cuando no falta ningún concepto ni gasolina', () => {
  const { CATEGORIAS } = require('./pyg');
  const g = CATEGORIAS.filter(c => !c.opcional).map(c => ({ mes: '2026-04', categoria: c.clave, monto: 0, frecuencia: 'mensual', hasta: null }));
  assert.equal(calc([renta(1, '2026-04-10')], [[1, traslado]], g).total.completo, true);
  assert.equal(calc([renta(1, '2026-04-10')], [], g).total.completo, false);
});

test('un gasto mensual terminado cuenta $0 después, no "falta dato"', () => {
  const d = calc([], [], [{ mes: '2025-11', categoria: 'community', monto: 50, frecuencia: 'mensual', hasta: '2026-02' }]);
  assert.deepEqual(d.meses.map(m => m.categorias.community), [50, 50, 0, 0]);
  assert.ok(!d.total.faltan.includes('community'));
});
