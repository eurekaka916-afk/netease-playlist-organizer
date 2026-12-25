# -*- coding: utf-8 -*-
"""跨平台一键启动入口（同时支持源码运行与 PyInstaller 单文件打包运行）。"""
from __future__ import annotations

import argparse
import socket
import threading
import time
import webbrowser

import uvicorn

from app.server import app as fastapi_app


def _find_available_port(host: str, preferred_port: int, max_tries: int = 20) -> int:
    for offset in range(max_tries):
        port = preferred_port + offset
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind((host, port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"端口 {preferred_port} 到 {preferred_port + max_tries - 1} 均被占用，请用 --port 指定其他端口")


def _open_browser_later(url: str) -> None:
    time.sleep(1.2)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main() -> None:
    parser = argparse.ArgumentParser(description="启动歌单自动整理器本地控制台")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址（默认 127.0.0.1）")
    parser.add_argument("--port", type=int, default=8765, help="首选监听端口（默认 8765，占用时自动顺延）")
    parser.add_argument("--no-browser", action="store_true", help="启动时不自动打开浏览器")
    args = parser.parse_args()

    port = _find_available_port(args.host, args.port)
    if port != args.port:
        print(f"提示：默认端口 {args.port} 已被占用，已自动切换至空闲端口 {port}")

    url = f"http://{args.host}:{port}"
    print(f"歌单自动整理器 v2.4 正在启动：{url}")
    if not args.no_browser:
        threading.Thread(target=_open_browser_later, args=(url,), daemon=True).start()

    # 直接传 app 对象而非模块字符串，确保 PyInstaller 冻结打包后 100% 稳定启动
    uvicorn.run(fastapi_app, host=args.host, port=port, reload=False)


if __name__ == "__main__":
    main()
