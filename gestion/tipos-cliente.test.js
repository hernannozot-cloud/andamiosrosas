'use strict';
// node --test gestion/tipos-cliente.test.js  (datos inventados)
const test = require('node:test');
const assert = require('node:assert');
const { resumenTipos } = require('./public/tipos-cliente');

test('suma clientes, rentas y venta por tipo', () => {
  const r = resumenTipos([{ nombre: 'A', tipo: 'B2B', rentas: 3, venta: 600 }, { nombre: 'B', tipo: 'B2C', rentas: 1, venta: 300 }, { nombre: 'C', tipo: null, rentas: 1, venta: 100 }, { nombre: 'D', tipo: 'otro', rentas: 0, venta: 0 }]);
  const [b2b, b2c, nd] = r.tipos;
  assert.deepEqual([b2b.pct.venta, b2c.pct.venta, nd.pct.venta], [60, 30, 10]);
  assert.deepEqual([b2b.clientes, b2c.clientes, nd.clientes], [1, 1, 2]);
  assert.equal(b2b.ticket, 200);
  assert.deepEqual(r.sinClasificar.map(c => c.nombre), ['C', 'D']);
});
test('sin ventas ni clientes no divide entre cero', () => {
  assert.deepEqual(resumenTipos([]).tipos.map(t => [t.pct.venta, t.pct.clientes, t.ticket]), [[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
});
