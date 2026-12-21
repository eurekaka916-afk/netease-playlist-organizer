# -*- coding: utf-8 -*-
"""weapi 对拍：读取 JS 生成的 params/encSecKey，用桌面版实现验证。

stdin 输入：{"cases": [{"payload": {...}, "params": "...", "encSecKey": "...", "plain": "..."}], "sec_key": "..."}
stdout 输出每个用例的校验结果。
"""
import base64
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO))

import app.providers.netease as ne  # noqa: E402
from cryptography.hazmat.primitives import padding  # noqa: E402
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes  # noqa: E402


def aes_decrypt(b64_text: bytes, key: bytes) -> bytes:
    raw = base64.b64decode(b64_text)
    dec = Cipher(algorithms.AES(key), modes.CBC(ne.IV)).decryptor()
    padded = dec.update(raw) + dec.finalize()
    unpad = padding.PKCS7(128).unpadder()
    return unpad.update(padded) + unpad.finalize()


def main():
    data = json.loads(sys.stdin.read())
    sec_key = data["sec_key"].encode("ascii")
    # 让桌面版 weapi_encrypt 使用同一个 secKey：BASE62[b % 62] 反推出字节
    forced = bytes(ne.BASE62.index(chr(c)) for c in sec_key)
    ne.os.urandom = lambda n: forced  # type: ignore[assignment]

    rev_num = int.from_bytes(sec_key[::-1], "big")
    expected_enc = format(pow(rev_num, ne.RSA_E, int(ne.PUBKEY_HEX, 16)), "0256x")

    results = []
    for case in data["cases"]:
        first = aes_decrypt(case["params"].encode("ascii"), sec_key)
        plain = aes_decrypt(first, ne.PRESET_KEY).decode("utf-8")
        py_plain = json.dumps(json.loads(plain), separators=(",", ":"), ensure_ascii=False)
        py_full = ne.weapi_encrypt(case["payload"])
        results.append(
            {
                "decrypted_plain": plain,
                "plain_equals_js": plain == case["plain"],
                "plain_roundtrip_identical": plain == py_plain,
                "plain_equals_python_dumps": plain
                == json.dumps(case["payload"], separators=(",", ":"), ensure_ascii=False),
                "enc_sec_key_matches_python": case["encSecKey"] == expected_enc,
                "python_weapi_params_identical": py_full["params"] == case["params"],
                "python_weapi_enc_sec_key_identical": py_full["encSecKey"] == case["encSecKey"],
            }
        )
    print(json.dumps(results, ensure_ascii=False))


if __name__ == "__main__":
    main()
