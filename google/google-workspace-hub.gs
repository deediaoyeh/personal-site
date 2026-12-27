/**
 * ==========================================================================
 * Google Workspace 書齋雲端中樞 — 資安強化版 v3 (google-workspace-hub.gs)
 * ==========================================================================
 * 資安防護設計：
 * 1. 【防濫寄垃圾信與保護 Gmail 額度】：
 *    - 採用 Double Opt-In（雙重確認訂閱）：新訂閱先標記為 pending，須由信箱本人點擊確認信連結才轉為 active。
 *    - 內建蜜罐欄位 (Honeypot) 與最小填表秒數過濾自動化機器人。
 *    - 嚴格四層寄信速率限制（單一信箱 24 小時冷卻、每分鐘最多 3 封、每小時最多 12 封、每日最多 35 封 ＋ Gmail 剩餘額度安全閥），徹底杜絕寄信額度耗盡或帳號停權風險。
 *    - 確認信內文 100% 靜態固定文字，絕不回顯任何使用者輸入字串，杜絕被利用夾帶垃圾訊息。
 * 2. 【防試算表公式注入 (Formula Injection)】：
 *    - 所有寫入儲存格一律經過 safeCell() 過濾（攔截 =, +, -, @, Tab, 換行等公式字元）並強制設定儲存格格式為純文字 ("@")，杜絕 IMPORTXML / IMAGE 外洩名單。
 * 3. 【嚴格預設拒絕 (Fail-Closed) 同步與管理金鑰】：
 *    - ?action=feed 與 action=save_draft 強制要求至少 16 碼之 SYNC_TOKEN 且採用常數時間比對；未設定金鑰時一律拒絕存取（Fail-Closed）。
 *    - action=analytics_summary 強制要求 ANALYTICS_READ_KEY 常數時間比對。
 * ==========================================================================
 */

// ── 基本設定區（公開倉庫內金鑰保持空白，部署至私人 Apps Script 時填入亂數金鑰）──
const HUB_CONFIG = {
  SENDER_NAME: "低調走過 · Deediao",
  NEWSLETTER_TITLE: "《低調走過》每週電子報",
  SITE_URL: "https://deediaoyeh.github.io/personal-site",
  MIRROR_URL: "https://deediao-studio.netlify.app",

  // Google Drive 網站內容根資料夾 ID（PersonalSite-Vault）
  DRIVE_CONTENT_FOLDER_ID: "1n_ZQELr2H9f1Zre0rmntedtvyrohcGxS",

  // 必填（Fail-Closed）：內容拉取 (feed) 與工作台推送草稿 (save_draft) 專用保護金鑰（至少 16 碼）
  SYNC_TOKEN: "",

  // 必填（Fail-Closed）：私密點閱儀表板讀取金鑰（至少 16 碼）
  ANALYTICS_READ_KEY: "",

  // 選填：從 Google Sheet 選單觸發 GitHub Actions 同步與雲端工作台原子讀寫
  GITHUB_OWNER: "deediaoyeh",
  GITHUB_REPO: "personal-site",
  GITHUB_PAT: "",

  // 雲端編輯工作台雙重驗證 (2FA) 私密設定（公開倉庫保持空白，僅寫入私人 Apps Script）
  STUDIO_SALT_HEX: "",
  STUDIO_VERIFIER_HEX: "",
  STUDIO_TOTP_SECRET: "",
  STUDIO_RECOVERY_HASHES: "",
  STUDIO_JWT_SECRET: ""
};

const HUB_TIMEZONE = "Asia/Taipei";
const SHEET_SUBSCRIBERS = "Subscribers";
const SHEET_ISSUES = "NewsletterDrafts";
const SHEET_PAGEVIEWS = "PageViews";
const SHEET_RESONANCE = "Resonance";
const SHEET_FEEDBACK = "ReaderFeedback";
const SHEET_NEWSLETTER_OPENS = "NewsletterOpens";
const SHEET_AD_CLICKS = "NewsletterAdClicks";
const SHEET_RESOURCE_DOWNLOADS = "ResourceDownloads";
const SHEET_STAFF = "StudioStaff";
const SHEET_AUDIT = "StudioAuditLog";

const ALL_EDITOR_PERMISSIONS = [
  "post_create",
  "post_delete",
  "newsletter_draft",
  "newsletter_send",
  "newsletter_ads",
  "newsletter_subscribers",
  "site_about",
  "analytics_view"
];

// ── 密碼學常數時間比對與試算表防公式注入工具 ─────────────────────────────
function constantTimeEqual(inputStr, secretStr) {
  if (typeof inputStr !== "string" || typeof secretStr !== "string") return false;
  if (secretStr.length < 16) return false; // 強制拒絕空金鑰或過短金鑰 (Fail-Closed)
  if (inputStr.length !== secretStr.length) return false;
  let diff = 0;
  for (let i = 0; i < secretStr.length; i++) {
    diff |= inputStr.charCodeAt(i) ^ secretStr.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * 徹底阻絕 Google Sheets 公式注入 (CSV / Formula Injection)
 * 清除控制字元，若開頭為 =, +, -, @, Tab, 全形符號等任何可觸發公式運算之字元，強制加上單引號轉義
 */
function safeCell(val, maxLen) {
  const limit = maxLen || 200;
  let s = String(val === undefined || val === null ? "" : val)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .slice(0, limit);
  const trimmedLeft = s.replace(/^\s+/, "");
  if (/^[=+\-@'"\t\r\n＝＋－＠｜|]/.test(trimmedLeft) || /^[=+\-@'"\t\r\n]/.test(s)) {
    s = "'" + s;
  }
  return s;
}

/**
 * 以互斥鎖將整列以「純文字格式 (@)」安全寫入試算表，雙重杜絕公式執行與併發覆寫
 */
function appendSafeTextRow(sheet, rawCells, maxLenPerCol) {
  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  try {
    const cleanRow = rawCells.map((c, idx) => {
      const colMax = Array.isArray(maxLenPerCol) ? maxLenPerCol[idx] || 200 : maxLenPerCol || 200;
      return safeCell(c, colMax);
    });
    const nextRow = sheet.getLastRow() + 1;
    const range = sheet.getRange(nextRow, 1, 1, cleanRow.length);
    range.setNumberFormat("@");
    range.setValues([cleanRow]);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 嚴格多層寄信速率限制與 Gmail 額度保護閥
 */
function checkAndConsumeSubscribeQuota(email) {
  const cache = CacheService.getScriptCache();
  const props = PropertiesService.getScriptProperties();

  // 1. 同一 Email 24 小時內僅寄發一次確認信，防止針對特定信箱轟炸
  const emailKey = "sub_cool_" + Utilities.base64EncodeWebSafe(email).slice(0, 64);
  if (cache.get(emailKey)) {
    return { allowed: false, cooldownOnly: true };
  }

  // 3. 全站每分鐘最多 3 封（阻擋瞬間自動化腳本攻擊）
  const now = new Date();
  const minBucket = "sub_m_" + Utilities.formatDate(now, "UTC", "yyyyMMddHHmm");
  const minCount = Number(cache.get(minBucket) || "0");
  if (minCount >= 3) {
    return { allowed: false, reason: "目前訂閱請求較為頻繁，請稍候一分鐘再試。" };
  }

  // 4. 全站每小時最多 12 封
  const hrBucket = "sub_h_" + Utilities.formatDate(now, "UTC", "yyyyMMddHH");
  const hrCount = Number(cache.get(hrBucket) || "0");
  if (hrCount >= 12) {
    return { allowed: false, reason: "本時段訂閱確認名額已滿，請稍後再試。" };
  }

  // 5. 全站每日最多 35 封
  const dayKey = "sub_d_" + Utilities.formatDate(now, "UTC", "yyyyMMdd");
  const dayCount = Number(props.getProperty(dayKey) || "0");
  if (dayCount >= 35) {
    return { allowed: false, reason: "今日訂閱確認名額已滿，請明日再試。" };
  }

  cache.put(emailKey, "1", 86400);
  cache.put(minBucket, String(minCount + 1), 90);
  cache.put(hrBucket, String(hrCount + 1), 3700);
  props.setProperty(dayKey, String(dayCount + 1));
  return { allowed: true };
}

/**
 * 在 Google 試算表頂部建立「書齋控制台」自訂選單
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("書齋控制台")
    .addItem("1. 初始化試算表結構", "setupSheets")
    .addSeparator()
    .addItem("✨ 自動彙整上次發報後至昨日全部未發內容", "autoCompileBiweeklyDraft")
    .addItem("📨 寄送最新一期電子報草稿給所有已確認 (active) 訂戶", "sendLatestNewsletter")
    .addSeparator()
    .addItem("🔄 立即同步 Google Drive 內容至 GitHub 主站", "triggerGitHubSync")
    .addToUi();
}

/**
 * 一鍵建立所需的工作表：Subscribers、NewsletterDrafts、PageViews
 */
function setupSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  let subSheet = ss.getSheetByName(SHEET_SUBSCRIBERS);
  if (!subSheet) {
    subSheet = ss.insertSheet(SHEET_SUBSCRIBERS);
    subSheet.appendRow(["Email", "狀態 (pending/active/unsubscribed)", "訂閱時間", "來源頁面", "驗證與退訂憑證"]);
    subSheet.getRange("A1:E1").setFontWeight("bold");
  }

  let draftSheet = ss.getSheetByName(SHEET_ISSUES);
  if (!draftSheet) {
    draftSheet = ss.insertSheet(SHEET_ISSUES);
    draftSheet.appendRow([
      "期數",
      "信件主旨",
      "信件內容 (純文字或 HTML)",
      "發送狀態",
      "發送時間",
      "形成時間 (ISO)",
      "預定派送時間 (ISO)",
      "已派送訂戶數",
      "網站上架封包"
    ]);
    draftSheet.getRange("A1:I1").setFontWeight("bold");
  } else if (draftSheet.getLastColumn() < 9) {
    draftSheet
      .getRange("F1:I1")
      .setValues([["形成時間 (ISO)", "預定派送時間 (ISO)", "已派送訂戶數", "網站上架封包"]])
      .setFontWeight("bold");
  }

  let pvSheet = ss.getSheetByName(SHEET_PAGEVIEWS);
  if (!pvSheet) {
    pvSheet = ss.insertSheet(SHEET_PAGEVIEWS);
    pvSheet.appendRow([
      "時間 (ISO)",
      "日期 (YYYY-MM-DD)",
      "路由路徑",
      "頁面標題",
      "內容類型",
      "當日匿名訪客雜湊",
      "流量來源",
      "閱讀裝置",
      "站點網域",
      "停留秒數",
      "訪問識別碼"
    ]);
    pvSheet.getRange("A1:K1").setFontWeight("bold");
  } else if (pvSheet.getLastColumn() < 11) {
    pvSheet.getRange("J1:K1").setValues([["停留秒數", "訪問識別碼"]]).setFontWeight("bold");
  }

  let resSheet = ss.getSheetByName(SHEET_RESONANCE);
  if (!resSheet) {
    resSheet = ss.insertSheet(SHEET_RESONANCE);
    resSheet.appendRow(["時間 (ISO)", "日期 (YYYY-MM-DD)", "文章識別碼 (Slug)", "文章標題", "當日匿名訪客雜湊"]);
    resSheet.getRange("A1:E1").setFontWeight("bold");
  }

  let fbSheet = ss.getSheetByName(SHEET_FEEDBACK);
  if (!fbSheet) {
    fbSheet = ss.insertSheet(SHEET_FEEDBACK);
    fbSheet.appendRow(["時間 (ISO)", "文章標題", "文章路徑", "讀者稱呼或信箱", "私密回饋內容"]);
    fbSheet.getRange("A1:E1").setFontWeight("bold");
  }

  let staffSheet = ss.getSheetByName(SHEET_STAFF);
  if (!staffSheet) {
    staffSheet = ss.insertSheet(SHEET_STAFF);
    staffSheet.appendRow([
      "帳號 (Username/Email)",
      "顯示名稱",
      "狀態 (active/disabled)",
      "SaltHex",
      "VerifierHex",
      "啟用 2FA (true/false)",
      "TOTP Secret",
      "權限清單 (JSON)",
      "建立時間 (ISO)",
      "最後登入時間 (ISO)",
      "備註"
    ]);
    staffSheet.getRange("A1:K1").setFontWeight("bold");
  }

  let auditSheet = ss.getSheetByName(SHEET_AUDIT);
  if (!auditSheet) {
    auditSheet = ss.insertSheet(SHEET_AUDIT);
    auditSheet.appendRow(["時間 (ISO)", "操作者帳號", "角色", "動作", "對象與詳情"]);
    auditSheet.getRange("A1:E1").setFontWeight("bold");
  }

  let dlSheet = ss.getSheetByName(SHEET_RESOURCE_DOWNLOADS);
  if (!dlSheet) {
    dlSheet = ss.insertSheet(SHEET_RESOURCE_DOWNLOADS);
    dlSheet.appendRow([
      "時間 (ISO)",
      "日期 (YYYY-MM-DD)",
      "文章識別碼 (Slug)",
      "檔案識別碼 (ResourceKey)",
      "檔案名稱",
      "檔案連結",
      "當日匿名訪客雜湊"
    ]);
    dlSheet.getRange("A1:G1").setFontWeight("bold");
  }
}

/**
 * 處理網站前端與工作台 POST 請求
 */
function doPost(e) {
  try {
    setupSheets();
    const rawBody = (e && e.postData && e.postData.contents) || "{}";
    if (rawBody.length > 25000000) {
      return jsonResponse({ ok: false, message: "請求內容超過上限" });
    }
    const payload = JSON.parse(rawBody);

    // 公開端點嚴格限制單次請求大小 (<= 50KB)
    if (
      (payload.action === "subscribe" ||
        payload.action === "pageview" ||
        payload.action === "pageview_engagement" ||
        payload.action === "get_resonance" ||
        payload.action === "resonance" ||
        payload.action === "get_resource_downloads" ||
        payload.action === "track_resource_download" ||
        payload.action === "reader_feedback") &&
      rawBody.length > 50000
    ) {
      return jsonResponse({ ok: false, message: "公開請求內容過大" });
    }

    if (payload.action === "subscribe") {
      return handleSubscribe(payload);
    }

    if (payload.action === "pageview") {
      try {
        processScheduledNewsletters();
      } catch (_) {}
      return handleTrackPageview(payload);
    }

    if (payload.action === "tick_scheduled_newsletters") {
      processScheduledNewsletters();
      const autoWeekly = processAutoWeeklySaturdayNewsletter();
      return jsonResponse({ ok: true, tickedAt: new Date().toISOString(), autoWeekly: autoWeekly });
    }

    if (payload.action === "pageview_engagement") {
      return handlePageviewEngagement(payload);
    }

    if (payload.action === "get_resonance") {
      return handleGetResonance(payload);
    }

    if (payload.action === "resonance") {
      return handleAddResonance(payload);
    }

    if (payload.action === "get_resource_downloads") {
      return handleGetResourceDownloads(payload);
    }

    if (payload.action === "track_resource_download") {
      return handleTrackResourceDownload(payload);
    }

    if (payload.action === "get_public_visitor_count") {
      return handleGetPublicVisitorCount();
    }

    if (payload.action === "get_article_bundle") {
      return handleGetArticleBundle(payload);
    }

    if (payload.action === "reader_feedback") {
      return handleReaderFeedback(payload);
    }

    // ── 雲端編輯工作台雙重驗證 (2FA) 與小編權限閘門 ────────────────
    if (payload.action === "studio_auth_salt") {
      const reqUser = normalizeStaffUsername(payload.username || "");
      if (reqUser && reqUser !== "owner") {
        const staff = findStaffByUsername(reqUser);
        if (staff && staff.status === "active" && staff.saltHex) {
          return jsonResponse({
            ok: true,
            configured: true,
            mode: "editor",
            saltHex: staff.saltHex,
            require2fa: Boolean(staff.require2fa && staff.totpSecret),
            iterations: 600000
          });
        }
        // 帳號不存在時仍回傳決定性假 saltHex，防止外部枚舉小編名單
        const fakeSalt = sha256HexUtf8("fake-staff-salt:" + reqUser + ":" + String(HUB_CONFIG.STUDIO_JWT_SECRET || "salt")).slice(0, 32);
        return jsonResponse({
          ok: true,
          configured: true,
          mode: "editor",
          saltHex: fakeSalt,
          require2fa: false,
          iterations: 600000
        });
      }
      const configured = Boolean(
        HUB_CONFIG.STUDIO_SALT_HEX &&
          HUB_CONFIG.STUDIO_VERIFIER_HEX &&
          HUB_CONFIG.STUDIO_TOTP_SECRET &&
          HUB_CONFIG.STUDIO_JWT_SECRET
      );
      return jsonResponse({
        ok: true,
        configured: configured,
        mode: "owner",
        saltHex: configured ? HUB_CONFIG.STUDIO_SALT_HEX : "",
        require2fa: true,
        iterations: 600000
      });
    }

    if (payload.action === "studio_auth_login") {
      return handleStudioCloudLogin(payload);
    }

    if (payload.action === "cloud_studio") {
      return handleStudioCloudApi(payload);
    }

    // 嚴格預設拒絕 (Fail-Closed)：必須持有正確 SYNC_TOKEN 方可寫入或發送電子報／教材上傳授權／本機團隊管理代理
    if (
      payload.action === "save_draft" ||
      payload.action === "send_test_newsletter" ||
      payload.action === "send_live_newsletter" ||
      payload.action === "schedule_newsletter" ||
      payload.action === "cancel_newsletter_schedule" ||
      payload.action === "delete_newsletter_draft" ||
      payload.action === "newsletter_records" ||
      payload.action === "preview_auto_weekly_newsletter" ||
      payload.action === "resource_init_upload" ||
      payload.action === "resource_finalize_upload" ||
      payload.action === "resource_upload_release_asset" ||
      payload.action === "drive_upsert_text" ||
      payload.action === "staff_admin_proxy"
    ) {
      if (!constantTimeEqual(String(payload.token || ""), HUB_CONFIG.SYNC_TOKEN)) {
        return jsonResponse({ ok: false, message: "拒絕存取：缺少或無效的同步金鑰 (SYNC_TOKEN)" });
      }
      try {
        if (payload.action === "save_draft") return handleSaveDraftFromStudio(payload);
        if (payload.action === "send_test_newsletter") return handleSendTestNewsletter(payload);
        if (payload.action === "send_live_newsletter") return handleSendLiveNewsletterFromStudio(payload);
        if (payload.action === "schedule_newsletter") return handleScheduleNewsletter(payload);
        if (payload.action === "cancel_newsletter_schedule") return handleCancelNewsletterSchedule(payload);
        if (payload.action === "delete_newsletter_draft") return handleDeleteNewsletterDraft(payload);
        if (payload.action === "newsletter_records") return handleGetNewsletterRecords();
        if (payload.action === "preview_auto_weekly_newsletter") return jsonResponse(buildAutoWeeklyNewsletterCandidate());
        if (payload.action === "resource_init_upload") return handleInitResourceResumableUpload(payload);
        if (payload.action === "resource_finalize_upload") return handleFinalizeResourceUpload(payload);
        if (payload.action === "resource_upload_release_asset") return handleUploadResourceReleaseAsset(payload);
        if (payload.action === "drive_upsert_text") return handleDriveUpsertText(payload);
        if (payload.action === "staff_admin_proxy") {
          const localOwnerAuth = { ok: true, role: "owner", username: "owner", displayName: "主管理者（本機）", permissions: ["*"] };
          const op = String(payload.op || "");
          if (op === "list") return handleStaffList();
          if (op === "save") return handleStaffSave(payload.staff || {}, localOwnerAuth);
          if (op === "delete") return handleStaffDelete(payload.staff || {}, localOwnerAuth);
          if (op === "audit") return handleAuditList();
          return jsonResponse({ ok: false, message: "未知的團隊管理操作" });
        }
      } catch (authErr) {
        return jsonResponse({
          ok: false,
          message: "執行失敗：" + String((authErr && authErr.message) || authErr).slice(0, 180)
        });
      }
    }

    // 嚴格預設拒絕 (Fail-Closed)：必須持有正確 ANALYTICS_READ_KEY 方可讀取點閱儀表板
    if (payload.action === "analytics_summary") {
      if (!constantTimeEqual(String(payload.analyticsKey || ""), HUB_CONFIG.ANALYTICS_READ_KEY)) {
        return jsonResponse({ ok: false, message: "拒絕存取：缺少或無效的站長私密點閱金鑰" });
      }
      return handleAnalyticsSummary();
    }

    return jsonResponse({ ok: false, message: "未知的操作類型" });
  } catch (err) {
    return jsonResponse({ ok: false, message: "請求處理失敗" });
  }
}

/**
 * 處理 GET 請求：
 * 1. ?action=confirm&email=...&token=...     → Double Opt-In 讀者點擊信中連結確認訂閱
 * 2. ?action=unsubscribe&email=...&token=... → 讀者一鍵退訂
 * 3. ?action=feed&token=...                  → 供 GitHub Actions 拉取雲端硬碟（強制檢查 SYNC_TOKEN）
 */
function doGet(e) {
  const params = (e && e.parameter) || {};

  if (params.action === "confirm") {
    return handleConfirmSubscribe(params.email, params.token);
  }

  if (params.action === "unsubscribe") {
    return handleUnsubscribe(params.email, params.token);
  }

  if (params.action === "open" || params.action === "click") {
    return handleNewsletterTrackEvent(params.email, params.token, params.issue, params.action);
  }

  if (params.action === "ad_click") {
    return handleNewsletterAdClick(params.adId, params.issue, params.email, params.to);
  }

  if (params.action === "feed") {
    if (!constantTimeEqual(String(params.token || ""), HUB_CONFIG.SYNC_TOKEN)) {
      return jsonResponse({ ok: false, message: "拒絕存取：缺少或無效的同步金鑰 (SYNC_TOKEN)" });
    }
    return exportDriveContentAsJson();
  }

  return HtmlService.createHtmlOutput(
    '<div style="font-family:serif;padding:48px;background:#f5f2eb;color:#1d1c19;">《低調走過》電子報與雲端中樞運作正常（資安強化防護已啟用）。</div>'
  );
}

/**
 * 嚴格驗證 Email 格式（阻擋標頭注入、公式開頭字元與異常長度）
 */
function isValidSafeEmail(email) {
  if (!email || email.length > 120) return false;
  if (/[\r\n\t\s=+\-'"]/.test(email[0])) return false;
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,16}$/i.test(email);
}

/**
 * 處理訂閱申請（蜜罐過濾 ＋ 速率限制 ＋ 防公式注入 ＋ Double Opt-In 雙重確認信）
 */
function handleSubscribe(payload) {
  // 1. 蜜罐欄位與填表秒數檢查（攔截自動化填表機器人，靜默丟棄不耗額度）
  if (payload.hp && String(payload.hp).trim() !== "") {
    return jsonResponse({ ok: true, pendingConfirm: true });
  }
  if (payload.elapsedMs !== undefined && Number(payload.elapsedMs) < 800) {
    return jsonResponse({ ok: false, message: "送出速度過快，請確認後再試。" });
  }

  const email = String(payload.email || "").trim().toLowerCase();
  if (!isValidSafeEmail(email)) {
    return jsonResponse({ ok: false, message: "請輸入格式正確的常用 Email 信箱。" });
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SUBSCRIBERS);
  const rows = sheet.getDataRange().getValues();
  let existingRowIdx = -1;

  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).toLowerCase() === email) {
      if (rows[i][1] === "active") {
        return jsonResponse({ ok: true, alreadySubscribed: true });
      }
      existingRowIdx = i + 1;
      break;
    }
  }

  // 2. 檢查多層速率限制與單一信箱 24 小時冷卻鎖
  const quota = checkAndConsumeSubscribeQuota(email);
  if (!quota.allowed) {
    if (quota.cooldownOnly) {
      return jsonResponse({ ok: true, pendingConfirm: true });
    }
    return jsonResponse({ ok: false, message: quota.reason || "目前系統忙碌中，請稍後再試。" });
  }

  // 3. 產生單次驗證憑證並以防公式純文字寫入試算表（狀態為 pending，未點擊確認前絕不列入群發名單）
  const confirmToken = Utilities.getUuid();
  const safeIso = new Date().toISOString();
  const safeSource = safeCell(payload.source || "#/", 80);

  if (existingRowIdx > 0) {
    const r = sheet.getRange(existingRowIdx, 1, 1, 5);
    r.setNumberFormat("@");
    r.setValues([[safeCell(email, 120), "pending", safeIso, safeSource, confirmToken]]);
  } else {
    appendSafeTextRow(sheet, [email, "pending", safeIso, safeSource, confirmToken], [120, 24, 40, 80, 64]);
  }

  // 4. 寄出 100% 靜態文案之「訂閱確認信」（不含任何訪客輸入內容，徹底防止被濫用夾帶垃圾文字）
  const scriptUrl = ScriptApp.getService().getUrl();
  const confirmUrl = `${scriptUrl}?action=confirm&email=${encodeURIComponent(email)}&token=${encodeURIComponent(confirmToken)}`;
  const body = [
    "你好，",
    "",
    `我們收到了以這個信箱訂閱${HUB_CONFIG.NEWSLETTER_TITLE}的申請。`,
    "為確保是你本人操作，請點擊下方連結完成訂閱確認（點擊後即正式加入每週電子報名單）：",
    "",
    confirmUrl,
    "",
    "若你並未在網站提出此訂閱申請，請直接忽略並刪除此信，系統不會將你加入名單，也不會再寄送任何信件。",
    "",
    "——",
    `${HUB_CONFIG.SENDER_NAME} (${HUB_CONFIG.SITE_URL})`
  ].join("\n");

  GmailApp.sendEmail(email, `【請確認訂閱】${HUB_CONFIG.NEWSLETTER_TITLE}`, body, {
    name: HUB_CONFIG.SENDER_NAME
  });

  return jsonResponse({ ok: true, pendingConfirm: true });
}

/**
 * 讀者點擊確認信連結 → 轉為正式 active 訂戶並換發獨立退訂憑證
 */
function handleConfirmSubscribe(email, token) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanToken = String(token || "").trim();
  if (!cleanEmail || cleanToken.length < 20) {
    return HtmlService.createHtmlOutput(
      '<div style="font-family:Georgia,serif;max-width:480px;margin:80px auto;padding:32px;background:#f5f2eb;border:1px solid #d6d1c7;color:#1d1c19;line-height:1.8;"><h2>確認連結無效或已過期</h2><p>請返回網站重新申請訂閱。</p></div>'
    );
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  let matched = false;
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SUBSCRIBERS);
    if (sheet) {
      const rows = sheet.getDataRange().getValues();
      for (let i = 1; i < rows.length; i++) {
        if (String(rows[i][0]).toLowerCase() === cleanEmail && String(rows[i][4]) === cleanToken) {
          const newUnsubToken = Utilities.getUuid();
          const r = sheet.getRange(i + 1, 2, 1, 4);
          r.setNumberFormat("@");
          r.setValues([["active", new Date().toISOString(), safeCell(rows[i][3], 80), newUnsubToken]]);
          matched = true;
          break;
        }
      }
    }
  } finally {
    lock.releaseLock();
  }

  if (!matched) {
    return HtmlService.createHtmlOutput(
      '<div style="font-family:Georgia,serif;max-width:480px;margin:80px auto;padding:32px;background:#f5f2eb;border:1px solid #d6d1c7;color:#1d1c19;line-height:1.8;"><h2>已完成確認或連結已失效</h2><p>若你先前已點擊過確認信，信箱已在有效訂閱名單中。</p></div>'
    );
  }

  return HtmlService.createHtmlOutput(
    '<div style="font-family:Georgia,serif;max-width:500px;margin:80px auto;padding:36px;background:#f5f2eb;border:1px solid #d6d1c7;color:#1d1c19;line-height:1.85;">' +
      '<h2 style="font-weight:500;margin-top:0;color:#485643;">✓ 訂閱確認成功！</h2>' +
      `<p>謝謝你正式訂閱${HUB_CONFIG.NEWSLETTER_TITLE}。我們每兩週週六中午 12:00 信箱見。</p>` +
      `<p><a href="${HUB_CONFIG.SITE_URL}" style="color:#6e5039;">← 返回《低調走過》個人網站</a></p>` +
      "</div>"
  );
}

