# Spider Solitaire card backs
Self-contained SVG backs, each using the 110 × 172 viewBox and corner radius shared with the established card-face decks. No font or network dependency.

Listed here in the same rainbow order as `backRegistry.js`'s `CARD_BACKS` (red through violet); `theme` there is a recommendation only, not a restriction - any back pairs with any card face or app theme.

Red: Crimson Lattice, Art Deco, Hibiscus.
Orange: Copper Contours, Walnut.
Yellow/gold: Honeycomb, Charcoal Geometry.
Green: Botanical, Deep Jade.
Teal/blue: Lagoon, Porcelain, Midnight Rosettes, Spider Silk, Spider Silk Dark.
Violet: Amethyst, Vineyard.

`backRegistry.js` is the actual source of truth the app reads - this file (and `manifest.json`, which nothing in the app code imports) are just human-readable references and can drift; check `backRegistry.js` directly if in doubt.
