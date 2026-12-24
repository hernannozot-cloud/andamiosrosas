'use strict';
// node --test gestion/pareto.test.js  (datos inventados)
const test = require('node:test');
const assert = require('node:assert');
const { paretoClientes, pct } = require('./public/pareto');
const c = (nombre, venta) => ({ nombre, venta });

test('ordena de más a menos venta, con porcentaje y acumulado', () => {
  const p = paretoClientes([c('Beto', 100), c('Zoe', 0), c('Ana', 700), c('Ciro', 200), c('Abel', 0)]);
  assert.equal(p.total, 1000);
  assert.deepEqual(p.principales.map(x => [x.lugar, x.nombre, x.pct, x.acumulado]), [[1, 'Ana', 70, 70], [2, 'Ciro', 20, 90]]); // Ciro cruza el 80%
  assert.deepEqual(p.resto.map(x => x.nombre), ['Beto']);
  assert.deepEqual(p.sinVenta.map(x => x.nombre), ['Abel', 'Zoe']);
});
test('al llegar exacto al 80% no entra uno más', () => {
  assert.equal(paretoClientes([c('A', 50), c('B', 30), c('C', 20)]).principales.length, 2);
});
test('sin ventas no falla y un solo cliente es el 100%', () => {
  assert.deepEqual(paretoClientes([c('A', 0)]).principales, []);
  assert.equal(paretoClientes([c('A', 5)]).principales[0].acumulado, 100);
});
test('formato de porcentaje', () => { assert.deepEqual([80, 33.333, 0.01].map(pct), ['80%', '33.3%', '<0.1%']); });
