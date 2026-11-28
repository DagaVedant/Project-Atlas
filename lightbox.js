(() => {
  const links = Array.from(document.querySelectorAll(".plate-link"));
  const probe = document.createElement("dialog");
  if (!links.length || typeof probe.showModal !== "function") {
    return;
  }

  const reduceMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
  const DURATION = 420;

  const MAX_SCALE = 10; // relative to the fitted size
  const READABLE_SCALE = 3.5; // click / double tap target
  const STEP = 1.6; // buttons and + / - keys
  const ZOOM_MS = 220;
  const PAN_STEP = 80;
  const DRAG_SLOP_MOUSE = 4;
  const DRAG_SLOP_TOUCH = 8;
  const DOUBLE_MS = 320;
  const DOUBLE_DIST = 24;

  const dialog = document.createElement("dialog");
  dialog.className = "lightbox";
  dialog.setAttribute("aria-label", "Enlarged drawing");

  const plate = document.createElement("div");
  plate.className = "lightbox-plate";
  const image = document.createElement("img");
  image.className = "lightbox-img";
  image.draggable = false;
  plate.appendChild(image);

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "lightbox-close";
  closeButton.setAttribute("aria-label", "Close");
  closeButton.textContent = "\u00d7";

  const controls = document.createElement("div");
  controls.className = "lightbox-controls";
  const makeControl = (label, paths) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "lightbox-ctl";
    button.setAttribute("aria-label", label);
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`;
    return button;
  };
  const zoomOutButton = makeControl("Zoom out", '<path d="M5 12h14"/>');
  const fitButton = makeControl("Fit to screen", '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>');
  const zoomInButton = makeControl("Zoom in", '<path d="M5 12h14M12 5v14"/>');
  controls.append(zoomOutButton, fitButton, zoomInButton);

  // close stays first in tree order so it keeps the initial focus
  dialog.append(plate, closeButton, controls);
  document.body.appendChild(dialog);

  let opener = null;
  let openScrollY = 0;
  let closing = false;

  // ---------- view state ----------
  // The plate is positioned absolutely; its size and left/top are set in layout px so the
  // browser re-rasterizes the vector art at every zoom level (no transform / will-change).
  const view = {
    ar: 4 / 3,
    pad: 16,
    margin: 24,
    vw: 0,
    vh: 0,
    top: 0, // room reserved above the plate for the buttons
    fitW: 0, // image content width at scale 1
    scale: 1,
    x: 0, // plate top-left within the dialog
    y: 0,
  };
  let tween = 0;
  let tweenGoal = null;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const imageWidth = (scale = view.scale) => view.fitW * scale;
  const imageHeight = (scale = view.scale) => imageWidth(scale) / view.ar;

  const measure = () => {
    const dialogStyle = getComputedStyle(dialog);
    const plateStyle = getComputedStyle(plate);
    view.margin = parseFloat(dialogStyle.paddingLeft) || 0;
    view.pad = parseFloat(plateStyle.paddingLeft) || 0;
    view.vw = dialog.clientWidth;
    view.vh = dialog.clientHeight;
    const availW = Math.max(1, view.vw - 2 * view.margin - 2 * view.pad);
    const dialogTop = dialog.getBoundingClientRect().top;
    const barBottom = Math.max(
      closeButton.getBoundingClientRect().bottom,
      controls.getBoundingClientRect().bottom
    );
    view.top = Math.max(0, barBottom - dialogTop + 8);
    const availH = Math.max(1, view.vh - view.top - view.margin - 2 * view.pad);
    view.fitW = Math.max(1, Math.min(availW, availH * view.ar));
  };

  const clampPosition = () => {
    const plateW = imageWidth() + 2 * view.pad;
    const plateH = imageHeight() + 2 * view.pad;
    view.x = plateW <= view.vw ? (view.vw - plateW) / 2 : clamp(view.x, view.vw - plateW, 0);
    const room = view.vh - view.top;
    if (plateH <= room) {
      view.y = view.top + (room - plateH) / 2;
    } else if (plateH <= view.vh) {
      view.y = view.vh - plateH;
    } else {
      view.y = clamp(view.y, view.vh - plateH, 0);
    }
  };

  const updateControls = () => {
    const atMin = view.scale <= 1.0001;
    const atMax = view.scale >= MAX_SCALE - 0.0001;
    const buttons = [
      [zoomOutButton, atMin],
      [fitButton, atMin],
      [zoomInButton, atMax],
    ];
    const focused = buttons.find(([button]) => button === document.activeElement);
    buttons.forEach(([button, off]) => {
      button.disabled = off;
    });
    // a disabled button cannot keep focus; hand it to the close button
    if (focused && focused[1] && dialog.open) {
      closeButton.focus({ preventScroll: true });
    }
    dialog.classList.toggle("is-zoomed", !atMin);
  };

  const render = () => {
    clampPosition();
    const plateW = imageWidth() + 2 * view.pad;
    const plateH = imageHeight() + 2 * view.pad;
    plate.style.width = `${plateW}px`;
    plate.style.height = `${plateH}px`;
    plate.style.left = `${view.x}px`;
    plate.style.top = `${view.y}px`;
    updateControls();
  };

  // image-relative anchor (0..1) of a viewport point
  const anchorAt = (sx, sy) => ({
    u: (sx - view.x - view.pad) / imageWidth(),
    v: (sy - view.y - view.pad) / imageHeight(),
  });

  // set scale so that the anchored image point sits under (sx, sy)
  const setView = (scale, anchor, sx, sy) => {
    view.scale = clamp(scale, 1, MAX_SCALE);
    view.x = sx - view.pad - anchor.u * imageWidth();
    view.y = sy - view.pad - anchor.v * imageHeight();
    render();
  };

  const stopTween = () => {
    if (tween) {
      cancelAnimationFrame(tween);
      tween = 0;
    }
    tweenGoal = null;
  };

  const zoomTo = (target, sx, sy, animate) => {
    stopTween();
    const goal = clamp(target, 1, MAX_SCALE);
    const anchor = anchorAt(sx, sy);
    const from = view.scale;
    if (!animate || reduceMotionQuery.matches || Math.abs(goal - from) < 0.001) {
      setView(goal, anchor, sx, sy);
      return;
    }
    tweenGoal = goal;
    const start = performance.now();
    const frame = (now) => {
      const t = clamp((now - start) / ZOOM_MS, 0, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      setView(from * Math.pow(goal / from, eased), anchor, sx, sy);
      if (t < 1) {
        tween = requestAnimationFrame(frame);
      } else {
        tween = 0;
        tweenGoal = null;
      }
    };
    tween = requestAnimationFrame(frame);
  };

  const centerPoint = () => ({ x: view.vw / 2, y: view.vh / 2 });

  const zoomBy = (factor, point, animate) => {
    const base = tweenGoal !== null ? tweenGoal : view.scale;
    const p = point || centerPoint();
    zoomTo(base * factor, p.x, p.y, animate);
  };

  const fitView = (animate) => {
    const p = centerPoint();
    zoomTo(1, p.x, p.y, animate);
  };

  const toggleAt = (sx, sy) => {
    const current = tweenGoal !== null ? tweenGoal : view.scale;
    if (current > 1.05) {
      zoomTo(1, sx, sy, true);
    } else {
      zoomTo(READABLE_SCALE, sx, sy, true);
    }
  };

  const panBy = (dx, dy) => {
    stopTween();
    view.x += dx;
    view.y += dy;
    render();
  };

  const resetView = () => {
    stopTween();
    view.scale = 1;
    measure();
    render();
  };

  // ---------- open / close ----------
  const canAnimate = () => !reduceMotionQuery.matches && typeof plate.animate === "function";

  // Grow from / shrink to the thumbnail's plate (transform and opacity only).
  const flip = (from, forward) => {
    const to = plate.getBoundingClientRect();
    if (!to.width || !to.height || !from.width || !from.height) {
      return Promise.resolve();
    }
    const small =
      `translate(${from.left - to.left}px, ${from.top - to.top}px) ` +
      `scale(${from.width / to.width}, ${from.height / to.height})`;
    plate.style.transformOrigin = "0 0";
    const frames = forward
      ? [{ transform: small }, { transform: "none" }]
      : [{ transform: "none" }, { transform: small }];
    const move = plate.animate(frames, { duration: DURATION, easing: EASE, fill: "both" });
    const fade = dialog.animate(
      forward ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }],
      { duration: DURATION, easing: EASE, fill: "both" }
    );
    return Promise.all([move.finished, fade.finished]).catch(() => {});
  };

  const clearAnimations = () => {
    plate.getAnimations().forEach((animation) => animation.cancel());
    dialog.getAnimations().forEach((animation) => animation.cancel());
    plate.style.transformOrigin = "";
  };

  const resetPointers = () => {
    pointers.clear();
    gesture = null;
    dialog.classList.remove("is-dragging");
  };

  const finishClose = () => {
    clearAnimations();
    if (dialog.open) {
      dialog.close();
    }
    closing = false;
    resetPointers();
    resetView();
    if (opener) {
      opener.focus({ preventScroll: true });
    }
    // the page must be exactly where it was
    if (window.scrollY !== openScrollY) {
      window.scrollTo({ top: openScrollY, behavior: "instant" });
    }
    opener = null;
  };

  const closeBox = () => {
    if (closing || !dialog.open) {
      return;
    }
    closing = true;
    resetPointers();
    // back to the fitted plate so it can shrink onto the thumbnail
    resetView();
    if (canAnimate() && opener) {
      flip(opener.getBoundingClientRect(), false).then(finishClose);
    } else {
      finishClose();
    }
  };

  const openBox = (link) => {
    const thumb = link.querySelector("img");
    if (!thumb) {
      return;
    }
    const width = Number(thumb.getAttribute("width")) || thumb.naturalWidth || 4;
    const height = Number(thumb.getAttribute("height")) || thumb.naturalHeight || 3;

    opener = link;
    openScrollY = window.scrollY;
    closing = false;

    image.src = thumb.currentSrc || thumb.src;
    image.alt = thumb.alt;
    image.setAttribute("width", String(width));
    image.setAttribute("height", String(height));
    view.ar = width / height;

    const from = link.getBoundingClientRect();
    dialog.showModal();
    resetPointers();
    resetView();
    if (canAnimate()) {
      // once open, drop the fill-forwards animations so the vector art is painted crisp at rest
      flip(from, true).then(() => {
        if (!closing && dialog.open) {
          clearAnimations();
        }
      });
    }
  };

  links.forEach((link) => {
    link.addEventListener("click", (event) => {
      // keep the plain link (new tab) for modified clicks
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      openBox(link);
    });
  });

  closeButton.addEventListener("click", closeBox);
  zoomOutButton.addEventListener("click", () => zoomBy(1 / STEP, null, true));
  zoomInButton.addEventListener("click", () => zoomBy(STEP, null, true));
  fitButton.addEventListener("click", () => fitView(true));

  // ---------- pointer: drag, pinch, click / double tap ----------
  const pointers = new Map();
  let gesture = null; // { type: "pan" | "pinch", ... }
  let downOnBackdrop = false;
  let dragged = false; // a drag or pinch happened since the last pointerdown
  let lastTap = null; // { time, x, y }

  const isControl = (target) => target instanceof Element && target.closest(".lightbox-close, .lightbox-controls");

  const beginPan = () => {
    const [pointer] = pointers.values();
    gesture = { type: "pan", startX: pointer.x, startY: pointer.y, originX: view.x, originY: view.y, active: false };
  };

  const beginPinch = () => {
    stopTween();
    const [a, b] = Array.from(pointers.values());
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    gesture = {
      type: "pinch",
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      scale: view.scale,
      anchor: anchorAt(mx, my),
    };
    dragged = true;
  };

  dialog.addEventListener("pointerdown", (event) => {
    if (closing || isControl(event.target)) {
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    // a plain press must not cancel a running zoom tween; it stops once a drag or pinch starts
    if (pointers.size === 0) {
      dragged = false;
      downOnBackdrop = event.target === dialog;
    }
    pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      type: event.pointerType,
      onPlate: plate.contains(event.target),
    });
    try {
      dialog.setPointerCapture(event.pointerId);
    } catch (error) {
      // pointer may already be gone
    }
    if (pointers.size === 1) {
      beginPan();
    } else if (pointers.size === 2) {
      beginPinch();
      dialog.classList.add("is-dragging");
    }
  });

  dialog.addEventListener("pointermove", (event) => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer || !gesture) {
      return;
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;

    if (gesture.type === "pinch") {
      const [a, b] = Array.from(pointers.values());
      const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      setView(gesture.scale * (distance / gesture.distance), gesture.anchor, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }

    const dx = pointer.x - gesture.startX;
    const dy = pointer.y - gesture.startY;
    if (!gesture.active) {
      const slop = pointer.type === "mouse" ? DRAG_SLOP_MOUSE : DRAG_SLOP_TOUCH;
      if (Math.hypot(dx, dy) < slop) {
        return;
      }
      gesture.active = true;
      dragged = true;
      dialog.classList.add("is-dragging");
      if (tween) {
        // rebase the drag on the view as it is now that the tween has stopped
        stopTween();
        gesture.startX = pointer.x;
        gesture.startY = pointer.y;
        gesture.originX = view.x;
        gesture.originY = view.y;
        return;
      }
    }
    view.x = gesture.originX + dx;
    view.y = gesture.originY + dy;
    render();
  });

  const endPointer = (event, cancelled) => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) {
      return;
    }
    const wasSingle = pointers.size === 1;
    pointers.delete(event.pointerId);
    try {
      dialog.releasePointerCapture(event.pointerId);
    } catch (error) {
      // already released
    }

    if (pointers.size === 1) {
      // pinch -> pan: continue with the remaining finger without a jump
      beginPan();
      gesture.active = true;
      return;
    }
    if (pointers.size > 1) {
      beginPinch();
      return;
    }

    const wasDrag = gesture && (gesture.type === "pinch" || gesture.active);
    gesture = null;
    dialog.classList.remove("is-dragging");
    if (cancelled || !wasSingle || wasDrag || dragged || !pointer.onPlate) {
      return;
    }

    const x = event.clientX;
    const y = event.clientY;
    const now = performance.now();
    const isSecond =
      lastTap && now - lastTap.time < DOUBLE_MS && Math.hypot(x - lastTap.x, y - lastTap.y) < DOUBLE_DIST;

    if (pointer.type === "mouse" || pointer.type === "pen") {
      // single click toggles; the second click of a double click does not toggle back
      if (isSecond) {
        lastTap = null;
        return;
      }
      lastTap = { time: now, x, y };
      toggleAt(x, y);
    } else if (isSecond) {
      lastTap = null;
      toggleAt(x, y);
    } else {
      lastTap = { time: now, x, y };
    }
  };

  dialog.addEventListener("pointerup", (event) => endPointer(event, false));
  dialog.addEventListener("pointercancel", (event) => endPointer(event, true));
  dialog.addEventListener("lostpointercapture", (event) => {
    if (pointers.has(event.pointerId)) {
      endPointer(event, true);
    }
  });

  // backdrop click closes, but never at the end of a drag
  dialog.addEventListener("click", (event) => {
    const wasBackdrop = downOnBackdrop;
    const wasDrag = dragged;
    downOnBackdrop = false;
    dragged = false;
    if (event.target === dialog && wasBackdrop && !wasDrag) {
      closeBox();
    }
  });

  dialog.addEventListener("dblclick", (event) => event.preventDefault());
  dialog.addEventListener("dragstart", (event) => event.preventDefault());

  // Escape
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeBox();
  });

  // ---------- wheel / pinch (ctrl+wheel) ----------
  dialog.addEventListener(
    "wheel",
    (event) => {
      // the page behind must not scroll or zoom
      event.preventDefault();
      if (closing || !event.deltaY) {
        return;
      }
      let delta = event.deltaY;
      if (event.deltaMode === 1) {
        delta *= 16;
      } else if (event.deltaMode === 2) {
        delta *= view.vh;
      }
      delta = clamp(delta, -240, 240);
      const factor = Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002));
      stopTween();
      const anchor = anchorAt(event.clientX, event.clientY);
      setView(view.scale * factor, anchor, event.clientX, event.clientY);
    },
    { passive: false }
  );

  // Safari pinch gestures must not zoom the page
  ["gesturestart", "gesturechange", "gestureend"].forEach((name) => {
    dialog.addEventListener(name, (event) => event.preventDefault());
  });
  dialog.addEventListener("touchmove", (event) => event.preventDefault(), { passive: false });

  // ---------- keyboard ----------
  dialog.addEventListener("keydown", (event) => {
    if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      switch (event.key) {
        case "+":
        case "=":
          event.preventDefault();
          zoomBy(STEP, null, true);
          return;
        case "-":
        case "_":
          event.preventDefault();
          zoomBy(1 / STEP, null, true);
          return;
        case "0":
          event.preventDefault();
          fitView(true);
          return;
        case "ArrowLeft":
          event.preventDefault();
          panBy(PAN_STEP, 0);
          return;
        case "ArrowRight":
          event.preventDefault();
          panBy(-PAN_STEP, 0);
          return;
        case "ArrowUp":
          event.preventDefault();
          panBy(0, PAN_STEP);
          return;
        case "ArrowDown":
          event.preventDefault();
          panBy(0, -PAN_STEP);
          return;
        default:
      }
    }
    const keys = ["PageUp", "PageDown", "Home", "End"];
    if (keys.includes(event.key) || (event.key === " " && !(event.target instanceof HTMLButtonElement))) {
      event.preventDefault();
    }
  });

  // ---------- resize ----------
  window.addEventListener("resize", () => {
    if (!dialog.open) {
      return;
    }
    stopTween();
    const anchor = anchorAt(view.vw / 2, view.vh / 2);
    const scale = view.scale;
    measure();
    setView(scale, anchor, view.vw / 2, view.vh / 2);
  });
})();
