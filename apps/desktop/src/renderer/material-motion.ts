import { spring } from "motion";
import { EASING } from "@material/web/internal/motion/animation.js";

// AndroidX Material 3 ExpressiveMotionTokens, version 41.1.19.
// https://github.com/androidx/androidx/blob/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/tokens/ExpressiveMotionTokens.kt
// Motion samples the Compose spring coefficients for the browser's WAAPI.
const defaultSpatial = { stiffness: 380, dampingRatio: 0.8, duration: 420 };
const fastSpatial = { stiffness: 800, dampingRatio: 0.6, duration: 320 };
const fastEffects = { stiffness: 3800, dampingRatio: 1, duration: 150 };
// Follow Material Web's opening timing for a surface that visibly expands.
const surfaceDuration = 500;

function springEasing({ stiffness, dampingRatio, duration }: typeof defaultSpatial) {
  const curve = spring({
    keyframes: [0, 1],
    stiffness,
    damping: 2 * dampingRatio * Math.sqrt(stiffness),
    mass: 1,
    restDelta: 0.00005,
    restSpeed: 0.00005,
  });
  const sampleCount = 24;
  const samples = Array.from({ length: sampleCount }, (_, index) => {
    const time = (index / sampleCount) * duration;
    return curve.next(time).value.toFixed(4);
  });
  return `linear(${samples.join(", ")}, 1)`;
}

const travel = springEasing(defaultSpatial);
const settle = springEasing(fastSpatial);
const stretch = springEasing(fastEffects);
const rowSelector = '.attendance-person[data-slot-id][data-signed="true"]';

type Point = { x: number; y: number };
type Origin = Point & { recordedAt: number };
type Anchor = Point & { width: number; height: number; element: Element };
type Indicator = {
  scope: string;
  target: string;
  className: string;
  host: HTMLElement | null;
  pill: HTMLElement | null;
  anchor?: Anchor;
};

