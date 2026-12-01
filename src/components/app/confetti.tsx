"use client";
import { useEffect, useRef } from "react";

/**
 * A short burst of confetti when the page opens (about 3 seconds), drawn on a canvas that never
 * blocks taps. Skipped for people who ask their device for reduced motion.
 */
export function Confetti({ colors }: { colors: string[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const palette = colors.join(",");

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);
    const fill = palette.split(",");
    const w = window.innerWidth;
    const pieces = Array.from({ length: Math.min(180, Math.round(w / 3)) }, (_, i) => ({
      // Two bursts from the lower corners, angled up and inwards.
      x: (i % 2 ? w * 0.1 : w * 0.9) + (Math.random() - 0.5) * 40,
      y: window.innerHeight * 0.78 + (Math.random() - 0.5) * 30,
      vx: (i % 2 ? 1 : -1) * (3 + Math.random() * 7),
      vy: -(9 + Math.random() * 9),
      size: 6 + Math.random() * 7,
      rot: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.3,
      color: fill[i % fill.length],
      shape: i % 3,
    }));
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = now - start;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const fade = t > 2400 ? Math.max(0, 1 - (t - 2400) / 800) : 1;
      for (const p of pieces) {
        p.vy += 0.32; // gravity
        p.vx *= 0.99;
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.spin;
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.shape === 0) ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        else if (p.shape === 1) {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 3, 0, Math.PI * 2);
          ctx.fill();
        } else ctx.fillRect(-p.size / 6, -p.size / 2, p.size / 3, p.size);
        ctx.restore();
      }
      if (t < 3200) frame = requestAnimationFrame(tick);
      else ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
    };
  }, [palette]);

  return <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 z-50 h-full w-full" />;
}
