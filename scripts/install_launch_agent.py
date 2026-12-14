#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
install_launch_agent.py — 將本機編輯工作台 (server.py, port 8788) 註冊為 macOS launchd 常駐服務

效果：
  - 登入 macOS 後自動啟動 http://localhost:8788/
  - 程式意外中止時，launchd 會自動重新啟動（KeepAlive）
  - 不再依賴 AI 助手或終端機視窗是否開著

用法：
  python3 scripts/install_launch_agent.py            # 安裝並立即啟動
  python3 scripts/install_launch_agent.py --status   # 查看服務狀態
  python3 scripts/install_launch_agent.py --uninstall  # 停用並移除
日誌：~/Library/Logs/deediao-studio.log
"""

import argparse
import os
import plistlib
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

LABEL = "tw.deediao.studio"
ROOT_DIR = Path(__file__).resolve().parent.parent
SERVER_PY = ROOT_DIR / "server.py"
PLIST_PATH = Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"
LOG_PATH = Path.home() / "Library" / "Logs" / "deediao-studio.log"
DOMAIN = f"gui/{os.getuid()}"


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


def build_plist() -> dict:
    return {
        "Label": LABEL,
        "ProgramArguments": [sys.executable, str(SERVER_PY)],
        "WorkingDirectory": str(ROOT_DIR),
        "RunAtLoad": True,
        # 只有在非正常結束時才重啟，避免 port 被佔用時無限重試
        "KeepAlive": {"SuccessfulExit": False},
        "ThrottleInterval": 10,
        "ProcessType": "Interactive",
        "EnvironmentVariables": {
            "PATH": "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
            "PYTHONUNBUFFERED": "1",
            "LANG": "zh_TW.UTF-8",
        },
        "StandardOutPath": str(LOG_PATH),
        "StandardErrorPath": str(LOG_PATH),
    }


def bootout():
    run(["launchctl", "bootout", f"{DOMAIN}/{LABEL}"])


def install():
    PLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
    LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    bootout()
    time.sleep(1)
    # 若 8788 已被其他程式佔用，健康檢查會誤判成功，因此先拒絕安裝
    if wait_until_healthy(timeout_sec=2):
        print("❌ 8788 已有其他程式在執行（例如手動啟動的 server.py），請先關閉後再安裝。")
        sys.exit(3)
    LOG_PATH.write_text("", encoding="utf-8")
    with PLIST_PATH.open("wb") as f:
        plistlib.dump(build_plist(), f)
    res = run(["launchctl", "bootstrap", DOMAIN, str(PLIST_PATH)])
    if res.returncode != 0:
        print(f"❌ 註冊失敗：{res.stderr.strip() or res.stdout.strip()}")
        sys.exit(1)
    run(["launchctl", "enable", f"{DOMAIN}/{LABEL}"])

    # 健康檢查：macOS 隱私權保護 (TCC) 會擋下背景程式讀取 ~/Downloads、~/Desktop、~/Documents
    if not wait_until_healthy():
        log_tail = LOG_PATH.read_text(encoding="utf-8", errors="ignore")[-2000:] if LOG_PATH.exists() else ""
        bootout()
        PLIST_PATH.unlink(missing_ok=True)
        if "Operation not permitted" in log_tail:
            real_py = Path(sys.executable).resolve()
            print("❌ macOS 隱私權保護阻擋了背景 Python 讀取專案資料夾，已自動撤回設定（不會無限重試）。")
            print("   請到：系統設定 → 隱私權與安全性 → 完整磁碟取用權限 → 按「+」")
            print("   按 ⌘⇧G 貼上以下路徑並加入、開啟開關：")
            print(f"     {sys.executable}")
            if str(real_py) != sys.executable:
                print(f"     {real_py}")
            py_app = real_py.parent.parent / "Resources" / "Python.app"
            if py_app.exists():
                print(f"     {py_app}")
            print("   完成後重新執行：python3 scripts/install_launch_agent.py")
        else:
            print("❌ 服務啟動後未通過健康檢查，已自動撤回。日誌末段：")
            print(log_tail[-800:])
        sys.exit(2)

    print(f"✅ 已註冊常駐服務 {LABEL}（健康檢查通過）")
    print(f"   設定檔：{PLIST_PATH}")
    print(f"   日誌檔：{LOG_PATH}")
    print("   工作台：http://localhost:8788/studio.html")


def wait_until_healthy(timeout_sec: int = 25) -> bool:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            with urllib.request.urlopen("http://127.0.0.1:8788/", timeout=3) as r:
                if r.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(1.5)
    return False


def uninstall():
    bootout()
    if PLIST_PATH.exists():
        PLIST_PATH.unlink()
    print(f"✅ 已停用並移除常駐服務 {LABEL}")


def status():
    res = run(["launchctl", "print", f"{DOMAIN}/{LABEL}"])
    if res.returncode != 0:
        print("⚪ 尚未註冊常駐服務")
        return
    for line in res.stdout.splitlines():
        s = line.strip()
        if s.startswith(("state =", "pid =", "last exit code =", "runs =")):
            print(f"   {s}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--uninstall", action="store_true")
    ap.add_argument("--status", action="store_true")
    args = ap.parse_args()
    if args.uninstall:
        uninstall()
    elif args.status:
        status()
    else:
        install()


if __name__ == "__main__":
    main()
