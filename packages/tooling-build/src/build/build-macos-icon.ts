import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

// Run `bun packages/tooling-build/src/build/build-macos-icon.ts` on macOS after editing the official logo artwork.
// macOS 26 boxes icons that don't fill Apple's rounded-square grid inside a grey tile, so the circular logo
// is placed on a full-bleed black rounded square: 824px body inset 100px on the 1024px canvas.
const source = new URL("../../../../assets/raceiq-icon.png", import.meta.url);
const output = new URL("../../../../assets/raceiq.icns", import.meta.url).pathname;
const canvas = 1024;
const inset = 100;
const body = canvas - inset * 2;
const cornerRadius = Math.round(body * 0.225);
// The logo's circular backdrop is black, so enlarging it past the body only crops black.
const artwork = 880;

const shape = (fill: string) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas}" height="${canvas}"><rect x="${inset}" y="${inset}" width="${body}" height="${body}" rx="${cornerRadius}" fill="${fill}"/></svg>`,
  );

const logo = await sharp(await Bun.file(source).arrayBuffer()).resize(artwork, artwork).png().toBuffer();
const offset = (canvas - artwork) / 2;
const master = await sharp(shape("#000"))
  .composite([
    { input: logo, top: offset, left: offset },
    { input: shape("#fff"), blend: "dest-in" },
  ])
  .png()
  .toBuffer();

const iconset = join(await mkdtemp(join(tmpdir(), "raceiq-icon-")), "raceiq.iconset");
await Bun.$`mkdir -p ${iconset}`;
try {
  for (const size of [16, 32, 128, 256, 512]) {
    await sharp(master).resize(size, size).toFile(join(iconset, `icon_${size}x${size}.png`));
    await sharp(master).resize(size * 2, size * 2).toFile(join(iconset, `icon_${size}x${size}@2x.png`));
  }
  await Bun.$`iconutil -c icns ${iconset} -o ${output}`;
} finally {
  await rm(join(iconset, ".."), { recursive: true, force: true });
}
console.log("Generated raceiq.icns");
