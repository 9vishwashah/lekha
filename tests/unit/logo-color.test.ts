import { describe, expect, it } from "vitest";
import { pickLogoColor } from "@/lib/invoices/logo-color";

/** A logo as pixels: mostly white background with some coloured pixels. */
const logo = (parts: [number, number, number, number][]) => {
  const px: number[] = [];
  for (const [r, g, b, n] of parts) for (let i = 0; i < n; i++) px.push(r, g, b, 255);
  return px;
};
const hue = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return { r, g, b };
};

describe("logo colour", () => {
  it("ignores the white background and picks the logo's colour", () => {
    const c = pickLogoColor(logo([[255, 255, 255, 3000], [91, 58, 142, 400]]))!; // purple on white
    const { r, g, b } = hue(c);
    expect(b).toBeGreaterThan(r);
    expect(r).toBeGreaterThan(g);
  });

  it("the most common colour wins over small accents", () => {
    const c = pickLogoColor(logo([[255, 255, 255, 2000], [230, 120, 20, 500], [40, 160, 60, 60]]))!; // orange with a little green
    const { r, g } = hue(c);
    expect(r).toBeGreaterThan(g);
  });

  it("very light colours are deepened for a solid banner", () => {
    const c = pickLogoColor(logo([[255, 236, 140, 800]]))!; // pale yellow
    const { r, g, b } = hue(c);
    expect((Math.max(r, g, b) + Math.min(r, g, b)) / 2 / 255).toBeLessThanOrEqual(0.47);
  });

  it("black-and-white logos have no colour (the default is used)", () => {
    expect(pickLogoColor(logo([[255, 255, 255, 2000], [20, 20, 20, 600], [128, 128, 128, 100]]))).toBeNull();
  });
});
