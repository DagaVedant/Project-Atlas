(() => {
  const reduceMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const desktopQuery = window.matchMedia("(min-width: 681px)");
  const header = document.querySelector(".site-header");
  const markLink = document.querySelector(".mark-wrap");
  const tabLinks = Array.from(document.querySelectorAll(".site-nav a[data-tab]"));

  // One entry per section: its panel, its own pinned shell and track, and its remembered position.
  const tabs = tabLinks
    .map((link) => {
      const el = document.getElementById(link.dataset.tab);
      const shell = el ? el.querySelector(".h-scroll-shell") : null;
      const track = el ? el.querySelector("[data-horizontal-track]") : null;
      if (!el || !shell || !track) {
        return null;
      }
      return {
        id: link.dataset.tab,
        link,
        el,
        shell,
        track,
        hero: el.querySelector(".hero-panel"),
        panels: Array.from(track.children).filter((panel) => panel.classList.contains("panel")),
        saved: 0,
      };
    })
    .filter(Boolean);

  if (!tabs.length) {
    return;
  }

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  const setHeaderHeight = () => {
    if (!header) {
      return;
    }
    const height = Math.round(header.getBoundingClientRect().height);
    document.documentElement.style.setProperty("--header-height", `${height}px`);
  };

  // The header mark (name and logos) is hidden while the opening panel is what the visitor sees.
  const setHeroActive = (on) => {
    document.documentElement.classList.toggle("hero-active", Boolean(on));
  };

  let activeTab = null;
  let instance = null; // the live scroll behaviour of the active tab
  let introPending = true;

  /* ------------------------------------------------------------------ */
  /* Vertical mode: phones, reduced motion, or no GSAP                   */
  /* ------------------------------------------------------------------ */

  const buildVertical = (tab) => {
    document.body.classList.remove("js-horizontal");
    const { hero } = tab;
    const cleanups = [];
    if (window.AtlasRover) {
      window.AtlasRover.reset(); // no hand-off in the plain page: full rover motion
    }

    // Hero counts as showing while most of it is still on screen below the header.
    const updateHeroActive = () => {
      if (!hero) {
        setHeroActive(false);
        return;
      }
      const rect = hero.getBoundingClientRect();
      const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
      setHeroActive(rect.bottom - headerBottom > rect.height * 0.6);
    };
    window.addEventListener("scroll", updateHeroActive, { passive: true });
    window.addEventListener("resize", updateHeroActive);
    cleanups.push(() => {
      window.removeEventListener("scroll", updateHeroActive);
      window.removeEventListener("resize", updateHeroActive);
    });
    updateHeroActive();

    const scrollToPanel = (panel, behavior) => {
      if (panel === hero) {
        window.scrollTo({ top: 0, behavior });
        return;
      }
      panel.scrollIntoView({ behavior, block: "start" });
    };

    return {
      scrollToPanel,
      getPosition: () => window.scrollY,
      setPosition: (y) => {
        window.scrollTo({ top: y || 0, behavior: "instant" });
      },
      refresh: () => {},
      destroy: () => {
        cleanups.forEach((fn) => fn());
        cleanups.length = 0;
      },
    };
  };

  /* ------------------------------------------------------------------ */
  /* Horizontal mode: pinned shell, optional hero bridge, sideways travel */
  /* ------------------------------------------------------------------ */

  const buildHorizontal = (tab, intro) => {
    const { gsap, ScrollTrigger } = window;
    gsap.registerPlugin(ScrollTrigger);
    document.body.classList.add("js-horizontal");

    const { shell, track, panels, hero } = tab;
    const cleanups = [];

    const listen = (target, type, handler, options) => {
      target.addEventListener(type, handler, options);
      cleanups.push(() => target.removeEventListener(type, handler, options));
    };
    const listenST = (type, handler) => {
      ScrollTrigger.addEventListener(type, handler);
      cleanups.push(() => ScrollTrigger.removeEventListener(type, handler));
    };

    const pageMargin = () => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue("--page-margin").trim();
      const value = Number.parseFloat(raw);
      return Number.isFinite(value) ? value : 24;
    };

    const getDistance = () => Math.max(0, track.scrollWidth - window.innerWidth);
    // Hero -> chassis hand-off takes about half a viewport of scroll (CAD tab only).
    const getBridge = () => (hero ? Math.round(window.innerHeight * 0.5) : 0);
    const headerOffset = () => (header ? header.offsetHeight : 0);

    // Layout box of an element relative to the shell. Uses offset* so current transforms
    // (track travel, hero tweens) never leak into the measurement.
    const layoutBox = (el) => {
      let x = 0;
      let y = 0;
      let node = el;
      while (node && node !== shell) {
        x += node.offsetLeft;
        y += node.offsetTop;
        node = node.offsetParent;
      }
      return { x, y, w: el.offsetWidth, h: el.offsetHeight };
    };

    let pinST = null;
    let bridgeST = null;
    let travelST = null;
    let bridgeProgress = 0;
    let travelProgress = 0;

    // Progress is derived straight from the scroll position so jumping or scrolling back to the
    // top can never leave stale state (scrub callbacks may skip the final update).
    const readProgress = () => {
      if (!pinST) {
        return;
      }
      const bridgeLen = Math.max(1, getBridge());
      const travelLen = Math.max(1, getDistance());
      const y = window.scrollY - pinST.start;
      bridgeProgress = hero ? clamp(y / bridgeLen, 0, 1) : 1;
      travelProgress = clamp((y - getBridge()) / travelLen, 0, 1);
    };

    const syncState = () => {
      readProgress();
      // the header mark returns once the headline has faded out (first fifth of the hand-off)
      setHeroActive(Boolean(hero) && bridgeProgress < 0.2);
      // idle / pointer motion of the hero rover fades out as the hand-off begins
      if (hero && window.AtlasRover) {
        window.AtlasRover.setHandoff(bridgeProgress);
      }
    };

    const ctx = gsap.context(() => {
      pinST = ScrollTrigger.create({
        trigger: shell,
        start: () => `top top+=${headerOffset()}`,
        end: () => `+=${getBridge() + Math.max(1, getDistance())}`,
        pin: true,
        anticipatePin: 1,
        invalidateOnRefresh: true,
        refreshPriority: 2,
      });

      /* ---------- Hero -> chassis bridge (scrubbed), CAD tab only ---------- */

      if (hero) {
        const heroStage = hero.querySelector(".hero-stage");
        const heroBrand = hero.querySelector(".hero-brand");
        const heroPatch = hero.querySelector(".hero-patch-wrap");
        const heroRoverWrap = hero.querySelector(".hero-rover-wrap");
        const heroRover = hero.querySelector(".hero-rover");

        const chassisPanel = panels[0];
        const chassisTitle = chassisPanel.querySelector(".section-head");
        const chassisLink = chassisPanel.querySelector(".plate-link");
        const chassisImg = chassisPanel.querySelector("img");
        // Later strip panels sit under the transparent hero once its veil lifts; keep them
        // visually hidden until the hero itself is gone. Use opacity (not visibility/inert)
        // so picture links stay in tab order; pointer-events blocks clicks through the hero.
        const restPanels = panels.slice(1);

        // Opaque pixels of the rover cutout as fractions of the image (the PNG has transparent padding).
        const ROVER_INK = { x0: 30 / 719, y0: 40 / 559, x1: 670 / 719, y1: 530 / 559 };
        // Isometric view in the top right quadrant of the chassis sheet, as fractions of the image.
        const CHASSIS_ISO = { cx: 0.711, cy: 0.269, w: 0.343, h: 0.325 };

        // Translation and scale that put the rover's visible pixels exactly on the isometric view.
        // The wrap scales about its own centre, so: target = centre + scale * (ink - centre) + translate.
        let roverCache = null;
        const roverTravel = () => {
          if (roverCache) {
            return roverCache;
          }
          const from = layoutBox(heroRoverWrap);
          const to = layoutBox(chassisImg);
          const iw = Number(heroRover.getAttribute("width")) || 719;
          const ih = Number(heroRover.getAttribute("height")) || 559;
          const fit = Math.min(from.w / iw, from.h / ih); // object-fit: contain
          const imgLeft = from.x + (from.w - iw * fit) / 2;
          const imgTop = from.y + (from.h - ih * fit) / 2;
          const inkW = (ROVER_INK.x1 - ROVER_INK.x0) * iw * fit;
          const inkH = (ROVER_INK.y1 - ROVER_INK.y0) * ih * fit;
          const inkX = imgLeft + ((ROVER_INK.x0 + ROVER_INK.x1) / 2) * iw * fit;
          const inkY = imgTop + ((ROVER_INK.y0 + ROVER_INK.y1) / 2) * ih * fit;
          const scale = clamp(
            Math.min((to.w * CHASSIS_ISO.w) / inkW, (to.h * CHASSIS_ISO.h) / inkH),
            0.05,
            1
          );
          const centreX = from.x + from.w / 2;
          const centreY = from.y + from.h / 2;
          const targetX = to.x + to.w * CHASSIS_ISO.cx;
          const targetY = to.y + to.h * CHASSIS_ISO.cy;
          roverCache = {
            scale,
            x: targetX - centreX - scale * (inkX - centreX),
            y: targetY - centreY - scale * (inkY - centreY),
          };
          return roverCache;
        };
        listenST("refreshInit", () => {
          roverCache = null;
        });

        if (intro && heroStage) {
          gsap.from(heroStage, {
            autoAlpha: 0,
            y: 14,
            duration: 0.55,
            ease: "power2.out",
            clearProps: "opacity,visibility,transform",
          });
        }

        const bridge = gsap.timeline({
          defaults: { ease: "none" },
          scrollTrigger: {
            trigger: shell,
            start: () => pinST.start,
            end: () => pinST.start + getBridge(),
            scrub: 0.7,
            invalidateOnRefresh: true,
            onUpdate: (self) => {
              bridgeProgress = self.progress;
              syncState();
            },
            onRefresh: (self) => {
              bridgeProgress = self.progress;
              syncState();
            },
          },
        });
        bridgeST = bridge.scrollTrigger;

        bridge
          // Lift the navy veil so the chassis sheet can rise under the rover; brand is
          // already leaving so the strip never reads through hero content at rest.
          .fromTo(
            hero,
            { backgroundColor: "rgb(13, 27, 61)" },
            { backgroundColor: "rgba(13, 27, 61, 0)", ease: "power1.in", duration: 0.35 },
            0.05
          )
          // hero leaves: brand row first and fastest, patch right behind it
          .to(
            heroBrand,
            {
              y: -24, // small travel, fully faded well before it could meet the header
              autoAlpha: 0,
              ease: "power1.in",
              duration: 0.2,
            },
            0
          )
          .to(heroPatch, { y: -24, autoAlpha: 0, ease: "power1.in", duration: 0.24 }, 0.02)
          // rover shrinks and travels from the first scroll pixel, fully opaque, onto the
          // isometric view of the chassis sheet
          .to(
            heroRoverWrap,
            {
              x: () => roverTravel().x,
              y: () => roverTravel().y,
              scale: () => roverTravel().scale,
              ease: "power1.inOut",
              duration: 0.68,
            },
            0
          )
          // the white sheet fades up behind the arriving rover (opacity only: keep focusable)
          .fromTo(
            chassisLink,
            { opacity: 0, pointerEvents: "none" },
            { opacity: 1, pointerEvents: "auto", ease: "power1.inOut", duration: 0.5 },
            0.1
          )
          // only once it sits on the isometric view at matching size does the rover cross-fade out
          .to(heroRoverWrap, { autoAlpha: 0, ease: "none", duration: 0.1 }, 0.68)
          .to(hero, { autoAlpha: 0, duration: 0.01 }, 0.78)
          // then the chassis title arrives
          .fromTo(
            chassisTitle,
            { autoAlpha: 0, y: 16 },
            { autoAlpha: 1, y: 0, ease: "power2.out", duration: 0.22 },
            0.72
          );

        if (restPanels.length) {
          bridge.fromTo(
            restPanels,
            { opacity: 0, pointerEvents: "none" },
            { opacity: 1, pointerEvents: "auto", ease: "power1.out", duration: 0.2 },
            0.78
          );
        }
      }

      /* ---------- Horizontal travel ---------- */

      const horizontalTween = gsap.to(track, {
        x: () => -getDistance(),
        ease: "none",
        scrollTrigger: {
          trigger: shell,
          start: () => pinST.start + getBridge(),
          end: () => pinST.start + getBridge() + Math.max(1, getDistance()),
          scrub: 0.8,
          invalidateOnRefresh: true,
          onUpdate: (self) => {
            travelProgress = self.progress;
            syncState();
          },
          onRefresh: (self) => {
            travelProgress = self.progress;
            syncState();
          },
        },
      });
      travelST = horizontalTween.scrollTrigger;
    }, tab.el);

    listenST("refresh", syncState);
    listen(window, "scroll", syncState, { passive: true });
    // an anchor jump can scroll the clipped shell sideways; it must never stay shifted
    listen(shell, "scroll", () => {
      if (shell.scrollLeft) {
        shell.scrollLeft = 0;
      }
    });

    /* ---------- Navigation ---------- */

    // Re-render the scrubbed timelines at the current scroll position without scrub lag.
    const snap = () => {
      ScrollTrigger.update();
      [bridgeST, travelST].forEach((st) => {
        if (st && st.animation) {
          st.animation.progress(st.progress);
        }
      });
      syncState();
    };

    const jump = (top, behavior) => {
      shell.scrollLeft = 0;
      if (behavior === "instant") {
        window.scrollTo({ top, behavior: "instant" });
        snap();
      } else {
        window.scrollTo({ top, behavior });
      }
    };

    // Section ids land so the section starts at the left page margin, clamped at the end.
    const scrollToPanel = (panel, behavior) => {
      if (panel === hero) {
        jump(pinST.start, behavior);
        return;
      }
      const distance = getDistance();
      if (distance <= 0 || !travelST) {
        panel.scrollIntoView({ behavior, block: "start" });
        return;
      }
      // First section sits at the left margin when travel is 0 (track padding); others are relative to it.
      const origin = panels.length ? trackOffsetLeft(panels[0]) : pageMargin();
      const shift = clamp(trackOffsetLeft(panel) - origin, 0, distance);
      const destination = travelST.start + (shift / distance) * (travelST.end - travelST.start);
      jump(destination, behavior);
    };

    // Position within the track border box (stable under the live translate).
    const trackOffsetLeft = (el) =>
      el.getBoundingClientRect().left - track.getBoundingClientRect().left;

    // Bring a focused picture (or its panel) into view: finish the hero hand-off if needed,
    // then shift horizontally so the target is fully inside the page margins (Tab and Shift+Tab).
    const scrollToFocusTarget = (target, behavior) => {
      const distance = getDistance();
      const bridgeEnd = pinST ? pinST.start + getBridge() : 0;
      const needsBridge = Boolean(hero) && window.scrollY < bridgeEnd - 0.5;

      if (distance <= 0 || !travelST) {
        if (needsBridge) {
          jump(bridgeEnd, behavior);
        }
        return;
      }

      // Native Tab focus scrolls overflow:hidden ancestors (the pinned shell). That
      // temporary scrollLeft makes an off-screen plate look in-view via getBoundingClientRect,
      // so the handler would skip the window jump; then the shell listener clears scrollLeft
      // and the picture stays off-screen. Clear before measuring; prefer track layout + travel x
      // so a residual shell shift cannot hide the need to move.
      if (shell.scrollLeft) {
        shell.scrollLeft = 0;
      }

      const margin = pageMargin();
      const trackX = Number(gsap.getProperty(track, "x")) || 0;
      const layoutLeft = trackOffsetLeft(target);
      const width = target.getBoundingClientRect().width;
      const left = layoutLeft + trackX;
      const right = left + width;
      const viewLeft = margin;
      const viewRight = window.innerWidth - margin;
      let nextX = -trackX;
      let needsShift = false;
      if (left < viewLeft) {
        nextX = layoutLeft - margin;
        needsShift = true;
      } else if (right > viewRight) {
        nextX = layoutLeft + width - (window.innerWidth - margin);
        needsShift = true;
      }
      if (!needsShift && !needsBridge) {
        return;
      }
      const shift = clamp(needsShift ? nextX : -trackX, 0, distance);
      const destination = travelST.start + (shift / distance) * (travelST.end - travelST.start);
      jump(destination, behavior);
    };

    listen(track, "focusin", (event) => {
      const plate = event.target.closest(".plate");
      const focusedPanel = event.target.closest(".panel");
      if (!plate && !focusedPanel) {
        return;
      }
      const target = plate || focusedPanel;
      // After the browser's focus scrollIntoView on the shell, so we can clear scrollLeft first.
      requestAnimationFrame(() => {
        scrollToFocusTarget(target, "smooth");
      });
    });

    // Pin distances must be right from the first frame of the tab.
    ScrollTrigger.refresh();
    syncState();

    return {
      scrollToPanel,
      // position is the 0..1 progress along this tab's whole pinned length
      getPosition: () => {
        const length = pinST.end - pinST.start;
        return length > 0 ? clamp((window.scrollY - pinST.start) / length, 0, 1) : 0;
      },
      setPosition: (progress) => {
        jump(pinST.start + clamp(progress || 0, 0, 1) * (pinST.end - pinST.start), "instant");
      },
      refresh: () => {
        shell.scrollLeft = 0;
        ScrollTrigger.refresh();
      },
      destroy: () => {
        cleanups.forEach((fn) => fn());
        cleanups.length = 0;
        ctx.revert();
        shell.scrollLeft = 0;
        if (window.AtlasRover) {
          window.AtlasRover.reset();
        }
      },
    };
  };

  /* ------------------------------------------------------------------ */
  /* Tab controller                                                      */
  /* ------------------------------------------------------------------ */

  const canUseHorizontal = () =>
    !reduceMotionQuery.matches && desktopQuery.matches && Boolean(window.gsap && window.ScrollTrigger);

  const build = (tab) => {
    const intro = introPending && !reduceMotionQuery.matches;
    introPending = false;
    if (canUseHorizontal()) {
      return buildHorizontal(tab, intro);
    }
    return buildVertical(tab);
  };

  const applyTabState = () => {
    tabs.forEach((tab) => {
      const selected = tab === activeTab;
      if (selected) {
        tab.link.setAttribute("aria-current", "page");
      } else {
        tab.link.removeAttribute("aria-current");
      }
      tab.el.hidden = !selected;
    });
    document.documentElement.setAttribute("data-tab", activeTab.id);
  };

  const fadeIn = (el) => {
    if (reduceMotionQuery.matches || typeof el.animate !== "function") {
      return;
    }
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
  };

  // Switch tabs. The outgoing tab remembers where it was; its triggers are killed so no pin
  // spacing is left behind, and the incoming tab builds its own at its remembered position.
  const select = (tab, options = {}) => {
    const { panel = null, behavior = "smooth" } = options;

    if (tab === activeTab) {
      if (panel && instance) {
        instance.scrollToPanel(panel, behavior);
      }
      return;
    }

    const previous = activeTab;
    if (previous && instance) {
      previous.saved = instance.getPosition();
      instance.destroy();
      instance = null;
    }

    activeTab = tab;
    applyTabState();
    instance = build(tab);

    if (panel) {
      instance.scrollToPanel(panel, "instant");
    } else {
      instance.setPosition(tab.saved);
    }

    if (previous) {
      fadeIn(tab.el);
    }
  };

  // Hash -> { tab, panel }. Tab ids select a tab; panel ids select their tab and scroll there.
  const resolve = (hash) => {
    const id = (hash || "").replace(/^#/, "");
    if (!id) {
      return null;
    }
    const direct = tabs.find((tab) => tab.id === id);
    if (direct) {
      return { tab: direct, panel: null };
    }
    let target = null;
    try {
      target = document.getElementById(decodeURIComponent(id));
    } catch (error) {
      target = null;
    }
    if (!target || !target.classList.contains("panel")) {
      return null;
    }
    const owner = tabs.find((tab) => tab.el.contains(target));
    return owner ? { tab: owner, panel: target } : null;
  };

  const pushHash = (hash) => {
    if (window.location.hash === hash) {
      return;
    }
    try {
      history.pushState(null, "", hash);
    } catch (error) {
      /* hash-only navigation is optional */
    }
  };

  const activateTab = (tab) => {
    pushHash(`#${tab.id}`);
    select(tab);
  };

  tabs.forEach((tab) => {
    tab.link.addEventListener("click", (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      activateTab(tab);
    });
  });

  // The wordmark returns to the start of the CAD tab (the hero).
  if (markLink) {
    markLink.addEventListener("click", (event) => {
      const cad = tabs.find((tab) => tab.hero);
      if (!cad) {
        return;
      }
      event.preventDefault();
      pushHash("#hero");
      select(cad, { panel: cad.hero, behavior: "smooth" });
    });
  }

  // Back / forward and typed hashes.
  window.addEventListener("hashchange", () => {
    const route = resolve(window.location.hash);
    if (!route) {
      return;
    }
    if (route.tab === activeTab && !route.panel) {
      return;
    }
    select(route.tab, { panel: route.panel, behavior: "smooth" });
  });

  // Mode changes (breakpoint, reduced motion): rebuild the active tab cleanly.
  const rebuild = () => {
    if (!activeTab) {
      return;
    }
    if (instance) {
      instance.destroy();
      instance = null;
    }
    tabs.forEach((tab) => {
      tab.saved = 0;
    });
    instance = build(activeTab);
    instance.setPosition(0);
    setHeaderHeight();
  };
  [reduceMotionQuery, desktopQuery].forEach((query) => {
    if (query.addEventListener) {
      query.addEventListener("change", rebuild);
    } else if (query.addListener) {
      query.addListener(rebuild);
    }
  });

  /* ---------- Start ---------- */

  try {
    // positions are managed here; the browser must not restore a stale offset on reload
    history.scrollRestoration = "manual";
  } catch (error) {
    /* ignore */
  }

  setHeaderHeight();
  const initialRoute = resolve(window.location.hash);
  activeTab = initialRoute ? initialRoute.tab : tabs[0];
  applyTabState();
  instance = build(activeTab);
  if (initialRoute) {
    if (initialRoute.panel) {
      instance.scrollToPanel(initialRoute.panel, "instant");
    } else {
      instance.setPosition(0);
    }
  }

  const refreshAll = () => {
    setHeaderHeight();
    if (instance) {
      instance.refresh();
    }
  };

  // The browser's own anchor jump can land after the first build; re-apply once on load
  // unless the visitor has already started scrolling.
  let interacted = false;
  ["wheel", "touchstart", "keydown", "pointerdown"].forEach((type) => {
    window.addEventListener(
      type,
      () => {
        interacted = true;
      },
      { once: true, passive: true }
    );
  });

  window.addEventListener("resize", () => {
    setHeaderHeight();
  });
  window.addEventListener("load", () => {
    refreshAll();
    if (initialRoute && !interacted && instance) {
      if (initialRoute.panel && initialRoute.tab === activeTab) {
        instance.scrollToPanel(initialRoute.panel, "instant");
      } else if (initialRoute.tab === activeTab) {
        instance.setPosition(0);
      }
    }
  });
  if (document.fonts) {
    if (document.fonts.ready) {
      document.fonts.ready.then(refreshAll);
    }
    // the web font can finish after the first ready promise resolved
    if (document.fonts.addEventListener) {
      document.fonts.addEventListener("loadingdone", refreshAll);
    }
  }
})();
