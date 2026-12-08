// Koulutussivujen (/koulutus/, /training/) uudet kuvat: tuottaa public/img/koulutus-<nimi>-<leveys>.avif|webp + og-koulutus.jpg. Tuotos on sitoutettu repoon.
// Lähteet (ei repossa; kuvat nykyisiltä sivuilta saunakoulutus.fi ja saunahealer.com):
//   KOULUTUS_SRC=/polku npm run images:koulutus   (oletus /workspace/koulutus-src/assets)
// Muut koulutussivujen kuvat ovat sivuston nykyisiä kuvia (public/img/ovi-kaiverrus-*, rituaali-*, saunotus-selka-*, syvasaunotus-*, hunaja-*, vihta-hoito-*).
import sharp from 'sharp';
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const SRC = process.env.KOULUTUS_SRC || '/workspace/koulutus-src/assets';
const OUT = 'public/img';
mkdirSync(OUT, { recursive: true });
const SPEC = {
  'hero-en': { src: 'healer-hero.jpg', widths: [640, 1024, 1600, 2200], q: { avif: 42, webp: 64 } },     // saunahealer.com: vihtasaunotus savusaunassa
  'saunottaja': { src: 'saunottaja-vihta.webp', widths: [480, 965], q: { avif: 46, webp: 70 } },          // saunakoulutus.fi: saunottaja vihtojen kanssa (pystykuva)
  'loyly': { src: 'loyly.webp', widths: [640, 1000], q: { avif: 46, webp: 70 } },                        // saunakoulutus.fi: löylynheitto savusaunassa
  'eva': { src: 'eva-orig.jpg', widths: [160], q: { avif: 50, webp: 74 } },                              // saunahealer.com: Evan kuva (asiakaskokemus)
};
for (const [id, s] of Object.entries(SPEC)) {
  for (const w of s.widths) for (const ext of ['avif', 'webp']) {
    const pipe = sharp(join(SRC, s.src)).resize({ width: w, withoutEnlargement: true });
    const file = join(OUT, `koulutus-${id}-${w}.${ext}`);
    await (ext === 'avif' ? pipe.avif({ quality: s.q.avif, effort: 6 }) : pipe.webp({ quality: s.q.webp, effort: 6 })).toFile(file);
    console.log(file, (statSync(file).size / 1024).toFixed(0), 'kt');
  }
}
// Puukuvio (saunakoulutus.fi): vaalea viivapiirros, käytetään maskina tummilla osioilla → harmaasävy-webp.
await sharp(join(SRC, 'puukuvio.png')).resize({ width: 900 }).webp({ quality: 70, alphaQuality: 70 }).toFile(join(OUT, 'koulutus-puukuvio.webp'));
// OG-kuvat 1200x630
await sharp(join(SRC, 'healer-hero.jpg')).resize(1200, 630, { fit: 'cover', position: 'attention' }).jpeg({ quality: 74, mozjpeg: true }).toFile(join(OUT, 'og-training.jpg'));
await sharp('public/img/ovi-kaiverrus-1920.webp').resize(1200, 630, { fit: 'cover', position: 'centre' }).jpeg({ quality: 74, mozjpeg: true }).toFile(join(OUT, 'og-koulutus.jpg'));
for (const f of ['koulutus-puukuvio.webp', 'og-training.jpg', 'og-koulutus.jpg']) console.log(f, (statSync(join(OUT, f)).size / 1024).toFixed(0), 'kt');
