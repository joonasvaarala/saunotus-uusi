// Joulun kuluttajasivun (/joulu/) kuvat: tuottaa public/img/joulu-<nimi>-<leveys>.avif|webp. Tuotos on sitoutettu repoon.
// Lähteet (ei repossa): JOULU_SRC=/polku/assets npm run images:joulu   (oletus /workspace/joulu-landing/assets)
import sharp from 'sharp';
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const SRC = process.env.JOULU_SRC || '/workspace/joulu-landing/assets';
const OUT = 'public/img';
mkdirSync(OUT, { recursive: true });
const SPEC = {
  'hero': { src: 'joulusauna-lyhty.jpg', widths: [640, 1024, 1600], q: { avif: 40, webp: 62 } },
  'havut': { src: 'joulusauna-havut.jpg', widths: [640, 1100], q: { avif: 42, webp: 64 } },
  'kortti-avoin': { src: 'kortti-avoin.jpg', widths: [600, 1200], q: { avif: 50, webp: 74 } },
  'kortti-savusaunavuoro': { src: 'kortti-savusaunavuoro.jpg', widths: [600, 1200], q: { avif: 50, webp: 74 } },
  'kortti-turvenaamio': { src: 'kortti-turvenaamio.jpg', widths: [600, 1200], q: { avif: 50, webp: 74 } },
  'kortti-arkivuoro': { src: 'kortti-arkivuoro.jpg', widths: [600, 1200], q: { avif: 50, webp: 74 } },
};
for (const [id, s] of Object.entries(SPEC)) {
  for (const w of s.widths) for (const ext of ['avif', 'webp']) {
    const pipe = sharp(join(SRC, s.src)).resize({ width: w, withoutEnlargement: true });
    const file = join(OUT, `joulu-${id}-${w}.${ext}`);
    await (ext === 'avif' ? pipe.avif({ quality: s.q.avif, effort: 6 }) : pipe.webp({ quality: s.q.webp, effort: 6 })).toFile(file);
    console.log(file, (statSync(file).size / 1024).toFixed(0), 'kt');
  }
}
// OG-kuva 1200x630 (layout: meta.og = 'joulu')
await sharp(join(SRC, 'joulusauna-lyhty.jpg')).resize(1200, 630, { fit: 'cover', position: sharp.gravity.east }).jpeg({ quality: 74, mozjpeg: true }).toFile(join(OUT, 'og-joulu.jpg'));
console.log('og-joulu.jpg', (statSync(join(OUT, 'og-joulu.jpg')).size / 1024).toFixed(0), 'kt');