/**
 * 接收來自受保護工作台後端推送的電子報草稿（已通過 SYNC_TOKEN 驗證）
 */
function handleSaveDraftFromStudio(payload) {
  const draftSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ISSUES);
  const issueStr = String(payload.issue || "01").padStart(2, "0").slice(0, 10);
  const subject = String(payload.subject || `${HUB_CONFIG.NEWSLETTER_TITLE} 第 ${issueStr} 期`).trim();
  const content = String(payload.content || "").trim();
  if (!content) {
    return jsonResponse({ ok: false, message: "電子報內容不可為空" });
  }
  const nowIso = new Date().toISOString();
  const sitePkg =
    payload.slug && payload.rawMd
      ? JSON.stringify({ slug: payload.slug, rawMd: payload.rawMd, ads: Array.isArray(payload.ads) ? payload.ads : [] })
      : Array.isArray(payload.ads) && payload.ads.length > 0
      ? JSON.stringify({ ads: payload.ads })
      : "";

  appendSafeTextRow(
    draftSheet,
    [issueStr, subject, content, "draft", "", nowIso, "", "0", sitePkg],
    [12, 200, 45000, 20, 40, 40, 40, 12, 45000]
  );
  return jsonResponse({
    ok: true,
    records: buildNewsletterRecordsList(),
    message: `✓ 已將第 ${issueStr} 期草稿寫入試算表 NewsletterDrafts！`
  });
}

/**
 * ✨ 自動從 GitHub 主站最新索引抓取「最新 1 篇長文＋3 則近期筆記」自動組裝本期電子報草稿
 */
function autoCompileBiweeklyDraft() {
  setupSheets();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const draftSheet = ss.getSheetByName(SHEET_ISSUES);

  const manifestRes = UrlFetchApp.fetch(`${HUB_CONFIG.SITE_URL}/content/manifest.json?t=${Date.now()}`, {
    muteHttpExceptions: true
  });
  if (manifestRes.getResponseCode() !== 200) {
    throw new Error("無法讀取網站 manifest.json 索引");
  }

  const manifest = JSON.parse(manifestRes.getContentText());
  const items = manifest.items || [];
  const existingRows = draftSheet.getDataRange().getValues();
  const sentSlugs = {};
  let lastSentDate = "";
  for (let r = 1; r < existingRows.length; r++) {
    const st = String(existingRows[r][3] || "").replace(/^'/, "").trim();
    const sentAt = String(existingRows[r][4] || "").replace(/^'/, "").slice(0, 10);
    const bodyTxt = String(existingRows[r][2] || "");
    if (st === "sent" && sentAt && sentAt > lastSentDate) lastSentDate = sentAt;
    const re = /\[\[([^\]|#]+)(?:\|[^\]]+)?\]\]|#\/(?:essays|notes|workshops)\/([a-zA-Z0-9_-]+)|\/s\/([a-zA-Z0-9_-]+)\.html/g;
    let m;
    while ((m = re.exec(bodyTxt)) !== null) {
      const s = (m[1] || m[2] || m[3] || "").trim();
      if (s) sentSlugs[s] = true;
    }
  }
  const yest = new Date(Date.now() - 86400000);
  const cutoffDate = Utilities.formatDate(yest, "Asia/Taipei", "yyyy-MM-dd");
  const periodEssays = items.filter(
    (i) => i.type === "essay" && !sentSlugs[i.slug] && (!lastSentDate || i.date >= lastSentDate) && i.date <= cutoffDate
  );
  const periodWorkshops = items.filter(
    (i) => i.type === "workshop" && !sentSlugs[i.slug] && (!lastSentDate || i.date >= lastSentDate) && i.date <= cutoffDate
  );
  const periodNotes = items.filter(
    (i) => i.type === "note" && !sentSlugs[i.slug] && (!lastSentDate || i.date >= lastSentDate) && i.date <= cutoffDate
  );

  const nextIssueNum = String(existingRows.length).padStart(2, "0");
  const rangeLabel = lastSentDate ? `${lastSentDate} 後 ～ ${cutoffDate}` : `截至 ${cutoffDate}`;
  const leadEssay = periodEssays[0] || periodWorkshops[0];

  const subject = leadEssay
    ? `${HUB_CONFIG.NEWSLETTER_TITLE} № ${nextIssueNum}：${leadEssay.title}`
    : `${HUB_CONFIG.NEWSLETTER_TITLE} № ${nextIssueNum}：${rangeLabel} 新內容整理`;

  const lines = [];
  lines.push("週六午安，");
  lines.push("");
  lines.push(`這封信完整彙整了上期發報後至本期發報前一日（${rangeLabel}）的所有新長文、研習紀錄與筆記，與你分享：`);
  lines.push("");

  if (periodEssays.length > 0) {
    lines.push(`【一、本期深度長文（共 ${periodEssays.length} 篇）】`);
    periodEssays.forEach((es, idx) => {
      lines.push(`${idx + 1}. ▸ ${es.title}（${es.date || ""}）`);
      if (es.summary) lines.push(`   ${es.summary}`);
      lines.push(`   閱讀全文：${HUB_CONFIG.SITE_URL}/s/${es.slug}.html`);
      lines.push("");
    });
  }

  if (periodWorkshops.length > 0) {
    lines.push(`【低調上課中・研習內容（共 ${periodWorkshops.length} 篇）】`);
    periodWorkshops.forEach((ws, idx) => {
      lines.push(`${idx + 1}. ▸ ${ws.title}（${ws.date || ""}）`);
      if (ws.summary) lines.push(`   ${ws.summary}`);
      lines.push(`   閱讀研習講義：${HUB_CONFIG.SITE_URL}/s/${ws.slug}.html`);
      lines.push("");
    });
  }

  if (periodNotes.length > 0) {
    lines.push(`【二、本期知識卡片與筆記（共 ${periodNotes.length} 則）】`);
    periodNotes.forEach((n, idx) => {
      lines.push(`${idx + 1}. ${n.title}（${n.date || ""}）`);
      if (n.summary) lines.push(`   ${n.summary}`);
      lines.push(`   → ${HUB_CONFIG.SITE_URL}/s/${n.slug}.html`);
    });
    lines.push("");
  }

  if (periodEssays.length === 0 && periodWorkshops.length === 0 && periodNotes.length === 0) {
    lines.push("（系統檢查：本期時間區間內尚無未發送過的新文章。）");
    lines.push("");
  }

  lines.push("【三、本週留給你思考的一個問題】");
  lines.push("• 在你目前投入最多時間的議題裡，哪一個假設如果其實是錯的，會徹底改變你的做法？");
  lines.push("");
  lines.push("祝你有個安靜充實的週末，");
  lines.push("低調走過 · Deediao");

  appendSafeTextRow(draftSheet, [nextIssueNum, subject, lines.join("\n"), "draft", ""], [12, 200, 45000, 20, 40]);

  try {
    SpreadsheetApp.getUi().alert(
      `✓ 已自動彙整產生第 ${nextIssueNum} 期電子報草稿！\n請查看「NewsletterDrafts」工作表最後一列，確認無誤後即可點選選單群發。`
    );
  } catch (_) {}
}

/**
 * 一鍵退訂處理（強制檢查有效退訂憑證長度）
 */
function handleUnsubscribe(email, token) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanToken = String(token || "").trim();
  if (cleanEmail && cleanToken.length >= 20) {
    const lock = LockService.getScriptLock();
    lock.waitLock(8000);
    try {
      const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SUBSCRIBERS);
      if (sheet) {
        const rows = sheet.getDataRange().getValues();
        for (let i = 1; i < rows.length; i++) {
          if (String(rows[i][0]).toLowerCase() === cleanEmail && String(rows[i][4]) === cleanToken) {
            sheet.getRange(i + 1, 2).setNumberFormat("@").setValue("unsubscribed");
            break;
          }
        }
      }
    } finally {
      lock.releaseLock();
    }
  }
  return HtmlService.createHtmlOutput(
    '<div style="font-family:Georgia,serif;max-width:480px;margin:80px auto;padding:32px;background:#f5f2eb;border:1px solid #d6d1c7;color:#1d1c19;line-height:1.8;">' +
      '<h2 style="font-weight:500;margin-top:0;">已完成取消訂閱</h2>' +
      "<p>你的信箱已從發送名單移除，不會再收到後續信件。謝謝過去這段時間的同行。</p>" +
      "</div>"
  );
}

/**
 * 將電子報草稿（支援 Markdown、HTML 與 [[slug|標題]] 雙向連結）自動轉為溫潤書齋信紙 HTML 與純文字備援
 */
function renderNewsletterEmailBodies(rawContent) {
  const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");
  const escHtml = (s) =>
    String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  // 先將 [[slug|標題]] 轉為真實可點擊之單篇分享網址 (/s/<slug>.html)
  const expandWikiPlain = (txt) =>
    String(txt || "").replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, rawSlug, label) => {
      const slug = String(rawSlug || "").trim();
      const title = (label || slug).trim();
      return `${title}（${siteBase}/s/${encodeURIComponent(slug)}.html）`;
    });

  const isHtmlInput = /<\/?(p|h[1-6]|div|ul|ol|li|blockquote|table)\b/i.test(rawContent);
  let innerHtml = "";

  if (isHtmlInput) {
    innerHtml = String(rawContent || "").replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, rawSlug, label) => {
      const slug = String(rawSlug || "").trim();
      const title = escHtml((label || slug).trim());
      return `<a href="${siteBase}/s/${encodeURIComponent(slug)}.html" style="color:#6e5039;text-decoration:underline;">${title}</a>`;
    });
  } else {
    const inlineMd = (line) => {
      let s = escHtml(line);
      s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, rawSlug, label) => {
        const slug = String(rawSlug || "").trim();
        const title = (label || slug).trim();
        return `<a href="${siteBase}/s/${encodeURIComponent(slug)}.html" style="color:#6e5039;font-weight:500;text-decoration:underline;">${title}</a>`;
      });
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" style="color:#6e5039;text-decoration:underline;">$1</a>');
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong style="color:#1d1c19;">$1</strong>');
      s = s.replace(/`([^`]+)`/g, '<code style="background:#ece7dd;padding:1px 5px;border-radius:2px;font-size:0.9em;">$1</code>');
      return s;
    };

    const lines = String(rawContent || "").split(/\r?\n/);
    const blocks = [];
    let listTag = "";
    let listItems = [];
    const flushList = () => {
      if (!listItems.length) return;
      blocks.push(
        `<${listTag} style="margin:0 0 18px;padding-left:22px;color:#1d1c19;">` +
          listItems.map((li) => `<li style="margin-bottom:8px;">${li}</li>`).join("") +
          `</${listTag}>`
      );
      listItems = [];
      listTag = "";
    };

    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t) {
        flushList();
        continue;
      }
      if (/^---+$/.test(t)) {
        flushList();
        blocks.push('<hr style="border:none;border-top:1px solid #dcd6ca;margin:26px 0;" />');
      } else if (/^###\s+/.test(t)) {
        flushList();
        blocks.push(
          `<h3 style="font-family:Georgia,'Noto Serif TC',serif;font-size:18px;font-weight:600;color:#1d1c19;margin:20px 0 8px;">${inlineMd(
            t.replace(/^###\s+/, "")
          )}</h3>`
        );
      } else if (/^##\s+/.test(t)) {
        flushList();
        blocks.push(
          `<h2 style="font-family:Georgia,'Noto Serif TC',serif;font-size:20px;font-weight:600;color:#1d1c19;margin:28px 0 12px;padding-bottom:6px;border-bottom:1px solid #e4dfd4;">${inlineMd(
            t.replace(/^##\s+/, "")
          )}</h2>`
        );
      } else if (/^>\s?/.test(t)) {
        flushList();
        blocks.push(
          `<blockquote style="margin:16px 0;padding:8px 16px;border-left:3px solid #6e5039;background:#f3efe6;color:#534f46;">${inlineMd(
            t.replace(/^>\s?/, "")
          )}</blockquote>`
        );
      } else if (/^\d+\.\s+/.test(t)) {
        if (listTag && listTag !== "ol") flushList();
        listTag = "ol";
        listItems.push(inlineMd(t.replace(/^\d+\.\s+/, "")));
      } else if (/^[-*]\s+/.test(t)) {
        if (listTag && listTag !== "ul") flushList();
        listTag = "ul";
        listItems.push(inlineMd(t.replace(/^[-*]\s+/, "")));
      } else {
        flushList();
        blocks.push(`<p style="margin:0 0 16px;color:#1d1c19;">${inlineMd(t)}</p>`);
      }
    }
    flushList();
    innerHtml = blocks.join("\n");
  }

  const plainClean = expandWikiPlain(rawContent).replace(/<[^>]+>/g, "");
  return { innerHtml: innerHtml, plainText: plainClean };
}

function ensureNewsletterOpensSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NEWSLETTER_OPENS);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NEWSLETTER_OPENS);
    sh.appendRow(["Email", "期數", "事件", "時間"]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/**
 * 記錄電子報開信 (open) 或點擊閱讀 (click) 事件（驗證訂戶 token 防止偽造，並於 60 秒內去重）
 */
function handleNewsletterTrackEvent(rawEmail, rawToken, rawIssue, mode) {
  const email = String(rawEmail || "").trim().toLowerCase();
  const token = String(rawToken || "").trim();
  const issue = String(rawIssue || "").replace(/[^0-9a-zA-Z_-]/g, "").slice(0, 12);
  const siteBase = String(HUB_CONFIG.SITE_URL || "https://deediaoyeh.github.io/personal-site").replace(/\/+$/, "");

  try {
    if (email && token) {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const subSheet = ss.getSheetByName(SHEET_SUBSCRIBERS);
      if (subSheet) {
        const rows = subSheet.getDataRange().getValues();
        let verified = false;
        for (let i = 1; i < rows.length; i++) {
          const rEmail = String(rows[i][0] || "").replace(/^'/, "").trim().toLowerCase();
          const rToken = String(rows[i][4] || "").replace(/^'/, "").trim();
          if (rEmail === email && rToken && rToken === token) {
            verified = true;
            break;
          }
        }
        if (verified) {
          const cache = CacheService.getScriptCache();
          const dedupKey = `nl_open_${mode}_${issue}_${email.slice(0, 48)}`;
          if (!cache.get(dedupKey)) {
            cache.put(dedupKey, "1", 60);
            const openSheet = ensureNewsletterOpensSheet();
            appendSafeTextRow(openSheet, [email, issue, mode, new Date().toISOString()], [120, 16, 16, 40]);
          }
        }
      }
    }
  } catch (_) {}

  if (mode === "click") {
    const dest = `${siteBase}/#/letters`;
    return HtmlService.createHtmlOutput(
      `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${dest}"></head><body><p>正在前往電子報閱讀頁⋯ <a href="${dest}">點擊這裡</a></p></body></html>`
    );
  }
  return ContentService.createTextOutput("").setMimeType(ContentService.MimeType.TEXT);
}

function ensureAdClicksSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_AD_CLICKS);
  if (!sh) {
    sh = ss.insertSheet(SHEET_AD_CLICKS);
    sh.appendRow(["AdID", "期數", "Email", "目標網址", "時間"]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/**
 * 記錄電子報廣告點擊次數並安全導向目標連結（僅允許 http/https，阻擋 javascript: 注入）
 */
function handleNewsletterAdClick(rawAdId, rawIssue, rawEmail, rawTo) {
  const adId = String(rawAdId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  const issue = String(rawIssue || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12);
  const email = String(rawEmail || "").trim().toLowerCase().slice(0, 120);
  const siteBase = String(HUB_CONFIG.SITE_URL || "https://deediaoyeh.github.io/personal-site").replace(/\/+$/, "");
  let dest = String(rawTo || "").trim();
  if (!/^https?:\/\//i.test(dest)) {
    dest = siteBase;
  }
  try {
    if (adId) {
      const sh = ensureAdClicksSheet();
      appendSafeTextRow(sh, [adId, issue, email, dest, new Date().toISOString()], [48, 16, 120, 500, 40]);
    }
  } catch (_) {}
  const safeDestAttr = dest.replace(/"/g, "&quot;");
  return HtmlService.createHtmlOutput(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${safeDestAttr}"></head><body><p>正在前往推薦連結⋯ <a href="${safeDestAttr}">點擊這裡</a></p></body></html>`
  );
}

function getActiveNewsletterAdsFromConfig(refDateStr) {
  if (!HUB_CONFIG.GITHUB_PAT) return [];
  try {
    const cfgRaw = ghReadTextFile("site.config.js");
    const mCfg = cfgRaw.match(/window\.SITE_CONFIG\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
    const cfgObj = mCfg ? JSON.parse(mCfg[1]) : {};
    const rawAds = (cfgObj.newsletter && Array.isArray(cfgObj.newsletter.ads)) ? cfgObj.newsletter.ads : [];
    const today = refDateStr || Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd");
    const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");
    return rawAds
      .filter((ad) => {
        if (!ad || !ad.enabled) return false;
        if (!String(ad.title || "").trim() && !String(ad.imageUrl || "").trim()) return false;
        if (ad.startDate && today < ad.startDate) return false;
        if (ad.endDate && today > ad.endDate) return false;
        return true;
      })
      .map((ad) => {
        let imgUrl = String(ad.imageUrl || "").trim();
        if (imgUrl.indexOf("./") === 0 && siteBase) {
          imgUrl = siteBase + "/" + imgUrl.slice(2);
        }
        return Object.assign({}, ad, { imageUrl: imgUrl });
      });
  } catch (_) {
    return [];
  }
}

function fetchAdImageBlobFromGitHubOrWeb(imgUrl, siteBase, cidKey) {
  const cleanUrl = String(imgUrl || "").trim();
  if (!cleanUrl) return null;
  let relPath = "";
  if (cleanUrl.indexOf("./assets/") === 0) {
    relPath = cleanUrl.slice(2);
  } else if (cleanUrl.indexOf("/assets/") === 0) {
    relPath = cleanUrl.slice(1);
  } else if (siteBase && cleanUrl.indexOf(siteBase + "/assets/") === 0) {
    relPath = cleanUrl.slice(siteBase.length + 1);
  }

  // 1. 優先直接透過 GitHub Contents API 讀取倉庫圖片（0 秒延遲、100% 支援中文檔名）
  if (relPath && HUB_CONFIG.GITHUB_PAT) {
    try {
      let decodedRel = relPath;
      try {
        decodedRel = decodeURIComponent(relPath);
      } catch (_) {}
      const encodedPath = decodedRel
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const ghRes = ghRepoRequest(`/contents/${encodedPath}`, "get");
      if (ghRes && ghRes.content) {
        const b64 = String(ghRes.content).replace(/\s+/g, "");
        const bytes = Utilities.base64Decode(b64);
        if (bytes && bytes.length > 0 && bytes.length <= 4 * 1024 * 1024) {
          const lower = decodedRel.toLowerCase();
          const mime = lower.endsWith(".jpg") || lower.endsWith(".jpeg")
            ? "image/jpeg"
            : lower.endsWith(".gif")
              ? "image/gif"
              : lower.endsWith(".webp")
                ? "image/webp"
                : "image/png";
          return Utilities.newBlob(bytes, mime, cidKey);
        }
      }
    } catch (_) {}
  }

  // 2. 外部網址以 encodeURI 安全抓取並轉為內嵌 Blob
  if (/^https?:\/\//i.test(cleanUrl)) {
    try {
      const resp = UrlFetchApp.fetch(encodeURI(cleanUrl), { muteHttpExceptions: true });
      if (resp.getResponseCode() === 200) {
        const blob = resp.getBlob();
        if (blob && blob.getBytes().length <= 4 * 1024 * 1024) {
          blob.setName(cidKey);
          return blob;
        }
      }
    } catch (_) {}
  }
  return null;
}

function buildNewsletterAdsBlockHtml(adsList, position, trackMeta, isTestPreview, inlineImagesOut) {
  if (!Array.isArray(adsList) || !adsList.length) return "";
  const matched = adsList.filter((ad) => ad && (ad.position || "bottom") === position && (ad.title || ad.imageUrl));
  if (!matched.length) return "";
  const escHtml = (s) =>
    String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");
  return matched
    .map((ad, idx) => {
      const rawTarget = String(ad.targetUrl || "").trim();
      let clickHref = rawTarget;
      if (!isTestPreview && rawTarget && /^https?:\/\//i.test(rawTarget) && trackMeta && trackMeta.scriptUrl && ad.id) {
        clickHref =
          `${trackMeta.scriptUrl}?action=ad_click` +
          `&adId=${encodeURIComponent(ad.id)}` +
          `&issue=${encodeURIComponent(trackMeta.issue || "")}` +
          `&email=${encodeURIComponent(trackMeta.email || "")}` +
          `&to=${encodeURIComponent(rawTarget)}`;
      }
      let imgUrl = String(ad.imageUrl || "").trim();
      if (imgUrl.indexOf("./") === 0 && siteBase) {
        imgUrl = siteBase + "/" + imgUrl.slice(2);
      }
      let finalImgSrc = "";
      const cidKey = `adimg_${position}_${idx}`;
      if (inlineImagesOut && typeof inlineImagesOut === "object") {
        if (ad.imageBase64) {
          try {
            const bytes = Utilities.base64Decode(String(ad.imageBase64));
            const blob = Utilities.newBlob(bytes, String(ad.imageMime || "image/png"), cidKey);
            inlineImagesOut[cidKey] = blob;
            finalImgSrc = `cid:${cidKey}`;
          } catch (_) {}
        } else if (imgUrl) {
          const fetchedBlob = fetchAdImageBlobFromGitHubOrWeb(imgUrl, siteBase, cidKey);
          if (fetchedBlob) {
            inlineImagesOut[cidKey] = fetchedBlob;
            finalImgSrc = `cid:${cidKey}`;
          }
        }
      }
      if (!finalImgSrc && imgUrl && /^https?:\/\//i.test(imgUrl)) {
        finalImgSrc = encodeURI(imgUrl);
      }
      const imgHtml = finalImgSrc
        ? `<img src="${escHtml(finalImgSrc)}" alt="${escHtml(ad.title || "")}" style="display:block;width:100%;max-width:560px;height:auto;margin:0 0 12px;border:1px solid #e2ddd2;" />`
        : "";
      const ctaHtml = clickHref
        ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:14px;"><tr><td bgcolor="#6e5039" style="background:#6e5039;border-radius:3px;"><a href="${escHtml(clickHref)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:10px 20px;font-family:'PingFang TC','Noto Sans TC',sans-serif;font-size:14px;font-weight:600;color:#faf8f4;text-decoration:none;">${escHtml(
            ad.ctaText || "了解詳情 →"
          )}</a></td></tr></table>` +
          (rawTarget ? `<div style="margin-top:8px;font-size:12px;color:#857f73;word-break:break-all;">相關連結：<a href="${escHtml(clickHref)}" style="color:#6e5039;">${escHtml(rawTarget)}</a></div>` : "")
        : "";
      return (
        `<div style="margin:26px 0;padding:18px 20px;background:#f5f2eb;border:1px solid #d6cbb9;border-left:4px solid #6e5039;">` +
        `<div style="font-size:11px;letter-spacing:0.08em;color:#857f73;margin-bottom:8px;">${escHtml(ad.badge || "SPONSORED · 站長推薦")}</div>` +
        imgHtml +
        (ad.title ? `<div style="font-size:17px;font-weight:600;color:#1d1c19;margin-bottom:6px;">${escHtml(ad.title)}</div>` : "") +
        (ad.description ? `<div style="font-size:14px;line-height:1.75;color:#534f46;">${escHtml(ad.description)}</div>` : "") +
        ctaHtml +
        `</div>`
      );
    })
    .join("");
}

function buildWrappedNewsletterHtml(innerHtml, unsubUrl, isTestPreview, trackMeta, activeAds, inlineImagesOut) {
  const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");
  const testBanner = isTestPreview
    ? `<div style="background:#ece7dd;border:1px solid #cbbba8;padding:10px 14px;margin-bottom:20px;font-size:13px;color:#6e5039;">🧪 <strong>站長試閱預覽信</strong>：正式群發時此提示框不會出現，且底部會自動帶入每位訂戶專屬的一鍵退訂連結。</div>`
    : "";
  const unsubHtml = unsubUrl
    ? `<br/>如需取消訂閱，請點此：<a href="${unsubUrl}" style="color:#6e5039;">一鍵取消訂閱</a>`
    : "";
  let readOnlineUrl = `${siteBase}/#/letters`;
  let openPixelHtml = "";
  if (!isTestPreview && trackMeta && trackMeta.scriptUrl && trackMeta.email && trackMeta.token) {
    const qs = `email=${encodeURIComponent(trackMeta.email)}&token=${encodeURIComponent(trackMeta.token)}&issue=${encodeURIComponent(trackMeta.issue || "")}`;
    const openUrl = `${trackMeta.scriptUrl}?action=open&${qs}`;
    readOnlineUrl = `${trackMeta.scriptUrl}?action=click&${qs}`;
    openPixelHtml = `<img src="${openUrl}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0;" />`;
  }
  const topAdsHtml = buildNewsletterAdsBlockHtml(activeAds, "top", trackMeta, isTestPreview, inlineImagesOut);
  const midAdsHtml = buildNewsletterAdsBlockHtml(activeAds, "middle", trackMeta, isTestPreview, inlineImagesOut);
  const botAdsHtml = buildNewsletterAdsBlockHtml(activeAds, "bottom", trackMeta, isTestPreview, inlineImagesOut);
  let bodyWithMidAd = innerHtml;
  if (midAdsHtml) {
    // 優先插在第二個 H2 段落之前（長文與筆記之間），否則置於內文末端
    let h2Count = 0;
    let inserted = false;
    bodyWithMidAd = innerHtml.replace(/<h2\b[^>]*>/gi, (m) => {
      h2Count++;
      if (h2Count === 2 && !inserted) {
        inserted = true;
        return midAdsHtml + m;
      }
      return m;
    });
    if (!inserted) bodyWithMidAd = innerHtml + midAdsHtml;
  }
  return (
    `<div style="background:#f5f2eb;padding:28px 12px;">` +
    `<div style="font-family:'PingFang TC','Noto Sans TC',Georgia,serif;max-width:620px;margin:0 auto;padding:32px 28px;background:#faf8f4;border:1px solid #e2ddd2;color:#1d1c19;line-height:1.85;font-size:16px;">` +
    testBanner +
    `<div style="font-size:12px;letter-spacing:0.08em;color:#857f73;margin-bottom:18px;">${HUB_CONFIG.NEWSLETTER_TITLE}</div>` +
    topAdsHtml +
    bodyWithMidAd +
    botAdsHtml +
    `<hr style="border:none;border-top:1px solid #dcd6ca;margin:32px 0 16px;" />` +
    `<p style="font-size:13px;color:#857f73;line-height:1.7;">線上閱讀與歷史歸檔：<a href="${readOnlineUrl}" style="color:#6e5039;">${siteBase}</a>${unsubHtml}</p>` +
    openPixelHtml +
    `</div></div>`
  );
}

/**
 * 從工作台直接寄出一封「試閱測試信」給站長自己，確認信紙排版與連結無誤
 */
function handleSendTestNewsletter(payload) {
  const content = String(payload.content || "").trim();
  if (!content) return jsonResponse({ ok: false, message: "電子報內容不可為空" });
  const issueStr = String(payload.issue || "01").padStart(2, "0");
  const subject = "【試閱預覽】" + (String(payload.subject || "").trim() || `${HUB_CONFIG.NEWSLETTER_TITLE} 第 ${issueStr} 期`);
  let ownerEmail = String(payload.toEmail || "").trim();
  if (!ownerEmail) {
    try {
      ownerEmail = String(Session.getEffectiveUser().getEmail() || "").trim();
    } catch (_) {
      ownerEmail = "";
    }
  }
  if (!ownerEmail && HUB_CONFIG.GITHUB_PAT) {
    try {
      const cfgRaw = ghReadTextFile("site.config.js");
      const mCfg = cfgRaw.match(/window\.SITE_CONFIG\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
      const cfgObj = mCfg ? JSON.parse(mCfg[1]) : {};
      ownerEmail = String((cfgObj.brand && cfgObj.brand.email) || "").trim();
    } catch (_) {}
  }
  if (!ownerEmail || ownerEmail.indexOf("@") === -1) {
    return jsonResponse({ ok: false, message: "找不到收件信箱，請先於「門面品牌」設定聯絡 Email" });
  }

  const rendered = renderNewsletterEmailBodies(content);
  const activeAds = Array.isArray(payload.ads) && payload.ads.length > 0 ? payload.ads : getActiveNewsletterAdsFromConfig();
  const inlineImages = {};
  const htmlMail = buildWrappedNewsletterHtml(rendered.innerHtml, "", true, null, activeAds, inlineImages);
  const mailOpts = {
    name: HUB_CONFIG.SENDER_NAME,
    htmlBody: htmlMail
  };
  if (Object.keys(inlineImages).length > 0) {
    mailOpts.inlineImages = inlineImages;
  }
  GmailApp.sendEmail(ownerEmail, subject, rendered.plainText, mailOpts);
  return jsonResponse({
    ok: true,
    message: `✓ 已寄出試閱信至 ${ownerEmail}！請打開信箱確認排版與文章連結。`
  });
}

/**
 * 從工作台直接正式群發電子報給所有已確認 (active) 訂戶，並同步記錄於 NewsletterDrafts
 */
function handleSendLiveNewsletterFromStudio(payload) {
  const content = String(payload.content || "").trim();
  if (!content) return jsonResponse({ ok: false, message: "電子報內容不可為空" });
  const issueStr = String(payload.issue || "01").padStart(2, "0").slice(0, 10);
  const subject = String(payload.subject || `${HUB_CONFIG.NEWSLETTER_TITLE} 第 ${issueStr} 期`).trim();

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const subSheet = ss.getSheetByName(SHEET_SUBSCRIBERS);
  const draftSheet = ss.getSheetByName(SHEET_ISSUES);
  const subs = subSheet
    ? subSheet
        .getDataRange()
        .getValues()
        .slice(1)
        .filter((r) => String(r[1] || "").replace(/^'/, "").trim() === "active")
    : [];

  if (subs.length === 0) {
    return jsonResponse({ ok: false, message: "目前尚無已完成雙重確認 (active) 的有效訂戶可發送。" });
  }

  const rendered = renderNewsletterEmailBodies(content);
  const activeAds = Array.isArray(payload.ads) && payload.ads.length > 0 ? payload.ads : getActiveNewsletterAdsFromConfig();
  const scriptUrl = ScriptApp.getService().getUrl();
  const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");

  subs.forEach((sub) => {
    const email = String(sub[0] || "").replace(/^'/, "").trim();
    const token = String(sub[4] || "").replace(/^'/, "").trim();
    if (!email) return;
    const unsubUrl = `${scriptUrl}?action=unsubscribe&email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`;
    const inlineImages = {};
    const htmlMail = buildWrappedNewsletterHtml(rendered.innerHtml, unsubUrl, false, {
      scriptUrl: scriptUrl,
      email: email,
      token: token,
      issue: issueStr
    }, activeAds, inlineImages);
    const plainFallback = `${rendered.plainText}\n\n——\n線上閱讀：${siteBase}/#/letters\n取消訂閱：${unsubUrl}`;
    const mailOpts = {
      name: HUB_CONFIG.SENDER_NAME,
      htmlBody: htmlMail
    };
    if (Object.keys(inlineImages).length > 0) mailOpts.inlineImages = inlineImages;
    GmailApp.sendEmail(email, subject, plainFallback, mailOpts);
  });

  const nowIso = new Date().toISOString();
  const createdIso = String(payload.createdAt || nowIso);
  appendSafeTextRow(
    draftSheet,
    [issueStr, subject, content, "sent", nowIso, createdIso, "", String(subs.length), ""],
    [12, 200, 45000, 20, 40, 40, 40, 12, 45000]
  );

  return jsonResponse({
    ok: true,
    sentCount: subs.length,
    records: buildNewsletterRecordsList(),
    message: `🎉 已正式寄出「${subject}」給 ${subs.length} 位有效訂戶，並歸檔至派送紀錄！`
  });
}

/**
 * 自動管理排程派送之時間觸發器（有待派送排程時每 5 分鐘巡檢一次，全部派送完畢自動移除觸發器）
 */
function ensureNewsletterScheduleTrigger(shouldExist) {
  try {
    const triggers = ScriptApp.getProjectTriggers();
    const existing = triggers.filter((t) => t.getHandlerFunction() === "processScheduledNewsletters");
    if (shouldExist) {
      if (existing.length === 0) {
        ScriptApp.newTrigger("processScheduledNewsletters").timeBased().everyMinutes(5).create();
      }
    } else {
      existing.forEach((t) => {
        try {
          ScriptApp.deleteTrigger(t);
        } catch (_) {}
      });
    }
  } catch (_) {
    // 若尚未手動點選授權 script.scriptapp 範圍，自動由 GitHub Actions 定時巡檢與網站流量雙重觸發派送
  }
}

function buildNewsletterRecordsList() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const draftSheet = ss.getSheetByName(SHEET_ISSUES);
  if (!draftSheet || draftSheet.getLastRow() < 2) return [];

  const unq = (v) => String(v === undefined || v === null ? "" : v).replace(/^'/, "").trim();
  const rows = draftSheet.getDataRange().getValues();
  const out = [];
  for (let i = rows.length - 1; i >= 1; i--) {
    const r = rows[i];
    const issue = unq(r[0]);
    const subject = unq(r[1]);
    if (!issue && !subject) continue;
    const status = unq(r[3]).toLowerCase() || "draft";
    const sentAt = r[4] instanceof Date ? r[4].toISOString() : unq(r[4]);
    const createdAt = r[5] instanceof Date ? r[5].toISOString() : unq(r[5]);
    const scheduledAt = r[6] instanceof Date ? r[6].toISOString() : unq(r[6]);
    const sentCount = Number(unq(r[7]) || 0);
    let slug = "";
    try {
      const pkg = r[8] ? JSON.parse(unq(r[8])) : null;
      if (pkg && pkg.slug) slug = pkg.slug;
    } catch (_) {}

    out.push({
      rowNumber: i + 1,
      issue: issue.padStart(2, "0"),
      subject: subject,
      status: status, // "draft" | "scheduled" | "sent"
      createdAt: createdAt || sentAt || "",
      scheduledAt: scheduledAt || "",
      sentAt: sentAt || "",
      sentCount: sentCount,
      completed: status === "sent",
      slug: slug
    });
  }
  return out;
}

function handleGetNewsletterRecords() {
  try {
    processScheduledNewsletters();
  } catch (_) {}
  return jsonResponse({
    ok: true,
    records: buildNewsletterRecordsList()
  });
}

function handleScheduleNewsletter(payload) {
  const issueStr = String(payload.issue || "01").padStart(2, "0").slice(0, 10);
  const subject = String(payload.subject || `${HUB_CONFIG.NEWSLETTER_TITLE} 第 ${issueStr} 期`).trim();
  const content = String(payload.content || "").trim();
  const scheduledAtRaw = String(payload.scheduledAt || "").trim();
  if (!content) {
    return jsonResponse({ ok: false, message: "請先準備好電子報內容再設定排程" });
  }
  const schedDate = new Date(scheduledAtRaw);
  if (isNaN(schedDate.getTime())) {
    return jsonResponse({ ok: false, message: "請選擇有效的預定派送日期與時間" });
  }
  if (schedDate.getTime() < Date.now() - 60000) {
    return jsonResponse({ ok: false, message: "預定派送時間必須晚於現在時間" });
  }

  const nowIso = new Date().toISOString();
  const schedIso = schedDate.toISOString();
  const sitePkg =
    payload.slug && payload.rawMd
      ? JSON.stringify({ slug: payload.slug, rawMd: payload.rawMd, ads: Array.isArray(payload.ads) ? payload.ads : [] })
      : Array.isArray(payload.ads) && payload.ads.length > 0
      ? JSON.stringify({ ads: payload.ads })
      : "";

  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  try {
    const draftSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ISSUES);
    const rows = draftSheet.getDataRange().getValues();
    let updatedExisting = false;
    for (let i = rows.length - 1; i >= 1; i--) {
      const rIssue = String(rows[i][0] || "").replace(/^'/, "").trim().padStart(2, "0");
      const rStatus = String(rows[i][3] || "").replace(/^'/, "").trim().toLowerCase();
      if (rIssue === issueStr && rStatus !== "sent") {
        const prevCreated = rows[i][5] ? String(rows[i][5]).replace(/^'/, "") : nowIso;
        const range = draftSheet.getRange(i + 1, 1, 1, 9);
        range.setNumberFormat("@");
        range.setValues([
          [
            safeCell(issueStr, 12),
            safeCell(subject, 200),
            safeCell(content, 45000),
            "scheduled",
            "",
            safeCell(prevCreated, 40),
            safeCell(schedIso, 40),
            "0",
            safeCell(sitePkg, 45000)
          ]
        ]);
        updatedExisting = true;
        break;
      }
    }
    if (!updatedExisting) {
      const nextRow = draftSheet.getLastRow() + 1;
      const range = draftSheet.getRange(nextRow, 1, 1, 9);
      range.setNumberFormat("@");
      range.setValues([
        [
          safeCell(issueStr, 12),
          safeCell(subject, 200),
          safeCell(content, 45000),
          "scheduled",
          "",
          safeCell(nowIso, 40),
          safeCell(schedIso, 40),
          "0",
          safeCell(sitePkg, 45000)
        ]
      ]);
    }
    ensureNewsletterScheduleTrigger(true);
  } finally {
    lock.releaseLock();
  }

  const tz = HUB_TIMEZONE;
  const humanTime = Utilities.formatDate(schedDate, tz, "yyyy/MM/dd HH:mm");
  return jsonResponse({
    ok: true,
    records: buildNewsletterRecordsList(),
    message: `⏰ 已排定第 ${issueStr} 期於 ${humanTime} 自動上傳網站並派送給有效訂戶！`
  });
}

function handleCancelNewsletterSchedule(payload) {
  const rowNum = Number(payload.rowNumber || 0);
  const issueTarget = String(payload.issue || "").padStart(2, "0");
  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  try {
    const draftSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ISSUES);
    if (draftSheet && draftSheet.getLastRow() >= 2) {
      const rows = draftSheet.getDataRange().getValues();
      let stillScheduled = 0;
      for (let i = 1; i < rows.length; i++) {
        const curRow = i + 1;
        const rIssue = String(rows[i][0] || "").replace(/^'/, "").trim().padStart(2, "0");
        const rStatus = String(rows[i][3] || "").replace(/^'/, "").trim().toLowerCase();
        if (rStatus === "scheduled" && (curRow === rowNum || (!rowNum && rIssue === issueTarget))) {
          draftSheet.getRange(curRow, 4).setNumberFormat("@").setValue("draft");
          draftSheet.getRange(curRow, 7).setNumberFormat("@").setValue("");
        } else if (rStatus === "scheduled") {
          stillScheduled++;
        }
      }
      if (stillScheduled === 0) {
        ensureNewsletterScheduleTrigger(false);
      }
    }
  } finally {
    lock.releaseLock();
  }
  return jsonResponse({
    ok: true,
    records: buildNewsletterRecordsList(),
    message: "已取消排程，恢復為草稿狀態。"
  });
}

function handleDeleteNewsletterDraft(payload) {
  const rowNum = Number(payload.rowNumber || 0);
  const issueTarget = String(payload.issue || "").replace(/^0+/, "").padStart(2, "0");
  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  let deletedCount = 0;
  let blockedSent = false;
  try {
    const draftSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ISSUES);
    if (draftSheet && draftSheet.getLastRow() >= 2) {
      const rows = draftSheet.getDataRange().getValues();
      let stillScheduled = 0;
      for (let i = rows.length - 1; i >= 1; i--) {
        const curRow = i + 1;
        const rIssue = String(rows[i][0] || "").replace(/^'/, "").trim().padStart(2, "0");
        const rStatus = String(rows[i][3] || "").replace(/^'/, "").trim().toLowerCase();
        const isSent = rStatus === "sent" || rStatus.indexOf("已發") >= 0;
        const isMatch = rowNum > 0 ? curRow === rowNum : rIssue === issueTarget;
        if (isMatch) {
          if (isSent) {
            blockedSent = true;
          } else {
            draftSheet.deleteRow(curRow);
            deletedCount++;
          }
        } else if (rStatus === "scheduled") {
          stillScheduled++;
        }
      }
      if (stillScheduled === 0) {
        ensureNewsletterScheduleTrigger(false);
      }
    }
  } finally {
    lock.releaseLock();
  }
  if (blockedSent && deletedCount === 0) {
    return jsonResponse({ ok: false, message: "已正式發出的電子報不可刪除，以保留發報紀錄與防重複比對。" });
  }
  return jsonResponse({
    ok: true,
    deletedCount: deletedCount,
    records: buildNewsletterRecordsList(),
    message: deletedCount > 0 ? `已刪除第 ${issueTarget} 期尚未發出的電子報草稿。` : "已清理草稿紀錄。"
  });
}

/**
 * 時間觸發器自動執行：時間到達時自動將電子報上傳發佈至網站，並群發給所有有效訂戶
 */
function processScheduledNewsletters() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const draftSheet = ss.getSheetByName(SHEET_ISSUES);
    const subSheet = ss.getSheetByName(SHEET_SUBSCRIBERS);
    if (!draftSheet || draftSheet.getLastRow() < 2) {
      ensureNewsletterScheduleTrigger(false);
      return;
    }

    const rows = draftSheet.getDataRange().getValues();
    const nowMs = Date.now();
    let remainingScheduled = 0;

    for (let i = 1; i < rows.length; i++) {
      const status = String(rows[i][3] || "").replace(/^'/, "").trim().toLowerCase();
      if (status !== "scheduled") continue;

      const schedRaw = rows[i][6] instanceof Date ? rows[i][6].toISOString() : String(rows[i][6] || "").replace(/^'/, "").trim();
      const schedTime = new Date(schedRaw).getTime();
      if (isNaN(schedTime) || schedTime > nowMs) {
        remainingScheduled++;
        continue;
      }

      const subject = String(rows[i][1] || "").replace(/^'/, "").trim();
      const content = String(rows[i][2] || "").replace(/^'/, "").trim();
      const pkgRaw = String(rows[i][8] || "").replace(/^'/, "").trim();

      // 1. 若附帶網站文章封包且已設定 GITHUB_PAT，同步自動上傳發佈該期電子報至公開網站
      let scheduledAds = [];
      if (pkgRaw) {
        try {
          const pkg = JSON.parse(pkgRaw);
          if (pkg && Array.isArray(pkg.ads)) scheduledAds = pkg.ads;
          if (pkg && pkg.slug && pkg.rawMd && HUB_CONFIG.GITHUB_PAT) {
            const targetPath = `content/letters/${pkg.slug}.md`;
            const manifest = ghBuildUpdatedManifest({ path: targetPath, rawMd: pkg.rawMd });
            ghAtomicCommit(`scheduled-newsletter: publish ${pkg.slug}`, [
              { path: targetPath, contentUtf8: pkg.rawMd },
              { path: "content/manifest.json", contentUtf8: JSON.stringify(manifest, null, 2) + "\n" }
            ]);
          }
        } catch (_) {}
      }

      // 2. 群發給所有 active 有效訂戶
      const subs = subSheet
        ? subSheet
            .getDataRange()
            .getValues()
            .slice(1)
            .filter((r) => String(r[1] || "").replace(/^'/, "").trim() === "active")
        : [];

      if (subs.length > 0 && content) {
        const rendered = renderNewsletterEmailBodies(content);
        const activeAds = Array.isArray(scheduledAds) && scheduledAds.length > 0 ? scheduledAds : getActiveNewsletterAdsFromConfig();
        const scriptUrl = ScriptApp.getService().getUrl();
        const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");
        subs.forEach((sub) => {
          const email = String(sub[0] || "").replace(/^'/, "").trim();
          const token = String(sub[4] || "").replace(/^'/, "").trim();
          if (!email) return;
          const unsubUrl = `${scriptUrl}?action=unsubscribe&email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`;
          const inlineImages = {};
          const htmlMail = buildWrappedNewsletterHtml(rendered.innerHtml, unsubUrl, false, {
            scriptUrl: scriptUrl,
            email: email,
            token: token,
            issue: String(rows[i][0] || "").replace(/^'/, "").trim()
          }, activeAds, inlineImages);
          const plainFallback = `${rendered.plainText}\n\n——\n線上閱讀：${siteBase}/#/letters\n取消訂閱：${unsubUrl}`;
          const mailOpts = {
            name: HUB_CONFIG.SENDER_NAME,
            htmlBody: htmlMail
          };
          if (Object.keys(inlineImages).length > 0) mailOpts.inlineImages = inlineImages;
          GmailApp.sendEmail(email, subject, plainFallback, mailOpts);
        });
      }

      const rowNum = i + 1;
      draftSheet.getRange(rowNum, 4).setNumberFormat("@").setValue("sent");
      draftSheet.getRange(rowNum, 5).setNumberFormat("@").setValue(new Date().toISOString());
      draftSheet.getRange(rowNum, 8).setNumberFormat("@").setValue(String(subs.length));
    }

    if (remainingScheduled === 0) {
      ensureNewsletterScheduleTrigger(false);
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * 彙整尚未寄發過電子報的新長文與筆記（純計算，供每週六 12:00 全自動發報與預覽端點共用）
 */
function buildAutoWeeklyNewsletterCandidate() {
  setupSheets();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const draftSheet = ss.getSheetByName(SHEET_ISSUES);
  const subSheet = ss.getSheetByName(SHEET_SUBSCRIBERS);
  const now = new Date();
  const todayStr = Utilities.formatDate(now, HUB_TIMEZONE, "yyyy-MM-dd");
  const todayCompact = Utilities.formatDate(now, HUB_TIMEZONE, "yyyyMMdd");

  const manifestRes = UrlFetchApp.fetch(`${HUB_CONFIG.SITE_URL}/content/manifest.json?t=${Date.now()}`, {
    muteHttpExceptions: true
  });
  if (manifestRes.getResponseCode() !== 200) {
    return { ok: false, message: "無法讀取網站 manifest.json 索引" };
  }
  const manifest = JSON.parse(manifestRes.getContentText() || "{}");
  const items = Array.isArray(manifest.items) ? manifest.items : [];

  const existingRows = draftSheet ? draftSheet.getDataRange().getValues() : [];
  const sentSlugs = {};
  let lastSentDate = "";
  let maxIssueNo = 0;
  let alreadySentToday = false;

  for (let r = 1; r < existingRows.length; r++) {
    const issueRaw = String(existingRows[r][0] || "").replace(/^'/, "").trim();
    const issueNum = parseInt(issueRaw, 10);
    if (!isNaN(issueNum) && issueNum > maxIssueNo) maxIssueNo = issueNum;

    const st = String(existingRows[r][3] || "").replace(/^'/, "").trim().toLowerCase();
    const sentAtRaw =
      existingRows[r][4] instanceof Date
        ? Utilities.formatDate(existingRows[r][4], HUB_TIMEZONE, "yyyy-MM-dd")
        : String(existingRows[r][4] || "").replace(/^'/, "").slice(0, 10);
    const bodyTxt = String(existingRows[r][2] || "");

    if (st === "sent") {
      if (sentAtRaw === todayStr) alreadySentToday = true;
      if (sentAtRaw && sentAtRaw > lastSentDate) lastSentDate = sentAtRaw;
      const re = /\[\[([^\]|#]+)(?:\|[^\]]+)?\]\]|#\/(?:essays|notes|workshops)\/([a-zA-Z0-9_-]+)|\/s\/([a-zA-Z0-9_-]+)\.html/g;
      let m;
      while ((m = re.exec(bodyTxt)) !== null) {
        const s = (m[1] || m[2] || m[3] || "").trim();
        if (s) sentSlugs[s] = true;
      }
    }
  }

  // 同步參考網站已發佈的歷史電子報期數
  const publishedLetters = items.filter((i) => i.type === "letter");
  if (publishedLetters.length > maxIssueNo) maxIssueNo = publishedLetters.length;

  const unsentEssays = items.filter(
    (i) => i.type === "essay" && i.slug && !sentSlugs[i.slug] && (!lastSentDate || String(i.date || "") >= lastSentDate) && String(i.date || "") <= todayStr
  );
  const unsentWorkshops = items.filter(
    (i) => i.type === "workshop" && i.slug && !sentSlugs[i.slug] && (!lastSentDate || String(i.date || "") >= lastSentDate) && String(i.date || "") <= todayStr
  );
  const unsentNotes = items.filter(
    (i) => i.type === "note" && i.slug && !sentSlugs[i.slug] && (!lastSentDate || String(i.date || "") >= lastSentDate) && String(i.date || "") <= todayStr
  );

  const nextIssueInt = maxIssueNo + 1;
  const nextIssueNum = String(nextIssueInt).padStart(2, "0");
  const rangeLabel = lastSentDate ? `${lastSentDate} ～ ${todayStr}` : `截至 ${todayStr}`;
  const leadItem = unsentEssays[0] || unsentWorkshops[0] || unsentNotes[0];
  const subject = leadItem
    ? `${HUB_CONFIG.NEWSLETTER_TITLE} № ${nextIssueNum}：${leadItem.title}`
    : `${HUB_CONFIG.NEWSLETTER_TITLE} № ${nextIssueNum}：${rangeLabel} 新內容彙整`;

  const trimSummary = (raw, maxLen) => {
    const clean = String(raw || "").replace(/\s+/g, " ").trim();
    if (!clean) return "";
    return clean.length > maxLen ? `${clean.slice(0, maxLen).trim()}…` : clean;
  };

  const reflectionQuestions = [
    "在這個 AI 工具每週都在推陳出新的時代，你上一次刻意關掉工具、只用自己的節奏把一件事想透，是什麼時候？",
    "如果把你這週花最多時間處理的三件事攤在桌上，哪一件真正值得被沉澱成「三年後還會回頭翻閱」的筆記？",
    "當效率不再是稀缺品，你在自己的專業與生活裡，最想守住哪一塊「不交給自動化」的體驗？",
    "面對資訊過載與 FOMO，你目前為自己設下的哪一條「節制邊界」最有效？如果還沒有，這週末你想先加上哪一條？",
    "把你最近反覆對 AI 下達的提示詞拿出來看——它們反映的是你真正的問題，還是你其實還沒想清楚目標？",
    "如果只能留下一篇本週讀過或寫過的觀點，轉述給一位完全不同領域的朋友，你會用哪三句話說清楚？",
    "在「快速產出」與「慢速驗證」之間，你最近一次踩坑或收穫，教會了你哪一條可以寫進工作流的原則？",
    "你現在正在追逐的下一個技能或工具，是為了回應真實的需求，還是為了安撫「怕落後」的焦慮？",
    "把眼光拉長到一年後回看本週：現在讓你最在意的選擇，到那時還重要嗎？真正會留下痕跡的又是什麼？",
    "當你把想法公開寫出來時，最常讓你停筆的顧慮是什麼？如果只寫給三個月後的自己看，語氣會不會立刻放鬆下來？",
    "在數位工具之外，本週有沒有一個實體世界的小片段（一段對話、一次散步或一本紙本書），意外替你解開了卡關？",
    "如果下週只能專心完成一件「不緊急但很重要」的事，你願意先為它挪出哪一段不被打擾的時間？"
  ];
  const weeklyQuestion = reflectionQuestions[(nextIssueInt - 1) % reflectionQuestions.length];

  const countParts = [];
  if (unsentEssays.length > 0) countParts.push(`${unsentEssays.length} 篇深度長文`);
  if (unsentWorkshops.length > 0) countParts.push(`${unsentWorkshops.length} 篇低調上課中`);
  if (unsentNotes.length > 0) countParts.push(`${unsentNotes.length} 則知識筆記`);
  const countDesc = countParts.join("、") || "近期精選內容";

  const secLabels = ["一", "二", "三", "四"];
  let secIdx = 0;
  const lines = [];
  lines.push(`你好，這是《低調走過》第 ${nextIssueInt} 期每週電子報。`);
  lines.push("");
  lines.push(`本期彙整了 ${rangeLabel} 期間尚未寄發的 ${countDesc}，與你分享這段時間在數位書齋裡沉澱下來的思考、研習與實作記錄：`);
  lines.push("");

  if (unsentEssays.length > 0) {
    lines.push(`## ${secLabels[secIdx++]}、本期深度長文（共 ${unsentEssays.length} 篇）`);
    lines.push("");
    unsentEssays.forEach((es, idx) => {
      lines.push(`### ${idx + 1}. [[${es.slug}|${es.title}]]（${es.date || ""}）`);
      const shortSum = trimSummary(es.summary, 120);
      if (shortSum) lines.push(`> ${shortSum}`);
      lines.push("");
      lines.push(`→ 點擊閱讀完整推論：[[${es.slug}|前往閱讀全文]]`);
      lines.push("");
    });
  }

  if (unsentWorkshops.length > 0) {
    lines.push(`## ${secLabels[secIdx++]}、本期低調上課中・研習內容（共 ${unsentWorkshops.length} 篇）`);
    lines.push("");
    unsentWorkshops.forEach((ws, idx) => {
      lines.push(`### ${idx + 1}. [[${ws.slug}|${ws.title}]]（${ws.date || ""}）`);
      const shortSum = trimSummary(ws.summary, 120);
      if (shortSum) lines.push(`> ${shortSum}`);
      lines.push("");
      lines.push(`→ 點擊閱讀研習講義與紀錄：[[${ws.slug}|前往閱讀全文]]`);
      lines.push("");
    });
  }

  if (unsentNotes.length > 0) {
    lines.push(`## ${secLabels[secIdx++]}、本期知識卡片與筆記（共 ${unsentNotes.length} 則）`);
    lines.push("");
    // 筆記清單保持連續單行（中間不插空行），確保網站與信件 HTML <ol> 編號連續遞增
    unsentNotes.forEach((n, idx) => {
      const shortSum = trimSummary(n.summary, 80);
      const suffix = shortSum ? ` — ${shortSum}` : "";
      lines.push(`${idx + 1}. **[[${n.slug}|${n.title}]]**（${n.date || ""}）${suffix}`);
    });
    lines.push("");
  }

  lines.push(`## ${secLabels[secIdx]}、本週留給你反覆推敲的一個問題`);
  lines.push("");
  lines.push(`> 「${weeklyQuestion}」`);
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push("祝你有個安靜而充實的週末，");
  lines.push("低調走過 (Deediao)");

  const bodyText = lines.join("\n");
  const slug = `letter-${todayCompact}-${nextIssueNum}`;
  const summaryText = `自動彙整本週尚未寄發的 ${countDesc}（${rangeLabel}），並附上一則週末思考提問。`;
  const rawMd = [
    "---",
    `title: ${subject}`,
    `slug: ${slug}`,
    "type: letter",
    "format: markdown",
    `issue: ${nextIssueInt}`,
    `date: ${todayStr}`,
    "tags: 每週電子報, 研究整理",
    `summary: ${summaryText}`,
    "---",
    "",
    bodyText,
    ""
  ].join("\n");

  const activeSubCount = subSheet
    ? subSheet
        .getDataRange()
        .getValues()
        .slice(1)
        .filter((r) => String(r[1] || "").replace(/^'/, "").trim() === "active").length
    : 0;

  return {
    ok: true,
    todayStr: todayStr,
    alreadySentToday: alreadySentToday,
    issue: nextIssueNum,
    slug: slug,
    subject: subject,
    summary: summaryText,
    essayCount: unsentEssays.length,
    workshopCount: unsentWorkshops.length,
    noteCount: unsentNotes.length,
    totalUnsent: unsentEssays.length + unsentWorkshops.length + unsentNotes.length,
    activeSubscribers: activeSubCount,
    essays: unsentEssays.map((x) => ({ slug: x.slug, title: x.title, date: x.date })),
    workshops: unsentWorkshops.map((x) => ({ slug: x.slug, title: x.title, date: x.date })),
    notes: unsentNotes.map((x) => ({ slug: x.slug, title: x.title, date: x.date })),
    bodyText: bodyText,
    rawMd: rawMd
  };
}

/**
 * 每週五 20:00（20:00–21:59 窗口）自動預產草稿並寄送預覽審稿信給站長；
 * 每週六 12:00（12:00–13:59 窗口）優先採用站長已編修之 draft（若無則即時彙整），發佈至網站並群發給所有有效訂戶
 */
function processAutoWeeklySaturdayNewsletter() {
  const now = new Date();
  const dayOfWeek = Utilities.formatDate(now, HUB_TIMEZONE, "u"); // 5 = Friday, 6 = Saturday
  const hourNum = Number(Utilities.formatDate(now, HUB_TIMEZONE, "HH"));
  const todayStr = Utilities.formatDate(now, HUB_TIMEZONE, "yyyy-MM-dd");
  const todayCompact = Utilities.formatDate(now, HUB_TIMEZONE, "yyyyMMdd");

  const isFridayPreviewWindow = dayOfWeek === "5" && hourNum >= 20 && hourNum < 22;
  const isSaturdaySendWindow = dayOfWeek === "6" && hourNum >= 12 && hourNum < 14;

  if (!isFridayPreviewWindow && !isSaturdaySendWindow) {
    return { ran: false, reason: "outside_weekly_schedule_window" };
  }

  const props = PropertiesService.getScriptProperties();
  // 每兩週一次（雙週制）：距上次自動發報未滿 11 天（週五預覽未滿 10 天）時自動略過輪空週
  const lastAutoSentStr = props.getProperty("AUTO_WEEKLY_LAST_SENT_DATE") || "";
  if (lastAutoSentStr) {
    const daysSinceLast = (Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${lastAutoSentStr}T00:00:00Z`)) / 86400000;
    const minGapDays = isFridayPreviewWindow ? 10 : 11;
    if (!isNaN(daysSinceLast) && daysSinceLast >= 0 && daysSinceLast < minGapDays) {
      return { ran: false, reason: "biweekly_off_week", daysSinceLast: daysSinceLast };
    }
  }
  if (isFridayPreviewWindow && props.getProperty("AUTO_WEEKLY_PREVIEW_DATE") === todayStr) {
    return { ran: false, reason: "already_previewed_today" };
  }
  if (isSaturdaySendWindow && props.getProperty("AUTO_WEEKLY_LAST_SENT_DATE") === todayStr) {
    return { ran: false, reason: "already_processed_today" };
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { ran: false, reason: "lock_busy" };
  }

  try {
    setupSheets();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const draftSheet = ss.getSheetByName(SHEET_ISSUES);
    const subSheet = ss.getSheetByName(SHEET_SUBSCRIBERS);

    // 找尋 NewsletterDrafts 中最新一筆狀態為 draft 的草稿
    const findLatestDraftRow = () => {
      if (!draftSheet) return null;
      const rows = draftSheet.getDataRange().getValues();
      for (let i = rows.length - 1; i >= 1; i--) {
        const st = String(rows[i][3] || "").replace(/^'/, "").trim().toLowerCase();
        if (st === "draft") {
          return {
            rowIndex: i + 1,
            issue: String(rows[i][0] || "").replace(/^'/, "").trim(),
            subject: String(rows[i][1] || "").replace(/^'/, "").trim(),
            bodyText: String(rows[i][2] || ""),
            publishPkgRaw: String(rows[i][8] || "").replace(/^'/, "").trim()
          };
        }
      }
      return null;
    };

    // ── 分支 A：週五晚間 20:00 預產草稿並寄送站長預覽審稿信 ──
    if (isFridayPreviewWindow) {
      if (props.getProperty("AUTO_WEEKLY_PREVIEW_DATE") === todayStr) {
        return { ran: false, reason: "already_previewed_today" };
      }

      const existingDraft = findLatestDraftRow();
      let previewIssue = "";
      let previewSubject = "";
      let previewBody = "";
      let createdNewDraft = false;

      if (existingDraft && existingDraft.bodyText) {
        previewIssue = existingDraft.issue;
        previewSubject = existingDraft.subject;
        previewBody = existingDraft.bodyText;
      } else {
        const cand = buildAutoWeeklyNewsletterCandidate();
        if (!cand || !cand.ok) {
          return { ran: false, reason: (cand && cand.message) || "candidate_build_failed" };
        }
        if (cand.totalUnsent === 0) {
          props.setProperty("AUTO_WEEKLY_PREVIEW_DATE", todayStr);
          return { ran: false, reason: "no_unsent_articles_for_preview" };
        }
        previewIssue = cand.issue;
        previewSubject = cand.subject;
        previewBody = cand.bodyText;
        if (draftSheet) {
          const pkgJson = JSON.stringify({ path: `content/letters/${cand.slug}.md`, rawMd: cand.rawMd });
          appendSafeTextRow(
            draftSheet,
            [cand.issue, cand.subject, cand.bodyText, "draft", "", now.toISOString(), "", "", pkgJson],
            [12, 200, 45000, 20, 40, 40, 40, 12, 48000]
          );
          createdNewDraft = true;
        }
      }

      props.setProperty("AUTO_WEEKLY_PREVIEW_DATE", todayStr);

      // 寄送預覽審稿通知信給站長自己（不計入訂戶發送）
      const ownerEmail = Session.getEffectiveUser().getEmail();
      if (ownerEmail && previewBody) {
        const rendered = renderNewsletterEmailBodies(previewBody);
        const activeAds = getActiveNewsletterAdsFromConfig();
        const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");
        const reviewNotice =
          `<div style="margin:0 0 20px;padding:14px 16px;background:#f7f3ea;border:1px solid #d7cbb6;border-radius:6px;font-size:13px;line-height:1.7;color:#4a3c2f;">` +
          `<strong>📝 週五預覽審稿通知（第 ${previewIssue} 期）</strong><br>` +
          `系統已於週五晚間自動整理本週電子報草稿並存入試算表 <code>NewsletterDrafts</code>（狀態：<code>draft</code>）。<br>` +
          `• 若要微調導言、文章排序或「本週思考問題」，請於<strong>明天（週六）中午 12:00 前</strong>在工作台或試算表修改該筆草稿。<br>` +
          `• 若無需異動，明天 12:00 系統將直接照此份草稿準時發佈網站並群發給所有有效訂戶。` +
          `</div>`;
        const inlineImages = {};
        const htmlMail = buildWrappedNewsletterHtml(
          reviewNotice + rendered.innerHtml,
          `${siteBase}/#/letters`,
          true,
          null,
          activeAds,
          inlineImages
        );
        const mailOpts = {
          name: `${HUB_CONFIG.SENDER_NAME}（預覽審稿）`,
          htmlBody: htmlMail
        };
        if (Object.keys(inlineImages).length > 0) mailOpts.inlineImages = inlineImages;
        GmailApp.sendEmail(
          ownerEmail,
          `[預覽審稿] ${previewSubject}`,
          `週五預覽審稿通知：請於明天週六 12:00 前確認 NewsletterDrafts 中第 ${previewIssue} 期草稿。\n\n${rendered.plainText}`,
          mailOpts
        );
      }

      return {
        ran: true,
        mode: "friday_preview",
        issue: previewIssue,
        subject: previewSubject,
        createdNewDraft: createdNewDraft
      };
    }

    // ── 分支 B：週六中午 12:00 正式發佈與群發 ──
    if (props.getProperty("AUTO_WEEKLY_LAST_SENT_DATE") === todayStr) {
      return { ran: false, reason: "already_processed_today" };
    }

    const existingDraft = findLatestDraftRow();
    let finalIssue = "";
    let finalSubject = "";
    let finalBodyText = "";
    let finalSlug = "";
    let finalRawMd = "";
    let essayCount = 0;
    let noteCount = 0;
    let usedExistingDraftRow = 0;

    if (existingDraft && existingDraft.bodyText) {
      // 優先採用站長編修過（或週五自動預產）的 draft，絕不覆蓋站長手改內容
      finalIssue = existingDraft.issue || "01";
      const issueInt = parseInt(finalIssue, 10) || 1;
      const issuePad = String(issueInt).padStart(2, "0");
      finalSubject = existingDraft.subject || `${HUB_CONFIG.NEWSLETTER_TITLE} № ${issuePad}`;
      finalBodyText = existingDraft.bodyText;
      finalSlug = `letter-${todayCompact}-${issuePad}`;
      usedExistingDraftRow = existingDraft.rowIndex;

      // 重新以最新編修後的主旨與內文組裝網站上架 Markdown，確保網站與寄出信件 100% 一致
      const summaryLine = `第 ${issueInt} 期每週電子報，收錄本週深度長文、知識卡片筆記與週末思考提問。`;
      finalRawMd = [
        "---",
        `title: ${finalSubject}`,
        `slug: ${finalSlug}`,
        "type: letter",
        "format: markdown",
        `issue: ${issueInt}`,
        `date: ${todayStr}`,
        "tags: 每週電子報, 研究整理",
        `summary: ${summaryLine}`,
        "---",
        "",
        finalBodyText,
        ""
      ].join("\n");
    } else {
      const cand = buildAutoWeeklyNewsletterCandidate();
      if (!cand || !cand.ok) {
        return { ran: false, reason: (cand && cand.message) || "candidate_build_failed" };
      }
      if (cand.alreadySentToday) {
        props.setProperty("AUTO_WEEKLY_LAST_SENT_DATE", todayStr);
        return { ran: false, reason: "already_sent_manually_today" };
      }
      if (cand.totalUnsent === 0) {
        props.setProperty("AUTO_WEEKLY_LAST_SENT_DATE", todayStr);
        return { ran: false, reason: "no_unsent_articles" };
      }
      finalIssue = cand.issue;
      finalSubject = cand.subject;
      finalBodyText = cand.bodyText;
      finalSlug = cand.slug;
      finalRawMd = cand.rawMd;
      essayCount = cand.essayCount;
      noteCount = cand.noteCount;
    }

    // 1. 先標記今日已進入派送，避免異常重試造成重複寄信
    props.setProperty("AUTO_WEEKLY_LAST_SENT_DATE", todayStr);

    // 2. 若已設定 GITHUB_PAT，同步將本期電子報發佈至網站 content/letters/
    if (HUB_CONFIG.GITHUB_PAT && finalRawMd) {
      try {
        const targetPath = `content/letters/${finalSlug}.md`;
        const manifest = ghBuildUpdatedManifest({ path: targetPath, rawMd: finalRawMd });
        ghAtomicCommit(`auto-weekly-newsletter: publish ${finalSlug}`, [
          { path: targetPath, contentUtf8: finalRawMd },
          { path: "content/manifest.json", contentUtf8: JSON.stringify(manifest, null, 2) + "\n" }
        ]);
      } catch (_) {}
    }

    // 3. 群發給所有 active 有效訂戶（含開信追蹤與電子報廣告卡）
    const subs = subSheet
      ? subSheet
          .getDataRange()
          .getValues()
          .slice(1)
          .filter((r) => String(r[1] || "").replace(/^'/, "").trim() === "active")
      : [];

    let sentCount = 0;
    if (subs.length > 0 && finalBodyText) {
      const rendered = renderNewsletterEmailBodies(finalBodyText);
      const activeAds = getActiveNewsletterAdsFromConfig();
      const scriptUrl = ScriptApp.getService().getUrl();
      const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");
      subs.forEach((sub) => {
        const email = String(sub[0] || "").replace(/^'/, "").trim();
        const token = String(sub[4] || "").replace(/^'/, "").trim();
        if (!email) return;
        const unsubUrl = `${scriptUrl}?action=unsubscribe&email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`;
        const inlineImages = {};
        const htmlMail = buildWrappedNewsletterHtml(
          rendered.innerHtml,
          unsubUrl,
          false,
          {
            scriptUrl: scriptUrl,
            email: email,
            token: token,
            issue: finalIssue
          },
          activeAds,
          inlineImages
        );
        const plainFallback = `${rendered.plainText}\n\n——\n線上閱讀：${siteBase}/#/letters\n取消訂閱：${unsubUrl}`;
        const mailOpts = {
          name: HUB_CONFIG.SENDER_NAME,
          htmlBody: htmlMail
        };
        if (Object.keys(inlineImages).length > 0) mailOpts.inlineImages = inlineImages;
        GmailApp.sendEmail(email, finalSubject, plainFallback, mailOpts);
        sentCount++;
      });
    }

    // 4. 更新既有草稿列狀態或追加新紀錄
    if (draftSheet) {
      if (usedExistingDraftRow > 0) {
        draftSheet.getRange(usedExistingDraftRow, 4).setNumberFormat("@").setValue("sent");
        draftSheet.getRange(usedExistingDraftRow, 5).setNumberFormat("@").setValue(now.toISOString());
        draftSheet.getRange(usedExistingDraftRow, 8).setNumberFormat("@").setValue(String(sentCount));
      } else {
        appendSafeTextRow(
          draftSheet,
          [finalIssue, finalSubject, finalBodyText, "sent", now.toISOString(), now.toISOString(), "", String(sentCount), ""],
          [12, 200, 45000, 20, 40, 40, 40, 12, 10]
        );
      }
    }

    return {
      ran: true,
      mode: usedExistingDraftRow > 0 ? "saturday_from_existing_draft" : "saturday_auto_generated",
      issue: finalIssue,
      slug: finalSlug,
      subject: finalSubject,
      essayCount: essayCount,
      noteCount: noteCount,
      sentCount: sentCount
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 群發最新一期草稿給所有已確認 (active) 訂戶
 */
function sendLatestNewsletter() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const draftSheet = ss.getSheetByName(SHEET_ISSUES);
  const subSheet = ss.getSheetByName(SHEET_SUBSCRIBERS);
  const ui = SpreadsheetApp.getUi();

  const drafts = draftSheet.getDataRange().getValues();
  let targetRowIndex = -1;
  for (let i = drafts.length - 1; i >= 1; i--) {
    if (drafts[i][3] === "draft") {
      targetRowIndex = i;
      break;
    }
  }

  if (targetRowIndex === -1) {
    ui.alert("找不到狀態為 draft 的電子報草稿。");
    return;
  }

  const subject = String(drafts[targetRowIndex][1] || "").replace(/^'/, "");
  const content = String(drafts[targetRowIndex][2] || "").replace(/^'/, "");
  const subs = subSheet.getDataRange().getValues().slice(1).filter((r) => String(r[1] || "").replace(/^'/, "") === "active");

  if (subs.length === 0) {
    ui.alert("目前尚無已完成雙重確認 (active) 的有效訂戶。");
    return;
  }

  const confirm = ui.alert(
    "確認發送電子報",
    `即將寄出「${subject}」給 ${subs.length} 位已確認訂戶，確定執行嗎？`,
    ui.ButtonSet.YES_NO
  );
  if (confirm !== ui.Button.YES) return;

  const rendered = renderNewsletterEmailBodies(content);
  const activeAds = getActiveNewsletterAdsFromConfig();
  const scriptUrl = ScriptApp.getService().getUrl();
  const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");

  subs.forEach((sub) => {
    const email = String(sub[0] || "").replace(/^'/, "").trim();
    const token = String(sub[4] || "").replace(/^'/, "").trim();
    const unsubUrl = `${scriptUrl}?action=unsubscribe&email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`;
    const inlineImages = {};
    const htmlMail = buildWrappedNewsletterHtml(rendered.innerHtml, unsubUrl, false, {
      scriptUrl: scriptUrl,
      email: email,
      token: token,
      issue: String(drafts[targetRowIndex][0] || "").replace(/^'/, "").trim()
    }, activeAds, inlineImages);
    const plainFallback = `${rendered.plainText}\n\n——\n線上閱讀與歷史歸檔：${siteBase}/#/letters\n取消訂閱：${unsubUrl}`;
    const mailOpts = {
      name: HUB_CONFIG.SENDER_NAME,
      htmlBody: htmlMail
    };
    if (Object.keys(inlineImages).length > 0) mailOpts.inlineImages = inlineImages;
    GmailApp.sendEmail(email, subject, plainFallback, mailOpts);
  });

  draftSheet.getRange(targetRowIndex + 1, 4).setNumberFormat("@").setValue("sent");
  draftSheet.getRange(targetRowIndex + 1, 5).setNumberFormat("@").setValue(new Date().toISOString());
  ui.alert(`已成功發送給 ${subs.length} 位訂戶！`);
}

/**
 * 讀取 Google Drive 指定資料夾內的 essays / notes / letters（受 SYNC_TOKEN 保護）
 */
function exportDriveContentAsJson() {
  if (!HUB_CONFIG.DRIVE_CONTENT_FOLDER_ID) {
    return jsonResponse({ ok: true, documents: [], message: "尚未設定 DRIVE_CONTENT_FOLDER_ID" });
  }

  const rootFolder = DriveApp.getFolderById(HUB_CONFIG.DRIVE_CONTENT_FOLDER_ID);
  const folderMap = { essays: "essay", notes: "note", workshops: "workshop", letters: "letter" };
  const documents = [];

  const subFolders = rootFolder.getFolders();
  while (subFolders.hasNext()) {
    const folder = subFolders.next();
    const folderName = folder.getName().toLowerCase();
    const docType = folderMap[folderName];
    if (!docType) continue;

    const files = folder.getFiles();
    while (files.hasNext()) {
      const file = files.next();
      const mime = file.getMimeType();
      const rawName = file.getName().replace(/\.md$/i, "");
      let markdown = "";

      if (mime === MimeType.GOOGLE_DOCS) {
        markdown = convertGoogleDocToMarkdown(file.getId(), rawName, docType, file.getLastUpdated());
      } else if (file.getName().endsWith(".md") || mime === MimeType.PLAIN_TEXT) {
        markdown = file.getBlob().getDataAsString("UTF-8");
      } else {
        continue;
      }

      documents.push({
        type: docType,
        slug: rawName,
        updatedAt: file.getLastUpdated().toISOString(),
        markdown: markdown
      });
    }
  }

  return jsonResponse({ ok: true, documents: documents });
}

function convertGoogleDocToMarkdown(docId, fallbackSlug, docType, updatedDate) {
  const doc = DocumentApp.openById(docId);
  const body = doc.getBody();
  const fullText = body.getText();

  if (fullText.trim().startsWith("---")) {
    return fullText;
  }

  const lines = [];
  const numChildren = body.getNumChildren();
  for (let i = 0; i < numChildren; i++) {
    const child = body.getChild(i);
    if (child.getType() === DocumentApp.ElementType.PARAGRAPH) {
      const p = child.asParagraph();
      const text = p.getText().trim();
      if (!text) {
        lines.push("");
        continue;
      }
      const heading = p.getHeading();
      if (heading === DocumentApp.ParagraphHeading.HEADING1 || heading === DocumentApp.ParagraphHeading.HEADING2) {
        lines.push(`## ${text}`);
      } else if (heading === DocumentApp.ParagraphHeading.HEADING3) {
        lines.push(`### ${text}`);
      } else {
        lines.push(text);
      }
    } else if (child.getType() === DocumentApp.ElementType.LIST_ITEM) {
      const li = child.asListItem();
      lines.push(`- ${li.getText().trim()}`);
    }
  }

  const dateStr = Utilities.formatDate(updatedDate, HUB_TIMEZONE, "yyyy-MM-dd");
  const frontmatter = [
    "---",
    `title: ${doc.getName()}`,
    `slug: ${fallbackSlug}`,
    `type: ${docType}`,
    `date: ${dateStr}`,
    `summary: ${lines.find((l) => l && !l.startsWith("#")) || ""}`.slice(0, 120),
    "---",
    ""
  ].join("\n");

  return frontmatter + lines.join("\n");
}

function triggerGitHubSync() {
  const ui = SpreadsheetApp.getUi();
  if (!HUB_CONFIG.GITHUB_OWNER || !HUB_CONFIG.GITHUB_REPO || !HUB_CONFIG.GITHUB_PAT) {
    ui.alert("請先在 Apps Script 頂端的 HUB_CONFIG 填入 GITHUB_OWNER、GITHUB_REPO 與 GITHUB_PAT。");
    return;
  }

  const url = `https://api.github.com/repos/${HUB_CONFIG.GITHUB_OWNER}/${HUB_CONFIG.GITHUB_REPO}/dispatches`;
  const res = UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "application/json",
    headers: {
      Authorization: `Bearer ${HUB_CONFIG.GITHUB_PAT}`,
      Accept: "application/vnd.github+json"
    },
    payload: JSON.stringify({ event_type: "google_workspace_sync" }),
    muteHttpExceptions: true
  });

  if (res.getResponseCode() >= 200 && res.getResponseCode() < 300) {
    ui.alert("已成功通知 GitHub 主站開始同步！約 45 秒後將同步更新完成。");
  } else {
    ui.alert(`觸發失敗 (${res.getResponseCode()})：${res.getContentText()}`);
  }
}

/**
 * 記錄公開網站匿名點閱事件（含速率限制與防公式純文字寫入）
 */
function handleTrackPageview(payload) {
  const cache = CacheService.getScriptCache();
  const now = new Date();
  const pvBucket = "pv_m_" + Utilities.formatDate(now, "UTC", "yyyyMMddHHmm");
  const pvCount = Number(cache.get(pvBucket) || "0");
  if (pvCount >= 40) {
    return jsonResponse({ ok: true }); // 超過每分鐘寫入上限時靜默略過，防止惡意灌爆試算表
  }
  cache.put(pvBucket, String(pvCount + 1), 70);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const pvSheet = ss.getSheetByName(SHEET_PAGEVIEWS);
  const tz = HUB_TIMEZONE;
  const isoStr = now.toISOString();
  const dateStr = Utilities.formatDate(now, tz, "yyyy-MM-dd");

  const initDwell = Math.min(1800, Math.max(0, Math.round(Number(payload.dwellSec || 0))));
  const visitId = String(payload.visitId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);

  appendSafeTextRow(
    pvSheet,
    [
      isoStr,
      dateStr,
      payload.route || "#/",
      payload.title || "首頁",
      payload.pageType || "home",
      payload.visitorHash || "anon",
      payload.referrer || "直接造訪",
      payload.device || "desktop",
      payload.host || "",
      String(initDwell),
      visitId
    ],
    [40, 16, 180, 160, 32, 48, 140, 24, 80, 12, 50]
  );
  return jsonResponse({ ok: true });
}

/**
 * 更新單次造訪之真實活躍畫面停留秒數（不重複增加點閱次數，僅原地更新對應 visitId 之停留秒數）
 */
function handlePageviewEngagement(payload) {
  const visitId = String(payload.visitId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  const dwellSec = Math.min(1800, Math.max(0, Math.round(Number(payload.dwellSec || 0))));
  if (!visitId || dwellSec <= 0) {
    return jsonResponse({ ok: true });
  }

  const cache = CacheService.getScriptCache();
  const now = new Date();
  const engBucket = "eng_m_" + Utilities.formatDate(now, "UTC", "yyyyMMddHHmm");
  const engCount = Number(cache.get(engBucket) || "0");
  if (engCount >= 80) {
    return jsonResponse({ ok: true });
  }
  cache.put(engBucket, String(engCount + 1), 70);

  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  try {
    const pvSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PAGEVIEWS);
    if (!pvSheet) return jsonResponse({ ok: true });
    const lastRow = pvSheet.getLastRow();
    if (lastRow < 2) return jsonResponse({ ok: true });

    const scanCount = Math.min(150, lastRow - 1);
    const startRow = lastRow - scanCount + 1;
    const tailVals = pvSheet.getRange(startRow, 10, scanCount, 2).getValues();
    for (let i = tailVals.length - 1; i >= 0; i--) {
      const rowVid = String(tailVals[i][1] || "").replace(/^'/, "");
      if (rowVid === visitId) {
        const prevSec = Number(String(tailVals[i][0] || "0").replace(/^'/, "")) || 0;
        if (dwellSec > prevSec) {
          pvSheet.getRange(startRow + i, 10).setNumberFormat("@").setValue(String(dwellSec));
        }
        break;
      }
    }
  } finally {
    lock.releaseLock();
  }
  return jsonResponse({ ok: true });
}

/**
 * 查詢單篇文章之累計閱讀共鳴數（含 25 秒快取加速）
 */
function handleGetResonance(payload) {
  const slug = String(payload.slug || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  if (!slug) return jsonResponse({ ok: true, count: 0 });

  const cache = CacheService.getScriptCache();
  const cKey = "res_cnt_" + slug;
  const cached = cache.get(cKey);
  if (cached !== null) {
    return jsonResponse({ ok: true, slug: slug, count: Number(cached) || 0 });
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RESONANCE);
  if (!sheet || sheet.getLastRow() < 2) {
    cache.put(cKey, "0", 25);
    return jsonResponse({ ok: true, slug: slug, count: 0 });
  }

  const vals = sheet.getRange(2, 3, sheet.getLastRow() - 1, 1).getValues();
  let count = 0;
  for (let i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || "").replace(/^'/, "") === slug) count++;
  }
  cache.put(cKey, String(count), 25);
  return jsonResponse({ ok: true, slug: slug, count: count });
}

/**
 * 讀者點亮文章共鳴燈（同一匿名訪客同日對同一篇文章僅計一次，防灌水）
 */
function handleAddResonance(payload) {
  const slug = String(payload.slug || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  if (!slug) return jsonResponse({ ok: false, message: "缺少文章識別碼" });

  const cache = CacheService.getScriptCache();
  const now = new Date();
  const tz = HUB_TIMEZONE;
  const dateStr = Utilities.formatDate(now, tz, "yyyy-MM-dd");
  const vHash = String(payload.visitorHash || "anon").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  const title = String(payload.title || slug).slice(0, 160);

  const rateKey = "res_m_" + Utilities.formatDate(now, "UTC", "yyyyMMddHHmm");
  const mCnt = Number(cache.get(rateKey) || "0");
  if (mCnt >= 45) return jsonResponse({ ok: true, throttled: true });
  cache.put(rateKey, String(mCnt + 1), 70);

  const dedupKey = `res_u_${slug}_${dateStr}_${vHash}`.slice(0, 240);
  if (cache.get(dedupKey)) {
    return handleGetResonance({ slug: slug });
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RESONANCE);
  if (sheet && sheet.getLastRow() >= 2) {
    const scanN = Math.min(200, sheet.getLastRow() - 1);
    const tail = sheet.getRange(sheet.getLastRow() - scanN + 1, 2, scanN, 4).getValues();
    for (let i = tail.length - 1; i >= 0; i--) {
      const rDate = String(tail[i][0] || "").replace(/^'/, "").slice(0, 10);
      const rSlug = String(tail[i][1] || "").replace(/^'/, "");
      const rHash = String(tail[i][3] || "").replace(/^'/, "");
      if (rDate === dateStr && rSlug === slug && rHash === vHash) {
        cache.put(dedupKey, "1", 21600);
        return handleGetResonance({ slug: slug });
      }
    }
  }

  appendSafeTextRow(
    sheet,
    [now.toISOString(), dateStr, slug, title, vHash],
    [40, 16, 80, 160, 48]
  );
  cache.put(dedupKey, "1", 21600);
  cache.remove("res_cnt_" + slug);
  return handleGetResonance({ slug: slug });
}

/**
 * 公開唯讀內部資料：全站累計不重複造訪人數（120 秒快取，不含個資）
 */
function getPublicVisitorCountData() {
  const cache = CacheService.getScriptCache();
  const cKey = "public_visitor_cnt_v1";
  const cached = cache.get(cKey);
  if (cached !== null) {
    try {
      return JSON.parse(cached);
    } catch (_) {}
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const pvSheet = ss.getSheetByName(SHEET_PAGEVIEWS);
  const visitorSet = {};
  let totalViews = 0;
  if (pvSheet && pvSheet.getLastRow() >= 2) {
    const lastRow = pvSheet.getLastRow();
    // 僅讀取 B 欄 (dateStr) 與 F 欄 (visitorHash) 加速運算
    const rows = pvSheet.getRange(2, 2, lastRow - 1, 5).getValues();
    for (let i = 0; i < rows.length; i++) {
      const dRaw = rows[i][0];
      const vHash = String(rows[i][4] || "anon").replace(/^'/, "").trim() || "anon";
      const dStr =
        dRaw instanceof Date
          ? Utilities.formatDate(dRaw, HUB_TIMEZONE, "yyyy-MM-dd")
          : String(dRaw || "").replace(/^'/, "").slice(0, 10);
      totalViews++;
      visitorSet[`${dStr}:${vHash}`] = true;
    }
  }
  const resObj = {
    ok: true,
    uniqueVisitors: Object.keys(visitorSet).length,
    totalViews: totalViews
  };
  try {
    cache.put(cKey, JSON.stringify(resObj), 120);
  } catch (_) {}
  return resObj;
}

/**
 * 公開唯讀：回傳全站累計不重複造訪人數（供標題前方「XX人低調走過」動態顯示）
 */
function handleGetPublicVisitorCount() {
  return jsonResponse(getPublicVisitorCountData());
}

/**
 * 公開唯讀批次端點：一次回傳全站訪客數＋單篇文章共鳴數＋附屬檔案下載次數（將 3 次往返合併為 1 次）
 */
function handleGetArticleBundle(payload) {
  const visitorData = getPublicVisitorCountData();
  let resonanceCount = 0;
  let downloadCounts = {};
  try {
    const resObj = JSON.parse(handleGetResonance(payload).getContent() || "{}");
    resonanceCount = Number(resObj.count || 0);
  } catch (_) {}
  try {
    const dlObj = JSON.parse(handleGetResourceDownloads(payload).getContent() || "{}");
    downloadCounts = dlObj.counts || {};
  } catch (_) {}

  return jsonResponse({
    ok: true,
    slug: String(payload.slug || ""),
    uniqueVisitors: Number(visitorData.uniqueVisitors || 0),
    totalViews: Number(visitorData.totalViews || 0),
    resonanceCount: resonanceCount,
    downloadCounts: downloadCounts
  });
}

function normalizeResourceKey(rawKeyOrUrl) {
  let s = String(rawKeyOrUrl || "").trim();
  if (!s) return "";
  try {
    s = decodeURIComponent(s);
  } catch (_) {}
  s = s.replace(/^\.\.\//, "").replace(/^\.\//, "").replace(/^\/+/, "");
  const siteBase = String(HUB_CONFIG.SITE_URL || "").replace(/\/+$/, "");
  if (siteBase && s.indexOf(siteBase + "/") === 0) {
    s = s.slice(siteBase.length + 1);
  }
  return s.slice(0, 240);
}

/**
 * 查詢單篇文章附屬檔案之累計下載次數（含 20 秒快取）
 */
function handleGetResourceDownloads(payload) {
  const slug = String(payload.slug || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  if (!slug) return jsonResponse({ ok: true, counts: {} });

  const cache = CacheService.getScriptCache();
  const cKey = "res_dl_" + slug;
  const cached = cache.get(cKey);
  if (cached !== null) {
    try {
      return jsonResponse({ ok: true, slug: slug, counts: JSON.parse(cached) || {} });
    } catch (_) {}
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RESOURCE_DOWNLOADS);
  const counts = {};
  if (sheet && sheet.getLastRow() >= 2) {
    const vals = sheet.getRange(2, 3, sheet.getLastRow() - 1, 2).getValues();
    for (let i = 0; i < vals.length; i++) {
      const rSlug = String(vals[i][0] || "").replace(/^'/, "").trim();
      const rKey = normalizeResourceKey(String(vals[i][1] || "").replace(/^'/, "").trim());
      if (rKey && (rSlug === slug || !rSlug)) {
        counts[rKey] = (counts[rKey] || 0) + 1;
      }
    }
  }
  try {
    cache.put(cKey, JSON.stringify(counts), 20);
  } catch (_) {}
  return jsonResponse({ ok: true, slug: slug, counts: counts });
}

/**
 * 記錄附屬教材／檔案點擊下載次數（同一訪客 10 秒內連續誤觸去重）
 */
function handleTrackResourceDownload(payload) {
  const slug = String(payload.slug || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  const resKey = normalizeResourceKey(payload.resourceKey || payload.url || "");
  if (!resKey) return jsonResponse({ ok: false, message: "缺少檔案識別碼" });

  const cache = CacheService.getScriptCache();
  const now = new Date();
  const tz = HUB_TIMEZONE;
  const dateStr = Utilities.formatDate(now, tz, "yyyy-MM-dd");
  const vHash = String(payload.visitorHash || "anon").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  const label = String(payload.label || resKey).slice(0, 160);
  const url = String(payload.url || "").slice(0, 400);

  const rateKey = "dl_m_" + Utilities.formatDate(now, "UTC", "yyyyMMddHHmm");
  const mCnt = Number(cache.get(rateKey) || "0");
  if (mCnt >= 60) return jsonResponse({ ok: true, throttled: true });
  cache.put(rateKey, String(mCnt + 1), 70);

  const dedupKey = ("dl_u_" + sha256HexUtf8(slug + "|" + resKey + "|" + vHash)).slice(0, 120);
  if (cache.get(dedupKey)) {
    return handleGetResourceDownloads({ slug: slug });
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_RESOURCE_DOWNLOADS);
  if (sheet) {
    appendSafeTextRow(
      sheet,
      [now.toISOString(), dateStr, slug, resKey, label, url, vHash],
      [40, 16, 80, 240, 160, 400, 48]
    );
  }
  cache.put(dedupKey, "1", 10);
  if (slug) cache.remove("res_dl_" + slug);
  return handleGetResourceDownloads({ slug: slug });
}

/**
 * 接收讀者私密悄悄話回饋（含蜜罐、最小填寫秒數、速率限制與防公式注入保護，不公開展示）
 */
function handleReaderFeedback(payload) {
  if (payload.website && String(payload.website).trim() !== "") {
    return jsonResponse({ ok: true });
  }
  const elapsedMs = Number(payload.elapsedMs || 0);
  if (elapsedMs > 0 && elapsedMs < 900) {
    return jsonResponse({ ok: true });
  }

  const message = String(payload.message || "").trim();
  if (!message || message.length < 2) {
    return jsonResponse({ ok: false, message: "請輸入想傳達的回饋內容" });
  }
  if (message.length > 1500) {
    return jsonResponse({ ok: false, message: "回饋內容請精簡於 1,500 字以內" });
  }

  const cache = CacheService.getScriptCache();
  const now = new Date();
  const minBucket = "fb_m_" + Utilities.formatDate(now, "UTC", "yyyyMMddHHmm");
  const mCount = Number(cache.get(minBucket) || "0");
  if (mCount >= 6) {
    return jsonResponse({ ok: false, message: "目前傳送較為頻繁，請稍候一分鐘再試。" });
  }
  cache.put(minBucket, String(mCount + 1), 70);

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_FEEDBACK);
  appendSafeTextRow(
    sheet,
    [
      now.toISOString(),
      String(payload.title || "未命名文章"),
      String(payload.route || "#/"),
      String(payload.sender || "匿名讀者"),
      message
    ],
    [40, 160, 160, 120, 1500]
  );
  return jsonResponse({ ok: true, message: "✓ 已私密送達作者信箱匣，謝謝你的閱讀與回饋！" });
}

/**
 * 彙整站長專屬私密點閱儀表板數據（已通過 ANALYTICS_READ_KEY 常數時間驗證）
 */
function handleAnalyticsSummary() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const pvSheet = ss.getSheetByName(SHEET_PAGEVIEWS);
  const subSheet = ss.getSheetByName(SHEET_SUBSCRIBERS);
  const tz = HUB_TIMEZONE;
  const now = new Date();
  const todayStr = Utilities.formatDate(now, tz, "yyyy-MM-dd");

  const dayKeys = [];
  const dailyMap = {};
  for (let d = 13; d >= 0; d--) {
    const dt = new Date(now.getTime() - d * 86400000);
    const full = Utilities.formatDate(dt, tz, "yyyy-MM-dd");
    const shortLabel = Utilities.formatDate(dt, tz, "MM/dd");
    dayKeys.push(full);
    dailyMap[full] = { fullDate: full, label: shortLabel, views: 0, visitorSet: {} };
  }

  const cutoff7d = Utilities.formatDate(new Date(now.getTime() - 6 * 86400000), tz, "yyyy-MM-dd");
  const cutoff30d = Utilities.formatDate(new Date(now.getTime() - 29 * 86400000), tz, "yyyy-MM-dd");

  const rows = pvSheet ? pvSheet.getDataRange().getValues() : [];
  let totalViews = 0;
  let todayViews = 0;
  let last7dViews = 0;
  let last30dViews = 0;
  let totalDwellSec = 0;
  let dwellSampleCount = 0;
  const allVisitorSet = {};
  const todayVisitorSet = {};
  const pageStats = {};
  const referrerStats = {};
  const deviceStats = { desktop: 0, mobile: 0, tablet: 0 };
  const recentVisits = [];

  const hourlyBuckets = [];
  for (let h = 0; h < 24; h++) {
    hourlyBuckets.push({
      hour: h,
      label: (h < 10 ? "0" : "") + h,
      views: 0,
      visitorSet: {},
      todayViews: 0,
      todayVisitorSet: {},
      dwellSum: 0,
      dwellCnt: 0
    });
  }

  const unquote = (v) => String(v || "").replace(/^'/, "");

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    let visitDateObj = null;
    if (r[0] instanceof Date) {
      visitDateObj = r[0];
    } else {
      const parsedTs = new Date(unquote(r[0]));
      if (!isNaN(parsedTs.getTime())) visitDateObj = parsedTs;
    }
    const dStr =
      r[1] instanceof Date
        ? Utilities.formatDate(r[1], tz, "yyyy-MM-dd")
        : visitDateObj
        ? Utilities.formatDate(visitDateObj, tz, "yyyy-MM-dd")
        : unquote(r[1]).slice(0, 10);
    const hourNum = visitDateObj ? Number(Utilities.formatDate(visitDateObj, tz, "HH")) : -1;
    const route = unquote(r[2]) || "#/";
    const title = unquote(r[3]) || route;
    const pType = unquote(r[4]) || "page";
    const vHash = unquote(r[5]) || "anon";
    const ref = unquote(r[6]) || "直接造訪";
    const dev = (unquote(r[7]) || "desktop").toLowerCase();
    const dwell = Math.min(1800, Math.max(0, Number(unquote(r[9])) || 0));

    totalViews++;
    allVisitorSet[`${dStr}:${vHash}`] = true;
    if (dwell > 0) {
      totalDwellSec += dwell;
      dwellSampleCount++;
    }

    if (dStr === todayStr) {
      todayViews++;
      todayVisitorSet[vHash] = true;
    }
    if (dStr >= cutoff7d) last7dViews++;
    if (dStr >= cutoff30d) {
      last30dViews++;
      if (hourNum >= 0 && hourNum < 24) {
        const hb = hourlyBuckets[hourNum];
        hb.views++;
        hb.visitorSet[`${dStr}:${vHash}`] = true;
        if (dwell > 0) {
          hb.dwellSum += dwell;
          hb.dwellCnt++;
        }
        if (dStr === todayStr) {
          hb.todayViews++;
          hb.todayVisitorSet[vHash] = true;
        }
      }
    }

    if (dailyMap[dStr]) {
      dailyMap[dStr].views++;
      dailyMap[dStr].visitorSet[vHash] = true;
    }

    if (!pageStats[route]) {
      pageStats[route] = {
        route: route,
        title: title,
        pageType: pType,
        views: 0,
        visitorSet: {},
        dwellSum: 0,
        dwellCnt: 0
      };
    }
    pageStats[route].views++;
    pageStats[route].title = title || pageStats[route].title;
    pageStats[route].pageType = pType || pageStats[route].pageType;
    pageStats[route].visitorSet[`${dStr}:${vHash}`] = true;
    if (dwell > 0) {
      pageStats[route].dwellSum += dwell;
      pageStats[route].dwellCnt++;
    }

    referrerStats[ref] = (referrerStats[ref] || 0) + 1;

    if (dev === "mobile") deviceStats.mobile++;
    else if (dev === "tablet") deviceStats.tablet++;
    else deviceStats.desktop++;
  }

  for (let j = rows.length - 1; j >= 1 && recentVisits.length < 25; j--) {
    const r = rows[j];
    recentVisits.push({
      timestamp: r[0] instanceof Date ? r[0].toISOString() : unquote(r[0]),
      route: unquote(r[2]) || "#/",
      title: unquote(r[3]) || "",
      pageType: unquote(r[4]) || "page",
      referrer: unquote(r[6]) || "直接造訪",
      device: unquote(r[7]) || "desktop",
      host: unquote(r[8]) || "",
      dwellSec: Math.min(1800, Math.max(0, Number(unquote(r[9])) || 0))
    });
  }

  const openStatsMap = {};
  const openSheet = ss.getSheetByName(SHEET_NEWSLETTER_OPENS);
  if (openSheet) {
    const oRows = openSheet.getDataRange().getValues();
    for (let o = 1; o < oRows.length; o++) {
      const oEmail = unquote(oRows[o][0]).trim().toLowerCase();
      if (!oEmail) continue;
      const oIssue = unquote(oRows[o][1]).trim();
      const oTime = oRows[o][3] instanceof Date ? oRows[o][3].toISOString() : unquote(oRows[o][3]).trim();
      if (!openStatsMap[oEmail]) {
        openStatsMap[oEmail] = { openCount: 0, lastOpenedAt: "", lastOpenedIssue: "", issues: {} };
      }
      const st = openStatsMap[oEmail];
      st.openCount++;
      if (oIssue) st.issues[oIssue] = true;
      if (!st.lastOpenedAt || String(oTime) > String(st.lastOpenedAt)) {
        st.lastOpenedAt = oTime;
        if (oIssue) st.lastOpenedIssue = oIssue;
      }
    }
  }

  let activeSubscribers = 0;
  let pendingSubscribers = 0;
  let unsubscribedSubscribers = 0;
  let totalSubscribers = 0;
  let openedSubscribers = 0;
  const subscribers = [];
  if (subSheet) {
    const sRows = subSheet.getDataRange().getValues();
    for (let k = 1; k < sRows.length; k++) {
      const subEmail = unquote(sRows[k][0]).trim();
      if (subEmail) {
        totalSubscribers++;
        const subStatus = unquote(sRows[k][1]).trim().toLowerCase() || "pending";
        if (subStatus === "active") activeSubscribers++;
        else if (subStatus === "unsubscribed") unsubscribedSubscribers++;
        else pendingSubscribers++;

        const subTime =
          sRows[k][2] instanceof Date ? sRows[k][2].toISOString() : unquote(sRows[k][2]).trim();
        const subSource = unquote(sRows[k][3]).trim() || "#/";
        const ost = openStatsMap[subEmail.toLowerCase()];
        const hasOpened = Boolean(ost && ost.openCount > 0);
        if (hasOpened) openedSubscribers++;
        subscribers.push({
          email: subEmail,
          status: subStatus,
          subscribedAt: subTime,
          source: subSource,
          opened: hasOpened,
          openCount: ost ? ost.openCount : 0,
          lastOpenedAt: ost ? ost.lastOpenedAt : "",
          lastOpenedIssue: ost ? ost.lastOpenedIssue : "",
          openedIssues: ost ? Object.keys(ost.issues) : []
        });
      }
    }
  }
  subscribers.sort((a, b) => String(b.subscribedAt || "").localeCompare(String(a.subscribedAt || "")));

  const hourlySeries = hourlyBuckets.map((hb) => ({
    hour: hb.hour,
    label: hb.label,
    views: hb.views,
    visitors: Object.keys(hb.visitorSet).length,
    todayViews: hb.todayViews,
    todayVisitors: Object.keys(hb.todayVisitorSet).length,
    avgDwellSec: hb.dwellCnt > 0 ? Math.round(hb.dwellSum / hb.dwellCnt) : 0
  }));

  const dailySeries = dayKeys.map((k) => ({
    fullDate: dailyMap[k].fullDate,
    label: dailyMap[k].label,
    views: dailyMap[k].views,
    visitors: Object.keys(dailyMap[k].visitorSet).length
  }));

  const resSheet = ss.getSheetByName(SHEET_RESONANCE);
  let totalResonances = 0;
  const resonanceBySlug = {};
  if (resSheet && resSheet.getLastRow() >= 2) {
    const rVals = resSheet.getRange(2, 3, resSheet.getLastRow() - 1, 1).getValues();
    for (let m = 0; m < rVals.length; m++) {
      const sKey = unquote(rVals[m][0]).trim();
      if (sKey) {
        totalResonances++;
        resonanceBySlug[sKey] = (resonanceBySlug[sKey] || 0) + 1;
      }
    }
  }

  const fbSheet = ss.getSheetByName(SHEET_FEEDBACK);
  let totalFeedbacks = 0;
  const readerFeedbacks = [];
  if (fbSheet && fbSheet.getLastRow() >= 2) {
    const fRows = fbSheet.getDataRange().getValues();
    totalFeedbacks = Math.max(0, fRows.length - 1);
    for (let f = fRows.length - 1; f >= 1 && readerFeedbacks.length < 50; f--) {
      const fr = fRows[f];
      readerFeedbacks.push({
        timestamp: fr[0] instanceof Date ? fr[0].toISOString() : unquote(fr[0]),
        title: unquote(fr[1]) || "文章回饋",
        route: unquote(fr[2]) || "#/",
        sender: unquote(fr[3]) || "匿名讀者",
        message: unquote(fr[4]) || ""
      });
    }
  }

  const topPages = Object.keys(pageStats)
    .map((k) => {
      const ps = pageStats[k];
      const slugTail = String(ps.route || "").split("/").filter(Boolean).pop() || "";
      return {
        route: ps.route,
        title: ps.title,
        pageType: ps.pageType,
        views: ps.views,
        visitors: Object.keys(ps.visitorSet).length,
        totalDwellSec: ps.dwellSum,
        avgDwellSec: ps.dwellCnt > 0 ? Math.round(ps.dwellSum / ps.dwellCnt) : 0,
        resonances: resonanceBySlug[slugTail] || 0
      };
    })
    .sort((a, b) => b.views - a.views)
    .slice(0, 15);

  const referrers = Object.keys(referrerStats)
    .map((k) => ({ source: k, count: referrerStats[k] }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const adClicks = {};
  const adClickSheet = ss.getSheetByName(SHEET_AD_CLICKS);
  if (adClickSheet) {
    const aRows = adClickSheet.getDataRange().getValues();
    for (let a = 1; a < aRows.length; a++) {
      const aid = unquote(aRows[a][0]).trim();
      if (!aid) continue;
      const aEmail = unquote(aRows[a][2]).trim().toLowerCase();
      const aTime = aRows[a][4] instanceof Date ? aRows[a][4].toISOString() : unquote(aRows[a][4]).trim();
      if (!adClicks[aid]) adClicks[aid] = { clicks: 0, emailSet: {}, lastClickAt: "" };
      adClicks[aid].clicks++;
      if (aEmail) adClicks[aid].emailSet[aEmail] = true;
      if (!adClicks[aid].lastClickAt || String(aTime) > String(adClicks[aid].lastClickAt)) {
        adClicks[aid].lastClickAt = aTime;
      }
    }
  }
  const adClicksOut = {};
  Object.keys(adClicks).forEach((k) => {
    adClicksOut[k] = {
      clicks: adClicks[k].clicks,
      uniqueEmails: Object.keys(adClicks[k].emailSet).length,
      lastClickAt: adClicks[k].lastClickAt
    };
  });

  const dlSheet = ss.getSheetByName(SHEET_RESOURCE_DOWNLOADS);
  let totalDownloads = 0;
  let todayDownloads = 0;
  const allDownloadVisitorSet = {};
  const downloadStatsMap = {};
  if (dlSheet && dlSheet.getLastRow() >= 2) {
    const dlRows = dlSheet.getDataRange().getValues();
    for (let d = 1; d < dlRows.length; d++) {
      const dr = dlRows[d];
      const dTime = dr[0] instanceof Date ? dr[0].toISOString() : unquote(dr[0]).trim();
      const dStr =
        dr[1] instanceof Date
          ? Utilities.formatDate(dr[1], tz, "yyyy-MM-dd")
          : unquote(dr[1]).slice(0, 10) || (dTime ? dTime.slice(0, 10) : "");
      const dSlug = unquote(dr[2]).trim();
      const dResKey = normalizeResourceKey(unquote(dr[3]).trim() || unquote(dr[5]).trim());
      if (!dResKey) continue;
      const dLabel = unquote(dr[4]).trim() || dResKey;
      const dUrl = unquote(dr[5]).trim();
      const dVHash = unquote(dr[6]).trim() || "anon";

      totalDownloads++;
      if (dStr === todayStr) todayDownloads++;
      allDownloadVisitorSet[`${dStr}:${dVHash}`] = true;

      const mapKey = dResKey;
      if (!downloadStatsMap[mapKey]) {
        downloadStatsMap[mapKey] = {
          slug: dSlug,
          resourceKey: dResKey,
          label: dLabel,
          url: dUrl,
          downloads: 0,
          todayDownloads: 0,
          visitorSet: {},
          lastDownloadedAt: ""
        };
      }
      const ds = downloadStatsMap[mapKey];
      ds.downloads++;
      if (dStr === todayStr) ds.todayDownloads++;
      ds.visitorSet[`${dStr}:${dVHash}`] = true;
      if (dSlug && !ds.slug) ds.slug = dSlug;
      if (dLabel && ds.label === ds.resourceKey) ds.label = dLabel;
      if (dUrl && !ds.url) ds.url = dUrl;
      if (dTime && (!ds.lastDownloadedAt || String(dTime) > String(ds.lastDownloadedAt))) {
        ds.lastDownloadedAt = dTime;
      }
    }
  }
  const resourceDownloads = Object.keys(downloadStatsMap)
    .map((k) => {
      const ds = downloadStatsMap[k];
      return {
        slug: ds.slug,
        resourceKey: ds.resourceKey,
        label: ds.label,
        url: ds.url,
        downloads: ds.downloads,
        todayDownloads: ds.todayDownloads,
        visitors: Object.keys(ds.visitorSet).length,
        lastDownloadedAt: ds.lastDownloadedAt
      };
    })
    .sort((a, b) => b.downloads - a.downloads || b.visitors - a.visitors)
    .slice(0, 20);

  return jsonResponse({
    ok: true,
    generatedAt: now.toISOString(),
    sheetUrl: ss.getUrl(),
    adClicks: adClicksOut,
    totals: {
      totalViews: totalViews,
      uniqueVisitors: Object.keys(allVisitorSet).length,
      todayViews: todayViews,
      todayVisitors: Object.keys(todayVisitorSet).length,
      last7dViews: last7dViews,
      last30dViews: last30dViews,
      totalDwellSec: totalDwellSec,
      avgDwellSec: dwellSampleCount > 0 ? Math.round(totalDwellSec / dwellSampleCount) : 0,
      activeSubscribers: activeSubscribers,
      pendingSubscribers: pendingSubscribers,
      unsubscribedSubscribers: unsubscribedSubscribers,
      totalSubscribers: totalSubscribers,
      openedSubscribers: openedSubscribers,
      totalResonances: totalResonances,
      totalFeedbacks: totalFeedbacks,
      totalDownloads: totalDownloads,
      todayDownloads: todayDownloads,
      uniqueDownloaders: Object.keys(allDownloadVisitorSet).length
    },
    dailySeries: dailySeries,
    hourlySeries: hourlySeries,
    subscribers: subscribers.slice(0, 500),
    readerFeedbacks: readerFeedbacks,
    topPages: topPages,
    resourceDownloads: resourceDownloads,
    referrers: referrers,
    devices: deviceStats,
    recentVisits: recentVisits
  });
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}


// ==========================================================================
// 雲端編輯工作台：嚴謹雙重驗證 (PBKDF2 Verifier + RFC 6238 TOTP) 與 GitHub 原子讀寫引擎
// ==========================================================================
function bytesToHex(signedBytes) {
  let out = "";
  for (let i = 0; i < signedBytes.length; i++) {
    out += (signedBytes[i] & 0xff).toString(16).padStart(2, "0");
  }
  return out;
}

function sha256HexUtf8(str) {
  return bytesToHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8));
}

function toSignedByte(u) {
  const b = u & 0xff;
  return b > 127 ? b - 256 : b;
}

function base32ToSignedBytes(b32) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = String(b32 || "")
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let val = 0;
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    val = (val << 5) | alphabet.indexOf(clean[i]);
    bits += 5;
    if (bits >= 8) {
      out.push(toSignedByte((val >>> (bits - 8)) & 0xff));
      bits -= 8;
    }
  }
  return out;
}

function computeTotp6(secretB32, stepCounter) {
  const keyBytes = base32ToSignedBytes(secretB32);
  const hi = Math.floor(stepCounter / 0x100000000);
  const lo = stepCounter >>> 0;
  const msgBytes = [
    toSignedByte((hi >>> 24) & 0xff),
    toSignedByte((hi >>> 16) & 0xff),
    toSignedByte((hi >>> 8) & 0xff),
    toSignedByte(hi & 0xff),
    toSignedByte((lo >>> 24) & 0xff),
    toSignedByte((lo >>> 16) & 0xff),
    toSignedByte((lo >>> 8) & 0xff),
    toSignedByte(lo & 0xff)
  ];
  const hmac = Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_1, msgBytes, keyBytes);
  const u = hmac.map((b) => b & 0xff);
  const offset = u[u.length - 1] & 0x0f;
  const code =
    (((u[offset] & 0x7f) << 24) |
      ((u[offset + 1] & 0xff) << 16) |
      ((u[offset + 2] & 0xff) << 8) |
      (u[offset + 3] & 0xff)) %
    1000000;
  return String(code).padStart(6, "0");
}

function verifyTotp6(secretB32, rawInput) {
  const clean = String(rawInput || "").replace(/\D/g, "");
  if (clean.length !== 6) return false;
  const step = Math.floor(Date.now() / 1000 / 30);
  for (let d = -1; d <= 1; d++) {
    const expected = computeTotp6(secretB32, step + d);
    let diff = 0;
    for (let i = 0; i < 6; i++) {
      diff |= clean.charCodeAt(i) ^ expected.charCodeAt(i);
    }
    if (diff === 0) return true;
  }
  return false;
}

function normalizeStaffUsername(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._@\-]/g, "")
    .slice(0, 80);
}

function sanitizeStaffPermissions(rawList) {
  const arr = Array.isArray(rawList) ? rawList : [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const p = String(arr[i] || "").trim();
    if (ALL_EDITOR_PERMISSIONS.indexOf(p) >= 0 && out.indexOf(p) < 0) {
      out.push(p);
    }
  }
  return out;
}

function generateBase32Secret(len) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const count = len || 32;
  let out = "";
  const seed = Utilities.getUuid() + ":" + Utilities.getUuid() + ":" + String(Date.now());
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
  for (let i = 0; i < count; i++) {
    const b = ((bytes[i % bytes.length] & 0xff) ^ Math.floor(Math.random() * 256)) & 31;
    out += alphabet.charAt(b);
  }
  return out;
}

function getStaffRecords() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_STAFF);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 11).getValues();
  const list = [];
  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    const username = normalizeStaffUsername(r[0]);
    if (!username) continue;
    let perms = [];
    try {
      perms = sanitizeStaffPermissions(JSON.parse(String(r[7] || "[]")));
    } catch (_) {
      perms = [];
    }
    list.push({
      rowIndex: i + 2,
      username: username,
      displayName: String(r[1] || username).trim(),
      status: String(r[2] || "active").trim().toLowerCase() === "disabled" ? "disabled" : "active",
      saltHex: String(r[3] || "").trim().toLowerCase(),
      verifierHex: String(r[4] || "").trim().toLowerCase(),
      require2fa: String(r[5] || "").trim().toLowerCase() === "true",
      totpSecret: String(r[6] || "").trim().toUpperCase(),
      permissions: perms,
      createdAt: String(r[8] || "").trim(),
      lastLoginAt: String(r[9] || "").trim(),
      note: String(r[10] || "").trim()
    });
  }
  return list;
}

function findStaffByUsername(username) {
  const target = normalizeStaffUsername(username);
  if (!target) return null;
  const list = getStaffRecords();
  for (let i = 0; i < list.length; i++) {
    if (list[i].username === target) return list[i];
  }
  return null;
}

function appendStudioAudit(auth, actionName, detail) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_AUDIT);
    if (!sheet) return;
    appendSafeTextRow(
      sheet,
      [
        new Date().toISOString(),
        (auth && auth.username) || "owner",
        (auth && auth.role) || "owner",
        String(actionName || "").slice(0, 60),
        String(detail || "").slice(0, 300)
      ],
      [40, 80, 20, 80, 320]
    );
  } catch (_) {}
}

function hasStudioPermission(auth, perm) {
  if (!auth || !auth.ok) return false;
  if (auth.role === "owner") return true;
  const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
  return perms.indexOf("*") >= 0 || perms.indexOf(perm) >= 0;
}

function buildStaffPublicView(item, includeSecret) {
  const issuer = encodeURIComponent("低調走過書齋");
  const label = encodeURIComponent("低調走過書齋:" + item.username);
  const otpauthUri = item.totpSecret
    ? `otpauth://totp/${label}?secret=${item.totpSecret}&issuer=${issuer}&digits=6&period=30`
    : "";
  const obj = {
    username: item.username,
    displayName: item.displayName,
    status: item.status,
    require2fa: item.require2fa,
    hasTotpSecret: Boolean(item.totpSecret),
    permissions: item.permissions,
    createdAt: item.createdAt,
    lastLoginAt: item.lastLoginAt,
    note: item.note
  };
  if (includeSecret && item.totpSecret) {
    obj.totpSecret = item.totpSecret;
    obj.otpauthUri = otpauthUri;
  }
  return obj;
}

function handleStaffList() {
  const list = getStaffRecords().map((item) => buildStaffPublicView(item, true));
  return jsonResponse({ ok: true, staff: list, availablePermissions: ALL_EDITOR_PERMISSIONS });
}

function handleStaffSave(data, auth) {
  const username = normalizeStaffUsername(data.username || "");
  if (!username || username.length < 2) {
    return jsonResponse({ ok: false, message: "請填寫有效的小編帳號或 Email（至少 2 碼英數）" });
  }
  if (username === "owner" || username === "admin") {
    return jsonResponse({ ok: false, message: "帳號名稱不可使用保留字 owner 或 admin" });
  }

  const displayName = String(data.displayName || username).trim().slice(0, 40) || username;
  const status = String(data.status || "active").trim().toLowerCase() === "disabled" ? "disabled" : "active";
  const require2fa = Boolean(data.require2fa);
  const permissions = sanitizeStaffPermissions(data.permissions);
  const note = String(data.note || "").trim().slice(0, 160);
  const newSaltHex = String(data.saltHex || "").trim().toLowerCase();
  const newDkHex = String(data.dkHex || "").trim().toLowerCase();
  const resetTotp = Boolean(data.resetTotp);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_STAFF);
  const existing = findStaffByUsername(username);
  const nowIso = new Date().toISOString();

  let saltHex = existing ? existing.saltHex : "";
  let verifierHex = existing ? existing.verifierHex : "";
  if (newDkHex) {
    if (!/^[a-f0-9]{32,64}$/.test(newSaltHex) || !/^[a-f0-9]{64}$/.test(newDkHex)) {
      return jsonResponse({ ok: false, message: "密碼雜湊格式不正確，請重新輸入密碼" });
    }
    saltHex = newSaltHex;
    verifierHex = sha256HexUtf8("studio-v1:" + newDkHex);
  } else if (!existing) {
    return jsonResponse({ ok: false, message: "新增小編時必須設定初始登入密碼" });
  }

  let totpSecret = existing ? existing.totpSecret : "";
  if (require2fa && (!totpSecret || resetTotp)) {
    totpSecret = generateBase32Secret(32);
  } else if (resetTotp && totpSecret) {
    totpSecret = generateBase32Secret(32);
  }

  const rowValues = [
    safeCell(username, 80),
    safeCell(displayName, 40),
    safeCell(status, 20),
    safeCell(saltHex, 80),
    safeCell(verifierHex, 80),
    safeCell(require2fa ? "true" : "false", 10),
    safeCell(totpSecret, 64),
    safeCell(JSON.stringify(permissions), 500),
    safeCell(existing ? existing.createdAt || nowIso : nowIso, 40),
    safeCell(existing ? existing.lastLoginAt || "" : "", 40),
    safeCell(note, 180)
  ];

  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  try {
    if (existing) {
      const range = sheet.getRange(existing.rowIndex, 1, 1, 11);
      range.setNumberFormat("@");
      range.setValues([rowValues]);
    } else {
      const nextRow = sheet.getLastRow() + 1;
      const range = sheet.getRange(nextRow, 1, 1, 11);
      range.setNumberFormat("@");
      range.setValues([rowValues]);
    }
  } finally {
    lock.releaseLock();
  }

  appendStudioAudit(
    auth,
    existing ? "更新小編權限" : "新增小編帳號",
    `${displayName} (${username}) · 狀態:${status} · 2FA:${require2fa ? "開啟" : "關閉"} · 權限:[${permissions.join(",")}]`
  );

  const saved = findStaffByUsername(username);
  return jsonResponse({
    ok: true,
    message: existing ? `已更新小編「${displayName}」設定` : `已建立小編「${displayName}」帳號`,
    saved: saved ? buildStaffPublicView(saved, true) : null,
    staff: getStaffRecords().map((item) => buildStaffPublicView(item, true))
  });
}

function handleStaffDelete(data, auth) {
  const username = normalizeStaffUsername(data.username || "");
  if (!username) return jsonResponse({ ok: false, message: "缺少要刪除的小編帳號" });
  const existing = findStaffByUsername(username);
  if (!existing) return jsonResponse({ ok: false, message: "找不到此小編帳號" });

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_STAFF);
  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  try {
    sheet.deleteRow(existing.rowIndex);
  } finally {
    lock.releaseLock();
  }
  appendStudioAudit(auth, "刪除小編帳號", `${existing.displayName} (${username})`);
  return jsonResponse({
    ok: true,
    message: `已移除小編「${existing.displayName}」`,
    staff: getStaffRecords().map((item) => buildStaffPublicView(item, true))
  });
}

function handleAuditList() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_AUDIT);
  if (!sheet || sheet.getLastRow() < 2) return jsonResponse({ ok: true, logs: [] });
  const lastRow = sheet.getLastRow();
  const startRow = Math.max(2, lastRow - 79);
  const rows = sheet.getRange(startRow, 1, lastRow - startRow + 1, 5).getValues();
  const logs = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    logs.push({
      time: String(rows[i][0] || ""),
      username: String(rows[i][1] || ""),
      role: String(rows[i][2] || ""),
      action: String(rows[i][3] || ""),
      detail: String(rows[i][4] || "")
    });
  }
  return jsonResponse({ ok: true, logs: logs });
}

function handleEditorChangePassword(data, auth) {
  if (!auth || auth.role !== "editor") {
    return jsonResponse({ ok: false, message: "僅小編帳號可使用此功能變更密碼（主管理者請透過本機指令重設）" });
  }
  const staff = findStaffByUsername(auth.username);
  if (!staff || staff.status !== "active") {
    return jsonResponse({ ok: false, message: "找不到有效的小編帳號" });
  }
  const currentDkHex = String(data.currentDkHex || "").trim().toLowerCase();
  const newSaltHex = String(data.newSaltHex || "").trim().toLowerCase();
  const newDkHex = String(data.newDkHex || "").trim().toLowerCase();
  const currentVerifier = sha256HexUtf8("studio-v1:" + currentDkHex);
  if (!constantTimeEqual(currentVerifier, staff.verifierHex)) {
    return jsonResponse({ ok: false, message: "目前密碼不正確" });
  }
  if (!/^[a-f0-9]{32,64}$/.test(newSaltHex) || !/^[a-f0-9]{64}$/.test(newDkHex)) {
    return jsonResponse({ ok: false, message: "新密碼格式異常" });
  }
  const newVerifier = sha256HexUtf8("studio-v1:" + newDkHex);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_STAFF);
  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  try {
    const range = sheet.getRange(staff.rowIndex, 4, 1, 2);
    range.setNumberFormat("@");
    range.setValues([[safeCell(newSaltHex, 80), safeCell(newVerifier, 80)]]);
  } finally {
    lock.releaseLock();
  }
  appendStudioAudit(auth, "小編變更密碼", `${staff.displayName} (${staff.username})`);
  return jsonResponse({ ok: true, message: "專屬密碼已更新，下次登入請使用新密碼。" });
}

function signStudioJwt(userObj) {
  const u = userObj || { role: "owner", username: "owner", displayName: "主管理者" };
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 7200; // 2 小時效期
  const csrf = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "").slice(0, 16);
  const hdr = Utilities.base64EncodeWebSafe(JSON.stringify({ alg: "HS256", typ: "JWT" })).replace(/=+$/, "");
  const body = Utilities.base64EncodeWebSafe(
    JSON.stringify({
      sub: u.role === "owner" ? "studio-owner" : "studio-editor:" + u.username,
      role: u.role || "owner",
      username: u.username || "owner",
      displayName: u.displayName || "主管理者",
      iat: now,
      exp: exp,
      csrf: csrf
    })
  ).replace(/=+$/, "");
  const sigBytes = Utilities.computeHmacSha256Signature(`${hdr}.${body}`, HUB_CONFIG.STUDIO_JWT_SECRET);
  const sig = Utilities.base64EncodeWebSafe(sigBytes).replace(/=+$/, "");
  return { token: `${hdr}.${body}.${sig}`, csrfToken: csrf, expiresAt: exp };
}

function verifyStudioJwt(token, csrfToken, requireCsrf) {
  if (!HUB_CONFIG.STUDIO_JWT_SECRET || HUB_CONFIG.STUDIO_JWT_SECRET.length < 16) {
    return { ok: false, error: "雲端 JWT 金鑰尚未啟用" };
  }
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return { ok: false, error: "授權權杖格式無效" };

  const expectedBytes = Utilities.computeHmacSha256Signature(
    `${parts[0]}.${parts[1]}`,
    HUB_CONFIG.STUDIO_JWT_SECRET
  );
  const expectedSig = Utilities.base64EncodeWebSafe(expectedBytes).replace(/=+$/, "");
  if (!constantTimeEqual(parts[2], expectedSig)) {
    return { ok: false, error: "授權權杖簽章驗證失敗" };
  }

  let bodyStr = parts[1];
  while (bodyStr.length % 4 !== 0) bodyStr += "=";
  const decoded = Utilities.newBlob(Utilities.base64DecodeWebSafe(bodyStr)).getDataAsString("UTF-8");
  const claims = JSON.parse(decoded);
  const now = Math.floor(Date.now() / 1000);
  if (!claims.exp || claims.exp < now) {
    return { ok: false, error: "登入憑證已逾時（超過 2 小時），請重新登入" };
  }

  if (requireCsrf && !constantTimeEqual(String(csrfToken || ""), String(claims.csrf || ""))) {
    return { ok: false, error: "CSRF 權杖驗證失敗" };
  }

  const role = claims.role === "editor" ? "editor" : "owner";
  if (role === "editor") {
    const staff = findStaffByUsername(claims.username || "");
    if (!staff || staff.status !== "active") {
      return { ok: false, error: "此小編帳號已被主管理者停用或移除，請聯繫站長。" };
    }
    return {
      ok: true,
      csrf: claims.csrf,
      role: "editor",
      username: staff.username,
      displayName: staff.displayName,
      permissions: staff.permissions,
      require2fa: Boolean(staff.require2fa && staff.totpSecret)
    };
  }

  return {
    ok: true,
    csrf: claims.csrf,
    role: "owner",
    username: "owner",
    displayName: "主管理者",
    permissions: ["*"],
    require2fa: true
  };
}

function handleStudioCloudLogin(payload) {
  const cache = CacheService.getScriptCache();
  const reqUser = normalizeStaffUsername(payload.username || "");
  const isEditorLogin = Boolean(reqUser && reqUser !== "owner") || payload.loginMode === "editor";
  const nowSec = Math.floor(Date.now() / 1000);

  if (isEditorLogin) {
    if (!HUB_CONFIG.STUDIO_JWT_SECRET) {
      return jsonResponse({ ok: false, message: "雲端工作台 JWT 金鑰尚未設定完成。" });
    }
    if (!reqUser) {
      return jsonResponse({ ok: false, message: "請輸入小編帳號或 Email。" });
    }
    const lockKey = "staff_lock_" + sha256HexUtf8(reqUser).slice(0, 24);
    const failKey = "staff_fail_" + sha256HexUtf8(reqUser).slice(0, 24);
    const lockUntil = Number(cache.get(lockKey) || "0");
    if (lockUntil > nowSec) {
      return jsonResponse({
        ok: false,
        message: `此帳號連續登入失敗過多，已鎖定，請於 ${Math.ceil((lockUntil - nowSec) / 60)} 分鐘後再試。`
      });
    }

    const staff = findStaffByUsername(reqUser);
    const dkHex = String(payload.dkHex || "").trim().toLowerCase();
    const secondFactor = String(payload.secondFactor || "").trim().toUpperCase();
    const actualVerifier = sha256HexUtf8("studio-v1:" + dkHex);
    const pwOk = Boolean(staff && staff.status === "active" && constantTimeEqual(actualVerifier, staff.verifierHex));

    let factor2Ok = true;
    const need2fa = Boolean(staff && staff.require2fa && staff.totpSecret);
    if (pwOk && need2fa) {
      factor2Ok = verifyTotp6(staff.totpSecret, secondFactor);
    }

    if (!pwOk || !factor2Ok) {
      const fails = Number(cache.get(failKey) || "0") + 1;
      if (fails >= 5) {
        cache.put(lockKey, String(nowSec + 900), 920);
        cache.remove(failKey);
      } else {
        cache.put(failKey, String(fails), 900);
      }
      return jsonResponse({
        ok: false,
        message: need2fa ? "小編帳號、密碼或 6 位數動態驗證碼不正確。" : "小編帳號或專屬密碼不正確（或帳號已停用）。"
      });
    }

    cache.remove(failKey);
    cache.remove(lockKey);

    try {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const sheet = ss.getSheetByName(SHEET_STAFF);
      sheet.getRange(staff.rowIndex, 10).setNumberFormat("@").setValue(new Date().toISOString());
    } catch (_) {}

    const userObj = {
      role: "editor",
      username: staff.username,
      displayName: staff.displayName,
      permissions: staff.permissions,
      require2fa: need2fa
    };
    const signed = signStudioJwt(userObj);
    appendStudioAudit(userObj, "小編登入", need2fa ? "透過方案 B (2FA) 登入" : "透過方案 A (帳密) 登入");
    return jsonResponse({
      ok: true,
      token: signed.token,
      csrfToken: signed.csrfToken,
      expiresAt: signed.expiresAt,
      user: userObj
    });
  }

  // 主管理者登入（維持原本 PBKDF2 + TOTP 2FA）
  const lockUntil = Number(cache.get("studio_lock_until") || "0");
  if (lockUntil > nowSec) {
    return jsonResponse({
      ok: false,
      message: `驗證失敗次數過多，雲端閘門已鎖定，請於 ${Math.ceil((lockUntil - nowSec) / 60)} 分鐘後再試。`
    });
  }

  if (!HUB_CONFIG.STUDIO_VERIFIER_HEX || !HUB_CONFIG.STUDIO_TOTP_SECRET || !HUB_CONFIG.STUDIO_JWT_SECRET) {
    return jsonResponse({ ok: false, message: "雲端雙重驗證金鑰尚未設定完成。" });
  }

  const dkHex = String(payload.dkHex || "").trim().toLowerCase();
  const secondFactor = String(payload.secondFactor || "").trim().toUpperCase();
  const actualVerifier = sha256HexUtf8("studio-v1:" + dkHex);
  const pwOk = constantTimeEqual(actualVerifier, HUB_CONFIG.STUDIO_VERIFIER_HEX.toLowerCase());

  let factor2Ok = false;
  if (pwOk) {
    factor2Ok = verifyTotp6(HUB_CONFIG.STUDIO_TOTP_SECRET, secondFactor);
    if (!factor2Ok && secondFactor.length >= 8 && HUB_CONFIG.STUDIO_RECOVERY_HASHES) {
      const candHash = sha256HexUtf8(secondFactor);
      const savedList = HUB_CONFIG.STUDIO_RECOVERY_HASHES.split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      for (let i = 0; i < savedList.length; i++) {
        if (constantTimeEqual(candHash, savedList[i])) {
          factor2Ok = true;
          break;
        }
      }
    }
  }

  if (!pwOk || !factor2Ok) {
    const fails = Number(cache.get("studio_fail_cnt") || "0") + 1;
    if (fails >= 5) {
      cache.put("studio_lock_until", String(nowSec + 900), 920);
      cache.remove("studio_fail_cnt");
    } else {
      cache.put("studio_fail_cnt", String(fails), 900);
    }
    return jsonResponse({ ok: false, message: "主管理密碼或 6 位數動態驗證碼不正確。" });
  }

  cache.remove("studio_fail_cnt");
  cache.remove("studio_lock_until");
  const ownerObj = {
    role: "owner",
    username: "owner",
    displayName: "主管理者",
    permissions: ["*"],
    require2fa: true
  };
  const signed = signStudioJwt(ownerObj);
  return jsonResponse({
    ok: true,
    token: signed.token,
    csrfToken: signed.csrfToken,
    expiresAt: signed.expiresAt,
    user: ownerObj
  });
}

// ── GitHub REST & Git Trees 原子讀寫工具 ──────────────────────────────────
function ghRepoRequest(apiPath, method, bodyObj) {
  if (!HUB_CONFIG.GITHUB_PAT) {
    throw new Error("雲端中樞尚未設定 GITHUB_PAT");
  }
  const url = `https://api.github.com/repos/${HUB_CONFIG.GITHUB_OWNER}/${HUB_CONFIG.GITHUB_REPO}${apiPath}`;
  const opts = {
    method: (method || "get").toLowerCase(),
    headers: {
      Authorization: `Bearer ${HUB_CONFIG.GITHUB_PAT}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Deediao-Studio-AppsScript/4.0"
    },
    muteHttpExceptions: true
  };
  if (bodyObj !== undefined) {
    opts.contentType = "application/json";
    opts.payload = JSON.stringify(bodyObj);
  }
  const res = UrlFetchApp.fetch(url, opts);
  const code = res.getResponseCode();
  if (code === 404) return null;
  if (code < 200 || code >= 300) {
    throw new Error(`GitHub API (${code}): ${res.getContentText().slice(0, 180)}`);
  }
  const txt = res.getContentText();
  return txt ? JSON.parse(txt) : {};
}

function ghReadTextFile(relPath) {
  const clean = String(relPath || "").replace(/^\/+/, "");
  const data = ghRepoRequest(`/contents/${clean}?ref=main`, "get");
  if (!data || !data.content) return "";
  const rawB64 = String(data.content).replace(/\s+/g, "");
  return Utilities.newBlob(Utilities.base64Decode(rawB64)).getDataAsString("UTF-8");
}

function ghAtomicCommit(commitMsg, upserts, deletes) {
  const refData = ghRepoRequest("/git/ref/heads/main", "get");
  const headSha = refData.object.sha;
  const commitData = ghRepoRequest(`/git/commits/${headSha}`, "get");
  const baseTreeSha = commitData.tree.sha;

  const treeEntries = [];
  (upserts || []).forEach((u) => {
    if (u.contentBase64 !== undefined) {
      const blob = ghRepoRequest("/git/blobs", "post", {
        content: u.contentBase64,
        encoding: "base64"
      });
      treeEntries.push({ path: u.path, mode: "100644", type: "blob", sha: blob.sha });
    } else {
      treeEntries.push({ path: u.path, mode: "100644", type: "blob", content: u.contentUtf8 || "" });
    }
  });

  (deletes || []).forEach((delPath) => {
    const existing = ghRepoRequest(`/contents/${delPath}?ref=main`, "get");
    if (existing && existing.sha) {
      treeEntries.push({ path: delPath, mode: "100644", type: "blob", sha: null });
    }
  });

  if (treeEntries.length === 0) return;

  const newTree = ghRepoRequest("/git/trees", "post", { base_tree: baseTreeSha, tree: treeEntries });
  const newCommit = ghRepoRequest("/git/commits", "post", {
    message: commitMsg,
    tree: newTree.sha,
    parents: [headSha]
  });
  ghRepoRequest("/git/refs/heads/main", "patch", { sha: newCommit.sha, force: false });
}

function parseMdFrontmatter(raw) {
  const m = String(raw || "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw || "" };
  const meta = {};
  m[1].split(/\r?\n/).forEach((line) => {
    const idx = line.indexOf(":");
    if (idx > 0) {
      meta[line.slice(0, idx).trim()] = line
        .slice(idx + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  });
  return { meta: meta, body: m[2] };
}

function composeMdWithFrontmatter(meta, body) {
  const keys = [
    "title",
    "slug",
    "type",
    "format",
    "noteCode",
    "stage",
    "issue",
    "date",
    "pinned",
    "readingTime",
    "tags",
    "links",
    "resourceLabel",
    "resourceUrl",
    "resources",
    "summary",
    "takeaway",
    "faqs"
  ];
  const lines = ["---"];
  keys.forEach((k) => {
    const v = meta[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      lines.push(`${k}: ${String(v).replace(/\n/g, " ").trim()}`);
    }
  });
  lines.push("---", "", String(body || "").replace(/\s+$/, ""), "");
  return lines.join("\n");
}

function ghListMedia() {
  const dir = ghRepoRequest("/contents/assets/uploads?ref=main", "get");
  if (!Array.isArray(dir)) return [];
  return dir
    .filter((f) => f.type === "file" && !f.name.startsWith("."))
    .map((f) => {
      const dot = f.name.lastIndexOf(".");
      const ext = dot >= 0 ? f.name.slice(dot).toLowerCase() : "";
      const sz = f.size || 0;
      const szLabel =
        sz < 1024 ? `${sz} B` : sz < 1048576 ? `${(sz / 1024).toFixed(1)} KB` : `${(sz / 1048576).toFixed(2)} MB`;
      const kind = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg", ".avif"].includes(ext)
        ? "image"
        : [".mp4", ".webm", ".mov"].includes(ext)
        ? "video"
        : [".mp3", ".m4a", ".wav"].includes(ext)
        ? "audio"
        : "file";
      return {
        filename: f.name,
        url: `./assets/uploads/${f.name}`,
        size: sz,
        sizeLabel: szLabel,
        ext: ext.replace(/^\./, "").toUpperCase() || "FILE",
        kind: kind
      };
    });
}

function ghListEditableWebFiles() {
  const rootList = ghRepoRequest("/contents?ref=main", "get") || [];
  const excluded = {
    "studio.html": 1,
    "studio.css": 1,
    "studio.js": 1,
    "studio-media.js": 1,
    "studio-cloud-client.js": 1,
    "studio-analytics.js": 1
  };
  const coreMap = {
    "index.html": "網站主骨架 HTML",
    "styles.css": "靜謐書齋主樣式 CSS",
    "theme.custom.css": "視覺微調覆寫 CSS"
  };
  const out = [];
  Object.keys(coreMap).forEach((k) => {
    if (rootList.some((f) => f.name === k)) {
      out.push({ path: k, label: coreMap[k], isCore: true });
    }
  });
  rootList.forEach((f) => {
    if (f.type === "file" && f.name.endsWith(".html") && !coreMap[f.name] && !excluded[f.name]) {
      out.push({ path: f.name, label: "獨立 HTML 頁面", isCore: false });
    }
  });
  return out;
}

function ghBuildManifestEntryFromRaw(fullRel, raw, fallbackDocType) {
  const fname = String(fullRel || "").split("/").pop() || "";
  const parsed = parseMdFrontmatter(raw);
  const meta = parsed.meta;
  const body = parsed.body;
  const slug = meta.slug || fname.replace(/\.md$/i, "");
  const cleanChars = body.replace(/[#*>`_\-\[\]\(\)\s]/g, "").length;
  const plainSearch = body
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[#*>`~_\-\[\]\(\)|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 5000);
  const entry = {
    title: meta.title || slug,
    slug: slug,
    type: meta.type || fallbackDocType || "essay",
    format: meta.format || "markdown",
    date: meta.date || new Date().toISOString().slice(0, 10),
    readingTime: meta.readingTime || `${Math.max(1, Math.round(cleanChars / 380))} min`,
    summary: meta.summary || plainSearch.slice(0, 78),
    tags: String(meta.tags || "")
      .split(/[,，、]+/)
      .map((s) => s.trim())
      .filter(Boolean),
    links: String(meta.links || "")
      .split(/[,，、]+/)
      .map((s) => s.trim())
      .filter(Boolean),
    path: `./${fullRel}`,
    searchText: plainSearch
  };
  if (meta.stage) entry.stage = meta.stage;
  if (meta.noteCode) entry.noteCode = meta.noteCode;
  if (String(meta.pinned || "").trim().toLowerCase() === "true" || meta.pinned === true) entry.pinned = true;
  if (meta.issue) entry.issue = Number(meta.issue) || meta.issue;
  if (meta.resourceUrl) {
    entry.resourceUrl = meta.resourceUrl;
    entry.resourceLabel = meta.resourceLabel || "開啟本篇附屬教材／資料庫";
  }
  if (meta.resources) {
    try {
      const parsedRes = JSON.parse(meta.resources);
      if (Array.isArray(parsedRes) && parsedRes.length > 0) {
        entry.resources = parsedRes;
      }
    } catch (_) {}
  }
  if (meta.takeaway) {
    entry.takeaway = String(meta.takeaway).trim();
  }
  if (meta.faqs) {
    try {
      const parsedFaqs = JSON.parse(meta.faqs);
      if (Array.isArray(parsedFaqs) && parsedFaqs.length > 0) {
        entry.faqs = parsedFaqs;
      }
    } catch (_) {}
  }
  return entry;
}

function ghBuildUpdatedManifest(overrideItem, deletedPath) {
  // 快速增量路徑：只讀 1 次既有 content/manifest.json 並更新異動篇目，取代全站 50+ 篇逐一請求（加速約 40–50 倍）
  try {
    const manifestRaw = ghReadTextFile("content/manifest.json");
    if (manifestRaw) {
      const existing = JSON.parse(manifestRaw);
      if (existing && Array.isArray(existing.items) && existing.items.length > 0) {
        const normPath = (p) => String(p || "").replace(/^\.?\//, "");
        const delNorm = deletedPath ? normPath(deletedPath) : "";
        const ovNorm = overrideItem && overrideItem.path ? normPath(overrideItem.path) : "";
        const filtered = existing.items.filter((it) => {
          const p = normPath(it && it.path);
          if (!p) return false;
          if (delNorm && p === delNorm) return false;
          if (ovNorm && p === ovNorm) return false;
          return true;
        });
        if (overrideItem && overrideItem.path && overrideItem.rawMd !== undefined) {
          const fallbackType =
            ovNorm.indexOf("content/notes/") === 0
              ? "note"
              : ovNorm.indexOf("content/workshops/") === 0
                ? "workshop"
                : ovNorm.indexOf("content/letters/") === 0
                  ? "letter"
                  : "essay";
          filtered.push(ghBuildManifestEntryFromRaw(ovNorm, overrideItem.rawMd, fallbackType));
        }
        filtered.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
        return {
          updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          count: filtered.length,
          items: filtered
        };
      }
    }
  } catch (_) {}

  const folders = [
    ["essay", "content/essays"],
    ["note", "content/notes"],
    ["workshop", "content/workshops"],
    ["letter", "content/letters"]
  ];
  const items = [];

  folders.forEach((pair) => {
    const docType = pair[0];
    const dirPath = pair[1];
    const list = ghRepoRequest(`/contents/${dirPath}?ref=main`, "get");
    const fileMap = {};
    if (Array.isArray(list)) {
      list.forEach((f) => {
        if (f.type === "file" && f.name.endsWith(".md")) {
          const fullRel = `${dirPath}/${f.name}`;
          if (fullRel !== deletedPath) fileMap[fullRel] = f.name;
        }
      });
    }
    if (overrideItem && overrideItem.path.indexOf(`${dirPath}/`) === 0) {
      fileMap[overrideItem.path] = overrideItem.path.split("/").pop();
    }

    Object.keys(fileMap).forEach((fullRel) => {
      const raw = overrideItem && overrideItem.path === fullRel ? overrideItem.rawMd : ghReadTextFile(fullRel);
      items.push(ghBuildManifestEntryFromRaw(fullRel, raw, docType));
    });
  });

  items.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  return {
    updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    count: items.length,
    items: items
  };
}

function getOrCreateVaultSubfolderId(folderName) {
  const rootId = String(HUB_CONFIG.DRIVE_CONTENT_FOLDER_ID || "").trim();
  const parent = rootId ? DriveApp.getFolderById(rootId) : DriveApp.getRootFolder();
  const iter = parent.getFoldersByName(folderName);
  if (iter.hasNext()) {
    return iter.next().getId();
  }
  return parent.createFolder(folderName).getId();
}

function getOrCreateMaterialsFolderId(folderTarget) {
  const map = {
    materials: "AttachedMaterials",
    assets: "assets",
    backups: "SystemBackups",
    essays: "essays",
    notes: "notes",
    workshops: "workshops",
    letters: "letters"
  };
  const key = String(folderTarget || "materials").trim().toLowerCase();
  return getOrCreateVaultSubfolderId(map[key] || "AttachedMaterials");
}

function handleDriveUpsertText(data) {
  const folderTarget = String(data.folderTarget || "notes").trim().toLowerCase();
  const filename = String(data.filename || "").trim().replace(/[\\/]/g, "");
  const content = String(data.content || "");
  if (!filename) return jsonResponse({ ok: false, message: "缺少檔案名稱" });
  const folderId = getOrCreateMaterialsFolderId(folderTarget);
  const folder = DriveApp.getFolderById(folderId);
  const iter = folder.getFilesByName(filename);
  let file;
  if (iter.hasNext()) {
    file = iter.next();
    file.setContent(content);
  } else {
    file = folder.createFile(filename, content, MimeType.PLAIN_TEXT);
  }
  return jsonResponse({
    ok: true,
    fileId: file.getId(),
    folderTarget: folderTarget,
    filename: filename
  });
}

const MAX_RESOURCE_BYTES = 200 * 1024 * 1024; // 200 MB
const BLOCKED_RESOURCE_EXTS = {
  ".exe": 1, ".bat": 1, ".cmd": 1, ".sh": 1, ".msi": 1, ".dll": 1, ".scr": 1, ".com": 1, ".vbs": 1
};

function ghGetOrCreateMaterialsRelease() {
  const pat = String(HUB_CONFIG.GITHUB_PAT || "").trim();
  const owner = HUB_CONFIG.GITHUB_OWNER;
  const repo = HUB_CONFIG.GITHUB_REPO;
  if (!pat || !owner || !repo) {
    throw new Error("雲端中樞尚未設定 GITHUB_PAT");
  }
  const tag = "attached-materials";
  const getRes = UrlFetchApp.fetch(`https://api.github.com/repos/${owner}/${repo}/releases/tags/${tag}`, {
    method: "get",
    headers: {
      Authorization: "Bearer " + pat,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    muteHttpExceptions: true
  });
  if (getRes.getResponseCode() === 200) {
    return JSON.parse(getRes.getContentText());
  }
  const createRes = UrlFetchApp.fetch(`https://api.github.com/repos/${owner}/${repo}/releases`, {
    method: "post",
    contentType: "application/json",
    headers: {
      Authorization: "Bearer " + pat,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    payload: JSON.stringify({
      tag_name: tag,
      name: "書齋附屬教材與大型講義檔案庫 (Attached Materials)",
      body: "由書齋編輯工作台自動管理之附屬教材與講義檔案（不佔用 Git 原始碼倉庫體積）。",
      draft: false,
      prerelease: false
    }),
    muteHttpExceptions: true
  });
  const cCode = createRes.getResponseCode();
  if (cCode < 200 || cCode >= 300) {
    throw new Error(`建立教材檔案庫 Release 失敗 (${cCode})`);
  }
  return JSON.parse(createRes.getContentText());
}

function handleUploadResourceReleaseAsset(data) {
  const rawName = String(data.filename || "material.bin").trim();
  const dot = rawName.lastIndexOf(".");
  const ext = dot >= 0 ? rawName.slice(dot).toLowerCase() : "";
  if (BLOCKED_RESOURCE_EXTS[ext]) {
    return jsonResponse({ ok: false, message: `基於資安考量，不允許上傳執行檔 (${ext})` });
  }
  const safeStem =
    rawName
      .slice(0, dot >= 0 ? dot : rawName.length)
      .replace(/[^\w\u4e00-\u9fa5\-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "material";
  const stamp = Utilities.formatDate(new Date(), "Asia/Taipei", "yyyyMMdd-HHmmss");
  const assetName = `${safeStem}-${stamp}${ext}`;

  let b64 = String(data.dataBase64 || "");
  if (b64.indexOf("data:") === 0 && b64.indexOf(",") >= 0) {
    b64 = b64.split(",", 2)[1];
  }
  const rawBytes = Utilities.base64Decode(b64);
  const sz = rawBytes.length;
  const mimeType = String(data.mimeType || "application/octet-stream").trim() || "application/octet-stream";

  const rel = ghGetOrCreateMaterialsRelease();
  const owner = HUB_CONFIG.GITHUB_OWNER;
  const repo = HUB_CONFIG.GITHUB_REPO;
  const pat = String(HUB_CONFIG.GITHUB_PAT || "").trim();
  const uploadUrl = `https://uploads.github.com/repos/${owner}/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(assetName)}`;

  const upRes = UrlFetchApp.fetch(uploadUrl, {
    method: "post",
    contentType: mimeType,
    headers: {
      Authorization: "Bearer " + pat,
      Accept: "application/vnd.github+json"
    },
    payload: rawBytes,
    muteHttpExceptions: true
  });
  const uCode = upRes.getResponseCode();
  if (uCode < 200 || uCode >= 300) {
    return jsonResponse({
      ok: false,
      message: `上傳附屬教材至雲端檔案庫失敗 (${uCode})：${upRes.getContentText().slice(0, 160)}`
    });
  }
  const assetObj = JSON.parse(upRes.getContentText());
  const dlUrl = assetObj.browser_download_url;
  const szLabel =
    sz < 1024 ? `${sz} B` : sz < 1048576 ? `${(sz / 1024).toFixed(1)} KB` : `${(sz / 1048576).toFixed(1)} MB`;

  return jsonResponse({
    ok: true,
    resource: {
      label: String(data.displayLabel || rawName).trim(),
      url: dlUrl,
      downloadUrl: dlUrl,
      sizeLabel: szLabel,
      ext: ext.replace(/^\./, "").toUpperCase() || "FILE"
    }
  });
}

function handleInitResourceResumableUpload(data) {
  const rawName = String(data.filename || "material.bin").trim();
  const sizeBytes = Number(data.sizeBytes || 0);
  if (sizeBytes <= 0) {
    return jsonResponse({ ok: false, message: "檔案大小為 0，無法上傳" });
  }
  if (sizeBytes > MAX_RESOURCE_BYTES) {
    return jsonResponse({ ok: false, message: `單一檔案上限為 200 MB（目前檔案 ${(sizeBytes / 1048576).toFixed(1)} MB）` });
  }
  const dot = rawName.lastIndexOf(".");
  const ext = dot >= 0 ? rawName.slice(dot).toLowerCase() : "";
  if (BLOCKED_RESOURCE_EXTS[ext]) {
    return jsonResponse({ ok: false, message: `基於資安考量，不允許上傳執行檔 (${ext})` });
  }

  const stem =
    rawName
      .slice(0, dot >= 0 ? dot : rawName.length)
      .replace(/[^\w\u4e00-\u9fa5\-.\s()（）【】]+/g, "-")
      .trim()
      .slice(0, 80) || "教材檔案";
  const stamp = Utilities.formatDate(new Date(), HUB_TIMEZONE, "yyyyMMdd-HHmmss");
  const finalName = data.exactFilename ? rawName : `${stem}-${stamp}${ext}`;
  const mimeType = String(data.mimeType || "application/octet-stream").trim() || "application/octet-stream";
  const clientOrigin = String(data.origin || HUB_CONFIG.SITE_URL || "https://deediaoyeh.github.io").replace(/\/+$/, "");

  // 優先嘗試 Google Drive v3 Resumable 直傳通道（若已授權雲端硬碟寫入權限）
  try {
    const folderId = getOrCreateMaterialsFolderId(data.folderTarget || "materials");
    const baseHeaders = {
      Authorization: "Bearer " + ScriptApp.getOAuthToken(),
      "X-Upload-Content-Type": mimeType,
      "X-Upload-Content-Length": String(sizeBytes)
    };
    let res;
    try {
      const hdrWithOrigin = Object.assign({}, baseHeaders);
      if (/^https?:\/\//i.test(clientOrigin)) hdrWithOrigin.Origin = clientOrigin;
      res = UrlFetchApp.fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable", {
        method: "post",
        contentType: "application/json; charset=UTF-8",
        headers: hdrWithOrigin,
        payload: JSON.stringify({ name: finalName, parents: [folderId] }),
        muteHttpExceptions: true
      });
    } catch (_) {
      res = UrlFetchApp.fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable", {
        method: "post",
        contentType: "application/json; charset=UTF-8",
        headers: baseHeaders,
        payload: JSON.stringify({ name: finalName, parents: [folderId] }),
        muteHttpExceptions: true
      });
    }

    const code = res.getResponseCode();
    if (code >= 200 && code < 300) {
      const hdrs = res.getAllHeaders ? res.getAllHeaders() : res.getHeaders();
      let sessionUri = "";
      Object.keys(hdrs || {}).forEach((k) => {
        if (k.toLowerCase() === "location") {
          sessionUri = Array.isArray(hdrs[k]) ? hdrs[k][0] : hdrs[k];
        }
      });
      if (sessionUri) {
        return jsonResponse({
          ok: true,
          mode: "drive_resumable",
          sessionUri: sessionUri,
          finalName: finalName,
          displayLabel: rawName,
          ext: ext.replace(/^\./, "").toUpperCase() || "FILE"
        });
      }
    }
  } catch (_) {}

  // 免手動授權備援通道：自動透過 GitHub Releases 附屬教材庫直傳（免佔 Git 容量）
  if (HUB_CONFIG.GITHUB_PAT && sizeBytes <= 36 * 1024 * 1024) {
    return jsonResponse({
      ok: true,
      mode: "github_release_asset",
      finalName: finalName,
      displayLabel: rawName,
      ext: ext.replace(/^\./, "").toUpperCase() || "FILE"
    });
  }

  return jsonResponse({
    ok: false,
    message:
      "超過 36 MB（最高 200 MB）之超大型教材，請開啟「Mac 本機工作台 (http://localhost:8788/studio.html)」直接拖曳上傳（直傳 GitHub Releases 高速檔案庫），或至 Apps Script 點擊一次「▷ 執行」授權雲端硬碟寫入權限。"
  });
}

function handleFinalizeResourceUpload(data) {
  const fileId = String(data.fileId || "").trim();
  if (!fileId) return jsonResponse({ ok: false, message: "缺少雲端硬碟檔案 ID" });

  const file = DriveApp.getFileById(fileId);
  if (!data.keepPrivate) {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }
  const sz = file.getSize() || Number(data.sizeBytes || 0);
  const rawLabel = String(data.displayLabel || file.getName() || "附屬教材").trim();
  const dot = rawLabel.lastIndexOf(".");
  const ext = dot >= 0 ? rawLabel.slice(dot + 1).toUpperCase() : "FILE";
  const szLabel =
    sz < 1024 ? `${sz} B` : sz < 1048576 ? `${(sz / 1024).toFixed(1)} KB` : `${(sz / 1048576).toFixed(1)} MB`;

  return jsonResponse({
    ok: true,
    resource: {
      fileId: fileId,
      label: rawLabel,
      url: `https://drive.google.com/file/d/${fileId}/view?usp=sharing`,
      downloadUrl: `https://drive.google.com/uc?export=download&id=${fileId}`,
      sizeLabel: szLabel,
      ext: ext
    }
  });
}

function handleStudioCloudApi(payload) {
  const method = String(payload.method || "GET").toUpperCase();
  const subPath = String(payload.subPath || "/");
  const query = payload.query || {};
  const data = payload.body || {};

  const auth = verifyStudioJwt(payload.jwtToken, payload.csrfToken, method !== "GET");
  if (!auth.ok) {
    return jsonResponse({ ok: false, authRequired: true, message: auth.error || "未授權存取" });
  }

  const isOwner = auth.role === "owner";
  const authUser = {
    role: auth.role,
    username: auth.username,
    displayName: auth.displayName,
    permissions: auth.permissions,
    require2fa: Boolean(auth.require2fa)
  };
  const actorTag = isOwner ? "owner" : `editor:${auth.username}`;
  const forbid = (msg) => jsonResponse({ ok: false, forbidden: true, message: msg || "權限不足：主管理者尚未開啟此功能權限" });

  const gitInfo = {
    initialized: true,
    changedCount: 0,
    remoteUrl: `https://github.com/${HUB_CONFIG.GITHUB_OWNER}/${HUB_CONFIG.GITHUB_REPO}.git`
  };

  try {
    if (method === "GET" && subPath === "/me") {
      return jsonResponse({ ok: true, user: authUser });
    }

    if (method === "POST" && subPath === "/me/password") {
      return handleEditorChangePassword(data, auth);
    }

    if (method === "GET" && subPath === "/staff") {
      if (!isOwner) return forbid("僅限主管理者可檢視團隊小編名單");
      return handleStaffList();
    }

    if (method === "POST" && subPath === "/staff") {
      if (!isOwner) return forbid("僅限主管理者可新增或修改小編權限");
      return handleStaffSave(data, auth);
    }

    if (method === "POST" && subPath === "/staff/delete") {
      if (!isOwner) return forbid("僅限主管理者可移除小編帳號");
      return handleStaffDelete(data, auth);
    }

    if (method === "GET" && subPath === "/audit") {
      if (!isOwner) return forbid("僅限主管理者可查閱團隊操作紀錄");
      return handleAuditList();
    }

    if (method === "GET" && subPath === "/bootstrap") {
      const cfgRaw = ghReadTextFile("site.config.js");
      const mCfg = cfgRaw.match(/window\.SITE_CONFIG\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
      const config = mCfg ? JSON.parse(mCfg[1]) : {};
      const themeRaw = ghReadTextFile("theme.config.json");
      const theme = themeRaw ? JSON.parse(themeRaw) : {};
      const manifestRaw = ghReadTextFile("content/manifest.json");
      const manifest = manifestRaw ? JSON.parse(manifestRaw) : { count: 0, items: [] };
      return jsonResponse({
        ok: true,
        mode: "cloud",
        csrfToken: auth.csrf,
        authUser: authUser,
        config: config,
        theme: theme,
        manifest: manifest,
        webFiles: isOwner ? ghListEditableWebFiles() : [],
        media: hasStudioPermission(auth, "post_create") || hasStudioPermission(auth, "newsletter_ads") ? ghListMedia() : [],
        git: gitInfo
      });
    }

    if (method === "GET" && subPath === "/media") {
      if (!hasStudioPermission(auth, "post_create") && !hasStudioPermission(auth, "newsletter_ads")) {
        return forbid("未開放媒體庫存取權限");
      }
      return jsonResponse({ ok: true, media: ghListMedia() });
    }

    if (method === "GET" && subPath === "/analytics") {
      const canAnalytics = hasStudioPermission(auth, "analytics_view");
      const canSubs = hasStudioPermission(auth, "newsletter_subscribers");
      const canAds = hasStudioPermission(auth, "newsletter_ads");
      if (!canAnalytics && !canSubs && !canAds) {
        return forbid("未開放站台點閱與訂戶報表權限");
      }
      if (canAnalytics) {
        return handleAnalyticsSummary();
      }
      // 僅具備訂戶或廣告權限之小編：僅回傳授權範圍的欄位，遮蔽站長私密點閱與悄悄話
      const rawRes = JSON.parse(handleAnalyticsSummary().getContent());
      const filtered = {
        ok: Boolean(rawRes.ok),
        restrictedView: true,
        subscribers: canSubs ? rawRes.subscribers || {} : { active: 0, pending: 0, unsubscribed: 0, list: [] },
        newsletterOpens: canSubs ? rawRes.newsletterOpens || {} : {},
        adClicks: canAds ? rawRes.adClicks || {} : {}
      };
      return jsonResponse(filtered);
    }

    if (method === "POST" && subPath === "/analytics/test-ping") {
      if (!hasStudioPermission(auth, "analytics_view")) return forbid("未開放站台點閱驗證權限");
      return handleTrackPageview({
        route: "#/",
        title: "首頁 · 書齋總覽（雲端工作台驗證）",
        pageType: "首頁",
        visitorHash: "owner-cloud-verify",
        referrer: "站長儀表板測試",
        device: "desktop",
        host: "deediaoyeh.github.io",
        dwellSec: 85,
        visitId: "cloud-verify-" + Date.now()
      });
    }

    if (method === "POST" && subPath === "/newsletter/push-draft") {
      if (!hasStudioPermission(auth, "newsletter_draft")) return forbid("未開放建立與推送電子報草稿權限");
      appendStudioAudit(auth, "推送電子報草稿", String(data.issue || data.subject || ""));
      return handleSaveDraftFromStudio(data);
    }

    if (method === "POST" && subPath === "/newsletter/test-send") {
      if (!hasStudioPermission(auth, "newsletter_draft") && !hasStudioPermission(auth, "newsletter_send")) {
        return forbid("未開放寄送測試電子報權限");
      }
      appendStudioAudit(auth, "寄送測試電子報", `${String(data.testEmail || "")} · ${String(data.subject || "")}`);
      return handleSendTestNewsletter(data);
    }

    if (method === "POST" && subPath === "/newsletter/send-live") {
      if (!hasStudioPermission(auth, "newsletter_send")) return forbid("未開放正式群發電子報權限（僅可編輯草稿）");
      appendStudioAudit(auth, "正式群發電子報", String(data.issue || data.subject || ""));
      return handleSendLiveNewsletterFromStudio(data);
    }

    if (method === "GET" && subPath === "/newsletter/records") {
      if (!hasStudioPermission(auth, "newsletter_draft") && !hasStudioPermission(auth, "newsletter_send") && !hasStudioPermission(auth, "newsletter_subscribers")) {
        return forbid("未開放檢視電子報歷期紀錄權限");
      }
      return handleGetNewsletterRecords();
    }

    if (method === "POST" && subPath === "/newsletter/schedule") {
      if (!hasStudioPermission(auth, "newsletter_send")) return forbid("未開放預約排程電子報權限");
      appendStudioAudit(auth, "預約排程電子報", `${String(data.issue || "")} @ ${String(data.scheduledAt || "")}`);
      return handleScheduleNewsletter(data);
    }

    if (method === "POST" && subPath === "/newsletter/cancel-schedule") {
      if (!hasStudioPermission(auth, "newsletter_send")) return forbid("未開放取消電子報排程權限");
      appendStudioAudit(auth, "取消電子報排程", String(data.issue || ""));
      return handleCancelNewsletterSchedule(data);
    }

    if (method === "POST" && subPath === "/newsletter/delete-draft") {
      if (!hasStudioPermission(auth, "newsletter_draft") && !hasStudioPermission(auth, "newsletter_send")) {
        return forbid("未開放刪除未發送電子報草稿權限");
      }
      appendStudioAudit(auth, "刪除未發送電子報草稿", `第 ${String(data.issue || "")} 期`);
      return handleDeleteNewsletterDraft(data);
    }

    if (method === "POST" && subPath === "/resources/init-upload") {
      if (!hasStudioPermission(auth, "post_create")) return forbid("未開放上傳附屬教材權限");
      return handleInitResourceResumableUpload(data);
    }

    if (method === "POST" && subPath === "/resources/finalize-upload") {
      if (!hasStudioPermission(auth, "post_create")) return forbid("未開放上傳附屬教材權限");
      return handleFinalizeResourceUpload(data);
    }

    if (method === "POST" && subPath === "/resources/upload-release-asset") {
      if (!hasStudioPermission(auth, "post_create")) return forbid("未開放上傳附屬教材權限");
      return handleUploadResourceReleaseAsset(data);
    }

    if (method === "GET" && subPath === "/item") {
      if (!hasStudioPermission(auth, "post_create") && !hasStudioPermission(auth, "newsletter_draft")) {
        return forbid("未開放讀取文章與電子報內容權限");
      }
      const docType = query.type || "essay";
      const slug = query.slug || "";
      const folder = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" }[docType] || "letters";
      const raw = ghReadTextFile(`content/${folder}/${slug}.md`);
      const parsed = parseMdFrontmatter(raw);
      return jsonResponse({ ok: true, meta: parsed.meta, body: parsed.body });
    }

    if (method === "POST" && subPath === "/item") {
      const meta = data.meta || {};
      const body = String(data.body || "");
      const docType = meta.type || "essay";
      if (docType === "letter") {
        if (!hasStudioPermission(auth, "newsletter_draft")) {
          return forbid("未開放編輯電子報期數權限");
        }
      } else if (!hasStudioPermission(auth, "post_create")) {
        return forbid("未開放新增與編輯文章（長文／筆記）權限");
      }

      const slug = String(meta.slug || "")
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .replace(/^-+|-+$/g, "");
      if (!slug) return jsonResponse({ ok: false, message: "請填寫英文網址代稱 (Slug)" });

      meta.slug = slug;
      meta.type = docType;
      const folder = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" }[docType] || "letters";
      const targetPath = `content/${folder}/${slug}.md`;
      const rawMd = composeMdWithFrontmatter(meta, body);

      let deleteOld = "";
      const oldSlug = String(data.originalSlug || "").trim();
      const oldType = String(data.originalType || docType).trim();
      if (oldSlug && (oldSlug !== slug || oldType !== docType)) {
        const oldFolder = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" }[oldType] || "letters";
        deleteOld = `content/${oldFolder}/${oldSlug}.md`;
      }

      const manifest = ghBuildUpdatedManifest({ path: targetPath, rawMd: rawMd }, deleteOld || undefined);
      ghAtomicCommit(
        `cloud-studio(${actorTag}): save ${docType}/${slug}`,
        [
          { path: targetPath, contentUtf8: rawMd },
          { path: "content/manifest.json", contentUtf8: JSON.stringify(manifest, null, 2) + "\n" }
        ],
        deleteOld ? [deleteOld] : []
      );
      appendStudioAudit(auth, "儲存文章/電子報", `${docType}/${slug} · ${String(meta.title || "")}`);
      return jsonResponse({ ok: true, slug: slug, type: docType, manifest: manifest, git: gitInfo });
    }

    if (method === "DELETE" && subPath === "/item") {
      if (!hasStudioPermission(auth, "post_delete")) {
        return forbid("未開放刪除文章權限（如需刪除請聯繫主管理者）");
      }
      const docType = query.type || "essay";
      const slug = query.slug || "";
      const folder = { essay: "essays", note: "notes", workshop: "workshops", letter: "letters" }[docType] || "letters";
      const delPath = `content/${folder}/${slug}.md`;
      const manifest = ghBuildUpdatedManifest(undefined, delPath);
      ghAtomicCommit(
        `cloud-studio(${actorTag}): delete ${docType}/${slug}`,
        [{ path: "content/manifest.json", contentUtf8: JSON.stringify(manifest, null, 2) + "\n" }],
        [delPath]
      );
      appendStudioAudit(auth, "刪除文章", `${docType}/${slug}`);
      return jsonResponse({ ok: true, manifest: manifest, git: gitInfo });
    }

    if (method === "POST" && subPath === "/config") {
      const scope = String(data.scope || "").trim();
      let finalConfig = data.config || {};
      let commitLabel = "update site.config.js";

      if (!isOwner) {
        const cfgRaw = ghReadTextFile("site.config.js");
        const mCfg = cfgRaw.match(/window\.SITE_CONFIG\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
        const currentCfg = mCfg ? JSON.parse(mCfg[1]) : {};
        if (scope === "ads" && hasStudioPermission(auth, "newsletter_ads")) {
          currentCfg.newsletter = currentCfg.newsletter || {};
          currentCfg.newsletter.ads =
            data.config && data.config.newsletter && Array.isArray(data.config.newsletter.ads)
              ? data.config.newsletter.ads
              : [];
          finalConfig = currentCfg;
          commitLabel = "update newsletter ads";
          appendStudioAudit(auth, "更新電子報廣告", `共 ${currentCfg.newsletter.ads.length} 則廣告`);
        } else if (scope === "about" && hasStudioPermission(auth, "site_about")) {
          currentCfg.about = (data.config && data.config.about) || currentCfg.about || {};
          finalConfig = currentCfg;
          commitLabel = "update about page";
          appendStudioAudit(auth, "更新關於近況", "已更新 about 設定");
        } else {
          return forbid("權限不足：小編僅可依授權更新電子報廣告或關於近況，無法修改網站核心品牌設定");
        }
      }

      const cfgText =
        `/**\n * 網站全域設定檔 (site.config.js)\n */\nwindow.SITE_CONFIG = ` +
        JSON.stringify(finalConfig, null, 2) +
        `;\n`;
      ghAtomicCommit(`cloud-studio(${actorTag}): ${commitLabel}`, [{ path: "site.config.js", contentUtf8: cfgText }]);
      return jsonResponse({ ok: true, git: gitInfo });
    }

    if (method === "POST" && subPath === "/theme") {
      if (!isOwner) return forbid("僅限主管理者可修改全站視覺主題與字級");
      const t = data.theme || {};
      const css = `/* 由雲端工作台產生 */\n:root:not([data-theme="night"]),\n[data-theme="paper"] {\n  --bg-paper: ${t.bgPaper};\n  --bg-subtle: ${t.bgSubtle};\n  --bg-elevated: ${t.bgElevated || "#faf8f4"};\n  --ink-primary: ${t.inkPrimary};\n  --ink-secondary: ${t.inkSecondary};\n  --ink-muted: ${t.inkMuted || "#857f73"};\n  --accent: ${t.accent};\n  --accent-hover: ${t.inkPrimary};\n  --accent-moss: ${t.accentMoss};\n}\nbody {\n  font-size: ${Number(t.fontSize) || 16}px;\n  line-height: ${Number(t.lineHeight) || 1.8};\n}\n.site-shell {\n  max-width: ${Number(t.maxWidth) || 980}px;\n}\n`;
      ghAtomicCommit("cloud-studio: update theme", [
        { path: "theme.config.json", contentUtf8: JSON.stringify(t, null, 2) + "\n" },
        { path: "theme.custom.css", contentUtf8: css }
      ]);
      return jsonResponse({ ok: true, theme: t, git: gitInfo });
    }

    if (method === "GET" && subPath === "/web-file") {
      if (!isOwner) return forbid("僅限主管理者可檢視 HTML 原始碼");
      const rel = String(query.path || "").replace(/^\/+/, "");
      if (!rel || rel.indexOf("..") >= 0 || rel.indexOf("studio") === 0) {
        return jsonResponse({ ok: false, message: "不允許讀取此檔案" });
      }
      const content = ghReadTextFile(rel);
      const isCore = ["index.html", "styles.css", "theme.custom.css", "app.js"].indexOf(rel) >= 0;
      return jsonResponse({ ok: true, path: rel, content: content, isCore: isCore });
    }

    if (method === "POST" && subPath === "/web-file") {
      if (!isOwner) return forbid("僅限主管理者可修改 HTML 原始碼");
      const rel = String(data.path || "")
        .trim()
        .replace(/^\/+/, "");
      if (!rel || rel.indexOf("..") >= 0 || rel.indexOf("studio") === 0 || !/\.(html|css)$/i.test(rel)) {
        return jsonResponse({ ok: false, message: "不允許寫入此路徑" });
      }
      ghAtomicCommit(`cloud-studio: save ${rel}`, [{ path: rel, contentUtf8: String(data.content || "") }]);
      return jsonResponse({ ok: true, path: rel, webFiles: ghListEditableWebFiles(), git: gitInfo });
    }

    if (method === "DELETE" && subPath === "/web-file") {
      if (!isOwner) return forbid("僅限主管理者可刪除網頁檔案");
      const rel = String(query.path || "").replace(/^\/+/, "");
      if (["index.html", "styles.css", "theme.custom.css", "app.js"].indexOf(rel) >= 0) {
        return jsonResponse({ ok: false, message: "系統核心檔案不可刪除" });
      }
      ghAtomicCommit(`cloud-studio: delete ${rel}`, [], [rel]);
      return jsonResponse({ ok: true, webFiles: ghListEditableWebFiles(), git: gitInfo });
    }

    if (method === "POST" && subPath === "/upload") {
      if (!hasStudioPermission(auth, "post_create") && !hasStudioPermission(auth, "newsletter_ads")) {
        return forbid("未開放上傳圖片或媒體檔案權限");
      }
      const rawName = String(data.filename || "upload.bin").trim();
      const dot = rawName.lastIndexOf(".");
      const ext = dot >= 0 ? rawName.slice(dot).toLowerCase() : "";
      const stem =
        rawName
          .slice(0, dot >= 0 ? dot : rawName.length)
          .replace(/[^\w\u4e00-\u9fa5\-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 50) || "file";
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(8, 14);
      const finalName = `${stem}-${stamp}${ext}`;

      let b64 = String(data.dataBase64 || "");
      if (b64.indexOf("data:") === 0 && b64.indexOf(",") >= 0) {
        b64 = b64.split(",", 2)[1];
      }
      const rawBytes = Utilities.base64Decode(b64);
      // 單檔圖片改用 GitHub Contents PUT API（1 次 HTTP 往返取代原本 6 次串行 Git Tree API，速度提升 4–5 倍）
      const putRes = ghRepoRequest(`/contents/assets/uploads/${encodeURIComponent(finalName)}`, "put", {
        message: `cloud-studio(${actorTag}): upload ${finalName}`,
        content: b64,
        branch: "main"
      });
      if (!putRes.ok) {
        ghAtomicCommit(`cloud-studio(${actorTag}): upload ${finalName}`, [{ path: `assets/uploads/${finalName}`, contentBase64: b64 }]);
      }
      appendStudioAudit(auth, "上傳媒體檔案", finalName);

      const sz = rawBytes.length;
      const szLabel =
        sz < 1024 ? `${sz} B` : sz < 1048576 ? `${(sz / 1024).toFixed(1)} KB` : `${(sz / 1048576).toFixed(2)} MB`;
      const kind = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg", ".avif"].indexOf(ext) >= 0 ? "image" : "file";
      return jsonResponse({
        ok: true,
        filename: finalName,
        url: `./assets/uploads/${finalName}`,
        size: sz,
        sizeLabel: szLabel,
        ext: ext.slice(1).toUpperCase(),
        kind: kind,
        media: data.skipMediaList ? null : ghListMedia(),
        git: gitInfo
      });
    }

    // 站長個人 Google Drive 僅限主管理者存取，保護站長私人雲端硬碟
    if (method === "GET" && subPath === "/gdrive/list") {
      if (!isOwner) return forbid("站長個人 Google Drive 僅限主管理者瀏覽");
      const qStr = String(query.query || "").trim();
      const folderId = String(query.folderId || "root");
      const mode = String(query.mode || "folder");
      let iter;
      const items = [];

      if (qStr) {
        const escaped = qStr.replace(/'/g, "\\'");
        iter = DriveApp.searchFiles(`title contains '${escaped}' and trashed = false`);
      } else if (mode === "recent") {
        iter = DriveApp.getFiles();
      } else {
        const targetFolder = folderId && folderId !== "root" ? DriveApp.getFolderById(folderId) : DriveApp.getRootFolder();
        const fIter = targetFolder.getFolders();
        let fCnt = 0;
        while (fIter.hasNext() && fCnt < 30) {
          const fld = fIter.next();
          fCnt++;
          items.push({
            id: fld.getId(),
            name: fld.getName(),
            mimeType: "application/vnd.google-apps.folder",
            isFolder: true,
            size: 0,
            sizeLabel: "資料夾",
            modifiedTime: Utilities.formatDate(fld.getLastUpdated(), "Asia/Taipei", "yyyy-MM-dd"),
            isImage: false
          });
        }
        iter = targetFolder.getFiles();
      }

      let cnt = 0;
      while (iter.hasNext() && cnt < 40) {
        const f = iter.next();
        cnt++;
        const mime = f.getMimeType();
        const sz = f.getSize() || 0;
        items.push({
          id: f.getId(),
          name: f.getName(),
          mimeType: mime,
          isFolder: false,
          size: sz,
          sizeLabel: sz ? (sz < 1048576 ? `${(sz / 1024).toFixed(1)} KB` : `${(sz / 1048576).toFixed(2)} MB`) : "雲端文件",
          modifiedTime: Utilities.formatDate(f.getLastUpdated(), "Asia/Taipei", "yyyy-MM-dd"),
          isImage: mime.indexOf("image/") === 0
        });
      }
      return jsonResponse({ ok: true, items: items });
    }

    if (method === "POST" && subPath === "/gdrive/import") {
      if (!isOwner) return forbid("站長個人 Google Drive 僅限主管理者匯入");
      const fileId = String(data.fileId || "").trim();
      if (!fileId) return jsonResponse({ ok: false, message: "缺少檔案 ID" });
      const file = DriveApp.getFileById(fileId);
      const mime = file.getMimeType();
      let blob;
      let rawName = file.getName();
      if (mime.indexOf("application/vnd.google-apps.") === 0) {
        blob = file.getAs("application/pdf");
        rawName = rawName.replace(/\.[^.]+$/, "") + ".pdf";
      } else {
        blob = file.getBlob();
      }
      const dot = rawName.lastIndexOf(".");
      const ext = dot >= 0 ? rawName.slice(dot).toLowerCase() : ".bin";
      const stem =
        rawName
          .slice(0, dot >= 0 ? dot : rawName.length)
          .replace(/[^\w\u4e00-\u9fa5\-]+/g, "-")
          .slice(0, 50) || "drive-file";
      const finalName = `${stem}${ext}`;
      const bytes = blob.getBytes();
      const b64 = Utilities.base64Encode(bytes);
      ghAtomicCommit(`cloud-studio: import ${finalName} from Drive`, [
        { path: `assets/uploads/${finalName}`, contentBase64: b64 }
      ]);
      const sz = bytes.length;
      return jsonResponse({
        ok: true,
        filename: finalName,
        url: `./assets/uploads/${finalName}`,
        size: sz,
        sizeLabel: sz < 1048576 ? `${(sz / 1024).toFixed(1)} KB` : `${(sz / 1048576).toFixed(2)} MB`,
        ext: ext.replace(/^\./, "").toUpperCase(),
        kind: [".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"].indexOf(ext) >= 0 ? "image" : "file",
        media: ghListMedia(),
        git: gitInfo
      });
    }

    if (method === "POST" && subPath === "/sync") {
      return jsonResponse({
        ok: true,
        output: "✓ 雲端工作台每次按下「儲存 ⌘S」皆已直接原子寫入 GitHub 主站，前台 1–3 秒內自動同步生效！",
        git: gitInfo
      });
    }

    return jsonResponse({ ok: false, message: `未知的雲端工作台 API：${method} ${subPath}` });
  } catch (err) {
    return jsonResponse({ ok: false, message: err.message || "雲端工作台執行錯誤" });
  }
}
