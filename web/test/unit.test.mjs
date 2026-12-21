// 单元测试：百科二级曲风、保护逻辑、模板推荐、歌手打散、未细分统计等。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ENGINE_VERSION, TEMPLATES, DEFAULT_BUCKETS, VALID, createClassifier, classifyAll, remapToBuckets,
  recommendTemplate, wikiSubgenres, pyRound,
} from "../js/engine.js";
import { SUBGENRE_NONE, computeFacets, matchesFilters, normalizeFilterSpec, smartShuffle, sortSongItems } from "../js/filters.js";
import { buildEnrichedSongs } from "../js/enrich.js";

const tpl = (id) => {
  const t = TEMPLATES.find((x) => x.id === id);
  return { scheme_name: t.name, buckets: t.buckets };
};

test("常量与接口契约", () => {
  assert.equal(ENGINE_VERSION, 4);
  assert.deepEqual(TEMPLATES.map((t) => t.id), ["balanced_zh", "mood_genre_8", "western_focus", "acg_gaming", "mood_scene"]);
  assert.equal(DEFAULT_BUCKETS.buckets.length, 5);
  assert.equal(VALID.languages.length, 11);
  assert.equal(VALID.moods.length, 6);
  assert.equal(VALID.genres.length, 11);
  assert.equal(VALID.sceneTags.length, 8);
  assert.equal(SUBGENRE_NONE, "未细分");
  const r = createClassifier(DEFAULT_BUCKETS).classifySong({ id: 1, name: "测试", artists: ["某人"], album: "", alia: [], tns: [] }, null);
  assert.deepEqual(
    Object.keys(r).sort(),
    ["bucket_id", "confidence", "engine_version", "genre", "language", "locked", "mood", "reason", "source", "subgenres", "tags", "updated_at"],
  );
});

test("pyRound 与 Python 银行家舍入一致", () => {
  assert.deepEqual([0.5, 1.5, 2.5, 3.5, 214.5, 215.5, 0.4, 0.6, 7].map(pyRound), [0, 2, 2, 4, 214, 216, 0, 1, 7]);
});

test("wikiSubgenres：取连字符后的部分，去重、最多 3 个", () => {
  const w = (genres) => ({ genres, tags: [], language: "", bpm: null, ost: [], empty: false });
  assert.deepEqual(wikiSubgenres(w(["流行-华语流行", "摇滚-英伦摇滚", "民谣-校园民谣", "电子-Synthpop"])), ["华语流行", "英伦摇滚", "校园民谣"]);
  assert.deepEqual(wikiSubgenres(w(["流行-华语流行", "嘻哈-华语流行"])), ["华语流行"]);
  assert.deepEqual(wikiSubgenres(w(["流行"])), []);
  assert.deepEqual(wikiSubgenres(w(["流行-"])), []);
  assert.deepEqual(wikiSubgenres(w(["a - b-c"])), ["b-c"]);
  assert.deepEqual(wikiSubgenres(w(["流行 - 华语流行"])), ["华语流行"]);
  assert.deepEqual(wikiSubgenres({ genres: ["流行-华语流行"], empty: true }), []);
  assert.deepEqual(wikiSubgenres({ genres: [], tags: [], language: "", bpm: null, ost: [], empty: false }), []);
  assert.deepEqual(wikiSubgenres(null), []);
  assert.deepEqual(wikiSubgenres(undefined), []);
});

const SONGS = [
  { id: 1, name: "富士山下", artists: ["陈奕迅"], album: "", alia: [], tns: [], publishTime: 1060000000000 },
  { id: 2, name: "富士山下", artists: ["陈奕迅"], album: "", alia: [], tns: [], publishTime: 1060000000000 },
  { id: 3, name: "富士山下", artists: ["陈奕迅"], album: "", alia: [], tns: [], publishTime: 1060000000000 },
  { id: 4, name: "富士山下", artists: ["陈奕迅"], album: "", alia: [], tns: [], publishTime: 1060000000000 },
  { id: 5, name: "富士山下", artists: ["陈奕迅"], album: "", alia: [], tns: [], publishTime: 1060000000000 },
  { id: 6, name: "富士山下", artists: ["陈奕迅"], album: "", alia: [], tns: [], publishTime: 1060000000000 },
  { id: 7, name: "富士山下", artists: ["陈奕迅"], album: "", alia: [], tns: [], publishTime: 1060000000000 },
];

