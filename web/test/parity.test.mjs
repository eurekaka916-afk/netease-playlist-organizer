// 对拍：Python 引擎期望值（scripts/parity_dump.py 生成）与 JS 移植版逐维度比较。
// 每个维度一致率不得低于 99%；不一致条目逐条打印，不靠放宽阈值掩盖。
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";

import { TEMPLATES, DEFAULT_BUCKETS, classifyAll, recommendTemplate, remapToBuckets, mapWikiGenre, mapWikiLanguage, mapWikiMood, wikiSubgenres } from "../js/engine.js";
import { buildEnrichedSongs } from "../js/enrich.js";
import { computeFacets, matchesFilters, normalizeFilterSpec, sortSongItems } from "../js/filters.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, "fixtures");
const THRESHOLD = 0.99;
const MAX_LIST = 25;

const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const plain = (x) => JSON.parse(JSON.stringify(x));
const same = (a, b) => isDeepStrictEqual(plain(a), plain(b));
const short = (v) => {
  const s = JSON.stringify(v);
  return s.length > 160 ? `${s.slice(0, 157)}...` : s;
};

class Metric {
  constructor(name) {
    this.name = name;
    this.total = 0;
    this.ok = 0;
    this.diffs = [];
  }

  check(js, py, label) {
    this.total += 1;
    if (same(js, py)) this.ok += 1;
    else this.diffs.push(`${label} | js=${short(js)} | py=${short(py)}`);
  }

  get rate() {
    return this.total ? this.ok / this.total : 1;
  }
}

function bucketConfigFor(cid) {
  if (cid === "default") return DEFAULT_BUCKETS;
  const tpl = TEMPLATES.find((t) => t.id === cid);
  return { scheme_name: tpl.name, buckets: tpl.buckets };
}

const FIELDS = ["bucket_id", "language", "mood", "genre", "subgenres", "tags", "confidence", "source", "engine_version", "locked", "reason"];
const pick = (entry) => Object.fromEntries(FIELDS.filter((k) => k in entry).map((k) => [k, entry[k]]));

