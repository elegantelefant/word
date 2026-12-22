// ABOUTME: Decorative wait mark paired with an existing busy label.
// ABOUTME: Uses the breath tokens and local night cadence; CSS respects reduced motion.

import { breathDuration } from "@/lib/breath";

export function BreathMark({ pending = false, size = "md" }: { pending?: boolean; size?: "sm" | "md" }) {
  const cadence = breathDuration() > 4000 ? "night" : undefined;
  return (
    <span
      data-test="breath-mark"
      data-cadence={cadence}
      aria-hidden="true"
      className={`mr-1.5 inline-block shrink-0 rounded-full bg-accent align-middle ${size === "sm" ? "h-1.5 w-1.5" : "h-2 w-2"}${pending ? " animate-breath" : ""}`}
    />
  );
}
