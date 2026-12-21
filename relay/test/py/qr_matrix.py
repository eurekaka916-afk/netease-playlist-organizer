# -*- coding: utf-8 -*-
"""二维码校验：用 Python qrcode 库生成同内容矩阵（纠错 M、字节模式）比对版本与尺寸，
并在 OpenCV 可用时把 JS 生成的矩阵渲染成图片做真实解码。

stdin：{"cases": [{"text": "...", "matrix": [[bool, ...], ...]}]}
OpenCV 需要由环境变量 PYTHONPATH 提供（例如 pip install --target 到临时目录），不可用时 decoded 为 null。
"""
import json
import sys

import qrcode
from qrcode.constants import ERROR_CORRECT_M

try:
    import cv2
    import numpy as np
except Exception:  # noqa: BLE001
    cv2 = None
    np = None


def render(matrix, scale, quiet):
    n = len(matrix)
    size = (n + quiet * 2) * scale
    img = np.full((size, size), 255, dtype=np.uint8)
    for r in range(n):
        for c in range(n):
            if matrix[r][c]:
                y, x = (r + quiet) * scale, (c + quiet) * scale
                img[y : y + scale, x : x + scale] = 0
    return img


def decode(matrix):
    """OpenCV 探测器对个别有效二维码不稳定，因此多尺度、多探测器重试，任一成功即可。"""
    if cv2 is None:
        return None
    detectors = [cv2.QRCodeDetector()]
    if hasattr(cv2, "QRCodeDetectorAruco"):
        detectors.append(cv2.QRCodeDetectorAruco())
    for scale in (10, 6, 8, 12, 5, 4, 16):
        for quiet in (4, 6):
            img = render(matrix, scale, quiet)
            for det in detectors:
                text, _, _ = det.detectAndDecode(img)
                if text:
                    return text
    return ""


def main():
    data = json.loads(sys.stdin.read())
    out = []
    for case in data["cases"]:
        qr = qrcode.QRCode(error_correction=ERROR_CORRECT_M, border=0, box_size=1)
        qr.add_data(case["text"].encode("utf-8"))
        qr.make(fit=True)
        py_matrix = [[bool(c) for c in row] for row in qr.get_matrix()]
        out.append(
            {
                "py_version": qr.version,
                "py_size": len(py_matrix),
                "js_size": len(case["matrix"]),
                "matrix_equal": py_matrix == case["matrix"],
                "decoded": decode(case["matrix"]),
                "cv2_available": cv2 is not None,
            }
        )
    print(json.dumps(out))


if __name__ == "__main__":
    main()
