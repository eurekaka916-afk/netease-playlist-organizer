# -*- coding: utf-8 -*-
"""Provider 包初始化：导出网易云、QQ 音乐、酷狗音乐适配器。"""
from .base import MusicProvider, should_use_env_proxy
from .kugou import KugouProvider
from .netease import NeteaseProvider
from .qqmusic import QQMusicProvider

__all__ = [
    "MusicProvider",
    "NeteaseProvider",
    "QQMusicProvider",
    "KugouProvider",
    "should_use_env_proxy",
]
