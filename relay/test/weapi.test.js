// weapi 对拍：JS 生成 -> Python（桌面版实现）解密与重新加密比对。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { weapiEncrypt, computeEncSecKey, FIXED_SEC_KEY, FIXED_ENC_SEC_KEY } from "../src/netease/weapi.js";
import { decryptWeapi, findPython, repoRoot } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const PAYLOADS = [
  { songId: 1986803568, csrf_token: "" },
  { type: 3, key: "abc-123", noCheckToken: true, csrf_token: "" },
  { name: "我的歌单 \"测试\" 🎵 ∑", privacy: "10", type: "NORMAL", csrf_token: "tok" },
  { op: "add", pid: 123456, trackIds: "[1,2,3]", imme: "true", csrf_token: "" },
  { uid: 42, limit: 100, offset: 0, includeVideo: false, csrf_token: "" },
];

test("固定 encSecKey 常量与 BigInt 现算结果一致", () => {
  assert.equal(computeEncSecKey(FIXED_SEC_KEY), FIXED_ENC_SEC_KEY);
  assert.equal(FIXED_ENC_SEC_KEY.length, 256);
});

test("JS 加密可被 JS 解密还原（含中文与表情）", async () => {
  for (const p of PAYLOADS) {
    const enc = await weapiEncrypt(p);
    assert.deepEqual(decryptWeapi(enc.params), p);
    assert.equal(enc.encSecKey, FIXED_ENC_SEC_KEY);
  }
});

test("与 Python 桌面版对拍：明文一致、encSecKey 一致、密文逐字节一致", { skip: findPython() ? false : "未找到 Python 虚拟环境，可用 NPO_PYTHON 指定" }, async () => {
  const cases = [];
  for (const payload of PAYLOADS) {
    const enc = await weapiEncrypt(payload);
    cases.push({ payload, params: enc.params, encSecKey: enc.encSecKey, plain: JSON.stringify(payload) });
  }
  const r = spawnSync(findPython(), [path.join(here, "py", "weapi_check.py")], {
    input: JSON.stringify({ cases, sec_key: FIXED_SEC_KEY }),
    encoding: "utf8",
    cwd: repoRoot,
  });
  assert.equal(r.status, 0, `Python 执行失败：${r.stderr}`);
  const results = JSON.parse(r.stdout);
  assert.equal(results.length, PAYLOADS.length);
  results.forEach((x, i) => {
    assert.ok(x.plain_equals_js, `用例 ${i} 明文与 JS 不一致`);
    assert.ok(x.plain_roundtrip_identical, `用例 ${i} 明文与 Python 重新序列化不一致`);
    assert.ok(x.plain_equals_python_dumps, `用例 ${i} 明文与 Python json.dumps 不一致`);
    assert.ok(x.enc_sec_key_matches_python, `用例 ${i} encSecKey 与 Python 现算结果不一致`);
    assert.ok(x.python_weapi_params_identical, `用例 ${i} params 与 Python weapi_encrypt 不一致`);
    assert.ok(x.python_weapi_enc_sec_key_identical, `用例 ${i} encSecKey 与 Python weapi_encrypt 不一致`);
  });
});