test("保护逻辑：locked、agent、llm:、unlocked、manual_draft 的桶归属不变，其余按新规则重分", () => {
  const cfg = tpl("balanced_zh");
  const base = classifyAll(SONGS, {}, {}, cfg);
  assert.equal(base["1"].bucket_id, "cantonese", "未保护条目应进粤语桶");
  const keep = "mandarin_ballad";
  const mk = (extra) => ({ ...base["1"], engine_version: 4, bucket_id: keep, ...extra });
  const existing = {
    1: mk({ locked: true }),
    2: mk({ source: "agent" }),
    3: mk({ source: "llm:deepseek-chat" }),
    4: mk({ source: "unlocked" }),
    5: mk({ source: "manual_draft" }),
    6: mk({ source: "rule" }),
    7: mk({ source: "agent", bucket_id: "no_such_bucket" }),
  };
  const out = remapToBuckets(SONGS, existing, {}, cfg);
  for (const id of ["1", "2", "3", "4", "5"]) {
    assert.equal(out[id].bucket_id, keep, `条目 ${id} 应保持原桶`);
    assert.equal(out[id].source, existing[id].source, `条目 ${id} 的 source 不应被改写`);
  }
  assert.equal(out["1"].locked, true);
  assert.equal(out["6"].bucket_id, "cantonese", "普通规则条目应被重分到粤语桶");
  assert.equal(out["7"].bucket_id, "cantonese", "原桶不在当前方案时保护失效");
  // 输入不被修改
  assert.equal(existing["6"].bucket_id, keep);
});

test("保护逻辑：locked 条目原桶不存在时解除锁定；旧引擎未锁定条目重新分类", () => {
  const cfg = tpl("balanced_zh");
  const base = classifyAll(SONGS, {}, {}, cfg);
  const existing = {
    1: { ...base["1"], locked: true, bucket_id: "gone" },
    2: { ...base["2"], engine_version: 3, bucket_id: "mandarin_ballad" },
    3: { ...base["3"], locked: true, engine_version: 3, bucket_id: "mandarin_ballad" },
  };
  const out = remapToBuckets(SONGS, existing, {}, cfg);
  assert.equal(out["1"].locked, false);
  assert.equal(out["1"].bucket_id, "cantonese");
  assert.equal(out["2"].engine_version, ENGINE_VERSION);
  assert.equal(out["2"].bucket_id, "cantonese");
  assert.equal(out["3"].bucket_id, "mandarin_ballad", "locked 即使旧引擎也不被重新分类");
});

test("旧版枚举别名在重分桶时被规范化", () => {
  const cfg = tpl("balanced_zh");
  const base = classifyAll(SONGS, {}, {}, cfg);
  const existing = { 1: { ...base["1"], language: "中文", mood: "活泼轻快", genre: "说唱" } };
  const out = remapToBuckets(SONGS.slice(0, 1), existing, {}, cfg);
  assert.deepEqual([out["1"].language, out["1"].mood, out["1"].genre], ["国语", "轻快日常", "说唱与Hip-Hop"]);
});

test("classifyAll：最新引擎且合法的条目跳过，locked 只补缺失字段，且不修改入参", () => {
  const cfg = tpl("balanced_zh");
  const base = classifyAll(SONGS.slice(0, 2), {}, {}, cfg);
  const stale = { ...base["1"], reason: "keep-me" };
  const lockedPartial = { locked: true, bucket_id: "mandarin_ballad" };
  const existing = { 1: stale, 2: lockedPartial };
  const snapshot = JSON.stringify(existing);
  const out = classifyAll(SONGS.slice(0, 2), existing, {}, cfg);
  assert.equal(out["1"].reason, "keep-me");
  assert.equal(out["2"].locked, true);
  assert.equal(out["2"].bucket_id, "mandarin_ballad");
  assert.ok(out["2"].language && out["2"].mood && out["2"].genre && Array.isArray(out["2"].tags), "应补齐缺失的四维标签");
  assert.equal(JSON.stringify(existing), snapshot);
  const only = classifyAll(SONGS.slice(0, 2), {}, {}, cfg, { targetIds: ["2"] });
  assert.deepEqual(Object.keys(only), ["2"]);
});

