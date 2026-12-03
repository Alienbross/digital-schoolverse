"use client";

import { DEFAULT_PRIMARY_COLOR, normalizeHexColor } from "@/lib/branding";
import { inputCls } from "@/components/ui";

/** Primary colour inputs - a swatch picker plus a hex code field.
 *  Shared by the Mother Board (owner only) and School Setup (admin).
 *  The caller decides what saving means. */
export function PrimaryColorField({
  hex,
  onHexChange,
  disabled = false,
}: {
  hex: string;
  onHexChange: (hex: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type="color"
        value={normalizeHexColor(hex) ?? DEFAULT_PRIMARY_COLOR}
        onChange={(e) => onHexChange(e.target.value)}
        disabled={disabled}
        aria-label="Pick a primary colour"
        className="h-10 w-12 cursor-pointer rounded-lg border border-line bg-white"
      />
      <input
        className={inputCls}
        value={hex}
        onChange={(e) => onHexChange(e.target.value)}
        placeholder="#1D4ED8"
        disabled={disabled}
        aria-label="Primary colour as a hex code"
        style={{ maxWidth: 140 }}
      />
    </div>
  );
}
