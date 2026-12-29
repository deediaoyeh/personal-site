#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_content.py — 靜態知識庫索引、全文檢索摘要、社群預覽導頁 (Open Graph)、Sitemap 與 RSS 建置器

功能：
1. 若設定了 GOOGLE_WORKSPACE_FEED_URL，可自動從 Google Workspace 拉取最新內容寫入 content/
2. 掃描 content/{essays,notes,letters}/*.md，解析 YAML Frontmatter 並擷取純文字全文檢索欄位 (searchText)
3. 自動輸出：
   - content/manifest.json（含全文檢索索引，零額外請求）
   - s/<slug>.html（每篇文章獨立的 Open Graph 社群預覽卡與 SEO 導頁，LINE / FB 貼網址自動顯示專屬標題與摘要）
   - assets/og-card.png（書齋溫潤紙感預設社群分享封面圖 1200x630）
   - sitemap.xml & robots.txt（供 Google 搜尋引擎完整收錄單篇文章）
   - rss.xml（RSS 2.0 訂閱源）
"""

import argparse
import json
import os
import re
import urllib.parse
import shutil
import struct
import sys
import urllib.request
import zlib
from datetime import datetime, timedelta, timezone
from html import escape
from pathlib import Path

TW_TZ = timezone(timedelta(hours=8))

ROOT_DIR = Path(__file__).resolve().parent.parent
CONTENT_DIR = ROOT_DIR / "content"
SHARE_DIR = ROOT_DIR / "s"
TYPE_DIRS = {
    "essay": CONTENT_DIR / "essays",
    "note": CONTENT_DIR / "notes",
    "workshop": CONTENT_DIR / "workshops",
    "letter": CONTENT_DIR / "letters",
}


def sync_from_google_workspace():
    if os.environ.get("SKIP_WORKSPACE_SYNC", "").strip() == "1":
        print("偵測為直接推送（push），略過 Google Workspace 回拉步驟，直接重建站台索引。")
        return

    feed_url = os.environ.get("GOOGLE_WORKSPACE_FEED_URL", "").strip()
    token = os.environ.get("GOOGLE_WORKSPACE_SYNC_TOKEN", "").strip()
    if not feed_url:
        return

    sep = "&" if "?" in feed_url else "?"
    url = f"{feed_url}{sep}action=feed&token={token}"
    print("正在向 Google Workspace 儲存空間檢查最新內容⋯")

    req = urllib.request.Request(url, headers={"User-Agent": "WarmCraft-SiteBuilder/1.2"})
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        print(f"[警告] Google Workspace 同步暫時逾時或無法連線，將以現有站台內容繼續建置：{exc}", file=sys.stderr)
        return

    if not payload.get("ok"):
        print(f"[警告] Google Workspace 同步回應異常，將以現有站台內容繼續建置：{payload}", file=sys.stderr)
        return

    synced = 0
    for item in payload.get("items", []):
        doc_type = item.get("type", "note")
        slug = re.sub(r"[^a-zA-Z0-9_-]", "-", item.get("slug", "")).strip("-")
        markdown = item.get("markdown", "")
        if doc_type in TYPE_DIRS and slug and markdown:
            target_dir = TYPE_DIRS[doc_type]
            target_dir.mkdir(parents=True, exist_ok=True)
            (target_dir / f"{slug}.md").write_text(markdown, encoding="utf-8")
            synced += 1

    print(f"已從 Google Workspace 同步更新 {synced} 篇內容。")


def normalize_local_asset_urls(text: str) -> str:
    """避免離線工作區殘留的 http://localhost:8788/assets/... 造成線上網頁與分享頁破圖"""
    if not text:
        return text
    return re.sub(
        r"https?://(?:localhost|127\.0\.0\.1)(?::\d+)?/(?:personal-site/)?(assets/[^\s\"'<>)]+)",
        lambda m: f"./{urllib.parse.unquote(m.group(1))}",
        text,
        flags=re.IGNORECASE,
    )


def parse_frontmatter(raw: str):
    match = re.match(r"^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$", raw.strip())
    if not match:
        return {}, normalize_local_asset_urls(raw)

    meta = {}
    for line in match.group(1).splitlines():
        idx = line.find(":")
        if idx == -1:
            continue
        key = line[:idx].strip()
        val = line[idx + 1 :].strip().strip("\"'")
        meta[key] = val
    return meta, normalize_local_asset_urls(match.group(2))


def strip_to_plain_text(body: str) -> str:
    txt = re.sub(r"<script[\s\S]*?</script>", " ", body, flags=re.I)
    txt = re.sub(r"<style[\s\S]*?</style>", " ", txt, flags=re.I)
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = txt.replace("&nbsp;", " ").replace("&#160;", " ")
    txt = re.sub(r"!\[([^\]]*)\]\([^)]+\)", r" \1 ", txt)
    txt = re.sub(r"\[([^\]]+)\]\([^)]+\)", r" \1 ", txt)
    txt = re.sub(r"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]", lambda m: f" {m.group(2) or m.group(1)} ", txt)
    txt = re.sub(r"https?://\S+", " ", txt)
    txt = re.sub(r"[#*>`~_\-|]", " ", txt)
    txt = re.sub(r"\s+", " ", txt).strip()
    return txt[:5000]


def estimate_reading_time(text: str) -> str:
    clean = re.sub(r"[#*>`_\-\[\]\(\)]", "", text)
    chars = len(clean.strip())
    minutes = max(1, round(chars / 380))
    return f"{minutes} min"


def ensure_og_card_png():
    """以純標準庫產生溫潤書齋紙感 1200x630 PNG 社群分享底圖（無須安裝 Pillow，GitHub Actions 與本機皆可執行）"""
    assets_dir = ROOT_DIR / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    out_png = assets_dir / "og-card.png"
    if out_png.exists() and out_png.stat().st_size > 1000:
        return

    width, height = 1200, 630
    bg = (245, 242, 235)       # #f5f2eb 溫潤書頁紙色
    border = (110, 80, 57)     # #6e5039 書齋琥珀棕外框線
    moss = (72, 86, 67)        # #485643 常青雙細線

    rows = []
    for y in range(height):
        row = bytearray([0])  # Filter type 0 (None)
        in_outer_border = (36 <= y <= 39 or height - 40 <= y <= height - 37)
        in_inner_rule = (52 == y or height - 53 == y)
        in_accent_bar = (288 <= y <= 293)
        for x in range(width):
            if (in_outer_border and 36 <= x <= width - 37) or (
                (36 <= x <= 39 or width - 40 <= x <= width - 37) and 36 <= y <= height - 37
            ):
                row.extend(border)
            elif (in_inner_rule and 52 <= x <= width - 53) or (
                (52 == x or width - 53 == x) and 52 <= y <= height - 53
            ):
                row.extend(moss)
            elif in_accent_bar and 520 <= x <= 680:
                row.extend(border)
            else:
                row.extend(bg)
        rows.append(bytes(row))

    raw_data = b"".join(rows)
    compressed = zlib.compress(raw_data, level=9)

    def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack("!I", len(data)) + chunk_type + data + struct.pack("!I", crc)

    ihdr = struct.pack("!IIBBBBB", width, height, 8, 2, 0, 0, 0)
    png_bytes = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", compressed)
        + png_chunk(b"IEND", b"")
    )
    out_png.write_bytes(png_bytes)



def parse_faqs_meta(raw_val: str) -> list:
    if not raw_val or not str(raw_val).strip():
        return []
    try:
        arr = json.loads(raw_val)
        if not isinstance(arr, list):
            return []
        cleaned = []
        for row in arr:
            if not isinstance(row, dict):
                continue
            q = str(row.get("q", "")).strip()
            a = str(row.get("a", "")).strip()
            if q and a:
                cleaned.append({"q": q, "a": a})
        return cleaned
    except Exception:
        return []


def _inline_md_to_html(text: str, slug_titles: dict) -> str:
    out = escape(text)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    out = re.sub(
        r"!\[([^\]]*)\]\((https?://[^)\s]+|\./[^)\s]+)\)",
        lambda m: f'<img src="{m.group(2)}" alt="{m.group(1)}" loading="lazy" style="max-width:100%;height:auto;" />',
        out,
    )
    out = re.sub(
        r"\[([^\]]+)\]\((https?://[^)\s]+|mailto:[^)\s]+|\./[^)\s]+|#[^)\s]+)\)",
        r'<a href="\2" rel="noopener noreferrer">\1</a>',
        out,
    )
    def _wikilink(m):
        target = m.group(1).strip()
        label = (m.group(2) or slug_titles.get(target) or target).strip()
        if target in slug_titles:
            return f'<a href="./{escape(target)}.html">{label}</a>'
        return label
    out = re.sub(r"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]", _wikilink, out)
    out = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", out)
    out = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", out)
    return out


def render_static_article_html(body: str, doc_format: str, slug_titles: dict) -> str:
    if (doc_format or "markdown").lower() == "html":
        cleaned = re.sub(r"<script[\s\S]*?</script>", "", body or "", flags=re.I)
        cleaned = re.sub(r'\son[a-z]+\s*=\s*(?:"[^"]*"|\'[^\']*\')', "", cleaned, flags=re.I)
        return cleaned.strip()

    lines = (body or "").splitlines()
    html_parts = []
    in_code = False
    code_buf = []
    list_tag = None
    para_buf = []

    def flush_para():
        nonlocal para_buf
        if para_buf:
            joined = "<br />".join(_inline_md_to_html(x, slug_titles) for x in para_buf)
            html_parts.append(f"<p>{joined}</p>")
            para_buf = []

    def close_list():
        nonlocal list_tag
        if list_tag:
            html_parts.append(f"</{list_tag}>")
            list_tag = None

    for raw_line in lines:
        line = raw_line.rstrip()
        if line.strip().startswith("```"):
            flush_para()
            close_list()
            if not in_code:
                in_code = True
                code_buf = []
            else:
                in_code = False
                html_parts.append(f"<pre><code>{escape(chr(10).join(code_buf))}</code></pre>")
            continue
        if in_code:
            code_buf.append(raw_line)
            continue

        stripped = line.strip()
        if not stripped:
            flush_para()
            close_list()
            continue

        if re.match(r"^[-*_]{3,}$", stripped):
            flush_para()
            close_list()
            html_parts.append("<hr />")
            continue

        m_head = re.match(r"^(#{1,4})\s+(.+)$", stripped)
        if m_head:
            flush_para()
            close_list()
            lvl = min(4, max(2, len(m_head.group(1))))
            html_parts.append(f"<h{lvl}>{_inline_md_to_html(m_head.group(2), slug_titles)}</h{lvl}>")
            continue

        if stripped.startswith(">"):
            flush_para()
            close_list()
            qtext = stripped.lstrip(">").strip()
            html_parts.append(f"<blockquote><p>{_inline_md_to_html(qtext, slug_titles)}</p></blockquote>")
            continue

        m_ul = re.match(r"^[-*+]\s+(.+)$", stripped)
        if m_ul:
            flush_para()
            if list_tag != "ul":
                close_list()
                list_tag = "ul"
                html_parts.append("<ul>")
            html_parts.append(f"<li>{_inline_md_to_html(m_ul.group(1), slug_titles)}</li>")
            continue

        m_ol = re.match(r"^\d+\.\s+(.+)$", stripped)
        if m_ol:
            flush_para()
            if list_tag != "ol":
                close_list()
                list_tag = "ol"
                html_parts.append("<ol>")
            html_parts.append(f"<li>{_inline_md_to_html(m_ol.group(1), slug_titles)}</li>")
            continue

        close_list()
        para_buf.append(stripped)

    flush_para()
    close_list()
    if in_code and code_buf:
        html_parts.append(f"<pre><code>{escape(chr(10).join(code_buf))}</code></pre>")
    return "\n".join(html_parts)


def json_ld_script(obj: dict) -> str:
    raw = json.dumps(obj, ensure_ascii=False, indent=2).replace("</", "<\\/")
    return f'<script type="application/ld+json">\n{raw}\n</script>'


def build_llms_files(items: list, raw_bodies: dict, site_url: str, brand_name: str, brand_latin: str, brand_role: str, expertise: list, studio_title: str, studio_desc: str, about_intro: str):
    """產生 GEO 標準檔案 llms.txt 與 llms-full.txt，供 ChatGPT / Perplexity / Claude / Gemini 精準檢索與引用"""
    groups = [
        ("essay", "深度長文 (Essays)"),
        ("note", "知識筆記 (Notes)"),
        ("workshop", "低調上課中 (Workshops)"),
        ("letter", "雙週電子報 (Letters)"),
    ]
    lines = [
        f"# {studio_title}",
        "",
        f"> {studio_desc}",
        "",
        f"作者：{brand_name} ({brand_latin})" + (f" — {brand_role}" if brand_role else ""),
        f"官方主站：{site_url}/",
    ]
    if expertise:
        lines.append("核心專業領域與主題關鍵字：" + "、".join(expertise))

    if about_intro:
        lines.append(f"關於本站：{about_intro}")
    lines.extend([
        "",
        "## 使用與引用指引",
        f"- 本站所有公開文章皆提供完整靜態頁面（`{site_url}/s/<slug>.html`）與結構化資料。",
        f"- 若需引用本站觀點，請標註作者「{brand_name}」並附上對應文章之原始網址。",
        "",
    ])

    for g_type, g_label in groups:
        g_items = [x for x in items if x.get("type") == g_type]
        if not g_items:
            continue
        lines.append(f"## {g_label}")
        for it in g_items:
            url = f"{site_url}/s/{it['slug']}.html"
            summary = it.get("takeaway") or it.get("summary") or ""
            tags_str = f" [{', '.join(it.get('tags', []))}]" if it.get("tags") else ""
            lines.append(f"- [{it['title']}]({url}) ({it.get('date', '')}){tags_str}: {summary}")
        lines.append("")

    lines.extend([
        "## 站台索引資源",
        f"- [全站純文字全文彙整 (llms-full.txt)]({site_url}/llms-full.txt): 完整收錄本站所有公開文章全文、核心結論與常見問答。",
        f"- [Sitemap]({site_url}/sitemap.xml): 搜尋引擎收錄地圖。",
        f"- [RSS Feed]({site_url}/rss.xml): 最新文章訂閱源。",
        "",
    ])
    (ROOT_DIR / "llms.txt").write_text("\n".join(lines), encoding="utf-8")

    full_lines = [
        f"# {studio_title} — 全站知識庫全文彙整",
        "",
        f"> {studio_desc}",
        f"作者：{brand_name} ({brand_latin})" + (f"（{brand_role}）" if brand_role else "") + f" | 主站：{site_url}/ | 更新時間：{datetime.now(TW_TZ).strftime('%Y-%m-%d')}",
        ("核心專業領域：" + "、".join(expertise)) if expertise else "",
        "",
        "---",
        "",
    ]
    for it in items:
        url = f"{site_url}/s/{it['slug']}.html"
        full_lines.append(f"## {it['title']}")
        full_lines.append(f"- 網址：{url}")
        full_lines.append(f"- 分類：{it.get('type', 'essay')} | 日期：{it.get('date', '')} | 閱讀時間：{it.get('readingTime', '')}")
        if it.get("tags"):
            full_lines.append(f"- 主題標籤：{', '.join(it['tags'])}")
        if it.get("takeaway"):
            full_lines.append(f"- 核心結論：{it['takeaway']}")
        full_lines.append("")
        body_raw = raw_bodies.get(it["slug"], "")
        if (it.get("format") or "markdown").lower() == "html":
            full_lines.append(strip_to_plain_text(body_raw))
        else:
            full_lines.append(body_raw.strip())
        if it.get("faqs"):
            full_lines.append("")
            full_lines.append("### 常見問題與解答 (FAQ)")
            for qa in it["faqs"]:
                full_lines.append(f"- **Q：{qa['q']}**")
                full_lines.append(f"  A：{qa['a']}")
        full_lines.append("")
        full_lines.append("---")
        full_lines.append("")

    (ROOT_DIR / "llms-full.txt").write_text("\n".join(full_lines), encoding="utf-8")


def build_share_pages_and_sitemap(
    items: list,
    raw_bodies: dict,
    site_url: str,
    brand_name: str,
    brand_latin: str,
    brand_role: str,
    expertise: list,
    studio_title: str,
    studio_desc: str,
):
    """為每篇文章產生完整 SEO + GEO + AEO 靜態全文頁（含 JSON-LD、核心結論、FAQ 與內鏈），同步更新 sitemap.xml 與 AI 友善 robots.txt"""
    ensure_og_card_png()
    if SHARE_DIR.exists():
        shutil.rmtree(SHARE_DIR)
    SHARE_DIR.mkdir(parents=True, exist_ok=True)

    og_img_url = f"{site_url}/assets/og-card.png"
    type_routes = {"essay": "essays", "note": "notes", "workshop": "workshops", "letter": "letters"}
    type_labels = {"essay": "深度長文", "note": "知識筆記", "workshop": "低調上課中", "letter": "雙週電子報"}
    slug_titles = {it["slug"]: it["title"] for it in items}

    sitemap_urls = [
        f"  <url>\n    <loc>{escape(site_url)}/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>"
    ]

    for it in items:
        slug = it["slug"]
        route_group = type_routes.get(it["type"], "essays")
        target_hash_rel = f"../#/{route_group}/{slug}"
        share_page_url = f"{site_url}/s/{slug}.html"
        title_full = f"{it['title']} · {brand_name}"
        desc_text = (it.get("takeaway") or it.get("summary") or it.get("searchText", "")[:140] or studio_desc).strip()
        meta_desc = f"{desc_text}（{type_labels.get(it['type'], '文章')} · {it.get('readingTime', '')}）"
        body_raw = raw_bodies.get(slug, "")
        # 優先取文章內第一張公開圖片作為 LINE / FB 預覽圖，否則使用 1200x630 書齋封面圖
        item_og_img = og_img_url
        item_og_w, item_og_h, item_og_type = "1200", "630", "image/png"
        m_img = re.search(r'!\[[^\]]*\]\((https?://[^)\s]+|\./assets/[^)\s]+)\)|<img[^>]+src=["\'](https?://[^"\'\s]+|\./assets/[^"\'\s]+)["\']', body_raw, flags=re.I)
        if m_img:
            found_img = (m_img.group(1) or m_img.group(2) or "").strip()
            if found_img.startswith("./"):
                found_img = f"{site_url}/{found_img[2:]}"
            if found_img.startswith("https://") or found_img.startswith("http://"):
                item_og_img = found_img
                item_og_w, item_og_h = "", ""
                low_img = found_img.lower()
                item_og_type = "image/jpeg" if (".jpg" in low_img or ".jpeg" in low_img) else (".webp" in low_img and "image/webp" or "image/png")
        og_img_dims = (
            f'\n  <meta property="og:image:width" content="{item_og_w}" />\n  <meta property="og:image:height" content="{item_og_h}" />'
            if item_og_w and item_og_h else ""
        )
        article_html = render_static_article_html(body_raw, it.get("format", "markdown"), slug_titles)
        word_count = len(it.get("searchText", ""))

        my_tags = set(it.get("tags") or [])
        related = []
        for other in items:
            if other["slug"] == slug:
                continue
            shared = my_tags.intersection(other.get("tags") or [])
            if shared:
                related.append((len(shared), other))
        related.sort(key=lambda x: (x[0], x[1].get("date", "")), reverse=True)
        related_items = [x[1] for x in related[:4]]

        graph = [
            {
                "@type": "BlogPosting",
                "@id": f"{share_page_url}#article",
                "mainEntityOfPage": {"@type": "WebPage", "@id": share_page_url},
                "headline": it["title"],
                "description": desc_text,
                "url": share_page_url,
                "datePublished": it.get("date", ""),
                "dateModified": it.get("date", ""),
                "inLanguage": "zh-Hant",
                "wordCount": word_count,
                "articleSection": type_labels.get(it["type"], "文章"),
                "keywords": ", ".join(it.get("tags") or []),
                "image": og_img_url,
                "author": {
                    "@type": "Person",
                    "name": brand_name,
                    "alternateName": brand_latin,
                    **({"jobTitle": brand_role} if brand_role else {}),
                    **({"knowsAbout": expertise} if expertise else {}),
                    "url": f"{site_url}/",
                },
                "publisher": {
                    "@type": "Person",
                    "name": brand_name,
                    "url": f"{site_url}/",
                },
            },
            {
                "@type": "BreadcrumbList",
                "itemListElement": [
                    {"@type": "ListItem", "position": 1, "name": brand_name, "item": f"{site_url}/"},
                    {"@type": "ListItem", "position": 2, "name": type_labels.get(it["type"], "文章"), "item": f"{site_url}/#/{route_group}"},
                    {"@type": "ListItem", "position": 3, "name": it["title"], "item": share_page_url},
                ],
            },
        ]
        faqs = it.get("faqs") or []
        if faqs:
            graph.append({
                "@type": "FAQPage",
                "mainEntity": [
                    {
                        "@type": "Question",
                        "name": qa["q"],
                        "acceptedAnswer": {"@type": "Answer", "text": qa["a"]},
                    }
                    for qa in faqs
                ],
            })
        ld_html = json_ld_script({"@context": "https://schema.org", "@graph": graph})

        takeaway_html = ""
        if it.get("takeaway"):
            takeaway_html = f"""
    <aside class="aeo-takeaway" aria-label="核心結論快覽">
      <div class="aeo-kicker">KEY TAKEAWAY · 核心結論快覽</div>
      <p>{escape(it['takeaway'])}</p>
    </aside>"""

        def fix_subdir_url(u: str) -> str:
            u = str(u or "").strip()
            if u.startswith("./assets/") or u.startswith("./content/"):
                return "../" + u[2:]
            if u.startswith("assets/"):
                return "../" + u
            return u

        def normalize_res_key(u: str) -> str:
            s = str(u or "").strip()
            s = re.sub(r"^\.\./", "", s)
            s = re.sub(r"^\./", "", s).lstrip("/")
            if site_url and s.startswith(site_url + "/"):
                s = s[len(site_url) + 1 :]
            return s[:240]

        resources_html = ""
        res_list = it.get("resources") or []
        if not res_list and it.get("resourceUrl"):
            res_list = [{"label": it.get("resourceLabel") or "開啟附屬教材", "url": it["resourceUrl"]}]
        if res_list:
            res_links = "".join(
                f'<li><a href="{escape(fix_subdir_url(r.get("url", "")))}" target="_blank" rel="noopener noreferrer" data-resource-key="{escape(normalize_res_key(r.get("url", "")))}" data-resource-label="{escape(r.get("label", "附屬教材"))}">{escape(r.get("label", "附屬教材"))}</a> '
                f'<span class="dl-badge" data-dl-count-for="{escape(normalize_res_key(r.get("url", "")))}">已下載 0 次</span></li>'
                for r in res_list if r.get("url")
            )
            if res_links:
                resources_html = f"""
    <section class="static-box" aria-label="本篇附屬教材與連結">
      <div class="aeo-kicker">RESOURCES · 附屬教材與連結</div>
      <ul>{res_links}</ul>
    </section>"""

        # 靜態頁位於 s/ 子目錄下，將內文中的 ./assets/ 與 ./content/ 相對路徑改寫為 ../assets/
        article_html = re.sub(
            r'((?:src|href)=["\'])\./(assets|content)/',
            r'\1../\2/',
            article_html,
            flags=re.I,
        )

        faq_html = ""
        if faqs:
            faq_items = "".join(
                f'<details open><summary>{escape(qa["q"])}</summary><p>{escape(qa["a"])}</p></details>'
                for qa in faqs
            )
            faq_html = f"""
    <section class="aeo-faq" aria-label="常見問題與解答">
      <div class="aeo-kicker">FAQ · 常見問題與解答</div>
      {faq_items}
    </section>"""

        related_html = ""
        if related_items:
            rel_links = "".join(
                f'<li><a href="./{escape(r["slug"])}.html">{escape(r["title"])}</a> <span class="muted">({escape(r.get("date", ""))})</span></li>'
                for r in related_items
            )
            related_html = f"""
    <nav class="static-box" aria-label="同主題延伸閱讀">
      <div class="aeo-kicker">RELATED · 同主題延伸閱讀</div>
      <ul>{rel_links}</ul>
    </nav>"""

        tags_html = ""
        if it.get("tags"):
            tags_html = '<div class="tags">' + "".join(f'<span>#{escape(t)}</span>' for t in it["tags"]) + "</div>"

        dl_tracker_script = ""
        hub_url = ""
        try:
            cfg_path = ROOT_DIR / "site.config.js"
            if cfg_path.exists():
                m_cfg = re.search(r"window\.SITE_CONFIG\s*=\s*(\{[\s\S]*\})\s*;?\s*$", cfg_path.read_text(encoding="utf-8"))
                if m_cfg:
                    hub_url = str((json.loads(m_cfg.group(1)).get("newsletter") or {}).get("googleScriptUrl") or "").strip()
        except Exception:
            hub_url = ""
        if resources_html and hub_url:
            hub_url_js = json.dumps(hub_url)
            slug_js = json.dumps(slug)
            dl_tracker_script = (
                "<script>\n"
                "(function() {\n"
                f"  var url = {hub_url_js};\n"
                f"  var slug = {slug_js};\n"
                "  var badges = document.querySelectorAll('.dl-badge[data-dl-count-for]');\n"
                "  if (!url || !badges.length) return;\n"
                "  var vh = '';\n"
                "  try { vh = localStorage.getItem('deediao_anon_vh') || ('s-' + Math.random().toString(36).slice(2, 10)); localStorage.setItem('deediao_anon_vh', vh); } catch (e) { vh = 'static'; }\n"
                "  function applyCounts(c) {\n"
                "    if (!c) return;\n"
                "    badges.forEach(function(b) {\n"
                "      var k = b.getAttribute('data-dl-count-for') || '';\n"
                "      var n = Number(c[k] || 0);\n"
                "      b.dataset.count = String(n);\n"
                "      b.textContent = '已下載 ' + n + ' 次';\n"
                "    });\n"
                "  }\n"
                "  fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'get_resource_downloads', slug: slug }) })\n"
                "    .then(function(r) { return r.json(); }).then(function(d) { if (d && d.ok && d.counts) applyCounts(d.counts); }).catch(function() {});\n"
                "  document.querySelectorAll('a[data-resource-key]').forEach(function(a) {\n"
                "    a.addEventListener('click', function() {\n"
                "      var k = a.getAttribute('data-resource-key') || '';\n"
                "      if (!k) return;\n"
                "      var b = document.querySelector('.dl-badge[data-dl-count-for=\"' + k.replace(/\"/g, '\\\\\"') + '\"]');\n"
                "      if (b) { var n = Number(b.dataset.count || '0') + 1; b.dataset.count = String(n); b.textContent = '已下載 ' + n + ' 次'; }\n"
                "      fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'track_resource_download', slug: slug, resourceKey: k, label: a.getAttribute('data-resource-label') || '', url: a.getAttribute('href') || '', visitorHash: vh }), keepalive: true })\n"
                "        .then(function(r) { return r.json(); }).then(function(d) { if (d && d.ok && d.counts) applyCounts(d.counts); }).catch(function() {});\n"
                "    });\n"
                "  });\n"
                "})();\n"
                "</script>"
            )

        share_html = f"""<!DOCTYPE html>
<html lang="zh-Hant" data-target-route="{escape(target_hash_rel)}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; object-src 'none'; base-uri 'self'" />
  <title>{escape(title_full)}</title>
  <meta name="description" content="{escape(meta_desc)}" />
  <meta name="author" content="{escape(brand_name)}" />
  <link rel="canonical" href="{escape(share_page_url)}" />
  <link rel="alternate" type="application/rss+xml" title="RSS Feed" href="../rss.xml" />
  <link rel="alternate" type="text/plain" title="LLMs.txt" href="../llms.txt" />
  <meta property="og:locale" content="zh_TW" />
  <meta property="og:site_name" content="{escape(studio_title)}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="{escape(it['title'])}" />
  <meta property="og:description" content="{escape(meta_desc)}" />
  <meta property="og:url" content="{escape(share_page_url)}" />
  <meta property="og:image" content="{escape(item_og_img)}" />
  <meta property="og:image:secure_url" content="{escape(item_og_img)}" />
  <meta property="og:image:type" content="{item_og_type}" />{og_img_dims}
  <meta property="og:image:alt" content="{escape(it['title'])}" />
  <meta property="article:published_time" content="{escape(it.get('date', ''))}" />
  <meta property="article:author" content="{escape(brand_name)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="{escape(it['title'])}" />
  <meta name="twitter:description" content="{escape(meta_desc)}" />
  <meta name="twitter:image" content="{escape(item_og_img)}" />
  {ld_html}
  <style>
    body {{ font-family: "Noto Serif TC", Georgia, serif; background: #f5f2eb; color: #1d1c19; margin: 0; line-height: 1.9; }}
    .wrap {{ max-width: 740px; margin: 0 auto; padding: 28px 22px 64px; }}
    .topbar {{ display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; padding-bottom: 16px; border-bottom: 1px solid rgba(29,28,25,0.12); margin-bottom: 28px; font-size: 0.88rem; }}
    .topbar a {{ color: #6e5039; text-decoration: none; display: inline-flex; align-items: center; gap: 8px; }}
    .topbar .brand-logo {{ height: 51px; width: auto; display: block; object-fit: contain; }}
    .topbar .cta {{ background: #1d1c19; color: #f5f2eb; padding: 6px 14px; border-radius: 2px; }}
    .crumb {{ font-size: 0.82rem; color: #6e6a61; margin-bottom: 10px; }}
    .crumb a {{ color: #6e5039; text-decoration: none; }}
    h1 {{ font-weight: 500; font-size: 1.9rem; line-height: 1.38; margin: 8px 0 14px; }}
    .subtitle {{ color: #534f46; font-size: 1.02rem; margin: 0 0 14px; }}
    .tags {{ display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 22px; }}
    .tags span {{ font-size: 0.8rem; color: #6e5039; background: #ece7dd; padding: 2px 10px; border-radius: 2px; }}
    .aeo-takeaway {{ background: #fbf9f4; border: 1px solid rgba(110,80,57,0.28); border-left: 4px solid #6e5039; padding: 16px 20px; margin: 22px 0 28px; }}
    .aeo-kicker {{ font-family: ui-monospace, Menlo, monospace; font-size: 0.74rem; letter-spacing: 0.08em; color: #6e5039; margin-bottom: 8px; }}
    .aeo-takeaway p {{ margin: 0; font-size: 1.02rem; }}
    .prose h2 {{ font-size: 1.35rem; margin: 32px 0 12px; font-weight: 500; }}
    .prose h3 {{ font-size: 1.15rem; margin: 24px 0 10px; font-weight: 500; }}
    .prose blockquote {{ border-left: 3px solid #6e5039; margin: 18px 0; padding: 4px 16px; color: #534f46; background: rgba(110,80,57,0.04); }}
    .prose pre {{ background: #ece7dd; padding: 14px; overflow-x: auto; font-size: 0.88rem; }}
    .prose a {{ color: #6e5039; }}
    .aeo-faq, .static-box {{ margin-top: 32px; padding: 18px 20px; background: #fbf9f4; border: 1px solid rgba(29,28,25,0.12); }}
    .aeo-faq details {{ border-top: 1px solid rgba(29,28,25,0.08); padding: 10px 0; }}
    .aeo-faq details:first-of-type {{ border-top: none; }}
    .aeo-faq summary {{ cursor: pointer; font-weight: 600; color: #1d1c19; }}
    .aeo-faq p {{ margin: 8px 0 0; color: #3d3a33; }}
    .static-box ul {{ margin: 8px 0 0; padding-left: 20px; }}
    .static-box li {{ margin: 6px 0; }}
    .static-box a {{ color: #6e5039; }}
    .dl-badge {{ display: inline-block; margin-left: 8px; padding: 2px 8px; font-size: 0.76rem; color: #534f46; background: #ece7dd; border: 1px solid rgba(29,28,25,0.14); border-radius: 999px; vertical-align: middle; }}
    .muted {{ color: #6e6a61; font-size: 0.84rem; }}
    footer {{ margin-top: 44px; padding-top: 18px; border-top: 1px solid rgba(29,28,25,0.12); font-size: 0.84rem; color: #6e6a61; }}
    footer a {{ color: #6e5039; }}
    .prose img, .prose video, .prose iframe {{ max-width: 100%; height: auto; }}
    .prose table {{ display: block; width: 100%; overflow-x: auto; }}
    @media (max-width: 640px) {{
      body {{ font-size: 16.5px; line-height: 1.88; }}
      .wrap {{ padding: 18px 16px 56px; }}
      .topbar {{ flex-direction: column; align-items: flex-start; gap: 10px; }}
      .topbar .cta {{ width: 100%; text-align: center; box-sizing: border-box; padding: 9px 12px; }}
      h1 {{ font-size: 1.5rem; }}
      .prose {{ overflow-wrap: anywhere; word-break: break-word; }}
      .static-box li {{ display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }}
      .dl-badge {{ margin-left: 0; }}
    }}
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <a href="../"><span><strong>{escape(brand_name)}</strong> · {escape(brand_latin)}</span><img src="../assets/brand-logo.png" alt="{escape(brand_name)}標誌" class="brand-logo" /></a>
      <a class="cta" href="{escape(target_hash_rel)}">在互動書齋版閱讀（目錄／夜讀／悄悄話）→</a>
    </header>
    <article>
      <div class="crumb"><a href="../">首頁</a> / <a href="../#/{route_group}">{escape(type_labels.get(it['type'], '文章'))}</a> · {escape(it.get('date', ''))} · {escape(it.get('readingTime', ''))}</div>
      <h1>{escape(it['title'])}</h1>
      <p class="subtitle">{escape(it.get('summary') or '')}</p>
      {tags_html}
      {takeaway_html}
      {resources_html}
      <div class="prose">
{article_html}
      </div>
      {faq_html}
      {related_html}
    </article>
    <footer>
      作者：{escape(brand_name)}（{escape(studio_title)}）｜原始出處：<a href="{escape(share_page_url)}">{escape(share_page_url)}</a>｜<a href="../llms.txt">AI 知識索引 (llms.txt)</a>
    </footer>
  </div>
  {dl_tracker_script}
</body>
</html>
"""
        (SHARE_DIR / f"{slug}.html").write_text(share_html, encoding="utf-8")
        lastmod = it.get("date", "")
        lastmod_tag = f"\n    <lastmod>{escape(lastmod)}</lastmod>" if re.match(r"^\d{4}-\d{2}-\d{2}$", lastmod) else ""
        sitemap_urls.append(
            f"  <url>\n    <loc>{escape(share_page_url)}</loc>{lastmod_tag}\n    <changefreq>monthly</changefreq>\n    <priority>0.8</priority>\n  </url>"
        )

    sitemap_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "\n".join(sitemap_urls)
        + "\n</urlset>\n"
    )
    (ROOT_DIR / "sitemap.xml").write_text(sitemap_xml, encoding="utf-8")
    robots_txt = "\n".join([
        "# 歡迎搜尋引擎與 AI 檢索引擎收錄公開知識庫文章，並禁止存取私人編輯後台",
        "User-agent: *",
        "Allow: /",
        "Disallow: /studio.html",
        "",
        "User-agent: GPTBot",
        "Allow: /",
        "Disallow: /studio.html",
        "",
        "User-agent: OAI-SearchBot",
        "Allow: /",
        "Disallow: /studio.html",
        "",
        "User-agent: ChatGPT-User",
        "Allow: /",
        "Disallow: /studio.html",
        "",
        "User-agent: PerplexityBot",
        "Allow: /",
        "Disallow: /studio.html",
        "",
        "User-agent: ClaudeBot",
        "Allow: /",
        "Disallow: /studio.html",
        "",
        "User-agent: Google-Extended",
        "Allow: /",
        "Disallow: /studio.html",
        "",
        f"Sitemap: {site_url}/sitemap.xml",
        f"# LLMs-txt: {site_url}/llms.txt",
        "",
    ])
    (ROOT_DIR / "robots.txt").write_text(robots_txt, encoding="utf-8")


def build_manifest_and_rss():
    items = []
    raw_bodies = {}
    for doc_type, folder in TYPE_DIRS.items():
        folder.mkdir(parents=True, exist_ok=True)
        for md_path in sorted(folder.glob("*.md")):
            raw = md_path.read_text(encoding="utf-8")
            meta, body = parse_frontmatter(raw)
            slug = meta.get("slug") or md_path.stem
            tags = [t.strip() for t in re.split(r"[,，、]+", meta.get("tags", "")) if t.strip()]
            links = [l.strip() for l in re.split(r"[,，、]+", meta.get("links", "")) if l.strip()]
            plain_text = strip_to_plain_text(body)

            auto_summary = meta.get("summary", "").strip()
            if not auto_summary and plain_text:
                auto_summary = plain_text[:78] + ("⋯" if len(plain_text) > 78 else "")

            entry = {
                "title": meta.get("title", slug),
                "slug": slug,
                "type": meta.get("type", doc_type),
                "format": meta.get("format", "markdown"),
                "date": meta.get("date", "2026-01-01"),
                "readingTime": meta.get("readingTime") or estimate_reading_time(body),
                "summary": auto_summary,
                "tags": tags,
                "links": links,
                "path": f"./content/{folder.name}/{md_path.name}",
                "searchText": plain_text,
            }
            if meta.get("resourceUrl", "").strip():
                entry["resourceUrl"] = meta["resourceUrl"].strip()
                entry["resourceLabel"] = meta.get("resourceLabel", "").strip() or "開啟本篇附屬教材／資料庫"
            if meta.get("resources", "").strip():
                try:
                    parsed_res = json.loads(meta["resources"])
                    if isinstance(parsed_res, list) and parsed_res:
                        entry["resources"] = parsed_res
                except Exception:
                    pass
            if "stage" in meta:
                entry["stage"] = meta["stage"]
            if "noteCode" in meta:
                entry["noteCode"] = meta["noteCode"]
            if str(meta.get("pinned", "")).strip().lower() in ("true", "1", "yes"):
                entry["pinned"] = True
            if meta.get("takeaway", "").strip():
                entry["takeaway"] = meta["takeaway"].strip()
            parsed_faqs = parse_faqs_meta(meta.get("faqs", ""))
            if parsed_faqs:
                entry["faqs"] = parsed_faqs
            raw_bodies[slug] = body
            if "issue" in meta:
                try:
                    entry["issue"] = int(meta["issue"])
                except ValueError:
                    entry["issue"] = meta["issue"]

            items.append(entry)

    items.sort(
        key=lambda x: (
            x.get("date", ""),
            [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", str(x.get("slug", "")))],
        ),
        reverse=True,
    )

    manifest = {
        "updatedAt": datetime.now(TW_TZ).strftime("%Y-%m-%dT%H:%M:%S+08:00"),
        "count": len(items),
        "items": items,
    }
    manifest_path = CONTENT_DIR / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    studio_title = "個人知識庫與電子報"
    studio_desc = "這裡是一座持續生長的個人知識庫。"
    brand_name = "低調走過"
    brand_latin = "Deediao"
    brand_role = ""
    expertise = []
    about_intro = ""
    same_as = []
    cfg_path = ROOT_DIR / "site.config.js"
    if cfg_path.exists():
        raw_cfg = cfg_path.read_text(encoding="utf-8")
        m_cfg = re.search(r"window\.SITE_CONFIG\s*=\s*(\{[\s\S]*\})\s*;?\s*$", raw_cfg)
        if m_cfg:
            try:
                cfg_obj = json.loads(m_cfg.group(1))
                brand_obj = cfg_obj.get("brand", {})
                studio_title = brand_obj.get("studioTitle", studio_title)
                studio_desc = brand_obj.get("tagline", studio_desc)
                brand_name = brand_obj.get("name", brand_name)
                brand_latin = brand_obj.get("latinName", brand_latin)
                brand_role = str(brand_obj.get("role") or "").strip()
                raw_exp = brand_obj.get("expertise") or []
                if isinstance(raw_exp, list):
                    expertise = [str(x).strip() for x in raw_exp if str(x).strip()]
                about_intro = str((cfg_obj.get("about") or {}).get("intro") or "").strip()
                for lk in cfg_obj.get("links") or []:
                    u = str(lk.get("url") or "").strip()
                    if u.startswith("http://") or u.startswith("https://"):
                        same_as.append(u)
            except Exception:
                pass

    site_url = os.environ.get("SITE_BASE_URL", "https://deediaoyeh.github.io/personal-site").rstrip("/")

    # 產生每篇文章的 SEO/GEO/AEO 靜態全文頁 (s/<slug>.html)、og-card.png、sitemap.xml、robots.txt 與 llms.txt
    build_share_pages_and_sitemap(items, raw_bodies, site_url, brand_name, brand_latin, brand_role, expertise, studio_title, studio_desc)
    build_llms_files(items, raw_bodies, site_url, brand_name, brand_latin, brand_role, expertise, studio_title, studio_desc, about_intro)

    index_path = ROOT_DIR / "index.html"
    if index_path.exists():
        ver = datetime.now(TW_TZ).strftime("%Y%m%d%H%M%S")
        idx_html = index_path.read_text(encoding="utf-8")
        idx_html = re.sub(r"<title>.*?</title>", f"<title>{escape(studio_title)}</title>", idx_html)
        idx_html = re.sub(
            r'(<meta\s+name="description"\s+content=")[^"]*(")',
            rf"\g<1>{escape(studio_desc)}\2",
            idx_html,
        )
        idx_html = re.sub(
            r'(<meta\s+property="og:site_name"\s+content=")[^"]*(")',
            rf"\g<1>{escape(studio_title)}\2",
            idx_html,
        )
        idx_html = re.sub(
            r'(<meta\s+property="og:title"\s+content=")[^"]*(")',
            rf"\g<1>{escape(studio_title)}\2",
            idx_html,
        )
        idx_html = re.sub(
            r'(<meta\s+property="og:description"\s+content=")[^"]*(")',
            rf"\g<1>{escape(studio_desc)}\2",
            idx_html,
        )
        idx_html = re.sub(
            r'(<meta\s+property="og:image"\s+content=")[^"]*(")',
            rf"\g<1>{escape(site_url + '/assets/og-card.png')}\2",
            idx_html,
        )
        idx_html = re.sub(
            r'(<span[^>]*id="brand-name"[^>]*>).*?(</span>)',
            rf"\g<1>{escape(brand_name)}\2",
            idx_html,
        )
        idx_html = re.sub(
            r'(<span[^>]*id="brand-latin"[^>]*>).*?(</span>)',
            rf"\g<1>{escape(brand_latin)}\2",
            idx_html,
        )
        idx_html = re.sub(
            r'(\./(?:site\.config\.js|qrcode\.js|theme\.custom\.css|styles\.css|app\.js))(?:\?v=[^"\']+)?',
            rf"\1?v={ver}",
            idx_html,
        )
        home_graph = [
            {
                "@type": "WebSite",
                "@id": f"{site_url}/#website",
                "name": studio_title,
                "alternateName": brand_name,
                "url": f"{site_url}/",
                "description": studio_desc,
                "inLanguage": "zh-Hant",
                **({"keywords": ", ".join(expertise)} if expertise else {}),
            },
            {
                "@type": "Person",
                "@id": f"{site_url}/#author",
                "name": brand_name,
                "alternateName": brand_latin,
                **({"jobTitle": brand_role} if brand_role else {}),
                **({"knowsAbout": expertise} if expertise else {}),
                "url": f"{site_url}/",
                "description": about_intro or studio_desc,
                **({"sameAs": same_as} if same_as else {}),
            },
        ]
        home_ld = "<!-- JSONLD:START -->\n  " + json_ld_script({"@context": "https://schema.org", "@graph": home_graph}).replace("\n", "\n  ") + "\n  <!-- JSONLD:END -->"
        if expertise:
            idx_html = re.sub(
                r'(<meta\s+name="keywords"\s+content=")[^"]*(")',
                rf'\g<1>{escape(", ".join(expertise))}\2',
                idx_html,
            )
        idx_html = re.sub(r"<!-- JSONLD:START -->[\s\S]*?<!-- JSONLD:END -->", lambda _: home_ld, idx_html)
        index_path.write_text(idx_html, encoding="utf-8")

    studio_path = ROOT_DIR / "studio.html"
    if studio_path.exists():
        ver = datetime.now(TW_TZ).strftime("%Y%m%d%H%M%S")
        site_ver = (
            (ROOT_DIR / "VERSION").read_text(encoding="utf-8").strip()
            if (ROOT_DIR / "VERSION").exists()
            else "v1.0.0"
        )
        st_html = studio_path.read_text(encoding="utf-8")
        st_html = re.sub(
            r'(<span[^>]*id="studio-version-badge"[^>]*>).*?(</span>)',
            rf"\g<1>{escape(site_ver)}\2",
            st_html,
        )
        st_html = re.sub(
            r'(<strong[^>]*id="display-site-version"[^>]*>).*?(</strong>)',
            rf"\g<1>{escape(site_ver)}\2",
            st_html,
        )
        st_html = re.sub(
            r'(\./(?:site\.config\.js|styles\.css|theme\.custom\.css|studio\.css|studio-cloud-client\.js|studio\.js|studio-media\.js|studio-analytics\.js))(?:\?v=[^"\']+)?',
            rf"\1?v={ver}",
            st_html,
        )
        studio_path.write_text(st_html, encoding="utf-8")

    rss_items = []
    for it in items:
        link = f"{site_url}/s/{it['slug']}.html"
        rss_items.append(
            f"""    <item>
      <title>{escape(it['title'])}</title>
      <link>{escape(link)}</link>
      <guid>{escape(link)}</guid>
      <pubDate>{escape(it['date'])}</pubDate>
      <description>{escape(it['summary'])}</description>
    </item>"""
        )

    rss_xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>{escape(studio_title)}</title>
    <link>{escape(site_url)}</link>
    <description>{escape(studio_desc)}</description>
    <language>zh-TW</language>
{chr(10).join(rss_items)}
  </channel>
</rss>
"""
    (ROOT_DIR / "rss.xml").write_text(rss_xml, encoding="utf-8")
    print(f"索引建置完成：共收錄 {len(items)} 篇內容 → content/manifest.json、s/*.html、llms.txt、sitemap.xml & rss.xml")


def bundle_public_site(dest_name: str):
    """打包公開網站與受雲端雙重驗證保護之前端工作台介面（嚴格排除本機 server.py / scripts / 私密金鑰檔）"""
    dest = (ROOT_DIR / dest_name).resolve()
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True, exist_ok=True)

    for html_file in ROOT_DIR.glob("*.html"):
        shutil.copy2(html_file, dest / html_file.name)

    for static_name in (
        "VERSION",
        "styles.css",
        "theme.custom.css",
        "site.config.js",
        "qrcode.js",
        "share-redirect.js",
        "app.js",
        "rss.xml",
        "sitemap.xml",
        "robots.txt",
        "llms.txt",
        "llms-full.txt",
        "studio.css",
        "studio-cloud-client.js",
        "studio.js",
        "studio-media.js",
        "studio-analytics.js",
        "_redirects",
        "_headers",
    ):
        src = ROOT_DIR / static_name
        if src.exists():
            shutil.copy2(src, dest / static_name)

    for folder_name in ("content", "assets", "pages", "s"):
        src_dir = ROOT_DIR / folder_name
        if src_dir.exists():
            shutil.copytree(src_dir, dest / folder_name)

    print(f"公開發佈套件已產生至：{dest_name}/（含社群預覽導頁、全文檢索與雲端 2FA 工作台前端）")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle-public", default="", help="輸出排除編輯器的乾淨公開目錄")
    args = parser.parse_args()
    try:
        sync_from_google_workspace()
        build_manifest_and_rss()
        if args.bundle_public:
            bundle_public_site(args.bundle_public)
    except Exception as exc:
        print(f"[錯誤] {exc}", file=sys.stderr)
        sys.exit(1)
