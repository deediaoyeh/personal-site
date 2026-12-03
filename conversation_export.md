# 對話精華匯出：《低調走過》個人知識庫與智慧電子報系統（v1.13.1）

> **整理時間**：2026-12-03 (UTC+8) ｜ **專案路徑**：`/Users/deediao/Downloads/Project/personal-site`
> **公開主站**：https://deediaoyeh.github.io/personal-site/ ｜ **本機工作台**：`http://localhost:8788/studio.html`

---

## 一、高層次設計思路摘要

本系統從零打造的整體設計圍繞四個核心原則推進：

1. **零月租費與資料自主權**：採用純靜態前端託管於 GitHub Pages，搭配 Google Workspace（試算表、Gmail、Apps Script、Drive）作為免月費雲端後端，移除多餘的第三方備份站維護負擔，確保文章、講義與訂戶名單 100% 歸站長所有。
2. **本機與雲端雙棲編輯 ＋ 嚴格資安防線**：透過本機 `server.py` 與雲端 `studio-cloud-client.js` 共用同一套 `studio.html` 介面，並以 PBKDF2-SHA256 雜湊、RFC 6238 TOTP 2FA、CSP 標頭、試算表防公式注入與後端欄位級權限隔離保護敏感資料。
3. **內容可讀性、能見度與變現合一**：從靜謐書齋閱讀介面出發，逐步擴充 200MB 附屬教材上傳、講堂 QR Code、SEO/GEO/AEO 靜態全文頁與 `llms.txt`、LINE/Facebook 分享預覽卡、每週六中午 12:00 智慧防重複電子報，以及支援 Gmail CID 內嵌圖片的電子報廣告管理系統。
4. **可回溯、可協作、可複製的工程治理**：建立「變動前強制打包備份 → 語意化升版打標 → 同步維護三份文件」的標準流程，並支援主管理者針對小編精細勾選 8 項權限與個別切換 2FA。

---

## 二、關鍵指令與需求演進

以下彙整本次對話最具代表性的關鍵指令（完整 108 輪逐字紀錄請見 [開發對話提示語與實作紀錄.md](./開發對話提示語與實作紀錄.md)）：

| 階段 | 關鍵指令摘要 | 達成目標 |
| :--- | :--- | :--- |
| **1. 網站定位與離線工作台** | 建立不俗氣的「靜謐書齋」個人知識庫與電子報網站；打造支援 Markdown 與視覺化 HTML、拖曳圖片、YouTube 嵌入與 200MB 附屬教材上傳的離線編輯工作台。 | 完成 `index.html`、`app.js`、`studio.html`、`studio.js`、`server.py` 與 GitHub Releases 教材上傳。 |
| **2. 資安強化與雲端雙重驗證** | 要求工作台具備嚴謹雙重認證（2FA）、加上 CSP 安全標頭，並修復 Apps Script 資安風險（防公式注入、Double Opt-In、寄信速率限制）。 | 建立 PBKDF2 + TOTP 2FA 雲端驗證閘門與資安強化版 `google-workspace-hub.gs`。 |
| **3. 私密點閱與讀者悄悄話** | 設計僅站長可見的站台點閱儀表板（真實停留時間、24 小時分時統計），並將讀者悄悄話信箱置頂加上未讀紅點提醒。 | 完成 `studio-analytics.js` 與每 5 分鐘背景新回應檢查。 |
| **4. 專注主站與 SEO/GEO/AEO** | 放棄 Netlify 備份站改專注 GitHub Pages；導入 SEO/GEO/AEO 三層架構並寫入「自主學習、AI素養、AI揭露、數位應用、AI在教學上的應用」五大關鍵字。 | 升級 `scripts/build_content.py` 產出完整靜態全文頁 `s/*.html`、JSON-LD、`llms.txt` 與 `llms-full.txt`。 |
| **5. 閱讀體驗與社群分享預覽** | 首頁長文前加入最新 3 篇純標題區、支援多種文章排序，並修復 LINE / Facebook 貼連結預覽卡與分享網址。 | 更新 `app.js`、`site.config.js` 與 Open Graph 標籤規格。 |
| **6. 智慧電子報與廣告系統** | 改為每週六中午 12:00 一週一發、自動彙整未發內容並防重複、支援手動勾選發報與刪除未發草稿；建立電子報廣告管理（含 Gmail CID 內嵌圖、點擊追蹤與電子報歸檔頁同步顯示）。 | 完成 `studio.js`、`app.js`、`server.py` 與 `google-workspace-hub.gs` 第 19 版雲端部署。 |
| **7. 團隊小編細分權限系統** | 支援指定小編協作，主管理者可自由勾選 8 項細分權限，預設方案 A（帳密）並可個別切換方案 B（強制 2FA QR Code）。 | 完成 `studio-staff.js`、`StudioStaff` / `StudioAuditLog` 試算表與後端強制權限檢查。 |
| **8. 規則治理與知識文件化** | 建立 Global Rules 省算力規範、撰寫《Gemini AI Pro 新手實戰手冊》與《開發對話提示語與實作紀錄》，並要求每次更新同步維護。 | 完成 `GEMINI.md`、`scripts/export_prompt_log.py` 與三份同步更新文件。 |

