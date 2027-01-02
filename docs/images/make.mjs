/* global Buffer, URL, console, document, process */

// Makes the images of cards.html: those of the site, in site/, and those for a
// launch page, in the folder you name. Run it again after a change to the
// landing page's sample, and look at every image before you commit it.
//
// It needs Playwright with Chromium, which the project does not depend on:
//   npm install --global playwright && playwright install chromium
//   NODE_PATH=$(npm root --global) node docs/images/make.mjs [launch folder]
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const site = new URL("../../site/", import.meta.url);
const launchDir = process.argv[2] && path.resolve(process.argv[2]);

const ICO_HEADER = 22;
/** @returns {Buffer} An .ico file that holds one PNG of 32 by 32 pixels. */
function ico(png) {
  const header = Buffer.alloc(ICO_HEADER);
  header.writeUInt16LE(1, 2); // The type: an icon
  header.writeUInt16LE(1, 4); // The number of images
  header.writeUInt8(32, 6); // Width
  header.writeUInt8(32, 7); // Height
  header.writeUInt16LE(1, 10); // Color planes
  header.writeUInt16LE(32, 12); // Bits of a pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(ICO_HEADER, 18); // Where the PNG starts
  return Buffer.concat([header, png]);
}

const server = process.env.HTTPS_PROXY;
const browser = await chromium.launch(server ? { proxy: { server } } : {});
const page = await browser.newPage({
  viewport: { width: 1270, height: 760 },
  colorScheme: "dark",
});

await page.goto(new URL("index.html", site).href);
const partOf = (selector) =>
  page.$eval(selector, (element) => element.innerHTML);
const parts = {};
for (const selector of ["#sample .diff", "#sample .report", "#demo"])
  parts[selector] = await partOf(selector);

// The report's own page, from the table of checks on.
await page.goto(new URL("sample/report.html", site).href);
const top = await page.$eval("h2:nth-of-type(3)", (heading) =>
  Math.floor(heading.getBoundingClientRect().top),
);
const bytes = await page.screenshot({
  fullPage: true,
  clip: { x: 60, y: top, width: 1150, height: 720 },
});
const report = bytes.toString("base64");

await page.goto(new URL("cards.html", import.meta.url).href);
await page.evaluate((html) => {
  for (const element of document.querySelectorAll("[data-from]"))
    element.innerHTML = html[element.dataset.from];
}, parts);
await page.$eval(
  "[data-report]",
  async (image, png) => {
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
  },
  report,
);
await page.evaluate(() => document.fonts.ready);

for (const card of await page.$$(".image")) {
  const {
    size,
    site: siteFile,
    launch,
  } = await card.evaluate((element) => {
    const [width, height] = element.dataset.size.split("x");
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
    const over = element.scrollHeight - element.clientHeight;
    if (over > 0) throw new Error(`#${element.id} cuts off ${String(over)} px`);
    return { ...element.dataset };
  });
  const file = siteFile
    ? new URL(siteFile, site).pathname
    : launchDir && path.join(launchDir, launch);
  if (!file) continue;
  const png = await card.screenshot();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, file.endsWith(".ico") ? ico(png) : png);
  console.log(`${file} ${size} ${fs.statSync(file).size} bytes`);
}
await browser.close();
