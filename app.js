/**
 * 低調走過 (Deediao) — 靜謐書齋風個人知識庫與電子報前端引擎 (零外部框架依賴)
 * 支援：Hash 路由、內建 Markdown + Wiki-links 雙向連結解析、文章目錄生成、全站搜尋、Google Apps Script 電子報訂閱。
 */
(function () {
  "use strict";

  let CONFIG = window.SITE_CONFIG;
  const IS_LOCAL_HOST =
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1" ||
    window.location.hostname === "::1";
  const LIVE_DATA_ENDPOINT = (CONFIG && CONFIG.liveDataEndpoint) || "";
  function detectGithubRepo() {
    if (CONFIG && typeof CONFIG.githubRepo === "string" && CONFIG.githubRepo.includes("/")) {
      return CONFIG.githubRepo.trim();
    }
    const hn = window.location.hostname || "";
    if (hn.endsWith(".github.io")) {
      const owner = hn.slice(0, -".github.io".length);
      const seg = (window.location.pathname || "/").split("/").filter(Boolean)[0];
      if (owner && seg && !seg.endsWith(".html")) {
        return `${owner}/${seg}`;
      }
    }
    return "deediaoyeh/personal-site";
  }
  const GITHUB_REPO = detectGithubRepo();
  const GITHUB_REF_URL = `https://api.github.com/repos/${GITHUB_REPO}/git/ref/heads/main`;

  const state = {
    manifest: null,
    contentCache: new Map(),
    liveSha: null,
    liveRawBase: null,
    liveThemeBlobUrl: null,
    essayTag: "全部",
    essaySort: localStorage.getItem("warmcraft_sort_essay") || "date-desc",
    workshopTag: "全部",
    workshopSort: localStorage.getItem("warmcraft_sort_workshop") || "date-desc",
    noteStage: "全部",
    noteTag: "全部",
    noteSort: localStorage.getItem("warmcraft_sort_note") || "date-desc",
    letterSort: localStorage.getItem("warmcraft_sort_letter") || "date-desc",
    theme: localStorage.getItem("warmcraft_theme") || "paper"
  };

  const SORT_OPTIONS = {
    essay: [
      { value: "date-desc", label: "最新張貼（由新到舊）" },
      { value: "date-asc", label: "最早張貼（由舊到新）" },
      { value: "read-desc", label: "深度長讀（閱讀時間由長到短）" },
      { value: "read-asc", label: "快速閱讀（閱讀時間由短到長）" },
      { value: "title-asc", label: "標題排序（A → Z / 筆畫）" }
    ],
    note: [
      { value: "date-desc", label: "最新張貼（由新到舊）" },
      { value: "date-asc", label: "最早張貼（由舊到新）" },
      { value: "stage-desc", label: "成熟度優先（常青 → 整理中 → 萌芽）" },
      { value: "read-desc", label: "內容深度（閱讀時間由長到短）" },
      { value: "title-asc", label: "標題排序（A → Z / 筆畫）" }
    ],
    workshop: [
      { value: "date-desc", label: "最新張貼（由新到舊）" },
      { value: "date-asc", label: "最早張貼（由舊到新）" },
      { value: "read-desc", label: "課程深度（閱讀時間由長到短）" },
      { value: "read-asc", label: "快速瀏覽（閱讀時間由短到長）" },
      { value: "title-asc", label: "標題排序（A → Z / 筆畫）" }
    ],
    letter: [
      { value: "date-desc", label: "最新出刊（由新到舊）" },
      { value: "date-asc", label: "最早出刊（由舊到新）" },
      { value: "issue-desc", label: "期數由新到舊（№ 大 → 小）" },
      { value: "issue-asc", label: "期數由舊到新（№ 小 → 大）" }
    ]
  };

  function parseReadMinutes(item) {
    const m = String(item?.readingTime || "").match(/\d+/);
    return m ? Number(m[0]) : 1;
  }

  function compareDateDesc(a, b) {
    const d = String(b?.date || "").localeCompare(String(a?.date || ""));
    if (d !== 0) return d;
    return String(b?.slug || "").localeCompare(String(a?.slug || ""), undefined, { numeric: true });
  }

  function sortItems(list, mode, respectPinned = true) {
    const arr = [...(list || [])];
    const stageRank = { evergreen: 3, budding: 2, seedling: 1 };
    arr.sort((a, b) => {
      if (respectPinned) {
        const pinDiff = (b?.pinned ? 1 : 0) - (a?.pinned ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
      }
      switch (mode) {
        case "date-asc":
          return -compareDateDesc(a, b);
        case "read-desc":
          return parseReadMinutes(b) - parseReadMinutes(a) || compareDateDesc(a, b);
        case "read-asc":
          return parseReadMinutes(a) - parseReadMinutes(b) || compareDateDesc(a, b);
        case "stage-desc":
          return (stageRank[b.stage] || 0) - (stageRank[a.stage] || 0) || compareDateDesc(a, b);
        case "issue-desc":
          return (Number(b.issue) || 0) - (Number(a.issue) || 0) || compareDateDesc(a, b);
        case "issue-asc":
          return (Number(a.issue) || 0) - (Number(b.issue) || 0) || -compareDateDesc(a, b);
        case "title-asc":
          return String(a.title || "").localeCompare(String(b.title || ""), "zh-Hant", { numeric: true });
        case "date-desc":
        default:
          return compareDateDesc(a, b);
      }
    });
    return arr;
  }

  function renderSortBarHtml(kind, currentSort, count) {
    const opts = SORT_OPTIONS[kind] || SORT_OPTIONS.essay;
    return `
      <div class="list-sort-bar">
        <span class="list-count mono-label">共 ${count} 篇</span>
        <label class="sort-control">
          <span class="mono-label sort-label">排序方式</span>
          <select class="sort-select" data-sort-kind="${kind}" aria-label="文章排序方式">
            ${opts
              .map(
                (o) =>
                  `<option value="${escapeHtml(o.value)}" ${currentSort === o.value ? "selected" : ""}>${escapeHtml(o.label)}</option>`
              )
              .join("")}
          </select>
        </label>
      </div>
    `;
  }

  const STAGE_LABELS = {
    evergreen: "常青 · Evergreen",
    budding: "整理中 · Budding",
    seedling: "萌芽 · Seedling"
  };

  const TYPE_LABELS = {
    essay: "長文 · Essay",
    note: "筆記 · Note",
    workshop: "低調上課中 · Workshop",
    letter: "電子報 · Letter"
  };

  // =========================================================================
  // 初始化
  // =========================================================================
  function applyLiveThemeCss(cssText) {
    if (!cssText) return;
    try {
      if (state.liveThemeBlobUrl) {
        URL.revokeObjectURL(state.liveThemeBlobUrl);
      }
      const blob = new Blob([cssText], { type: "text/css" });
      const blobUrl = URL.createObjectURL(blob);
      state.liveThemeBlobUrl = blobUrl;
      let link = document.getElementById("live-theme-override");
      if (!link) {
        link = document.createElement("link");
        link.id = "live-theme-override";
        link.rel = "stylesheet";
        document.head.appendChild(link);
      }
      link.href = blobUrl;
    } catch (_) {
      // 略過，保留原有樣式
    }
  }

  async function fetchLatestShaFromGitHub(signal) {
    const res = await fetch(`${GITHUB_REF_URL}?t=${Date.now()}`, {
      cache: "no-store",
      headers: { Accept: "application/vnd.github+json" },
      signal
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.object?.sha || null;
  }

  async function fetchLiveDataFromGitHub(signal, knownSha) {
    const sha = knownSha || (await fetchLatestShaFromGitHub(signal));
    if (!sha) return null;
    const rawBase = `https://raw.githubusercontent.com/${GITHUB_REPO}/${sha}`;
    const [cfgRes, themeRes, manifestRes] = await Promise.all([
      fetch(`${rawBase}/site.config.js`, { cache: "no-store", signal }),
      fetch(`${rawBase}/theme.custom.css`, { cache: "no-store", signal }),
      fetch(`${rawBase}/content/manifest.json`, { cache: "no-store", signal })
    ]);

    let config = null;
    if (cfgRes.ok) {
      const cfgRaw = await cfgRes.text();
      const m = cfgRaw.match(/window\.SITE_CONFIG\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
      if (m) config = JSON.parse(m[1]);
    }
    const themeCss = themeRes.ok ? await themeRes.text() : "";
    const manifest = manifestRes.ok ? await manifestRes.json() : null;
    return { ok: true, sha, rawBase, config, themeCss, manifest };
  }

  async function fetchLiveDataSnapshot(knownSha) {
    if (IS_LOCAL_HOST) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      // 直接透過 GitHub 最新 Commit SHA + 不可變 raw URL 拉取（0 秒快取延遲）
      const ghSnap = await fetchLiveDataFromGitHub(ctrl.signal, knownSha);
      if (ghSnap && ghSnap.manifest) return ghSnap;
      return null;
    } catch (_) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  let liveCheckInFlight = false;
  async function checkLiveUpdatesSilently() {
    if (IS_LOCAL_HOST || document.hidden || liveCheckInFlight) return;
    liveCheckInFlight = true;
    try {
      const sha = await fetchLatestShaFromGitHub();
      if (!sha || (state.liveSha && sha === state.liveSha)) return;

      // 直接複用已取得的 sha，省去重複請求 GitHub ref API
      const snap = await fetchLiveDataSnapshot(sha);
      if (!snap) return;
      state.liveSha = snap.sha;
      state.liveRawBase = snap.rawBase || null;
      if (snap.config) {
        window.SITE_CONFIG = snap.config;
        CONFIG = snap.config;
      }
      if (snap.themeCss) {
        applyLiveThemeCss(snap.themeCss);
      }
      if (snap.manifest) {
        state.manifest = snap.manifest;
        state.contentCache.clear();
        writeManifestCache(snap.manifest, snap.config || CONFIG, state.liveSha, state.liveRawBase);
      }
      renderShellChrome();
      await handleRoute(false);
    } catch (_) {
      // 離線或暫時無回應時靜默忽略
    } finally {
      liveCheckInFlight = false;
    }
  }

  async function refreshLatestSiteConfig() {
    try {
      const bust = Date.now();
      const customThemeLink = document.querySelector('link[href*="./theme.custom.css"]');
      if (customThemeLink) {
        customThemeLink.href = `./theme.custom.css?t=${bust}`;
      }
      const cfgRes = await fetch(`./site.config.js?t=${bust}`, { cache: "no-store" });
      if (cfgRes.ok) {
        const raw = await cfgRes.text();
        const m = raw.match(/window\.SITE_CONFIG\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
        if (m) {
          const parsed = JSON.parse(m[1]);
          window.SITE_CONFIG = parsed;
          CONFIG = parsed;
        }
      }
    } catch (_) {
      // 保留初始載入之 window.SITE_CONFIG
    }
  }

  const MANIFEST_CACHE_KEY = "warmcraft_manifest_cache_v1";

  function readManifestCache() {
    try {
      const raw = localStorage.getItem(MANIFEST_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.manifest && Array.isArray(parsed.manifest.items)) {
        return parsed;
      }
    } catch (_) {}
    return null;
  }

  function writeManifestCache(manifest, config, sha, rawBase) {
    try {
      localStorage.setItem(
        MANIFEST_CACHE_KEY,
        JSON.stringify({
          savedAt: Date.now(),
          sha: sha || "",
          rawBase: rawBase || "",
          manifest,
          config: config || null
        })
      );
    } catch (_) {}
  }

  async function syncLiveSnapshotInBackground() {
    if (IS_LOCAL_HOST) return;
    try {
      const liveSnap = await fetchLiveDataSnapshot();
      if (!liveSnap || !liveSnap.manifest) return;
      const prevUpdated = state.manifest?.updatedAt || "";
      const nextUpdated = liveSnap.manifest?.updatedAt || "";
      const shaChanged = Boolean(liveSnap.sha && liveSnap.sha !== state.liveSha);
      const manifestChanged = nextUpdated !== prevUpdated || (liveSnap.manifest.count !== state.manifest?.count);
      state.liveSha = liveSnap.sha || state.liveSha;
      state.liveRawBase = liveSnap.rawBase || state.liveRawBase;
      if (liveSnap.config) {
        window.SITE_CONFIG = liveSnap.config;
        CONFIG = liveSnap.config;
      }
      if (liveSnap.themeCss) {
        applyLiveThemeCss(liveSnap.themeCss);
      }
      if (manifestChanged || shaChanged) {
        state.manifest = liveSnap.manifest;
        state.contentCache.clear();
        writeManifestCache(liveSnap.manifest, liveSnap.config || CONFIG, state.liveSha, state.liveRawBase);
        renderShellChrome();
        await handleRoute(false);
      } else {
        writeManifestCache(state.manifest, liveSnap.config || CONFIG, state.liveSha, state.liveRawBase);
      }
    } catch (_) {}
  }

  async function init() {
    applyTheme(state.theme);
    // 先以現有 SITE_CONFIG 零延遲渲染導覽列品牌與頁尾，避免網路請求期間閃現預設字樣
    if (CONFIG && CONFIG.brand) {
      renderShellChrome();
    }
    bindGlobalEvents();

    // 1. Stale-While-Revalidate：優先以本機快取或同源 CDN 秒開畫面（不再阻塞等待 GitHub API 5 秒）
    const cachedSnap = !IS_LOCAL_HOST ? readManifestCache() : null;
    let renderedFromCache = false;
    if (cachedSnap && cachedSnap.manifest) {
      state.manifest = cachedSnap.manifest;
      state.liveSha = cachedSnap.sha || null;
      state.liveRawBase = cachedSnap.rawBase || null;
      if (cachedSnap.config) {
        window.SITE_CONFIG = cachedSnap.config;
        CONFIG = cachedSnap.config;
        renderShellChrome();
      }
      renderedFromCache = true;
      await handleRoute(true);
    }

    try {
      if (!renderedFromCache || IS_LOCAL_HOST) {
        if (IS_LOCAL_HOST) {
          await refreshLatestSiteConfig();
          renderShellChrome();
        }
        const res = await fetch(`./content/manifest.json${IS_LOCAL_HOST ? `?t=${Date.now()}` : ""}`, {
          cache: IS_LOCAL_HOST ? "no-store" : "default"
        });
        if (!res.ok) throw new Error("無法讀取內容索引檔");
        state.manifest = await res.json();
        if (!IS_LOCAL_HOST) {
          writeManifestCache(state.manifest, CONFIG, state.liveSha, state.liveRawBase);
        }
        await handleRoute(true);
      } else {
        // 已有快取畫面：背景順手檢查同源 manifest 是否有新 build（不阻塞首屏，略過 CDN 舊快取）
        fetch(`./content/manifest.json?t=${Date.now()}`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then((fresh) => {
            if (fresh && fresh.updatedAt && fresh.updatedAt !== state.manifest?.updatedAt) {
              state.manifest = fresh;
              state.contentCache.clear();
              writeManifestCache(fresh, CONFIG, state.liveSha, state.liveRawBase);
              handleRoute(false);
            }
          })
          .catch(() => {});
      }

      // 2. 公開站點：背景向 GitHub API 檢查最新 Commit，切回分頁／視窗立即同步、每 15 秒輕量輪詢
      if (!IS_LOCAL_HOST) {
        syncLiveSnapshotInBackground();
        document.addEventListener("visibilitychange", () => {
          if (!document.hidden) checkLiveUpdatesSilently();
        });
        window.addEventListener("focus", () => {
          if (!document.hidden) checkLiveUpdatesSilently();
        });
        setInterval(checkLiveUpdatesSilently, 15000);
      }
    } catch (err) {
      if (renderedFromCache) return;
      document.getElementById("app-main").innerHTML = `
        <div class="page-header">
          <span class="section-kicker mono-label">LOCAL SERVER NOTICE</span>
          <h1 class="page-title">請透過本機伺服器開啟預覽</h1>
          <p class="page-desc">瀏覽器基於安全限制無法直接以 <code>file://</code> 讀取 Markdown 檔案。請雙擊資料夾內的 <code>start.command</code>，或執行 <code>python3 -m http.server 8788</code> 開啟。</p>
        </div>
      `;
    }
  }

  function renderShellChrome() {
    document.title = CONFIG.brand.studioTitle;
    document.getElementById("brand-name").textContent = CONFIG.brand.name;
    document.getElementById("brand-latin").textContent = CONFIG.brand.latinName;

    // 顯示受雙重驗證 (2FA) 保護之「編輯工作台」入口（未授權訪客點入將被雙重認證閘門攔截）
    const studioLink = document.getElementById("local-studio-link");
    if (studioLink) {
      studioLink.hidden = false;
    }

    const year = new Date().getFullYear();
    document.getElementById("footer-colophon").textContent =
      `© ${CONFIG.brand.since}–${year} ${CONFIG.brand.name} (${CONFIG.brand.latinName}). 以靜謐書齋風格打造，內容以純文字 Markdown 長期保存。`;

    const linksWrap = document.getElementById("footer-links");
    linksWrap.innerHTML =
      CONFIG.links
        .filter((l) => l.url)
        .map((l) => {
          const external = l.url.startsWith("http") ? ' target="_blank" rel="noopener noreferrer"' : "";
          return `<a href="${escapeHtml(l.url)}"${external}>${escapeHtml(l.label)}</a>`;
        })
        .join("") + `<a href="./studio.html" title="開啟作者編輯工作台">工作台</a>`;

    renderSiteMarquee(CONFIG.marquee);
    initPublicVisitorCounter();
  }

  let visitorCountLoaded = false;

  function formatVisitorNumber(num) {
    const n = Math.max(0, Math.floor(Number(num) || 0));
    if (n < 10) return `0${n}`;
    return n.toLocaleString("en-US");
  }

  function renderVisitorCountValue(num) {
    const el = document.getElementById("brand-visitor-num");
    if (!el) return;
    el.textContent = formatVisitorNumber(num);
  }

  function initPublicVisitorCounter() {
    try {
      const cached = localStorage.getItem("warmcraft_visitor_count");
      if (cached !== null && cached !== "") {
        renderVisitorCountValue(Number(cached));
      }
    } catch (_) {}

    if (visitorCountLoaded) return;
    const scriptUrl = (CONFIG?.newsletter?.googleScriptUrl || "").trim();
    if (!scriptUrl) return;
    visitorCountLoaded = true;

    fetch(scriptUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "get_public_visitor_count" })
    })
      .then((r) => r.json())
      .then((res) => {
        if (res && res.ok && typeof res.uniqueVisitors === "number") {
          renderVisitorCountValue(res.uniqueVisitors);
          try {
            localStorage.setItem("warmcraft_visitor_count", String(res.uniqueVisitors));
          } catch (_) {}
        }
      })
      .catch(() => {});
  }

  function renderSiteMarquee(marqueeCfg) {
    const box = document.getElementById("site-marquee");
    if (!box) return;
    const cfg = marqueeCfg && typeof marqueeCfg === "object" ? marqueeCfg : {};
    const items = Array.isArray(cfg.items)
      ? cfg.items.filter((it) => it && String(it.text || "").trim())
      : [];
    if (!cfg.enabled || !items.length) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }

    const dur = Math.min(90, Math.max(8, Number(cfg.speedSec) || 24));
    const safeHref = (rawUrl) => {
      const u = String(rawUrl || "").trim();
      if (!u) return "";
      if (/^(https?:\/\/|#|\/|\.\/|mailto:)/i.test(u)) return u;
      return "";
    };

    const htmlItems = items
      .map((it) => {
        const txt = escapeHtml(String(it.text || "").trim());
        const href = safeHref(it.url);
        if (!href) {
          return `<span class="site-marquee-item">${txt}</span>`;
        }
        const ext = /^https?:\/\//i.test(href) ? ' target="_blank" rel="noopener noreferrer"' : "";
        return `<a href="${escapeHtml(href)}" class="site-marquee-item"${ext}>${txt}</a>`;
      })
      .join('<span class="site-marquee-sep" aria-hidden="true">·</span>');

    box.style.setProperty("--marquee-duration", `${dur}s`);
    box.innerHTML = `<div class="site-marquee-track">${htmlItems}</div>`;
    box.hidden = false;
  }

  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("warmcraft_theme", theme);
    const label = document.getElementById("theme-toggle-label");
    if (label) {
      label.textContent = theme === "paper" ? "夜讀" : "晨讀";
    }
  }

  // =========================================================================
  // 路由控制
  // =========================================================================
  async function handleRoute(shouldScrollTop = true) {
    const hash = window.location.hash || "#/";
    const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    const route = parts[0] || "home";
    const slug = parts[1] || null;

    // 更新導覽列選取態
    document.querySelectorAll(".nav-link").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.route === route);
    });

    // 重設閱讀進度條
    const progressEl = document.getElementById("reading-progress");
    progressEl.style.width = "0%";

    const mainEl = document.getElementById("app-main");

    if (route === "home") {
      renderHome(mainEl);
    } else if (route === "essays" && !slug) {
      renderEssaysList(mainEl);
    } else if (route === "essays" && slug) {
      await renderDetail(mainEl, "essay", slug);
    } else if (route === "notes" && !slug) {
      renderNotesList(mainEl);
    } else if (route === "notes" && slug) {
      await renderDetail(mainEl, "note", slug);
    } else if (route === "workshops" && !slug) {
      renderWorkshopsList(mainEl);
    } else if (route === "workshops" && slug) {
      await renderDetail(mainEl, "workshop", slug);
    } else if (route === "letters" && !slug) {
      renderLettersList(mainEl);
    } else if (route === "letters" && slug) {
      await renderDetail(mainEl, "letter", slug);
    } else if (route === "about") {
      renderAbout(mainEl);
    } else {
      renderHome(mainEl);
    }

    if (shouldScrollTop) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
    bindNewsletterForms();
    schedulePageviewBeacon(route, slug);
  }

  // =========================================================================
  // 輕量無痕點閱與「真實畫面停留時間」追蹤（自動扣除切出分頁／閒置發呆秒數）
  // =========================================================================
  let lastTrackedRoute = "";
  let beaconTimer = null;
  let activeVisit = null; // { visitId, scriptUrl, accumulatedMs, visibleSince, lastInteractionAt, lastSentSec }
  let engagementLifecycleBound = false;

  function getAnonVisitorHash() {
    try {
      const key = "deediao_anon_vid";
      let vid = sessionStorage.getItem(key);
      if (!vid) {
        vid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
        sessionStorage.setItem(key, vid);
      }
      return vid;
    } catch (_) {
      return "anon";
    }
  }

  function computeActiveDwellSeconds() {
    if (!activeVisit) return 0;
    let totalMs = activeVisit.accumulatedMs;
    if (activeVisit.visibleSince > 0 && !document.hidden) {
      const now = Date.now();
      // 單段連續無滾動／滑鼠互動最多計入 180 秒，避免開著分頁離開座位造成虛胖停留時間
      const rawStretch = now - activeVisit.visibleSince;
      const idleGap = now - activeVisit.lastInteractionAt;
      const effectiveStretch = idleGap > 180000 ? Math.max(0, rawStretch - (idleGap - 180000)) : rawStretch;
      totalMs += Math.max(0, effectiveStretch);
    }
    return Math.min(1800, Math.round(totalMs / 1000));
  }

  function flushCurrentVisitDwell(useBeaconApi) {
    if (!activeVisit || !activeVisit.visitId || !activeVisit.scriptUrl) return;
    const sec = computeActiveDwellSeconds();
    if (sec < 3 || sec <= activeVisit.lastSentSec) return;
    activeVisit.lastSentSec = sec;

    const bodyStr = JSON.stringify({
      action: "pageview_engagement",
      visitId: activeVisit.visitId,
      dwellSec: sec
    });

    if (useBeaconApi && navigator.sendBeacon) {
      try {
        const blob = new Blob([bodyStr], { type: "text/plain;charset=utf-8" });
        navigator.sendBeacon(activeVisit.scriptUrl, blob);
        return;
      } catch (_) {}
    }

    fetch(activeVisit.scriptUrl, {
      method: "POST",
      mode: "no-cors",
      keepalive: true,
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: bodyStr
    }).catch(() => {});
  }

  function bindEngagementLifecycleOnce() {
    if (engagementLifecycleBound) return;
    engagementLifecycleBound = true;

    const markInteraction = () => {
      if (activeVisit) activeVisit.lastInteractionAt = Date.now();
    };
    window.addEventListener("scroll", markInteraction, { passive: true });
    window.addEventListener("pointerdown", markInteraction, { passive: true });
    window.addEventListener("keydown", markInteraction, { passive: true });

    document.addEventListener("visibilitychange", () => {
      if (!activeVisit) return;
      if (document.hidden) {
        const now = Date.now();
        if (activeVisit.visibleSince > 0) {
          const stretch = Math.min(180000, Math.max(0, now - activeVisit.visibleSince));
          activeVisit.accumulatedMs += stretch;
          activeVisit.visibleSince = 0;
        }
        flushCurrentVisitDwell(true);
      } else {
        activeVisit.visibleSince = Date.now();
        activeVisit.lastInteractionAt = Date.now();
      }
    });

    window.addEventListener("pagehide", () => {
      flushCurrentVisitDwell(true);
    });

    // 閱讀中每 30 秒檢查一次：若累積停留有顯著增加（>= 25 秒差距）則自動回報階段停留秒數
    setInterval(() => {
      if (!document.hidden && activeVisit) {
        const sec = computeActiveDwellSeconds();
        if (sec - activeVisit.lastSentSec >= 25) {
          flushCurrentVisitDwell(false);
        }
      }
    }, 30000);
  }

  function classifyReferrer() {
    const ref = document.referrer || "";
    if (!ref) return "直接造訪 (Direct)";
    try {
      const host = new URL(ref).hostname.toLowerCase().replace(/^www\./, "");
      if (host === window.location.hostname.toLowerCase()) return "站內導覽";
      if (host.includes("google.")) return "Google 搜尋";
      if (host.includes("facebook.") || host.includes("fb.")) return "Facebook";
      if (host.includes("threads.net")) return "Threads";
      if (host.includes("line.me")) return "LINE";
      if (host.includes("github.")) return "GitHub";
      if (host.includes("bing.")) return "Bing 搜尋";
      return host;
    } catch (_) {
      return "外部連結";
    }
  }

  function detectDeviceKind() {
    const ua = navigator.userAgent || "";
    if (/ipad|tablet/i.test(ua)) return "tablet";
    if (/mobi|iphone|android/i.test(ua)) return "mobile";
    return "desktop";
  }

  function resolveRouteTitleAndType(route, slug) {
    if (route === "home") return { title: "首頁 · 書齋總覽", pageType: "首頁" };
    if (route === "about") return { title: "關於與近況 (/about)", pageType: "關於" };
    if (route === "essays" && !slug) return { title: "深度長文列表", pageType: "列表" };
    if (route === "notes" && !slug) return { title: "知識筆記列表", pageType: "列表" };
    if (route === "workshops" && !slug) return { title: "低調上課中 · 研習內容", pageType: "列表" };
    if (route === "letters" && !slug) return { title: "雙週電子報歸檔", pageType: "列表" };

    if (slug && state.manifest?.items) {
      const targetMap = { essays: "essay", notes: "note", workshops: "workshop", letters: "letter" };
      const labelMap = { essay: "長文", note: "筆記", workshop: "低調上課中", letter: "電子報" };
      const targetType = targetMap[route] || "letter";
      const found = state.manifest.items.find((i) => i.type === targetType && i.slug === slug);
      const typeLabel = labelMap[targetType] || "頁面";
      if (found) return { title: found.title, pageType: typeLabel };
    }
    return { title: window.location.hash || "#/", pageType: "頁面" };
  }

  function schedulePageviewBeacon(route, slug) {
    if (IS_LOCAL_HOST) return;
    try {
      if (localStorage.getItem("deediao_owner_exclude_analytics") === "1") return;
    } catch (_) {}

    const scriptUrl = (CONFIG?.newsletter?.googleScriptUrl || "").trim();
    if (!scriptUrl) return;

    bindEngagementLifecycleOnce();

    const canonicalRoute = window.location.hash || "#/";
    if (canonicalRoute === lastTrackedRoute) return;

    // 切換至新文章／新頁面前，先把上一頁累積的真實停留秒數送出
    flushCurrentVisitDwell(false);

    if (beaconTimer) clearTimeout(beaconTimer);
    beaconTimer = setTimeout(() => {
      lastTrackedRoute = canonicalRoute;
      const vid = getAnonVisitorHash();
      const visitId = `${vid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const now = Date.now();
      activeVisit = {
        visitId,
        scriptUrl,
        accumulatedMs: 0,
        visibleSince: document.hidden ? 0 : now,
        lastInteractionAt: now,
        lastSentSec: 0
      };

      const info = resolveRouteTitleAndType(route, slug);
      const payload = JSON.stringify({
        action: "pageview",
        visitId,
        dwellSec: 0,
        route: canonicalRoute,
        title: info.title,
        pageType: info.pageType,
        visitorHash: vid,
        referrer: classifyReferrer(),
        device: detectDeviceKind(),
        host: window.location.hostname
      });
      fetch(scriptUrl, {
        method: "POST",
        mode: "no-cors",
        keepalive: true,
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: payload
      }).catch(() => {});
    }, 650);
  }

  // =========================================================================
  // 首頁視圖 (Home)
  // =========================================================================
  function renderHome(container) {
    const essays = state.manifest.items.filter((i) => i.type === "essay");
    const notes = state.manifest.items.filter((i) => i.type === "note");
    const letters = state.manifest.items.filter((i) => i.type === "letter");

    const featuredEssays = essays.slice(0, 4);
    const recentNotes = notes.slice(0, 4);

    container.innerHTML = `
      <section class="home-intro-grid">
        <div>
          <div class="home-role-line">${escapeHtml(CONFIG.brand.role)} · ${escapeHtml(CONFIG.brand.location)}</div>
          <h1 class="home-headline">${escapeHtml(CONFIG.intro.greeting)}</h1>
          <p class="home-lead">${escapeHtml(CONFIG.intro.lead)}</p>
          <a href="#/about" class="home-more-link">認識我與近期研究（/now） →</a>
        </div>

        <aside class="home-desk-panel" aria-label="近期關注題目">
          <div>
            <span class="section-kicker mono-label">近期關注題目</span>
            <ul class="exploring-list">
              ${CONFIG.intro.currentlyExploring.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
            </ul>
          </div>
        </aside>
      </section>

      ${
        (() => {
          const allSorted = sortItems(state.manifest.items || [], "date-desc", false);
          const picked = [];
          const usedSlugs = new Set();
          for (const t of ["essay", "note", "workshop", "letter"]) {
            const found = allSorted.find((p) => p.type === t);
            if (found) {
              picked.push(found);
              usedSlugs.add(found.slug);
            }
          }
          for (const p of allSorted) {
            if (picked.length >= 4) break;
            if (!usedSlugs.has(p.slug)) {
              picked.push(p);
              usedSlugs.add(p.slug);
            }
          }
          const latestPosts = sortItems(picked, "date-desc", false);
          if (!latestPosts.length) return "";
          const routeMap = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" };
          const typeLabelMap = { essay: "長文", note: "筆記", workshop: "上課中", letter: "電子報" };
          return `
      <section class="home-section home-latest-section" aria-label="最新文章">
        <div class="section-header-row">
          <div>
            <span class="section-kicker mono-label">長文、筆記、低調上課中與電子報</span>
            <h2 class="section-heading">最新文章</h2>
          </div>
        </div>
        <ul class="latest-title-list">
          ${latestPosts
            .map((post) => {
              const grp = routeMap[post.type] || "essays";
              const tLabel = typeLabelMap[post.type] || "文章";
              const dLabel = escapeHtml(String(post.date || "").replace(/-/g, "."));
              return `
            <li class="latest-title-item">
              <a href="#/${grp}/${encodeURIComponent(post.slug)}" class="latest-title-link">
                <span class="latest-type-badge mono-label">${tLabel}</span>
                <span class="latest-title-text">${escapeHtml(post.title)}</span>
                <span class="latest-date-hint mono-label">${dLabel}</span>
              </a>
            </li>
          `;
            })
            .join("")}
        </ul>
      </section>`;
        })()
      }

      <section class="home-section">
        <div class="section-header-row">
          <div>
            <h2 class="section-heading">深度長文</h2>
          </div>
          <a href="#/essays" class="section-all-link">瀏覽全部 ${essays.length} 篇 →</a>
        </div>
        <div class="essay-list">
          ${featuredEssays.map((it) => renderEssayRowHtml(it, "essays")).join("")}
        </div>
      </section>

      <section class="home-section">
        <div class="section-header-row">
          <div>
            <h2 class="section-heading">近期知識卡片與短筆記</h2>
          </div>
          <a href="#/notes" class="section-all-link">進入筆記庫 →</a>
        </div>
        <div class="notes-grid">
          ${recentNotes.map(renderNoteCardHtml).join("")}
        </div>
      </section>

      <section class="home-section">
        ${renderNewsletterBoxHtml("home")}
      </section>
    `;
  }

  // =========================================================================
  // 深度長文列表 (Essays)
  // =========================================================================
  function renderEssaysList(container) {
    const essays = state.manifest.items.filter((i) => i.type === "essay");
    const allTags = ["全部", ...new Set(essays.flatMap((e) => e.tags || []))];
    const filtered = sortItems(
      state.essayTag === "全部"
        ? essays
        : essays.filter((e) => (e.tags || []).includes(state.essayTag)),
      state.essaySort
    );

    container.innerHTML = `
      <header class="page-header">
        <span class="section-kicker mono-label">深度長文</span>
        <h1 class="page-title">深度長文</h1>
        <p class="page-desc">針對系統思考、知識工作方法與組織決策的完整推論。每篇文章皆經過實務驗證與反覆修訂。</p>
      </header>

      <div class="filter-bar" role="tablist" aria-label="文章主題篩選">
        ${allTags
          .map(
            (tag) => `
          <button type="button" class="filter-chip ${state.essayTag === tag ? "is-active" : ""}" data-essay-tag="${escapeHtml(tag)}">
            ${escapeHtml(tag)}
          </button>
        `
          )
          .join("")}
      </div>

      ${renderSortBarHtml("essay", state.essaySort, filtered.length)}

      <div class="essay-list">
        ${filtered.map((it) => renderEssayRowHtml(it, "essays")).join("")}
      </div>
    `;

    container.querySelectorAll("[data-essay-tag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.essayTag = btn.dataset.essayTag;
        renderEssaysList(container);
      });
    });

    container.querySelector('[data-sort-kind="essay"]')?.addEventListener("change", (e) => {
      state.essaySort = e.target.value;
      localStorage.setItem("warmcraft_sort_essay", state.essaySort);
      renderEssaysList(container);
    });
  }

  function renderPinBadgeHtml(item) {
    return item && item.pinned ? `<span class="pin-badge mono-label">置頂</span>` : "";
  }

  function renderEssayRowHtml(item, routePrefix = "essays") {
    const safePrefix = typeof routePrefix === "string" && routePrefix ? routePrefix : "essays";
    const cleanSummary = String(item.summary || "").replace(/&nbsp;/gi, " ").trim();
    return `
      <a href="#/${safePrefix}/${encodeURIComponent(item.slug)}" class="essay-row${item.pinned ? " is-pinned" : ""}">
        <span class="meta-date">${escapeHtml(formatDateDot(item.date))}</span>
        <div class="essay-row-main">
          <h3 class="essay-row-title">${renderPinBadgeHtml(item)}${escapeHtml(item.title)}</h3>
          <p class="essay-row-summary">${escapeHtml(cleanSummary)}</p>
        </div>
        <span class="essay-row-meta mono-label">${escapeHtml(item.readingTime || "6 min")}</span>
      </a>
    `;
  }

  // =========================================================================
  // 低調上課中 (Workshops / 研習內容)
  // =========================================================================
  function renderWorkshopsList(container) {
    const workshops = state.manifest.items.filter((i) => i.type === "workshop");
    const allTags = ["全部", ...new Set(workshops.flatMap((w) => w.tags || []))];
    const filtered = sortItems(
      state.workshopTag === "全部"
        ? workshops
        : workshops.filter((w) => (w.tags || []).includes(state.workshopTag)),
      state.workshopSort
    );

    container.innerHTML = `
      <header class="page-header">
        <span class="section-kicker mono-label">低調上課中 · 研習內容</span>
        <h1 class="page-title">低調上課中</h1>
        <p class="page-desc">收錄各場次研習講義、工作坊實作脈絡、課堂學習單與教學共備紀錄。</p>
      </header>

      <div class="filter-bar" role="tablist" aria-label="研習主題篩選">
        ${allTags
          .map(
            (tag) => `
          <button type="button" class="filter-chip ${state.workshopTag === tag ? "is-active" : ""}" data-workshop-tag="${escapeHtml(tag)}">
            ${escapeHtml(tag)}
          </button>
        `
          )
          .join("")}
      </div>

      ${renderSortBarHtml("workshop", state.workshopSort, filtered.length)}

      <div class="essay-list">
        ${filtered.length ? filtered.map((it) => renderEssayRowHtml(it, "workshops")).join("") : '<p style="color:var(--ink-muted); padding:24px 0;">目前尚無「低調上課中」研習內容，歡迎從工作台新增第一篇研習紀錄。</p>'}
      </div>
    `;

    container.querySelectorAll("[data-workshop-tag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.workshopTag = btn.dataset.workshopTag;
        renderWorkshopsList(container);
      });
    });

    container.querySelector('[data-sort-kind="workshop"]')?.addEventListener("change", (e) => {
      state.workshopSort = e.target.value;
      localStorage.setItem("warmcraft_sort_workshop", state.workshopSort);
      renderWorkshopsList(container);
    });
  }

  // =========================================================================
  // 知識卡片與短筆記列表 (Notes / Digital Garden)
  // =========================================================================
  function renderNotesList(container) {
    const notes = state.manifest.items.filter((i) => i.type === "note");
    const stages = [
      { key: "全部", label: "全部狀態" },
      { key: "evergreen", label: "常青 Evergreen" },
      { key: "budding", label: "整理中 Budding" },
      { key: "seedling", label: "萌芽 Seedling" }
    ];
    const allNoteTags = ["全部", ...new Set(notes.flatMap((n) => n.tags || []))];
    if (!allNoteTags.includes(state.noteTag)) {
      state.noteTag = "全部";
    }

    const filtered = sortItems(
      notes.filter((n) => {
        if (state.noteStage !== "全部" && n.stage !== state.noteStage) return false;
        if (state.noteTag !== "全部" && !(n.tags || []).includes(state.noteTag)) return false;
        return true;
      }),
      state.noteSort
    );

    container.innerHTML = `
      <header class="page-header">
        <span class="section-kicker mono-label">知識筆記與卡片</span>
        <h1 class="page-title">知識筆記</h1>
        <p class="page-desc">這裡存放讀書摘錄、方法備忘與尚未寫成長文的思考碎片。筆記依成熟度分為「萌芽」、「整理中」與「常青」，並可依主題標籤交叉檢索。</p>
      </header>

      <div class="filter-bar" aria-label="筆記成熟度篩選" style="margin-bottom: 10px;">
        ${stages
          .map(
            (s) => `
          <button type="button" class="filter-chip ${state.noteStage === s.key ? "is-active" : ""}" data-note-stage="${s.key}">
            ${escapeHtml(s.label)}
          </button>
        `
          )
          .join("")}
      </div>

      ${
        allNoteTags.length > 1
          ? `
        <div class="filter-bar" aria-label="筆記主題標籤篩選">
          ${allNoteTags
            .map(
              (tag) => `
            <button type="button" class="filter-chip ${state.noteTag === tag ? "is-active" : ""}" data-note-tag="${escapeHtml(tag)}">
              ${tag === "全部" ? "全部標籤" : "#" + escapeHtml(tag)}
            </button>
          `
            )
            .join("")}
        </div>
      `
          : ""
      }

      ${renderSortBarHtml("note", state.noteSort, filtered.length)}

      <div class="notes-grid">
        ${
          filtered.length > 0
            ? filtered.map(renderNoteCardHtml).join("")
            : `<p style="color:var(--ink-muted); padding:20px 0;">此篩選條件下尚無對應筆記。</p>`
        }
      </div>
    `;

    container.querySelectorAll("[data-note-stage]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.noteStage = btn.dataset.noteStage;
        renderNotesList(container);
      });
    });

    container.querySelectorAll("[data-note-tag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.noteTag = btn.dataset.noteTag;
        renderNotesList(container);
      });
    });

    container.querySelector('[data-sort-kind="note"]')?.addEventListener("change", (e) => {
      state.noteSort = e.target.value;
      localStorage.setItem("warmcraft_sort_note", state.noteSort);
      renderNotesList(container);
    });
  }

  function renderNoteCardHtml(note) {
    const stageText = STAGE_LABELS[note.stage] || STAGE_LABELS.seedling;
    return `
      <a href="#/notes/${encodeURIComponent(note.slug)}" class="note-card${note.pinned ? " is-pinned" : ""}">
        <div>
          <div class="note-card-top">
            <span class="note-id mono-label">${renderPinBadgeHtml(note)}${escapeHtml(note.noteCode || "NOTE")}</span>
            <span class="note-stage" data-stage="${escapeHtml(note.stage || "seedling")}">${escapeHtml(stageText)}</span>
          </div>
          <h3 class="note-card-title">${escapeHtml(note.title)}</h3>
          <p class="note-card-excerpt">${escapeHtml(note.summary)}</p>
        </div>
        <div class="note-card-footer">
          <div class="tag-list-inline">
            ${(note.tags || []).map((t) => `<span class="tag-item">#${escapeHtml(t)}</span>`).join("")}
          </div>
          <span class="meta-date">${escapeHtml(formatDateDot(note.date))}</span>
        </div>
      </a>
    `;
  }

  // =========================================================================
  // 電子報專頁與歷史歸檔 (Letters)
  // =========================================================================
  function renderLettersList(container) {
    const letters = sortItems(
      state.manifest.items.filter((i) => i.type === "letter"),
      state.letterSort
    );

    container.innerHTML = `
      <header class="page-header">
        <span class="section-kicker mono-label">獨立電子報</span>
        <h1 class="page-title">${escapeHtml(CONFIG.newsletter.title)}</h1>
        <p class="page-desc">${escapeHtml(CONFIG.newsletter.promise)}</p>
      </header>

      <div style="margin-bottom: 52px;">
        ${renderNewsletterBoxHtml("letters-page", true)}
      </div>

      <section>
        <div class="section-header-row">
          <div>
            <span class="section-kicker mono-label">過往期數</span>
            <h2 class="section-heading">過往期數歸檔（可免費試讀）</h2>
          </div>
        </div>
        ${letters.length > 0 ? renderSortBarHtml("letter", state.letterSort, letters.length) : ""}
        <div>
          ${
            letters.length === 0
              ? `<p style="color:var(--ink-muted); padding:20px 0;">首期雙週電子報正在彙整撰寫中。歡迎先於上方留下常用信箱，每兩週週六中午 12:00 出刊將第一時間寄送給你。</p>`
              : letters
                  .map(
                    (item) => `
            <a href="#/letters/${encodeURIComponent(item.slug)}" class="issue-row${item.pinned ? " is-pinned" : ""}">
              <span class="issue-num">ISSUE № ${escapeHtml(String(item.issue || "01").padStart(2, "0"))}</span>
              <div class="essay-row-main">
                <h3 class="essay-row-title">${renderPinBadgeHtml(item)}${escapeHtml(item.title)}</h3>
                <p class="essay-row-summary">${escapeHtml(item.summary)}</p>
              </div>
              <span class="meta-date" style="text-align:right;">${escapeHtml(formatDateDot(item.date))}</span>
            </a>
          `
                  )
                  .join("")
          }
        </div>
      </section>
      ${renderWebNewsletterAdsHtml("all") ? `<section class="letters-page-ads-section" style="margin-top:44px;">${renderWebNewsletterAdsHtml("all")}</section>` : ""}
    `;

    container.querySelector('[data-sort-kind="letter"]')?.addEventListener("change", (e) => {
      state.letterSort = e.target.value;
      localStorage.setItem("warmcraft_sort_letter", state.letterSort);
      renderLettersList(container);
    });
  }

  // =========================================================================
  // 關於與近況頁 (About & Now)
  // =========================================================================
  function renderAbout(container) {
    const about = CONFIG.about || {};
    const paragraphs = about.paragraphs || [];
    const principles = about.principles || [];
    const nowItems = about.nowItems || [];
    const workAndProjects = about.workAndProjects || [];

    container.innerHTML = `
      <header class="page-header">
        <span class="section-kicker mono-label">關於作者</span>
        <h1 class="page-title">${escapeHtml(about.headline || "")}</h1>
        <p class="page-desc">${escapeHtml(CONFIG.brand.name)} — ${escapeHtml(CONFIG.brand.role)}</p>
      </header>

      ${
        paragraphs.length > 0
          ? `
        <div class="prose about-prose">
          ${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}
        </div>
      `
          : ""
      }

      ${
        principles.length > 0
          ? `
        <section>
          <span class="section-kicker mono-label">寫作與研究準則</span>
          <div class="principles-grid">
            ${principles
              .map(
                (p) => `
              <div class="principle-item">
                <h3>${escapeHtml(p.title)}</h3>
                <p>${escapeHtml(p.desc)}</p>
              </div>
            `
              )
              .join("")}
          </div>
        </section>
      `
          : ""
      }

      ${
        nowItems.length > 0
          ? `
        <section style="margin-bottom: 56px;">
          <div class="section-header-row">
            <div>
              <span class="section-kicker mono-label">近況更新（${escapeHtml(about.nowUpdated || "")}）</span>
              <h2 class="section-heading">最近正在專注的事</h2>
            </div>
          </div>
          <div class="now-list">
            ${nowItems
              .map(
                (n) => `
              <div class="now-row">
                <span class="now-label">${escapeHtml(n.label)}</span>
                <div>${escapeHtml(n.text)}</div>
              </div>
            `
              )
              .join("")}
          </div>
        </section>
      `
          : ""
      }

      ${
        workAndProjects.length > 0
          ? `
        <section style="margin-bottom: 56px;">
          <div class="section-header-row">
            <div>
              <span class="section-kicker mono-label">過往合作與專案</span>
              <h2 class="section-heading">代表計畫與合作項目</h2>
            </div>
          </div>
          <div class="work-list">
            ${workAndProjects
              .map(
                (w) => `
              <div class="work-row">
                <span class="meta-date">${escapeHtml(w.year)}</span>
                <div>
                  <h3 style="margin:0 0 4px; font-size:1.08rem; font-weight:500;">
                    <a href="${escapeHtml(w.link)}" style="border-bottom:1px solid var(--rule-strong);">${escapeHtml(w.title)}</a>
                    <span style="font-size:0.82rem; color:var(--ink-muted); font-family:Inter,sans-serif; margin-left:8px;">${escapeHtml(w.role)}</span>
                  </h3>
                  <p style="margin:0; font-size:0.92rem; color:var(--ink-secondary);">${escapeHtml(w.desc)}</p>
                </div>
              </div>
            `
              )
              .join("")}
          </div>
        </section>
      `
          : ""
      }

      ${renderNewsletterBoxHtml("about")}
    `;
  }

  function renderWebNewsletterAdsHtml(position) {
    const ads = (CONFIG?.newsletter?.ads || []).filter((ad) => {
      if (!ad || !ad.enabled || !ad.showOnWeb) return false;
      if (position && position !== "all" && (ad.position || "bottom") !== position) return false;
      const today = new Date().toISOString().slice(0, 10);
      if (ad.startDate && today < ad.startDate) return false;
      if (ad.endDate && today > ad.endDate) return false;
      return Boolean(ad.title || ad.imageUrl);
    });
    if (!ads.length) return "";
    return ads
      .map(
        (ad) => `
      <aside class="newsletter-web-ad-card" aria-label="${escapeHtml(ad.badge || "站長推薦")}">
        <span class="section-kicker mono-label">${escapeHtml(ad.badge || "SPONSORED · 站長推薦")}</span>
        ${
          ad.imageUrl
            ? `<img src="${escapeHtml(ad.imageUrl)}" alt="${escapeHtml(ad.title || "")}" class="newsletter-web-ad-img" loading="lazy" />`
            : ""
        }
        ${ad.title ? `<h3 class="newsletter-web-ad-title">${escapeHtml(ad.title)}</h3>` : ""}
        ${ad.description ? `<p class="newsletter-web-ad-desc">${escapeHtml(ad.description)}</p>` : ""}
        ${
          ad.targetUrl
            ? `<a href="${escapeHtml(ad.targetUrl)}" target="_blank" rel="noopener noreferrer" class="newsletter-web-ad-cta">${escapeHtml(
                ad.ctaText || "了解詳情 →"
              )}</a>`
            : ""
        }
      </aside>
    `
      )
      .join("");
  }

  function updateDynamicArticleJsonLd(item, takeawayText, faqsList, shareUrl) {
    try {
      const existing = document.getElementById("dynamic-article-jsonld");
      if (existing) existing.remove();
      const brandName = CONFIG?.brand?.name || "低調走過";
      const brandLatin = CONFIG?.brand?.latinName || "Deediao";
      const siteOrigin = shareUrl.replace(/\/s\/[^/]+$/, "");
      const graph = [
        {
          "@type": "BlogPosting",
          headline: item.title,
          description: takeawayText || item.summary || "",
          url: shareUrl,
          datePublished: item.date || "",
          dateModified: item.date || "",
          inLanguage: "zh-Hant",
          keywords: (item.tags || []).join(", "),
          author: {
            "@type": "Person",
            name: brandName,
            alternateName: brandLatin,
            url: `${siteOrigin}/`
          }
        }
      ];
      if (faqsList && faqsList.length > 0) {
        graph.push({
          "@type": "FAQPage",
          mainEntity: faqsList.map((qa) => ({
            "@type": "Question",
            name: qa.q,
            acceptedAnswer: { "@type": "Answer", text: qa.a }
          }))
        });
      }
      const script = document.createElement("script");
      script.id = "dynamic-article-jsonld";
      script.type = "application/ld+json";
      script.textContent = JSON.stringify({ "@context": "https://schema.org", "@graph": graph });
      document.head.appendChild(script);
    } catch (_) {}
  }

  // =========================================================================
  // 單篇閱讀視圖（支援長文、筆記、電子報期數 + 目錄 + 雙向連結）
  // =========================================================================
  async function renderDetail(container, type, slug) {
    const item = state.manifest.items.find((i) => i.type === type && i.slug === slug);
    if (!item) {
      container.innerHTML = `
        <div class="page-header">
          <span class="section-kicker mono-label">NOT FOUND</span>
          <h1 class="page-title">找不到此篇內容</h1>
          <p class="page-desc"><a href="#/" class="home-more-link">返回書齋首頁</a></p>
        </div>
      `;
      return;
    }

    const rawMd = await loadMarkdown(item.path);
    const { meta, body: rawBody } = splitFrontmatter(rawMd);
    // 兜底防護：將殘留的本機 localhost 資源網址還原為相對路徑，確保線上網頁不破圖
    const body = String(rawBody || "").replace(
      /https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/(?:personal-site\/)?(assets\/[^\s"'<>)]+)/gi,
      (_, relPath) => {
        try {
          return `./${decodeURIComponent(relPath)}`;
        } catch (_) {
          return `./${relPath}`;
        }
      }
    );
    const docFormat = (meta.format || item.format || "markdown").toLowerCase();
    const { html, headings } = docFormat === "html" ? parseHtmlContent(body) : parseMarkdown(body);
    const takeawayText = String(meta.takeaway || item.takeaway || "").trim();
    let faqsList = Array.isArray(item.faqs) ? item.faqs : [];
    if (!faqsList.length && meta.faqs) {
      try {
        const parsed = JSON.parse(meta.faqs);
        if (Array.isArray(parsed)) {
          faqsList = parsed.filter((x) => x && x.q && x.a);
        }
      } catch (_) {}
    }

    // 計算雙向連結：找出所有引用到此 slug，或此篇引用到的館藏項目
    const relatedItems = findConnections(item, body);

    const backRouteMap = { essay: "#/essays", note: "#/notes", workshop: "#/workshops", letter: "#/letters" };
    const backLabelMap = {
      essay: "← 返回長文列表",
      note: "← 返回知識筆記",
      workshop: "← 返回低調上課中",
      letter: "← 返回電子報歸檔"
    };
    const backRoute = backRouteMap[type] || "#/letters";
    const backLabel = backLabelMap[type] || "← 返回列表";

    const showToc = headings.length >= 2 && type !== "note";
    const shareUrl = buildShareUrlForItem(item);
    document.title = `${item.title} · ${CONFIG?.brand?.name || "低調走過"}`;
    updateDynamicArticleJsonLd(item, takeawayText, faqsList, shareUrl);
    const resonatedBefore = localStorage.getItem(`deediao_resonated_${item.slug}`) === "1";

    container.innerHTML = `
      <div class="print-only-lecture-head mono-label">
        <span>${escapeHtml(CONFIG?.brand?.studioTitle || CONFIG?.brand?.name || "低調走過")} · 課程與研究講義</span>
        <span>${escapeHtml(shareUrl)}</span>
      </div>

      <a href="${backRoute}" class="back-nav-link">${backLabel}</a>

      <div class="reader-layout is-single-col">
        <article>
          <header class="article-header">
            <div class="article-meta-top mono-label">
              <span>${escapeHtml(formatDateDot(item.date))}</span>
              <span>·</span>
              <span>${escapeHtml(TYPE_LABELS[type])}</span>
              ${item.readingTime ? `<span>·</span><span>${escapeHtml(item.readingTime)}</span>` : ""}
              ${
                item.stage
                  ? `<span>·</span><span class="note-stage" data-stage="${escapeHtml(item.stage)}">${escapeHtml(STAGE_LABELS[item.stage])}</span>`
                  : ""
              }
              ${
                item.issue
                  ? `<span>·</span><span>ISSUE № ${escapeHtml(String(item.issue).padStart(2, "0"))}</span>`
                  : ""
              }
            </div>
            <h1 class="article-title">${escapeHtml(item.title)}</h1>
            ${item.summary ? `<p class="article-subtitle">${escapeHtml(item.summary)}</p>` : ""}
            ${
              (item.tags || []).length > 0
                ? `<div class="tag-list-inline" style="margin-top:14px;">
                    ${(item.tags || [])
                      .map(
                        (t) =>
                          `<button type="button" class="filter-chip" style="padding:3px 10px; font-size:0.78rem;" data-jump-tag="${escapeHtml(
                            t
                          )}" data-jump-type="${escapeHtml(type)}">#${escapeHtml(t)}</button>`
                      )
                      .join("")}
                  </div>`
                : ""
            }
            <div class="article-utility-bar" aria-label="分享與講堂講義工具">
              <button type="button" class="utility-chip-btn" id="btn-copy-share-link" title="複製帶有文章標題與摘要預覽卡的專屬分享網址（適合貼至 LINE / FB）"><svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg> 複製分享連結</button>
              <button type="button" class="utility-chip-btn" id="btn-open-lecture-qr" title="放大顯示本篇專屬 QR Code，供講課投影掃描或下載圖檔"><svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3z"/><path d="M20 14v7h-6"/></svg> 講堂 QR Code</button>
              <button type="button" class="utility-chip-btn" id="btn-print-handout" title="隱藏網站選單，以乾淨紙本講義格式列印或另存 PDF"><svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg> 列印講義 / PDF</button>
              <span id="article-utility-toast" class="utility-toast-msg mono-label" aria-live="polite"></span>
            </div>
            ${renderAttachedResourcesHtml(meta, item)}
          </header>

          ${
            takeawayText
              ? `
            <aside class="aeo-takeaway-box" aria-label="核心整理">
              <span class="section-kicker mono-label">核心整理</span>
              <p class="aeo-takeaway-text">${escapeHtml(takeawayText)}</p>
            </aside>
          `
              : ""
          }

          ${type === "letter" ? renderWebNewsletterAdsHtml("top") : ""}

          <div class="prose" id="article-prose">
            ${html}
          </div>

          ${type === "letter" ? renderWebNewsletterAdsHtml("middle") + renderWebNewsletterAdsHtml("bottom") : ""}

          ${
            faqsList.length > 0
              ? `
            <section class="aeo-faq-box" aria-label="常見問題">
              <span class="section-kicker mono-label">常見問題</span>
              <div class="aeo-faq-list">
                ${faqsList
                  .map(
                    (qa) => `
                  <details class="aeo-faq-item" open>
                    <summary class="aeo-faq-q">${escapeHtml(qa.q)}</summary>
                    <p class="aeo-faq-a">${escapeHtml(qa.a)}</p>
                  </details>
                `
                  )
                  .join("")}
              </div>
            </section>
          `
              : ""
          }

          ${
            relatedItems.length > 0
              ? `
            <aside class="backlinks-box" aria-label="延伸閱讀">
              <span class="section-kicker mono-label">延伸閱讀</span>
              <div class="backlinks-list">
                ${relatedItems
                  .map((rel) => {
                    const routePrefix = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" }[rel.type] || "notes";
                    const relBadge = rel._sharedTag ? ` · #${rel._sharedTag}` : "";
                    return `
                      <a href="#/${routePrefix}/${encodeURIComponent(rel.slug)}" class="backlink-card">
                        <span class="backlink-type mono-label">${escapeHtml(TYPE_LABELS[rel.type])} · ${escapeHtml(formatDateDot(rel.date))}${escapeHtml(relBadge)}</span>
                        <div class="backlink-title">${escapeHtml(rel.title)}</div>
                      </a>
                    `;
                  })
                  .join("")}
              </div>
            </aside>
          `
              : ""
          }

          <section class="reader-interaction-box" aria-label="讀者回饋">
            <div class="interaction-top-row">
              <div class="interaction-prompt">
                <div class="interaction-title">這篇文章對你有收穫嗎？</div>
                <div class="interaction-sub" id="resonance-count-label">${resonatedBefore ? "謝謝你的肯定與記號" : "留個記號，或私下傳訊息給我"}</div>
              </div>
              <div class="interaction-buttons">
                <button type="button" class="resonance-btn ${resonatedBefore ? "is-lit" : ""}" id="btn-article-resonance">
                  <span id="resonance-icon" aria-hidden="true">${
                    resonatedBefore
                      ? '<svg class="ui-icon" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6"><path d="M12 2l2.6 6.2L21 9.3l-4.7 4.4 1.2 6.3L12 16.9 6.5 20l1.2-6.3L3 9.3l6.4-1.1z"/></svg>'
                      : '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l2.6 6.2L21 9.3l-4.7 4.4 1.2 6.3L12 16.9 6.5 20l1.2-6.3L3 9.3l6.4-1.1z"/></svg>'
                  }</span>
                  <span id="resonance-btn-text">${resonatedBefore ? "已留記號" : "覺得有幫助"}</span>
                  <span class="mono-label" id="resonance-num-badge"></span>
                </button>
                <button type="button" class="utility-chip-btn" id="btn-toggle-private-fb"><svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg> 寫訊息給作者</button>
              </div>
            </div>

            <div class="private-feedback-wrap" id="private-feedback-wrap" hidden>
              <form class="private-feedback-form" id="private-feedback-form">
                <input type="text" name="website" id="fb-hp-website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;opacity:0;pointer-events:none;" aria-hidden="true" />
                <input type="text" class="fb-input" id="fb-sender-input" maxlength="100" placeholder="你的稱呼或 Email（選填，若希望收到回覆可留下信箱）" />
                <textarea class="fb-textarea" id="fb-message-input" maxlength="1500" required placeholder="寫下讀完的想法、提問或建議⋯（僅傳送至作者後台，不會公開顯示）"></textarea>
                <div class="fb-form-foot">
                  <span class="fb-privacy-note" id="fb-status-msg">僅作者本人可見，不公開顯示</span>
                  <button type="submit" class="utility-chip-btn is-primary" id="fb-submit-btn">送出訊息</button>
                </div>
              </form>
            </div>
          </section>

          <div style="margin-top: 40px;">
            ${renderNewsletterBoxHtml(`detail-${slug}`)}
          </div>
        </article>
      </div>
    `;

    // 目錄錨點平滑捲動（避免覆蓋 Hash 路由）
    container.querySelectorAll("[data-toc-target]").forEach((link) => {
      link.addEventListener("click", (e) => {
        e.preventDefault();
        const target = document.getElementById(link.dataset.tocTarget);
        if (target) {
          target.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    });

    // 點擊文章頂部主題標籤 → 直接跳轉至該分類並套用標籤篩選
    container.querySelectorAll("[data-jump-tag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tag = btn.dataset.jumpTag;
        const jType = btn.dataset.jumpType;
        if (jType === "essay") {
          state.essayTag = tag;
          window.location.hash = "#/essays";
        } else if (jType === "workshop") {
          state.workshopTag = tag;
          window.location.hash = "#/workshops";
        } else {
          state.noteStage = "全部";
          state.noteTag = tag;
          window.location.hash = "#/notes";
        }
      });
    });

    bindArticleUtilitiesAndInteractions(container, item, shareUrl);
  }

  function buildShareUrlForItem(item) {
    const cfgUrl = String(CONFIG?.brand?.siteUrl || CONFIG?.siteUrl || "").trim().replace(/\/+$/, "");
    let publicBase = cfgUrl;
    if (!publicBase) {
      if (IS_LOCAL_HOST && GITHUB_REPO && GITHUB_REPO.includes("/")) {
        const [owner, repo] = GITHUB_REPO.split("/");
        publicBase = `https://${owner}.github.io/${repo}`;
      } else {
        publicBase = (window.location.origin + window.location.pathname.replace(/\/index\.html$/i, "/")).replace(/\/+$/, "");
      }
    }
    return `${publicBase}/s/${encodeURIComponent(item.slug)}.html`;
  }

  function resolveArticleResources(meta, item) {
    const list = [];
    if (Array.isArray(item?.resources) && item.resources.length > 0) {
      item.resources.forEach((r) => {
        if (r && r.url) list.push(r);
      });
    } else if (meta?.resources) {
      try {
        const parsed = JSON.parse(meta.resources);
        if (Array.isArray(parsed)) {
          parsed.forEach((r) => {
            if (r && r.url) list.push(r);
          });
        }
      } catch (_) {}
    }
    const legacyUrl = (meta?.resourceUrl || item?.resourceUrl || "").trim();
    if (legacyUrl && !list.some((r) => r.url === legacyUrl)) {
      list.push({
        label: (meta?.resourceLabel || item?.resourceLabel || "開啟本篇研習教材／資料庫").trim(),
        url: legacyUrl,
        ext: "LINK",
        sizeLabel: ""
      });
    }
    return list;
  }

  function normalizeResourceKey(rawUrl) {
    let s = String(rawUrl || "").trim();
    if (!s) return "";
    try {
      s = decodeURIComponent(s);
    } catch (_) {}
    s = s.replace(/^\.\.\//, "").replace(/^\.\//, "").replace(/^\/+/, "");
    const siteBase = String(CONFIG?.brand?.siteUrl || "").replace(/\/+$/, "");
    if (siteBase && s.startsWith(siteBase + "/")) {
      s = s.slice(siteBase.length + 1);
    }
    return s.slice(0, 240);
  }

  function renderAttachedResourcesHtml(meta, item) {
    const list = resolveArticleResources(meta, item);
    if (!list.length) return "";
    const countBadge = list.length > 1 ? `（共 ${list.length} 份教材與檔案）` : "";
    return `
      <div class="article-resource-callout">
        <div class="resource-callout-head">
          <span class="resource-kicker mono-label">ATTACHED MATERIALS · 本篇附屬教材與資料庫${escapeHtml(countBadge)}</span>
        </div>
        <div class="resource-cta-list">
          ${list
            .map((r) => {
              const metaBadge = [r.ext && r.ext !== "LINK" ? r.ext : "", r.sizeLabel || ""].filter(Boolean).join(" · ");
              const isLocalUpload = String(r.url || "").startsWith("./assets/uploads/");
              const dlAttr = isLocalUpload ? ` download="${escapeHtml(r.label || "")}"` : "";
              const resKey = normalizeResourceKey(r.url || "");
              return `
                <div class="resource-cta-item">
                  <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer"${dlAttr} class="resource-cta-btn" data-resource-key="${escapeHtml(resKey)}" data-resource-label="${escapeHtml(r.label || "開啟教材檔案")}">
                    <span>📂 ${escapeHtml(r.label || "開啟教材檔案")}</span>
                    ${metaBadge ? `<span class="resource-meta-tag mono-label">${escapeHtml(metaBadge)}</span>` : ""}
                    <span aria-hidden="true">↗</span>
                  </a>
                  <span class="resource-dl-count mono-label" data-dl-count-for="${escapeHtml(resKey)}">已下載 0 次</span>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `;
  }

  function bindArticleUtilitiesAndInteractions(container, item, shareUrl) {
    const toastEl = container.querySelector("#article-utility-toast");
    const showToast = (msg) => {
      if (!toastEl) return;
      toastEl.textContent = msg;
      setTimeout(() => {
        if (toastEl.textContent === msg) toastEl.textContent = "";
      }, 3600);
    };

    container.querySelector("#btn-copy-share-link")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      let copied = false;
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(shareUrl);
          copied = true;
        }
      } catch (_) {}
      if (!copied) {
        try {
          const ta = document.createElement("textarea");
          ta.value = shareUrl;
          ta.setAttribute("readonly", "");
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          ta.setSelectionRange(0, shareUrl.length);
          copied = document.execCommand("copy");
          ta.remove();
        } catch (_) {}
      }
      if (copied) {
        const origText = btn.textContent;
        btn.textContent = "✓ 已複製分享連結";
        setTimeout(() => {
          btn.textContent = origText;
        }, 2400);
        showToast(`✓ 已複製公開預覽連結（貼至 LINE / FB 自動顯示文章預覽卡）：${shareUrl}`);
      } else {
        window.prompt("請複製以下公開分享連結：", shareUrl);
      }
    });

    container.querySelector("#btn-print-handout")?.addEventListener("click", () => {
      window.print();
    });

    container.querySelector("#btn-open-lecture-qr")?.addEventListener("click", () => {
      openLectureQrModal(item.title, shareUrl, item.slug);
    });

    // 閱讀共鳴燈與私密回饋串接
    const scriptUrl = (CONFIG?.newsletter?.googleScriptUrl || "").trim();
    const resBtn = container.querySelector("#btn-article-resonance");
    const resIcon = container.querySelector("#resonance-icon");
    const resText = container.querySelector("#resonance-btn-text");
    const resBadge = container.querySelector("#resonance-num-badge");
    const resSubLabel = container.querySelector("#resonance-count-label");

    const updateResonanceCountUI = (cnt) => {
      const n = Number(cnt || 0);
      if (resBadge) resBadge.textContent = n > 0 ? `· ${n}` : "";
      if (resSubLabel && n > 0) {
        resSubLabel.textContent = `已有 ${n} 位讀者留下閱讀記號`;
      }
    };

    const dlBadges = container.querySelectorAll(".resource-dl-count[data-dl-count-for]");
    const applyDlCounts = (countsObj) => {
      if (!countsObj || typeof countsObj !== "object") return;
      dlBadges.forEach((el) => {
        const k = el.getAttribute("data-dl-count-for") || "";
        const n = Number(countsObj[k] || 0);
        el.dataset.count = String(n);
        el.textContent = `已下載 ${n} 次`;
      });
    };

    if (scriptUrl) {
      const bundleCacheKey = `warmcraft_art_bundle_${item.slug}`;
      let usedFreshCache = false;
      try {
        const cachedRaw = sessionStorage.getItem(bundleCacheKey);
        if (cachedRaw) {
          const cachedObj = JSON.parse(cachedRaw);
          if (cachedObj && Date.now() - Number(cachedObj.ts || 0) < 60000) {
            updateResonanceCountUI(cachedObj.resonanceCount || 0);
            if (dlBadges.length > 0 && cachedObj.downloadCounts) {
              applyDlCounts(cachedObj.downloadCounts);
            }
            usedFreshCache = true;
          }
        }
      } catch (_) {}

      if (!usedFreshCache) {
        // 合併為單一批次端點：1 次請求同時取得「全站訪客數＋文章共鳴數＋檔案下載次數」
        fetch(scriptUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ action: "get_article_bundle", slug: item.slug })
        })
          .then((r) => r.json())
          .then((d) => {
            if (!d || !d.ok) return;
            updateResonanceCountUI(d.resonanceCount || 0);
            if (dlBadges.length > 0 && d.downloadCounts) {
              applyDlCounts(d.downloadCounts);
            }
            if (typeof d.uniqueVisitors === "number") {
              renderVisitorCountValue(d.uniqueVisitors);
              try {
                localStorage.setItem("warmcraft_visitor_count", String(d.uniqueVisitors));
              } catch (_) {}
            }
            try {
              sessionStorage.setItem(
                bundleCacheKey,
                JSON.stringify({
                  ts: Date.now(),
                  resonanceCount: Number(d.resonanceCount || 0),
                  downloadCounts: d.downloadCounts || {}
                })
              );
            } catch (_) {}
          })
          .catch(() => {});
      }

      if (dlBadges.length > 0) {
        container.querySelectorAll(".resource-cta-btn[data-resource-key]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const resKey = btn.getAttribute("data-resource-key") || "";
            if (!resKey) return;
            const label = btn.getAttribute("data-resource-label") || "";
            const url = btn.getAttribute("href") || "";
            const badge = container.querySelector(`.resource-dl-count[data-dl-count-for="${CSS.escape(resKey)}"]`);
            if (badge) {
              const cur = Number(badge.dataset.count || "0");
              const next = cur + 1;
              badge.dataset.count = String(next);
              badge.textContent = `已下載 ${next} 次`;
            }
            fetch(scriptUrl, {
              method: "POST",
              headers: { "Content-Type": "text/plain;charset=utf-8" },
              body: JSON.stringify({
                action: "track_resource_download",
                slug: item.slug,
                resourceKey: resKey,
                label,
                url,
                visitorHash: getAnonVisitorHash()
              }),
              keepalive: true
            })
              .then((r) => r.json())
              .then((d) => {
                if (d && d.ok && d.counts) applyDlCounts(d.counts);
              })
              .catch(() => {});
          });
        });
      }
    }

    resBtn?.addEventListener("click", async () => {
      const storageKey = `deediao_resonated_${item.slug}`;
      if (localStorage.getItem(storageKey) === "1") {
        showToast("你已經為這篇文章留過記號了");
        return;
      }
      localStorage.setItem(storageKey, "1");
      resBtn.classList.add("is-lit");
      if (resIcon) {
        resIcon.innerHTML =
          '<svg class="ui-icon" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6"><path d="M12 2l2.6 6.2L21 9.3l-4.7 4.4 1.2 6.3L12 16.9 6.5 20l1.2-6.3L3 9.3l6.4-1.1z"/></svg>';
      }
      if (resText) resText.textContent = "已留記號";

      if (!scriptUrl) return;
      try {
        const resp = await fetch(scriptUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "resonance",
            slug: item.slug,
            title: item.title,
            visitorHash: getAnonVisitorHash()
          })
        });
        const data = await resp.json();
        if (data && data.ok) updateResonanceCountUI(data.count || 1);
      } catch (_) {}
    });

    const fbWrap = container.querySelector("#private-feedback-wrap");
    const fbToggleBtn = container.querySelector("#btn-toggle-private-fb");
    const fbForm = container.querySelector("#private-feedback-form");
    let fbOpenedAt = Date.now();

    fbToggleBtn?.addEventListener("click", () => {
      if (!fbWrap) return;
      fbWrap.hidden = !fbWrap.hidden;
      if (!fbWrap.hidden) {
        fbOpenedAt = Date.now();
        container.querySelector("#fb-message-input")?.focus();
      }
    });

    fbForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const sender = container.querySelector("#fb-sender-input")?.value.trim() || "";
      const message = container.querySelector("#fb-message-input")?.value.trim() || "";
      const hp = container.querySelector("#fb-hp-website")?.value || "";
      const statusEl = container.querySelector("#fb-status-msg");
      const submitBtn = container.querySelector("#fb-submit-btn");
      if (!message) return;

      if (!scriptUrl) {
        if (statusEl) statusEl.textContent = "目前為離線預覽模式，連上雲端後台後即可傳送回饋。";
        return;
      }

      if (submitBtn) submitBtn.disabled = true;
      if (statusEl) statusEl.textContent = "正在安全傳送至作者信箱匣⋯";
      try {
        const routePrefix = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" }[item.type] || "notes";
        const resp = await fetch(scriptUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "reader_feedback",
            slug: item.slug,
            title: item.title,
            route: `#/${routePrefix}/${item.slug}`,
            sender,
            message,
            website: hp,
            elapsedMs: Date.now() - fbOpenedAt
          })
        });
        const data = await resp.json();
        if (!data.ok) throw new Error(data.message || "傳送失敗");
        if (statusEl) statusEl.textContent = data.message || "✓ 已私密送達作者信箱匣，謝謝你的回饋！";
        container.querySelector("#fb-message-input").value = "";
      } catch (err) {
        if (statusEl) statusEl.textContent = `傳送失敗：${err.message}`;
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  let currentQrContext = { title: "", url: "", slug: "article", svgMarkup: "" };
  function openLectureQrModal(title, url, slug) {
    const modal = document.getElementById("qr-share-modal");
    const heading = document.getElementById("qr-modal-heading");
    const stage = document.getElementById("qr-svg-stage");
    const caption = document.getElementById("qr-url-caption");
    if (!modal || !stage || !window.SimpleQR) return;

    const svgMarkup = window.SimpleQR.toSvg(url, { margin: 3, fg: "#1d1c19", bg: "#ffffff" });
    currentQrContext = { title, url, slug: slug || "article", svgMarkup };
    if (heading) heading.textContent = title;
    stage.innerHTML = svgMarkup;
    if (caption) caption.textContent = url;
    modal.hidden = false;
  }

  function findConnections(currentItem, currentBody) {
    const connectedSlugs = new Set();
    // 1. 此篇主動透過 [[slug]] 引用的項目
    const wikiMatches = currentBody.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g);
    for (const m of wikiMatches) {
      connectedSlugs.add(m[1].trim());
    }
    // 2. manifest 中標記 links 指向此篇，或此篇 links 指向對方
    (currentItem.links || []).forEach((s) => connectedSlugs.add(s));
    state.manifest.items.forEach((other) => {
      if (other.slug !== currentItem.slug && (other.links || []).includes(currentItem.slug)) {
        connectedSlugs.add(other.slug);
      }
    });

    connectedSlugs.delete(currentItem.slug);
    const explicitList = state.manifest.items.filter((i) => connectedSlugs.has(i.slug));
    if (explicitList.length >= 4) return explicitList.slice(0, 4);

    // 3. 自動依共同主題標籤串聯相關長文與卡片筆記（無須手動拉線）
    const myTags = new Set((currentItem.tags || []).map((t) => String(t || "").trim()).filter(Boolean));
    if (myTags.size === 0) return explicitList;

    const scored = [];
    for (const cand of state.manifest.items) {
      if (cand.slug === currentItem.slug || connectedSlugs.has(cand.slug)) continue;
      const shared = (cand.tags || []).filter((t) => myTags.has(String(t || "").trim()));
      if (shared.length > 0) {
        scored.push({
          item: { ...cand, _sharedTag: shared[0] },
          overlap: shared.length,
          date: cand.date || ""
        });
      }
    }
    scored.sort((a, b) => b.overlap - a.overlap || String(b.date).localeCompare(String(a.date)));
    const needed = 4 - explicitList.length;
    return [...explicitList, ...scored.slice(0, needed).map((s) => s.item)];
  }

  // =========================================================================
  // 電子報訂閱元件與 Google Apps Script 串接
  // =========================================================================
  function renderNewsletterBoxHtml(formId, compactHeader = false) {
    const nl = CONFIG.newsletter;
    return `
      <div class="newsletter-panel">
        <div class="newsletter-panel-grid">
          <div>
            <span class="section-kicker mono-label">${escapeHtml(nl.frequency)}</span>
            <h3 class="newsletter-title">${compactHeader ? "把經過沉澱的思考，直接寄進你的信箱" : escapeHtml(nl.title)}</h3>
            <p class="newsletter-promise">${escapeHtml(nl.promise)}</p>
          </div>
          <form class="newsletter-form" data-nl-form="${escapeHtml(formId)}" novalidate style="position:relative;">
            <input
              type="text"
              name="website"
              tabindex="-1"
              autocomplete="off"
              aria-hidden="true"
              style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;"
            />
            <div class="newsletter-input-group">
              <input
                type="email"
                name="email"
                required
                class="newsletter-input"
                placeholder="${escapeHtml(nl.inputPlaceholder)}"
                aria-label="電子郵件地址"
              />
              <button type="submit" class="newsletter-submit">${escapeHtml(nl.buttonText)}</button>
            </div>
            <div class="newsletter-feedback" aria-live="polite"></div>
          </form>
        </div>
      </div>
    `;
  }

  function bindNewsletterForms() {
    document.querySelectorAll("[data-nl-form]").forEach((form) => {
      if (form.dataset.bound === "true") return;
      form.dataset.bound = "true";
      const mountedAt = Date.now();

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const input = form.querySelector('input[name="email"]');
        const hpInput = form.querySelector('input[name="website"]');
        const submitBtn = form.querySelector('button[type="submit"]');
        const feedback = form.querySelector(".newsletter-feedback");
        const email = (input.value || "").trim();

        feedback.className = "newsletter-feedback";
        if (!email || /^[=+\-@'"\s]/.test(email) || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,16}$/i.test(email)) {
          feedback.textContent = "請輸入格式正確的 Email 信箱。";
          feedback.classList.add("is-error");
          input.focus();
          return;
        }

        submitBtn.disabled = true;
        const originalText = submitBtn.textContent;
        submitBtn.textContent = "處理中⋯";

        const scriptUrl = (CONFIG.newsletter.googleScriptUrl || "").trim();

        try {
          if (scriptUrl) {
            // 使用 text/plain 傳送 JSON 字串，可完美避開 Google Apps Script 的 CORS OPTIONS 預檢阻擋並取得回傳結果
            const response = await fetch(scriptUrl, {
              method: "POST",
              headers: { "Content-Type": "text/plain;charset=utf-8" },
              body: JSON.stringify({
                action: "subscribe",
                email: email,
                hp: hpInput ? hpInput.value : "",
                elapsedMs: Date.now() - mountedAt,
                source: window.location.hash || "#/",
                timestamp: new Date().toISOString()
              })
            });

            let result = { ok: true, pendingConfirm: true };
            try {
              result = await response.json();
            } catch (_) {
              // 若使用者設定權限造成 opaque response 仍視為已送出
            }

            if (result.ok === false) {
              throw new Error(result.message || "訂閱失敗，請稍後再試。");
            }

            feedback.textContent = result.alreadySubscribed
              ? "這個信箱已經在有效訂閱名單中了，感謝你的支持。"
              : "✓ 確認信已寄往你的信箱！為防止他人冒用信箱，請打開信件點擊一次「確認訂閱」連結即完成加入。";
            feedback.classList.add("is-success");
            input.value = "";
          } else {
            // 尚未填入 Google Apps Script URL 時的本機預覽體驗
            const saved = JSON.parse(localStorage.getItem("warmcraft_demo_subscribers") || "[]");
            if (!saved.includes(email)) {
              saved.push(email);
              localStorage.setItem("warmcraft_demo_subscribers", JSON.stringify(saved));
            }
            await new Promise((r) => setTimeout(r, 350));
            feedback.textContent =
              "✓ 訂閱互動測試成功（已暫存於本機）。完成 ARCHITECTURE_AND_SETUP.md 的 Google Workspace 設定後，名單即會自動寫入你的雲端試算表並寄出歡迎信。";
            feedback.classList.add("is-success");
            input.value = "";
          }
        } catch (err) {
          feedback.textContent = err.message || "連線發生問題，請稍後再試或直接來信聯繫。";
          feedback.classList.add("is-error");
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = originalText;
        }
      });
    });
  }

  // =========================================================================
  // 輕量內建 Markdown + Wiki-links 解析器
  // =========================================================================
  async function loadMarkdown(path) {
    if (state.contentCache.has(path)) {
      return state.contentCache.get(path);
    }
    let text = null;
    if (!IS_LOCAL_HOST && state.liveRawBase) {
      try {
        const rel = path.replace(/^\.?\//, "");
        const liveRes = await fetch(`${state.liveRawBase}/${rel}`, { cache: "no-store" });
        if (liveRes.ok) {
          text = await liveRes.text();
        }
      } catch (_) {
        // 退回靜態檔案路徑
      }
    }
    if (text === null) {
      const ver = encodeURIComponent(state.manifest?.updatedAt || "1");
      const sep = path.includes("?") ? "&" : "?";
      const res = await fetch(`${path}${sep}v=${ver}`, {
        cache: IS_LOCAL_HOST ? "no-store" : "default"
      });
      if (!res.ok) throw new Error(`無法載入內容：${path}`);
      text = await res.text();
    }
    state.contentCache.set(path, text);
    return text;
  }

  function splitFrontmatter(raw) {
    const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
    if (!match) return { meta: {}, body: raw };
    const meta = {};
    match[1].split(/\r?\n/).forEach((line) => {
      const idx = line.indexOf(":");
      if (idx > 0) {
        meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
    });
    return { meta, body: match[2] };
  }

  function extractStandaloneYouTube(rawLine) {
    const trimmed = String(rawLine || "").trim();
    const m = trimmed.match(
      /^https?:\/\/(?:(?:www\.|m\.|music\.)?youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&][^\s]*)?$/i
    );
    if (!m) return null;
    const videoId = m[1];
    let startSec = 0;
    try {
      const u = new URL(trimmed);
      const rawT = (u.searchParams.get("t") || u.searchParams.get("start") || "").toLowerCase();
      if (/^\d+$/.test(rawT)) startSec = Number(rawT);
    } catch (_) {}
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}` + (startSec > 0 ? `&t=${startSec}s` : "");
    const embedUrl = `https://www.youtube.com/embed/${videoId}?rel=0` + (startSec > 0 ? `&start=${startSec}` : "");
    return {
      html:
        `<figure class="yt-media-card" data-yt-id="${escapeHtml(videoId)}">` +
        `<div class="yt-player-stage">` +
        `<img class="yt-thumb-bg" src="https://i.ytimg.com/vi/${escapeHtml(videoId)}/hqdefault.jpg" alt="YouTube 影片縮圖" loading="lazy" />` +
        `<iframe class="yt-embed-iframe" src="${escapeHtml(embedUrl)}" title="YouTube video player" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe>` +
        `</div>` +
        `<figcaption class="yt-card-bar">` +
        `<a class="yt-thumb-mini-wrap" href="${escapeHtml(watchUrl)}" target="_blank" rel="noopener noreferrer"><img class="yt-thumb-mini" src="https://i.ytimg.com/vi/${escapeHtml(videoId)}/mqdefault.jpg" alt="影片縮圖" loading="lazy" /></a>` +
        `<div class="yt-card-info"><span class="yt-badge mono-label">YOUTUBE VIDEO</span><a class="yt-card-title" href="${escapeHtml(watchUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(watchUrl)} ↗</a></div>` +
        `</figcaption></figure>`
    };
  }

  function stripMarkdownSyntax(raw) {
    return String(raw || "")
      .replace(/<[^>]+>/g, "")
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, slug, label) => {
        if (label) return label.trim();
        const found = state.manifest ? state.manifest.items.find((i) => i.slug === slug.trim()) : null;
        return found ? found.title : slug.trim();
      })
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\*\*([\s\S]+?)\*\*/g, "$1")
      .replace(/__([\s\S]+?)__/g, "$1")
      .replace(/~~([\s\S]+?)~~/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/^\*+|\*+$/g, "")
      .trim();
  }

  function parseHtmlContent(rawHtml) {
    const headings = [];
    // 若 HTML 段落中單獨放了一行純文字 YouTube 網址，自動轉為縮圖與內嵌播放器
    let processed = rawHtml.replace(/<p[^>]*>\s*(https?:\/\/[^\s<]+)\s*<\/p>/gi, (full, urlCandidate) => {
      const yt = extractStandaloneYouTube(urlCandidate);
      return yt ? yt.html : full;
    });
    // 解析雙向連結 [[slug|label]]
    processed = processed.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, targetSlug, customLabel) => {
      const cleanSlug = targetSlug.trim();
      const found = state.manifest ? state.manifest.items.find((i) => i.slug === cleanSlug) : null;
      const routeMap = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" };
      const routePrefix = found ? (routeMap[found.type] || "notes") : "notes";
      const label = customLabel ? customLabel.trim() : found ? found.title : cleanSlug;
      return `<a href="#/${routePrefix}/${encodeURIComponent(cleanSlug)}" class="wikilink">${escapeHtml(label)}</a>`;
    });

    // 為 HTML 內的 h2 / h3 自動補上目錄錨點 ID
    processed = processed.replace(/<h([23])([^>]*)>([\s\S]*?)<\/h\1>/gi, (full, lvl, attrs, inner) => {
      const plainText = stripMarkdownSyntax(inner);
      const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
      const id =
        idMatch ? idMatch[1] : "sec-" + headings.length + "-" + plainText.toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, "-");
      headings.push({ id, level: Number(lvl), text: plainText });
      if (idMatch) return full;
      return `<h${lvl}${attrs} id="${escapeHtml(id)}">${inner}</h${lvl}>`;
    });

    return { html: processed, headings };
  }

  function parseMarkdown(md) {
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    const headings = [];
    let inCode = false;
    let codeBuffer = [];
    let listType = null;
    let listBuffer = [];
    let quoteBuffer = [];
    let tableBuffer = [];
    let paragraphBuffer = [];

    const flushParagraph = () => {
      if (paragraphBuffer.length > 0) {
        out.push(`<p>${paragraphBuffer.map(renderInline).join("<br />")}</p>`);
        paragraphBuffer = [];
      }
    };

    const flushList = () => {
      if (listBuffer.length > 0) {
        out.push(`<${listType}>${listBuffer.map((li) => `<li>${renderInline(li)}</li>`).join("")}</${listType}>`);
        listBuffer = [];
        listType = null;
      }
    };

    const flushQuote = () => {
      if (quoteBuffer.length > 0) {
        out.push(`<blockquote><p>${renderInline(quoteBuffer.join(" "))}</p></blockquote>`);
        quoteBuffer = [];
      }
    };

    const flushTable = () => {
      if (tableBuffer.length >= 2) {
        const parseRow = (r) => {
          // 保護 [[slug|顯示文字]] 內的直線符號不被表格欄位切開
          const safe = r.replace(/\[\[([^\]]*?)\|([^\]]*?)\]\]/g, "[[$1\u0000$2]]");
          return safe
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((c) => c.trim().replace(/\u0000/g, "|"));
        };
        const headers = parseRow(tableBuffer[0]);
        const rows = tableBuffer.slice(2).map(parseRow);
        out.push(`
          <table>
            <thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>
            <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`).join("")}</tbody>
          </table>
        `);
      }
      tableBuffer = [];
    };

    const flushAll = () => {
      flushParagraph();
      flushList();
      flushQuote();
      flushTable();
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (line.trim().startsWith("```")) {
        flushAll();
        if (!inCode) {
          inCode = true;
          codeBuffer = [];
        } else {
          out.push(`<pre><code>${escapeHtml(codeBuffer.join("\n"))}</code></pre>`);
          inCode = false;
        }
        continue;
      }

      if (inCode) {
        codeBuffer.push(line);
        continue;
      }

      const trimmed = line.trim();

      if (!trimmed) {
        flushAll();
        continue;
      }

      // 表格
      if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
        flushParagraph();
        flushList();
        flushQuote();
        tableBuffer.push(trimmed);
        continue;
      } else if (tableBuffer.length > 0) {
        flushTable();
      }

      // 原生支援在 Markdown 中直接撰寫 HTML 區塊與媒體標籤
      if (/^<\/?(div|section|aside|figure|figcaption|details|summary|table|thead|tbody|tr|td|th|iframe|blockquote|p|ul|ol|li|h[1-6]|hr|br|img|video|audio|a|span)\b/i.test(trimmed)) {
        flushAll();
        out.push(line);
        continue;
      }

      // 單行獨立 YouTube 網址自動渲染為影片縮圖＋內嵌播放器
      const ytBlock = extractStandaloneYouTube(trimmed);
      if (ytBlock) {
        flushAll();
        out.push(ytBlock.html);
        continue;
      }

      // 分隔線
      if (/^(---|\*\*\*|___)$/.test(trimmed)) {
        flushAll();
        out.push("<hr />");
        continue;
      }

      // 標題 (忽略 H1 因為頁首已渲染主標題，若寫了 H1 自動轉 H2)
      const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (hMatch) {
        flushAll();
        const rawLevel = hMatch[1].length;
        const level = rawLevel === 1 ? 2 : rawLevel;
        const text = hMatch[2].trim();
        const cleanHeading = stripMarkdownSyntax(text);
        const id = "sec-" + headings.length + "-" + cleanHeading.toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, "-");
        headings.push({ id, level, text: cleanHeading });
        out.push(`<h${level} id="${escapeHtml(id)}">${renderInline(text)}</h${level}>`);
        continue;
      }

      // 引用區塊
      if (trimmed.startsWith(">")) {
        flushParagraph();
        flushList();
        quoteBuffer.push(trimmed.replace(/^>\s?/, ""));
        continue;
      } else if (quoteBuffer.length > 0) {
        flushQuote();
      }

      // 無序清單
      const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
      if (ulMatch) {
        flushParagraph();
        if (listType && listType !== "ul") flushList();
        listType = "ul";
        listBuffer.push(ulMatch[1]);
        continue;
      }

      // 有序清單
      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        flushParagraph();
        if (listType && listType !== "ol") flushList();
        listType = "ol";
        listBuffer.push(olMatch[1]);
        continue;
      }

      if (listBuffer.length > 0) {
        flushList();
      }

      paragraphBuffer.push(trimmed);
    }

    flushAll();
    return { html: out.join("\n"), headings };
  }

  function renderInline(text) {
    let s = escapeHtml(text);

    // 行內程式碼 `code`
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");

    // 粗體與斜體
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");

    // 雙向連結 [[slug|顯示名稱]] 或 [[slug]]
    s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, targetSlug, customLabel) => {
      const cleanSlug = targetSlug.trim();
      const found = state.manifest
        ? state.manifest.items.find((i) => i.slug === cleanSlug)
        : null;
      const routeMap = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" };
      const routePrefix = found ? (routeMap[found.type] || "notes") : "notes";
      const label = customLabel ? customLabel.trim() : found ? found.title : cleanSlug;
      return `<a href="#/${routePrefix}/${encodeURIComponent(cleanSlug)}" class="wikilink">${label}</a>`;
    });

    // 圖片語法 ![alt](url)
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, url) => {
      const cap = alt ? `<figcaption>${alt}</figcaption>` : "";
      return `<figure class="craft-figure"><img src="${url}" alt="${alt}" loading="lazy" />${cap}</figure>`;
    });

    // 一般連結 [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
      const external = url.startsWith("http") ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${url}"${external}>${label}</a>`;
    });

    return s;
  }

  // =========================================================================
  // 全站搜尋與快捷鍵
  // =========================================================================
  function prefetchArticleByHref(href) {
    if (!href || !state.manifest || !Array.isArray(state.manifest.items)) return;
    const m = String(href).match(/^#\/(?:essays|notes|workshops|letters)\/([^/?#]+)/);
    if (!m) return;
    let slug = m[1];
    try {
      slug = decodeURIComponent(slug);
    } catch (_) {}
    const found = state.manifest.items.find((it) => it.slug === slug);
    if (found && found.path && !state.contentCache.has(found.path)) {
      loadMarkdown(found.path).catch(() => {});
    }
  }

  function bindGlobalEvents() {
    window.addEventListener("hashchange", handleRoute);

    // 滑鼠懸停或手指觸碰文章連結時預載 Markdown，點開瞬間展開
    document.addEventListener(
      "pointerenter",
      (e) => {
        const a = e.target && e.target.closest ? e.target.closest('a[href^="#/"]') : null;
        if (a) prefetchArticleByHref(a.getAttribute("href"));
      },
      true
    );
    document.addEventListener(
      "touchstart",
      (e) => {
        const a = e.target && e.target.closest ? e.target.closest('a[href^="#/"]') : null;
        if (a) prefetchArticleByHref(a.getAttribute("href"));
      },
      { passive: true }
    );

    // 閱讀進度細線
    window.addEventListener(
      "scroll",
      () => {
        const prose = document.getElementById("article-prose");
        const bar = document.getElementById("reading-progress");
        if (!prose || !bar) return;
        const scrollTop = window.scrollY;
        const docHeight = document.documentElement.scrollHeight - window.innerHeight;
        const pct = docHeight > 0 ? Math.min(100, Math.max(0, (scrollTop / docHeight) * 100)) : 0;
        bar.style.width = `${pct}%`;
      },
      { passive: true }
    );

    // 晨讀 / 夜讀切換
    document.getElementById("theme-toggle-btn").addEventListener("click", () => {
      applyTheme(state.theme === "paper" ? "night" : "paper");
    });

    // 搜尋對話框
    const modal = document.getElementById("search-modal");
    const openBtn = document.getElementById("open-search-btn");
    const closeBtn = document.getElementById("close-search-btn");
    const input = document.getElementById("global-search-input");

    const openSearch = () => {
      modal.hidden = false;
      input.value = "";
      renderSearchResults("");
      setTimeout(() => input.focus(), 20);
    };

    const closeSearch = () => {
      modal.hidden = true;
    };

    openBtn.addEventListener("click", openSearch);
    closeBtn.addEventListener("click", closeSearch);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeSearch();
    });

    window.addEventListener("keydown", (e) => {
      const qrModal = document.getElementById("qr-share-modal");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        modal.hidden ? openSearch() : closeSearch();
      } else if (e.key === "Escape") {
        if (!modal.hidden) closeSearch();
        if (qrModal && !qrModal.hidden) qrModal.hidden = true;
      }
    });

    // 講堂 QR Code 對話框事件綁定
    const qrModal = document.getElementById("qr-share-modal");
    document.getElementById("close-qr-modal-btn")?.addEventListener("click", () => {
      if (qrModal) qrModal.hidden = true;
    });
    qrModal?.addEventListener("click", (e) => {
      if (e.target === qrModal) qrModal.hidden = true;
    });
    document.getElementById("qr-copy-link-btn")?.addEventListener("click", async () => {
      if (!currentQrContext.url) return;
      try {
        await navigator.clipboard.writeText(currentQrContext.url);
        const cap = document.getElementById("qr-url-caption");
        if (cap) cap.textContent = "✓ 已複製分享連結至剪貼簿！";
      } catch (_) {}
    });
    document.getElementById("qr-download-png-btn")?.addEventListener("click", () => {
      if (!currentQrContext.svgMarkup) return;
      const svgBlob = new Blob([currentQrContext.svgMarkup], { type: "image/svg+xml;charset=utf-8" });
      const blobUrl = URL.createObjectURL(svgBlob);
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = 1024;
        canvas.height = 1024;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, 1024, 1024);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0, 1024, 1024);
        URL.revokeObjectURL(blobUrl);
        canvas.toBlob((pngBlob) => {
          if (!pngBlob) return;
          const dlUrl = URL.createObjectURL(pngBlob);
          const a = document.createElement("a");
          a.href = dlUrl;
          a.download = `qr-${currentQrContext.slug}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(dlUrl), 1000);
        }, "image/png");
      };
      img.src = blobUrl;
    });

    input.addEventListener("input", () => {
      renderSearchResults(input.value.trim());
    });
  }

  function highlightMatches(rawStr, terms) {
    let safe = escapeHtml(rawStr || "");
    if (!terms.length) return safe;
    const escapedTerms = terms
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .filter(Boolean);
    if (!escapedTerms.length) return safe;
    const re = new RegExp(`(${escapedTerms.join("|")})`, "gi");
    return safe.replace(re, '<mark class="search-hl">$1</mark>');
  }

  function buildBodySnippet(item, terms) {
    const body = item.searchText || "";
    if (!terms.length || !body) return escapeHtml(item.summary || "");
    const lowerBody = body.toLowerCase();
    let hitPos = -1;
    for (const t of terms) {
      const idx = lowerBody.indexOf(t);
      if (idx >= 0) {
        hitPos = idx;
        break;
      }
    }
    if (hitPos === -1) {
      return highlightMatches(item.summary || body.slice(0, 90), terms);
    }
    const start = Math.max(0, hitPos - 28);
    const end = Math.min(body.length, hitPos + 78);
    const prefix = start > 0 ? "⋯" : "";
    const suffix = end < body.length ? "⋯" : "";
    return prefix + highlightMatches(body.slice(start, end), terms) + suffix;
  }

  function renderSearchResults(query) {
    const resultsEl = document.getElementById("search-results");
    if (!state.manifest) return;

    const items = state.manifest.items;
    const terms = query
      .toLowerCase()
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const matched = !terms.length
      ? items.slice(0, 6)
      : items.filter((item) => {
          const hay = [item.title, item.summary, ...(item.tags || []), item.searchText || ""].join(" ").toLowerCase();
          return terms.every((t) => hay.includes(t));
        });

    if (matched.length === 0) {
      resultsEl.innerHTML = `<div style="padding:20px 4px; color:var(--ink-muted); font-size:0.9rem;">沒有找到符合「${escapeHtml(query)}」的標題或內文段落。</div>`;
      return;
    }

    resultsEl.innerHTML = matched
      .slice(0, 20)
      .map((item) => {
        const prefix = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" }[item.type] || "notes";
        const tagLine = (item.tags || []).length ? ` · #${(item.tags || []).join(" #")}` : "";
        return `
          <a href="#/${prefix}/${encodeURIComponent(item.slug)}" class="search-hit" data-search-hit>
            <div class="search-hit-meta mono-label">${escapeHtml(TYPE_LABELS[item.type])} · ${escapeHtml(formatDateDot(item.date))}${escapeHtml(tagLine)}</div>
            <div class="search-hit-title">${highlightMatches(item.title, terms)}</div>
            <div class="search-hit-desc">${buildBodySnippet(item, terms)}</div>
          </a>
        `;
      })
      .join("");

    resultsEl.querySelectorAll("[data-search-hit]").forEach((el) => {
      el.addEventListener("click", () => {
        document.getElementById("search-modal").hidden = true;
      });
    });
  }

  // =========================================================================
  // 工具函式
  // =========================================================================
  function formatDateDot(dateStr) {
    if (!dateStr) return "";
    return dateStr.replace(/-/g, ".");
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // 全域圖片防破圖備援：若剛上傳的圖片因 GitHub Pages 建置延遲回傳 404，自動從 GitHub Raw 主分支補載
  document.addEventListener(
    "error",
    (ev) => {
      const img = ev.target;
      if (!img || img.tagName !== "IMG" || img.dataset.rawFallbackTried === "1") return;
      const rawSrc = img.getAttribute("src") || img.src || "";
      const m = rawSrc.match(/(?:^|\/)(assets\/uploads\/.+)$/i);
      if (!m) return;
      let relPath = m[1];
      try {
        relPath = decodeURIComponent(relPath);
      } catch (_) {}
      const encodedRel = relPath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      img.dataset.rawFallbackTried = "1";
      img.src = `https://raw.githubusercontent.com/deediaoyeh/personal-site/main/${encodedRel}`;
    },
    true
  );

  document.addEventListener("DOMContentLoaded", init);
})();
