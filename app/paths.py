# -*- coding: utf-8 -*-
"""统一路径解析模块：同时兼容源码运行与 PyInstaller 单文件/目录打包运行。"""
from __future__ import annotations

import os
import sys
from pathlib import Path


def get_bundle_dir() -> Path:
    """只读资源目录（static/、config/ 默认模板）：打包后指向 _MEIPASS，源码运行时指向仓库根目录。"""
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent.parent


def get_runtime_dir() -> Path:
    """可写运行时目录（data/、用户自定义配置）：优先读取 NPO_RUNTIME_DIR，打包后指向可执行文件同级目录。"""
    env_dir = os.environ.get("NPO_RUNTIME_DIR", "").strip()
    if env_dir:
        return Path(env_dir).resolve()
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent
