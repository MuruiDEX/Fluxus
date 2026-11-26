import { cn } from "@/lib/cn";

/**
 * Fluxus identity mark — the four-point signature star with orbital rings.
 *
 * Presentational and server-safe: no hooks, no client state. The mark sits on
 * the page instead of a filled tile, so it reads as a brand symbol in the
 * sidebar, the mobile header and the hero. Every colour comes from the
 * semantic tokens, which keeps light and dark mode in one definition.
 */
export function FluxusMark({
  size = 32,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
      style={{ width: size, height: size }}
    >
      <span
        className="pointer-events-none absolute inset-[6%] rounded-full opacity-70"
        style={{
          background:
            "radial-gradient(circle, color-mix(in srgb, var(--flux-accent) 55%, transparent) 0%, transparent 68%)",
        }}
      />
      <svg
        viewBox="0 0 48 48"
        width={size}
        height={size}
        fill="none"
        className="relative"
        style={{
          filter: "drop-shadow(0 0 6px color-mix(in srgb, var(--flux-accent) 42%, transparent))",
        }}
      >
        <ellipse
          cx="24"
          cy="24"
          rx="20"
          ry="7.6"
          transform="rotate(-30 24 24)"
          stroke="var(--flux-accent)"
          strokeOpacity="0.42"
          strokeWidth="1.2"
        />
        <ellipse
          cx="24"
          cy="24"
          rx="18"
          ry="6.4"
          transform="rotate(36 24 24)"
          stroke="var(--flux-holo)"
          strokeOpacity="0.3"
          strokeWidth="0.9"
        />
        <g transform="translate(0 5.2)">
          <path
            className="flux-mark-body"
            d="M24 4.5c1.5 9.4 4.9 12.8 14.3 14.3-9.4 1.5-12.8 4.9-14.3 14.3-1.5-9.4-4.9-12.8-14.3-14.3C19.1 17.3 22.5 13.9 24 4.5Z"
            fill="var(--flux-brand-solid)"
            fillOpacity="0.95"
          />
        </g>
        <g transform="translate(0 2.6)">
          <path
            d="M24 12.4c1 5.9 3.1 8 9 9-5.9 1-8 3.1-9 9-1-5.9-3.1-8-9-9 5.9-1 8-3.1 9-9Z"
            fill="var(--flux-on-brand)"
            fillOpacity="0.96"
          />
        </g>
        <circle cx="24" cy="24" r="1.5" fill="var(--flux-accent)" />
      </svg>
    </span>
  );
}

// Open streamlines wind from the outer disk into its hot inner edge.
const accretionStreams = [
  "M-203 3C-221-27-142-43-45-38S145-8 118 15C94 35-40 34-56 16S-13-6 19-3",
  "M178-28C227-10 180 26 81 31S-119 21-124 0C-129-19-37-24 25-11S62 8 15 7",
  "M-161 27C-89 51 79 42 133 17S120-19 45-22C-30-25-85-10-64 4S-7 15 12 8",
  "M155-30C81-49-70-41-123-21S-151 12-80 22C-4 32 83 18 76 4S32-9 9-3",
];

