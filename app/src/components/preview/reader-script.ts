import { readerTools } from "./reader-tools";
import { MAX_DEPTH, MAX_SCROLLERS, MIN_ZOOM, MAX_ZOOM, type Reading } from "./reading-state";

// Runs inside the sandbox alongside the link observer, including for pages
// whose own scripts are disabled. Never inspect all nodes in a large report.
export function readerScript(initial?: Reading) {
  return String.raw`
  addEventListener("DOMContentLoaded", () => {
    const saved = ${JSON.stringify(initial ?? null).replace(/</g, "\\u003c")};
    const root = document.documentElement;
    const original = { width: root.style.width, zoom: root.style.zoom };
    let factor = 1, zoom = saved?.zoom ?? 1;
    let interacted = false;
    let pending = 0;
    const nested = new Map();

    function remember(element) {
      const previous = nested.get(element);
      nested.delete(element);
      if (!element.scrollLeft && !element.scrollTop) return;
      if (previous) {
        nested.set(element, [previous[0], element.scrollLeft, element.scrollTop]);
        return;
      }
      const path = [];
      for (let node = element; node !== root; node = node.parentElement) {
        if (!node.parentElement || path.length >= ${MAX_DEPTH}) return;
        path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
      }
      nested.set(element, [path, element.scrollLeft, element.scrollTop]);
      if (nested.size > ${MAX_SCROLLERS}) nested.delete(nested.keys().next().value);
    }

    function publish() {
      if (pending) return;
      pending = setTimeout(() => {
        pending = 0;
        const w = Math.max(innerWidth, root.scrollWidth, 1);
        const h = Math.max(innerHeight, root.scrollHeight, 1);
        if (w > innerWidth || factor > 1) outline(w, h);
        send("reading", JSON.stringify({ x: scrollX, y: scrollY, zoom, nested: [...nested.values()] }));
        send("viewport", JSON.stringify([factor,scrollX / w,scrollY / h,innerWidth / w,innerHeight / h]));
      }, 65);
    }
    addEventListener("scroll", e => {
      if (e.target instanceof Element) remember(e.target);
      publish();
    }, true);

    // Keep the layout viewport unchanged while zooming so wrapping and
    // breakpoints are stable. Measure fit at natural size, never recursively.
    const clamp = z => Math.min(${MAX_ZOOM}, Math.max(${MIN_ZOOM}, z));
    function size(value) {
      zoom = value === "fit" ? value : clamp(value);
      if (zoom === "fit") {
        Object.assign(root.style, original);
        factor = Math.min(1, innerWidth / Math.max(innerWidth, root.scrollWidth, 1));
      } else factor = zoom;
      if (factor === 1) Object.assign(root.style, original);
      else {
        root.style.width = original.width || innerWidth + "px";
        root.style.zoom = String(factor);
      }
    }
    function magnify(value, x = 0, y = 0) {
      interacted = true;
      const px = (scrollX + x) / factor, py = (scrollY + y) / factor;
      size(value);
      // Some WebViews keep the physical offset when CSS zoom changes.
      // Keep the same logical column visible in nested tables and code.
      for (const [node, [, left, top]] of nested) {
        node.scrollTo({ left, top, behavior: "instant" });
      }
      scrollTo({ left: px * factor - x, top: py * factor - y, behavior: "instant" });
      publish();
    }
    controls.port1.onmessage = e => {
      if (e.data?.type !== "solo-zoom") return;
      if (e.data.action && typeof e.data.action === "object") return command(e.data.action);
      switch (e.data.action) {
        case "fit": magnify("fit"); break;
        case "actual": magnify(1); break;
        case "in": magnify(factor + .25); break;
        case "out": if (factor > ${MIN_ZOOM}) magnify(factor - .25); break;
      }
    };
    addEventListener("resize", () => {
      if (factor !== 1 || zoom === "fit") magnify(zoom);
      else publish();
    });

    function restore() {
      if (interacted || !saved) return;
      size(saved.zoom);
      for (const [path, left, top] of saved.nested) {
        const node = path.reduce((el, index) => el?.children[index], root);
        if (!node) continue;
        node.scrollTo({ left, top, behavior: "instant" });
        remember(node);
      }
      scrollTo({ left: saved.x, top: saved.y, behavior: "instant" });
      publish();
    }
    restore();
    addEventListener("load", restore, { once: true });
    addEventListener("wheel", () => { interacted = true; }, { passive: true });
    addEventListener("pointerdown", () => { interacted = true; }, true);

    const interactive = target => target.closest?.("a,button,input,select,textarea,video,[contenteditable],[role=button]");
    const distance = (a,b) => Math.hypot(a.clientX-b.clientX, a.clientY-b.clientY);
    const toggle = p => magnify(factor > 1 ? 1 : 2, p.clientX, p.clientY);
    let pinch, down, lastTap, lastTouch = -Infinity;
    addEventListener("touchstart", e => {
      interacted = true;
      const [a,b] = e.touches;
      down = !b && !interactive(e.target) ? { point: a, time: performance.now() } : null;
      if (b) {
        lastTap = null;
        pinch = { distance: Math.max(1, distance(a,b)), factor };
      }
    }, { passive: true, capture: true });
    addEventListener("touchmove", e => {
      const [a,b] = e.touches;
      if (down && distance(a, down.point) > 10) down = null;
      if (!pinch || !b) return;
      e.preventDefault();
      const next = pinch.factor * distance(a,b) / pinch.distance;
      if (next < ${MIN_ZOOM} && pinch.factor < ${MIN_ZOOM}) return;
      magnify(next,
        (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    }, { passive: false, capture: true });
    addEventListener("touchcancel", () => { pinch = down = lastTap = null; }, true);
    addEventListener("touchend", e => {
      const now = performance.now();
      lastTouch = now;
      pinch = null;
      if (down && now - down.time < 260 && lastTap && now - lastTap.time < 320 &&
          distance(down.point, lastTap.point) < 28) {
        e.preventDefault();
        toggle(down.point);
        lastTap = null;
      } else lastTap = down;
      down = null;
    }, { passive: false, capture: true });
    addEventListener("dblclick", e => {
      if (performance.now() - lastTouch > 500 && !interactive(e.target)) toggle(e);
    });
  ${readerTools}
  }, { once: true });
  `;
}
