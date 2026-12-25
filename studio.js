/**
 * studio.js — 書齋離線編輯工作台前端控制器（含 Markdown / 視覺化 HTML / HTML 原始碼三模文章編輯器 ＋ 全站 HTML 網頁編輯器）
 */
(function () {
  "use strict";

  const PRESETS = {
    "warm-paper": {
      preset: "warm-paper",
      bgPaper: "#f5f2eb",
      bgSubtle: "#ece7dd",
      bgElevated: "#faf8f4",
      inkPrimary: "#1d1c19",
      inkSecondary: "#534f46",
      inkMuted: "#857f73",
      accent: "#6e5039",
      accentMoss: "#485643"
    },
    "linen-slate": {
      preset: "linen-slate",
      bgPaper: "#f1f0ec",
      bgSubtle: "#e5e4de",
      bgElevated: "#f7f6f3",
      inkPrimary: "#191a1c",
      inkSecondary: "#4b4e52",
      inkMuted: "#7c8085",
      accent: "#3d5245",
      accentMoss: "#3d5245"
    },
    "classic-ivory": {
      preset: "classic-ivory",
      bgPaper: "#faf7f0",
      bgSubtle: "#f0ebe0",
      bgElevated: "#ffffff",
      inkPrimary: "#221e1a",
      inkSecondary: "#595047",
      inkMuted: "#8c8277",
      accent: "#7d4632",
      accentMoss: "#4d5e47"
    },
    "stone-minimal": {
      preset: "stone-minimal",
      bgPaper: "#ededeb",
      bgSubtle: "#e2e2df",
      bgElevated: "#f5f5f3",
      inkPrimary: "#161616",
      inkSecondary: "#4a4a48",
      inkMuted: "#7a7a77",
      accent: "#383836",
      accentMoss: "#455242"
    }
  };

  const HTML_BLOCKS = {
    callout: `<aside class="callout-box">\n  <strong>書齋重點筆記</strong>\n  <p>在此寫下需要特別凸顯的核心原則、提醒或研究結論。</p>\n</aside>\n`,
    twocol: `<div class="two-col-html">\n  <div>\n    <h3>觀點 A</h3>\n    <p>左側對照說明內容。</p>\n  </div>\n  <div>\n    <h3>觀點 B</h3>\n    <p>右側對照說明內容。</p>\n  </div>\n</div>\n`,
    details: `<details class="craft-details">\n  <summary>點擊展開延伸思考或常見問答</summary>\n  <p style="margin-top:10px;">這裡放置展開後的詳細補充說明。</p>\n</details>\n`,
    table: `<table>\n  <thead>\n    <tr><th>面向</th><th>傳統做法</th><th>書齋系統做法</th></tr>\n  </thead>\n  <tbody>\n    <tr><td>核心差異</td><td>追逐即時熱點</td><td>累積常青結構</td></tr>\n  </tbody>\n</table>\n`,
    section: `\n<section class="home-section">\n  <span class="section-kicker mono-label">CUSTOM SECTION</span>\n  <h2 class="section-heading serif">自訂章節標題</h2>\n  <p style="color:var(--ink-secondary); max-width:62ch;">在此編寫自訂 HTML 區塊內容⋯</p>\n</section>\n`,
    cta: `\n<div class="newsletter-panel">\n  <span class="section-kicker mono-label">SPECIAL INVITATION</span>\n  <h3 class="newsletter-title serif">自訂行動呼籲或專案邀請</h3>\n  <p class="newsletter-promise" style="margin-bottom:16px;">說明你的諮詢服務、專題計畫或讀者專屬資源。</p>\n  <a href="#/about" class="studio-btn studio-btn-primary">進一步了解 →</a>\n</div>\n`
  };

  const state = {
    activeTab: "content",
    config: null,
    theme: null,
    manifest: { items: [] },
    webFiles: [],
    media: [],
    csrfToken: "",
    currentWebFile: { path: "index.html", isCore: true },
    filterType: "all",
    searchQuery: "",
    editorMode: "markdown", // "markdown" | "wysiwyg" | "html-source"
    docFormat: "markdown",  // "markdown" | "html"
    currentDoc: {
      originalSlug: "",
      originalType: "",
      isNew: false
    },
    attachedResources: [],
    nlRecords: [],
    dirty: false,
    dirtyScopes: {
      content: false,
      html: false,
      config: false,
      theme: false
    }
  };

  // =========================================================================
  // 啟動載入
  // =========================================================================
  // 攔截同源 /api/studio/* 寫入請求自動附加 X-Studio-CSRF 權杖，若階段逾時則自動回導至雙重認證頁
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function (input, initOpts) {
    const urlStr = typeof input === "string" ? input : input.url || "";
    const opts = initOpts ? { ...initOpts } : {};
    const method = (opts.method || "GET").toUpperCase();
    if (urlStr.startsWith("/api/studio/") && method !== "GET" && state.csrfToken) {
      opts.headers = { ...(opts.headers || {}), "X-Studio-CSRF": state.csrfToken };
    }
    const resp = await nativeFetch(input, opts);
    if (resp.status === 401 && urlStr.startsWith("/api/studio/") && !window.__STUDIO_IS_CLOUD__) {
      window.location.reload();
    }
    return resp;
  };

  async function init() {
    if (window.__STUDIO_IS_CLOUD__ && window.__STUDIO_CLOUD_LOCKED__) {
      return;
    }
    bindTabs();
    bindContentStudioEvents();
    bindHtmlPageEditorEvents();
    bindConfigAndThemeEvents();
    bindGlobalShortcuts();
    bindAutoDraftProtection();

    try {
      const res = await fetch("/api/studio/bootstrap");
      if (!res.ok) throw new Error("請先通過雙重認證後進入工作台");
      const data = await res.json();

      state.csrfToken = data.csrfToken || "";
      state.config = data.config;
      state.theme = data.theme;
      state.manifest = data.manifest;
      state.webFiles = data.webFiles || [];
      state.media = data.media || [];
      if (data.authUser && typeof window.__STUDIO_APPLY_PERMISSIONS__ === "function") {
        window.__STUDIO_APPLY_PERMISSIONS__(data.authUser);
      }

      populateConfigForms();
      populateThemeForm();
      renderSidebarList();
      renderWebFilesList();
      populateWikilinkPicker();
      updateGitBadge(data.git);

      if (state.manifest.items.length > 0) {
        const first = state.manifest.items[0];
        await selectDoc(first.type, first.slug);
      } else {
        startNewDoc("essay");
      }

      if (state.webFiles.length > 0) {
        await selectWebFile(state.webFiles[0].path);
      }
      checkAutoDraftRecovery(true);
    } catch (err) {
      setStatus("無法連接本機編輯服務 — 請執行 python3 server.py", "is-dirty");
    }
  }

  // =========================================================================
  // 寫作防呆：每 3 秒自動暫存草稿至瀏覽器 localStorage ＋ 誤關分頁提醒
  // =========================================================================
  const AUTODRAFT_KEY = "__deediao_studio_autodraft_v1";
  let autoDraftTimer = null;

  function collectCurrentDraftSnapshot() {
    const bodyVal =
      state.editorMode === "wysiwyg"
        ? document.getElementById("doc-wysiwyg")?.innerHTML || ""
        : document.getElementById("doc-body")?.value || "";
    return {
      savedAt: new Date().toISOString(),
      originalSlug: state.currentDoc.originalSlug || "",
      originalType: state.currentDoc.originalType || "",
      isNew: Boolean(state.currentDoc.isNew),
      docFormat: state.docFormat || "markdown",
      editorMode: state.editorMode || "markdown",
      title: document.getElementById("doc-title")?.value || "",
      type: document.getElementById("doc-type")?.value || "essay",
      pinned: Boolean(document.getElementById("doc-pinned")?.checked),
      slug: document.getElementById("doc-slug")?.value || "",
      date: document.getElementById("doc-date")?.value || todayStr(),
      tags: document.getElementById("doc-tags")?.value || "",
      stage: document.getElementById("doc-stage")?.value || "seedling",
      noteCode: document.getElementById("doc-notecode")?.value || "",
      issue: document.getElementById("doc-issue")?.value || "",
      resourceLabel: document.getElementById("doc-resource-label")?.value || "",
      resourceUrl: document.getElementById("doc-resource-url")?.value || "",
      attachedResources: state.attachedResources || [],
      summary: document.getElementById("doc-summary")?.value || "",
      takeaway: document.getElementById("doc-takeaway")?.value || "",
      faqs: state.docFaqs || [],
      body: bodyVal
    };
  }

  function persistAutoDraftNow() {
    if (!state.dirtyScopes.content) return;
    try {
      const snap = collectCurrentDraftSnapshot();
      if (!snap.title.trim() && !snap.body.trim()) return;
      localStorage.setItem(AUTODRAFT_KEY, JSON.stringify(snap));
      const tStr = new Date().toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" });
      setStatus(`尚有未儲存修改（已於 ${tStr} 自動暫存草稿 · 按 ⌘S 正式寫入網站）`, "is-dirty");
    } catch (_) {}
  }

  function clearAutoDraft() {
    clearTimeout(autoDraftTimer);
    try {
      localStorage.removeItem(AUTODRAFT_KEY);
    } catch (_) {}
    const bar = document.getElementById("autodraft-recovery-bar");
    if (bar) bar.hidden = true;
  }

  function checkAutoDraftRecovery(onStartup = false) {
    const bar = document.getElementById("autodraft-recovery-bar");
    const textEl = document.getElementById("autodraft-recovery-text");
    if (!bar || !textEl) return;
    try {
      const raw = localStorage.getItem(AUTODRAFT_KEY);
      if (!raw) {
        bar.hidden = true;
        return;
      }
      const snap = JSON.parse(raw);
      const curBody = document.getElementById("doc-body")?.value || "";
      const curTitle = document.getElementById("doc-title")?.value || "";
      const sameDoc =
        onStartup ||
        snap.slug === (document.getElementById("doc-slug")?.value || "") ||
        (snap.originalSlug && snap.originalSlug === state.currentDoc.originalSlug);

      if (!sameDoc || (snap.body === curBody && snap.title === curTitle)) {
        bar.hidden = true;
        return;
      }

      const d = new Date(snap.savedAt);
      const timeLabel = isNaN(d.getTime())
        ? ""
        : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      const titlePreview = snap.title.trim() || snap.slug || "未命名草稿";
      textEl.textContent = `🛡️ 偵測到尚未儲存的自動暫存草稿：「${titlePreview}」（暫存於 ${timeLabel}）`;
      bar.hidden = false;
    } catch (_) {
      bar.hidden = true;
    }
  }

  function bindAutoDraftProtection() {
    document.getElementById("btn-restore-autodraft")?.addEventListener("click", () => {
      try {
        const raw = localStorage.getItem(AUTODRAFT_KEY);
        if (!raw) return;
        const snap = JSON.parse(raw);
        state.currentDoc = {
          originalSlug: snap.originalSlug || "",
          originalType: snap.originalType || "",
          isNew: Boolean(snap.isNew)
        };
        state.docFormat = snap.docFormat || "markdown";
        document.getElementById("doc-title").value = snap.title || "";
        document.getElementById("doc-type").value = snap.type || "essay";
        const pinnedEl = document.getElementById("doc-pinned");
        if (pinnedEl) {
          pinnedEl.checked = Boolean(snap.pinned);
          const pinLbl = document.getElementById("doc-pinned-label");
          if (pinLbl) pinLbl.textContent = pinnedEl.checked ? "已置頂" : "置頂";
        }
        document.getElementById("doc-slug").value = snap.slug || "";
        document.getElementById("doc-date").value = snap.date || todayStr();
        document.getElementById("doc-tags").value = snap.tags || "";
        document.getElementById("doc-stage").value = snap.stage || "seedling";
        document.getElementById("doc-notecode").value = snap.noteCode || "";
        document.getElementById("doc-issue").value = snap.issue || "";
        document.getElementById("doc-resource-label").value = snap.resourceLabel || "";
        document.getElementById("doc-resource-url").value = snap.resourceUrl || "";
        state.attachedResources = Array.isArray(snap.attachedResources) ? snap.attachedResources : [];
        renderAttachedResourcesList();
        document.getElementById("doc-summary").value = snap.summary || "";
        const takeawayEl = document.getElementById("doc-takeaway");
        if (takeawayEl) takeawayEl.value = snap.takeaway || "";
        state.docFaqs = Array.isArray(snap.faqs) ? snap.faqs : [];
        renderFaqEditorList();
        document.getElementById("doc-body").value = snap.body || "";
        document.getElementById("doc-wysiwyg").innerHTML =
          state.docFormat === "html" ? snap.body || "<p><br></p>" : simplePreviewMarkdown(snap.body || "");

        applyEditorModeUI(snap.editorMode || (state.docFormat === "html" ? "wysiwyg" : "markdown"), false);
        toggleTypeSpecificFields(snap.type || "essay");
        renderTagSuggestions();
        renderLiveContentPreview();
        state.dirty = true;
        state.dirtyScopes.content = true;
        document.getElementById("autodraft-recovery-bar").hidden = true;
        setStatus("✓ 已還原上次自動暫存的草稿 — 確認無誤後請按 ⌘S 正式儲存", "is-dirty");
      } catch (_) {}
    });

    document.getElementById("btn-discard-autodraft")?.addEventListener("click", () => {
      clearAutoDraft();
      setStatus("已捨棄本機暫存草稿");
    });

    window.addEventListener("beforeunload", (e) => {
      if (state.dirty) {
        persistAutoDraftNow();
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  function setStatus(msg, cls = "") {
    const el = document.getElementById("studio-status");
    el.textContent = msg;
    el.className = `studio-status ${cls}`;
  }

  function markDirty(explicitScope) {
    state.dirty = true;
    const scope =
      explicitScope ||
      (state.activeTab === "content"
        ? "content"
        : state.activeTab === "html"
        ? "html"
        : state.activeTab === "theme"
        ? "theme"
        : "config");
    state.dirtyScopes[scope] = true;
    setStatus("尚有未儲存的修改（按 ⌘S 儲存全部分頁變更）", "is-dirty");
    if (scope === "content") {
      clearTimeout(autoDraftTimer);
      autoDraftTimer = setTimeout(persistAutoDraftNow, 3000);
    }
  }

  function updateGitBadge(gitInfo) {
    const el = document.getElementById("git-changed-count");
    if (!el || !gitInfo) return;
    el.textContent = gitInfo.initialized ? `${gitInfo.changedCount} 個檔案待同步` : "尚未初始化 Git";

    const remoteUrl = gitInfo.remoteUrl || "https://github.com/deediaoyeh/personal-site.git";
    const remoteInput = document.getElementById("git-remote-input");
    if (remoteInput && !remoteInput.value) {
      remoteInput.value = remoteUrl;
    }
    updateGitHubDisplayUrls(remoteUrl);
  }

  function updateGitHubDisplayUrls(remoteUrl) {
    const cleanRepo = remoteUrl.replace(/\.git$/i, "");
    const repoEl = document.getElementById("display-github-repo");
    const pagesEl = document.getElementById("display-github-pages");
    if (repoEl) repoEl.textContent = cleanRepo;
    const m = cleanRepo.match(/github\.com[:/]([^/]+)\/([^/]+)$/i);
    if (pagesEl && m) {
      pagesEl.textContent = `https://${m[1]}.github.io/${m[2]}/`;
    }
  }

  // =========================================================================
  // 頂部分頁切換
  // =========================================================================
  function bindTabs() {
    document.querySelectorAll(".studio-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTab = btn.dataset.tab;
        document.querySelectorAll(".studio-tab").forEach((b) => b.classList.toggle("is-active", b === btn));
        document.querySelectorAll(".studio-panel").forEach((panel) => {
          panel.hidden = panel.id !== `tab-${state.activeTab}`;
        });
        if (state.activeTab === "sync") {
          populateScheduleLetterPicker();
          loadNewsletterRecords();
          renderUnsentArticlePicker();
          renderNewsletterAdsManager();
        }
        if (state.activeTab === "staff" && typeof window.__STUDIO_LOAD_STAFF__ === "function") {
          window.__STUDIO_LOAD_STAFF__();
        }
      });
    });

    document.querySelectorAll("[data-refresh-iframe]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const iframe = document.getElementById(btn.dataset.refreshIframe);
        if (iframe && iframe.contentWindow) {
          iframe.contentWindow.location.reload();
        }
      });
    });
  }

  // =========================================================================
  // Tab 1: 內容寫作台（支援 Markdown / 視覺化 HTML / HTML 原始碼）
  // =========================================================================
  function renderSidebarList() {
    const listEl = document.getElementById("sidebar-item-list");
    const q = state.searchQuery.toLowerCase();

    const filtered = state.manifest.items.filter((item) => {
      if (state.filterType !== "all" && item.type !== state.filterType) return false;
      if (q) {
        const hay = `${item.title} ${item.summary} ${(item.tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const typeTag = { essay: "長文", note: "筆記", workshop: "低調上課中", letter: "電子報" };

    // 置頂文章自動排在側邊欄最上方，同為置頂或未置頂則維持日期新到舊
    filtered.sort((a, b) => {
      const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      return String(b.date || "").localeCompare(String(a.date || ""));
    });

    listEl.innerHTML = filtered
      .map((item) => {
        const selected =
          item.slug === state.currentDoc.originalSlug && item.type === state.currentDoc.originalType;
        const fmtBadge = item.format === "html" ? " · HTML" : "";
        const pinBadge = item.pinned ? `<span class="sidebar-pin-badge">置頂</span>` : "";
        const isPinned = Boolean(item.pinned);
        return `
          <div class="sidebar-item-wrap">
            <button type="button" class="sidebar-item ${selected ? "is-selected" : ""}" data-doc-type="${escapeAttr(item.type)}" data-doc-slug="${escapeAttr(item.slug)}">
              <div class="sidebar-item-meta mono-label">${typeTag[item.type] || item.type} · ${escapeHtml(item.date)}${fmtBadge}${pinBadge}</div>
              <div class="sidebar-item-title">${escapeHtml(item.title)}</div>
            </button>
            <button type="button" class="sidebar-quick-pin${isPinned ? " is-pinned" : ""}" data-quick-pin-type="${escapeAttr(item.type)}" data-quick-pin-slug="${escapeAttr(item.slug)}" data-quick-pin-next="${isPinned ? "0" : "1"}" title="${isPinned ? "移除置頂（立即同步）" : "置頂此篇（立即同步）"}" aria-label="${isPinned ? "移除置頂" : "置頂此篇"}">${isPinned ? "已" : "頂"}</button>
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll("[data-doc-slug]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectDoc(btn.dataset.docType, btn.dataset.docSlug);
      });
    });

    listEl.querySelectorAll("[data-quick-pin-slug]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        togglePinImmediately(
          btn.dataset.quickPinType,
          btn.dataset.quickPinSlug,
          btn.dataset.quickPinNext === "1"
        );
      });
    });
  }

  async function togglePinImmediately(docType, slug, nextPinned) {
    if (!docType || !slug || !state.manifest || !Array.isArray(state.manifest.items)) return;

    // 1. 0 毫秒樂觀更新 UI（側邊欄立刻置頂/取消置頂，不需等待網路）
    const targetItem = state.manifest.items.find((it) => it.type === docType && it.slug === slug);
    const prevPinned = Boolean(targetItem && targetItem.pinned);
    if (targetItem) {
      if (nextPinned) targetItem.pinned = true;
      else delete targetItem.pinned;
    }
    if (state.currentDoc.originalSlug === slug && state.currentDoc.originalType === docType) {
      const pinnedEl = document.getElementById("doc-pinned");
      if (pinnedEl) pinnedEl.checked = nextPinned;
      const pinLbl = document.getElementById("doc-pinned-label");
      if (pinLbl) pinLbl.textContent = nextPinned ? "已置頂" : "置頂";
    }
    renderSidebarList();
    setStatus(nextPinned ? "已置頂 · 正在背景極速同步⋯" : "已移除置頂 · 正在背景極速同步⋯");

    // 2. 背景寫入（本機走 < 15ms 極速端點並背景 Git 推送；雲端無該端點時自動回退 /api/studio/item）
    try {
      if (!window.__STUDIO_IS_CLOUD__) {
        const res = await fetch("/api/studio/item/pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: docType, slug, pinned: nextPinned })
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.message || "置頂更新失敗");
        if (data.manifest) state.manifest = data.manifest;
        setStatus(nextPinned ? "✓ 已置頂並於背景極速推送至雲端" : "✓ 已移除置頂並於背景極速推送至雲端", "is-saved");
      } else {
        const getRes = await fetch(`/api/studio/item?type=${encodeURIComponent(docType)}&slug=${encodeURIComponent(slug)}`);
        const getData = await getRes.json();
        if (!getData.ok) throw new Error(getData.message || "讀取文章失敗");
        const nextMeta = { ...(getData.meta || {}), type: docType, slug };
        if (nextPinned) nextMeta.pinned = "true";
        else delete nextMeta.pinned;
        const saveRes = await fetch("/api/studio/item", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ originalSlug: slug, originalType: docType, meta: nextMeta, body: getData.body || "" })
        });
        const saveData = await saveRes.json();
        if (!saveData.ok) throw new Error(saveData.message || "雲端置頂更新失敗");
        if (saveData.manifest) state.manifest = saveData.manifest;
        setStatus(nextPinned ? "✓ 已置頂並同步至雲端（前台數秒內自動更新）" : "✓ 已移除置頂並同步至雲端", "is-saved");
      }
      renderSidebarList();
      reloadPreviewIframes();
    } catch (err) {
      // 失敗時自動還原狀態
      if (targetItem) {
        if (prevPinned) targetItem.pinned = true;
        else delete targetItem.pinned;
      }
      if (state.currentDoc.originalSlug === slug && state.currentDoc.originalType === docType) {
        const pinnedEl = document.getElementById("doc-pinned");
        if (pinnedEl) pinnedEl.checked = prevPinned;
        const pinLbl = document.getElementById("doc-pinned-label");
        if (pinLbl) pinLbl.textContent = prevPinned ? "已置頂" : "置頂";
      }
      renderSidebarList();
      setStatus(`置頂同步失敗：${err.message}`, "is-dirty");
    }
  }

  function populateWikilinkPicker() {
    const sel = document.getElementById("insert-wikilink-select");
    sel.innerHTML =
      `<option value="">＋ 插入館藏雙向連結 [[...]]</option>` +
      state.manifest.items
        .map(
          (i) =>
            `<option value="[[${escapeAttr(i.slug)}|${escapeAttr(i.title)}]]">${escapeHtml(i.title)} (${i.slug})</option>`
        )
        .join("");
    renderTagSuggestions();
  }

  function parseTagList(raw) {
    return String(raw || "")
      .split(/[,，、]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function renderTagSuggestions() {
    const bar = document.getElementById("tag-suggestions-bar");
    const input = document.getElementById("doc-tags");
    if (!bar || !input) return;

    const currentTags = parseTagList(input.value);
    const currentSet = new Set(currentTags);

    // 統計全站所有文章、筆記、電子報「曾經用過的標籤」並依使用次數排序
    const freq = new Map();
    (state.manifest?.items || []).forEach((it) => {
      (it.tags || []).forEach((rawT) => {
        const t = String(rawT || "").trim();
        if (t) freq.set(t, (freq.get(t) || 0) + 1);
      });
    });

    const allUsedTags = [...freq.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-Hant"))
      .map(([tag]) => tag);

    if (allUsedTags.length === 0) {
      bar.innerHTML = "";
      return;
    }

    bar.innerHTML = allUsedTags
      .map((tag) => {
        const picked = currentSet.has(tag);
        return `<button type="button" class="tag-pick-chip ${picked ? "is-picked" : ""}" data-pick-tag="${escapeAttr(
          tag
        )}" title="點擊${picked ? "移除" : "加入"}此標籤">${picked ? "✓ " : "＋ "}#${escapeHtml(tag)}</button>`;
      })
      .join("");

    bar.querySelectorAll("[data-pick-tag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tag = btn.dataset.pickTag;
        const list = parseTagList(input.value);
        const idx = list.indexOf(tag);
        if (idx >= 0) {
          list.splice(idx, 1);
        } else {
          list.push(tag);
        }
        input.value = list.join(", ");
        renderTagSuggestions();
        markDirty("content");
        renderLiveContentPreview();
      });
    });
  }

  async function selectDoc(type, slug) {
    const res = await fetch(`/api/studio/item?type=${encodeURIComponent(type)}&slug=${encodeURIComponent(slug)}`);
    if (!res.ok) return;
    const { meta, body } = await res.json();

    state.currentDoc = { originalSlug: slug, originalType: type, isNew: false };
    state.docFormat = (meta.format || "markdown").toLowerCase();

    document.getElementById("doc-title").value = meta.title || "";
    document.getElementById("doc-type").value = meta.type || type;
    document.getElementById("doc-slug").value = meta.slug || slug;
    document.getElementById("doc-date").value = meta.date || todayStr();
    document.getElementById("doc-tags").value = meta.tags || "";
    document.getElementById("doc-stage").value = meta.stage || "seedling";
    document.getElementById("doc-notecode").value = meta.noteCode || "";
    document.getElementById("doc-issue").value = meta.issue || "";
    document.getElementById("doc-resource-label").value = "";
    document.getElementById("doc-resource-url").value = "";

    const loadedRes = [];
    if (meta.resources) {
      try {
        const parsed = JSON.parse(meta.resources);
        if (Array.isArray(parsed)) {
          parsed.forEach((r) => {
            if (r && r.url) loadedRes.push({ ...r });
          });
        }
      } catch (_) {}
    }
    if (meta.resourceUrl && !loadedRes.some((r) => r.url === meta.resourceUrl)) {
      loadedRes.push({
        label: meta.resourceLabel || "開啟本篇附屬教材／資料庫",
        url: meta.resourceUrl,
        ext: "LINK",
        sizeLabel: ""
      });
    }
    state.attachedResources = loadedRes;
    renderAttachedResourcesList();

    document.getElementById("doc-summary").value = meta.summary || "";
    const pinnedEl = document.getElementById("doc-pinned");
    if (pinnedEl) {
      pinnedEl.checked = String(meta.pinned || "").trim().toLowerCase() === "true" || meta.pinned === true;
      const pinLbl = document.getElementById("doc-pinned-label");
      if (pinLbl) pinLbl.textContent = pinnedEl.checked ? "已置頂" : "置頂";
    }
    const takeawayEl = document.getElementById("doc-takeaway");
    if (takeawayEl) takeawayEl.value = meta.takeaway || "";
    let loadedFaqs = [];
    if (meta.faqs) {
      try {
        const parsedF = JSON.parse(meta.faqs);
        if (Array.isArray(parsedF)) {
          loadedFaqs = parsedF
            .filter((x) => x && (x.q || x.a))
            .map((x) => ({ q: String(x.q || ""), a: String(x.a || "") }));
        }
      } catch (_) {}
    }
    state.docFaqs = loadedFaqs;
    renderFaqEditorList();
    document.getElementById("doc-body").value = body || "";
    document.getElementById("doc-wysiwyg").innerHTML =
      state.docFormat === "html" ? body || "<p><br></p>" : simplePreviewMarkdown(body || "");

    const moreDetails = document.getElementById("doc-more-fields-details");
    if (moreDetails) {
      moreDetails.open =
        state.attachedResources.length > 0 || Boolean(meta.takeaway) || state.docFaqs.length > 0;
    }

    applyEditorModeUI(state.docFormat === "html" ? "wysiwyg" : "markdown", false);
    toggleTypeSpecificFields(meta.type || type);
    renderSidebarList();
    renderTagSuggestions();
    renderLiveContentPreview();
    state.dirty = false;
    setStatus(`正在編輯：${meta.title || slug}`);
  }

  function startNewDoc(docType) {
    const count = state.manifest.items.filter((i) => i.type === docType).length + 1;
    const defaultSlug = `${docType}-${todayStr().replace(/-/g, "")}-${count}`;

    state.currentDoc = { originalSlug: "", originalType: "", isNew: true };

    document.getElementById("doc-title").value = "";
    document.getElementById("doc-type").value = docType;
    document.getElementById("doc-slug").value = defaultSlug;
    document.getElementById("doc-date").value = todayStr();
    document.getElementById("doc-tags").value = "";
    document.getElementById("doc-stage").value = "seedling";
    document.getElementById("doc-notecode").value = `NOTE · ${String(count + 20).padStart(3, "0")}`;
    document.getElementById("doc-issue").value = docType === "letter" ? String(count) : "";
    document.getElementById("doc-resource-label").value = "";
    document.getElementById("doc-resource-url").value = "";
    state.attachedResources = [];
    renderAttachedResourcesList();
    document.getElementById("doc-summary").value = "";
    const pinnedEl = document.getElementById("doc-pinned");
    if (pinnedEl) {
      pinnedEl.checked = false;
      const pinLbl = document.getElementById("doc-pinned-label");
      if (pinLbl) pinLbl.textContent = "置頂";
    }
    const takeawayEl = document.getElementById("doc-takeaway");
    if (takeawayEl) takeawayEl.value = "";
    state.docFaqs = [];
    renderFaqEditorList();
    const moreDetails = document.getElementById("doc-more-fields-details");
    if (moreDetails) moreDetails.open = false;

    if (state.editorMode === "wysiwyg" || state.editorMode === "html-source") {
      state.docFormat = "html";
      const starterHtml =
        docType === "essay"
          ? "<h2>問題背景</h2>\n<p>在此開始以 HTML 視覺化或原始碼模式撰寫你的核心論述⋯</p>\n"
          : "<p>在此輸入你的筆記或信件內容⋯</p>\n";
      document.getElementById("doc-body").value = starterHtml;
      document.getElementById("doc-wysiwyg").innerHTML = starterHtml;
    } else {
      state.docFormat = "markdown";
      const starterMd =
        docType === "essay"
          ? "## 問題背景\n\n在這裡開始書寫你的核心推論⋯\n"
          : docType === "note"
          ? "寫下單一原子概念或讀書摘錄⋯\n"
          : "週六午安，歡迎讀到新一期的電子報。\n\n## 一、本期短論\n\n";
      document.getElementById("doc-body").value = starterMd;
      document.getElementById("doc-wysiwyg").innerHTML = simplePreviewMarkdown(starterMd);
    }

    toggleTypeSpecificFields(docType);
    renderSidebarList();
    renderTagSuggestions();
    renderLiveContentPreview();
    document.getElementById("doc-title").focus();
    setStatus("已建立新草稿 — 輸入標題並按 ⌘S 即可寫入網站", "is-dirty");
  }

  function applyEditorModeUI(nextMode, convertContent = true) {
    const prevMode = state.editorMode;
    const ta = document.getElementById("doc-body");
    const wy = document.getElementById("doc-wysiwyg");

    if (convertContent && prevMode !== nextMode) {
      if (prevMode === "markdown" && (nextMode === "wysiwyg" || nextMode === "html-source")) {
        // Markdown -> HTML
        const html = state.docFormat === "html" ? ta.value : simplePreviewMarkdown(ta.value);
        ta.value = formatHtmlPretty(html);
        wy.innerHTML = html || "<p><br></p>";
        state.docFormat = "html";
        markDirty();
      } else if (prevMode === "wysiwyg" && nextMode === "html-source") {
        ta.value = formatHtmlPretty(wy.innerHTML);
        state.docFormat = "html";
      } else if (prevMode === "html-source" && nextMode === "wysiwyg") {
        wy.innerHTML = ta.value || "<p><br></p>";
        state.docFormat = "html";
      } else if ((prevMode === "wysiwyg" || prevMode === "html-source") && nextMode === "markdown") {
        const currentHtml = prevMode === "wysiwyg" ? wy.innerHTML : ta.value;
        ta.value = htmlToMarkdown(currentHtml);
        state.docFormat = "markdown";
        markDirty();
      }
    }

    state.editorMode = nextMode;
    document.querySelectorAll("[data-editor-mode]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.editorMode === nextMode);
    });

    const isMd = nextMode === "markdown";
    const isWy = nextMode === "wysiwyg";
    document.getElementById("toolbar-markdown").hidden = !isMd;
    document.getElementById("toolbar-html").hidden = isMd;
    ta.hidden = isWy;
    wy.hidden = !isWy;

    renderLiveContentPreview();
  }

  function syncSlugPrefixForType(nextType) {
    const slugInput = document.getElementById("doc-slug");
    const raw = slugInput.value.trim();
    const count =
      state.manifest.items.filter(
        (i) => i.type === nextType && !(i.slug === state.currentDoc.originalSlug && i.type === state.currentDoc.originalType)
      ).length + 1;

    if (!raw) {
      slugInput.value = `${nextType}-${todayStr().replace(/-/g, "")}-${count}`;
    } else {
      // 若為系統預設日期流水號格式 (essay-YYYYMMDD-N)，連同該分類最新序號一併更新
      const autoMatch = raw.match(/^(?:essay|note|letter|issue)-(\d{8})-\d+$/i);
      if (autoMatch) {
        slugInput.value = `${nextType}-${autoMatch[1]}-${count}`;
      } else {
        // 移除舊類型前綴後，冠上新類型前綴 (essay- / note- / letter-)
        const stripped = raw.replace(/^(?:essay|note|letter|issue)-/i, "");
        slugInput.value = stripped ? `${nextType}-${stripped}` : `${nextType}-${todayStr().replace(/-/g, "")}-${count}`;
      }
    }

    // 切換至筆記或電子報時，若專屬編號空白則自動補上預設編號
    if (nextType === "note" && !document.getElementById("doc-notecode").value.trim()) {
      document.getElementById("doc-notecode").value = `NOTE · ${String(count).padStart(3, "0")}`;
    }
    if (nextType === "letter" && !document.getElementById("doc-issue").value.trim()) {
      document.getElementById("doc-issue").value = String(count);
    }
  }

  function toggleTypeSpecificFields(type) {
    document.getElementById("wrap-note-stage").hidden = type !== "note";
    document.getElementById("wrap-note-code").hidden = type !== "note";
    document.getElementById("wrap-letter-issue").hidden = type !== "letter";
    const nlBar = document.getElementById("letter-quick-send-bar");
    if (nlBar) nlBar.hidden = type !== "letter";
  }

  // 無感淨化從 AI 對話 (Gemini / NotebookLM) 或 Google Docs 貼入的雜亂內聯字級與底色
  function sanitizePastedRichHtml(rawHtml) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawHtml, "text/html");
    const allowedTags = new Set([
      "P", "H2", "H3", "STRONG", "EM", "U", "CODE", "PRE", "BLOCKQUOTE",
      "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD",
      "A", "BR", "HR", "FIGURE", "IMG", "FIGCAPTION", "DETAILS", "SUMMARY", "ASIDE"
    ]);
    const preserveClasses = new Set(["callout-box", "two-col-html", "craft-details", "craft-figure", "yt-media-card"]);

    function cleanNode(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        return document.createTextNode(node.textContent || "");
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        return document.createDocumentFragment();
      }
      let tag = node.tagName.toUpperCase();
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "META" || tag === "LINK") {
        return document.createDocumentFragment();
      }
      if (tag === "H1") tag = "H2";
      else if (tag === "H4" || tag === "H5" || tag === "H6") tag = "H3";
      else if (tag === "B") tag = "STRONG";
      else if (tag === "I") tag = "EM";

      const frag = document.createDocumentFragment();
      Array.from(node.childNodes).forEach((ch) => {
        frag.appendChild(cleanNode(ch));
      });

      if (tag === "DIV" && !Array.from(node.classList || []).some((c) => preserveClasses.has(c))) {
        // 純包裹文字的 div 轉為段落 p，避免黏成一團
        const hasBlockChild = Array.from(node.children || []).some((el) =>
          /^(P|H[1-6]|UL|OL|TABLE|BLOCKQUOTE|PRE|DIV|FIGURE|ASIDE|DETAILS)$/i.test(el.tagName)
        );
        if (!hasBlockChild && (node.textContent || "").trim()) {
          const p = document.createElement("p");
          p.appendChild(frag);
          return p;
        }
        return frag;
      }

      if (!allowedTags.has(tag)) {
        return frag;
      }

      const outEl = document.createElement(tag.toLowerCase());
      const keptCls = Array.from(node.classList || []).filter((c) => preserveClasses.has(c));
      if (keptCls.length) outEl.className = keptCls.join(" ");

      if (tag === "A") {
        const href = (node.getAttribute("href") || "").trim();
        if (/^(https?:|mailto:|#|\.?\/)/i.test(href)) {
          outEl.setAttribute("href", href);
          if (/^https?:/i.test(href)) {
            outEl.setAttribute("target", "_blank");
            outEl.setAttribute("rel", "noopener noreferrer");
          }
        }
      } else if (tag === "IMG") {
        let src = (node.getAttribute("data-canonical-src") || node.getAttribute("src") || "").trim();
        // 自動將離線工作區 localhost 或雲端備援 GitHub Raw 網址還原為相對路徑 ./assets/...
        src = src.replace(
          /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/(?:personal-site\/)?(assets\/.+)$/i,
          (_, relPath) => {
            try {
              return `./${decodeURIComponent(relPath)}`;
            } catch (_) {
              return `./${relPath}`;
            }
          }
        );
        src = src.replace(
          /^https?:\/\/raw\.githubusercontent\.com\/deediaoyeh\/personal-site\/main\/(assets\/.+)$/i,
          (_, relPath) => {
            try {
              return `./${decodeURIComponent(relPath)}`;
            } catch (_) {
              return `./${relPath}`;
            }
          }
        );
        if (/^(https?:|data:image\/|\.?\/)/i.test(src)) {
          outEl.setAttribute("src", src);
          outEl.setAttribute("alt", node.getAttribute("alt") || "");
          outEl.setAttribute("loading", "lazy");
        } else {
          return document.createDocumentFragment();
        }
      }

      outEl.appendChild(frag);
      return outEl;
    }

    const wrapper = document.createElement("div");
    Array.from(doc.body.childNodes).forEach((ch) => {
      wrapper.appendChild(cleanNode(ch));
    });
    return wrapper.innerHTML.trim();
  }

  function bindContentStudioEvents() {
    // 三模切換器
    document.querySelectorAll("[data-editor-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyEditorModeUI(btn.dataset.editorMode, true);
      });
    });

    document.querySelectorAll("[data-filter-type]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.filterType = btn.dataset.filterType;
        document.querySelectorAll("[data-filter-type]").forEach((b) => b.classList.toggle("is-active", b === btn));
        renderSidebarList();
      });
    });

    document.getElementById("sidebar-search").addEventListener("input", (e) => {
      state.searchQuery = e.target.value.trim();
      renderSidebarList();
    });

    document.getElementById("new-essay-btn").addEventListener("click", () => startNewDoc("essay"));
    document.getElementById("new-note-btn").addEventListener("click", () => startNewDoc("note"));
    document.getElementById("new-workshop-btn")?.addEventListener("click", () => startNewDoc("workshop"));
    document.getElementById("new-letter-btn").addEventListener("click", () => startNewDoc("letter"));
    const autoLetterBtn = document.getElementById("auto-compile-letter-btn");
    if (autoLetterBtn) {
      autoLetterBtn.addEventListener("click", autoCompileNewsletterIssue);
    }

    document.getElementById("doc-pinned")?.addEventListener("change", (e) => {
      const nextPinned = e.target.checked;
      const pinLbl = document.getElementById("doc-pinned-label");
      if (pinLbl) pinLbl.textContent = nextPinned ? "已置頂" : "置頂";
      if (!state.currentDoc.isNew && state.currentDoc.originalSlug && state.currentDoc.originalType) {
        togglePinImmediately(state.currentDoc.originalType, state.currentDoc.originalSlug, nextPinned);
      } else {
        markDirty("content");
      }
    });

    document.getElementById("doc-type").addEventListener("change", (e) => {
      const nextType = e.target.value;
      syncSlugPrefixForType(nextType);
      toggleTypeSpecificFields(nextType);
      markDirty();
      renderLiveContentPreview();
    });

    [
      "doc-title",
      "doc-slug",
      "doc-date",
      "doc-tags",
      "doc-stage",
      "doc-notecode",
      "doc-issue",
      "doc-resource-label",
      "doc-resource-url",
      "doc-summary",
      "doc-takeaway",
      "doc-body"
    ].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", () => {
        markDirty();
        renderLiveContentPreview();
      });
    });

    document.getElementById("btn-add-faq")?.addEventListener("click", () => {
      if (!Array.isArray(state.docFaqs)) state.docFaqs = [];
      state.docFaqs.push({ q: "", a: "" });
      renderFaqEditorList();
      markDirty();
    });

    document.getElementById("doc-tags").addEventListener("input", renderTagSuggestions);

    // 支援 doc-body 在 HTML 原始碼模式下按 Tab 縮排
    document.getElementById("doc-body").addEventListener("keydown", handleTabIndent);

    // 視覺化 HTML 畫布：貼上來自 AI / Google 文件的富文本時，自動剝除外來字級與底色
    const wyCanvas = document.getElementById("doc-wysiwyg");
    wyCanvas.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items ? Array.from(e.clipboardData.items) : [];
      if (items.some((it) => it.kind === "file" && it.type.startsWith("image/"))) return;
      const plain = (e.clipboardData?.getData("text/plain") || "").trim();
      if (extractYouTubeIdSimple(plain)) return;
      const rawHtml = e.clipboardData?.getData("text/html") || "";
      if (!rawHtml) return;

      e.preventDefault();
      const cleaned = sanitizePastedRichHtml(rawHtml);
      if (cleaned) {
        wyCanvas.focus();
        document.execCommand("insertHTML", false, cleaned);
        document.getElementById("doc-body").value = wyCanvas.innerHTML;
        markDirty("content");
        renderLiveContentPreview();
        setStatus("✓ 已貼上內容並自動清除外來雜亂字級與底色（按 ⌘S 儲存）", "is-dirty");
      }
    });

    // 視覺化 HTML 畫布輸入連動
    wyCanvas.addEventListener("input", () => {
      document.getElementById("doc-body").value = wyCanvas.innerHTML;
      markDirty();
      renderLiveContentPreview();
    });

    // 電子報試寄與正式群發按鈕（寫作台與同步台共用）
    document.querySelectorAll("[data-nl-test-send]").forEach((btn) => {
      btn.addEventListener("click", () => sendNewsletterFromStudio(false, btn));
    });
    document.querySelectorAll("[data-nl-live-send]").forEach((btn) => {
      btn.addEventListener("click", () => sendNewsletterFromStudio(true, btn));
    });

    // 平板與窄螢幕下切換「即時預覽」與「返回編輯」
    const contentGrid = document.querySelector(".content-studio-grid");
    document.getElementById("toggle-tablet-preview-btn")?.addEventListener("click", () => {
      contentGrid?.classList.add("is-tablet-preview");
    });
    document.getElementById("close-tablet-preview-btn")?.addEventListener("click", () => {
      contentGrid?.classList.remove("is-tablet-preview");
    });

    bindAttachedResourcesManager();
    bindNewsletterScheduleEvents();

    // Markdown 工具列
    document.querySelectorAll("[data-md]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const snippets = {
          h2: "\n## 段落標題\n",
          h3: "\n### 子標題\n",
          bold: "**重點文字**",
          quote: "\n> 在此輸入引言或核心洞見。\n",
          ul: "\n- 第一點觀察\n- 第二點觀察\n",
          table: "\n| 比較面向 | 選項 A | 選項 B |\n| --- | --- | --- |\n| 核心優勢 | 說明 | 說明 |\n",
          callout: "\n" + HTML_BLOCKS.callout + "\n",
          hr: "\n---\n"
        };
        insertAtCursor(document.getElementById("doc-body"), snippets[btn.dataset.md] || "");
        markDirty();
        renderLiveContentPreview();
      });
    });

    // WYSIWYG 富文本工具列
    document.querySelectorAll("[data-wysiwyg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cmd = btn.dataset.wysiwyg;
        if (state.editorMode === "html-source") {
          // 在 HTML 原始碼模式下直接插入對應 HTML 標籤
          const rawTags = {
            p: "<p>段落內容</p>\n",
            h2: "<h2>段落標題</h2>\n",
            h3: "<h3>子標題</h3>\n",
            bold: "<strong>重點文字</strong>",
            italic: "<em>強調文字</em>",
            underline: "<u>底線文字</u>",
            ul: "<ul>\n  <li>項目一</li>\n  <li>項目二</li>\n</ul>\n",
            ol: "<ol>\n  <li>步驟一</li>\n  <li>步驟二</li>\n</ol>\n",
            blockquote: "<blockquote><p>引言內容</p></blockquote>\n",
            link: '<a href="https://">連結文字</a>',
            clean: ""
          };
          if (rawTags[cmd]) {
            insertAtCursor(document.getElementById("doc-body"), rawTags[cmd]);
          }
        } else {
          const wy = document.getElementById("doc-wysiwyg");
          wy.focus();
          if (cmd === "p" || cmd === "h2" || cmd === "h3" || cmd === "blockquote") {
            document.execCommand("formatBlock", false, cmd.toUpperCase());
          } else if (cmd === "bold") {
            document.execCommand("bold", false, null);
          } else if (cmd === "italic") {
            document.execCommand("italic", false, null);
          } else if (cmd === "underline") {
            document.execCommand("underline", false, null);
          } else if (cmd === "ul") {
            document.execCommand("insertUnorderedList", false, null);
          } else if (cmd === "ol") {
            document.execCommand("insertOrderedList", false, null);
          } else if (cmd === "link") {
            const url = window.prompt("請輸入連結網址：", "https://");
            if (url) document.execCommand("createLink", false, url);
          } else if (cmd === "clean") {
            document.execCommand("removeFormat", false, null);
          }
          document.getElementById("doc-body").value = wy.innerHTML;
        }
        markDirty();
        renderLiveContentPreview();
      });
    });

    // 插入進階 HTML 元件區塊（重點匣、雙欄卡、摺疊問答、表格）
    document.querySelectorAll("[data-html-block]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const htmlSnippet = HTML_BLOCKS[btn.dataset.htmlBlock] || "";
        if (state.editorMode === "wysiwyg") {
          const wy = document.getElementById("doc-wysiwyg");
          wy.focus();
          document.execCommand("insertHTML", false, htmlSnippet);
          document.getElementById("doc-body").value = wy.innerHTML;
        } else {
          insertAtCursor(document.getElementById("doc-body"), "\n" + htmlSnippet);
        }
        markDirty();
        renderLiveContentPreview();
      });
    });

    // 真正雙向連結插入器：在目前文章 A 插入 [[B|B標題]] 的同時，自動背景回寫反向連結 [[A|A標題]] 至文章 B
    document.getElementById("insert-wikilink-select").addEventListener("change", (e) => {
      const val = e.target.value;
      if (!val) return;
      if (state.editorMode === "wysiwyg") {
        const wy = document.getElementById("doc-wysiwyg");
        wy.focus();
        document.execCommand("insertText", false, val);
        document.getElementById("doc-body").value = wy.innerHTML;
      } else {
        insertAtCursor(document.getElementById("doc-body"), val);
      }
      e.target.value = "";
      markDirty("content");
      renderLiveContentPreview();

      const m = val.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
      if (m) {
        const targetSlug = m[1].trim();
        const targetTitle = (m[2] || targetSlug).trim();
        ensureReverseWikilink(targetSlug, targetTitle);
      }
    });

    async function ensureReverseWikilink(targetSlug, targetTitle) {
      const currentSlug = (document.getElementById("doc-slug")?.value || state.currentDoc.originalSlug || "").trim();
      const currentTitle = (document.getElementById("doc-title")?.value || currentSlug).trim();
      if (!currentSlug || !targetSlug || currentSlug === targetSlug) return;

      const targetItem = (state.manifest?.items || []).find((i) => i.slug === targetSlug);
      if (!targetItem || !targetItem.type) return;

      setStatus(`已插入連結 · 正在自動於〈${targetTitle}〉建立反向連結⋯`);
      try {
        const getRes = await fetch(
          `/api/studio/item?type=${encodeURIComponent(targetItem.type)}&slug=${encodeURIComponent(targetSlug)}`
        );
        const getData = await getRes.json();
        if (!getData.ok) throw new Error(getData.message || "無法讀取目標文章");

        const meta = { ...(getData.meta || {}), type: targetItem.type, slug: targetSlug };
        let body = String(getData.body || "");
        const backToken = `[[${currentSlug}|${currentTitle}]]`;

        // 1. 補齊目標文章 frontmatter links（去重）
        const existingLinks = String(meta.links || "")
          .split(/[,，、]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        let metaChanged = false;
        if (!existingLinks.includes(currentSlug)) {
          existingLinks.push(currentSlug);
          meta.links = existingLinks.join(", ");
          metaChanged = true;
        }

        // 2. 若目標文章內文尚未包含指向 currentSlug 的雙向連結，於文末優雅補上
        const escapedSlug = currentSlug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const hasBacklink = new RegExp(`\\[\\[${escapedSlug}(?:\\||\\]\\])`).test(body);
        let bodyChanged = false;
        if (!hasBacklink) {
          const isHtmlDoc = String(meta.format || targetItem.format || "markdown").toLowerCase() === "html";
          if (isHtmlDoc) {
            if (/<p[^>]*class=["'][^"']*auto-backlink[^"']*["'][^>]*>[\s\S]*?<\/p>/i.test(body)) {
              body = body.replace(
                /(<p[^>]*class=["'][^"']*auto-backlink[^"']*["'][^>]*>[\s\S]*?)(<\/p>)/i,
                `$1、${backToken}$2`
              );
            } else {
              body = `${body.trimEnd()}\n<p class="auto-backlink">雙向關聯：${backToken}</p>\n`;
            }
          } else {
            if (/^雙向關聯：.+$/m.test(body)) {
              body = body.replace(/^(雙向關聯：.+)$/m, `$1、${backToken}`);
            } else {
              body = `${body.trimEnd()}\n\n雙向關聯：${backToken}\n`;
            }
          }
          bodyChanged = true;
        }

        if (!metaChanged && !bodyChanged) {
          setStatus(`✓ 〈${targetTitle}〉原本已存在指向本篇的反向連結`, "is-saved");
          return;
        }

        const saveRes = await fetch("/api/studio/item", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            originalSlug: targetSlug,
            originalType: targetItem.type,
            meta,
            body
          })
        });
        const saveData = await saveRes.json();
        if (!saveData.ok) throw new Error(saveData.message || "寫入反向連結失敗");

        if (saveData.manifest) state.manifest = saveData.manifest;
        setStatus(`✓ 已一次建立雙向連結：本篇 ↔ 〈${targetTitle}〉（請記得按 ⌘S 儲存本篇）`, "is-saved");
      } catch (err) {
        setStatus(`已插入單向連結，但回寫〈${targetTitle}〉失敗：${err.message}`, "is-dirty");
      }
    }

    document.getElementById("delete-doc-btn").addEventListener("click", async () => {
      if (!state.currentDoc.originalSlug) {
        startNewDoc("essay");
        return;
      }
      const title = document.getElementById("doc-title").value || state.currentDoc.originalSlug;
      if (!window.confirm(`確定要刪除「${title}」嗎？此動作會移除對應的內容檔案。`)) return;

      const res = await fetch(
        `/api/studio/item?type=${encodeURIComponent(state.currentDoc.originalType)}&slug=${encodeURIComponent(
          state.currentDoc.originalSlug
        )}`,
        { method: "DELETE" }
      );
      const data = await res.json();
      if (data.ok) {
        state.manifest = data.manifest;
        updateGitBadge(data.git);
        renderSidebarList();
        populateWikilinkPicker();
        if (state.manifest.items.length > 0) {
          selectDoc(state.manifest.items[0].type, state.manifest.items[0].slug);
        } else {
          startNewDoc("essay");
        }
        setStatus("已刪除內容並更新網站索引", "is-saved");
      }
    });
  }

  function renderFaqEditorList() {
    const listEl = document.getElementById("doc-faq-list");
    if (!listEl) return;
    const faqs = Array.isArray(state.docFaqs) ? state.docFaqs : [];
    if (!faqs.length) {
      listEl.innerHTML = `<div class="faq-empty-hint">尚未設定常見問答（留空不顯示；填入 2–3 組問答可提升 Google AI 摘要與搜尋引用率）。</div>`;
      return;
    }
    listEl.innerHTML = faqs
      .map(
        (qa, idx) => `
      <div class="faq-editor-row" data-faq-idx="${idx}">
        <div class="faq-editor-row-top">
          <span class="mono-label" style="font-size:0.74rem; color:var(--accent);">Q${idx + 1}</span>
          <input type="text" class="studio-field-input faq-q-input" data-faq-idx="${idx}" value="${escapeAttr(qa.q || "")}" placeholder="讀者或 AI 常問的問題，例如：這套方法適合沒有背景的人嗎？" />
          <button type="button" class="studio-btn studio-btn-ghost faq-remove-btn" data-faq-remove="${idx}" title="刪除此組問答">✕</button>
        </div>
        <textarea rows="2" class="studio-field-input faq-a-input" data-faq-idx="${idx}" placeholder="直接清楚的簡明解答（建議 1–3 句話）⋯">${escapeHtml(qa.a || "")}</textarea>
      </div>
    `
      )
      .join("");

    listEl.querySelectorAll(".faq-q-input").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const i = Number(e.target.dataset.faqIdx);
        if (state.docFaqs[i]) state.docFaqs[i].q = e.target.value;
        markDirty();
        renderLiveContentPreview();
      });
    });
    listEl.querySelectorAll(".faq-a-input").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const i = Number(e.target.dataset.faqIdx);
        if (state.docFaqs[i]) state.docFaqs[i].a = e.target.value;
        markDirty();
        renderLiveContentPreview();
      });
    });
    listEl.querySelectorAll("[data-faq-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.faqRemove);
        state.docFaqs.splice(i, 1);
        renderFaqEditorList();
        markDirty();
        renderLiveContentPreview();
      });
    });
  }

  function renderLiveContentPreview() {
    const title = document.getElementById("doc-title").value.trim() || "未命名標題";
    const type = document.getElementById("doc-type").value;
    const date = (document.getElementById("doc-date").value || todayStr()).replace(/-/g, ".");
    const summary = document.getElementById("doc-summary").value.trim();
    const takeaway = (document.getElementById("doc-takeaway")?.value || "").trim();
    const faqs = (state.docFaqs || []).filter((x) => (x.q || "").trim() && (x.a || "").trim());
    const rawBody =
      state.editorMode === "wysiwyg"
        ? document.getElementById("doc-wysiwyg").innerHTML
        : document.getElementById("doc-body").value;

    const textOnly = rawBody.replace(/<[^>]+>/g, "").replace(/\s+/g, "");
    document.getElementById("word-count-indicator").textContent = `${textOnly.length} 字 · 約 ${Math.max(
      1,
      Math.round(textOnly.length / 380)
    )} min 閱讀`;

    document.getElementById("preview-meta").textContent = `${date} · ${type.toUpperCase()} · ${state.docFormat.toUpperCase()}`;
    document.getElementById("preview-title").textContent = title;
    document.getElementById("preview-summary").textContent = summary;

    const takeawayBlock = takeaway
      ? `<aside class="aeo-takeaway-box"><span class="section-kicker mono-label">KEY TAKEAWAY · 核心結論快覽</span><p class="aeo-takeaway-text">${escapeHtml(takeaway)}</p></aside>`
      : "";
    const faqBlock = faqs.length
      ? `<section class="aeo-faq-box"><span class="section-kicker mono-label">FAQ · 常見問題與解答</span><div class="aeo-faq-list">${faqs
          .map(
            (qa) =>
              `<details class="aeo-faq-item" open><summary class="aeo-faq-q">${escapeHtml(qa.q)}</summary><p class="aeo-faq-a">${escapeHtml(qa.a)}</p></details>`
          )
          .join("")}</div></section>`
      : "";

    const bodyHtml = state.docFormat === "html" ? renderWikilinksInHtml(rawBody) : simplePreviewMarkdown(rawBody);
    document.getElementById("preview-prose").innerHTML = takeawayBlock + bodyHtml + faqBlock;
  }

  // =========================================================================
  // Tab 2: 全站 HTML 頁面與樣式原始碼編輯器
  // =========================================================================
  function renderWebFilesList() {
    const listEl = document.getElementById("html-file-list");
    listEl.innerHTML = state.webFiles
      .map((f) => {
        const selected = f.path === state.currentWebFile.path;
        return `
          <button type="button" class="sidebar-item ${selected ? "is-selected" : ""}" data-web-path="${escapeAttr(f.path)}">
            <div class="sidebar-item-meta mono-label">${escapeHtml(f.label)}</div>
            <div class="sidebar-item-title mono-label" style="font-size:0.86rem;">${escapeHtml(f.path)}</div>
          </button>
        `;
      })
      .join("");

    listEl.querySelectorAll("[data-web-path]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectWebFile(btn.dataset.webPath);
      });
    });
  }

  async function selectWebFile(relPath) {
    const res = await fetch(`/api/studio/web-file?path=${encodeURIComponent(relPath)}`);
    if (!res.ok) return;
    const data = await res.json();

    state.currentWebFile = { path: data.path, isCore: data.isCore };
    document.getElementById("current-html-filepath").textContent = data.path;
    document.getElementById("delete-html-page-btn").hidden = Boolean(data.isCore);

    const codeTa = document.getElementById("html-code-textarea");
    codeTa.value = data.content || "";
    updateCodeLineNumbers();
    renderWebFilesList();
    updateHtmlLiveIframe(data.path, data.content);
    setStatus(`正在編輯網頁檔案：${data.path}`);
  }

  function updateCodeLineNumbers() {
    const codeTa = document.getElementById("html-code-textarea");
    const lineNumsEl = document.getElementById("html-line-numbers");
    const count = (codeTa.value.match(/\n/g) || []).length + 1;
    const nums = [];
    for (let i = 1; i <= count; i++) nums.push(i);
    lineNumsEl.textContent = nums.join("\n");
  }

  function updateHtmlLiveIframe(filePath, rawCode) {
    const iframe = document.getElementById("html-live-iframe");
    if (!iframe) return;
    if (filePath.endsWith(".html")) {
      // 將相對路徑注入 <base href="./"> 讓即時預覽無須先存檔就能載入全套靜謐書齋 CSS 與字體！
      const baseTag = `<base href="${window.location.origin}/" />`;
      const injected = rawCode.includes("<head>")
        ? rawCode.replace("<head>", `<head>\n  ${baseTag}`)
        : `${baseTag}\n${rawCode}`;
      iframe.removeAttribute("src");
      iframe.srcdoc = injected;
    } else {
      iframe.removeAttribute("srcdoc");
      iframe.src = "./#/";
    }
  }

  function bindHtmlPageEditorEvents() {
    const codeTa = document.getElementById("html-code-textarea");
    const lineNumsEl = document.getElementById("html-line-numbers");

    let previewTimer = null;
    codeTa.addEventListener("input", () => {
      markDirty();
      updateCodeLineNumbers();
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => {
        if (state.currentWebFile.path.endsWith(".html")) {
          updateHtmlLiveIframe(state.currentWebFile.path, codeTa.value);
        }
      }, 220);
    });

    codeTa.addEventListener("scroll", () => {
      lineNumsEl.scrollTop = codeTa.scrollTop;
    });

    codeTa.addEventListener("keydown", handleTabIndent);

    // 快捷插入 HTML 元件片段
    document.querySelectorAll("[data-html-snippet]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const snippet = HTML_BLOCKS[btn.dataset.htmlSnippet] || "";
        insertAtCursor(codeTa, snippet);
        markDirty();
        updateCodeLineNumbers();
        if (state.currentWebFile.path.endsWith(".html")) {
          updateHtmlLiveIframe(state.currentWebFile.path, codeTa.value);
        }
      });
    });

    // 新增獨立 HTML 網頁
    document.getElementById("new-html-page-btn").addEventListener("click", async () => {
      const name = window.prompt("請輸入新 HTML 網頁檔名（英文與連字號，例如 workshop.html 或 services.html）：", "workshop.html");
      if (!name) return;
      let cleanName = name.trim().replace(/[^a-zA-Z0-9_.-]/g, "-");
      if (!cleanName.endsWith(".html")) cleanName += ".html";
      if (cleanName === "studio.html") {
        window.alert("studio.html 為系統保留檔名，請使用其他名稱。");
        return;
      }

      const brandName = state.config?.brand?.name || "低調走過";
      const starterPage = `<!DOCTYPE html>
<html lang="zh-Hant" data-theme="paper">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>專題頁面 · ${brandName}</title>
  <link rel="stylesheet" href="./styles.css" />
  <link rel="stylesheet" href="./theme.custom.css" />
</head>
<body>
  <div class="site-shell">
    <header class="site-header">
      <div class="header-inner">
        <a href="./" class="brand-mark">
          <span class="brand-name">${brandName}</span>
        </a>
        <nav class="primary-nav">
          <a href="./#/essays" class="nav-link">長文</a>
          <a href="./#/notes" class="nav-link">筆記</a>
          <a href="./#/workshops" class="nav-link">低調上課中</a>
          <a href="./#/letters" class="nav-link">電子報</a>
          <a href="./" class="nav-link">返回首頁 →</a>
        </nav>
      </div>
    </header>

    <main class="site-main">
      <header class="page-header">
        <span class="section-kicker mono-label">CUSTOM HTML PAGE</span>
        <h1 class="page-title serif">自訂獨立專題網頁</h1>
        <p class="page-desc">這是一頁完全由你自由編排 HTML 結構的獨立頁面，已自動套用靜謐書齋字體與紙感設計系統。</p>
      </header>

      <div class="prose">
        <aside class="callout-box">
          <strong>直接編輯左側 HTML 原始碼</strong>
          <p>你可以在此放入課程介紹、顧問服務方案、互動工具或任何自訂 HTML 版面。</p>
        </aside>
      </div>
    </main>
  </div>
</body>
</html>
`;

      const res = await fetch("/api/studio/web-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: cleanName, content: starterPage })
      });
      const data = await res.json();
      if (data.ok) {
        state.webFiles = data.webFiles;
        updateGitBadge(data.git);
        await selectWebFile(cleanName);
        setStatus(`✓ 已建立並開啟新網頁：${cleanName}`, "is-saved");
      }
    });

    // 刪除自建 HTML 網頁
    document.getElementById("delete-html-page-btn").addEventListener("click", async () => {
      const p = state.currentWebFile.path;
      if (state.currentWebFile.isCore) return;
      if (!window.confirm(`確定要刪除獨立網頁「${p}」嗎？`)) return;

      const res = await fetch(`/api/studio/web-file?path=${encodeURIComponent(p)}`, { method: "DELETE" });
      const data = await res.json();
      if (data.ok) {
        state.webFiles = data.webFiles;
        updateGitBadge(data.git);
        await selectWebFile("index.html");
        setStatus(`已刪除網頁 ${p}`, "is-saved");
      }
    });

    // 預覽寬度切換（桌機 / 手機）
    document.querySelectorAll("[data-viewport]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-viewport]").forEach((b) => b.classList.toggle("is-active", b === btn));
        document.getElementById("html-iframe-stage").classList.toggle("is-mobile", btn.dataset.viewport === "mobile");
      });
    });

    document.getElementById("refresh-html-preview-btn").addEventListener("click", () => {
      updateHtmlLiveIframe(state.currentWebFile.path, codeTa.value);
    });
  }

  // =========================================================================
  // Tab 3, 4, 5, 6: 門面、關於、視覺、電子報與同步
  // =========================================================================
  function populateConfigForms() {
    const c = state.config || {};
    const b = c.brand || {};
    const intro = c.intro || {};
    const about = c.about || {};
    const nl = c.newsletter || {};

    document.getElementById("cfg-brand-name").value = b.name || "";
    document.getElementById("cfg-brand-latin").value = b.latinName || "";
    document.getElementById("cfg-brand-studiotitle").value = b.studioTitle || "";
    document.getElementById("cfg-brand-role").value = b.role || "";
    document.getElementById("cfg-brand-location").value = b.location || "";
    document.getElementById("cfg-brand-since").value = b.since || "2024";
    document.getElementById("cfg-brand-email").value = b.email || "";

    document.getElementById("cfg-intro-greeting").value = intro.greeting || "";
    document.getElementById("cfg-intro-lead").value = intro.lead || "";
    document.getElementById("cfg-intro-exploring").value = (intro.currentlyExploring || []).join("\n");

    document.getElementById("cfg-footer-links").value = (c.links || [])
      .map((l) => `${l.label} | ${l.url}`)
      .join("\n");

    const mq = c.marquee && typeof c.marquee === "object" ? c.marquee : {};
    const mqEnabledEl = document.getElementById("cfg-marquee-enabled");
    const mqSpeedEl = document.getElementById("cfg-marquee-speed");
    if (mqEnabledEl) mqEnabledEl.checked = Boolean(mq.enabled);
    if (mqSpeedEl) mqSpeedEl.value = String(Math.min(90, Math.max(8, Number(mq.speedSec) || 24)));
    renderMarqueeManagerList(Array.isArray(mq.items) ? mq.items : []);

    document.getElementById("cfg-about-headline").value = about.headline || "";
    document.getElementById("cfg-about-paragraphs").value = (about.paragraphs || []).join("\n\n");
    document.getElementById("cfg-about-principles").value = (about.principles || [])
      .map((p) => `${p.title} | ${p.desc}`)
      .join("\n");
    document.getElementById("cfg-about-nowupdated").value = about.nowUpdated || "";
    document.getElementById("cfg-about-nowitems").value = (about.nowItems || [])
      .map((n) => `${n.label} | ${n.text}`)
      .join("\n");
    document.getElementById("cfg-about-work").value = (about.workAndProjects || [])
      .map((w) => `${w.year} | ${w.title} | ${w.role} | ${w.desc} | ${w.link}`)
      .join("\n");

    document.getElementById("cfg-nl-title").value = nl.title || "";
    document.getElementById("cfg-nl-frequency").value = nl.frequency || "";
    document.getElementById("cfg-nl-promise").value = nl.promise || "";
    document.getElementById("cfg-nl-placeholder").value = nl.inputPlaceholder || "";
    document.getElementById("cfg-nl-buttontext").value = nl.buttonText || "";
    document.getElementById("cfg-nl-scripturl").value = nl.googleScriptUrl || "";
    updateNewsletterConnectionBadge();
  }

  function updateNewsletterConnectionBadge() {
    const box = document.getElementById("nl-connection-status");
    if (!box) return;
    const url = (document.getElementById("cfg-nl-scripturl")?.value || "").trim();
    if (!url) {
      box.innerHTML =
        `<strong style="color:#9e3f33;">● 目前狀態：本機展示模式（尚未綁定 Google 試算表收單端點）</strong><br/>` +
        `訪客目前填寫信箱僅會顯示測試成功訊息，尚未寫入雲端試算表。<br/>` +
        `<strong>啟用步驟：</strong>新增一份 Google 試算表 →「擴充功能 → Apps Script」貼入專案內的 <code>google/google-workspace-hub.gs</code> → 右上角「部署 → 新增部署作業 → 網頁應用程式（誰可以存取：所有人）」→ 將取得的 <code>https://script.google.com/.../exec</code> 貼入上方欄位並按「儲存 ⌘S」即完成！`;
    } else if (/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/i.test(url)) {
      box.innerHTML =
        `<strong style="color:#485643;">● 目前狀態：已正式連通 Google Workspace 自動收單與發信中樞</strong><br/>` +
        `訂戶填寫信箱後將自動寫入試算表 <code>Subscribers</code>、自動寄出歡迎信並支援一鍵退訂。`;
    } else {
      box.innerHTML =
        `<strong style="color:#9e3f33;">● 網址格式提醒：</strong>Google Apps Script 網頁應用程式網址通常以 <code>https://script.google.com/macros/s/</code> 開頭、<code>/exec</code> 結尾，請確認是否複製到正式部署網址。`;
    }
  }

  function dateOffsetStr(daysOffset) {
    const d = new Date();
    d.setDate(d.getDate() + daysOffset);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function extractArticleSlugsFromText(text) {
    const slugs = new Set();
    const raw = String(text || "");
    const patterns = [
      /\[\[([^\]|#]+)(?:\|[^\]]+)?\]\]/g,
      /#\/(?:essays|notes|workshops|letters)\/([a-zA-Z0-9_-]+)/g,
      /\/s\/([a-zA-Z0-9_-]+)\.html/g
    ];
    patterns.forEach((re) => {
      let m;
      while ((m = re.exec(raw)) !== null) {
        if (m[1]) slugs.add(m[1].trim());
      }
    });
    return [...slugs];
  }

  async function collectPreviouslySentNewsletterHistory(excludeSlug) {
    const sentSlugMap = new Map(); // slug -> issueLabel
    const sentSubjects = new Map(); // subject -> issueLabel
    const sentLineSets = []; // { label, lines: Set<string> }
    let lastSentDate = "";

    const letters = (state.manifest?.items || []).filter((i) => i.type === "letter" && i.slug !== excludeSlug);
    for (const ltr of letters) {
      const lbl = `№ ${String(ltr.issue || "").padStart(2, "0") || ltr.slug}`;
      if (ltr.date && ltr.date > lastSentDate) lastSentDate = ltr.date;
      if (ltr.title) sentSubjects.set(ltr.title.trim(), lbl);
      (ltr.links || []).forEach((s) => {
        if (s && !sentSlugMap.has(s)) sentSlugMap.set(s, lbl);
      });
      try {
        const res = await fetch(`/api/studio/item?type=letter&slug=${encodeURIComponent(ltr.slug)}`);
        if (res.ok) {
          const d = await res.json();
          const body = String(d.body || "");
          extractArticleSlugsFromText(body).forEach((s) => {
            if (!sentSlugMap.has(s)) sentSlugMap.set(s, lbl);
          });
          const lines = new Set(
            body
              .split(/\r?\n/)
              .map((x) => x.trim())
              .filter((x) => x.length >= 16 && !x.startsWith("---") && !x.startsWith("週六午安") && !x.startsWith("週日早安") && !x.startsWith("祝你有個"))
          );
          if (lines.size > 0) sentLineSets.push({ label: lbl, lines });
        }
      } catch (_) {}
    }

    (state.nlRecords || []).forEach((rec) => {
      if (rec.status !== "sent" && rec.status !== "scheduled") return;
      const lbl = `№ ${String(rec.issue || "").padStart(2, "0")}`;
      const dStr = String(rec.sentAt || rec.scheduledAt || "").slice(0, 10);
      if (rec.status === "sent" && dStr && dStr > lastSentDate) lastSentDate = dStr;
      if (rec.subject) sentSubjects.set(String(rec.subject).trim(), lbl);
    });

    return { sentSlugMap, sentSubjects, sentLineSets, lastSentDate };
  }

  async function checkNewsletterDuplicates(subject, body, excludeSlug) {
    const hist = await collectPreviouslySentNewsletterHistory(excludeSlug);
    const itemsMap = new Map((state.manifest?.items || []).map((i) => [i.slug, i]));
    const dupArticles = [];
    const currentSlugs = extractArticleSlugsFromText(body);
    currentSlugs.forEach((s) => {
      if (hist.sentSlugMap.has(s)) {
        const it = itemsMap.get(s);
        dupArticles.push({
          slug: s,
          title: it ? it.title : s,
          prevIssue: hist.sentSlugMap.get(s)
        });
      }
    });

    const dupSubjectIssue = hist.sentSubjects.get(String(subject || "").trim()) || "";
    const curLines = String(body || "")
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter((x) => x.length >= 16 && !x.startsWith("---") && !x.startsWith("週六午安") && !x.startsWith("週日早安") && !x.startsWith("祝你有個"));
    let highOverlapIssue = "";
    let highOverlapPct = 0;
    if (curLines.length >= 3) {
      hist.sentLineSets.forEach((prev) => {
        let hit = 0;
        curLines.forEach((ln) => {
          if (prev.lines.has(ln)) hit++;
        });
        const pct = Math.round((hit / curLines.length) * 100);
        if (pct >= 55 && pct > highOverlapPct) {
          highOverlapPct = pct;
          highOverlapIssue = prev.label;
        }
      });
    }

    return {
      hasDuplicate: dupArticles.length > 0 || Boolean(dupSubjectIssue) || Boolean(highOverlapIssue),
      dupArticles,
      dupSubjectIssue,
      highOverlapIssue,
      highOverlapPct
    };
  }

  async function autoCompileNewsletterIssue() {
    // 切換回「內容寫作」分頁並自動組裝新一期電子報
    document.querySelector('[data-tab="content"]')?.click();
    startNewDoc("letter");
    setStatus("正在比對過往電子報紀錄並彙整期間內所有未發送文章⋯");

    const items = state.manifest?.items || [];
    const hist = await collectPreviouslySentNewsletterHistory("");
    const lastSentDate = hist.lastSentDate; // 上次發報日期 (YYYY-MM-DD)
    const cutoffDate = dateOffsetStr(-1);   // 發報前一天 (YYYY-MM-DD)

    // 收錄「上次發報之後（且從未收錄於過往電子報）至發報前一天」之所有長文、筆記與低調上課中研習內容
    const inWindow = (it) => {
      if (it.type !== "essay" && it.type !== "note" && it.type !== "workshop") return false;
      if (hist.sentSlugMap.has(it.slug)) return false;
      const d = String(it.date || "");
      if (!d) return false;
      if (lastSentDate && d < lastSentDate) return false;
      if (d > cutoffDate) return false;
      return true;
    };

    let periodEssays = items.filter((i) => i.type === "essay" && inWindow(i));
    let periodWorkshops = items.filter((i) => i.type === "workshop" && inWindow(i));
    let periodNotes = items.filter((i) => i.type === "note" && inWindow(i));
    let usedFallback = false;

    // 若截至昨天都無新文章，檢查是否全為尚未收錄之最新文章（含今日剛完成）並明確提醒
    if (periodEssays.length === 0 && periodWorkshops.length === 0 && periodNotes.length === 0) {
      const unsentAll = items.filter(
        (i) => (i.type === "essay" || i.type === "workshop" || i.type === "note") && !hist.sentSlugMap.has(i.slug)
      );
      periodEssays = unsentAll.filter((i) => i.type === "essay");
      periodWorkshops = unsentAll.filter((i) => i.type === "workshop");
      periodNotes = unsentAll.filter((i) => i.type === "note");
      usedFallback = true;
    }

    const issueCount = items.filter((i) => i.type === "letter").length + 1;
    const issuePad = String(issueCount).padStart(2, "0");
    const nlTitle = state.config?.newsletter?.title || "《低調走過》每週電子報";
    const rangeLabel = lastSentDate ? `${lastSentDate} 後 ～ ${cutoffDate}` : `截至 ${cutoffDate}`;
    const leadEssay = periodEssays[0] || periodWorkshops[0];

    document.getElementById("doc-issue").value = String(issueCount);
    document.getElementById("doc-title").value = leadEssay
      ? `${nlTitle} № ${issuePad}：${leadEssay.title}`
      : `${nlTitle} № ${issuePad}：${rangeLabel} 全部新內容彙整`;
    document.getElementById("doc-tags").value = "每週電子報, 研究整理";
    document.getElementById("doc-summary").value =
      periodEssays.length + periodWorkshops.length + periodNotes.length > 0
        ? `完整彙整 ${rangeLabel} 期間所有新發佈內容（長文 ${periodEssays.length} 篇、低調上課中 ${periodWorkshops.length} 篇、知識筆記 ${periodNotes.length} 則），已排除過往重複內容。`
        : `目前 ${rangeLabel} 期間尚無未發送過的新文章，可自行補充近況後發報。`;

    const secLabels = ["一", "二", "三", "四"];
    let secIdx = 0;
    const mdLines = [];
    mdLines.push("週六午安，");
    mdLines.push("");
    mdLines.push(
      `這封信完整彙整了自上期電子報發報後至本期發報前一日（${rangeLabel}）之間的所有新文章、研習紀錄與筆記，陪你安靜開啟新的一週。`
    );
    mdLines.push("");

    if (periodEssays.length > 0) {
      mdLines.push(`## ${secLabels[secIdx++]}、本期深度長文（共 ${periodEssays.length} 篇）`);
      mdLines.push("");
      periodEssays.forEach((es, idx) => {
        mdLines.push(`### ${idx + 1}. [[${es.slug}|${es.title}]]（${es.date || ""}）`);
        if (es.takeaway || es.summary) {
          mdLines.push("");
          mdLines.push(`> ${es.takeaway || es.summary}`);
        }
        mdLines.push("");
        mdLines.push(`→ 點擊閱讀完整推論：[[${es.slug}|前往閱讀全文]]`);
        mdLines.push("");
      });
    }

    if (periodWorkshops.length > 0) {
      mdLines.push(`## ${secLabels[secIdx++]}、本期低調上課中・研習內容（共 ${periodWorkshops.length} 篇）`);
      mdLines.push("");
      periodWorkshops.forEach((ws, idx) => {
        mdLines.push(`### ${idx + 1}. [[${ws.slug}|${ws.title}]]（${ws.date || ""}）`);
        if (ws.takeaway || ws.summary) {
          mdLines.push("");
          mdLines.push(`> ${ws.takeaway || ws.summary}`);
        }
        mdLines.push("");
        mdLines.push(`→ 點擊閱讀研習講義與紀錄：[[${ws.slug}|前往閱讀全文]]`);
        mdLines.push("");
      });
    }

    if (periodNotes.length > 0) {
      mdLines.push(`## ${secLabels[secIdx++]}、本期知識卡片與筆記（共 ${periodNotes.length} 則）`);
      mdLines.push("");
      periodNotes.forEach((n, idx) => {
        const summaryPart = n.takeaway || n.summary ? ` — ${n.takeaway || n.summary}` : "";
        mdLines.push(`${idx + 1}. **[[${n.slug}|${n.title}]]**（${n.date || ""}）${summaryPart}`);
      });
      mdLines.push("");
    }

    if (periodEssays.length === 0 && periodWorkshops.length === 0 && periodNotes.length === 0) {
      mdLines.push("> ⚠️ 系統檢查：所有已發佈的長文、研習內容與筆記皆已於過往電子報寄送過，本期目前無未發送之新文章。");
      mdLines.push("");
    }

    mdLines.push(`## ${secLabels[secIdx]}、本週留給你反覆推敲的一個問題`);
    mdLines.push("");
    mdLines.push("> 在你目前投入最多心力的課題裡，哪一個「理所當然的前提」如果其實不再成立，會讓你做出完全不同的決定？");
    mdLines.push("");
    mdLines.push("---");
    mdLines.push("");
    mdLines.push("祝你有個安靜而充實的週末，");
    mdLines.push(`${state.config?.brand?.name || "低調走過"} (${state.config?.brand?.latinName || "Deediao"})`);

    const compiledMd = mdLines.join("\n");
    applyEditorModeUI("markdown", false);
    document.getElementById("doc-body").value = compiledMd;
    state.docFormat = "markdown";
    markDirty("content");
    renderLiveContentPreview();
    const totalPicked = periodEssays.length + periodWorkshops.length + periodNotes.length;
    setStatus(
      totalPicked > 0
        ? `✨ 已彙整第 ${issuePad} 期（${rangeLabel}${usedFallback ? "，含未發送最新篇" : ""}）：長文 ${periodEssays.length} ＋ 低調上課中 ${periodWorkshops.length} ＋ 筆記 ${periodNotes.length}，已排除重複 ${hist.sentSlugMap.size} 篇`
        : `⚠️ 截至 ${cutoffDate} 尚無未發送過的新內容（已排除過往電子報收錄之 ${hist.sentSlugMap.size} 篇）`,
      totalPicked > 0 ? "is-saved" : "is-dirty"
    );
  }

  async function pushCurrentLetterToGoogleSheets() {
    const scriptUrl = (document.getElementById("cfg-nl-scripturl")?.value || state.config?.newsletter?.googleScriptUrl || "").trim();
    if (!scriptUrl) {
      setStatus("請先在上方填入 Google Apps Script 網頁應用程式網址後再推送草稿", "is-dirty");
      document.getElementById("cfg-nl-scripturl")?.focus();
      return;
    }

    const docType = document.getElementById("doc-type").value;
    const title = document.getElementById("doc-title").value.trim();
    const body =
      state.editorMode === "wysiwyg"
        ? document.getElementById("doc-wysiwyg").innerHTML
        : document.getElementById("doc-body").value.trim();
    const issue = document.getElementById("doc-issue").value.trim() || "01";

    if (docType !== "letter" || !body) {
      setStatus("請先在「內容寫作」選擇或點擊「✨ 自動彙整本期電子報」準備好電子報內容再推送", "is-dirty");
      return;
    }

    const btn = document.getElementById("push-nl-draft-btn");
    btn.disabled = true;
    setStatus("正在將本期電子報草稿推送至 Google 試算表發信台⋯");

    try {
      // 透過受雙重驗證保護之後端代理附帶私密 SYNC_TOKEN 推送，金鑰絕不暴露於前端瀏覽器
      const res = await fetch("/api/studio/newsletter/push-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          issue,
          subject: title,
          content: body
        })
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error(data.message || "推送草稿失敗");
      setStatus(data.message || `✓ 已將第 ${issue} 期草稿安全送入 Google 試算表發信台！`, "is-saved");
      if (Array.isArray(data.records)) {
        state.nlRecords = data.records;
        renderNewsletterRecordsTable();
      }
    } catch (err) {
      setStatus(`推送失敗：${err.message}`, "is-dirty");
    } finally {
      btn.disabled = false;
    }
  }

  async function sendNewsletterFromStudio(isLive, triggerBtn) {
    const scriptUrl = (document.getElementById("cfg-nl-scripturl")?.value || state.config?.newsletter?.googleScriptUrl || "").trim();
    if (!scriptUrl) {
      setStatus("請先於「電子報與同步」填入 Google Apps Script 網址後再寄信", "is-dirty");
      return;
    }

    let docType = document.getElementById("doc-type").value;
    let title = document.getElementById("doc-title").value.trim();
    let body =
      state.editorMode === "wysiwyg"
        ? document.getElementById("doc-wysiwyg").innerHTML.trim()
        : document.getElementById("doc-body").value.trim();
    let issue = document.getElementById("doc-issue").value.trim() || "01";

    if (docType !== "letter" || !body) {
      if (!isLive) {
        // 寄送測試信時若目前寫作台不是開著電子報，自動抓最新一期電子報來寄試閱信（含最新廣告）
        const letters = (state.manifest?.items || []).filter((it) => it.type === "letter");
        if (letters.length > 0) {
          const latest = letters[0];
          try {
            setStatus(`自動載入最新一期電子報「${latest.title}」準備寄送試閱信⋯`);
            const itemRes = await fetch(`/api/studio/item?type=letter&slug=${encodeURIComponent(latest.slug)}`);
            const itemData = await itemRes.json();
            if (itemRes.ok && itemData.ok && itemData.body) {
              docType = "letter";
              title = itemData.meta?.title || latest.title || `每週電子報 第 ${latest.issue || "01"} 期`;
              body = String(itemData.body || "").trim();
              issue = String(itemData.meta?.issue || latest.issue || "01");
            }
          } catch (_) {}
        }
        if (docType !== "letter" || !body) {
          docType = "letter";
          title = `${state.config?.newsletter?.title || "《低調走過》每週電子報"} 試閱測試信`;
          issue = "01";
          body = "週六午安，\n\n## 一、電子報排版與廣告試閱\n\n這是一封由工作台自動產生的試閱預覽信，用來檢視信紙排版與已啟用之廣告推薦卡。\n\n## 二、近期文章精選\n\n正式寄出時會自動帶入本期電子報完整內容。\n\n祝你有個安靜而充實的週末，";
        }
      } else {
        setStatus("請先在「內容寫作」點選一期電子報（或點「✨ 自動彙整本期電子報」）再執行正式群發", "is-dirty");
        return;
      }
    }

    if (isLive) {
      setStatus("正在執行發報前重複內容檢查⋯");
      const dupCheck = await checkNewsletterDuplicates(title, body, state.currentDoc?.originalSlug || "");
      if (dupCheck.hasDuplicate) {
        const warns = [];
        if (dupCheck.dupSubjectIssue) {
          warns.push(`• 主旨與 ${dupCheck.dupSubjectIssue} 完全相同`);
        }
        if (dupCheck.dupArticles.length > 0) {
          warns.push(
            `• 包含 ${dupCheck.dupArticles.length} 篇已發送過的文章：\n  ` +
              dupCheck.dupArticles.map((a) => `「${a.title}」（已於 ${a.prevIssue} 發過）`).join("\n  ")
          );
        }
        if (dupCheck.highOverlapIssue) {
          warns.push(`• 正文與 ${dupCheck.highOverlapIssue} 高度重複（相似度 ${dupCheck.highOverlapPct}%）`);
        }
        const proceed = window.confirm(
          `⚠️ 發報前重複內容警告！\n\n系統偵測到本期電子報與過往已發出的電子報有重複：\n${warns.join("\n")}\n\n建議先按「取消」移除重複內容後再發報。\n確定仍要照常寄給所有有效訂戶嗎？`
        );
        if (!proceed) {
          setStatus("已取消發報：請先移除重複文章或調整內容後再送出", "is-dirty");
          return;
        }
      } else {
        const ok = window.confirm(
          `✓ 已通過發報前重複內容檢查（與過往電子報無重複）。\n\n確定要立即將本期電子報：\n「${title || `第 ${issue} 期`}」\n正式寄發給所有已確認訂閱 (active) 的讀者嗎？`
        );
        if (!ok) return;
      }
    }

    if (triggerBtn) triggerBtn.disabled = true;
    setStatus(isLive ? "正在透過雲端中樞正式群發電子報給所有有效訂戶⋯" : "正在寄出溫潤信紙試閱信至你的信箱⋯");

    try {
      const endpoint = isLive ? "/api/studio/newsletter/send-live" : "/api/studio/newsletter/test-send";
      const toEmail =
        document.getElementById("cfg-brand-email")?.value.trim() ||
        state.config?.brand?.email ||
        (window.SITE_CONFIG && window.SITE_CONFIG.brand && window.SITE_CONFIG.brand.email) ||
        "";
      const activeAdsNow = getActiveNewsletterAds(todayStr());
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          issue,
          subject: title,
          content: body,
          toEmail,
          ads: activeAdsNow
        })
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error(data.message || "寄送失敗");
      const adNote = activeAdsNow.length > 0 ? `（已自動嵌入 ${activeAdsNow.length} 則啟用中廣告）` : "";
      setStatus((data.message || (isLive ? "🎉 已成功群發本期電子報！" : "✓ 測試信已寄出！")) + adNote, "is-saved");
      if (Array.isArray(data.records)) {
        state.nlRecords = data.records;
        renderNewsletterRecordsTable();
      }
    } catch (err) {
      setStatus(`寄送失敗：${err.message}`, "is-dirty");
      window.alert(`電子報寄送失敗：${err.message}`);
    } finally {
      if (triggerBtn) triggerBtn.disabled = false;
    }
  }

  // =========================================================================
  // 附屬教材多檔案拖曳直接上傳（支援單檔 ≤ 200MB 雲端硬碟斷點續傳 ＋ 多檔即時進度條）
  // =========================================================================
  const MAX_ATTACH_BYTES = 200 * 1024 * 1024;

  function renderAttachedResourcesList() {
    const wrap = document.getElementById("attached-resources-list");
    if (!wrap) return;
    if (!state.attachedResources.length) {
      wrap.innerHTML = "";
      return;
    }
    wrap.innerHTML = state.attachedResources
      .map((r, idx) => {
        const badge = [r.ext || "FILE", r.sizeLabel || ""].filter(Boolean).join(" · ");
        return `
          <div class="attached-resource-row" data-res-idx="${idx}">
            <span class="attached-resource-badge mono-label">${escapeHtml(badge)}</span>
            <input type="text" class="studio-field-input" data-res-label-idx="${idx}" value="${escapeAttr(r.label || "開啟教材檔案")}" title="可修改前台按鈕顯示名稱" />
            <a href="${escapeAttr(r.url)}" target="_blank" rel="noopener noreferrer" class="tool-btn">預覽 ↗</a>
            <button type="button" class="tool-btn danger-btn" data-res-remove-idx="${idx}" style="margin-left:0;">✕ 移除</button>
          </div>
        `;
      })
      .join("");

    wrap.querySelectorAll("[data-res-label-idx]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.getAttribute("data-res-label-idx"));
        if (state.attachedResources[i]) {
          state.attachedResources[i].label = inp.value.trim();
          markDirty("content");
        }
      });
    });

    wrap.querySelectorAll("[data-res-remove-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.getAttribute("data-res-remove-idx"));
        state.attachedResources.splice(i, 1);
        renderAttachedResourcesList();
        markDirty("content");
      });
    });
  }

  function bindAttachedResourcesManager() {
    const dropzone = document.getElementById("resource-dropzone");
    const browseBtn = document.getElementById("resource-browse-btn");
    const fileInput = document.getElementById("resource-multi-file-input");
    const addExtBtn = document.getElementById("btn-add-ext-resource");

    browseBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      fileInput.value = "";
      fileInput.click();
    });
    dropzone?.addEventListener("click", (e) => {
      if (e.target === browseBtn) return;
      fileInput.value = "";
      fileInput.click();
    });

    fileInput?.addEventListener("change", async () => {
      if (fileInput.files && fileInput.files.length > 0) {
        await uploadMultipleResourceFiles(Array.from(fileInput.files));
      }
    });

    dropzone?.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.add("is-drag-over");
    });
    dropzone?.addEventListener("dragleave", () => {
      dropzone.classList.remove("is-drag-over");
    });
    dropzone?.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.remove("is-drag-over");
      const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
      if (files.length > 0) {
        await uploadMultipleResourceFiles(files);
      }
    });

    addExtBtn?.addEventListener("click", () => {
      const urlInp = document.getElementById("doc-resource-url");
      const lblInp = document.getElementById("doc-resource-label");
      const url = (urlInp?.value || "").trim();
      if (!url) {
        setStatus("請先輸入附屬教材或資料庫網址", "is-dirty");
        urlInp?.focus();
        return;
      }
      const label = (lblInp?.value || "").trim() || "開啟本篇研習教材／資料庫";
      state.attachedResources.push({ label, url, ext: "LINK", sizeLabel: "" });
      if (urlInp) urlInp.value = "";
      if (lblInp) lblInp.value = "";
      renderAttachedResourcesList();
      markDirty("content");
      setStatus("✓ 已加入外部教材連結（按 ⌘S 儲存文章即生效）", "is-dirty");
    });
  }

  function putBinaryWithProgress(url, file, headers, onPct, method = "PUT") {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, url, true);
      Object.entries(headers || {}).forEach(([k, v]) => xhr.setRequestHeader(k, v));
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onPct) {
          onPct(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(xhr.responseText || "{}");
        } else {
          reject(new Error(`HTTP ${xhr.status}: ${(xhr.responseText || "").slice(0, 140)}`));
        }
      };
      xhr.onerror = () => reject(new Error("網路傳輸中斷或跨網域連線失敗"));
      xhr.send(file);
    });
  }

  function readFileAsBase64WithProgress(file, onPct) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onprogress = (ev) => {
        if (ev.lengthComputable && onPct) {
          onPct(Math.min(45, Math.round((ev.loaded / ev.total) * 45)));
        }
      };
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("讀取本機檔案失敗"));
      reader.readAsDataURL(file);
    });
  }

  async function uploadSingleResourceFile(file, onPct) {
    // 1. 若處於 Mac 本機工作台，直接走本機 200 MB 高速二進位串流（大檔自動上傳至 GitHub Releases 教材庫 CDN）
    if (!window.__STUDIO_IS_CLOUD__) {
      const rawLocal = await putBinaryWithProgress(
        `/api/studio/resources/upload-local-stream?name=${encodeURIComponent(file.name)}`,
        file,
        {
          "Content-Type": file.type || "application/octet-stream",
          "X-Studio-CSRF": state.csrfToken || ""
        },
        onPct,
        "POST"
      );
      const localData = JSON.parse(rawLocal || "{}");
      if (!localData || !localData.ok || !localData.resource) {
        throw new Error(localData?.message || "本機教材串流上傳失敗");
      }
      onPct(100);
      return localData.resource;
    }

    // 2. 雲端工作台：自動協商最佳上傳通道（Google Drive 200MB 斷點續傳 或 GitHub Releases 免額外授權通道）
    const initRes = await fetch("/api/studio/resources/init-upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        sizeBytes: file.size,
        origin: window.location.origin
      })
    });
    const initData = await initRes.json();
    if (!initRes.ok || !initData.ok) {
      throw new Error(initData.message || "無法建立雲端教材上傳通道");
    }

    if (initData.mode === "github_release_asset") {
      const dataUrl = await readFileAsBase64WithProgress(file, onPct);
      onPct(55);
      const relRes = await fetch("/api/studio/resources/upload-release-asset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          displayLabel: file.name,
          mimeType: file.type || "application/octet-stream",
          dataBase64: dataUrl
        })
      });
      const relData = await relRes.json();
      if (!relRes.ok || !relData.ok || !relData.resource) {
        throw new Error(relData.message || "上傳至雲端教材庫失敗");
      }
      onPct(100);
      return relData.resource;
    }

    if (!initData.sessionUri) {
      throw new Error("未取得雲端硬碟續傳通道網址");
    }

    const rawResp = await putBinaryWithProgress(
      initData.sessionUri,
      file,
      { "Content-Type": file.type || "application/octet-stream" },
      onPct,
      "PUT"
    );
    const driveObj = JSON.parse(rawResp || "{}");
    if (!driveObj.id) {
      throw new Error("未取得雲端硬碟檔案識別碼");
    }
    onPct(99);
    const finRes = await fetch("/api/studio/resources/finalize-upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileId: driveObj.id,
        displayLabel: file.name,
        sizeBytes: file.size
      })
    });
    const finData = await finRes.json();
    if (!finRes.ok || !finData.ok) {
      throw new Error(finData.message || "設定檔案公開檢視權限失敗");
    }
    onPct(100);
    return finData.resource;
  }

  async function uploadMultipleResourceFiles(files) {
    const progWrap = document.getElementById("resource-upload-progress-list");
    if (!progWrap) return;

    const validFiles = [];
    for (const f of files) {
      if (f.size > MAX_ATTACH_BYTES) {
        setStatus(`⚠️ 檔案「${f.name}」(${(f.size / 1048576).toFixed(1)} MB) 超過 200 MB 上限，已略過`, "is-dirty");
      } else {
        validFiles.push(f);
      }
    }
    if (!validFiles.length) return;

    const moreDetails = document.getElementById("doc-more-fields-details");
    if (moreDetails) moreDetails.open = true;

    progWrap.innerHTML = validFiles
      .map((f, i) => {
        const szMb = f.size < 1048576 ? `${(f.size / 1024).toFixed(1)} KB` : `${(f.size / 1048576).toFixed(1)} MB`;
        return `
          <div class="resource-progress-item" id="res-prog-item-${i}">
            <div style="display:flex; justify-content:space-between; gap:8px;">
              <span>[${i + 1}/${validFiles.length}] ${escapeHtml(f.name)} (${szMb})</span>
              <span class="mono-label" id="res-prog-pct-${i}">準備中⋯</span>
            </div>
            <div class="resource-progress-bar-bg">
              <div class="resource-progress-bar-fill" id="res-prog-bar-${i}" style="width:2%;"></div>
            </div>
          </div>
        `;
      })
      .join("");

    let okCnt = 0;
    for (let i = 0; i < validFiles.length; i++) {
      const f = validFiles[i];
      const pctEl = document.getElementById(`res-prog-pct-${i}`);
      const barEl = document.getElementById(`res-prog-bar-${i}`);
      setStatus(`正在上傳附屬教材 (${i + 1}/${validFiles.length})：${f.name}⋯`);
      try {
        const resourceObj = await uploadSingleResourceFile(f, (pct) => {
          if (pctEl) pctEl.textContent = `${pct}%`;
          if (barEl) barEl.style.width = `${pct}%`;
        });
        state.attachedResources.push(resourceObj);
        renderAttachedResourcesList();
        markDirty("content");
        if (pctEl) pctEl.textContent = "✓ 完成";
        okCnt++;
      } catch (err) {
        if (pctEl) pctEl.textContent = `✕ 失敗：${err.message}`;
        setStatus(`上傳「${f.name}」失敗：${err.message}`, "is-dirty");
      }
    }

    if (okCnt > 0) {
      setStatus(`✓ 已成功上傳並掛載 ${okCnt} 個附屬教材檔案（請按「儲存 ⌘S」寫入文章）`, "is-saved");
      setTimeout(() => {
        if (okCnt === validFiles.length && progWrap) progWrap.innerHTML = "";
      }, 3200);
    }
  }

  // =========================================================================
  // 電子報手動預設排程時間上傳＋派送 ＆ 派送狀態看板
  // =========================================================================
  function defaultNextSaturdayNoonLocal() {
    const now = new Date();
    let daysUntilSat = (6 - now.getDay() + 7) % 7;
    if (daysUntilSat === 0 && (now.getHours() > 12 || (now.getHours() === 12 && now.getMinutes() > 0))) {
      daysUntilSat = 7;
    }
    const target = new Date(now.getTime() + daysUntilSat * 86400000);
    target.setHours(12, 0, 0, 0);
    const pad = (n) => String(n).padStart(2, "0");
    return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T12:00`;
  }

  function populateScheduleLetterPicker() {
    const sel = document.getElementById("nl-schedule-target-select");
    const dtInp = document.getElementById("nl-schedule-datetime");
    if (dtInp && !dtInp.value) {
      dtInp.value = defaultNextSaturdayNoonLocal();
    }
    if (!sel) return;
    const letters = (state.manifest?.items || []).filter((it) => it.type === "letter");
    const currentOpt = `<option value="__current__">目前寫作台開啟中的電子報草稿</option>`;
    const existingOpts = letters
      .map((it) => {
        const num = String(it.issue || "01").padStart(2, "0");
        return `<option value="${escapeAttr(it.slug)}">№ ${escapeHtml(num)} · ${escapeHtml(it.title)}</option>`;
      })
      .join("");
    sel.innerHTML = currentOpt + existingOpts;
  }

  function formatLedgerTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 16);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  async function loadNewsletterRecords() {
    const tbody = document.getElementById("nl-records-tbody");
    if (!tbody) return;
    try {
      const res = await fetch(`/api/studio/newsletter/records?t=${Date.now()}`);
      const data = await res.json();
      if (res.ok && data.ok && Array.isArray(data.records)) {
        state.nlRecords = data.records;
      }
    } catch (_) {}
    renderNewsletterRecordsTable();
  }

  function renderNewsletterRecordsTable() {
    const tbody = document.getElementById("nl-records-tbody");
    if (!tbody) return;

    // 合併雲端試算表派送紀錄與目前已建檔之網站電子報（確保舊期數亦完整列出編號與狀態）
    const merged = [...(state.nlRecords || [])];
    const knownIssues = new Set(merged.map((r) => String(r.issue || "").padStart(2, "0")));
    (state.manifest?.items || [])
      .filter((it) => it.type === "letter")
      .forEach((it) => {
        const iss = String(it.issue || "01").padStart(2, "0");
        if (!knownIssues.has(iss)) {
          knownIssues.add(iss);
          merged.push({
            rowNumber: 0,
            issue: iss,
            subject: it.title,
            status: "draft",
            createdAt: it.date ? `${it.date}T08:00:00` : "",
            scheduledAt: "",
            sentAt: "",
            sentCount: 0,
            completed: false,
            slug: it.slug
          });
        }
      });

    merged.sort((a, b) => Number(b.issue || 0) - Number(a.issue || 0));

    if (!merged.length) {
      tbody.innerHTML = `<tr><td colspan="5" style="color:var(--ink-muted); text-align:center; padding:22px;">尚無任何電子報期數紀錄。可點選上方「✨ 自動彙整最新長文＋筆記生成新一期」建立。</td></tr>`;
      return;
    }

    tbody.innerHTML = merged
      .map((r) => {
        const issuePad = String(r.issue || "01").padStart(2, "0");
        const issueBadge = `№ ${issuePad}`;
        const matchedLetter = (state.manifest?.items || []).find(
          (it) => it.type === "letter" && String(it.issue || "").padStart(2, "0") === issuePad
        );
        const matchedSlug = r.slug || (matchedLetter ? matchedLetter.slug : "");
        const createdText = formatLedgerTime(r.createdAt);
        let dispatchTimeHtml = "—";
        let statusHtml = "";

        if (r.status === "sent" || r.completed) {
          dispatchTimeHtml = `<span style="color:var(--accent-moss, #485643);">完成：${escapeHtml(formatLedgerTime(r.sentAt))}</span>`;
          const cntNote = r.sentCount > 0 ? `（寄達 ${r.sentCount} 人）` : "";
          statusHtml = `<span class="nl-dispatch-pill mono-label is-sent">✓ 已完成派送${escapeHtml(cntNote)}</span>`;
        } else if (r.status === "scheduled") {
          dispatchTimeHtml = `<strong style="color:var(--accent, #6e5039);">預定：${escapeHtml(formatLedgerTime(r.scheduledAt))}</strong>`;
          statusHtml = `
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span class="nl-dispatch-pill mono-label is-scheduled">⏰ 排程等待派送</span>
              <button type="button" class="tool-btn danger-btn" style="margin-left:0;" data-cancel-sched-row="${r.rowNumber || 0}" data-cancel-sched-issue="${escapeAttr(r.issue)}">取消</button>
              <button type="button" class="tool-btn danger-btn" style="margin-left:0;" data-del-nl-row="${r.rowNumber || 0}" data-del-nl-issue="${escapeAttr(issuePad)}" data-del-nl-slug="${escapeAttr(matchedSlug)}" data-del-nl-title="${escapeAttr(r.subject || "")}">刪除</button>
            </div>
          `;
        } else {
          dispatchTimeHtml = `<span style="color:var(--ink-muted);">尚未排程</span>`;
          statusHtml = `
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span class="nl-dispatch-pill mono-label is-draft">否 · 草稿未派送</span>
              <button type="button" class="tool-btn danger-btn" style="margin-left:0;" data-del-nl-row="${r.rowNumber || 0}" data-del-nl-issue="${escapeAttr(issuePad)}" data-del-nl-slug="${escapeAttr(matchedSlug)}" data-del-nl-title="${escapeAttr(r.subject || "")}">刪除</button>
            </div>
          `;
        }

        return `
          <tr>
            <td class="mono-label" style="font-weight:600;">${escapeHtml(issueBadge)}</td>
            <td><strong>${escapeHtml(r.subject || "未命名電子報")}</strong></td>
            <td class="mono-label" style="font-size:0.78rem; white-space:nowrap;">${escapeHtml(createdText)}</td>
            <td class="mono-label" style="font-size:0.78rem; white-space:nowrap;">${dispatchTimeHtml}</td>
            <td>${statusHtml}</td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-del-nl-issue]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const rowNumber = Number(btn.getAttribute("data-del-nl-row") || 0);
        const issue = btn.getAttribute("data-del-nl-issue") || "";
        const slug = btn.getAttribute("data-del-nl-slug") || "";
        const title = btn.getAttribute("data-del-nl-title") || "未命名電子報";
        if (!confirm(`確定要刪除尚未發出的電子報「№ ${issue} · ${title}」？\n（將同步刪除雲端草稿與對應電子報檔案，已發出的電子報不受影響）`)) {
          return;
        }
        btn.disabled = true;
        setStatus(`正在刪除第 ${issue} 期未發送電子報⋯`);
        try {
          if (rowNumber > 0) {
            const res = await fetch("/api/studio/newsletter/delete-draft", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ rowNumber, issue })
            });
            const data = await res.json();
            if (!res.ok || data.ok === false) {
              throw new Error(data.message || "刪除雲端草稿失敗");
            }
            if (Array.isArray(data.records)) {
              state.nlRecords = data.records;
            }
          }
          if (slug) {
            const delRes = await fetch(`/api/studio/item?type=letter&slug=${encodeURIComponent(slug)}`, {
              method: "DELETE"
            });
            const delData = await delRes.json();
            if (delRes.ok && delData.ok && delData.manifest) {
              state.manifest = delData.manifest;
              updateGitBadge(delData.git);
              renderSidebarList();
              populateWikilinkPicker();
              if (state.currentDoc.originalSlug === slug && state.currentDoc.originalType === "letter") {
                startNewDoc("essay");
              }
            }
          }
          populateScheduleLetterPicker();
          renderNewsletterRecordsTable();
          renderUnsentArticlePicker();
          setStatus(`✓ 已刪除第 ${issue} 期尚未發出的電子報`, "is-saved");
        } catch (err) {
          setStatus(`刪除電子報失敗：${err.message}`, "is-dirty");
        } finally {
          btn.disabled = false;
        }
      });
    });

    tbody.querySelectorAll("[data-cancel-sched-issue]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const rowNumber = Number(btn.getAttribute("data-cancel-sched-row") || 0);
        const issue = btn.getAttribute("data-cancel-sched-issue") || "";
        btn.disabled = true;
        try {
          const res = await fetch("/api/studio/newsletter/cancel-schedule", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ rowNumber, issue })
          });
          const data = await res.json();
          if (data.ok) {
            state.nlRecords = data.records || [];
            renderNewsletterRecordsTable();
            setStatus(data.message || "已取消排程", "is-saved");
          }
        } catch (err) {
          setStatus(`取消排程失敗：${err.message}`, "is-dirty");
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  // =========================================================================
  // 電子報廣告／推薦卡管理系統（圖片上傳、連結、介紹、版位檔期、即時預覽與點擊成效）
  // =========================================================================
  function getPublicSiteBaseUrl() {
    return String(state.config?.brand?.siteUrl || "https://deediaoyeh.github.io/personal-site").replace(/\/+$/, "");
  }

  function resolvePublicAdImageUrl(rawUrl) {
    const u = String(rawUrl || "").trim();
    if (!u) return "";
    if (u.startsWith("http://") || u.startsWith("https://")) return u;
    if (u.startsWith("./")) return `${getPublicSiteBaseUrl()}/${u.slice(2)}`;
    if (u.startsWith("/")) return `${getPublicSiteBaseUrl()}${u}`;
    return `${getPublicSiteBaseUrl()}/${u}`;
  }

  const ADS_DRAFT_KEY = "__deediao_studio_ads_draft_v1";
  let adsAutoSaveTimer = null;

  function ensureNewsletterAdsArray() {
    if (!state.config) state.config = {};
    if (!state.config.newsletter) state.config.newsletter = {};
    if (!Array.isArray(state.config.newsletter.ads)) {
      state.config.newsletter.ads = [];
    }
    if (state.config.newsletter.ads.length === 0) {
      try {
        const cached = localStorage.getItem(ADS_DRAFT_KEY);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            state.config.newsletter.ads = parsed;
          }
        }
      } catch (_) {}
    }
    return state.config.newsletter.ads;
  }

  function persistAdsDraftAndAutoSave(skipRemoteSave = false) {
    const ads = ensureNewsletterAdsArray();
    try {
      localStorage.setItem(ADS_DRAFT_KEY, JSON.stringify(ads));
    } catch (_) {}
    if (skipRemoteSave) return;
    clearTimeout(adsAutoSaveTimer);
    adsAutoSaveTimer = setTimeout(async () => {
      try {
        const res = await fetch("/api/studio/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ config: state.config, scope: "ads" })
        });
        const data = await res.json();
        if (res.ok && data.ok !== false) {
          state.dirtyScopes.config = false;
          if (window.SITE_CONFIG && window.SITE_CONFIG.newsletter) {
            window.SITE_CONFIG.newsletter.ads = ads;
          }
          updateGitBadge(data.git);
          setStatus("✓ 廣告設定已自動儲存（手動與自動發報皆會套用）", "is-saved");
        }
      } catch (_) {}
    }, 1200);
  }

  function getActiveNewsletterAds(refDateStr) {
    const d = refDateStr || todayStr();
    return ensureNewsletterAdsArray()
      .filter((ad) => {
        if (!ad || !ad.enabled) return false;
        if (!String(ad.title || "").trim() && !String(ad.imageUrl || "").trim()) return false;
        if (ad.startDate && d < ad.startDate) return false;
        if (ad.endDate && d > ad.endDate) return false;
        return true;
      })
      .map((ad) => ({
        ...ad,
        imageUrl: resolvePublicAdImageUrl(ad.imageUrl)
      }));
  }

  function buildAdCardPreviewHtml(ad) {
    const posLabels = { top: "信首導讀下方", middle: "中段（長文與筆記之間）", bottom: "信末結尾前" };
    const imgSrc = String(ad.imageUrl || "").trim();
    const imgTag = imgSrc
      ? `<img src="${escapeAttr(imgSrc)}" alt="${escapeAttr(ad.title || "廣告圖片")}" style="display:block;width:100%;max-height:240px;object-fit:cover;margin-bottom:12px;border:1px solid #e2ddd2;" />`
      : "";
    const ctaHtml = ad.targetUrl
      ? `<div style="margin-top:12px;"><a href="${escapeAttr(ad.targetUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:8px 16px;background:#6e5039;color:#faf8f4;text-decoration:none;font-size:13px;border-radius:2px;">${escapeHtml(ad.ctaText || "了解詳情 →")}</a></div>`
      : "";
    return `
      <div style="margin-top:10px;padding:18px 20px;background:#faf8f4;border:1px solid #d6cbb9;border-left:4px solid #6e5039;font-family:'Noto Serif TC',Georgia,serif;color:#1d1c19;">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;letter-spacing:0.08em;color:#857f73;margin-bottom:8px;">
          <span>${escapeHtml(ad.badge || "SPONSORED · 站長推薦")}</span>
          <span>版位：${escapeHtml(posLabels[ad.position] || "信末結尾前")}</span>
        </div>
        ${imgTag}
        <div style="font-size:17px;font-weight:600;margin-bottom:6px;">${escapeHtml(ad.title || "（尚未輸入廣告標題）")}</div>
        <div style="font-size:14px;line-height:1.75;color:#534f46;">${escapeHtml(ad.description || "")}</div>
        ${ctaHtml}
      </div>
    `;
  }

  function renderNewsletterAdsPreview() {
    const wrap = document.getElementById("nl-ad-preview-wrap");
    const canvas = document.getElementById("nl-ad-preview-canvas");
    if (!wrap || !canvas) return;
    const active = ensureNewsletterAdsArray().filter((ad) => ad && ad.enabled);
    if (!active.length) {
      wrap.hidden = true;
      canvas.innerHTML = "";
      return;
    }
    wrap.hidden = false;
    canvas.innerHTML = active.map(buildAdCardPreviewHtml).join("");
  }

  function renderNewsletterAdsManager() {
    const listEl = document.getElementById("nl-ads-list");
    if (!listEl) return;
    const ads = ensureNewsletterAdsArray();
    const clicksMap = window.__STUDIO_AD_CLICKS__ || {};

    if (!ads.length) {
      listEl.innerHTML = `<div style="padding:18px;text-align:center;color:var(--ink-muted);background:var(--bg-elevated);border:1px solid var(--rule);">尚未建立任何電子報廣告或推薦卡。點擊右上方「＋ 新增一則廣告」即可開始設定。</div>`;
      renderNewsletterAdsPreview();
      return;
    }

    listEl.innerHTML = ads
      .map((ad, idx) => {
        const stat = clicksMap[ad.id] || { clicks: 0, uniqueEmails: 0 };
        const clickTxt = `📊 已點擊 ${stat.clicks} 次${stat.uniqueEmails ? `（${stat.uniqueEmails} 人）` : ""}`;
        return `
          <div class="nl-ad-card ${ad.enabled ? "" : "is-disabled"}" data-ad-idx="${idx}">
            <div class="nl-ad-card-head">
              <label style="display:inline-flex;align-items:center;gap:8px;font-weight:600;cursor:pointer;">
                <input type="checkbox" class="ad-f-enabled" data-ad-idx="${idx}" ${ad.enabled ? "checked" : ""} />
                <span>廣告 #${idx + 1}（${ad.enabled ? "啟用刊登中" : "已暫停"}）</span>
              </label>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="nl-ad-clicks-pill mono-label">${escapeHtml(clickTxt)}</span>
                <button type="button" class="studio-btn studio-btn-ghost ad-remove-btn" data-ad-remove="${idx}" style="padding:3px 9px;font-size:0.78rem;">✕ 刪除</button>
              </div>
            </div>

            <div class="nl-ad-grid">
              <label class="field-block">
                <span class="field-label">廣告／推薦標題</span>
                <input type="text" class="studio-field-input ad-f-title" data-ad-idx="${idx}" value="${escapeAttr(ad.title || "")}" placeholder="例如：2026 AI 教學設計實戰工作坊開放報名" />
              </label>

              <label class="field-block">
                <span class="field-label">上方小標（揭露標籤）</span>
                <input type="text" class="studio-field-input ad-f-badge" data-ad-idx="${idx}" value="${escapeAttr(ad.badge || "SPONSORED · 站長推薦")}" placeholder="例如：COURSE · 站長課程推薦 / SPONSORED · 合作贊助" />
              </label>

              <div class="field-block span-2">
                <span class="field-label">廣告圖片（建議 16:9 橫圖 JPG/PNG，可貼網址或直接上傳）</span>
                <div class="nl-ad-img-row">
                  <input type="url" class="studio-field-input mono-label ad-f-image" data-ad-idx="${idx}" value="${escapeAttr(ad.imageUrl || "")}" placeholder="https://... 或點右側按鈕直接上傳圖片" />
                  <button type="button" class="studio-btn studio-btn-outline ad-upload-img-btn" data-ad-upload="${idx}" style="white-space:nowrap;">📤 上傳圖片</button>
                  <input type="file" class="ad-upload-file-input" data-ad-file="${idx}" accept="image/jpeg,image/png,image/webp,image/gif" hidden />
                </div>
              </div>

              <label class="field-block span-2">
                <span class="field-label">簡短介紹文字（建議 40–80 字）</span>
                <textarea rows="2" class="studio-field-input ad-f-desc" data-ad-idx="${idx}" placeholder="用兩三句話說明這個課程、工具或合作內容如何幫助讀者⋯">${escapeHtml(ad.description || "")}</textarea>
              </label>

              <label class="field-block">
                <span class="field-label">點擊目標連結 (URL)</span>
                <input type="url" class="studio-field-input mono-label ad-f-url" data-ad-idx="${idx}" value="${escapeAttr(ad.targetUrl || "")}" placeholder="https://..." />
              </label>

              <label class="field-block">
                <span class="field-label">行動按鈕文字</span>
                <input type="text" class="studio-field-input ad-f-cta" data-ad-idx="${idx}" value="${escapeAttr(ad.ctaText || "了解詳情 →")}" placeholder="例如：立即報名 →" />
              </label>

              <label class="field-block">
                <span class="field-label">刊登版位</span>
                <select class="studio-field-input ad-f-pos" data-ad-idx="${idx}">
                  <option value="top" ${ad.position === "top" ? "selected" : ""}>信首導讀下方</option>
                  <option value="middle" ${ad.position === "middle" ? "selected" : ""}>中段（長文與筆記之間）</option>
                  <option value="bottom" ${!ad.position || ad.position === "bottom" ? "selected" : ""}>信末結尾前（推薦）</option>
                </select>
              </label>

              <div class="field-block">
                <span class="field-label">有效刊登檔期（選填，留空為長期有效）</span>
                <div style="display:flex;gap:6px;align-items:center;">
                  <input type="date" class="studio-field-input mono-label ad-f-start" data-ad-idx="${idx}" value="${escapeAttr(ad.startDate || "")}" />
                  <span>～</span>
                  <input type="date" class="studio-field-input mono-label ad-f-end" data-ad-idx="${idx}" value="${escapeAttr(ad.endDate || "")}" />
                </div>
              </div>

              <label class="field-block span-2" style="display:inline-flex;flex-direction:row;align-items:center;gap:8px;cursor:pointer;">
                <input type="checkbox" class="ad-f-web" data-ad-idx="${idx}" ${ad.showOnWeb ? "checked" : ""} />
                <span class="field-label" style="margin:0;">同時顯示於公開網站的電子報閱讀頁（預設僅出現在寄出的 Email 中）</span>
              </label>
            </div>
          </div>
        `;
      })
      .join("");

    const bindField = (sel, key, isCheck = false) => {
      listEl.querySelectorAll(sel).forEach((el) => {
        el.addEventListener(isCheck ? "change" : "input", (e) => {
          const i = Number(e.target.dataset.adIdx);
          if (!ads[i]) return;
          ads[i][key] = isCheck ? Boolean(e.target.checked) : e.target.value;
          markDirty("config");
          persistAdsDraftAndAutoSave();
          if (key === "enabled") renderNewsletterAdsManager();
          else renderNewsletterAdsPreview();
        });
      });
    };
    bindField(".ad-f-enabled", "enabled", true);
    bindField(".ad-f-title", "title");
    bindField(".ad-f-badge", "badge");
    bindField(".ad-f-image", "imageUrl");
    bindField(".ad-f-desc", "description");
    bindField(".ad-f-url", "targetUrl");
    bindField(".ad-f-cta", "ctaText");
    bindField(".ad-f-pos", "position");
    bindField(".ad-f-start", "startDate");
    bindField(".ad-f-end", "endDate");
    bindField(".ad-f-web", "showOnWeb", true);

    listEl.querySelectorAll("[data-ad-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.adRemove);
        ads.splice(i, 1);
        markDirty("config");
        persistAdsDraftAndAutoSave();
        renderNewsletterAdsManager();
      });
    });

    listEl.querySelectorAll("[data-ad-upload]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = btn.dataset.adUpload;
        listEl.querySelector(`[data-ad-file="${i}"]`)?.click();
      });
    });

    listEl.querySelectorAll(".ad-upload-file-input").forEach((inp) => {
      inp.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const i = Number(e.target.dataset.adFile);
        setStatus(`正在上傳廣告圖片 ${file.name}⋯`);
        try {
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(new Error("讀取圖片失敗"));
            reader.readAsDataURL(file);
          });
          const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
          const res = await fetch("/api/studio/upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filename: file.name,
              mimeType: file.type || "image/jpeg",
              dataBase64: base64
            })
          });
          const data = await res.json();
          if (!res.ok || !data.ok) throw new Error(data.message || "上傳圖片失敗");
          if (ads[i]) {
            ads[i].imageUrl = data.url || "";
            markDirty("config");
            persistAdsDraftAndAutoSave();
            renderNewsletterAdsManager();
          }
          setStatus(`✓ 廣告圖片已上傳：${data.url}`, "is-saved");
        } catch (err) {
          setStatus(`廣告圖片上傳失敗：${err.message}`, "is-dirty");
        } finally {
          e.target.value = "";
        }
      });
    });

    renderNewsletterAdsPreview();
  }

  window.__STUDIO_REFRESH_AD_CLICKS__ = renderNewsletterAdsManager;

  function buildNewsletterDraftFromItems(selectedItems, rangeLabel) {
    const items = state.manifest?.items || [];
    const periodEssays = selectedItems.filter((i) => i.type === "essay");
    const periodWorkshops = selectedItems.filter((i) => i.type === "workshop");
    const periodNotes = selectedItems.filter((i) => i.type === "note");
    const issueCount = items.filter((i) => i.type === "letter").length + 1;
    const issuePad = String(issueCount).padStart(2, "0");
    const nlTitle = state.config?.newsletter?.title || "《低調走過》每週電子報";
    const leadEssay = periodEssays[0] || periodWorkshops[0] || periodNotes[0];

    const title = leadEssay
      ? `${nlTitle} № ${issuePad}：${leadEssay.title}`
      : `${nlTitle} № ${issuePad}：${rangeLabel || "近期"}新內容彙整`;
    const summary =
      selectedItems.length > 0
        ? `精選彙整 ${selectedItems.length} 篇最新內容（深度長文 ${periodEssays.length} 篇、低調上課中 ${periodWorkshops.length} 篇、知識筆記 ${periodNotes.length} 則）。`
        : "近期研究與讀書筆記整理。";

    const secLabels = ["一", "二", "三", "四"];
    let secIdx = 0;
    const mdLines = [];
    mdLines.push("週六午安，");
    mdLines.push("");
    mdLines.push(
      rangeLabel
        ? `這封信完整彙整了 ${rangeLabel} 之間的新文章、研習紀錄與筆記，陪你安靜開啟新的一週。`
        : "這封信彙整了近期尚未寄送過的新文章、研習紀錄與知識筆記，陪你安靜開啟新的一週。"
    );
    mdLines.push("");

    if (periodEssays.length > 0) {
      mdLines.push(`## ${secLabels[secIdx++]}、本期深度長文（共 ${periodEssays.length} 篇）`);
      mdLines.push("");
      periodEssays.forEach((es, idx) => {
        mdLines.push(`### ${idx + 1}. [[${es.slug}|${es.title}]]（${es.date || ""}）`);
        if (es.takeaway || es.summary) {
          mdLines.push("");
          mdLines.push(`> ${es.takeaway || es.summary}`);
        }
        mdLines.push("");
        mdLines.push(`→ 點擊閱讀完整推論：[[${es.slug}|前往閱讀全文]]`);
        mdLines.push("");
      });
    }

    if (periodWorkshops.length > 0) {
      mdLines.push(`## ${secLabels[secIdx++]}、本期低調上課中・研習內容（共 ${periodWorkshops.length} 篇）`);
      mdLines.push("");
      periodWorkshops.forEach((ws, idx) => {
        mdLines.push(`### ${idx + 1}. [[${ws.slug}|${ws.title}]]（${ws.date || ""}）`);
        if (ws.takeaway || ws.summary) {
          mdLines.push("");
          mdLines.push(`> ${ws.takeaway || ws.summary}`);
        }
        mdLines.push("");
        mdLines.push(`→ 點擊閱讀研習講義與紀錄：[[${ws.slug}|前往閱讀全文]]`);
        mdLines.push("");
      });
    }

    if (periodNotes.length > 0) {
      mdLines.push(`## ${secLabels[secIdx++]}、本期知識卡片與筆記（共 ${periodNotes.length} 則）`);
      mdLines.push("");
      periodNotes.forEach((n, idx) => {
        const summaryPart = n.takeaway || n.summary ? ` — ${n.takeaway || n.summary}` : "";
        mdLines.push(`${idx + 1}. **[[${n.slug}|${n.title}]]**（${n.date || ""}）${summaryPart}`);
      });
      mdLines.push("");
    }

    mdLines.push(`## ${secLabels[secIdx]}、本週留給你反覆推敲的一個問題`);
    mdLines.push("");
    mdLines.push("> 在你目前投入最多心力的課題裡，哪一個「理所當然的前提」如果其實不再成立，會讓你做出完全不同的決定？");
    mdLines.push("");
    mdLines.push("---");
    mdLines.push("");
    mdLines.push("祝你有個安靜而充實的週末，");
    mdLines.push(`${state.config?.brand?.name || "低調走過"} (${state.config?.brand?.latinName || "Deediao"})`);

    return {
      issue: String(issueCount),
      issuePad,
      title,
      summary,
      markdown: mdLines.join("\n"),
      essayCount: periodEssays.length,
      workshopCount: periodWorkshops.length,
      noteCount: periodNotes.length
    };
  }

  function updateNlPickerCount() {
    const listEl = document.getElementById("nl-unsent-picker-list");
    const countEl = document.getElementById("nl-picker-count");
    if (!listEl || !countEl) return;
    const checks = [...listEl.querySelectorAll(".nl-picker-chk:checked")];
    const eCnt = checks.filter((c) => c.dataset.docType === "essay").length;
    const wCnt = checks.filter((c) => c.dataset.docType === "workshop").length;
    const nCnt = checks.filter((c) => c.dataset.docType === "note").length;
    countEl.textContent = `已勾選 ${checks.length} 篇（長文 ${eCnt} ＋ 上課中 ${wCnt} ＋ 筆記 ${nCnt}）`;
  }

  async function renderUnsentArticlePicker() {
    const listEl = document.getElementById("nl-unsent-picker-list");
    if (!listEl) return;
    listEl.innerHTML = `<div style="color:var(--ink-muted); padding:16px; text-align:center;">正在比對歷期電子報並自動勾選尚未發送的文章⋯</div>`;

    const hist = await collectPreviouslySentNewsletterHistory("");
    const allDocs = (state.manifest?.items || []).filter(
      (i) => i.type === "essay" || i.type === "workshop" || i.type === "note"
    );
    if (!allDocs.length) {
      listEl.innerHTML = `<div style="color:var(--ink-muted); padding:16px; text-align:center;">目前尚無可發送的長文、研習內容或筆記。</div>`;
      updateNlPickerCount();
      return;
    }

    const pickerTypeLabel = { essay: "長文", workshop: "低調上課中", note: "筆記" };
    listEl.innerHTML = allDocs
      .map((it) => {
        const sentIn = hist.sentSlugMap.get(it.slug) || "";
        const isUnsent = !sentIn;
        const typeTag = pickerTypeLabel[it.type] || "文章";
        return `
          <label class="nl-picker-row ${isUnsent ? "" : "is-sent"}">
            <input type="checkbox" class="nl-picker-chk" value="${escapeAttr(it.slug)}" data-doc-type="${escapeAttr(it.type)}" data-unsent="${isUnsent ? "1" : "0"}" ${isUnsent ? "checked" : ""} />
            <span class="mono-label" style="font-size:0.74rem; color:var(--ink-muted); white-space:nowrap;">${escapeHtml(it.date || "")} · ${typeTag}</span>
            <span class="nl-picker-title">${escapeHtml(it.title)}</span>
            <span class="nl-picker-badge mono-label ${isUnsent ? "is-unsent" : "is-sent"}">${isUnsent ? "尚未發送" : `已於 ${escapeHtml(sentIn)} 發送`}</span>
          </label>
        `;
      })
      .join("");

    listEl.querySelectorAll(".nl-picker-chk").forEach((chk) => {
      chk.addEventListener("change", updateNlPickerCount);
    });
    updateNlPickerCount();
  }

  function getSelectedPickerItems() {
    const listEl = document.getElementById("nl-unsent-picker-list");
    if (!listEl) return [];
    const slugs = new Set([...listEl.querySelectorAll(".nl-picker-chk:checked")].map((c) => c.value));
    return (state.manifest?.items || []).filter(
      (i) => (i.type === "essay" || i.type === "workshop" || i.type === "note") && slugs.has(i.slug)
    );
  }

  function bindNewsletterScheduleEvents() {
    document.getElementById("nl-ad-add-btn")?.addEventListener("click", () => {
      const ads = ensureNewsletterAdsArray();
      ads.unshift({
        id: `ad-${Date.now().toString(36)}`,
        enabled: true,
        badge: "SPONSORED · 站長推薦",
        title: "",
        imageUrl: "",
        description: "",
        ctaText: "了解詳情 →",
        targetUrl: "",
        position: "bottom",
        startDate: "",
        endDate: "",
        showOnWeb: false
      });
      markDirty("config");
      persistAdsDraftAndAutoSave();
      renderNewsletterAdsManager();
    });

    document.getElementById("nl-ad-save-btn")?.addEventListener("click", async () => {
      const btn = document.getElementById("nl-ad-save-btn");
      btn.disabled = true;
      clearTimeout(adsAutoSaveTimer);
      persistAdsDraftAndAutoSave(true);
      setStatus("正在儲存電子報廣告設定並同步雲端⋯");
      try {
        const res = await fetch("/api/studio/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ config: state.config, scope: "ads" })
        });
        const data = await res.json();
        if (!res.ok || data.ok === false) throw new Error(data.message || "儲存失敗");
        state.dirtyScopes.config = false;
        if (window.SITE_CONFIG && window.SITE_CONFIG.newsletter) {
          window.SITE_CONFIG.newsletter.ads = ensureNewsletterAdsArray();
        }
        updateGitBadge(data.git);
        renderNewsletterAdsManager();
        if (!window.__STUDIO_IS_CLOUD__) {
          fetch("/api/studio/sync?fast=1", { method: "POST" }).catch(() => {});
        }
        setStatus("✓ 電子報廣告設定已儲存並同步！手動與自動發報皆會自動套用", "is-saved");
      } catch (err) {
        setStatus(`儲存廣告設定失敗：${err.message}`, "is-dirty");
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("nl-picker-select-unsent-btn")?.addEventListener("click", () => {
    document.querySelectorAll("#nl-unsent-picker-list .nl-picker-chk").forEach((c) => {
      c.checked = c.dataset.unsent === "1";
    });
    updateNlPickerCount();
  });

  document.getElementById("nl-picker-clear-btn")?.addEventListener("click", () => {
    document.querySelectorAll("#nl-unsent-picker-list .nl-picker-chk").forEach((c) => {
      c.checked = false;
    });
    updateNlPickerCount();
  });

  document.getElementById("nl-picker-refresh-btn")?.addEventListener("click", () => {
    renderUnsentArticlePicker();
  });

  document.getElementById("nl-picker-compile-btn")?.addEventListener("click", () => {
    const picked = getSelectedPickerItems();
    if (!picked.length) {
      setStatus("請先至少勾選 1 篇文章再產生電子報草稿", "is-dirty");
      return;
    }
    const draft = buildNewsletterDraftFromItems(picked, "");
    document.querySelector('[data-tab="content"]')?.click();
    startNewDoc("letter");
    document.getElementById("doc-issue").value = draft.issue;
    document.getElementById("doc-title").value = draft.title;
    document.getElementById("doc-tags").value = "每週電子報, 研究整理";
    document.getElementById("doc-summary").value = draft.summary;
    applyEditorModeUI("markdown", false);
    document.getElementById("doc-body").value = draft.markdown;
    state.docFormat = "markdown";
    markDirty("content");
    renderLiveContentPreview();
    setStatus(`✨ 已依勾選之 ${picked.length} 篇文章產生第 ${draft.issuePad} 期草稿！微調後即可存檔或發報`, "is-saved");
  });

  document.getElementById("nl-picker-send-now-btn")?.addEventListener("click", async () => {
    const picked = getSelectedPickerItems();
    if (!picked.length) {
      setStatus("請先至少勾選 1 篇文章再手動發報", "is-dirty");
      return;
    }
    const draft = buildNewsletterDraftFromItems(picked, "");
    setStatus("正在執行發報前重複內容檢查⋯");
    const dupCheck = await checkNewsletterDuplicates(draft.title, draft.markdown, "");
    let confirmMsg = `✓ 已通過發報前重複檢查（共勾選 ${picked.length} 篇新文章：長文 ${draft.essayCount} ＋ 筆記 ${draft.noteCount}）。\n\n即將歸檔並立即正式發報：\n「${draft.title}」\n\n確定送出給所有有效訂戶嗎？`;
    if (dupCheck.hasDuplicate) {
      const dupNames = dupCheck.dupArticles.map((a) => `「${a.title}」（已於 ${a.prevIssue} 發過）`).join("\n");
      confirmMsg = `⚠️ 偵測到你勾選的文章包含已發送過之內容：\n${dupNames || dupCheck.dupSubjectIssue}\n\n確定仍要強制發報給所有有效訂戶嗎？`;
    }
    if (!window.confirm(confirmMsg)) {
      setStatus("已取消手動發報", "is-dirty");
      return;
    }

    const btn = document.getElementById("nl-picker-send-now-btn");
    btn.disabled = true;
    setStatus("正在歸檔本期電子報並正式發送給所有有效訂戶⋯");
    try {
      const slug = `letter-${todayStr().replace(/-/g, "")}-${draft.issue}`;
      const saveRes = await fetch("/api/studio/item", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          originalSlug: "",
          originalType: "",
          meta: {
            title: draft.title,
            slug,
            type: "letter",
            format: "markdown",
            issue: draft.issue,
            date: todayStr(),
            tags: "每週電子報, 研究整理",
            links: picked.map((p) => p.slug).join(", "),
            summary: draft.summary
          },
          body: draft.markdown
        })
      });
      const saveData = await saveRes.json();
      if (!saveRes.ok || saveData.ok === false) throw new Error(saveData.message || "歸檔電子報失敗");
      if (saveData.manifest) state.manifest = saveData.manifest;

      const sendRes = await fetch("/api/studio/newsletter/send-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          issue: draft.issue,
          subject: draft.title,
          content: draft.markdown,
          toEmail: document.getElementById("cfg-brand-email")?.value.trim() || state.config?.brand?.email || "",
          ads: getActiveNewsletterAds(todayStr())
        })
      });
      const sendData = await sendRes.json();
      if (!sendRes.ok || sendData.ok === false) throw new Error(sendData.message || "發報失敗");
      if (Array.isArray(sendData.records)) {
        state.nlRecords = sendData.records;
        renderNewsletterRecordsTable();
      }
      renderSidebarList();
      await renderUnsentArticlePicker();
      setStatus(sendData.message || `🎉 已依勾選之 ${picked.length} 篇文章完成手動正式發報！`, "is-saved");
    } catch (err) {
      setStatus(`手動發報失敗：${err.message}`, "is-dirty");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("nl-refresh-records-btn")?.addEventListener("click", () => {
      populateScheduleLetterPicker();
      loadNewsletterRecords();
    });

    document.getElementById("nl-set-schedule-btn")?.addEventListener("click", async () => {
      const selVal = document.getElementById("nl-schedule-target-select")?.value || "__current__";
      const dtVal = document.getElementById("nl-schedule-datetime")?.value || "";
      if (!dtVal) {
        setStatus("請先選擇預設自動上傳與派送的日期與時間", "is-dirty");
        return;
      }
      const schedDate = new Date(dtVal);
      if (isNaN(schedDate.getTime()) || schedDate.getTime() <= Date.now()) {
        setStatus("預設派送時間必須晚於現在時間", "is-dirty");
        return;
      }

      let issue = "01";
      let subject = "";
      let content = "";
      let slug = "";
      let rawMd = "";

      if (selVal === "__current__") {
        if (document.getElementById("doc-type").value !== "letter") {
          setStatus("目前寫作台開啟的不是電子報；請先在上方下拉選單選擇一期電子報，或切回寫作台建立新一期。", "is-dirty");
          return;
        }
        issue = document.getElementById("doc-issue").value.trim() || "01";
        subject = document.getElementById("doc-title").value.trim() || `每週電子報 第 ${issue} 期`;
        slug = document.getElementById("doc-slug").value.trim() || `letter-${todayStr().replace(/-/g, "")}-${issue}`;
        content =
          state.editorMode === "wysiwyg"
            ? document.getElementById("doc-wysiwyg").innerHTML.trim()
            : document.getElementById("doc-body").value.trim();
        const summary = document.getElementById("doc-summary").value.trim() || subject;
        rawMd = [
          "---",
          `title: ${subject}`,
          `slug: ${slug}`,
          "type: letter",
          `format: ${state.docFormat || "markdown"}`,
          `issue: ${issue}`,
          `date: ${dtVal.slice(0, 10)}`,
          "tags: 每週電子報",
          `summary: ${summary}`,
          "---",
          "",
          content,
          ""
        ].join("\n");
      } else {
        const res = await fetch(`/api/studio/item?type=letter&slug=${encodeURIComponent(selVal)}`);
        if (!res.ok) {
          setStatus("無法讀取所選電子報內容", "is-dirty");
          return;
        }
        const itemData = await res.json();
        issue = String(itemData.meta?.issue || "01");
        subject = itemData.meta?.title || selVal;
        slug = selVal;
        content = (itemData.body || "").trim();
        rawMd = [
          "---",
          `title: ${subject}`,
          `slug: ${slug}`,
          "type: letter",
          `format: ${itemData.meta?.format || "markdown"}`,
          `issue: ${issue}`,
          `date: ${itemData.meta?.date || dtVal.slice(0, 10)}`,
          `tags: ${itemData.meta?.tags || "每週電子報"}`,
          `summary: ${itemData.meta?.summary || subject}`,
          "---",
          "",
          content,
          ""
        ].join("\n");
      }

      if (!content) {
        setStatus("電子報內容不可為空", "is-dirty");
        return;
      }

      setStatus("正在執行排程發報前重複內容檢查⋯");
      const dupCheck = await checkNewsletterDuplicates(subject, content, slug);
      if (dupCheck.hasDuplicate) {
        const warns = [];
        if (dupCheck.dupSubjectIssue) warns.push(`• 主旨與 ${dupCheck.dupSubjectIssue} 相同`);
        if (dupCheck.dupArticles.length > 0) {
          warns.push(
            `• 包含 ${dupCheck.dupArticles.length} 篇已發送過的文章：\n  ` +
              dupCheck.dupArticles.map((a) => `「${a.title}」（已於 ${a.prevIssue} 發過）`).join("\n  ")
          );
        }
        if (dupCheck.highOverlapIssue) {
          warns.push(`• 正文與 ${dupCheck.highOverlapIssue} 高度重複（相似度 ${dupCheck.highOverlapPct}%）`);
        }
        const proceed = window.confirm(
          `⚠️ 排程前重複內容警告！\n\n系統偵測到這期電子報與過往期數有重複：\n${warns.join("\n")}\n\n建議先按「取消」移除重複文章。仍要設定排程嗎？`
        );
        if (!proceed) {
          setStatus("已取消排程：請先修改重複內容", "is-dirty");
          return;
        }
      }

      const btn = document.getElementById("nl-set-schedule-btn");
      btn.disabled = true;
      setStatus("正在將電子報寫入雲端排程器⋯");
      try {
        const res = await fetch("/api/studio/newsletter/schedule", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            issue,
            subject,
            content,
            scheduledAt: schedDate.toISOString(),
            slug,
            rawMd,
            ads: getActiveNewsletterAds(dtVal.slice(0, 10))
          })
        });
        const data = await res.json();
        if (!res.ok || data.ok === false) throw new Error(data.message || "排程設定失敗");
        if (Array.isArray(data.records)) {
          state.nlRecords = data.records;
        }
        renderNewsletterRecordsTable();
        setStatus(data.message || "⏰ 已完成預設時間排程！", "is-saved");
      } catch (err) {
        setStatus(`排程設定失敗：${err.message}`, "is-dirty");
      } finally {
        btn.disabled = false;
      }
    });
  }

  function collectConfigFromForms() {
    const parsePipeLines = (raw, mapper) =>
      raw
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => mapper(line.split("|").map((s) => s.trim())));

    return {
      brand: {
        name: document.getElementById("cfg-brand-name").value.trim(),
        latinName: document.getElementById("cfg-brand-latin").value.trim(),
        studioTitle: document.getElementById("cfg-brand-studiotitle").value.trim(),
        tagline: document.getElementById("cfg-intro-greeting").value.trim(),
        role: document.getElementById("cfg-brand-role").value.trim(),
        location: document.getElementById("cfg-brand-location").value.trim(),
        since: document.getElementById("cfg-brand-since").value.trim(),
        email: document.getElementById("cfg-brand-email").value.trim()
      },
      intro: {
        greeting: document.getElementById("cfg-intro-greeting").value.trim(),
        lead: document.getElementById("cfg-intro-lead").value.trim(),
        currentlyExploring: document
          .getElementById("cfg-intro-exploring")
          .value.split("\n")
          .map((s) => s.trim())
          .filter(Boolean)
      },
      newsletter: {
        title: document.getElementById("cfg-nl-title").value.trim(),
        frequency: document.getElementById("cfg-nl-frequency").value.trim(),
        promise: document.getElementById("cfg-nl-promise").value.trim(),
        inputPlaceholder: document.getElementById("cfg-nl-placeholder").value.trim(),
        buttonText: document.getElementById("cfg-nl-buttontext").value.trim(),
        googleScriptUrl: document.getElementById("cfg-nl-scripturl").value.trim(),
        ads: ensureNewsletterAdsArray()
      },
      about: {
        headline: document.getElementById("cfg-about-headline").value.trim(),
        paragraphs: document
          .getElementById("cfg-about-paragraphs")
          .value.split(/\n\s*\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        principles: parsePipeLines(document.getElementById("cfg-about-principles").value, (parts) => ({
          title: parts[0] || "",
          desc: parts[1] || ""
        })),
        nowUpdated: document.getElementById("cfg-about-nowupdated").value.trim(),
        nowItems: parsePipeLines(document.getElementById("cfg-about-nowitems").value, (parts) => ({
          label: parts[0] || "",
          text: parts[1] || ""
        })),
        workAndProjects: parsePipeLines(document.getElementById("cfg-about-work").value, (parts) => ({
          year: parts[0] || "",
          title: parts[1] || "",
          role: parts[2] || "",
          desc: parts[3] || "",
          link: parts[4] || "#/"
        }))
      },
      links: parsePipeLines(document.getElementById("cfg-footer-links").value, (parts) => ({
        label: parts[0] || "",
        url: parts[1] || ""
      })),
      marquee: collectMarqueeConfig()
    };
  }

  function renderMarqueeManagerList(items) {
    const wrap = document.getElementById("marquee-items-list");
    if (!wrap) return;
    const rows = Array.isArray(items) && items.length ? items : [];
    if (!rows.length) {
      wrap.innerHTML = `<div class="mono-label" style="font-size:0.8rem; color:var(--ink-muted); padding:6px 0;">尚無跑馬燈訊息，請點擊下方「＋ 新增跑馬燈訊息」。</div>`;
      return;
    }
    wrap.innerHTML = rows
      .map(
        (it, idx) => `
      <div class="marquee-editor-row" data-mq-idx="${idx}">
        <input type="text" class="studio-field-input mq-text-input" placeholder="跑馬燈顯示文字（例如：最新工作坊開放報名中 →）" value="${escapeHtmlAttr(
          it.text || ""
        )}" />
        <input type="text" class="studio-field-input mono-label mq-url-input" placeholder="點擊跳轉網址（https://... 或 #/notes/...）" value="${escapeHtmlAttr(
          it.url || ""
        )}" />
        <button type="button" class="studio-btn studio-btn-ghost mq-remove-btn" title="刪除此則訊息" style="padding:6px 10px;">刪除</button>
      </div>`
      )
      .join("");
  }

  function escapeHtmlAttr(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function collectMarqueeConfig() {
    const enabledEl = document.getElementById("cfg-marquee-enabled");
    const speedEl = document.getElementById("cfg-marquee-speed");
    const wrap = document.getElementById("marquee-items-list");
    const items = [];
    if (wrap) {
      wrap.querySelectorAll(".marquee-editor-row").forEach((row) => {
        const text = (row.querySelector(".mq-text-input")?.value || "").trim();
        const url = (row.querySelector(".mq-url-input")?.value || "").trim();
        if (text) items.push({ text, url });
      });
    }
    const rawSpeed = Number(speedEl?.value || 24);
    return {
      enabled: Boolean(enabledEl?.checked),
      speedSec: Math.min(90, Math.max(8, isNaN(rawSpeed) ? 24 : Math.round(rawSpeed))),
      items
    };
  }

  function populateThemeForm() {
    const t = state.theme || PRESETS["warm-paper"];
    document.getElementById("thm-bg-paper").value = t.bgPaper || "#f5f2eb";
    document.getElementById("thm-bg-subtle").value = t.bgSubtle || "#ece7dd";
    document.getElementById("thm-ink-primary").value = t.inkPrimary || "#1d1c19";
    document.getElementById("thm-ink-secondary").value = t.inkSecondary || "#534f46";
    document.getElementById("thm-accent").value = t.accent || "#6e5039";
    document.getElementById("thm-accent-moss").value = t.accentMoss || "#485643";

    document.getElementById("thm-fontsize").value = t.fontSize || 16;
    document.getElementById("val-fontsize").textContent = `${t.fontSize || 16}px`;

    document.getElementById("thm-lineheight").value = t.lineHeight || 1.8;
    document.getElementById("val-lineheight").textContent = String(t.lineHeight || 1.8);

    document.getElementById("thm-maxwidth").value = t.maxWidth || 980;
    document.getElementById("val-maxwidth").textContent = `${t.maxWidth || 980}px`;
  }

  function collectThemeFromForm() {
    return {
      preset: state.theme?.preset || "custom",
      bgPaper: document.getElementById("thm-bg-paper").value,
      bgSubtle: document.getElementById("thm-bg-subtle").value,
      bgElevated: state.theme?.bgElevated || "#faf8f4",
      inkPrimary: document.getElementById("thm-ink-primary").value,
      inkSecondary: document.getElementById("thm-ink-secondary").value,
      inkMuted: state.theme?.inkMuted || "#857f73",
      accent: document.getElementById("thm-accent").value,
      accentMoss: document.getElementById("thm-accent-moss").value,
      fontSize: Number(document.getElementById("thm-fontsize").value),
      lineHeight: Number(document.getElementById("thm-lineheight").value),
      maxWidth: Number(document.getElementById("thm-maxwidth").value)
    };
  }

  function bindConfigAndThemeEvents() {
    document.querySelectorAll("[data-preset]").forEach((card) => {
      card.addEventListener("click", () => {
        const p = PRESETS[card.dataset.preset];
        if (!p) return;
        state.theme = { ...collectThemeFromForm(), ...p };
        populateThemeForm();
        markDirty();
      });
    });

    document.getElementById("thm-fontsize").addEventListener("input", (e) => {
      document.getElementById("val-fontsize").textContent = `${e.target.value}px`;
      markDirty();
    });
    document.getElementById("thm-lineheight").addEventListener("input", (e) => {
      document.getElementById("val-lineheight").textContent = e.target.value;
      markDirty();
    });
    document.getElementById("thm-maxwidth").addEventListener("input", (e) => {
      document.getElementById("val-maxwidth").textContent = `${e.target.value}px`;
      markDirty();
    });

    document
      .querySelectorAll(
        "#tab-brand input, #tab-brand textarea, #tab-about input, #tab-about textarea, #tab-sync input:not(#git-remote-input), #tab-sync textarea, #tab-theme input"
      )
      .forEach((el) => {
        el.addEventListener("input", markDirty);
        if (el.type === "checkbox") el.addEventListener("change", markDirty);
      });

    const mqList = document.getElementById("marquee-items-list");
    if (mqList) {
      mqList.addEventListener("input", markDirty);
      mqList.addEventListener("click", (e) => {
        const rmBtn = e.target.closest(".mq-remove-btn");
        if (!rmBtn) return;
        const row = rmBtn.closest(".marquee-editor-row");
        if (row) row.remove();
        if (!mqList.querySelector(".marquee-editor-row")) {
          renderMarqueeManagerList([]);
        }
        markDirty();
      });
    }
    const addMqBtn = document.getElementById("add-marquee-item-btn");
    if (addMqBtn) {
      addMqBtn.addEventListener("click", () => {
        const cur = collectMarqueeConfig().items;
        cur.push({ text: "", url: "" });
        renderMarqueeManagerList(cur);
        markDirty();
      });
    }

    document.getElementById("cfg-nl-scripturl").addEventListener("input", updateNewsletterConnectionBadge);
    const syncCompileBtn = document.getElementById("sync-tab-compile-letter-btn");
    if (syncCompileBtn) {
      syncCompileBtn.addEventListener("click", autoCompileNewsletterIssue);
    }
    const pushDraftBtn = document.getElementById("push-nl-draft-btn");
    if (pushDraftBtn) {
      pushDraftBtn.addEventListener("click", pushCurrentLetterToGoogleSheets);
    }

    // 綁定 GitHub 遠端倉庫按鈕
    document.getElementById("save-git-remote-btn").addEventListener("click", async () => {
      const remoteUrl = document.getElementById("git-remote-input").value.trim();
      const res = await fetch("/api/studio/git-remote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ remoteUrl })
      });
      const data = await res.json();
      if (data.ok) {
        updateGitBadge(data.git);
        setStatus("✓ 已更新 GitHub 遠端倉庫網址", "is-saved");
      } else {
        setStatus(data.message || "綁定失敗", "is-dirty");
      }
    });

    // 雲端同步按鈕
    document.getElementById("run-cloud-sync-btn").addEventListener("click", async () => {
      const btn = document.getElementById("run-cloud-sync-btn");
      const logEl = document.getElementById("sync-log-output");
      btn.disabled = true;
      logEl.textContent = "正在先儲存本機變更，並執行 Google Drive + GitHub 主站雲端同步⋯";

      await saveActiveWork();

      try {
        const res = await fetch("/api/studio/sync", { method: "POST", body: "{}" });
        const data = await res.json();
        logEl.textContent = data.output || (data.ok ? "同步完成！" : "同步過程發生錯誤");
        updateGitBadge(data.git);
        setStatus(data.ok ? "✓ 已完成雲端同步" : "同步出現提醒，請查看下方紀錄", data.ok ? "is-saved" : "is-dirty");
      } catch (err) {
        logEl.textContent = `同步失敗（若目前處於離線狀態，你的修改已安全保存在本機硬碟）：\n${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });
  }

  // =========================================================================
  // 全域儲存動作 (⌘S / 點擊儲存)
  // =========================================================================
  async function saveActiveWork() {
    const saveBtn = document.getElementById("global-save-btn");
    saveBtn.disabled = true;
    setStatus("正在寫入網站檔案⋯");

    try {
      const authUser = window.__STUDIO_AUTH_USER__;
      const isEditor = authUser && authUser.role === "editor";
      const saveContent = state.activeTab === "content" || state.dirtyScopes.content;
      const saveHtml = !isEditor && (state.activeTab === "html" || state.dirtyScopes.html);
      const saveTheme = !isEditor && (state.activeTab === "theme" || state.dirtyScopes.theme);
      const saveConfig =
        (!isEditor && state.activeTab === "brand") ||
        state.activeTab === "about" ||
        state.activeTab === "sync" ||
        state.dirtyScopes.config;

      if (saveConfig) {
        const config = collectConfigFromForms();
        const scope = isEditor ? (state.activeTab === "about" ? "about" : "ads") : "";
        const res = await fetch("/api/studio/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(scope ? { config, scope } : { config })
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.message || "儲存網站設定失敗");
        state.config = config;
        state.dirtyScopes.config = false;
        updateGitBadge(data.git);
      }

      if (saveTheme) {
        const theme = collectThemeFromForm();
        const res = await fetch("/api/studio/theme", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ theme })
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.message || "儲存主題失敗");
        state.theme = data.theme;
        state.dirtyScopes.theme = false;
        updateGitBadge(data.git);
      }

      if (saveHtml && state.currentWebFile.path) {
        const content = document.getElementById("html-code-textarea").value;
        const res = await fetch("/api/studio/web-file", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: state.currentWebFile.path, content })
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.message || "儲存 HTML 檔案失敗");
        state.webFiles = data.webFiles;
        state.dirtyScopes.html = false;
        updateGitBadge(data.git);
        updateHtmlLiveIframe(state.currentWebFile.path, content);
      }

      if (saveContent && document.getElementById("doc-slug").value.trim()) {
        if (state.editorMode === "wysiwyg") {
          document.getElementById("doc-body").value = formatHtmlPretty(
            document.getElementById("doc-wysiwyg").innerHTML
          );
          state.docFormat = "html";
        } else if (state.editorMode === "html-source") {
          state.docFormat = "html";
        } else {
          state.docFormat = "markdown";
        }

        const body = document.getElementById("doc-body").value;
        const wikiSlugs = [...body.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)].map((m) => m[1].trim());
        const docType = document.getElementById("doc-type").value;
        let summaryVal = document.getElementById("doc-summary").value.trim();
        if (!summaryVal) {
          const plainAuto = body
            .replace(/<[^>]+>/g, " ")
            .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, s, l) => l || s)
            .replace(/https?:\/\/\S+/g, " ")
            .replace(/[#*>`~_\-|]/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          summaryVal = plainAuto.slice(0, 78) + (plainAuto.length > 78 ? "⋯" : "");
          document.getElementById("doc-summary").value = summaryVal;
        }

        // 若使用者在外部連結框填了網址但未按「＋加入連結」，存檔時自動一併收入
        const pendingUrl = document.getElementById("doc-resource-url")?.value.trim() || "";
        const pendingLbl = document.getElementById("doc-resource-label")?.value.trim() || "";
        if (pendingUrl && !state.attachedResources.some((r) => r.url === pendingUrl)) {
          state.attachedResources.push({
            label: pendingLbl || "開啟本篇研習教材／資料庫",
            url: pendingUrl,
            ext: "LINK",
            sizeLabel: ""
          });
          document.getElementById("doc-resource-url").value = "";
          document.getElementById("doc-resource-label").value = "";
          renderAttachedResourcesList();
        }

        const takeawayVal = (document.getElementById("doc-takeaway")?.value || "").trim();
        const cleanedFaqs = (state.docFaqs || [])
          .map((x) => ({ q: String(x.q || "").trim(), a: String(x.a || "").trim() }))
          .filter((x) => x.q && x.a);

        const meta = {
          title: document.getElementById("doc-title").value.trim() || "未命名文章",
          slug: document.getElementById("doc-slug").value.trim(),
          type: docType,
          format: state.docFormat,
          date: document.getElementById("doc-date").value || todayStr(),
          tags: parseTagList(document.getElementById("doc-tags").value).join(", "),
          links: [...new Set(wikiSlugs)].join(", "),
          summary: summaryVal
        };
        if (takeawayVal) {
          meta.takeaway = takeawayVal;
        }
        if (document.getElementById("doc-pinned")?.checked) {
          meta.pinned = "true";
        }
        if (cleanedFaqs.length > 0) {
          meta.faqs = JSON.stringify(cleanedFaqs);
        }
        if (state.attachedResources.length > 0) {
          meta.resources = JSON.stringify(state.attachedResources);
          meta.resourceUrl = state.attachedResources[0].url;
          meta.resourceLabel = state.attachedResources[0].label || "開啟本篇研習教材／資料庫";
        }

        if (docType === "note") {
          meta.stage = document.getElementById("doc-stage").value;
          meta.noteCode = document.getElementById("doc-notecode").value.trim();
        } else if (docType === "letter") {
          meta.issue = document.getElementById("doc-issue").value.trim();
        }

        const res = await fetch("/api/studio/item", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            originalSlug: state.currentDoc.originalSlug,
            originalType: state.currentDoc.originalType,
            meta,
            body
          })
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.message || "儲存文章失敗");

        state.currentDoc = { originalSlug: data.slug, originalType: data.type, isNew: false };
        document.getElementById("doc-slug").value = data.slug;
        state.manifest = data.manifest;
        state.dirtyScopes.content = false;
        clearAutoDraft();
        updateGitBadge(data.git);
        renderSidebarList();
        populateWikilinkPicker();
      }

      reloadPreviewIframes();
      state.dirty = false;
      const timeStr = new Date().toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" });

      if (window.__STUDIO_IS_CLOUD__) {
        setStatus(`✓ 已於 ${timeStr} 即時寫入雲端（前台 1–3 秒內自動同步）`, "is-saved");
      } else {
        setStatus(`✓ 已於 ${timeStr} 寫入本機 · 正在極速同步至雲端⋯`, "is-saved");
        triggerFastAutoSync(timeStr);
      }
    } catch (err) {
      setStatus(`儲存失敗：${err.message}`, "is-dirty");
    } finally {
      saveBtn.disabled = false;
    }
  }

  let autoSyncInFlight = false;
  async function triggerFastAutoSync(savedTimeStr) {
    if (autoSyncInFlight || window.__STUDIO_IS_CLOUD__) return;
    autoSyncInFlight = true;
    try {
      const res = await fetch("/api/studio/sync?fast=1", { method: "POST", body: "{}" });
      const data = await res.json();
      if (data.ok) {
        updateGitBadge(data.git);
        setStatus(`✓ 已於 ${savedTimeStr} 存檔並即時同步雲端（前台 1–3 秒內更新）`, "is-saved");
      } else {
        setStatus(`✓ 已寫入本機（雲端同步離線待命，連網後可再按同步）`, "is-saved");
      }
    } catch (_) {
      setStatus(`✓ 已寫入本機（離線模式，連網後可一鍵同步）`, "is-saved");
    } finally {
      autoSyncInFlight = false;
    }
  }

  function reloadPreviewIframes() {
    ["brand-iframe", "about-iframe", "theme-iframe"].forEach((id) => {
      const iframe = document.getElementById(id);
      if (iframe && iframe.contentWindow) {
        iframe.contentWindow.location.reload();
      }
    });
  }

  function bindGlobalShortcuts() {
    document.getElementById("global-save-btn").addEventListener("click", saveActiveWork);
    window.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveActiveWork();
      }
    });
  }

  // =========================================================================
  // Markdown ↔ HTML 轉換與預覽工具
  // =========================================================================
  function handleTabIndent(e) {
    if (e.key === "Tab") {
      e.preventDefault();
      insertAtCursor(e.target, "  ");
      e.target.dispatchEvent(new Event("input"));
    }
  }

  function insertAtCursor(textarea, snippet) {
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const val = textarea.value;
    textarea.value = val.slice(0, start) + snippet + val.slice(end);
    textarea.focus();
    const pos = start + snippet.length;
    textarea.setSelectionRange(pos, pos);
  }

  function restoreCanonicalAssetUrlsInHtml(html) {
    const raw = String(html || "");
    if (!raw || (!raw.includes("data-canonical-src") && !raw.includes("localhost") && !raw.includes("127.0.0.1") && !raw.includes("raw.githubusercontent.com"))) {
      return raw;
    }
    try {
      const box = document.createElement("div");
      box.innerHTML = raw;
      box.querySelectorAll("img").forEach((img) => {
        let src = (img.getAttribute("data-canonical-src") || img.getAttribute("src") || "").trim();
        src = src.replace(
          /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/(?:personal-site\/)?(assets\/.+)$/i,
          (_, relPath) => {
            try {
              return `./${decodeURIComponent(relPath)}`;
            } catch (_) {
              return `./${relPath}`;
            }
          }
        );
        src = src.replace(
          /^https?:\/\/raw\.githubusercontent\.com\/deediaoyeh\/personal-site\/main\/(assets\/.+)$/i,
          (_, relPath) => {
            try {
              return `./${decodeURIComponent(relPath)}`;
            } catch (_) {
              return `./${relPath}`;
            }
          }
        );
        if (src) img.setAttribute("src", src);
        img.removeAttribute("data-canonical-src");
        img.removeAttribute("data-blob-fallback-tried");
        img.removeAttribute("data-raw-fallback-tried");
      });
      return box.innerHTML;
    } catch (_) {
      return raw;
    }
  }

  function formatHtmlPretty(html) {
    return restoreCanonicalAssetUrlsInHtml(html)
      .replace(/></g, ">\n<")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function htmlToMarkdown(html) {
    let s = restoreCanonicalAssetUrlsInHtml(html);
    // 還原雙向連結 <a href="#/.../slug" class="wikilink">label</a> -> [[slug|label]]
    s = s.replace(/<a[^>]*href=["']#\/(?:essays|notes|workshops|letters)\/([^"']+)["'][^>]*class=["'][^"']*wikilink[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi, (_, slug, label) => {
      return `[[${decodeURIComponent(slug)}|${label.replace(/<[^>]+>/g, "").trim()}]]`;
    });
    s = s.replace(/<a[^>]*class=["'][^"']*wikilink[^"']*["'][^>]*href=["']#\/(?:essays|notes|workshops|letters)\/([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, slug, label) => {
      return `[[${decodeURIComponent(slug)}|${label.replace(/<[^>]+>/g, "").trim()}]]`;
    });
    // 一般超連結 <a href="url">label</a> -> [label](url)
    s = s.replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)");
    s = s.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n\n");
    s = s.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n\n");
    s = s.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**");
    s = s.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**");
    s = s.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, "*$1*");
    s = s.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, "*$1*");
    s = s.replace(/<blockquote[^>]*>\s*<p[^>]*>([\s\S]*?)<\/p>\s*<\/blockquote>/gi, "\n> $1\n\n");
    // 有序清單還原為 1. 2. 3.
    s = s.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner) => {
      let idx = 1;
      return "\n" + inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (__, item) => `${idx++}. ${item.trim()}\n`) + "\n";
    });
    s = s.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner) => {
      return "\n" + inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n") + "\n";
    });
    s = s.replace(/<hr\s*\/?>/gi, "\n---\n");
    s = s.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "$1\n\n");
    s = s.replace(/<br\s*\/?>/gi, "\n");
    s = s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    return s.replace(/\n{3,}/g, "\n\n").trim() + "\n";
  }

  function renderWikilinksInHtml(html) {
    return String(html || "").replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, slug, label) => {
      return `<a href="#/notes/${encodeURIComponent(slug.trim())}" class="wikilink">${escapeHtml(label || slug)}</a>`;
    });
  }

  function simplePreviewMarkdown(md) {
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let inCode = false;
    let codeBuf = [];
    let listType = null;
    let listBuf = [];
    let quoteBuf = [];
    let tableBuf = [];
    let paraBuf = [];

    const flushPara = () => {
      if (paraBuf.length) {
        out.push(`<p>${paraBuf.map(inlineFmt).join("<br />")}</p>`);
        paraBuf = [];
      }
    };
    const flushList = () => {
      if (listBuf.length) {
        out.push(`<${listType}>${listBuf.map((li) => `<li>${inlineFmt(li)}</li>`).join("")}</${listType}>`);
        listBuf = [];
        listType = null;
      }
    };
    const flushQuote = () => {
      if (quoteBuf.length) {
        out.push(`<blockquote><p>${inlineFmt(quoteBuf.join(" "))}</p></blockquote>`);
        quoteBuf = [];
      }
    };
    const flushTable = () => {
      if (tableBuf.length >= 2) {
        const parseRow = (r) => {
          const safe = r.replace(/\[\[([^\]]*?)\|([^\]]*?)\]\]/g, "[[$1\u0000$2]]");
          return safe
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((c) => c.trim().replace(/\u0000/g, "|"));
        };
        const headers = parseRow(tableBuf[0]);
        const rows = tableBuf.slice(2).map(parseRow);
        out.push(
          `<table><thead><tr>${headers.map((h) => `<th>${inlineFmt(h)}</th>`).join("")}</tr></thead><tbody>${rows
            .map((r) => `<tr>${r.map((c) => `<td>${inlineFmt(c)}</td>`).join("")}</tr>`)
            .join("")}</tbody></table>`
        );
      }
      tableBuf = [];
    };
    const flushAll = () => {
      flushPara();
      flushList();
      flushQuote();
      flushTable();
    };

    for (const line of lines) {
      if (line.trim().startsWith("```")) {
        flushAll();
        if (!inCode) {
          inCode = true;
          codeBuf = [];
        } else {
          out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
          inCode = false;
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(line);
        continue;
      }
      const t = line.trim();
      if (!t) {
        flushAll();
        continue;
      }
      if (/^<\/?(div|section|aside|figure|figcaption|details|summary|table|thead|tbody|tr|td|th|iframe|blockquote|p|ul|ol|li|h[1-6]|hr|br|img|video|audio|a|span)\b/i.test(t)) {
        flushAll();
        out.push(line);
        continue;
      }
      const ytPreviewId = extractYouTubeIdSimple(t);
      if (ytPreviewId) {
        flushAll();
        out.push(
          `<figure class="yt-media-card" data-yt-id="${escapeAttr(ytPreviewId)}">` +
            `<div class="yt-player-stage">` +
            `<img class="yt-thumb-bg" src="https://i.ytimg.com/vi/${escapeAttr(ytPreviewId)}/hqdefault.jpg" alt="YouTube 影片縮圖" loading="lazy" />` +
            `<iframe class="yt-embed-iframe" src="https://www.youtube.com/embed/${escapeAttr(ytPreviewId)}?rel=0" title="YouTube video player" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe>` +
            `</div>` +
            `<figcaption class="yt-card-bar">` +
            `<a class="yt-thumb-mini-wrap" href="${escapeAttr(t)}" target="_blank" rel="noopener noreferrer"><img class="yt-thumb-mini" src="https://i.ytimg.com/vi/${escapeAttr(ytPreviewId)}/mqdefault.jpg" alt="縮圖" loading="lazy" /></a>` +
            `<div class="yt-card-info"><span class="yt-badge mono-label">YOUTUBE VIDEO</span><a class="yt-card-title" href="${escapeAttr(t)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t)} ↗</a></div>` +
            `</figcaption></figure>`
        );
        continue;
      }
      if (t.startsWith("|") && t.endsWith("|")) {
        flushPara();
        flushList();
        flushQuote();
        tableBuf.push(t);
        continue;
      } else if (tableBuf.length) {
        flushTable();
      }
      if (/^(---|\*\*\*|___)$/.test(t)) {
        flushAll();
        out.push("<hr />");
      } else if (t.startsWith("### ")) {
        flushAll();
        out.push(`<h3>${inlineFmt(t.slice(4))}</h3>`);
      } else if (t.startsWith("## ") || t.startsWith("# ")) {
        flushAll();
        out.push(`<h2>${inlineFmt(t.replace(/^#+\s+/, ""))}</h2>`);
      } else if (t.startsWith(">")) {
        flushPara();
        flushList();
        quoteBuf.push(t.replace(/^>\s?/, ""));
      } else if (/^[-*]\s+/.test(t)) {
        flushPara();
        flushQuote();
        if (listType && listType !== "ul") flushList();
        listType = "ul";
        listBuf.push(t.replace(/^[-*]\s+/, ""));
      } else if (/^\d+\.\s+/.test(t)) {
        flushPara();
        flushQuote();
        if (listType && listType !== "ol") flushList();
        listType = "ol";
        listBuf.push(t.replace(/^\d+\.\s+/, ""));
      } else {
        if (quoteBuf.length) flushQuote();
        if (listBuf.length) flushList();
        paraBuf.push(t);
      }
    }
    flushAll();
    return out.join("\n");
  }

  function inlineFmt(str) {
    let s = escapeHtml(str);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, url) => {
      const cap = alt ? `<figcaption>${alt}</figcaption>` : "";
      return `<figure class="craft-figure"><img src="${url}" alt="${alt}" loading="lazy" />${cap}</figure>`;
    });
    s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, slug, label) => {
      return `<a href="#/notes/${encodeURIComponent(slug.trim())}" class="wikilink">${label || slug}</a>`;
    });
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
      const ext = url.startsWith("http") ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${url}"${ext}>${label}</a>`;
    });
    return s;
  }

  function extractYouTubeIdSimple(rawLine) {
    const m = String(rawLine || "")
      .trim()
      .match(
        /^https?:\/\/(?:(?:www\.|m\.|music\.)?youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&][^\s]*)?$/i
      );
    return m ? m[1] : "";
  }

  // 對外橋接介面供 studio-media.js 呼叫（插入照片、檔案、YouTube 影片與雲端硬碟匯入資產）
  window.__STUDIO_BRIDGE__ = {
    getMediaList: () => state.media || [],
    setMediaList: (list) => {
      state.media = list || [];
    },
    updateGitBadge,
    setStatus,
    insertHtmlBlock(targetScope, htmlMarkup) {
      if (targetScope === "html-page" || state.activeTab === "html") {
        const codeTa = document.getElementById("html-code-textarea");
        insertAtCursor(codeTa, "\n" + htmlMarkup);
        markDirty("html");
        updateCodeLineNumbers();
        if (state.currentWebFile.path.endsWith(".html")) {
          updateHtmlLiveIframe(state.currentWebFile.path, codeTa.value);
        }
        return;
      }

      if (state.editorMode === "wysiwyg") {
        const wy = document.getElementById("doc-wysiwyg");
        wy.focus();
        const blockWithAfter = htmlMarkup + "<p><br></p>";
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && wy.contains(sel.anchorNode)) {
          document.execCommand("insertHTML", false, blockWithAfter);
        } else {
          wy.insertAdjacentHTML("beforeend", blockWithAfter);
        }
        document.getElementById("doc-body").value = wy.innerHTML;
      } else {
        insertAtCursor(document.getElementById("doc-body"), "\n" + htmlMarkup + "\n");
      }

      markDirty("content");
      renderLiveContentPreview();
    },
    updateYouTubeTitle(videoId, realTitle) {
      if (!videoId || !realTitle) return;
      const safeLabel = `${escapeHtml(realTitle)} ↗`;
      const defaultLabel = `YouTube 影片 (${escapeHtml(videoId)}) ↗`;

      // 1. 更新視覺化 HTML 畫布中的標題連結與 iframe title
      const wy = document.getElementById("doc-wysiwyg");
      if (wy) {
        wy.querySelectorAll(`[data-yt-title-for="${CSS.escape(videoId)}"]`).forEach((a) => {
          a.textContent = `${realTitle} ↗`;
        });
        wy.querySelectorAll(`.yt-media-card[data-yt-id="${CSS.escape(videoId)}"] iframe`).forEach((ifr) => {
          ifr.setAttribute("title", realTitle);
        });
        if (state.editorMode === "wysiwyg") {
          document.getElementById("doc-body").value = wy.innerHTML;
        }
      }

      // 2. 更新 Markdown / HTML 原始碼文字區與全站 HTML 編輯器中的預設標題字串
      ["doc-body", "html-code-textarea"].forEach((taId) => {
        const ta = document.getElementById(taId);
        if (ta && ta.value.includes(defaultLabel)) {
          ta.value = ta.value.split(defaultLabel).join(safeLabel);
          if (taId === "html-code-textarea" && state.currentWebFile.path.endsWith(".html")) {
            updateHtmlLiveIframe(state.currentWebFile.path, ta.value);
          }
        }
      });

      renderLiveContentPreview();
    },
    insertAsset(targetScope, asset) {
      const stem = (asset.filename || "").replace(/\.[^.]+$/, "");
      let htmlMarkup = "";
      if (asset.kind === "image") {
        // 雲端工作台剛上傳圖片時，優先以本機 Blob URL 立即顯示於編輯器（避免等 GitHub Pages 部署先閃破圖），同時以 data-canonical-src 保留乾淨相對路徑供存檔還原
        const previewMap = window.__STUDIO_LOCAL_PREVIEW_MAP__ || {};
        const normKey = String(asset.url || "").replace(/^\.?\//, "");
        let decodedKey = normKey;
        try {
          decodedKey = decodeURIComponent(normKey);
        } catch (_) {}
        const instantBlob = window.__STUDIO_IS_CLOUD__ ? (previewMap[normKey] || previewMap[decodedKey] || "") : "";
        const imgSrc = instantBlob || asset.url;
        const canonicalAttr = instantBlob ? ` data-canonical-src="${escapeAttr(asset.url)}"` : "";
        htmlMarkup = `<figure class="craft-figure">\n  <img src="${escapeAttr(imgSrc)}"${canonicalAttr} alt="${escapeAttr(stem)}" loading="lazy" />\n  <figcaption>${escapeHtml(stem)}</figcaption>\n</figure>\n`;
      } else if (asset.kind === "video") {
        htmlMarkup = `<video class="craft-video" controls src="${escapeAttr(asset.url)}"></video>\n`;
      } else if (asset.kind === "audio") {
        htmlMarkup = `<audio class="craft-audio" controls src="${escapeAttr(asset.url)}"></audio>\n`;
      } else {
        htmlMarkup = `<a class="file-attachment-card" href="${escapeAttr(asset.url)}" download="${escapeAttr(asset.filename)}">\n  <span class="file-attachment-left">\n    <span class="file-ext-badge">${escapeHtml(asset.ext || "FILE")}</span>\n    <span class="file-attachment-name">${escapeHtml(asset.filename)}</span>\n  </span>\n  <span class="file-attachment-meta">${escapeHtml(asset.sizeLabel || "")} · 下載 ↓</span>\n</a>\n`;
      }

      if (targetScope === "html-page" || state.activeTab === "html") {
        const codeTa = document.getElementById("html-code-textarea");
        insertAtCursor(codeTa, "\n" + htmlMarkup);
        markDirty("html");
        updateCodeLineNumbers();
        if (state.currentWebFile.path.endsWith(".html")) {
          updateHtmlLiveIframe(state.currentWebFile.path, codeTa.value);
        }
        return;
      }

      // 插入至內容寫作台 (視覺化 HTML / HTML 原始碼 / Markdown)
      if (state.editorMode === "wysiwyg") {
        const wy = document.getElementById("doc-wysiwyg");
        wy.focus();
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && wy.contains(sel.anchorNode)) {
          document.execCommand("insertHTML", false, htmlMarkup);
        } else {
          wy.insertAdjacentHTML("beforeend", htmlMarkup);
        }
        document.getElementById("doc-body").value = restoreCanonicalAssetUrlsInHtml(wy.innerHTML);
      } else if (state.editorMode === "markdown" && asset.kind === "image") {
        insertAtCursor(document.getElementById("doc-body"), `\n![${stem}](${asset.url})\n`);
      } else {
        insertAtCursor(document.getElementById("doc-body"), "\n" + htmlMarkup);
      }

      markDirty("content");
      renderLiveContentPreview();
    }
  };

  // 工作台全域圖片即時救援：雲端剛上傳圖片在 GitHub Pages 建置完成前（404），優先改用本機 Blob URL 或 GitHub Raw 顯示，同時保留原 ./assets/... 路徑供存檔還原
  document.addEventListener(
    "error",
    (ev) => {
      const img = ev.target;
      if (!img || img.tagName !== "IMG") return;
      const origAttr = img.getAttribute("data-canonical-src") || img.getAttribute("src") || "";
      const m = origAttr.match(/(?:^|\/)(assets\/uploads\/.+)$/i);
      if (!m) return;
      let relPath = m[1];
      try {
        relPath = decodeURIComponent(relPath);
      } catch (_) {}
      const canonical = `./${relPath}`;
      if (!img.getAttribute("data-canonical-src")) {
        img.setAttribute("data-canonical-src", canonical);
      }

      // 第一順位：本機剛上傳的 Blob URL（0 秒即時預覽）
      const previewMap = window.__STUDIO_LOCAL_PREVIEW_MAP__ || {};
      const localBlob = previewMap[relPath] || previewMap[m[1]];
      if (localBlob && img.dataset.blobFallbackTried !== "1") {
        img.dataset.blobFallbackTried = "1";
        img.src = localBlob;
        return;
      }

      // 第二順位：GitHub Raw 主分支直讀（commit 後 0 秒即可讀）
      if (img.dataset.rawFallbackTried !== "1") {
        img.dataset.rawFallbackTried = "1";
        const encodedRel = relPath
          .split("/")
          .map((seg) => encodeURIComponent(seg))
          .join("/");
        img.src = `https://raw.githubusercontent.com/deediaoyeh/personal-site/main/${encodedRel}`;
      }
    },
    true
  );

  function todayStr() {
    return new Date().toISOString().slice(0, 10);
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escapeAttr(s) {
    return escapeHtml(s).replace(/'/g, "&#39;");
  }

  document.addEventListener("DOMContentLoaded", init);
})();
