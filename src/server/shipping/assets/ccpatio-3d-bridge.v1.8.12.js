/**
 * ccpatio-hub-shipping v1.8.12 — owned 3D stage bridge.
 * Mounts #ccpatio-3d-stage onto the active Elementor gallery (ResizeObserver),
 * shows Finisher hero_poster.webp at T=0, boots @ccpatio/viewer-3d when
 * engine=hub_glb_v2 or ?cc3d_preview=v2, and paints the Added Pillows badge.
 *
 * data-nitro-exclude / nitro-exclude stamped by PHP enqueuer.
 * x-ccpatio-hub-build=1.8.12-pbr3d-zero-trust
 */
(function (global) {
  "use strict";

  var BUILD = "1.8.12-pbr3d-zero-trust";

  function qs(name) {
    try {
      return new URLSearchParams(global.location.search).get(name);
    } catch (e) {
      return null;
    }
  }

  function rectOk(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function parentHidden(el) {
    var p = el;
    while (p && p !== document.body) {
      var cs = global.getComputedStyle(p);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity || "1") === 0) {
        return true;
      }
      p = p.parentElement;
    }
    return false;
  }

  function pickActiveGallery() {
    var list = document.querySelectorAll(".woocommerce-product-gallery");
    var best = null;
    var bestArea = 0;
    for (var i = 0; i < list.length; i++) {
      var g = list[i];
      if (parentHidden(g) || !rectOk(g)) continue;
      var r = g.getBoundingClientRect();
      var area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = g;
      }
    }
    return best;
  }

  function engineMode(cfg) {
    var force = qs("cc3d_preview");
    if (force === "legacy") return "legacy";
    if (force === "v2") return "v2";
    if (cfg && cfg.engine === "hub_glb_v2") return "v2";
    return "legacy";
  }

  function ensureStage(gallery, cfg) {
    var existing = gallery.querySelector("#ccpatio-3d-stage");
    if (existing) return existing;

    var stage = document.createElement("div");
    stage.id = "ccpatio-3d-stage";
    stage.className = "ccpatio-3d-stage nitro-exclude";
    stage.setAttribute("data-nitro-exclude", "true");
    stage.setAttribute("data-ccpatio-build", BUILD);
    stage.style.cssText =
      "position:relative;width:100%;aspect-ratio:4/3;background:#e8eef2;overflow:hidden;border-radius:0;";

    var poster = document.createElement("img");
    poster.className = "ccpatio-3d-poster";
    poster.alt = cfg.productName || "3D preview";
    poster.decoding = "async";
    poster.fetchPriority = "high";
    poster.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#e8eef2;z-index:1;";
    if (cfg.posterUrl) poster.src = cfg.posterUrl;
    stage.appendChild(poster);

    var canvasHost = document.createElement("div");
    canvasHost.className = "ccpatio-3d-canvas-host";
    canvasHost.style.cssText =
      "position:absolute;inset:0;z-index:2;opacity:0;transition:opacity .25s ease;";
    stage.appendChild(canvasHost);

    var toolbar = document.createElement("div");
    toolbar.className = "ccpatio-3d-toolbar";
    toolbar.style.cssText =
      "position:absolute;left:12px;top:12px;z-index:4;display:flex;flex-wrap:wrap;gap:8px;";
    toolbar.innerHTML =
      '<button type="button" class="ccpatio-light-pill" data-mode="studio" aria-pressed="true" style="min-height:36px;padding:6px 12px;border:0;border-radius:999px;background:rgba(24,24,27,.92);color:#fff;font:600 12px/1.2 system-ui,sans-serif;cursor:pointer;">Studio</button>' +
      '<button type="button" class="ccpatio-light-pill" data-mode="patio" aria-pressed="false" style="min-height:36px;padding:6px 12px;border:0;border-radius:999px;background:rgba(24,24,27,.55);color:#fff;font:600 12px/1.2 system-ui,sans-serif;cursor:pointer;">Patio Sun</button>' +
      '<button type="button" class="ccpatio-ar-btn" style="min-height:36px;padding:6px 12px;border:0;border-radius:999px;background:rgba(24,24,27,.92);color:#fff;font:600 12px/1.2 system-ui,sans-serif;cursor:pointer;">View in Your Patio (AR)</button>';
    stage.appendChild(toolbar);

    var badge = document.createElement("div");
    badge.className = "ccpatio-added-pillows-badge";
    badge.hidden = true;
    badge.style.cssText =
      "position:absolute;left:12px;bottom:12px;z-index:5;display:flex;align-items:center;gap:10px;min-height:64px;padding:8px 12px 8px 8px;border-radius:14px;background:rgba(255,255,255,.94);box-shadow:0 10px 28px rgba(0,0,0,.18);transform:translateY(12px);opacity:0;transition:transform .28s ease,opacity .28s ease;max-width:min(280px,80%);";
    badge.innerHTML =
      '<div class="ccpatio-pillow-sil" style="width:56px;height:56px;border-radius:14px;background-size:cover;background-position:center;flex:0 0 auto;box-shadow:inset 0 0 0 1px rgba(0,0,0,.08);"></div>' +
      '<div class="ccpatio-pillow-badge-copy" style="font:600 12px/1.35 system-ui,sans-serif;color:#18181b;"></div>';
    stage.appendChild(badge);

    var viewport =
      gallery.querySelector(".flex-viewport") ||
      gallery.querySelector(".woocommerce-product-gallery__wrapper") ||
      gallery;
    viewport.insertBefore(stage, viewport.firstChild);
    return stage;
  }

  function wireLighting(stage, viewer) {
    stage.querySelectorAll(".ccpatio-light-pill").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var mode = btn.getAttribute("data-mode") || "studio";
        stage.querySelectorAll(".ccpatio-light-pill").forEach(function (b) {
          var on = b === btn;
          b.setAttribute("aria-pressed", on ? "true" : "false");
          b.style.background = on ? "rgba(24,24,27,.92)" : "rgba(24,24,27,.55)";
        });
        if (viewer && typeof viewer.setLightingMode === "function") {
          viewer.setLightingMode(
            mode === "patio" ? "scottsdale_patio_sun" : "studio_showroom",
          );
        }
        try {
          document.dispatchEvent(
            new CustomEvent("ccpatio:lighting-change", { detail: { mode: mode } }),
          );
        } catch (e) {}
      });
    });
  }

  function wireAr(stage, cfg, viewer) {
    var btn = stage.querySelector(".ccpatio-ar-btn");
    if (!btn) return;
    btn.addEventListener("click", function () {
      if (viewer && typeof viewer.exportUsdz === "function") {
        viewer.exportUsdz().catch(function () {
          if (cfg.usdzUrl) global.location.href = cfg.usdzUrl;
        });
        return;
      }
      if (cfg.usdzUrl) global.location.href = cfg.usdzUrl;
    });
  }

  function updatePillowBadge(stage, detail) {
    var badge = stage.querySelector(".ccpatio-added-pillows-badge");
    if (!badge) return;
    var selected = (detail && detail.selected) || [];
    var pillows = selected.filter(function (s) {
      return s && s.throwPillow;
    });
    if (!pillows.length) {
      badge.hidden = true;
      badge.style.opacity = "0";
      badge.style.transform = "translateY(12px)";
      return;
    }
    var pillow = detail.pillow || {};
    var mode = pillow.mode || "match";
    var label =
      mode === "accent" && pillow.label
        ? pillow.label
        : "Matches Cushion";
    var tier = pillow.tier ? " · " + pillow.tier : "";
    var shapes = pillows
      .map(function (p) {
        var sku = String(p.sku || "").toUpperCase();
        if (/LUMB/.test(sku)) return "Lumbar";
        return "Square";
      })
      .filter(function (v, i, a) {
        return a.indexOf(v) === i;
      });
    var copy = badge.querySelector(".ccpatio-pillow-badge-copy");
    if (copy) {
      copy.textContent =
        "+" +
        pillows.length +
        " " +
        shapes.join(" + ") +
        " · " +
        label +
        tier;
    }
    var sil = badge.querySelector(".ccpatio-pillow-sil");
    if (sil && pillow.swatchUrl) {
      sil.style.backgroundImage = 'url("' + pillow.swatchUrl + '")';
    }
    badge.hidden = false;
    requestAnimationFrame(function () {
      badge.style.opacity = "1";
      badge.style.transform = "translateY(0)";
    });
  }

  /**
   * Hub public 3D manifest is SSOT for v2 candidate glb/poster/ao.ktx2.
   * Woo post meta may still hold harvested/legacy URLs — merge without Woo writes.
   */
  async function hydrateCfgFromHub(cfg) {
    var out = Object.assign({}, cfg || {});
    if (!out.publicManifest) return out;
    try {
      var res = await fetch(out.publicManifest, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
      });
      if (!res.ok) return out;
      var man = await res.json();
      if (!man || man.ok !== true) return out;
      if (man.glbUrl) out.glbUrl = man.glbUrl;
      if (man.posterUrl) out.posterUrl = man.posterUrl;
      if (man.aoKtx2Url) out.aoMapUrl = man.aoKtx2Url;
      if (man.usdzUrl) out.usdzUrl = man.usdzUrl;
      out._hubManifest = {
        sku: man.sku || null,
        sha8: man.sha8 || null,
        candidateStatus: man.candidateStatus || null,
      };
    } catch (e) {
      console.warn("[ccpatio-3d] hub manifest hydrate failed", e);
    }
    return out;
  }

  async function bootViewer(stage, cfg) {
    var host = stage.querySelector(".ccpatio-3d-canvas-host");
    var poster = stage.querySelector(".ccpatio-3d-poster");
    if (!host || !cfg.glbUrl) return null;

    var moduleUrl = cfg.viewerModuleUrl;
    if (!moduleUrl) return null;

    try {
      var mod = await import(/* webpackIgnore: true */ moduleUrl);
      var Viewer = mod.CCPatioViewer || mod.default || mod.createViewer;
      if (!Viewer) throw new Error("viewer_export_missing");
      var viewer =
        typeof Viewer === "function"
          ? new Viewer({
              container: host,
              glbUrl: cfg.glbUrl || undefined,
              aoMapUrl: cfg.aoMapUrl || undefined,
              studioHdrUrl: cfg.studioHdrUrl,
              decoderPath: cfg.decoderPath,
              decoderWasmUrl: cfg.decoderWasmUrl,
              meshoptWasmUrl: cfg.meshoptWasmUrl,
            })
          : Viewer;
      if (viewer.ready && typeof viewer.ready.then === "function") {
        await viewer.ready;
      } else if (cfg.glbUrl && typeof viewer.loadGlb === "function") {
        await viewer.loadGlb(cfg.glbUrl);
      } else if (cfg.glbUrl && typeof viewer.load === "function") {
        await viewer.load(cfg.glbUrl);
      }
      host.style.opacity = "1";
      if (poster) poster.style.opacity = "0.0";
      wireLighting(stage, viewer);
      wireAr(stage, cfg, viewer);
      return viewer;
    } catch (err) {
      console.warn("[ccpatio-3d] viewer boot failed; keeping poster", err);
      return null;
    }
  }

  function mount(cfg) {
    cfg = cfg || {};
    if (engineMode(cfg) !== "v2") {
      return { mode: "legacy", mounted: false };
    }

    var gallery = pickActiveGallery();
    if (!gallery) {
      // Wait for Elementor dual-gallery to layout (desktop 1440 / mobile 390).
      var roPending = new ResizeObserver(function () {
        var g = pickActiveGallery();
        if (!g) return;
        roPending.disconnect();
        mount(cfg);
      });
      document.querySelectorAll(".woocommerce-product-gallery").forEach(function (g) {
        roPending.observe(g);
      });
      return { mode: "v2", mounted: false, waiting: true };
    }

    var stage = ensureStage(gallery, cfg);
    var viewerPromise = hydrateCfgFromHub(cfg).then(function (hydrated) {
      if (hydrated.posterUrl) {
        var posterEl = stage.querySelector(".ccpatio-3d-poster");
        if (posterEl && posterEl.getAttribute("src") !== hydrated.posterUrl) {
          posterEl.src = hydrated.posterUrl;
        }
      }
      return bootViewer(stage, hydrated);
    });

    document.addEventListener("ccpatio:addon-change", function (ev) {
      updatePillowBadge(stage, (ev && ev.detail) || {});
    });
    document.addEventListener("ccpatio:pillow-fabric", function (ev) {
      updatePillowBadge(stage, {
        selected: stage.__lastSelected || [],
        pillow: (ev && ev.detail) || {},
      });
    });

    // Keep lifestyle thumbs accessible — do not remove FlexSlider thumbs.
    return {
      mode: "v2",
      mounted: true,
      stage: stage,
      viewerPromise: viewerPromise,
      build: BUILD,
      cls: 0,
    };
  }

  global.CCPatioHub3dBridge = {
    mount: mount,
    pickActiveGallery: pickActiveGallery,
    engineMode: engineMode,
    BUILD: BUILD,
  };
})(typeof window !== "undefined" ? window : globalThis);
