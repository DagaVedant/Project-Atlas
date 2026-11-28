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
  const smooth = (t) => t * t * (3 - 2 * t);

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

  // Elements that already faded in once never hide again (tab switches, rebuilds).
  const revealed = new WeakSet();

  // Phone reveals. Hidden states are applied here (JS only) and always removed again.
  // Returns a dispose function that restores every element.
  const setupVerticalReveals = (tab) => {
    const noop = () => {};
    if (!("IntersectionObserver" in window) || !Element.prototype.animate) {
      return noop;
    }

    const ease = "cubic-bezier(0.22, 1, 0.36, 1)";
    const pending = new Set();
    const running = new Set();

    const targets = Array.from(
      tab.el.querySelectorAll(".panel:not(.hero-panel) .section-head, .plate")
    ).filter((el) => !revealed.has(el));
    if (!targets.length) {
      return noop;
    }

    const finish = (el) => {
      el.style.opacity = "";
      el.style.transform = "";
      pending.delete(el);
    };

    const reveal = (el, animate) => {
      if (revealed.has(el)) {
        return;
      }
      revealed.add(el);
      observer.unobserve(el);

      if (!animate) {
        finish(el);
        return;
      }

      const anim = el.animate(
        [
          { opacity: 0, transform: "translateY(18px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 520, easing: ease, fill: "both" }
      );
      running.add(anim);
      anim.onfinish = () => {
        finish(el);
        anim.cancel();
        running.delete(anim);
      };
    };

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            reveal(entry.target, true);
          } else if (entry.boundingClientRect.top < 0 && entry.boundingClientRect.height > 0) {
            // already scrolled past (e.g. restored scroll position): never leave it hidden
            reveal(entry.target, false);
          }
        });
      },
      { rootMargin: "0px 0px -12% 0px", threshold: 0 }
    );

    targets.forEach((el) => {
      el.style.opacity = "0";
      el.style.transform = "translateY(18px)";
      pending.add(el);
      observer.observe(el);
    });

    // Anything sitting in the last stretch of the page can never cross the observer margin.
    const flushAtBottom = () => {
      if (tab.el.hidden) {
        return;
      }
      const atBottom =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      if (atBottom) {
        Array.from(pending).forEach((el) => reveal(el, true));
      }
    };
    window.addEventListener("scroll", flushAtBottom, { passive: true });
    window.addEventListener("resize", flushAtBottom);
    window.addEventListener("load", flushAtBottom);

    return () => {
      window.removeEventListener("scroll", flushAtBottom);
      window.removeEventListener("resize", flushAtBottom);
      window.removeEventListener("load", flushAtBottom);
      observer.disconnect();
      running.forEach((anim) => anim.cancel());
      running.clear();
      Array.from(pending).forEach(finish);
    };
  };

  const buildVertical = (tab, withMotion) => {
    document.body.classList.remove("js-horizontal");
    const { hero } = tab;
    const cleanups = [];
    if (window.AtlasRover) {
      window.AtlasRover.reset(); // no hand-off in the plain page: full rover motion
    }

    if (withMotion) {
      cleanups.push(setupVerticalReveals(tab));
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

    const getDistance = () => Math.max(0, track.scrollWidth - window.innerWidth);
    // Hero -> chassis hand-off takes about half a viewport of scroll (CAD tab only).
    const getBridge = () => (hero ? Math.round(window.innerHeight * 0.5) : 0);
    const headerOffset = () => (header ? header.offsetHeight : 0);

    // Layout box of an element relative to the shell. Uses offset* so current transforms
    // (track travel, hero tweens, panel scaling) never leak into the measurement.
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

    // Per-panel stage motion, driven by the panel's distance from the viewport centre.
    // Only transform and opacity are touched, on elements the hero bridge does not use
    // (figure.plate and the span inside each title).
    const stages = panels.map((panel) => ({
      panel,
      title: panel.querySelector(".section-head > span"),
      plates: Array.from(panel.querySelectorAll(".plate")),
    }));

    const applyStageMotion = () => {
      const vw = window.innerWidth || 1;
      const trackX = Number(gsap.getProperty(track, "x")) || 0;

      stages.forEach(({ panel, title, plates }) => {
        // d > 0: panel approaching from the right; d < 0: panel leaving to the left
        const d = (panel.offsetLeft + trackX) / vw;
        let scale = 1;
        let alpha = 1;
        let titleAlpha = 1;
        let titleX = 0;

        if (d > 0) {
          const p = 1 - clamp(d, 0, 1);
          const e = smooth(p);
          scale = 0.86 + 0.14 * e;
          alpha = 0.12 + 0.88 * e;
          // the title settles ahead of its drawing
          const t = smooth(clamp(p / 0.7, 0, 1));
          titleAlpha = t;
          titleX = (1 - t) * 40;
        } else if (d < 0) {
          const u = clamp(-d, 0, 1);
          const e = smooth(u);
          scale = 1 - 0.06 * e;
          alpha = 1 - 0.75 * e;
          const t = smooth(clamp(u / 0.6, 0, 1));
          titleAlpha = 1 - t;
          titleX = -24 * t;
        }

        const plateTransform = scale >= 0.9995 ? "" : `scale(${scale.toFixed(4)})`;
        const plateOpacity = alpha >= 0.9995 ? "" : alpha.toFixed(3);
        plates.forEach((plate) => {
          plate.style.transform = plateTransform;
          plate.style.opacity = plateOpacity;
        });

        if (title) {
          title.style.transform = Math.abs(titleX) < 0.05 ? "" : `translateX(${titleX.toFixed(2)}px)`;
          title.style.opacity = titleAlpha >= 0.9995 ? "" : titleAlpha.toFixed(3);
        }
      });
    };

    const clearStageMotion = () => {
      stages.forEach(({ title, plates }) => {
        plates.forEach((plate) => {
          plate.style.transform = "";
          plate.style.opacity = "";
        });
        if (title) {
          title.style.transform = "";
          title.style.opacity = "";
        }
      });
    };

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
        const heroHeadline = hero.querySelector(".hero-headline");
        const heroPatch = hero.querySelector(".hero-patch-wrap");
        const heroRoverWrap = hero.querySelector(".hero-rover-wrap");
        const heroRover = hero.querySelector(".hero-rover");

        const chassisPanel = panels[0];
        const chassisTitle = chassisPanel.querySelector(".section-head");
        const chassisLink = chassisPanel.querySelector(".plate-link");
        const chassisImg = chassisPanel.querySelector("img");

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
          // hero leaves: headline first and fastest, patch right behind it
          .to(
            heroHeadline,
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
          // the white sheet fades up behind the arriving rover
          .fromTo(
            chassisLink,
            { autoAlpha: 0 },
            { autoAlpha: 1, ease: "power1.inOut", duration: 0.5 },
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
      }

      /* ---------- Horizontal travel ---------- */

      const horizontalTween = gsap.to(track, {
        x: () => -getDistance(),
        ease: "none",
        onUpdate: applyStageMotion,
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

    listenST("refresh", applyStageMotion);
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
      applyStageMotion();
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

    const scrollToPanel = (panel, behavior) => {
      if (panel === hero) {
        jump(pinST.start, behavior);
        return;
      }
      const distance = getDistance();
      if (distance <= 0) {
        panel.scrollIntoView({ behavior, block: "start" });
        return;
      }
      const shift = clamp(panel.offsetLeft, 0, distance);
      const destination = travelST.start + (shift / distance) * (travelST.end - travelST.start);
      jump(destination, behavior);
    };

    listen(track, "focusin", (event) => {
      const focusedPanel = event.target.closest(".panel");
      if (!focusedPanel) {
        return;
      }
      const rect = focusedPanel.getBoundingClientRect();
      if (rect.left < 0 || rect.right > window.innerWidth) {
        scrollToPanel(focusedPanel, "smooth");
      }
    });

    // Pin distances must be right from the first frame of the tab.
    ScrollTrigger.refresh();
    applyStageMotion();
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
        clearStageMotion();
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
    return buildVertical(tab, !reduceMotionQuery.matches && Boolean(window.gsap));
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