const rec = (n, build) => Array.from({ length: n }, (_, i) => ({ language: "国语", genre: "流行", tags: [], ...build(i) }));

test("recommendTemplate：各分支与优先级", () => {
  assert.equal(recommendTemplate([]), null);
  assert.equal(recommendTemplate(rec(4, () => ({}))), null);
  assert.equal(recommendTemplate(rec(10, () => ({}))).id, "balanced_zh");
  const acg = recommendTemplate(rec(10, (i) => (i < 3 ? { tags: ["二次元/游戏"] } : {})));
  assert.equal(acg.id, "acg_gaming");
  assert.ok(acg.reason.includes("30%"));
  assert.equal(recommendTemplate(rec(10, (i) => (i < 3 ? { language: "日语" } : {}))).id, "acg_gaming", "日语也计入二次元占比");
  assert.equal(recommendTemplate(rec(10, (i) => (i < 5 ? { language: "英语" } : {}))).id, "mood_genre_8");
  assert.equal(recommendTemplate(rec(10, (i) => (i < 4 ? { genre: "说唱与Hip-Hop" } : {}))).id, "western_focus");
  assert.equal(
    recommendTemplate(rec(10, (i) => ({ language: i < 5 ? "韩语" : "国语", genre: i < 3 ? "R&B与灵魂" : "流行" }))).id,
    "mood_genre_8",
    "外语占比与节奏占比同时达标",
  );
  // 二次元优先于英语占比
  assert.equal(recommendTemplate(rec(10, (i) => ({ language: "英语", tags: i < 3 ? ["二次元/游戏"] : [] }))).id, "acg_gaming");
  // 旧曲风别名先规范化
  assert.equal(recommendTemplate(rec(10, (i) => (i < 4 ? { genre: "说唱" } : {}))).id, "western_focus");
});

const artistItems = (perArtist, artists) =>
  artists.flatMap((a, ai) => Array.from({ length: perArtist }, (_, i) => ({ id: ai * 1000 + i, primary_artist: a, artists: a })));
const adjacentRatio = (list) => {
  let same = 0;
  for (let i = 1; i < list.length; i += 1) if (list[i].primary_artist === list[i - 1].primary_artist) same += 1;
  return same / (list.length - 1);
};

test("smartShuffle：保留全部元素，同歌手几乎不连续，同 seed 可复现", () => {
  const items = artistItems(10, ["A", "B", "C", "D", "E", "F"]);
  let sum = 0;
  let baseline = 0;
  const seeds = Array.from({ length: 50 }, (_, i) => i + 1);
  for (const seed of seeds) {
    const out = smartShuffle(items, seed);
    assert.equal(out.length, items.length);
    assert.deepEqual(out.map((x) => x.id).sort((a, b) => a - b), items.map((x) => x.id).sort((a, b) => a - b));
    sum += adjacentRatio(out);
    // 对照：不做打散的纯随机洗牌，同歌手相邻比例约为 1/6
    const plain = items.slice().sort(() => Math.random() - 0.5);
    baseline += adjacentRatio(plain);
  }
  const ratio = sum / seeds.length;
  console.log(`smartShuffle 同歌手连续比例 ${(ratio * 100).toFixed(2)}%（纯随机对照约 ${((baseline / seeds.length) * 100).toFixed(1)}%）`);
  assert.ok(ratio < 0.03, `连续比例过高：${ratio}`);
  assert.deepEqual(smartShuffle(items, 7).map((x) => x.id), smartShuffle(items, 7).map((x) => x.id));
  assert.notDeepEqual(smartShuffle(items, 7).map((x) => x.id), smartShuffle(items, 8).map((x) => x.id));
  assert.deepEqual(smartShuffle(items.slice(0, 2), 1).map((x) => x.id), items.slice(0, 2).map((x) => x.id));
  assert.equal(sortSongItems(items.map((x) => ({ ...x, order: x.id, pop: 0, year_int: null })), "shuffle", 3).length, items.length);
});

