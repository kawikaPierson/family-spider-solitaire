// Renders a small WebP replacement for each oversized court-card SVG (J/Q/K - the only ranks
// in these decks that are multi-hundred-KB to multi-MB autotraced illustrations; every other
// rank is already under 1KB and is left alone). Desktop still uses the original SVG; touch
// devices get these instead (see faceDeckRegistry.js's cardArtPath `preferMobile` option and
// ui/main.js's cardFaceHtml). Re-run manually after the source court-card art changes.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';
import { FACE_DECKS } from '../assets/cardArt/faceDeckRegistry.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const COURT_RANKS = [11, 12, 13];
const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];
const SCALE = 3; // ~3x a card's native size - sharp enough for any phone pixel density

async function run() {
  for (const deck of FACE_DECKS) {
    if (!deck.mobileCourtArt) continue;
    const outDir = path.join(root, deck.baseDir, 'mobile');
    mkdirSync(outDir, { recursive: true });
    const { w, h } = deck.artSize;
    const width = Math.round(w * SCALE);
    const height = Math.round(h * SCALE);
    for (const suit of SUITS) {
      for (const rank of COURT_RANKS) {
        const srcName = deck.filename(rank, suit);
        const srcPath = path.join(root, deck.baseDir, srcName);
        const outPath = path.join(outDir, srcName.replace(/\.svg$/, '.webp'));
        await sharp(srcPath).resize(width, height).webp({ quality: 85 }).toFile(outPath);
        console.log(`${deck.id}: ${srcName} -> ${path.relative(root, outPath)}`);
      }
    }
  }
}

run();
