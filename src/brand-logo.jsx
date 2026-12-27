import React from "react";
import { BRAND } from "../branding.js";

export function BrandLogo({ suffix = "", size = 24 }) {
  return (
    <span className="brand-logo" style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 96 96"
        fill="none"
        aria-hidden="true"
        style={{ flex: "none" }}
      >
        <rect width="96" height="96" rx="22" fill="#152445" />
        <rect x="24" y="25" width="12" height="46" rx="6" fill="#ffffff" />
        <rect x="60" y="25" width="12" height="46" rx="6" fill="#a8c3ff" />
        <path d="M30 49L66 36" stroke="#80e3cb" strokeWidth="10" strokeLinecap="round" />
        <circle cx="66" cy="24" r="6" fill="#80e3cb" />
      </svg>
      <span>{suffix ? `${BRAND.name} · ${suffix}` : BRAND.name}</span>
    </span>
  );
}
