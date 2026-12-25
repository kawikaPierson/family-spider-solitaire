// Reuse the current deck. Recolor only its suit ink, never the portrait,
// background, frame or back. A non-SVG face continues to use its original.
const ink = {
  light: { clubs: ['#25272b','#0756ac'], diamonds: ['#df303c','#a16000'] },
  dark: { clubs: ['#ece7d8','#72baff'], diamonds: ['#f18c91','#ffbe44'], spades: ['#ece7d8','#101216'] }
};

export function recolorSvg(svg, suit, dark) {
  const palette = ink[dark ? 'dark' : 'light'][suit];
  if (!palette || !/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(svg)) return svg;
  const [original, replacement] = palette;
  // Only replace matching paint attributes, not opaque embedded images.
  const paint = new RegExp('(\\b(?:fill|stroke)\\s*=\\s*["\x27])' + original + '(?=["\x27])','gi');
  const result = svg.replace(paint, (_, prefix) => prefix + replacement);
  if (suit !== 'spades' || result === svg) return result;
  // Black on charcoal needs an edge. Keep the outline the same thickness
  // even when the deck scales a numeral from a font's coordinate system.
  const edge = '<style>path[fill="#101216"],g[fill="#101216"]&gt;path{stroke:#f4f1e8;stroke-width:2.5;vector-effect:non-scaling-stroke;paint-order:stroke fill}</style>';
  return result.replace(/<svg\b[^>]*>/i, tag => tag + edge);
}

// One shared request per visible face, not one per physical card. Drop the
// old palette when the deck changes; do not retain art for every deck.
let styleKey;
const faces = new Map();
export function selectPalette(deck, enabled) {
  const key = enabled ? deck : null;
  if (key === styleKey) return;
  styleKey = key;
  for (const item of faces.values()) {
    item.controller.abort();
    if (item.url) URL.revokeObjectURL(item.url);
  }
  faces.clear();
}

export function applySuitInk(img, path, suit, dark) {
  if (!styleKey || !img || !ink[dark ? 'dark' : 'light'][suit] || !/\.svg(?:[?#]|$)/i.test(path)) return;
  let entry = faces.get(path);
  if (!entry) {
    const controller = new AbortController();
    entry = { controller };
    faces.set(path,entry);
    entry.ready = fetch(path, { signal: controller.signal }).then(response => {
      if (!response.ok) throw Error('Face unavailable');
      return response.text();
    }).then(svg => {
      if (controller.signal.aborted) return;
      const result = recolorSvg(svg, suit, dark);
      if (result !== svg) entry.url = URL.createObjectURL(new Blob([result], {type:'image/svg+xml'}));
    }).catch(() => {
      if (faces.get(path) === entry) faces.delete(path);
    });
  }
  entry.ready.then(() => {
    if (faces.get(path) === entry && entry.url && img.isConnected) img.src = entry.url;
  });
}
