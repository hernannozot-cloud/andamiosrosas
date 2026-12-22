'use strict';
// node --test gestion/traslados.test.js  (sin red: los servicios de mapas se simulan)
const test = require('node:test');
const assert = require('node:assert');
const { interpretar, calcular, crearTraslados } = require('./traslados');

const P = { lat: 19.2925, lng: -99.6569 }; // centro de Toluca
test('lee las formas en que llega una ubicación', () => {
  for (const s of ['19.2925, -99.6569', '(19.2925,-99.6569)', 'https://maps.google.com/maps?q=19.2925%2C-99.6569&z=17&hl=es',
    'Mi ubicación: https://maps.google.com/?q=19.2925,-99.6569', 'https://www.google.com/maps/search/19.2925,+-99.6569?entry=tts',
    'https://www.google.com/maps/place/Algo/@19.3000,-99.7000,17z/data=!3m1!4b1!4m6!3m5!1s0x0!8m2!3d19.2925!4d-99.6569!16s',
    'https://maps.apple.com/?ll=19.2925,-99.6569&q=Obra', 'https://waze.com/ul?ll=19.2925%2C-99.6569&navigate=yes']) {
    assert.deepEqual(interpretar(s).punto, P, s);
  }
  assert.equal(interpretar('https://www.google.com/maps/@19.2925,-99.6569,15z').aproximado, true);
  assert.equal(interpretar('Paseo Tollocan 100, Metepec').buscar, 'Paseo Tollocan 100, Metepec');
  assert.equal(interpretar('https://www.google.com/maps?q=Calle+Uno+5,+Toluca&ftid=0x1').buscar, 'Calle Uno 5, Toluca');
  assert.ok(interpretar('https://maps.app.goo.gl/abc').corto);
  assert.ok(interpretar('https://ejemplo.com/x').error);
  assert.ok(!interpretar('-99.6569, 19.2925').punto); // invertidas
});

test('costo: 2 viajes redondos de 45 km a 18 km/L', () => {
  const t = { km: 45, viajes: 2, casetas: 100, km_l: 18, precio_l: 24, ahorro: 0 };
  assert.deepEqual(calcular(t), { km_total: 90, litros: 5, gasolina: 120, costo: 220 });
  assert.equal(calcular({ ...t, ahorro: 30 }).gasolina, 84);
});

test('solo sigue enlaces cortos de Google y nunca abre otros sitios', async () => {
  const abiertos = [];
  const destino = { 'https://maps.app.goo.gl/bien': 'https://www.google.com/maps?q=19.2925,-99.6569', 'https://maps.app.goo.gl/mal': 'http://169.254.169.254/x' };
  const bad = m => new Error(m);
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  const tr = crearTraslados({ bad, HttpError, pedir: async u => { abiertos.push(u); return new Response(null, { status: 302, headers: { location: destino[u] } }); } });
  assert.deepEqual((await tr.ubicar('https://maps.app.goo.gl/bien')).puntos[0], { ...P, lugar: null });
  await assert.rejects(tr.ubicar('https://maps.app.goo.gl/mal'));
  assert.deepEqual(abiertos, Object.keys(destino));
});
