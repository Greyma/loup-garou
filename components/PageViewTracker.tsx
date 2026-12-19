"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";

const API_URL = process.env.NEXT_PUBLIC_BACKEND_URL ? `${process.env.NEXT_PUBLIC_BACKEND_URL}/api` : "/api";

// Compte une page vue à chaque changement de page (aucune donnée personnelle envoyée)
export default function PageViewTracker() {
  const pathname = usePathname();
  useEffect(() => {
    if (!pathname || pathname.startsWith("/monitoring")) return;
    try {
      const url = `${API_URL}/metrics/pv`;
      if (!navigator.sendBeacon?.(url)) fetch(url, { method: "POST", keepalive: true }).catch(() => {});
    } catch {}
  }, [pathname]);
  return null;
}
