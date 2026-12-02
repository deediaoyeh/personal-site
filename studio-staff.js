/**
 * studio-staff.js — 團隊小編帳號與細分權限管理（主管理者專屬）＋ 動態權限裁剪 ＋ 小編自行改密碼
 */
(function () {
  "use strict";

  const PERM_LABELS = {
    post_create: "✍️ 新增／編輯文章",
    post_delete: "🗑️ 刪除文章",
    newsletter_draft: "📝 電子報草稿／測試信",
    newsletter_send: "🚀 正式群發／排程",
    newsletter_ads: "📣 電子報廣告管理",
    newsletter_subscribers: "👥 訂戶與開信報表",
    site_about: "🪪 編輯關於近況",
    analytics_view: "📊 站台點閱與悄悄話",
  };

  const ROLE_PRESETS = {
    writer: ["post_create"],
    content_mgr: ["post_create", "post_delete"],
    nl_draft: ["newsletter_draft", "newsletter_ads"],
    full_collab: [
      "post_create",
      "newsletter_draft",
      "newsletter_send",
      "newsletter_ads",
      "newsletter_subscribers",
    ],
    analyst: ["analytics_view", "newsletter_subscribers"],
  };

  let staffListCache = [];
  let editingUsername = "";
  let lastSavedInviteText = "";
  let currentAuthUser = window.__STUDIO_AUTH_USER__ || null;

  function hexToUint8(hex) {
    const clean = String(hex || "").trim();
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  function uint8ToHex(bytes) {
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function randomHex(byteLen) {
    const arr = new Uint8Array(byteLen || 16);
    window.crypto.getRandomValues(arr);
    return uint8ToHex(arr);
  }

  async function derivePbkdf2Hex(password, saltHex, iterations) {
    const enc = new TextEncoder();
    const baseKey = await window.crypto.subtle.importKey(
      "raw",
      enc.encode(password),
      { name: "PBKDF2" },
      false,
      ["deriveBits"]
    );
    const bits = await window.crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: hexToUint8(saltHex),
        iterations: Number(iterations) || 600000,
        hash: "SHA-256",
      },
      baseKey,
      256
    );
    return uint8ToHex(new Uint8Array(bits));
  }

  function generateStrongPassword(len) {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    const arr = new Uint8Array(len || 14);
    window.crypto.getRandomValues(arr);
    let out = "";
    for (let i = 0; i < arr.length; i++) {
      out += chars.charAt(arr[i] % chars.length);
    }
    return out;
  }

  function hasPerm(user, perm) {
    if (!user || user.role === "owner") return true;
    const perms = Array.isArray(user.permissions) ? user.permissions : [];
    return perms.includes("*") || perms.includes(perm);
  }

  function escHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatIsoShort(iso) {
    if (!iso) return "尚未登入";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function setFormMsg(text, isErr) {
    const el = document.getElementById("staff-form-msg");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("is-error", Boolean(isErr));
    el.classList.toggle("is-ok", Boolean(text && !isErr));
  }

  // =========================================================================
  // 1. 動態權限裁剪：依目前登入者角色與勾選權限顯示／隱藏工作台元件
  // =========================================================================
  function applyRolePermissions(user) {
    currentAuthUser = user || {
      role: "owner",
      username: "owner",
      displayName: "主管理者",
      permissions: ["*"],
      require2fa: true,
    };
    window.__STUDIO_AUTH_USER__ = currentAuthUser;

    const isOwner = currentAuthUser.role === "owner";
    const staffTabBtn = document.getElementById("tab-btn-staff");
    const changePwBtn = document.getElementById("editor-change-pw-btn");

    if (staffTabBtn) staffTabBtn.hidden = !isOwner;
    if (changePwBtn) changePwBtn.hidden = isOwner;

    if (isOwner) return;

    const canPost = hasPerm(currentAuthUser, "post_create");
    const canDel = hasPerm(currentAuthUser, "post_delete");
    const canNlDraft = hasPerm(currentAuthUser, "newsletter_draft");
    const canNlSend = hasPerm(currentAuthUser, "newsletter_send");
    const canNlAds = hasPerm(currentAuthUser, "newsletter_ads");
    const canNlSubs = hasPerm(currentAuthUser, "newsletter_subscribers");
    const canAbout = hasPerm(currentAuthUser, "site_about");
    const canAnalytics = hasPerm(currentAuthUser, "analytics_view");

    // 隱藏無權限分頁按鈕
    const tabRules = {
      content: canPost || canNlDraft,
      html: false,
      brand: false,
      about: canAbout,
      theme: false,
      sync: canNlDraft || canNlSend || canNlAds,
      analytics: canAnalytics || canNlSubs,
      staff: false,
    };

    let firstAllowedTab = "";
    let activeWasHidden = false;
    document.querySelectorAll(".studio-tab").forEach((btn) => {
      const t = btn.dataset.tab;
      const allowed = Boolean(tabRules[t]);
      btn.hidden = !allowed;
      if (allowed && !firstAllowedTab) firstAllowedTab = t;
      if (!allowed && btn.classList.contains("is-active")) {
        activeWasHidden = true;
      }
    });

    if (activeWasHidden && firstAllowedTab) {
      document.querySelector(`.studio-tab[data-tab="${firstAllowedTab}"]`)?.click();
    }

    // 內容寫作台精細按鈕裁剪
    const hideEl = (id, cond) => {
      const el = document.getElementById(id);
      if (el) el.hidden = Boolean(cond);
    };
    hideEl("new-essay-btn", !canPost);
    hideEl("new-note-btn", !canPost);
    hideEl("new-letter-btn", !canNlDraft);
    hideEl("auto-compile-letter-btn", !canNlDraft);
    hideEl("delete-doc-btn", !canDel);

    // 站長私人 Google Drive 按鈕對小編隱藏（改用本站媒體庫）
    document.querySelectorAll('[data-media-tab="gdrive"], #open-gdrive-btn, #btn-open-drive-picker').forEach((el) => {
      el.hidden = true;
    });

    // 電子報與同步頁精細裁剪
    if (!canNlDraft) {
      hideEl("push-newsletter-btn", true);
      hideEl("nl-pick-compile-btn", true);
      hideEl("nl-compile-unsent-btn", true);
    }
    if (!canNlSend) {
      hideEl("send-live-newsletter-btn", true);
      hideEl("schedule-newsletter-btn", true);
      hideEl("nl-pick-send-btn", true);
      const sendBox = document.getElementById("send-live-newsletter-btn")?.closest(".newsletter-actions-row, .sync-card");
      if (sendBox && !sendBox.querySelector(".editor-perm-lock-note")) {
        const note = document.createElement("p");
        note.className = "editor-perm-lock-note";
        note.textContent = "🔒 正式群發與預約排程僅開放具備「正式群發」權限之帳號；您目前可整理草稿並寄送測試信。";
        sendBox.appendChild(note);
      }
    }
    if (!canNlAds) {
      const adBox = document.getElementById("nl-ads-manager-box");
      if (adBox) adBox.hidden = true;
    }

    // 站台點閱頁：若僅有「訂戶與開信報表」而無「站台點閱與悄悄話」，遮蔽站長私密數據區
    if (!canAnalytics && canNlSubs) {
      document.querySelectorAll("#tab-analytics .analytics-box, #tab-analytics .analytics-kpi-grid").forEach((box) => {
        if (!box.querySelector("#analytics-subscribers-tbody")) {
          box.hidden = true;
        }
      });
    }
  }

  // =========================================================================
  // 2. 團隊小編管理介面（主管理者專屬）
  // =========================================================================
  function getCheckedPermissions() {
    const perms = [];
    document.querySelectorAll('input[name="staff-perm"]:checked').forEach((cb) => {
      perms.push(cb.value);
    });
    return perms;
  }

  function setCheckedPermissions(perms) {
    const set = new Set(Array.isArray(perms) ? perms : []);
    document.querySelectorAll('input[name="staff-perm"]').forEach((cb) => {
      cb.checked = set.has(cb.value);
    });
  }

  function resetStaffForm() {
    editingUsername = "";
    lastSavedInviteText = "";
    const heading = document.getElementById("staff-form-heading");
    if (heading) heading.textContent = "新增小編帳號";
    const uEl = document.getElementById("staff-username");
    if (uEl) {
      uEl.value = "";
      uEl.readOnly = false;
    }
    const nEl = document.getElementById("staff-display-name");
    if (nEl) nEl.value = "";
    const pEl = document.getElementById("staff-password");
    if (pEl) pEl.value = "";
    const pLbl = document.getElementById("staff-pw-field-label");
    if (pLbl) pLbl.textContent = "初始專屬密碼（至少 8 碼）";
    const sEl = document.getElementById("staff-status");
    if (sEl) sEl.value = "active";
    const f2El = document.getElementById("staff-require-2fa");
    if (f2El) f2El.checked = false;
    const f2Panel = document.getElementById("staff-2fa-secret-panel");
    if (f2Panel) f2Panel.hidden = true;
    const f2Code = document.getElementById("staff-2fa-secret-code");
    if (f2Code) f2Code.textContent = "儲存後自動產生";
    const f2Hint = document.getElementById("staff-2fa-uri-hint");
    if (f2Hint) f2Hint.textContent = "";
    const qrStage = document.getElementById("staff-2fa-qr-stage");
    if (qrStage) {
      qrStage.innerHTML = "";
      qrStage.hidden = true;
    }
    const noteEl = document.getElementById("staff-note");
    if (noteEl) noteEl.value = "";
    const copyInv = document.getElementById("staff-copy-invite-btn");
    if (copyInv) copyInv.hidden = true;
    setCheckedPermissions(["post_create"]);
    setFormMsg("");
  }

  function loadStaffIntoForm(item) {
    if (!item) return;
    editingUsername = item.username;
    const heading = document.getElementById("staff-form-heading");
    if (heading) heading.textContent = `編輯小編：${item.displayName} (${item.username})`;
    const uEl = document.getElementById("staff-username");
    if (uEl) {
      uEl.value = item.username;
      uEl.readOnly = true;
    }
    document.getElementById("staff-display-name").value = item.displayName || "";
    document.getElementById("staff-password").value = "";
    document.getElementById("staff-pw-field-label").textContent = "重設密碼（選填，留空則維持原密碼）";
    document.getElementById("staff-status").value = item.status === "disabled" ? "disabled" : "active";
    document.getElementById("staff-require-2fa").checked = Boolean(item.require2fa);
    document.getElementById("staff-note").value = item.note || "";
    setCheckedPermissions(item.permissions || []);

    const f2Panel = document.getElementById("staff-2fa-secret-panel");
    const f2Code = document.getElementById("staff-2fa-secret-code");
    const f2Hint = document.getElementById("staff-2fa-uri-hint");
    const qrStage = document.getElementById("staff-2fa-qr-stage");
    if (item.require2fa || item.totpSecret) {
      f2Panel.hidden = !item.require2fa;
      f2Code.textContent = item.totpSecret || "儲存後自動產生";
      f2Hint.textContent = item.totpSecret
        ? "請小編打開 Google Authenticator 直接掃描左側 QR Code（或「輸入設定金鑰」貼上 Base32 金鑰，類型選「時間型」）。"
        : "按下「儲存小編帳號與權限」後將自動配發 32 碼 TOTP 金鑰與專屬 QR Code。";
      if (qrStage) {
        if (item.totpSecret && window.SimpleQR) {
          const uri =
            item.otpauthUri ||
            `otpauth://totp/${encodeURIComponent("低調走過書齋:" + item.username)}?secret=${item.totpSecret}&issuer=${encodeURIComponent("低調走過書齋")}&digits=6&period=30`;
          qrStage.innerHTML = window.SimpleQR.toSvg(uri, { margin: 2, fg: "#1d1c19", bg: "#ffffff" });
          qrStage.hidden = false;
        } else {
          qrStage.innerHTML = "";
          qrStage.hidden = true;
        }
      }
    } else {
      f2Panel.hidden = true;
      if (qrStage) {
        qrStage.innerHTML = "";
        qrStage.hidden = true;
      }
    }
    setFormMsg("");
  }

  function renderStaffList() {
    const container = document.getElementById("staff-list-container");
    const countEl = document.getElementById("staff-count-badge");
    if (countEl) countEl.textContent = String(staffListCache.length);
    if (!container) return;

    if (!staffListCache.length) {
      container.innerHTML =
        '<p style="color:var(--ink-muted); font-size:0.86rem; padding:12px 0;">尚未建立任何小編帳號。可於左側表單新增小編並勾選授權項目。</p>';
      return;
    }

    container.innerHTML = staffListCache
      .map((item) => {
        const isDis = item.status === "disabled";
        const authBadge = item.require2fa
          ? '<span class="staff-badge is-2fa">🔐 方案 B (2FA)</span>'
          : '<span class="staff-badge is-pw">🔑 方案 A (帳密)</span>';
        const statusBadge = isDis
          ? '<span class="staff-badge is-disabled">已停用</span>'
          : '<span class="staff-badge is-active">啟用中</span>';
        const permTags = (item.permissions || []).length
          ? item.permissions.map((p) => `<span class="staff-perm-pill">${escHtml(PERM_LABELS[p] || p)}</span>`).join("")
          : '<span class="staff-perm-pill is-empty">尚未勾選任何權限</span>';

        return `
          <div class="staff-item-card ${isDis ? "is-disabled-card" : ""}" data-staff-user="${escHtml(item.username)}">
            <div class="staff-item-head">
              <div>
                <strong class="staff-item-name">${escHtml(item.displayName)}</strong>
                <span class="mono-label staff-item-username">${escHtml(item.username)}</span>
              </div>
              <div class="staff-item-badges">${statusBadge}${authBadge}</div>
            </div>
            <div class="staff-item-perms">${permTags}</div>
            ${item.note ? `<div class="staff-item-note">備註：${escHtml(item.note)}</div>` : ""}
            <div class="staff-item-foot">
              <span class="staff-item-meta">最後登入：${escHtml(formatIsoShort(item.lastLoginAt))}</span>
              <div class="staff-item-actions">
                <button type="button" class="tool-btn staff-edit-btn" data-user="${escHtml(item.username)}">編輯權限</button>
                <button type="button" class="tool-btn staff-del-btn" data-user="${escHtml(item.username)}" style="color:#a43b2c;">移除</button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    container.querySelectorAll(".staff-edit-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const found = staffListCache.find((x) => x.username === btn.dataset.user);
        if (found) loadStaffIntoForm(found);
      });
    });

    container.querySelectorAll(".staff-del-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const u = btn.dataset.user;
        if (!confirm(`確定要永久移除小編「${u}」？移除後該帳號將立即無法登入。`)) return;
        try {
          const res = await fetch("/api/studio/staff/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: u }),
          });
          const data = await res.json();
          if (!data.ok) throw new Error(data.message || "移除失敗");
          staffListCache = data.staff || [];
          renderStaffList();
          if (editingUsername === u) resetStaffForm();
          setFormMsg(`✓ ${data.message}`, false);
          loadAuditLogs();
        } catch (err) {
          setFormMsg(err.message || "移除失敗", true);
        }
      });
    });
  }

  async function loadStaffList() {
    if (currentAuthUser && currentAuthUser.role !== "owner") return;
    const container = document.getElementById("staff-list-container");
    if (container) container.innerHTML = '<p style="color:var(--ink-muted); font-size:0.86rem;">正在同步雲端小編名單⋯</p>';
    try {
      const res = await fetch("/api/studio/staff");
      const data = await res.json();
      if (!data.ok) throw new Error(data.message || "無法讀取小編名單");
      staffListCache = data.staff || [];
      renderStaffList();
    } catch (err) {
      if (container) {
        container.innerHTML = `<p style="color:#a43b2c; font-size:0.85rem;">讀取失敗：${escHtml(err.message)}（若剛更新程式，請先完成 Apps Script 雲端部署）</p>`;
      }
    }
  }

  async function loadAuditLogs() {
    if (currentAuthUser && currentAuthUser.role !== "owner") return;
    const box = document.getElementById("staff-audit-container");
    if (!box) return;
    try {
      const res = await fetch("/api/studio/audit");
      const data = await res.json();
      if (!data.ok) throw new Error(data.message || "讀取紀錄失敗");
      const logs = data.logs || [];
      if (!logs.length) {
        box.innerHTML = '<p style="color:var(--ink-muted); font-size:0.84rem;">尚無團隊操作紀錄</p>';
        return;
      }
      box.innerHTML = logs
        .map(
          (l) => `
        <div class="staff-audit-row">
          <span class="mono-label staff-audit-time">${escHtml(formatIsoShort(l.time))}</span>
          <span class="staff-audit-actor">${escHtml(l.username)}</span>
          <span class="staff-audit-action">${escHtml(l.action)}</span>
          <span class="staff-audit-detail">${escHtml(l.detail)}</span>
        </div>
      `
        )
        .join("");
    } catch (err) {
      box.innerHTML = `<p style="color:var(--ink-muted); font-size:0.84rem;">暫無法載入紀錄：${escHtml(err.message)}</p>`;
    }
  }

  function buildInviteSummary(saved, plainPassword) {
    const siteUrl =
      (window.SITE_CONFIG && window.SITE_CONFIG.brand && window.SITE_CONFIG.brand.siteUrl) ||
      "https://deediaoyeh.github.io/personal-site";
    const studioUrl = siteUrl.replace(/\/+$/, "") + "/studio.html";
    const permNames = (saved.permissions || []).map((p) => PERM_LABELS[p] || p).join("、") || "（未勾選）";
    const lines = [
      "【書齋雲端工作台 · 小編登入資訊】",
      `工作台網址：${studioUrl}`,
      "登入頁籤：請點選「✍️ 小編團隊登入」",
      `小編帳號：${saved.username}`,
      plainPassword ? `專屬密碼：${plainPassword}` : "專屬密碼：（維持原密碼）",
      saved.require2fa
        ? `安全驗證：方案 B（已開啟 2FA，請在 Google Authenticator 新增設定金鑰：${saved.totpSecret || ""}）`
        : "安全驗證：方案 A（帳號＋密碼即可登入，登入後可於右上角自行更改密碼）",
      `已開放權限：${permNames}`,
    ];
    return lines.join("\n");
  }

  function bindStaffEvents() {
    document.getElementById("staff-refresh-btn")?.addEventListener("click", () => {
      loadStaffList();
      loadAuditLogs();
    });
    document.getElementById("staff-audit-refresh-btn")?.addEventListener("click", loadAuditLogs);
    document.getElementById("staff-new-btn")?.addEventListener("click", () => {
      resetStaffForm();
      document.getElementById("staff-username")?.focus();
    });
    document.getElementById("staff-form-reset-btn")?.addEventListener("click", resetStaffForm);

    document.getElementById("staff-gen-pw-btn")?.addEventListener("click", () => {
      const pEl = document.getElementById("staff-password");
      if (pEl) pEl.value = generateStrongPassword(14);
    });

    document.getElementById("staff-require-2fa")?.addEventListener("change", (e) => {
      const panel = document.getElementById("staff-2fa-secret-panel");
      if (panel) panel.hidden = !e.target.checked;
    });

    document.getElementById("staff-copy-2fa-btn")?.addEventListener("click", async () => {
      const code = document.getElementById("staff-2fa-secret-code")?.textContent?.trim() || "";
      if (!code || code.includes("儲存後")) return;
      try {
        await navigator.clipboard.writeText(code);
        setFormMsg("✓ 已複製 TOTP 設定金鑰，請交給小編匯入 Google Authenticator。", false);
      } catch (_) {}
    });

    document.getElementById("staff-reset-2fa-btn")?.addEventListener("click", async () => {
      if (!editingUsername) return;
      if (!confirm("確定要為此小編重新產生 2FA 金鑰？舊的 Google Authenticator 驗證碼將立即失效。")) return;
      await submitStaffForm(true);
    });

    document.querySelectorAll(".staff-preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.preset;
        if (ROLE_PRESETS[key]) {
          setCheckedPermissions(ROLE_PRESETS[key]);
        }
      });
    });

    document.getElementById("staff-copy-invite-btn")?.addEventListener("click", async () => {
      if (!lastSavedInviteText) return;
      try {
        await navigator.clipboard.writeText(lastSavedInviteText);
        setFormMsg("✓ 已複製完整小編登入資訊（可直接貼到 LINE 或 Email 交付給小編）！", false);
      } catch (_) {}
    });

    document.getElementById("staff-editor-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      await submitStaffForm(false);
    });

    // 小編自行修改密碼彈窗
    const pwModal = document.getElementById("editor-pw-modal");
    document.getElementById("editor-change-pw-btn")?.addEventListener("click", () => {
      if (pwModal) pwModal.hidden = false;
      document.getElementById("editor-pw-msg").textContent = "";
      document.getElementById("editor-cur-pw").value = "";
      document.getElementById("editor-new-pw").value = "";
      document.getElementById("editor-new-pw2").value = "";
    });
    document.getElementById("close-editor-pw-modal-btn")?.addEventListener("click", () => {
      if (pwModal) pwModal.hidden = true;
    });

    document.getElementById("editor-pw-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msgEl = document.getElementById("editor-pw-msg");
      const btn = document.getElementById("editor-pw-submit-btn");
      const curPw = document.getElementById("editor-cur-pw").value;
      const newPw = document.getElementById("editor-new-pw").value;
      const newPw2 = document.getElementById("editor-new-pw2").value;
      if (newPw.length < 8) {
        msgEl.textContent = "新密碼至少需要 8 個字元。";
        msgEl.className = "staff-form-msg is-error";
        return;
      }
      if (newPw !== newPw2) {
        msgEl.textContent = "兩次輸入的新密碼不一致。";
        msgEl.className = "staff-form-msg is-error";
        return;
      }
      btn.disabled = true;
      btn.textContent = "正在加密更新密碼⋯";
      try {
        const scriptUrl =
          window.SITE_CONFIG && window.SITE_CONFIG.newsletter && window.SITE_CONFIG.newsletter.googleScriptUrl;
        const saltResp = await fetch(scriptUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ action: "studio_auth_salt", username: currentAuthUser?.username || "" }),
        });
        const saltInfo = await saltResp.json();
        const currentDkHex = await derivePbkdf2Hex(curPw, saltInfo.saltHex, saltInfo.iterations || 600000);
        const newSaltHex = randomHex(16);
        const newDkHex = await derivePbkdf2Hex(newPw, newSaltHex, 600000);

        const res = await fetch("/api/studio/me/password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ currentDkHex, newSaltHex, newDkHex }),
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.message || "更新密碼失敗");
        msgEl.textContent = `✓ ${data.message}`;
        msgEl.className = "staff-form-msg is-ok";
        document.getElementById("editor-cur-pw").value = "";
        document.getElementById("editor-new-pw").value = "";
        document.getElementById("editor-new-pw2").value = "";
      } catch (err) {
        msgEl.textContent = err.message || "更新密碼失敗";
        msgEl.className = "staff-form-msg is-error";
      } finally {
        btn.disabled = false;
        btn.textContent = "確認更新密碼";
      }
    });
  }

  async function submitStaffForm(resetTotp) {
    const btn = document.getElementById("staff-save-btn");
    const username = document.getElementById("staff-username").value.trim().toLowerCase();
    const displayName = document.getElementById("staff-display-name").value.trim();
    const plainPw = document.getElementById("staff-password").value;
    const status = document.getElementById("staff-status").value;
    const require2fa = document.getElementById("staff-require-2fa").checked;
    const note = document.getElementById("staff-note").value.trim();
    const permissions = getCheckedPermissions();

    if (!username || username.length < 2) {
      setFormMsg("請輸入有效的小編帳號或 Email（至少 2 碼）。", true);
      return;
    }
    if (!editingUsername && plainPw.length < 8) {
      setFormMsg("新增小編時，專屬密碼至少需要 8 個字元（可按「🎲 產生密碼」自動建立）。", true);
      return;
    }
    if (editingUsername && plainPw && plainPw.length < 8) {
      setFormMsg("若要重設密碼，新密碼至少需要 8 個字元。", true);
      return;
    }

    btn.disabled = true;
    btn.textContent = plainPw ? "正在進行 PBKDF2 安全加密⋯" : "正在寫入雲端權限⋯";
    setFormMsg("");

    try {
      let saltHex = "";
      let dkHex = "";
      if (plainPw) {
        saltHex = randomHex(16);
        dkHex = await derivePbkdf2Hex(plainPw, saltHex, 600000);
      }

      const res = await fetch("/api/studio/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          displayName: displayName || username,
          status,
          require2fa,
          resetTotp: Boolean(resetTotp),
          permissions,
          note,
          saltHex,
          dkHex,
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.message || "儲存小編失敗");

      staffListCache = data.staff || [];
      renderStaffList();
      if (data.saved) {
        loadStaffIntoForm(data.saved);
        lastSavedInviteText = buildInviteSummary(data.saved, plainPw);
        const copyInv = document.getElementById("staff-copy-invite-btn");
        if (copyInv) copyInv.hidden = false;
      }
      setFormMsg(`✓ ${data.message}（可點擊右側「📋 複製小編登入資訊」交付給小編）`, false);
      loadAuditLogs();
    } catch (err) {
      setFormMsg(err.message || "儲存失敗", true);
    } finally {
      btn.disabled = false;
      btn.textContent = "💾 儲存小編帳號與權限";
    }
  }

  window.__STUDIO_APPLY_PERMISSIONS__ = applyRolePermissions;
  window.__STUDIO_LOAD_STAFF__ = () => {
    loadStaffList();
    loadAuditLogs();
  };

  document.addEventListener("DOMContentLoaded", () => {
    bindStaffEvents();
    resetStaffForm();
    if (window.__STUDIO_AUTH_USER__) {
      applyRolePermissions(window.__STUDIO_AUTH_USER__);
    }
  });
})();
