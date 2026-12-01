// One-off generation of the Sweeper web page's home-screen identity from assets/logo.png (committed output in public/).
// Run with: node scripts/generate-web-icons.js   (needs `sharp`, a dev dependency; not part of `npm run build`)
// Vite copies public/ into dist/renderer, which the server serves (and the .deb ships as its web folder).
//
//   apple-touch-icon.png      180x180, opaque (iOS paints transparent areas black), artwork centred with padding
//   icon-192.png, icon-512.png   manifest icons, same look
//   icon-512-maskable.png     512x512, artwork inside the maskable safe zone (the middle 80%, drawn here at ~60%)
//   favicon-32.png, favicon.ico   browser tab icon (the .ico holds 16, 32 and 48 px PNG images)
const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'assets', 'logo.png');
const OUT = path.join(__dirname, '..', 'public');
const BG = { r: 8, g: 29, b: 70 }; // #081d46, the logo's own navy (same as scripts/generate-icons.js)

/** The artwork cropped to its visible pixels. */
async function artwork() {
  return sharp(SRC).trim({ threshold: 1 }).png().toBuffer();
}

/** A size x size opaque PNG: the artwork centred on the blue, filling `fill` of the side. */
async function tile(art, size, fill) {
  const inner = Math.round(size * fill);
  const resized = await sharp(art)
    .resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  return sharp({ create: { width: size, height: size, channels: 3, background: BG } })
    .composite([{ input: resized, gravity: 'centre' }])
    .removeAlpha()
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** An .ico file whose images are PNGs (supported since Windows Vista and by every browser). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size, 0);
    e.writeUInt8(size, 1);
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const art = await artwork();
  const write = (name, data) => fs.writeFileSync(path.join(OUT, name), data);

  write('apple-touch-icon.png', await tile(art, 180, 0.82));
  write('icon-192.png', await tile(art, 192, 0.82));
  write('icon-512.png', await tile(art, 512, 0.82));
  write('icon-512-maskable.png', await tile(art, 512, 0.6));
  write('favicon-32.png', await tile(art, 32, 0.94));
  write(
    'favicon.ico',
    ico(await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await tile(art, size, 0.94) }))))
  );
  console.log('Web icons generated in public/.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
