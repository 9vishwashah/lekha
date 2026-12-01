"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { logoColor } from "@/lib/invoices/logo-color";
import { setInvoiceLogoColor } from "@/app/(app)/actions/invoices";

/**
 * Reads the main colour of the client's logo once and saves it, so the client's invoice page (and
 * the link preview) wear the client's colour. Renders nothing; runs only while no colour is saved.
 */
export function LogoColorSync({ invoiceId, logoUrl }: { invoiceId: string; logoUrl: string | null }) {
  const router = useRouter();
  useEffect(() => {
    if (!logoUrl) return;
    let cancelled = false;
    logoColor(logoUrl)
      .then(async (color) => {
        if (cancelled || !color) return;
        const res = await setInvoiceLogoColor(invoiceId, color);
        if (res.ok && !cancelled) router.refresh();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [invoiceId, logoUrl, router]);
  return null;
}