---

## 三、最終產出結果

### 1. 核心系統與運作狀態
- **目前正式版本**：`v1.13.1`（全程受 `scripts/version_manager.py` 自動備份與 Git Tag 保護）
- **公開網站主站**：GitHub Pages（含 31 篇內容靜態頁、SEO/GEO/AEO 結構化資料、電子報歸檔頁同步廣告卡）
- **Google 雲端中樞**：Apps Script **第 19 版**（保留既有 `HUB_CONFIG` 金鑰與固定 `/exec` 網址，維護 `Subscribers`、`NewsletterDrafts`、`PageViews`、`Resonance`、`ReaderFeedback`、`NewsletterOpens`、`NewsletterAdClicks`、`StudioStaff`、`StudioAuditLog` 共 9 張工作表）
- **本機編輯工作台**：`server.py`（已修復 macOS SSL 憑證驗證與本機廣告圖自動 Base64 內嵌）

### 2. 核心程式與工具檔案
| 檔案 | 功能職責 |
| :--- | :--- |
| `index.html` / `app.js` / `styles.css` | 公開書齋前台、最新文章區、自選排序、講堂 QR Code、悄悄話與網頁版推薦廣告卡 |
| `studio.html` / `studio.js` / `studio.css` | 雙棲編輯工作台、Markdown/HTML 雙模編輯、未發文章勾選發報、廣告管理與雙重自動保存 |
| `studio-cloud-client.js` / `studio-staff.js` | 雲端 2FA 與小編分流登入閘門、8 項細分權限管理、方案 B QR Code 與動態介面裁剪 |
| `studio-analytics.js` / `studio-media.js` | 私密閱讀數據看板、悄悄話未讀提醒、訂戶開信率與多媒體／教材上傳 |
| `server.py` | 本機雙重驗證伺服器、macOS SSL 根憑證處理、團隊管理代理與本機廣告圖內嵌 |
| `google/google-workspace-hub.gs` | Google 雲端中樞（訂閱、點閱、排程發報、防重複、廣告 CID 內嵌、小編驗證與稽核） |
| `scripts/build_content.py` | 靜態全文頁 `s/*.html`、Schema.org JSON-LD、`llms.txt`、`sitemap.xml` 與 `rss.xml` 建置 |
| `scripts/version_manager.py` / `scripts/export_prompt_log.py` | 變動前備份、語意化版號遞增、HTML 快取字串同步與對話提示語自動打包 |

### 3. 三份同步維護文件
1. **系統功能架構說明書**：[系統管理者功能架構介紹書.md](./系統管理者功能架構介紹書.md)（給潛在用戶的淺白圖解與實境範例）
2. **Gemini AI Pro 新手實戰手冊**：[Gemini_AI_Pro_零基礎打造個人知識庫與電子報系統實戰手冊.md](./Gemini_AI_Pro_零基礎打造個人知識庫與電子報系統實戰手冊.md)（含 Global Rules 省算力設定、第 0–7 步可複製提示詞與模仿範例）
3. **開發對話提示語與實作紀錄**：[開發對話提示語與實作紀錄.md](./開發對話提示語與實作紀錄.md)（收錄完整使用者原話、預期結果分析與 AI 回覆）
