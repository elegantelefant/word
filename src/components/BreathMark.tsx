// ABOUTME: Decorative wait mark paired with an existing busy label.
// ABOUTME: Uses the breath tokens and local night cadence; CSS respects reduced motion.

import type { CSSProperties } from "react";
import { breathDuration } from "@/lib/breath";

export function BreathMark({ pending = false, size = "md" }: { pending?: boolean; size?: "sm" | "md" }) {
  return (
    <span
      data-test="breath-mark"
      aria-hidden="true"
      className={`mr-1.5 inline-block shrink-0 rounded-full bg-accent align-middle ${size === "sm" ? "h-1.5 w-1.5" : "h-2 w-2"}${pending ? " animate-breath" : ""}`}
      style={{ "--duration-breath": `${breathDuration()}ms` } as CSSProperties}
    />
  );
}
