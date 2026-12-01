/**
 * The main colour of a logo, for the client's invoice banner. White, black and grey pixels are
 * ignored (backgrounds and plain text), the most common hue wins, and very light colours are
 * deepened so the banner reads as a solid block with clear text.
 */
export function pickLogoColor(rgba: ArrayLike<number>): string | null {
  const buckets = new Map<number, { weight: number; r: number; g: number; b: number }>();
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const [r, g, b, a] = [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
    if (a < 128) continue;
    const { h, s, l } = toHsl(r, g, b);
    if (l > 0.93 || l < 0.07 || s < 0.2) continue;
    const key = Math.round(h / 15) % 24; // 24 hue families
    const bucket = buckets.get(key) ?? { weight: 0, r: 0, g: 0, b: 0 };
    const w = s * (1 - Math.abs(l - 0.5)); // vivid, mid-tone pixels count most
    bucket.weight += w;
    bucket.r += r * w;
    bucket.g += g * w;
    bucket.b += b * w;
    buckets.set(key, bucket);
  }
  let best: { weight: number; r: number; g: number; b: number } | null = null;
  for (const b of buckets.values()) if (!best || b.weight > best.weight) best = b;
  if (!best || best.weight < 0.5) return null;
  const { h, s, l } = toHsl(best.r / best.weight, best.g / best.weight, best.b / best.weight);
  return fromHsl(h, Math.min(1, s * 1.05), Math.min(l, 0.46));
}

function toHsl(r: number, g: number, b: number) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? ((G - B) / d + (G < B ? 6 : 0)) * 60 : max === G ? ((B - R) / d + 2) * 60 : ((R - G) / d + 4) * 60;
  return { h, s, l };
}

function fromHsl(h: number, s: number, l: number) {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${[f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** In the browser: load the logo (public storage allows cross-origin reads) and read its colour. */
export async function logoColor(url: string): Promise<string | null> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, 64, 64);
  return pickLogoColor(ctx.getImageData(0, 0, 64, 64).data);
}
