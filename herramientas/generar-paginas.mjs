// Genera nosotros/contacto/terminos/privacidad.html a partir de los .md de sitio-web/.
// El .md es la fuente (y lo que se sirve a los agentes): edítalo y corre
//   node herramientas/generar-paginas.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SITIO = new URL('../sitio-web/', import.meta.url);
const BASE = 'https://www.andamiosrosas.com/';
const PAGINAS = {
  nosotros: { tipo: 'AboutPage', desc: 'Andamios Rosas renta andamios plegables y estándar con entrega e instalación en el Valle de Toluca y en Ensenada, B.C.' },
  contacto: { tipo: 'ContactPage', desc: 'Contacta a Andamios Rosas por WhatsApp o correo para cotizar la renta de andamios en Toluca y Ensenada, B.C.' },
  terminos: { tipo: 'WebPage', desc: 'Condiciones generales de la renta de andamios y accesorios con Andamios Rosas.' },
  privacidad: { tipo: 'WebPage', desc: 'Qué datos personales pide Andamios Rosas, para qué los usa y cómo ejercer tus derechos.' },
};

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const enlace = (_, texto, url) => {
  const externo = /^https?:/.test(url) ? ' target="_blank" rel="noopener"' : '';
  const conversion = url.includes('wa.me/') ? ' onclick="gtag_report_conversion();"' : '';
  return `<a href="${url}"${externo}${conversion}>${texto}</a>`;
};
const linea = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\[(.+?)\]\((.+?)\)/g, enlace);

function convertir(md) {
  return md.trim().split(/\r?\n\s*\r?\n/).map(bloque => {
    const titulo = bloque.match(/^(#{1,3}) (.+)$/);
    if (titulo) return `<h${titulo[1].length}>${linea(titulo[2])}</h${titulo[1].length}>`;
    const filas = bloque.split(/\r?\n/);
    if (filas.every(f => f.startsWith('- '))) return `<ul>\n${filas.map(f => `  <li>${linea(f.slice(2))}</li>`).join('\n')}\n</ul>`;
    return `<p>${linea(filas.join(' '))}</p>`;
  }).join('\n');
}

// La etiqueta de Google, los íconos y el estilo se copian de index.html para que no se desfasen.
const inicio = readFileSync(new URL('index.html', SITIO), 'utf8');
const gtag = inicio.match(/<!-- Google tag[\s\S]*?(?=<meta charset)/)[0].trim();
const estilos = inicio.match(/<link rel="stylesheet"[^>]*>/)[0];
const pie = inicio.match(/<footer>[\s\S]*?<\/footer>/)[0]
  .replace(/href="#top"/, 'href="./"').replace(/href="#/g, 'href="./#')
  .replace('<span id="year"></span>', String(new Date().getFullYear()));

for (const [nombre, { tipo, desc }] of Object.entries(PAGINAS)) {
  const md = readFileSync(new URL(`${nombre}.md`, SITIO), 'utf8');
  const titulo = md.match(/^# (.+)$/m)[1].trim();
  const url = `${BASE}${nombre}.html`;
  const ld = {
    '@context': 'https://schema.org',
    '@type': tipo,
    '@id': url,
    url,
    name: titulo,
    description: desc,
    inLanguage: 'es-MX',
    isPartOf: { '@id': `${BASE}#sitio` },
    about: { '@type': 'LocalBusiness', '@id': `${BASE}#negocio`, name: 'Andamios Rosas', url: BASE },
  };
  writeFileSync(new URL(`${nombre}.html`, SITIO), `<!DOCTYPE html>
<html lang="es-MX">
<!-- Generado por herramientas/generar-paginas.mjs a partir de ${nombre}.md: edita el .md, no este archivo. -->
<head>
${gtag}
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(titulo)} | Andamios Rosas</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<link rel="alternate" type="text/markdown" href="${BASE}${nombre}.md">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Andamios Rosas">
<meta property="og:locale" content="es_MX">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(titulo)} | Andamios Rosas">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${BASE}assets/og-andamios-rosas.jpg">
<link rel="icon" type="image/png" href="assets/favicon.png">
<link rel="apple-touch-icon" href="assets/favicon.png">
${estilos}
<script type="application/ld+json">
${JSON.stringify(ld, null, 2)}
</script>
</head>
<body>

<header>
  <nav class="nav nav-simple">
    <a href="./" class="logo"><img src="assets/logo.png" alt="Andamios Rosas" width="2400" height="760"></a>
    <a href="./#cotizar" class="btn btn-primary">Cotizar ahora</a>
  </nav>
</header>

<main class="page-text">
${convertir(md)}
</main>

${pie}

</body>
</html>
`);
  console.log(`${fileURLToPath(new URL(`${nombre}.html`, SITIO))} listo`);
}