export function FluxusOrbital({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn("pointer-events-none", className)}>
      <svg viewBox="0 0 440 240" className="block h-full w-full" fill="none">
        <defs>
          <linearGradient id="flux-disk-light" gradientUnits="userSpaceOnUse" x1="-195" y1="18" x2="195" y2="-22">
            <stop stopColor="var(--flux-holo)" stopOpacity=".12" />
            <stop offset=".19" stopColor="var(--color-brand-400)" stopOpacity=".55" />
            <stop offset=".41" stopColor="var(--color-electric-300)" />
            <stop offset=".55" stopColor="var(--color-ice-100)" />
            <stop offset=".72" stopColor="var(--flux-accent)" stopOpacity=".84" />
            <stop offset="1" stopColor="var(--color-holo-300)" stopOpacity=".22" />
          </linearGradient>
          <radialGradient id="flux-disk-heat">
            <stop stopColor="var(--color-ice-100)" stopOpacity=".82" />
            <stop offset=".23" stopColor="var(--color-electric-300)" stopOpacity=".54" />
            <stop offset=".61" stopColor="var(--color-brand-400)" stopOpacity=".29" />
            <stop offset="1" stopColor="var(--color-brand-500)" stopOpacity="0" />
          </radialGradient>
          <filter id="flux-inner-haze" x="-15%" y="-60%" width="130%" height="220%">
            <feGaussianBlur stdDeviation="3.3" />
          </filter>
          <linearGradient id="flux-jet" x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
            <stop stopColor="var(--flux-accent)" stopOpacity="0" />
            <stop offset=".35" stopColor="var(--color-electric-300)" stopOpacity=".32" />
            <stop offset=".53" stopColor="var(--color-ice-100)" />
            <stop offset=".68" stopColor="var(--color-electric-300)" stopOpacity=".4" />
            <stop offset="1" stopColor="var(--flux-holo)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="flux-star-face" x2="75%" y2="100%">
            <stop stopColor="var(--flux-on-brand)" />
            <stop offset=".46" stopColor="var(--color-ice-100)" />
            <stop offset=".61" stopColor="var(--color-ice-300)" />
            <stop offset="1" stopColor="var(--flux-holo)" />
          </linearGradient>
        </defs>

        <g transform="translate(220 120) rotate(-17)">
          <ellipse rx="200" ry="51" fill="url(#flux-disk-heat)" opacity=".62" />
          {/* A polar jet fades along the normal to the disk. */}
          <path d="M-5-111C1-82-5-44-2-17L0 0C5 26 1 66 6 104C-2 70 2 36-5 10C-11-20 2-75-5-111Z"
            fill="url(#flux-jet)" />
          {/* Tapered foreground and far-side sheets share a single inclined plane. */}
          <g fill="url(#flux-disk-light)">
            <path opacity=".28" d="M-193 15C-227-21-112-48 26-36C138-27 210-7 184 10C207-12 101-32 19-32C-91-39-212-19-193 15Z" />
            <path opacity=".40" d="M-177 21C-92 61 124 43 176 9C211-14 145-32 74-34C156-34 225-14 181 15C119 53-96 59-177 21Z" />
            <path opacity=".58" d="M-131 17C-89 42 52 41 104 21C150 3 111-13 61-20C131-14 156 4 115 24C56 49-95 42-131 17Z" />
            <path d="M-97-11C-64-34 38-26 71-9C96 6 71 18 23 18C63 14 83 5 63-7C33-24-59-27-97-11Z" />
          </g>
          <path d="M-111 1C-66-31 41-29 80-8C114 12 32 32-42 18C-73 10-64-1-34-8"
            stroke="url(#flux-disk-light)" strokeWidth="10" opacity=".62" filter="url(#flux-inner-haze)" />
          <path d="M-111 1C-66-31 41-29 80-8C107 9 63 24 11 23C65 20 96 8 77-6C41-28-56-28-111 1Z"
            fill="url(#flux-disk-light)" opacity=".83" />
          {accretionStreams.map((d, index) => (
            <g key={d}>
              <path d={d} stroke="url(#flux-disk-light)" strokeWidth={index % 2 ? ".85" : "1.25"} opacity=".75" />
              <path className="quasar-trail" d={d} pathLength="1" stroke="var(--color-ice-200)"
                strokeWidth="1.15" strokeLinecap="round" strokeDasharray=".075 .925"
                style={{ animationDelay: `${-index * 3}s` }} />
              <path className="quasar-inflow" d={d} pathLength="1" stroke="var(--flux-accent)"
                strokeWidth="2.65" strokeLinecap="round" strokeDasharray=".0001 .9999"
                style={{ animationDelay: `${-2 - index * 4}s` }} />
            </g>
          ))}
          <ellipse rx="90" ry="19" fill="url(#flux-disk-heat)" />
          <ellipse rx="46" ry="7" fill="url(#flux-disk-heat)" />
        </g>
        {/* The four-point Fluxus silhouette stays upright against the inclined disk. */}
        <g transform="translate(220 120)">
          <path d="M0-34C3-9 10-4 33 0C10 3 4 10 0 34C-4 10-11 4-33 0C-10-4-3-10 0-34Z"
            fill="url(#flux-star-face)" stroke="var(--color-ice-100)" strokeWidth=".7" />
          <path d="M0-34C3-9 10-4 33 0L0-2Z" fill="var(--flux-on-brand)" />
          <path d="M0 34C-4 10-11 4-33 0L0-2Z" fill="var(--color-brand-400)" opacity=".67" />
        </g>
      </svg>
    </div>
  );
}
