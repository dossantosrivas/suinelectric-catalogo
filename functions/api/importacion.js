/* =====================================================================
   BÚSQUEDA DE IMPORTACIÓN PARA LA TIENDA (Cloudflare Pages Function: /api/importacion)
   ---------------------------------------------------------------------
   Consulta disponibilidad y precio en tiendas internacionales (IAInventory
   y ChipsGate), calcula el precio estimado puesto en Venezuela con margen
   del 55% (costo / 0.45) y devuelve únicamente datos públicos (sin exponer
   nombres, enlaces ni costos de los proveedores).

   GET /api/importacion?q=3RT1055-6AF36
   ===================================================================== */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const json = (obj, status = 200, cache = 'no-store') => new Response(JSON.stringify(obj), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache },
});
const n2 = (v) => { const n = parseFloat(v); return isFinite(n) ? Math.round(n * 100) / 100 : null; };

// Parámetros de importación (idénticos a PRECIOS_DEF en Gestión) y margen del 55%
const IMP = { envioUsa: 10, tarifaKg: 12, minKg: 1, fijo: 0, pctExtra: 5, margen: 0.55 };
const ENTREGA_TXT = '2 a 3 semanas';

function precioImportacion(precioBase) {
  const base = Number(precioBase) + IMP.envioUsa;
  const courier = IMP.minKg * IMP.tarifaKg + IMP.fijo;
  const extra = base * (IMP.pctExtra / 100);
  const costoPuesto = base + courier + extra;
  return n2(costoPuesto / (1 - IMP.margen));
}

function traducirCondicion(nombre) {
  const s = String(nombre || '').trim();
  if (!s || /^default title$/i.test(s)) return 'Consultar condición';
  if (/refurb|reacond/i.test(s)) return 'Reacondicionado';
  if (/used|usad|second/i.test(s)) return 'Usado';
  if (/open\s*box|caja\s*abierta/i.test(s)) return 'Nuevo (caja abierta)';
  if (/new|nuev|surplus|seal/i.test(s)) return 'Nuevo';
  return s.slice(0, 40);
}

const normTxt = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function limpiarDesc(html) {
  let s = String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\b(iainventory|chipsgate)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > 220) s = s.slice(0, 217).replace(/\s+\S*$/, '') + '…';
  return s;
}

const ordenCond = (c) => /nuevo \(caja/i.test(c) ? 1 : /^nuevo/i.test(c) ? 0 : /reacond/i.test(c) ? 2 : /usado/i.test(c) ? 3 : 4;

async function buscarShopifyPublico(base, q) {
  const r = await fetch(base + '/search?type=product&q=' + encodeURIComponent(q), {
    headers: { 'User-Agent': UA, Accept: 'text/html' },
  });
  if (!r.ok) return [];
  const html = await r.text();
  const handles = [];
  for (const m of html.matchAll(/\/products\/([a-z0-9][a-z0-9\-_.%]*)/gi)) {
    const h = m[1].toLowerCase().replace(/\.(js|json)$/, '');
    if (!handles.includes(h)) handles.push(h);
    if (handles.length >= 8) break;
  }
  const prods = await Promise.all(handles.map(h =>
    fetch(base + '/products/' + h + '.js', { headers: { 'User-Agent': UA, Accept: 'application/json' } })
      .then(x => (x.ok ? x.json() : null)).catch(() => null)));

  const qNorm = normTxt(q);
  const tokens = String(q).trim().toLowerCase().split(/\s+/).map(normTxt).filter(t => t.length >= 2);

  const out = [];
  for (const p of prods) {
    if (!p || !p.title) continue;
    const tNorm = normTxt(p.title + ' ' + (p.handle || ''));
    if (qNorm.length >= 4 && !tNorm.includes(qNorm) && !tokens.every(t => tNorm.includes(t))) continue;

    const variantes = (p.variants || [])
      .map(v => ({ nombre: v.title === 'Default Title' ? '' : v.title, precio: n2(v.price / 100), disponible: !!v.available }))
      .filter(v => v.disponible && v.precio != null && v.precio > 0);
    if (!variantes.length) continue;

    // Agrupar variantes disponibles por condición (Nuevo, Reacondicionado, Usado…) conservando el menor precio de cada una
    const porCond = new Map();
    for (const v of variantes) {
      const c = traducirCondicion(v.nombre || p.title);
      const pv = precioImportacion(v.precio);
      if (!porCond.has(c) || pv < porCond.get(c)) porCond.set(c, pv);
    }
    const opciones = [...porCond.entries()]
      .map(([condicion, precio]) => ({ condicion, precio }))
      .sort((a, b) => (ordenCond(a.condicion) - ordenCond(b.condicion)) || (a.precio - b.precio));

    const principal = opciones[0];
    const img = p.featured_image ? (String(p.featured_image).startsWith('//') ? 'https:' + p.featured_image : p.featured_image) : '';

    out.push({
      titulo: String(p.title).trim(),
      descripcion: limpiarDesc(p.description || ''),
      img: img ? img + (img.includes('?') ? '&' : '?') + 'width=300' : '',
      precio: principal.precio,
      condicion: principal.condicion,
      opciones,
      entrega: ENTREGA_TXT,
      _esNuevo: principal.condicion.startsWith('Nuevo') ? 1 : 0,
    });
  }
  return out;
}

export async function onRequestGet({ request }) {
  const u = new URL(request.url);
  const q = (u.searchParams.get('q') || '').trim().slice(0, 120);
  if (q.length < 3) return json({ q, entrega: ENTREGA_TXT, items: [] });

  try {
    const [iai, cg] = await Promise.allSettled([
      buscarShopifyPublico('https://iainventory.com', q),
      buscarShopifyPublico('https://www.chipsgate.com', q),
    ]);
    const todos = [
      ...(iai.status === 'fulfilled' ? iai.value : []),
      ...(cg.status === 'fulfilled' ? cg.value : []),
    ];

    // Ordenar: Nuevos primero, luego menor precio; deduplicar por título+condición+precio
    todos.sort((a, b) => (b._esNuevo - a._esNuevo) || (a.precio - b.precio));
    const vistos = new Set();
    const items = [];
    for (const it of todos) {
      const k = normTxt(it.titulo).slice(0, 40) + '|' + it.condicion + '|' + it.precio;
      if (vistos.has(k)) continue;
      vistos.add(k);
      items.push({ titulo: it.titulo, descripcion: it.descripcion, img: it.img, precio: it.precio, condicion: it.condicion, opciones: it.opciones, entrega: it.entrega });
      if (items.length >= 8) break;
    }

    return json({ q, entrega: ENTREGA_TXT, items }, 200, 'public, max-age=1800');
  } catch (e) {
    return json({ q, entrega: ENTREGA_TXT, items: [] });
  }
}
