import greeting from "../assets/lindo_mascot_greeting.png?url";
import rest from "../assets/lindo_mascot_rest.png?url";
import retry from "../assets/lindo_mascot_retry.png?url";
import success from "../assets/lindo_mascot_success.png?url";
import waiting from "../assets/lindo_mascot_waiting.png?url";
import { useUiVisualMode } from "../lib/uiVisualMode";
import { LinDoIcons } from "./LinDoIcons";

const illustrations = { greeting, rest, retry, success, waiting };

export function BrandMarkIcon({
  sizePx = 30,
  alt = "Lindo",
  className = "",
}: {
  sizePx?: number;
  alt?: string;
  className?: string;
}) {
  const { hideMascot } = useUiVisualMode();
  return (
    <img
      src={hideMascot ? "/brand/linuxdo-mark.svg" : "/brand/lindo-mark.svg"}
      width={sizePx}
      height={sizePx}
      alt={alt}
      draggable={false}
      data-brand-mark={hideMascot ? "standard" : "mascot"}
      className={`inline-block shrink-0 select-none object-contain pointer-events-none ${className}`}
      style={{
        width: sizePx,
        height: sizePx,
      }}
    />
  );
}

export function MascotIllustration({
  pose,
  sizePx,
  alt = "",
  className = "",
}: {
  pose: keyof typeof illustrations;
  sizePx: number;
  alt?: string;
  className?: string;
}) {
  const { hideMascot } = useUiVisualMode();

  if (hideMascot) {
    const cleanAlt = alt.replace(/零度娘/g, "").trim();
    if (pose === "greeting") {
      const emblemPx = Math.min(Math.max(Math.round(sizePx * 0.62), 36), 80);
      return (
        <span
          role={cleanAlt ? "img" : undefined}
          aria-label={cleanAlt || undefined}
          aria-hidden={cleanAlt ? undefined : true}
          data-standard-mascot-fallback="greeting"
          className={`inline-flex shrink-0 items-center justify-center select-none pointer-events-none ${className}`}
          style={{ width: emblemPx, height: emblemPx }}
        >
          <img
            src="/brand/linuxdo-mark.svg"
            width={emblemPx}
            height={emblemPx}
            alt=""
            draggable={false}
            className="h-full w-full object-contain pointer-events-none"
          />
        </span>
      );
    }

    if (pose === "waiting") {
      const spinnerPx = Math.min(Math.max(Math.round(sizePx * 0.8), 16), 34);
      const wrapPx = Math.min(Math.max(sizePx, 18), 40);
      const fallbackClass = className
        .split(/\s+/)
        .filter((token) => token && token !== "lindo-mascot-sway")
        .join(" ");
      return (
        <span
          role={cleanAlt ? "img" : undefined}
          aria-label={cleanAlt || undefined}
          aria-hidden={cleanAlt ? undefined : true}
          data-standard-mascot-fallback="waiting"
          className={`inline-flex shrink-0 items-center justify-center select-none pointer-events-none${fallbackClass ? ` ${fallbackClass}` : ""}`}
          style={{ width: wrapPx, height: wrapPx }}
        >
          <svg
            width={spinnerPx}
            height={spinnerPx}
            viewBox="0 0 24 24"
            fill="none"
            className="lindo-std-spinner"
          >
            <circle
              cx="12"
              cy="12"
              r="9"
              stroke="var(--hairline)"
              strokeWidth="2.4"
            />
            <path
              d="M12 3a9 9 0 0 1 9 9"
              stroke="var(--brand-gold)"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );
    }

    if (pose === "retry") {
      const iconPx = Math.min(Math.max(Math.round(sizePx * 0.66), 16), 30);
      return (
        <span
          role={cleanAlt ? "img" : undefined}
          aria-label={cleanAlt || undefined}
          aria-hidden={cleanAlt ? undefined : true}
          data-standard-mascot-fallback="retry"
          className={`inline-flex shrink-0 items-center justify-center select-none pointer-events-none ${className}`}
          style={{
            width: Math.min(sizePx, 36),
            height: Math.min(sizePx, 36),
            color: sizePx >= 40 ? "var(--error-fg)" : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.AlertTriangle size={iconPx} />
        </span>
      );
    }

    if (pose === "success") {
      const iconPx = Math.min(Math.max(Math.round(sizePx * 0.72), 16), 30);
      return (
        <span
          role={cleanAlt ? "img" : undefined}
          aria-label={cleanAlt || undefined}
          aria-hidden={cleanAlt ? undefined : true}
          data-standard-mascot-fallback="success"
          className={`inline-flex shrink-0 items-center justify-center select-none pointer-events-none ${className}`}
          style={{
            width: Math.min(sizePx, 36),
            height: Math.min(sizePx, 36),
            color: "var(--solved-fg)",
          }}
        >
          <LinDoIcons.CheckCircle size={iconPx} />
        </span>
      );
    }

    // pose === "rest" (end-of-list / empty)
    const iconPx = Math.min(Math.max(Math.round(sizePx * 0.72), 14), 28);
    return (
      <span
        role={cleanAlt ? "img" : undefined}
        aria-label={cleanAlt || undefined}
        aria-hidden={cleanAlt ? undefined : true}
        data-standard-mascot-fallback="rest"
        className={`inline-flex shrink-0 items-center justify-center select-none pointer-events-none ${className}`}
        style={{
          width: Math.min(sizePx, 34),
          height: Math.min(sizePx, 34),
          color: "var(--ink-tertiary)",
        }}
      >
        {sizePx > 26 ? (
          <LinDoIcons.Inbox size={iconPx} />
        ) : (
          <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="2.2" fill="currentColor" />
          </svg>
        )}
      </span>
    );
  }

  return (
    <img
      src={illustrations[pose]}
      width={sizePx}
      height={sizePx}
      alt={alt}
      draggable={false}
      className={`inline-block shrink-0 select-none object-contain pointer-events-none ${className}`}
    />
  );
}
