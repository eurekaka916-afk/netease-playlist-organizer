// 正则等价性：证明 \b（Unicode 感知）与大小写折叠在 JS 端与 Python 一致。
// 1) 语料对拍：parity_dump.py 对每条正则生成数千条「词紧邻汉字/数字/下划线/重音字母」等探针，由 Python 给出期望；
// 2) 关键用例：英文单词紧邻汉字，并用「朴素 ASCII \b」作为对照，证明这些用例确实能区分两种语义。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as K from "../js/knowledge.generated.js";
import { createClassifier, DEFAULT_BUCKETS } from "../js/engine.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const corpus = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "regex_corpus.json"), "utf8"));

function resolve(name) {
  const [group, key] = name.split(".");
  return (group === "RE" ? K.RE : K.INLINE_RE)[key];
}

test("正则语料：每条正则的全部探针与 Python 结果逐条一致", () => {
  let total = 0;
  const bad = [];
  for (const [name, { probes, results }] of Object.entries(corpus)) {
    const re = resolve(name);
    assert.ok(re, `缺少正则 ${name}`);
    probes.forEach((p, i) => {
      total += 1;
      if (re.test(p) !== (results[i] === "1")) bad.push(`${name} 探针 ${JSON.stringify(p)} python=${results[i]}`);
    });
  }
  console.log(`正则语料共 ${Object.keys(corpus).length} 条正则、${total} 条探针，不一致 ${bad.length} 条`);
  assert.equal(bad.length, 0, bad.slice(0, 20).join("\n"));
});

test("正则语料：每条 knowledge.py 正则都被语料覆盖", () => {
  for (const key of Object.keys(K.RE)) assert.ok(corpus[`RE.${key}`], `语料缺少 RE.${key}`);
  for (const key of Object.keys(K.INLINE_RE)) assert.ok(corpus[`INLINE_RE.${key}`], `语料缺少 INLINE_RE.${key}`);
});

// 英文单词紧邻汉字：Python 的 \b 把汉字当词字符，因此「我爱Remix版」不算 Remix 单词。
const ADJACENT_CASES = [
  // [正则名, 文本, Python 期望, 说明]
  ["EDM_TITLE_RE", "我爱Remix版", false, "Remix 前后均是汉字"],
  ["EDM_TITLE_RE", "Remix歌", false, "Remix 后紧跟汉字"],
  ["EDM_TITLE_RE", "歌Remix", false, "Remix 前紧跟汉字"],
  ["EDM_TITLE_RE", "歌 Remix 歌", true, "以空格分隔"],
  ["EDM_TITLE_RE", "Remix", true, "独立单词"],
  ["EDM_TITLE_RE", "(Remix)", true, "括号分隔"],
  ["EDM_TITLE_RE", "Remix_v2", false, "下划线是词字符"],
  ["EDM_TITLE_RE", "Remix2024", false, "数字是词字符"],
  ["EDM_TITLE_RE", "éRemix", false, "重音字母是词字符"],
  ["EDM_TITLE_RE", "Remix。夜", true, "中文标点不是词字符"],
  ["DARK_TITLE_RE", "夜Dark城", false, "Dark 两侧是汉字"],
  ["DARK_TITLE_RE", "Dark城", false, "Dark 后紧跟汉字"],
  ["DARK_TITLE_RE", "Dark Side", true, "空格分隔"],
  ["SAD_TITLE_RE", "爱Sad爱", false, "Sad 两侧是汉字"],
  ["RAP_TITLE_RE", "你好Rap", false, "Rap 前紧跟汉字"],
  ["RAP_TITLE_RE", "Rap 你好", true, "空格分隔"],
  ["UPBEAT_TITLE_RE", "PartyTime", false, "Party 后紧跟字母"],
  ["UPBEAT_TITLE_RE", "Party Time", true, "空格分隔"],
  ["UPBEAT_TITLE_RE", "你Happy", false, "Happy 前紧跟汉字"],
  ["UPBEAT_TITLE_RE", "你 Happy", true, "空格分隔"],
  ["DARK_TITLE_RE", "Creepin'", true, "Creepin 后接撇号再到结尾"],
  ["DARK_TITLE_RE", "Creepin'x", true, "Creepin 后接撇号再接字母"],
  ["UPBEAT_TITLE_RE", "APT", true, "APT 单独出现"],
  ["FRENCH_TITLE_RE", "Pour toi", true, "法语 Pour"],
  ["FRENCH_TITLE_RE", "Pourquoi", false, "Pour 后紧跟字母"],
  ["FRENCH_TITLE_RE", "我Pour你", false, "Pour 两侧是汉字"],
];

// 对照：朴素的 ASCII \b 写法（即不做翻译直接搬运 Python 源码）
function naive(re) {
  const src = re.source
    .replaceAll("(?:^|[^\\p{L}\\p{N}_])", "\\b")
    .replaceAll("(?![\\p{L}\\p{N}_])", "\\b");
  return new RegExp(src.replace(/\\p\{Nd\}/g, "\\d"), re.flags.replace("u", ""));
}

test("英文单词紧邻汉字：JS 与 Python 一致，且这些用例能区分朴素 ASCII \\b", () => {
  let naiveWrong = 0;
  for (const [name, text, expected, why] of ADJACENT_CASES) {
    const re = K.RE[name];
    assert.equal(re.test(text), expected, `${name} 对 ${JSON.stringify(text)}（${why}）应为 ${expected}`);
    if (naive(re).test(text) !== expected) naiveWrong += 1;
  }
  console.log(`朴素 ASCII \\b 在这 ${ADJACENT_CASES.length} 个用例中判错 ${naiveWrong} 个（说明测试有区分力）`);
  assert.ok(naiveWrong >= 10, "对照组应当在多数汉字紧邻用例上判错");
});

test("分类结果层面：汉字紧邻英文单词不触发版本规则", () => {
  const clf = createClassifier(DEFAULT_BUCKETS);
  const mk = (name) => ({ id: 1, name, artists: ["无名氏"], album: "", alia: [], tns: [], publishTime: 1600000000000 });
  // Python 实测：「我爱Remix版」不是电音，「歌 Remix 歌」是电音
  assert.notEqual(clf.classifySong(mk("我爱Remix版"), null).genre, "电音与EDM");
  assert.equal(clf.classifySong(mk("歌 Remix 歌"), null).genre, "电音与EDM");
  assert.notEqual(clf.classifySong(mk("你好Rap"), null).genre, "说唱与Hip-Hop");
  assert.equal(clf.classifySong(mk("你好 Rap"), null).genre, "说唱与Hip-Hop");
});

test("大小写折叠：非 ASCII 字母的 i 标志行为与 Python re.I 一致", () => {
  assert.ok(K.RE.SPANISH_TITLE_RE.test("MAÑANA"), "Ñ 与 ñ 应互相匹配");
  assert.ok(K.RE.SPANISH_TITLE_RE.test("ñ"));
  assert.ok(K.RE.FRENCH_TITLE_RE.test("CHAMPS-ÉLYSÉES"));
  assert.ok(K.RE.FRENCH_TITLE_RE.test("félix"));
});

test("\\d 翻译为 Unicode 数字：与 Python 一致", () => {
  assert.ok(K.RE.INSTRUMENTAL_TITLE_RE.test("Op. 12"));
  assert.ok(K.RE.INSTRUMENTAL_TITLE_RE.test("Op.١٢"), "阿拉伯-印度数字在 Python 的 \\d 中也算数字");
  assert.ok(!K.RE.INSTRUMENTAL_TITLE_RE.test("Op. x"));
});
