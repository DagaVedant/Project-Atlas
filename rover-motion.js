/* Hero rover motion: drive-in, idle drive-over-terrain, pointer tilt, contact shadow, ground.

   Layers (all transform / opacity only, plus two canvases):
     .hero-rover-wrap   scroll hand-off to the chassis drawing (owned by horizontal-scroll.js)
       .rover-ground    canvas: ground streaming past, tyre tracks, dust (stays put during the drive-in)
       .rover-drive     one-time drive-in; the contact shadow lives here so it travels with the rover
         .rover-shadow
         .rover-motion  settle, idle and pointer motion; faded to zero by the hand-off
           img

   horizontal-scroll.js reports the hero -> chassis progress through AtlasRover.setHandoff(0..1). */
(() => {
  const root = document.documentElement;
  const reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const smooth = (t) => t * t * (3 - 2 * t);

  const HANDOFF_EPSILON = 0.005;

  let fade = 1; // 1 = full idle/pointer motion, 0 = fully handed off
  let wake = () => {};

  window.AtlasRover = {
    // progress: 0..1 along the hero -> chassis hand-off
    setHandoff(progress) {
      // negligible progress (floating point offset from the pin start) counts as zero
      const p = progress < HANDOFF_EPSILON ? 0 : progress;
      fade = p === 0 ? 1 : 1 - smooth(clamp(p / 0.12, 0, 1));
      wake();
    },
    reset() {
      fade = 1;
      wake();
    },
  };

  const hero = document.querySelector(".hero-panel");
  const wrap = document.querySelector(".hero-rover-wrap");
  const drive = wrap && wrap.querySelector(".rover-drive");
  const shadow = wrap && wrap.querySelector(".rover-shadow");
  const motion = wrap && wrap.querySelector(".rover-motion");
  const img = motion && motion.querySelector("img");
  if (!hero || !wrap || !drive || !shadow || !motion || !img) {
    root.classList.remove("rover-pre");
    return;
  }

  /* ---------- Rolling wheels ----------
     A canvas covers the picture exactly (image coordinates, DPR aware). Each wheel is a cylinder:
     P(phi, t) = face ellipse point at phi, shifted by t * d towards the inner face. The visible
     tread band is redrawn inside its measured polygon (shaded surface plus zigzag lugs at
     phi_k + spin); the spoked face of rear_middle is redrawn rotating in its own plane. */

  const IMG_W = 719;
  const IMG_H = 559;
  const DEG = Math.PI / 180;
  const TAU = Math.PI * 2;

  const LUGS = 16; // lugs around the tyre
  const LUG_WIDTH = 9.5; // degrees of arc (top surface)
  const LUG_TOP = 1.15; // radius of the lug tops, in face-ellipse units
  const LUG_BASE = 1.06; // radius of the tread floor
  const ZIG_T = [0, 0.16, 0.4, 0.64, 0.88, 1];
  const ZIG_OFFSET = [-2, 4, -4, 4, -4, 2]; // degrees
  const SPOKES = 6;
  const FACE_INNER = 0.2;
  const FACE_OUTER = 0.88;
  const OUTLINE = 34;
  // luminance of the tread floor against position round the wheel (degrees; 0 faces the viewer)
  const FLOOR_SHADE = [
    [-90, 110], [-60, 112], [-40, 125], [-20, 122], [0, 106], [20, 91], [40, 79], [60, 67], [90, 52],
  ];

  const WHEEL_DEFS = [
    { tread: [[73, 308], [50, 322], [37, 350], [33, 387], [38, 417], [53, 433], [80, 441], [100, 435], [85, 425], [80, 403], [83, 373], [93, 347], [102, 335], [110, 320], [87, 308]], face: [110, 381, 26, 57, 16], d: [-50, -3], gain: 0.72 },
    { tread: [[377, 395], [363, 398], [345, 420], [335, 447], [332, 477], [340, 503], [360, 522], [387, 527], [397, 520], [387, 513], [382, 490], [383, 467], [392, 440], [405, 418], [417, 410], [397, 398]], face: [409, 465, 24, 57, 17], d: [-50, -5], gain: 1 },
    { tread: [[518, 333], [495, 338], [480, 363], [472, 393], [473, 420], [482, 440], [505, 458], [535, 462], [543, 457], [532, 443], [530, 420], [533, 393], [543, 368], [558, 352], [570, 347], [545, 337]], face: [558, 403, 24, 56, 18], d: [-56, -4], gain: 1, spokes: true },
    { tread: [[618, 238], [602, 243], [578, 252], [563, 275], [558, 305], [563, 332], [578, 355], [602, 370], [622, 370], [610, 355], [608, 325], [615, 295], [628, 272], [645, 260], [660, 258], [642, 245]], face: [638, 312, 26, 57, 18], d: [-52, -3], gain: 1.05 },
    // fifth wheel (back left, mostly hidden): the face centre is fitted so the crescent covers the visible tread
    { tread: [[146, 318], [125, 290], [131, 260], [165, 233], [179, 240], [179, 310], [182, 355], [165, 359], [150, 353]], face: [203, 299, 26, 57, 16], d: [-50, -3], gain: 1.15 },
  ];

  const wheels = WHEEL_DEFS.map((def) => {
    const [cx, cy, a, b, tilt] = def.face;
    const th = tilt * DEG;
    // u: towards the visible tread (cos phi > 0), v: along the major axis (top leans right)
    const wheel = {
      cx, cy, a, b,
      ux: -Math.cos(th), uy: -Math.sin(th), vx: -Math.sin(th), vy: Math.cos(th),
      dx: def.d[0], dy: def.d[1], gain: def.gain, tread: def.tread, spokes: !!def.spokes,
    };
    wheel.treadLayer = makeLayer(bounds(def.tread, 4));
    if (wheel.spokes) {
      const ex = Math.hypot(a * wheel.ux, b * wheel.vx);
      const ey = Math.hypot(a * wheel.uy, b * wheel.vy);
      wheel.faceLayer = makeLayer({ x0: cx - ex - 4, y0: cy - ey - 4, x1: cx + ex + 4, y1: cy + ey + 4 });
    }
    return wheel;
  });

  function bounds(points, pad) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    points.forEach(([x, y]) => {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    });
    return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
  }

  function makeLayer(box) {
    const canvas = document.createElement("canvas");
    return { box, canvas, ctx: canvas.getContext("2d"), ox: 0, oy: 0 };
  }

  const overlay = document.createElement("canvas");
  overlay.className = "rover-wheels";
  overlay.setAttribute("aria-hidden", "true");
  const octx = overlay.getContext("2d");
  let sx = 1;
  let sy = 1;
  let overlayReady = false;
  let overlayOpacity = -1;
  let spin = 0; // radians, wheel roll
  let paintedSpin = NaN;
  let paintedFade = NaN;

  const grey = (value) => {
    const v = Math.max(0, Math.min(255, Math.round(value)));
    return `rgb(${v},${v},${v})`;
  };

  const floorShade = (phiDeg, gain, t) => {
    const p = clamp(phiDeg, -90, 90);
    let v = FLOOR_SHADE[FLOOR_SHADE.length - 1][1];
    for (let i = 0; i < FLOOR_SHADE.length - 1; i++) {
      const [p0, v0] = FLOOR_SHADE[i];
      const [p1, v1] = FLOOR_SHADE[i + 1];
      if (p <= p1) {
        v = v0 + ((v1 - v0) * (p - p0)) / (p1 - p0);
        break;
      }
    }
    return v * gain * (1 - 0.12 * t);
  };

  // point on the wheel cylinder, written into out[o], out[o + 1]
  const wheelPoint = (w, phi, t, rho, out, o) => {
    const ca = Math.cos(phi) * w.a * rho;
    const sa = Math.sin(phi) * w.b * rho;
    out[o] = w.cx + ca * w.ux + sa * w.vx + t * w.dx;
    out[o + 1] = w.cy + ca * w.uy + sa * w.vy + t * w.dy;
  };

  /* ---------- Ground: travel direction and tread speed, taken from the wheel geometry ----------
     The rows of wheel centres on each side give the rover's long axis. For travel along that axis
     the tyre touches the ground where the projected rim tangent is parallel to it, and with a
     positive spin the tread there moves against the travel. Which way is forward is decided by
     the contact point having to lie below the wheel centre. The tread speed at the contact point
     (image px per radian of spin) is the speed the ground must stream past at, so the wheels, the
     ground and the heading of the drive-in agree. */

  const SIDES = [[1, 2, 3], [0, 4]]; // wheel indices per side
  const REAR_WHEELS = [3, 4]; // rearmost wheel on each side (dust is kicked up behind these)

  const ground = (() => {
    let ax = 0;
    let ay = 0;
    SIDES.forEach((side) => {
      let lo = wheels[side[0]];
      let hi = lo;
      side.forEach((i) => {
        if (wheels[i].cx < lo.cx) {
          lo = wheels[i];
        }
        if (wheels[i].cx > hi.cx) {
          hi = wheels[i];
        }
      });
      ax += hi.cx - lo.cx;
      ay += hi.cy - lo.cy;
    });
    const len = Math.hypot(ax, ay) || 1;
    ax /= len;
    ay /= len;

    const contactFor = (w, dx, dy) => {
      const pux = w.a * w.ux;
      const puy = w.a * w.uy;
      const qvx = w.b * w.vx;
      const qvy = w.b * w.vy;
      // rim tangent T(phi) = -sin(phi) P + cos(phi) Q is parallel to (dx, dy) at tan(phi) = (Q x d) / (P x d)
      let phi = Math.atan2(qvx * dy - qvy * dx, pux * dy - puy * dx);
      let s = Math.sin(phi);
      let c = Math.cos(phi);
      let tx = -s * pux + c * qvx;
      let ty = -s * puy + c * qvy;
      if (tx * dx + ty * dy > 0) {
        phi += Math.PI;
        tx = -tx;
        ty = -ty;
      }
      const pt = [0, 0];
      wheelPoint(w, phi, 0.5, LUG_TOP, pt, 0);
      return { x: pt[0], y: pt[1], speed: LUG_TOP * Math.hypot(tx, ty) };
    };

    const solve = (dx, dy) => {
      const contacts = wheels.map((w) => contactFor(w, dx, dy));
      const below = contacts.reduce((sum, p, i) => sum + (p.y - wheels[i].cy), 0);
      return { dx, dy, contacts, below };
    };
    const fwd = solve(-ax, -ay);
    const bwd = solve(ax, ay);
    const pick = fwd.below >= bwd.below ? fwd : bwd;

    // lateral ground axis: the wheel axles' side-to-side direction in the ground plane
    let lx = 0;
    let ly = 0;
    wheels.forEach((w) => {
      lx += w.ux;
      ly += w.uy;
    });
    const ll = Math.hypot(lx, ly) || 1;
    lx /= ll;
    ly /= ll;
    let cosA = pick.dx * lx + pick.dy * ly;
    if (cosA < 0) {
      lx = -lx;
      ly = -ly;
      cosA = -cosA;
    }
    // a circle on the ground seen in this view: equal conjugate diameters along travel and lateral
    const bx = pick.dx + lx;
    const by = pick.dy + ly;

    return {
      tx: pick.dx,
      ty: pick.dy,
      lx,
      ly,
      contacts: pick.contacts,
      speed: pick.contacts.reduce((sum, p) => sum + p.speed, 0) / pick.contacts.length, // image px per radian
      cx: pick.contacts.reduce((sum, p) => sum + p.x, 0) / pick.contacts.length,
      cy: pick.contacts.reduce((sum, p) => sum + p.y, 0) / pick.contacts.length,
      ellipseRot: Math.atan2(by, bx),
      ellipseRatio: Math.sqrt((1 - cosA) / (1 + cosA)),
    };
  })();

  const tracePoints = (ctx, pts) => {
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) {
      ctx.lineTo(pts[i], pts[i + 1]);
    }
    ctx.closePath();
  };

  const drawTread = (ctx, w, spinRad) => {
    const gain = w.gain;

    // tread floor: strips of constant shade round the wheel
    ctx.fillStyle = grey(56 * gain);
    ctx.beginPath();
    w.tread.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fill();

    const strips = 45;
    const quad = new Array(8);
    for (let i = 0; i < strips; i++) {
      const p0 = (-90 + (180 * i) / strips) * DEG;
      const p1 = (-90 + (180 * (i + 1)) / strips) * DEG;
      wheelPoint(w, p0, -0.04, LUG_BASE, quad, 0);
      wheelPoint(w, p1, -0.04, LUG_BASE, quad, 2);
      wheelPoint(w, p1, 1.04, LUG_BASE, quad, 4);
      wheelPoint(w, p0, 1.04, LUG_BASE, quad, 6);
      ctx.fillStyle = grey(floorShade(-90 + (180 * (i + 0.5)) / strips, gain, 0.3));
      ctx.beginPath();
      tracePoints(ctx, quad);
      ctx.fill();
    }

    // lugs travel round the wheel; far edges first
    const spinDeg = spinRad / DEG;
    const centres = [];
    for (let k = 0; k < LUGS; k++) {
      const c = ((((k * 360) / LUGS + spinDeg + 180) % 360) + 360) % 360 - 180;
      if (c >= -100 && c <= 100) {
        centres.push(c);
      }
    }
    centres.sort((p, q) => Math.abs(q) - Math.abs(p));

    const n = ZIG_T.length;
    const count = n * 2;
    const phis = new Array(count);
    const ts = new Array(count);
    const top = new Array(count * 2);
    const base = new Array(count * 2);
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.8;

    centres.forEach((c) => {
      for (let i = 0; i < n; i++) {
        phis[i] = clamp(c + ZIG_OFFSET[i] - LUG_WIDTH / 2, -90, 90);
        ts[i] = ZIG_T[i];
        phis[count - 1 - i] = clamp(c + ZIG_OFFSET[i] + LUG_WIDTH / 2, -90, 90);
        ts[count - 1 - i] = ZIG_T[i];
      }
      for (let i = 0; i < count; i++) {
        wheelPoint(w, phis[i] * DEG, ts[i], LUG_TOP, top, i * 2);
        wheelPoint(w, phis[i] * DEG, ts[i], LUG_BASE, base, i * 2);
      }
      const v = floorShade(c, gain, 0.3);

      // walls between the lug top and the tread floor
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        let lit = 0.5;
        const dt = ts[j] - ts[i];
        if (Math.abs(dt) > 1e-6) {
          const slope = ((phis[j] - phis[i]) / dt) * (i < n - 1 ? 1 : -1);
          lit = slope > 0 ? 1 : 0;
        }
        ctx.fillStyle = grey(v * (0.55 + 0.75 * lit));
        ctx.beginPath();
        ctx.moveTo(top[i * 2], top[i * 2 + 1]);
        ctx.lineTo(top[j * 2], top[j * 2 + 1]);
        ctx.lineTo(base[j * 2], base[j * 2 + 1]);
        ctx.lineTo(base[i * 2], base[i * 2 + 1]);
        ctx.closePath();
        ctx.fill();
      }

      ctx.fillStyle = grey(Math.min(235, v * 1.45 + 6));
      ctx.strokeStyle = grey(OUTLINE);
      ctx.beginPath();
      tracePoints(ctx, top);
      ctx.fill();
      ctx.stroke();
    });
  };

  const drawFace = (ctx, w, spinRad) => {
    const pt = new Array(2);
    const facePoint = (theta, rho) => {
      wheelPoint(w, theta, 0, rho, pt, 0);
      return pt;
    };
    const lightLuma = (angle) => 118 + 55 * Math.cos(angle - 60 * DEG);
    const base = 20 * DEG + spinRad;
    const step = TAU / SPOKES;

    // dish floor
    ctx.fillStyle = grey(70);
    ctx.beginPath();
    for (let i = 0; i < 60; i++) {
      const p = facePoint(i * 6 * DEG, FACE_OUTER);
      i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
    }
    ctx.closePath();
    ctx.fill();

    // panels between the spokes, lit from the screen position (the light does not rotate)
    for (let k = 0; k < SPOKES; k++) {
      const a0 = base + k * step;
      const arcSteps = 12;
      ctx.beginPath();
      for (let i = 0; i <= arcSteps; i++) {
        const p = facePoint(a0 + (step * i) / arcSteps, FACE_OUTER);
        i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
      }
      for (let i = arcSteps; i >= 0; i--) {
        const p = facePoint(a0 + (step * i) / arcSteps, FACE_INNER);
        ctx.lineTo(p[0], p[1]);
      }
      ctx.closePath();
      ctx.fillStyle = grey(lightLuma(a0 + step / 2) * (k % 2 ? 0.68 : 1));
      ctx.fill();
    }

    // spokes: raised bars
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.9;
    ctx.strokeStyle = grey(30);
    for (let k = 0; k < SPOKES; k++) {
      const a = base + k * step;
      const hwIn = 5.5 * DEG;
      const hwOut = 3.5 * DEG;
      const corners = [[a - hwIn, FACE_INNER], [a - hwOut, FACE_OUTER], [a + hwOut, FACE_OUTER], [a + hwIn, FACE_INNER]];
      ctx.beginPath();
      corners.forEach(([theta, rho], i) => {
        const p = facePoint(theta, rho);
        i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
      });
      ctx.closePath();
      ctx.fillStyle = grey(lightLuma(a) * 1.15 + 12);
      ctx.fill();
      ctx.stroke();
    }

    // hub: hexagonal boss with a centre bore
    ctx.beginPath();
    for (let k = 0; k < SPOKES; k++) {
      const p = facePoint(base + step / 2 + k * step, FACE_INNER);
      k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
    }
    ctx.closePath();
    ctx.fillStyle = grey(185);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < 12; i++) {
      const p = facePoint(i * 30 * DEG, 0.08);
      i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
    }
    ctx.closePath();
    ctx.fillStyle = grey(50);
    ctx.fill();
  };

  // paint one wheel part into its layer: hard clip, feathered edge, then onto the overlay
  const paintPart = (layer, tracePath, draw, w) => {
    const { box, canvas, ctx } = layer;
    const ox = Math.floor(box.x0 * sx);
    const oy = Math.floor(box.y0 * sy);
    const width = Math.ceil(box.x1 * sx) - ox;
    const height = Math.ceil(box.y1 * sy) - oy;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(sx, 0, 0, sy, -ox, -oy);
    ctx.save();
    ctx.beginPath();
    tracePath(ctx, w);
    ctx.clip();
    draw(ctx, w, spin);
    ctx.restore();
    // feather the clip edge slightly; the original dark silhouette stays outside it
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 1.3;
    ctx.lineJoin = "round";
    ctx.beginPath();
    tracePath(ctx, w);
    ctx.stroke();
    ctx.restore();
    octx.drawImage(canvas, ox, oy);
  };

  const traceTread = (ctx, w) => {
    w.tread.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  };

  const traceFace = (ctx, w) => {
    const pt = [0, 0];
    for (let i = 0; i < 72; i++) {
      wheelPoint(w, i * 5 * DEG, 0, FACE_OUTER, pt, 0);
      i ? ctx.lineTo(pt[0], pt[1]) : ctx.moveTo(pt[0], pt[1]);
    }
    ctx.closePath();
  };

  const paintWheels = () => {
    if (!overlayReady) {
      return;
    }
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, overlay.width, overlay.height);
    wheels.forEach((w) => {
      paintPart(w.treadLayer, traceTread, drawTread, w);
      if (w.faceLayer) {
        paintPart(w.faceLayer, traceFace, drawFace, w);
      }
    });
    paintedSpin = spin;
  };

  const sizeOverlay = () => {
    const width = motion.clientWidth;
    const height = motion.clientHeight;
    if (!width || !height) {
      overlayReady = false;
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(width * dpr));
    const ph = Math.max(1, Math.round(height * dpr));
    if (overlay.width !== pw || overlay.height !== ph) {
      overlay.width = pw;
      overlay.height = ph;
    }
    sx = pw / IMG_W;
    sy = ph / IMG_H;
    overlayReady = true;
    paintWheels();
  };

  /* ---------- Ground scene ----------
     A canvas behind the rover (a sibling of .rover-drive, so the drive-in does not carry it along)
     in the wrap's own box, plus a little room below. Ground features live in ground-plane
     coordinates (along travel, lateral), are projected with the axes derived above and stream
     past at the tread speed. A feathered mask (ground-plane ellipse times the canvas edges)
     is applied last, so nothing ends in a hard edge. */

  const GROUND_EXT = 12; // px the canvas reaches below the wrap (inside the gap below it)
  const G_HALF = 760; // half-length of the repeating ground strip along travel (image px)
  const H_HALF = 600; // half-width of the strip (image px)
  const TRACK_LEN = 340; // image px
  const TRACK_WIDTH = 34; // image px
  const DUST_RATE = 20; // particles per second per rear wheel at cruise
  const DUST_MAX = 150;

  const groundCanvas = document.createElement("canvas");
  groundCanvas.className = "rover-ground";
  groundCanvas.setAttribute("aria-hidden", "true");
  groundCanvas.style.opacity = "0";
  const gctx = groundCanvas.getContext("2d");
  const maskCanvas = document.createElement("canvas");
  const mctx = maskCanvas.getContext("2d");
  let dustSprite = null;
  let groundReady = false;
  let groundDirty = true;
  let gdpr = 1;
  let gk = 1; // css px per image px
  let gox = 0; // image origin inside the wrap, css px
  let goy = 0;
  let gcx = 0; // ground centre, css px
  let gcy = 0;
  let gw = 0;
  let gh = 0;
  let groundDist = 0; // image px the ground has streamed
  let groundIn = 0; // fade-in of the whole scene
  let groundOpacity = -1;
  let driveX = 0; // drive-in offset of the rover, css px
  let driveY = 0;
  const dust = [];
  const dustAcc = REAR_WHEELS.map(() => 0);

  const rand = (() => {
    let s = 0x2f6e2b1;
    return () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  })();
  const strip = (n, make) =>
    Array.from({ length: n }, () => make(-G_HALF + rand() * 2 * G_HALF, -H_HALF + rand() * 2 * H_HALF));
  const pebbles = strip(190, (g, h) => ({ g, h, r: 2 + rand() * rand() * 8, a: 0.42 + rand() * 0.3, light: rand() < 0.35 }));
  const dashes = strip(110, (g, h) => ({ g, h, len: 14 + rand() * 34, w: 1.5 + rand() * 1.3, a: 0.2 + rand() * 0.2, dark: rand() < 0.5 }));
  const specks = strip(260, (g, h) => ({ g, h, a: 0.28 + rand() * 0.25 }));

  const wrapStrip = (v) => ((((v + G_HALF) % (2 * G_HALF)) + 2 * G_HALF) % (2 * G_HALF)) - G_HALF;

  const buildMask = (cw, ch) => {
    const mw = maskCanvas.width;
    const mh = maskCanvas.height;
    mctx.globalCompositeOperation = "source-over";
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.clearRect(0, 0, mw, mh);
    mctx.setTransform(gdpr, 0, 0, gdpr, 0, 0);

    // soft ellipse in the ground plane
    const rg = 440 * gk;
    const rh = 480 * gk;
    mctx.save();
    mctx.transform(ground.tx * rg, ground.ty * rg, ground.lx * rh, ground.ly * rh, gcx, gcy);
    const radial = mctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    radial.addColorStop(0, "rgba(0,0,0,1)");
    radial.addColorStop(0.45, "rgba(0,0,0,0.9)");
    radial.addColorStop(0.75, "rgba(0,0,0,0.35)");
    radial.addColorStop(1, "rgba(0,0,0,0)");
    mctx.fillStyle = radial;
    mctx.fillRect(-1, -1, 2, 2);
    mctx.restore();

    // feathered canvas edges
    const ew = clamp(Math.min(cw, ch) * 0.12, 16, 64);
    mctx.globalCompositeOperation = "destination-in";
    const sideFade = (x0, y0, x1, y1, len) => {
      const g = mctx.createLinearGradient(x0, y0, x1, y1);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(ew / len, "rgba(0,0,0,1)");
      g.addColorStop(1 - ew / len, "rgba(0,0,0,1)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      mctx.fillStyle = g;
      mctx.fillRect(0, 0, cw, ch);
    };
    sideFade(0, 0, cw, 0, cw);
    sideFade(0, 0, 0, ch, ch);

    // keep the headline row clear: the wrap reaches up behind it by its negative top margin
    const clearTop = clamp(-(parseFloat(window.getComputedStyle(wrap).marginTop) || 0), 0, ch * 0.6);
    if (clearTop > 0) {
      const reach = clamp(ch * 0.2, 24, 90);
      const top = mctx.createLinearGradient(0, clearTop, 0, clearTop + reach);
      top.addColorStop(0, "rgba(0,0,0,0)");
      top.addColorStop(1, "rgba(0,0,0,1)");
      mctx.fillStyle = top;
      mctx.fillRect(0, 0, cw, ch);
    }
    mctx.globalCompositeOperation = "source-over";
  };

  const sizeGround = () => {
    const cw = wrap.clientWidth;
    const ch = wrap.clientHeight + GROUND_EXT;
    if (!wrap.clientWidth || !wrap.clientHeight || !motion.clientWidth || !gctx || !mctx) {
      groundReady = false;
      return;
    }
    gdpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(cw * gdpr));
    const ph = Math.max(1, Math.round(ch * gdpr));
    if (groundCanvas.width !== pw || groundCanvas.height !== ph) {
      groundCanvas.width = pw;
      groundCanvas.height = ph;
      maskCanvas.width = pw;
      maskCanvas.height = ph;
    }
    groundCanvas.style.width = `${cw}px`;
    groundCanvas.style.height = `${ch}px`;
    gw = cw;
    gh = ch;
    gk = motion.clientWidth / IMG_W;
    gox = drive.offsetLeft;
    goy = drive.offsetTop;
    gcx = gox + gk * ground.cx;
    gcy = goy + gk * ground.cy;
    buildMask(cw, ch);
    groundReady = true;
    groundDirty = true;
  };

  const makeDustSprite = () => {
    const c = document.createElement("canvas");
    c.width = 32;
    c.height = 32;
    const g = c.getContext("2d");
    const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, "rgba(196,208,230,0.95)");
    grad.addColorStop(0.45, "rgba(180,194,220,0.5)");
    grad.addColorStop(1, "rgba(180,194,220,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 32, 32);
    return c;
  };

  // the wheel's ground contact in css px, following the rover during the drive-in
  const contactX = (i) => gox + gk * ground.contacts[i].x + driveX;
  const contactY = (i) => goy + gk * ground.contacts[i].y + driveY;

  const updateDust = (dt, ratio) => {
    if (dt <= 0) {
      return;
    }
    const gv = (IDLE_SPIN * ratio) * ground.speed * gk; // ground speed, css px/s
    for (let i = dust.length - 1; i >= 0; i--) {
      const p = dust[i];
      p.age += dt;
      if (p.age >= p.life) {
        dust.splice(i, 1);
        continue;
      }
      p.x += (-ground.tx * gv + p.vx) * dt;
      p.y += (-ground.ty * gv + p.vy) * dt;
      p.vx *= 1 - 1.5 * dt;
      p.vy = p.vy * (1 - 1.5 * dt) - 6 * gk * dt; // drifts up very slightly
    }
    REAR_WHEELS.forEach((wi, n) => {
      dustAcc[n] += dt * DUST_RATE * ratio;
      while (dustAcc[n] >= 1) {
        dustAcc[n] -= 1;
        if (dust.length >= DUST_MAX) {
          dustAcc[n] = 0;
          break;
        }
        const back = (5 + rand() * 12) * gk;
        const side = (rand() - 0.5) * 22 * gk;
        dust.push({
          x: contactX(wi) - ground.tx * back + ground.lx * side,
          y: contactY(wi) - ground.ty * back + ground.ly * side,
          vx: (rand() - 0.5) * 12 * gk,
          vy: (rand() - 0.5) * 8 * gk,
          age: 0,
          life: 0.55 + rand() * 0.4,
          r: (1.5 + rand() * 1.2) * gk,
          peak: 0.3 + rand() * 0.15,
        });
      }
    });
  };

  const paintGround = (ratio) => {
    if (!groundReady) {
      return;
    }
    const ctx = gctx;
    // stronger in proportion to speed during the drive-in, back to 1 at cruise
    const strength = clamp(1 + 0.2 * (ratio - 1), 1, 1.8);
    const alpha = (a) => Math.min(0.9, a * strength).toFixed(3);
    const tx = ground.tx;
    const ty = ground.ty;
    const rx = ground.ellipseRot;

    ctx.globalCompositeOperation = "source-over";
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, groundCanvas.width, groundCanvas.height);
    ctx.setTransform(gdpr, 0, 0, gdpr, 0, 0);

    // the ground itself: a visibly lighter pale blue-grey plane under the rover (edges feathered by the mask)
    ctx.fillStyle = "rgba(182,196,222,0.17)";
    ctx.fillRect(0, 0, gw, gh);

    const project = (g, h) => [gcx + gk * (g * tx + h * ground.lx), gcy + gk * (g * ty + h * ground.ly)];
    const visible = (x, y, pad) => x > -pad && x < gw + pad && y > -pad && y < gh + pad;

    // specks
    ctx.fillStyle = "rgb(214,222,238)";
    specks.forEach((s) => {
      const [x, y] = project(wrapStrip(s.g - groundDist), s.h);
      if (visible(x, y, 2)) {
        ctx.globalAlpha = Math.min(0.7, s.a * strength);
        ctx.fillRect(x, y, Math.max(1.2, gk * 1.7), Math.max(1.2, gk * 1.7));
      }
    });

    // ground marks (scuffs and cracks) along the direction of travel, light and dark
    ctx.lineCap = "round";
    dashes.forEach((d) => {
      const [x, y] = project(wrapStrip(d.g - groundDist), d.h);
      if (visible(x, y, 60)) {
        ctx.globalAlpha = Math.min(0.75, d.a * strength * (d.dark ? 1.5 : 1));
        ctx.strokeStyle = d.dark ? "rgb(5,10,24)" : "rgb(206,216,236)";
        ctx.lineWidth = Math.max(1, d.w * gk);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + tx * d.len * gk, y + ty * d.len * gk);
        ctx.stroke();
      }
    });

    // pebbles: a dark contact shadow, then a pale flattened disc (a circle on the ground plane)
    pebbles.forEach((p) => {
      const [x, y] = project(wrapStrip(p.g - groundDist), p.h);
      if (!visible(x, y, 12)) {
        return;
      }
      const r = Math.max(1.4, p.r * gk);
      const er = ground.ellipseRatio;
      ctx.globalAlpha = Math.min(0.8, 0.62 * strength);
      ctx.fillStyle = "rgb(4,8,20)";
      ctx.beginPath();
      ctx.ellipse(x + r * 0.45, y + r * 0.55, r * 1.12, r * 1.12 * er, rx, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = Math.min(0.95, p.a * strength * 1.25);
      ctx.fillStyle = p.light ? "rgb(226,232,244)" : "rgb(168,182,210)";
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * er, rx, 0, TAU);
      ctx.fill();
      // a small lit face on the upper-left so the pebble reads as a raised object
      if (r > 3) {
        ctx.globalAlpha = Math.min(0.6, p.a * strength * 0.7);
        ctx.fillStyle = "rgb(240,244,250)";
        ctx.beginPath();
        ctx.ellipse(x - r * 0.25, y - r * 0.3 * er, r * 0.5, r * 0.5 * er, rx, 0, TAU);
        ctx.fill();
      }
    });

    // tyre tracks trailing from each ground contact: a pressed-down band with chevron tread prints.
    // The prints are spaced by one lug pitch (rounded so the strip wraps seamlessly) and move with the ground.
    const half = (TRACK_WIDTH / 2) * gk;
    const len = TRACK_LEN * gk;
    const rawPitch = (TAU * ground.speed) / LUGS;
    const pitch = (2 * G_HALF) / Math.max(1, Math.round((2 * G_HALF) / rawPitch)) * gk;
    const phase = ((groundDist * gk) % pitch + pitch) % pitch;
    const arm = 7 * gk; // how far the chevron arms sweep back
    const marks = Math.ceil(len / pitch);
    const lipX = tx * 1.6 * gk; // lit lip on the side facing the direction of travel
    const lipY = ty * 1.6 * gk;
    ctx.lineJoin = "round";
    ctx.lineCap = "butt";
    ground.contacts.forEach((c, i) => {
      const hx = contactX(i);
      const hy = contactY(i);
      const ex = hx - tx * len;
      const ey = hy - ty * len;
      const band = ctx.createLinearGradient(hx, hy, ex, ey);
      band.addColorStop(0, `rgba(4,8,20,${alpha(0.34)})`);
      band.addColorStop(1, "rgba(4,8,20,0)");
      const ox = ground.lx * half;
      const oy = ground.ly * half;
      ctx.globalAlpha = 1;
      ctx.fillStyle = band;
      ctx.beginPath();
      ctx.moveTo(hx + ox, hy + oy);
      ctx.lineTo(ex + ox, ey + oy);
      ctx.lineTo(ex - ox, ey - oy);
      ctx.lineTo(hx - ox, hy - oy);
      ctx.closePath();
      ctx.fill();

      const wx = ox * 0.9;
      const wy = oy * 0.9;
      for (let k = 0; k <= marks; k++) {
        const s = phase + k * pitch;
        if (s >= len) {
          break;
        }
        const fade = (1 - s / len) * Math.min(1, s / pitch);
        if (fade <= 0.02) {
          continue;
        }
        const mx = hx - tx * s;
        const my = hy - ty * s;
        const bx = -tx * arm;
        const by = -ty * arm;
        // light lip first, dark print on top
        ctx.globalAlpha = Math.min(0.85, 0.5 * strength * fade);
        ctx.strokeStyle = "rgb(206,216,236)";
        ctx.lineWidth = Math.max(0.8, 1.1 * gk);
        ctx.beginPath();
        ctx.moveTo(mx + wx + bx + lipX, my + wy + by + lipY);
        ctx.lineTo(mx + lipX, my + lipY);
        ctx.lineTo(mx - wx + bx + lipX, my - wy + by + lipY);
        ctx.stroke();
        ctx.globalAlpha = Math.min(0.9, 0.78 * strength * fade);
        ctx.strokeStyle = "rgb(3,6,16)";
        ctx.lineWidth = Math.max(1.2, 2.6 * gk);
        ctx.beginPath();
        ctx.moveTo(mx + wx + bx, my + wy + by);
        ctx.lineTo(mx, my);
        ctx.lineTo(mx - wx + bx, my - wy + by);
        ctx.stroke();
      }
    });

    // dust behind the rear contacts: small, soft, short-lived
    if (dustSprite) {
      dust.forEach((p) => {
        const u = p.age / p.life;
        const a = p.peak * Math.pow(1 - u, 1.5) * Math.min(1, p.age / 0.08) * Math.min(strength, 1.4);
        const r = p.r * (1 + 3.2 * u) * 2.2;
        ctx.globalAlpha = Math.min(0.5, a);
        ctx.drawImage(dustSprite, p.x - r, p.y - r, r * 2, r * 2);
      });
    }
    ctx.globalAlpha = 1;

    // feather everything out
    ctx.globalCompositeOperation = "destination-in";
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(maskCanvas, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    groundDirty = false;
  };

  let resizeObserver = null;
  const layout = () => {
    sizeOverlay();
    sizeGround();
  };
  const showOverlay = () => {
    if (!overlay.parentNode) {
      motion.appendChild(overlay);
    }
    if (!groundCanvas.parentNode) {
      wrap.insertBefore(groundCanvas, wrap.firstChild);
    }
    if (!dustSprite) {
      dustSprite = makeDustSprite();
    }
    if (!resizeObserver && "ResizeObserver" in window) {
      resizeObserver = new ResizeObserver(layout);
      resizeObserver.observe(motion);
      resizeObserver.observe(wrap);
    }
    layout();
  };

  const hideOverlay = () => {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    overlayReady = false;
    paintedSpin = NaN;
    if (overlay.parentNode) {
      overlay.parentNode.removeChild(overlay);
    }
    groundReady = false;
    groundIn = 0;
    groundOpacity = -1;
    groundDist = 0;
    dust.length = 0;
    driveX = 0;
    driveY = 0;
    groundCanvas.style.opacity = "0";
    if (groundCanvas.parentNode) {
      groundCanvas.parentNode.removeChild(groundCanvas);
    }
  };

  // roll rate: a steady 3.5 s per revolution, boosted during the drive-in
  const IDLE_SPIN = TAU / 3.5;
  const DRIVE_SPIN = TAU * 1.5 - IDLE_SPIN; // extra rate at the start of the drive-in (stays under half a lug per frame)

  const INTRO_SECONDS = 1.1;
  // the drive-in follows the heading derived from the wheel geometry (down and to the left)
  const IDLE_W = (Math.PI * 2) / 5; // 5s loop

  let enabled = false;
  let intro = "done"; // "ready" -> "running" -> "done"
  let introT = 0;
  let introDx = 0;
  let introDy = 0;
  let settleT = 99;
  let idleT = 0;
  let idleRamp = 0;
  let heroVisible = false;
  let raf = 0;
  let last = 0;
  let px = 0; // pointer target, -1..1 across the viewport
  let py = 0;
  let cx = 0; // eased pointer
  let cy = 0;

  const shouldRun = () => enabled && heroVisible && !document.hidden && fade > 0;

  const render = (dt) => {
    let spinBoost = 0;

    // intro: decelerating drive along the heading
    if (intro === "running") {
      introT += dt;
      const p = clamp(introT / INTRO_SECONDS, 0, 1);
      const rest = Math.pow(1 - p, 3);
      spinBoost = DRIVE_SPIN * (1 - p) * (1 - p); // wheels decelerate with the drive
      driveX = introDx * rest;
      driveY = introDy * rest;
      drive.style.transform = `translate3d(${driveX.toFixed(2)}px, ${driveY.toFixed(2)}px, 0)`;
      if (p >= 1) {
        intro = "done";
        settleT = 0;
        drive.style.transform = "";
        driveX = 0;
        driveY = 0;
      }
    }

    let settleHeave = 0;
    let settleRock = 0;
    if (intro === "done" && settleT < 1.4) {
      settleT += dt;
      const s = Math.exp(-5.5 * settleT) * Math.sin(settleT * Math.PI * 2 * 2.3);
      settleHeave = 4.5 * s;
      settleRock = 0.8 * s;
    }

    let heave = 0;
    let rock = 0;
    let sway = 0;
    if (intro === "done") {
      idleT += dt;
      idleRamp = clamp(idleRamp + dt / 1.2, 0, 1);
      const w = idleRamp * idleRamp * (3 - 2 * idleRamp);
      const t = idleT * IDLE_W;
      heave = w * (1.5 * Math.sin(t) + 0.9 * Math.sin(2 * t + 1.3) + 0.55 * Math.sin(3 * t + 0.4));
      rock = w * (0.38 * Math.sin(t + 0.7) + 0.2 * Math.sin(3 * t + 2.1) + 0.12 * Math.sin(2 * t));
      sway = w * 0.6 * Math.sin(2 * t + 0.2);
    }

    const ease = 1 - Math.exp(-dt * 5);
    cx += (px - cx) * ease;
    cy += (py - cy) * ease;

    const y = (heave + settleHeave + cy * 5) * fade;
    const x = (sway + cx * 8) * fade;
    const rz = (rock + settleRock) * fade;
    const rx = -cy * 3.5 * fade;
    const ry = cx * 5 * fade;

    motion.style.transform =
      fade > 0
        ? `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) rotateX(${rx.toFixed(3)}deg) rotateY(${ry.toFixed(3)}deg) rotateZ(${rz.toFixed(3)}deg)`
        : "";

    // the shadow tightens and darkens as the chassis drops, softens as it rises
    const h = heave + settleHeave;
    shadow.style.opacity = (fade * clamp(1 + h * 0.05, 0.75, 1.25) * 0.8).toFixed(3);
    shadow.style.transform = `translate3d(${(cx * 3 * fade).toFixed(2)}px, 0, 0) scale(${(1 - h * 0.012).toFixed(4)})`;

    // wheels roll forwards (towards the lower left); the overlay fades out with the hand-off
    const omega = IDLE_SPIN + spinBoost;
    if (enabled && fade > 0) {
      spin = (spin + omega * dt) % TAU;
      // the ground streams past at the tread speed, against the direction of travel
      groundDist = (groundDist + omega * ground.speed * dt) % (2 * G_HALF);
      if (intro !== "ready") {
        groundIn = Math.min(1, groundIn + dt / 0.6);
      }
    }
    if (overlayOpacity !== fade) {
      overlayOpacity = fade;
      overlay.style.opacity = fade.toFixed(3);
    }
    if (enabled && fade > 0 && overlayReady && spin !== paintedSpin) {
      paintWheels();
    }

    // ground, tracks and dust share this loop and the hand-off fade
    const groundAlpha = fade * groundIn;
    if (groundOpacity !== groundAlpha) {
      groundOpacity = groundAlpha;
      groundCanvas.style.opacity = groundAlpha.toFixed(3);
    }
    if (enabled && fade > 0 && groundReady && groundIn > 0 && (dt > 0 || groundDirty)) {
      const ratio = omega / IDLE_SPIN;
      updateDust(dt, ratio);
      paintGround(ratio);
    }
  };

  const frame = (now) => {
    raf = 0;
    if (!shouldRun()) {
      last = 0;
      render(0);
      return;
    }
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    render(dt);
    raf = requestAnimationFrame(frame);
  };

  const start = () => {
    if (!raf && shouldRun()) {
      last = 0;
      raf = requestAnimationFrame(frame);
    }
  };

  const stop = () => {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    last = 0;
  };

  wake = () => {
    if (!enabled) {
      return;
    }
    // The hand-off begins: any drive-in still in flight lands at once so the chassis
    // transition starts from the true rest pose.
    if (fade < 1 && (intro === "running" || intro === "ready")) {
      intro = "done";
      settleT = 99;
      drive.style.transform = "";
      driveX = 0;
      driveY = 0;
      root.classList.remove("rover-pre");
    }
    if (shouldRun()) {
      start();
    } else if (!raf) {
      render(0);
    }
  };

  const beginIntro = () => {
    if (!enabled || intro !== "ready") {
      return;
    }
    const rect = drive.getBoundingClientRect();
    const distance = Math.max(240, window.innerWidth - rect.left + 40);
    // start behind the rover's heading: opposite the travel direction, from beyond the right edge
    introDx = distance;
    introDy = (-ground.ty / Math.abs(ground.tx)) * distance;
    introT = 0;
    driveX = introDx;
    driveY = introDy;
    drive.style.transform = `translate3d(${introDx.toFixed(2)}px, ${introDy.toFixed(2)}px, 0)`;
    intro = "running";
    root.classList.remove("rover-pre");
    start();
  };

  const enable = (withIntro) => {
    enabled = true;
    wrap.classList.add("rover-live");
    showOverlay();
    idleT = 0;
    idleRamp = 0;
    settleT = 99;
    if (withIntro && fade >= 1) {
      intro = "ready";
      const go = () => beginIntro();
      if (typeof img.decode === "function") {
        img.decode().then(go, go);
      } else {
        go();
      }
    } else {
      intro = "done";
      root.classList.remove("rover-pre");
    }
    wake();
  };

  const disable = () => {
    enabled = false;
    intro = "done";
    stop();
    hideOverlay();
    wrap.classList.remove("rover-live");
    root.classList.remove("rover-pre");
    drive.style.transform = "";
    motion.style.transform = "";
    shadow.style.opacity = "";
    shadow.style.transform = "";
    px = py = cx = cy = 0;
  };

  /* ---------- Pointer (desktop, fine pointer only) ---------- */

  window.addEventListener(
    "pointermove",
    (event) => {
      if (!enabled || event.pointerType !== "mouse" || !finePointer.matches) {
        return;
      }
      px = clamp((event.clientX / (window.innerWidth || 1) - 0.5) * 2, -1, 1);
      py = clamp((event.clientY / (window.innerHeight || 1) - 0.5) * 2, -1, 1);
    },
    { passive: true }
  );
  const releasePointer = () => {
    px = 0;
    py = 0;
  };
  root.addEventListener("mouseleave", releasePointer);
  window.addEventListener("blur", releasePointer);

  /* ---------- Pause when off-screen or hidden ---------- */

  if ("IntersectionObserver" in window) {
    new IntersectionObserver(
      (entries) => {
        heroVisible = entries[entries.length - 1].isIntersecting;
        if (heroVisible) {
          start();
        } else {
          stop();
        }
      },
      { threshold: 0 }
    ).observe(hero);
  } else {
    heroVisible = true;
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stop();
    } else {
      start();
    }
  });

  /* ---------- Reduced motion: no movement at all ---------- */

  const onMotionPreference = () => {
    if (reduceQuery.matches) {
      disable();
    } else if (!enabled) {
      enable(false);
    }
  };
  if (reduceQuery.addEventListener) {
    reduceQuery.addEventListener("change", onMotionPreference);
  } else if (reduceQuery.addListener) {
    reduceQuery.addListener(onMotionPreference);
  }

  if (reduceQuery.matches) {
    disable();
  } else {
    enable(root.classList.contains("rover-pre"));
  }
})();