export function installMaterialMotion() {
  const style = document.documentElement.style;
  style.setProperty("--motion-ease", EASING.EMPHASIZED);
  style.setProperty("--motion-exit-ease", EASING.EMPHASIZED_ACCELERATE);
  style.setProperty("--motion-surface", `${surfaceDuration}ms`);
  style.setProperty("--motion-spatial-ease", travel);
  style.setProperty("--motion-spatial-time", `${defaultSpatial.duration}ms`);
  const root = document.getElementById("root") ?? document.body;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const origins = new Map<string, Origin>();
  const indicators: Indicator[] = [
    { scope: ".app-sidebar nav", target: '[aria-current="page"] .nav-state', className: "material-nav-indicator", host: null, pill: null },
    { scope: ".file-list", target: '.file-item[data-current] .file-state', className: "material-file-indicator", host: null, pill: null },
  ];
  let frame = 0;

  const syncIndicator = (indicator: Indicator) => {
    const host = root.querySelector<HTMLElement>(indicator.scope);
    if (host !== indicator.host) {
      if (indicator.host) resizeObserver.unobserve(indicator.host);
      if (indicator.anchor) resizeObserver.unobserve(indicator.anchor.element);
      indicator.pill?.remove();
      indicator.pill = null;
      indicator.anchor = undefined;
      indicator.host = host;
      if (host) resizeObserver.observe(host);
    }
    const highlight = host?.querySelector(indicator.target);
    if (!host || !highlight) {
      if (indicator.pill) indicator.pill.hidden = true;
      if (indicator.anchor) resizeObserver.unobserve(indicator.anchor.element);
      indicator.anchor = undefined;
      return;
    }

    if (!indicator.pill?.isConnected) {
      indicator.pill = document.createElement("span");
      indicator.pill.className = indicator.className;
      indicator.pill.setAttribute("aria-hidden", "true");
      host.append(indicator.pill);
    }
    const pill = indicator.pill;
    const hostBounds = host.getBoundingClientRect();
    const bounds = highlight.getBoundingClientRect();
    const next: Anchor = {
      element: highlight,
      x: bounds.left - hostBounds.left + host.scrollLeft - host.clientLeft,
      y: bounds.top - hostBounds.top + host.scrollTop - host.clientTop,
      width: bounds.width,
      height: bounds.height,
    };
    const previous = indicator.anchor;
    const changedSelection = previous && previous.element !== next.element;
    const moved = !previous ||
      Math.abs(previous.x - next.x) + Math.abs(previous.y - next.y) > 0.5;
    const resized = !previous ||
      Math.abs(previous.width - next.width) + Math.abs(previous.height - next.height) > 0.5;
    pill.hidden = !next.width || !next.height;
    if (!(moved || resized || changedSelection) || pill.hidden) return;
    indicator.anchor = next;
    if (!previous || changedSelection) {
      if (previous) resizeObserver.unobserve(previous.element);
      resizeObserver.observe(highlight);
    }

    const visual = getComputedStyle(pill);
    const fromTransform = visual.transform;
    const fromScale = visual.scale === "none" ? "1" : visual.scale;
    for (const animation of pill.getAnimations()) animation.cancel();
    const toTransform = `translate(${next.x}px, ${next.y}px)`;
    pill.style.transform = toTransform;
    pill.style.width = `${next.width}px`;
    pill.style.height = `${next.height}px`;
    if (!changedSelection || !moved || reduced.matches || fromTransform === "none") return;

    pill.animate([{ transform: fromTransform }, { transform: toTransform }], {
      duration: surfaceDuration,
      easing: travel,
    });
    const vertical = Math.abs(next.y - previous.y) > Math.abs(next.x - previous.x);
    pill.animate(
      [
        { scale: fromScale, easing: stretch },
        { scale: vertical ? "0.84 1.19" : "1.19 0.84", offset: 0.2, easing: settle },
        { scale: "1" },
      ],
      { duration: surfaceDuration },
    );
  };

  const schedulePill = () => {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      indicators.forEach(syncIndicator);
    });
  };
  const resizeObserver = new ResizeObserver(schedulePill);

  const capture = (event: Event) => {
    if (reduced.matches || !(event.target instanceof Element)) return;
    if (event instanceof PointerEvent && event.button !== 0) return;
    if (event instanceof KeyboardEvent && (event.repeat || !["Enter", " "].includes(event.key))) {
      return;
    }
    const control = event.target.closest<HTMLButtonElement>("button[data-attendance-sign]");
    if (!control || control.disabled || control.getAttribute("aria-disabled") === "true") return;
    const ids = control.dataset.attendanceSign === "batch"
      ? control.dataset.slotIds?.split(",")
      : [control.dataset.slotId];
    const rect = control.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const recordedAt = performance.now();
    const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, recordedAt };
    for (const [id, origin] of origins) {
      if (recordedAt - origin.recordedAt > 60_000) origins.delete(id);
    }
    for (const id of ids ?? []) if (id) origins.set(id, point);
  };

  const paint = (row: HTMLElement) => {
    const id = row.dataset.slotId;
    if (!id || !row.matches(rowSelector)) return;
    const point = origins.get(id);
    if (!point) return;
    origins.delete(id);
    if (reduced.matches || performance.now() - point.recordedAt > 60_000) return;
    const rect = row.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0, Math.min(rect.width, point.x - rect.left));
    const y = Math.max(0, Math.min(rect.height, point.y - rect.top));
    const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y)) + 1;
    const layer = document.createElement("span");
    layer.className = "material-attendance-fill";
    layer.setAttribute("aria-hidden", "true");
    row.setAttribute("data-attendance-revealing", "");
    row.append(layer);
    const animation = layer.animate(
      [{ clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(${radius}px at ${x}px ${y}px)` }],
      { duration: surfaceDuration, easing: EASING.EMPHASIZED, fill: "both" },
    );
    const clean = () => {
      layer.remove();
      row.removeAttribute("data-attendance-revealing");
    };
    animation.addEventListener("finish", clean, { once: true });
    animation.addEventListener("cancel", clean, { once: true });
  };

  const changes = new MutationObserver((records) => {
    schedulePill();
    if (!origins.size) return;
    for (const record of records) {
      if (record.attributeName === "data-signed" && record.oldValue === "false" && record.target instanceof HTMLElement) {
        paint(record.target);
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(rowSelector)) paint(node);
        node.querySelectorAll<HTMLElement>(rowSelector).forEach(paint);
      }
    }
  });
  changes.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ["aria-current", "data-current", "data-signed"],
  });

  const captureEvents = ["pointerdown", "keydown", "click"];
  for (const event of captureEvents) root.addEventListener(event, capture, true);
  window.addEventListener("resize", schedulePill);
  const stopEffects = () => {
    if (!reduced.matches) return;
    origins.clear();
    indicators.forEach(({ pill }) => pill?.getAnimations().forEach((animation) => animation.cancel()));
    root.querySelectorAll(".material-attendance-fill").forEach((layer) => {
      layer.getAnimations().forEach((animation) => animation.cancel());
    });
  };
  reduced.addEventListener("change", stopEffects);
  schedulePill();

  return () => {
    changes.disconnect();
    resizeObserver.disconnect();
    for (const event of captureEvents) root.removeEventListener(event, capture, true);
    window.removeEventListener("resize", schedulePill);
    reduced.removeEventListener("change", stopEffects);
    if (frame) cancelAnimationFrame(frame);
    indicators.forEach(({ pill }) => pill?.remove());
  };
}