function runParity(fixtureName, mode) {
  const fx = readJson(path.join(FIXTURES, `${fixtureName}.json`));
  const exp = readJson(path.join(FIXTURES, "expected", `${fixtureName}.${mode}.json`));
  const fixtureSha = crypto.createHash("sha256").update(fs.readFileSync(path.join(FIXTURES, `${fixtureName}.json`))).digest("hex");
  assert.equal(fixtureSha, exp.fixture_sha256, "夹具已变化，期望文件过期：请重跑 .venv/Scripts/python.exe scripts/parity_dump.py --all");
  const tzNow = -new Date().getTimezoneOffset();
  if (tzNow !== exp.utc_offset_minutes) {
    console.log(`警告：当前时区偏移 ${tzNow} 分钟与期望文件生成时 ${exp.utc_offset_minutes} 分钟不同，年份类标签在跨年边界可能出现差异`);
  }

  const songs = fx.songs;
  const nameOf = Object.fromEntries(songs.map((s) => [String(s.id), `${s.name} - ${(s.artists || []).join("/")}`]));
  const wikiMap = {};
  for (const s of songs) wikiMap[String(s.id)] = mode === "nowiki" ? null : (fx.wiki || {})[String(s.id)] ?? null;

  const metrics = new Map();
  const m = (name) => {
    if (!metrics.has(name)) metrics.set(name, new Metric(name));
    return metrics.get(name);
  };

  // 1. 官方百科映射
  for (const s of songs) {
    const sid = String(s.id);
    const w = wikiMap[sid];
    const py = exp.wiki_maps[sid];
    m("百科语种映射").check(mapWikiLanguage(w), py.language, `${sid} ${nameOf[sid]}`);
    m("百科曲风映射").check(mapWikiGenre(w), py.genre, `${sid} ${nameOf[sid]}`);
    m("百科情绪映射").check(mapWikiMood(w), py.mood, `${sid} ${nameOf[sid]}`);
    m("百科二级曲风").check(wikiSubgenres(w), py.subgenres, `${sid} ${nameOf[sid]}`);
  }

  // 2. 分类：四维标签（与模板无关，取 balanced_zh）与各模板大类
  const jsCls = {};
  for (const cid of exp.configs) {
    jsCls[cid] = classifyAll(songs, {}, wikiMap, bucketConfigFor(cid));
    for (const s of songs) {
      const sid = String(s.id);
      const j = jsCls[cid][sid];
      const p = exp.classifications[cid][sid];
      const label = `${sid} ${nameOf[sid]}`;
      if (cid === "balanced_zh") {
        m("语种").check(j.language, p.language, label);
        m("曲风").check(j.genre, p.genre, label);
        m("二级曲风").check(j.subgenres, p.subgenres, label);
        m("情绪").check(j.mood, p.mood, label);
        m("场景标签").check(j.tags, p.tags, label);
        m("置信度").check(j.confidence, p.confidence, label);
        m("来源").check(j.source, p.source, label);
        m("理由文案").check(j.reason, p.reason, label);
      }
      m(`大类[${cid}]`).check(j.bucket_id, p.bucket_id, label);
    }
  }

  // 3. 条目组装：用 Python 分类结果做输入，字段逐项比较
  const pyCls = exp.classifications.balanced_zh;
  const enrichedFromPy = buildEnrichedSongs({ songs, classifications: pyCls, wikiCache: wikiMap });
  exp.enriched.forEach((p, i) => m("条目组装字段").check(enrichedFromPy[i], p, `${p.id} ${p.name}`));
  const enrichedFromJs = buildEnrichedSongs({ songs, classifications: jsCls.balanced_zh, wikiCache: wikiMap });

  // 4. 筛选与统计：分别在 Python 条目（纯筛选逻辑）与 JS 条目（端到端）上比较
  for (const [tag, items] of [["Python条目", exp.enriched], ["JS条目", enrichedFromJs]]) {
    exp.filter_cases.forEach((fc, i) => {
      const label = `#${i} ${short(fc.raw)}`;
      const spec = normalizeFilterSpec(fc.raw);
      if (tag === "Python条目") m("筛选条件归一化").check(spec, fc.spec, label);
      const hits = items.filter((it) => matchesFilters(it, spec));
      const ids = sortSongItems(hits, "recent").map((it) => it.id);
      m(`筛选命中集合[${tag}]`).check(ids, fc.ids, label);
      m(`facet统计[${tag}]`).check(computeFacets(items, spec), fc.facets, label);
    });
    for (const [sort, ids] of Object.entries(exp.sorts)) {
      m(`排序[${tag}]`).check(sortSongItems(items, sort).map((it) => it.id), ids, sort);
    }
    const rec = recommendTemplate(items);
    const pyRec = exp.recommend;
    m(`模板推荐[${tag}]`).check(rec ? { id: rec.id, reason: rec.reason } : null, pyRec.reason === "" && songs.length < 5 ? null : { id: pyRec.template_id, reason: pyRec.reason }, "recommend");
  }

  // 5. 切模板重分桶（含保护逻辑）
  for (const [cid, r] of Object.entries(exp.remap)) {
    const out = remapToBuckets(songs, r.existing, wikiMap, bucketConfigFor(cid));
    for (const s of songs) {
      const sid = String(s.id);
      const j = { ...out[sid] };
      delete j.updated_at;
      m(`切模板重分桶[${cid}]`).check(j, r.result[sid], `${sid} ${nameOf[sid]}`);
    }
  }

  return metrics;
}

function report(fixtureName, mode, metrics) {
  const lines = [`对拍结果 ${fixtureName} / ${mode}`, "维度 | 一致 / 总数 | 一致率 | 不一致"];
  for (const mt of metrics.values()) {
    lines.push(`${mt.name} | ${mt.ok} / ${mt.total} | ${(mt.rate * 100).toFixed(2)}% | ${mt.total - mt.ok}`);
  }
  for (const mt of metrics.values()) {
    if (!mt.diffs.length) continue;
    lines.push(`-- 不一致明细 ${mt.name}（共 ${mt.diffs.length} 条，最多列 ${MAX_LIST} 条）`);
    for (const d of mt.diffs.slice(0, MAX_LIST)) lines.push(`   ${d}`);
  }
  console.log(lines.join("\n"));
}

for (const fixtureName of ["hot200", "edge"]) {
  for (const mode of ["wiki", "nowiki"]) {
    test(`对拍 ${fixtureName} (${mode === "wiki" ? "有百科" : "无百科"})：各维度一致率不低于 99%`, () => {
      const metrics = runParity(fixtureName, mode);
      report(fixtureName, mode, metrics);
      for (const mt of metrics.values()) {
        assert.ok(mt.rate >= THRESHOLD, `${mt.name} 一致率 ${(mt.rate * 100).toFixed(2)}% 低于 99%`);
      }
    });
  }
}