const mkItem = (o) => ({
  id: 1, order: 1, bucket_id: "b", language: "国语", mood: "温暖抒情", genre: "流行", subgenres: [], tags: [],
  confidence: "high", locked: false, playable: "ok", year_int: 2020, name: "n", artists: "a", artist_list: ["a"], album: "", from_playlists: [],
  ...o,
});

test("未细分：无二级曲风按 [未细分] 参与筛选与统计，且排在选项最后", () => {
  const items = [
    mkItem({ id: 1 }),
    mkItem({ id: 2 }),
    mkItem({ id: 3 }),
    mkItem({ id: 4, subgenres: ["华语流行"] }),
    mkItem({ id: 5, subgenres: ["华语流行", "校园民谣"] }),
    mkItem({ id: 6, subgenres: ["英伦摇滚"] }),
  ];
  const none = normalizeFilterSpec({ subgenres: ["未细分"] });
  assert.deepEqual(items.filter((i) => matchesFilters(i, none)).map((i) => i.id), [1, 2, 3]);
  assert.deepEqual(items.filter((i) => matchesFilters(i, normalizeFilterSpec({ exclude_subgenres: ["未细分"] }))).map((i) => i.id), [4, 5, 6]);
  assert.deepEqual(items.filter((i) => matchesFilters(i, normalizeFilterSpec({ subgenre: "华语流行,未细分" }))).map((i) => i.id), [1, 2, 3, 4, 5]);

  const f = computeFacets(items, normalizeFilterSpec({}));
  assert.deepEqual(f.subgenre.options, [
    { value: "华语流行", count: 2 },
    { value: "校园民谣", count: 1 },
    { value: "英伦摇滚", count: 1 },
    { value: "未细分", count: 3 },
  ]);
  assert.equal(f.subgenre.total, 6);
  // 选中二级曲风后，二级曲风自身统计忽略该维度，其他维度受其约束
  const f2 = computeFacets(items, normalizeFilterSpec({ subgenres: ["英伦摇滚"] }));
  assert.equal(f2.subgenre.total, 6);
  assert.equal(f2.language.total, 1);
});

test("normalizeFilterSpec：单选、逗号、all、非法年份", () => {
  const s = normalizeFilterSpec({ language: "国语, 英语", mood: "all", genre: "ALL", year_min: "abc", year_max: "2020", q: "  Love ", availability: "vip" });
  assert.deepEqual(s.languages, ["国语", "英语"]);
  assert.deepEqual(s.moods, []);
  assert.deepEqual(s.genres, []);
  assert.equal(s.year_min, null);
  assert.equal(s.year_max, 2020);
  assert.equal(s.q_low, "love");
  assert.equal(s.playable, "vip");
  assert.equal(normalizeFilterSpec({}).playable, "all");
  assert.deepEqual(normalizeFilterSpec(null).tags, []);
});

test("buildEnrichedSongs：来源歌单、不可播与 VIP 标签、沉底老歌、subgenres", () => {
  const songs = Array.from({ length: 20 }, (_, i) => ({
    id: 100 + i, name: `歌${i}`, artists: ["甲", "乙"], album: "专辑", publishTime: 1600000000000, dt: 214500, pop: 5,
    playable: i === 0 ? "unavailable" : i === 1 ? "vip" : "ok",
  }));
  const wiki = { 101: { genres: ["流行-华语流行"], tags: ["治愈"], language: "国语", bpm: 100, ost: [], empty: false } };
  const items = buildEnrichedSongs({
    songs, classifications: {}, wikiCache: wiki, fromPlaylistsBySongId: { 102: ["A", "B"] },
  });
  assert.equal(items.length, 20);
  assert.ok(items[0].tags.includes("变灰不可播"));
  assert.ok(items[1].tags.includes("VIP曲目"));
  assert.ok(items[2].tags.includes("多歌单重复曲"));
  assert.ok(items[19].tags.includes("沉底老歌") && items[19].is_dusty);
  assert.ok(!items[13].tags.includes("沉底老歌"));
  assert.deepEqual(items[1].subgenres, ["华语流行"]);
  assert.deepEqual(items[0].subgenres, []);
  assert.equal(items[0].artists, "甲 / 乙");
  assert.equal(items[0].duration_sec, 214, "银行家舍入：214.5 取 214");
  assert.equal(items[0].bucket_id, "unclassified");
  assert.equal(items[0].year, "2020");
});
