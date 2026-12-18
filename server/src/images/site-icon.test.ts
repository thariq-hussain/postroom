import { describe, expect, it } from "vitest";
import { iconCandidates, iconNeedsTile, iconToPng } from "./site-icon.js";
import { svgToPng } from "./templates.js";

const svg = (fill: string, bg = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">${bg ? `<rect width="64" height="64" fill="${bg}"/>` : ""}<circle cx="32" cy="32" r="16" fill="${fill}"/></svg>`;

describe("site icon", () => {
  it("prefers the apple touch icon, then SVG, then the biggest PNG, with fallbacks last", () => {
    const html = `<head>
      <link rel="icon" href="/favicon.ico">
      <link rel="icon" type="image/png" sizes="32x32" href="/f32.png">
      <link rel="icon" type="image/png" sizes="192x192" href="/f192.png">
      <link rel="icon" type="image/svg+xml" href="/icon.svg">
      <link rel="apple-touch-icon" href="https://cdn.example.com/touch.png">
      <link rel="mask-icon" href="/mask.svg">
    </head>`;
    const c = iconCandidates(html, "https://example.com/");
    expect(c.slice(0, 5)).toEqual([
      "https://cdn.example.com/touch.png",
      "https://example.com/icon.svg",
      "https://example.com/f192.png",
      "https://example.com/f32.png",
      "https://example.com/favicon.ico",
    ]);
    expect(c).not.toContain("https://example.com/mask.svg");
    expect(c).toContain("https://example.com/apple-touch-icon.png");
  });

  it("makes a PNG from PNG, SVG and PNG-in-ICO icons", () => {
    const png = svgToPng(svg("#000"));
    expect(iconToPng(png)).toBe(png);
    const fromSvg = iconToPng(Buffer.from(svg("#000")));
    expect(fromSvg?.readUInt32BE(0)).toBe(0x89504e47);
    const ico = Buffer.alloc(22);
    ico.writeUInt16LE(0, 0);
    ico.writeUInt16LE(1, 2);
    ico.writeUInt16LE(1, 4);
    ico[6] = 64;
    ico[7] = 64;
    ico.writeUInt32LE(png.length, 14);
    ico.writeUInt32LE(22, 18);
    expect(iconToPng(Buffer.concat([ico, png]))?.equals(png)).toBe(true);
    expect(iconToPng(Buffer.from("not an image"))).toBeNull();
  });

  it("puts a dark shape on a clear background on a light tile", () => {
    expect(iconNeedsTile(svgToPng(svg("#111")))).toBe(true);
    expect(iconNeedsTile(svgToPng(svg("#fff")))).toBe(false);
    expect(iconNeedsTile(svgToPng(svg("#111", "#7CF2C2")))).toBe(false);
  });
});
