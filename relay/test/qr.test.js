// 二维码校验：版本自适应、纠错等级 M，并（在 OpenCV 可用时）真实解码 JS 生成的矩阵。
// 运行解码校验：pip install --target <目录> opencv-python-headless，再设置 NPO_PYDEPS=<目录>。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { qrMatrix, renderQrSvg } from "../src/qr.js";
import { findPython, repoRoot } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const TEXTS = [
  "https://music.163.com/login?codekey=a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "https://music.163.com/login?codekey=6f1c2e8a-0b3d-4c5e-9a7b-112233445566",
  "https://music.163.com/login?codekey=" + "x".repeat(120),
  "https://music.163.com/login?codekey=" + "Ab9-".repeat(60),
  "hello",
];

test("SVG 结构：内联、可缩放、无外部引用", () => {
  const svg = renderQrSvg(TEXTS[0]);
  assert.match(svg, /^<svg /);
  assert.match(svg, /viewBox="0 0 \d+ \d+"/);
  assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(svg.replace(/xmlns="[^"]+"/, "")), "SVG 不应引用外部资源");
  assert.ok(!/width="\d+px"/.test(svg), "scalable 模式不应写死宽高");
});

test("尺寸与 Python qrcode 一致（版本自适应），并可被 OpenCV 解码出原文", { skip: findPython() ? false : "未找到 Python 虚拟环境" }, (t) => {
  const cases = TEXTS.map((text) => ({ text, matrix: qrMatrix(text) }));
  const env = { ...process.env };
  if (process.env.NPO_PYDEPS) env.PYTHONPATH = process.env.NPO_PYDEPS;
  const r = spawnSync(findPython(), [path.join(here, "py", "qr_matrix.py")], {
    input: JSON.stringify({ cases }),
    encoding: "utf8",
    cwd: repoRoot,
    env,
  });
  assert.equal(r.status, 0, `Python 执行失败：${r.stderr}`);
  const out = JSON.parse(r.stdout);
  out.forEach((o, i) => {
    assert.equal(o.js_size, o.py_size, `版本不一致：${TEXTS[i].slice(0, 40)}`);
  });
  if (!out[0].cv2_available) {
    t.diagnostic("未设置 NPO_PYDEPS（OpenCV），跳过真实解码断言");
    return;
  }
  out.forEach((o, i) => {
    assert.equal(o.decoded, TEXTS[i], `解码结果不一致：${TEXTS[i].slice(0, 40)}`);
  });
  t.diagnostic(`OpenCV 解码 ${out.length} 个二维码全部一致；与 Python 矩阵逐点相同的有 ${out.filter((o) => o.matrix_equal).length} 个（掩码选择可不同）`);
});
