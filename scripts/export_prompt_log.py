#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
export_prompt_log.py — 將完整開發對話之「使用者提示語」、「預期達成結果分析」與「AI 回答」打包成獨立 Markdown 文件
每次系統更新發佈時自動執行，同步輸出至專案根目錄與 Artifact 預覽檔。
"""

import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
CONVERSATION_DIR = Path("/Users/deediao/.gemini/antigravity/brain/9216d818-64fe-430b-b9e4-7cbc8b4ff98b")
TRANSCRIPT_PATH = CONVERSATION_DIR / ".system_generated" / "logs" / "transcript.jsonl"
OUT_PROJECT_MD = ROOT_DIR / "開發對話提示語與實作紀錄.md"
OUT_ARTIFACT_MD = CONVERSATION_DIR / "prompt_and_response_log.md"
TW_TZ = timezone(timedelta(hours=8))


def to_tw_time(iso_str: str) -> str:
    if not iso_str:
        return ""
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00")).astimezone(TW_TZ)
        return dt.strftime("%Y-%m-%d %H:%M")
    except Exception:
        return iso_str[:16]


def infer_expected_outcome(prompt_text: str) -> str:
    """依使用者提示語自動推斷該指令想達成的核心預期結果。"""
    p = prompt_text.strip()
    pl = p.lower()

    if not p:
        return "透過附件或截圖補充視覺上下文，讓 AI 依畫面現況接續診斷或執行。"
    if p in ("3", "方案A", "方案a", "第1個作法，直接幫我處理", "好的，幫我執行 完整版", "執行", "直接改，然後放棄NETIFY作為備份站的設計"):
        if "放棄" in p or "netify" in pl or "netlify" in pl:
            return "確認改採純 GitHub Pages ＋ Google Workspace 架構，移除 Netlify 備份站與相關殘留設定，消除建置錯誤與通知干擾。"
        if "完整版" in p:
            return "確認採用完整功能規格（含圖文連結、版位檔期、即時預覽與點擊追蹤）進行實作。"
        return "確認選擇 AI 所提出之特定實作方案，授權 AI 直接進入開發與驗證流程。"
    if "重啟" == p:
        return "重新啟動本機開發伺服器，讓最新修改的程式碼或設定即時生效。"
    if "/compact" in pl:
        return "壓縮過長的對話上下文以釋放算力視窗，同時完整保留專案進度與決策記憶。"
    if "部署 apps script" in pl:
        return "在不覆蓋既有私人金鑰（HUB_CONFIG）的前提下，將最新 Google Apps Script 程式碼同步發佈為雲端新版本並維持原 `/exec` 網址。"
    if "個人品牌網站" in p and "電子報" in p:
        return "建立具備「靜謐書齋」質感（非俗氣 AI 風格）的個人知識累積平台，同時支援電子報訂閱與長期內容沉澱。"
    if "github" in pl and ("netify" in pl or "netlify" in pl) and "google workspace" in pl:
        return "確立免費高可用的多端架構：GitHub 為主站、Google Workspace 為雲端資料庫，並支援自動／手動同步更新。"
    if "記錄下來" in p and "不用徵詢" in p:
        return "建立高度自主且透明的協作模式：AI 主動落實實作並留下完整變更紀錄，僅在需求不明確時詢問確認。"
    if "離線的編輯網站工具" in p or "html編輯器" in pl or "html 編輯器" in pl:
        if "youtube" in pl:
            return "在文章編輯器貼上 YouTube 連結時自動轉為可視化影片縮圖與嵌入式播放器，降低影音排版門檻。"
        if "照片" in p or "雲端硬碟" in p:
            return "讓文章編輯器支援圖片拖曳上傳、附件加入與直接挑選個人 Google Drive 檔案匯入。"
        return "打造不需寫程式碼的視覺化離線編輯工作台（Studio），支援 Markdown 與 HTML 雙模式快速排版發文。"
    if "認證" in p or "csp" in pl or "資安" in p:
        return "強化網站與前後台安全防線（PBKDF2 + TOTP 2FA 雙重驗證、CSP 安全標頭、防試算表公式注入與防垃圾信速率限制）。"
    if "點閱儀表板" in p or "觀看" in p:
        return "建立僅站長本人可見的私密流量與閱讀行為看板（停留時間、分時閱覽、訂戶名單與讀者回饋），前台不顯示數字以免焦慮。"
    if "seo" in pl or "geo" in pl or "aeo" in pl:
        return "導入搜尋引擎（SEO）、AI 生成引用（GEO）與直接答案（AEO）三層架構（靜態全文頁、JSON-LD、llms.txt、核心解答與 Q&A），提升自然與 AI 搜尋能見度。"
    if "關鍵字" in p or "自主學習" in p:
        return "將站長核心專業領域關鍵字與頭銜寫入全站結構化資料與 `llms.txt`，強化個人專業識別度。"
    if "全域規則" in p or "global rules" in pl or "算力節約" in p:
        return "固化台灣繁體中文規範與高效率省配額回應規則，最大化延長 5 小時動態算力配額並減少冗餘輸出。"
    if "排序" in p:
        return "讓長文、筆記與電子報預設由新到舊排列，同時賦予讀者依最早張貼、閱讀時間或成熟度自選排序的彈性。"
    if "開啟" in p and "電子報" in p:
        return "掌握電子報實際開信成效（開信像素追蹤、開信率統計與每位訂戶最近開啟狀態），作為內容優化依據。"
    if "最新文章" in p and "標題" in p:
        return "在首頁深度長文之前新增跨類別的「最新 3 篇文章」精簡標題區，讓回訪讀者一眼看到最新產出。"
    if "line" in pl or "facebook" in pl or "預覽" in p:
        return "確保點擊分享連結永遠複製正確公開網址，且貼到 LINE / Facebook 時穩定顯示標題、摘要與封面圖預覽卡。"
    if "重複" in p and "電子報" in p:
        return "自動彙整上次發報後至昨日全部未發內容（不限篇幅），並在群發前自動比對歷期內容防止重複寄送。"
    if "勾選" in p and "手動發報" in p:
        return "提供自動預勾未發文章的挑選清單，讓站長可自由增減本次要收錄的文章並一鍵產生草稿或直接發報。"
    if "廣告" in p:
        if "不見" in p or "失敗" in p or "圖片" in p or "不完整" in p:
            return "徹底修復電子報廣告設定保存、Gmail 內嵌圖片（CID）與按鈕連結完整顯示，確保手動與自動發報皆穩定嵌入廣告。"
        if "下方同步呈現" in p:
            return "在公開網站的電子報歸檔頁（`#/letters`）清單下方同步展示啟用中之推薦廣告卡，擴大曝光效益。"
        return "建立完整的電子報廣告與推薦位管理系統，支援圖文連結、版位檔期、即時預覽與點擊成效追蹤。"
    if "小編" in p or "權限" in p:
        return "建立多角色協作機制：由主管理者精細勾選每位小編的文章／電子報權限，預設帳密登入並保留個別升級 2FA 的安全彈性。"
    if "週報發報週期" in p or "週六" in p:
        return "將電子報調整為一週一發，預設排程與對外文案全面同步為每週六中午 12:00 寄出。"
    if "刪除" in p and "尚未發出" in p:
        return "允許在派送看板一鍵刪除已整理好或已排程但尚未發出的電子報草稿，同時鎖定保護已發出紀錄。"
    if "手冊" in p and "gemini" in pl:
        return "將完整建置歷程轉化為零基礎新手可照抄執行的實戰手冊（含可複製提示詞、模仿範例與省算力設定），並確保每次系統更新皆同步維護。"
    if "打包成一份獨立文件" in p or "提示語" in p:
        return "完整留存每一次人機協作的原始提示語、意圖分析與實作結果成獨立檔案，並於每次更新後自動同步更新，便於日後回顧與教學分享。"
    if "建議" in p and "修正" in p:
        return "全面盤點系統現況，找出資安、權限、快取與體驗上的潛在缺口並排定優先改善順序。"
    if "高優先" in p:
        return "優先落實盤點出的關鍵修正（小編背景輪詢防護、2FA QR Code 與靜態資源版號自動同步），提升系統穩定度。"
    if "超出可視範圍" in p or "排版" in p:
        return "修復工作台在桌機／筆電視窗下的橫向溢出與無法垂直捲動問題，確保所有表單與按鈕皆可順暢操作。"
    if "測試信" in p or "修bug" in pl or "錯誤" in p or "失敗" in p or "無法" in p or "沒有更新" in p:
        return "定位並根除當下操作回報的程式錯誤、連線／憑證異常或同步失靈問題，驗證恢復正常運作。"
    if "備份" in p or "版本" in p:
        return "建立變更前自動備份與語意化版本編號回溯機制，確保每次改版皆有安全還原點。"
    return "推動系統對應模組的功能擴充、體驗優化或問題排除，並確保修改後穩定上線。"


def extract_user_prompt(raw_content: str) -> tuple[str, list[str]]:
    """從 USER_INPUT 內容萃取出主提示語與檔案內嵌批註。"""
    comments = []
    for m in re.finditer(r"The user's comment was:\s*(.+?)\nThe user commented between lines (\d+) and (\d+)", raw_content):
        comments.append(f"L{m.group(2)}–{m.group(3)} 批註：{m.group(1).strip()}")
    m_req = re.search(r"<USER_REQUEST>\s*([\s\S]*?)\s*</USER_REQUEST>", raw_content)
    req = m_req.group(1).strip() if m_req else raw_content.strip()
    return req, comments


def summarize_response(resp_text: str, max_len: int = 750) -> str:
    txt = str(resp_text or "").strip()
    if not txt:
        return "（本輪為系統確認或等待非同步子代理完成）"
    if len(txt) <= max_len:
        return txt
    cut = txt[:max_len].rsplit("\n", 1)[0].strip()
    return (cut or txt[:max_len]) + "\n\n*（完整回覆較長，此處保留核心實作摘要）*"


def build_prompt_log() -> tuple[int, Path, Path]:
    if not TRANSCRIPT_PATH.exists():
        raise FileNotFoundError(f"找不到對話紀錄檔：{TRANSCRIPT_PATH}")

    turns = []
    current_turn = None

    with TRANSCRIPT_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                continue

            t = obj.get("type")
            if t == "USER_INPUT" and obj.get("source") == "USER_EXPLICIT":
                req, comments = extract_user_prompt(str(obj.get("content", "")))
                current_turn = {
                    "step": obj.get("step_index", 0),
                    "time": to_tw_time(obj.get("created_at", "")),
                    "prompt": req,
                    "comments": comments,
                    "responses": [],
                }
                turns.append(current_turn)
            elif t == "PLANNER_RESPONSE" and current_turn is not None:
                c = str(obj.get("content", "") or "").strip()
                if c:
                    current_turn["responses"].append(c)

    ver_file = ROOT_DIR / "VERSION"
    cur_ver = ver_file.read_text(encoding="utf-8").strip() if ver_file.exists() else "v1.0.0"
    now_str = datetime.now(TW_TZ).strftime("%Y-%m-%d %H:%M")

    lines = [
        f"# 靜謐書齋・開發對話提示語、預期結果與實作紀錄（{cur_ver}）",
        "",
        f"> **自動整理時間**：{now_str} (UTC+8) ｜ **累計互動輪次**：共 {len(turns)} 則提示語",
        "> **文件用途**：完整收錄從零打造本系統以來的所有使用者原始提示語、每則提示語背後的**預期達成結果分析**，以及 AI 對應之實作回覆。每次系統更新發佈時皆自動重新打包同步。",
        "",
        "---",
        "",
    ]

    for idx, turn in enumerate(turns, 1):
        prompt_txt = turn["prompt"] or "（僅附截圖／無文字提示）"
        outcome = infer_expected_outcome(turn["prompt"])
        final_resp = turn["responses"][-1] if turn["responses"] else ""
        resp_summary = summarize_response(final_resp)

        lines.append(f"## 第 {idx:03d} 輪｜`{turn['time']}`")
        lines.append("")
        lines.append("### 1. 使用者提示語（原話）")
        lines.append("```text")
        lines.append(prompt_txt)
        lines.append("```")
        if turn["comments"]:
            lines.append("")
            lines.append("**附帶檔案批註**：")
            for cm in turn["comments"]:
                lines.append(f"- {cm}")
        lines.append("")
        lines.append(f"### 2. 預期達成結果分析")
        lines.append(f"- **目標意圖**：{outcome}")
        lines.append("")
        lines.append("### 3. AI 回覆與實作摘要")
        lines.append(resp_summary)
        lines.append("")
        lines.append("---")
        lines.append("")

    content = "\n".join(lines)
    OUT_PROJECT_MD.write_text(content, encoding="utf-8")
    if CONVERSATION_DIR.exists():
        OUT_ARTIFACT_MD.write_text(content, encoding="utf-8")
    return len(turns), OUT_PROJECT_MD, OUT_ARTIFACT_MD


if __name__ == "__main__":
    count, proj_path, art_path = build_prompt_log()
    print(f"✅ 已打包 {count} 則提示語與回覆 → {proj_path}（並同步至 {art_path}）")
