// One-off icon generator: rasterizes scripts/icon-source.svg into every PNG size the
// manifest and the various platforms need. Re-run manually (`node scripts/generate-icons.mjs`)
// whenever the icon design changes - this isn't part of the deploy pipeline, the generated
// PNGs are committed like any other asset.
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const svg = readFileSync(path.join(here, 'icon-source.svg'));

const targets = [
  { file: 'icons/icon-192.png', size: 192 },
  { file: 'icons/icon-512.png', size: 512 },
  // Maskable icons reuse the same art - it was already drawn within the safe zone, so the
  // OS's own mask shape never clips the spider regardless of which purpose it's used for.
  { file: 'icons/maskable-192.png', size: 192 },
  { file: 'icons/maskable-512.png', size: 512 },
  // iOS ignores the manifest entirely and wants its own full-bleed, opaque link tag icon.
  { file: 'icons/apple-touch-icon.png', size: 180 },
  { file: 'icons/favicon-32.png', size: 32 },
  { file: 'icons/favicon-16.png', size: 16 },
];

for (const { file, size } of targets) {
  const outPath = path.join(root, file);
  await sharp(svg, { density: 384 }).resize(size, size).png().toFile(outPath);
  console.log(`wrote ${file} (${size}x${size})`);
}
