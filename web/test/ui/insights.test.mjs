import test from "node:test";
import assert from "node:assert/strict";
import { computeAnalyticsReport, computeHealthReport, drawArchaeology, normalizeTitleForDup } from "../../js/insights.js";
import { getPendingAiItems } from "../../js/ui/ai-refine.js";

function makeSampleItems() {
  const list = [];
  for (let i = 1; i <= 20; i += 1) {
    list.push({
      id: 1000 + i,
      order: i,
      name: i === 2 ? "晴天 (Live)" : i === 1 ? "晴天" : `歌曲${i}`,
      artists: i <= 2 ? "周杰伦" : i % 3 === 0 ? "孙燕姿" : "陈奕迅",
      primary_artist: i <= 2 ? "周杰伦" : i % 3 === 0 ? "孙燕姿" : "陈奕迅",
      album: `专辑${i}`,
      year_int: i <= 5 ? 2003 : i <= 12 ? 2016 : 2023,
      language: i % 4 === 0 ? "粤语" : "国语",
      mood: i % 2 === 0 ? "深情伤感" : "温暖抒情",
      genre: i % 5 === 0 ? "摇滚" : "流行",
      subgenres: i <= 14 ? ["华语流行"] : [],
      has_wiki: i <= 19, // 模拟 15~19 首只有语种/BPM（has_wiki=true）但无官方二级细分曲风（subgenres=[]）
      tags: i % 5 === 0 ? ["影视OST"] : [],
      is_dusty: i >= 15,
      playable: i === 20 ? "unavailable" : i === 19 ? "vip" : "ok",
      has_playable_field: true,
      bucket_id: i % 4 === 0 ? "cantonese" : "mandarin",
      locked: false,
      source: "wiki",
      from_playlists: i === 1 ? ["红心", "通勤"] : ["红心"],
    });
  }
  return list;
}

test("normalizeTitleForDup：同曲多版本归一化（去除 Live / 翻唱 / Remix 括号尾缀）", () => {
  assert.equal(normalizeTitleForDup("晴天 (Live)"), normalizeTitleForDup("晴天"));
  assert.equal(normalizeTitleForDup("富士山下（演唱会版）"), normalizeTitleForDup("富士山下"));
});

test("细分覆盖率与 AI 复核待处理首数口径 100% 一致", () => {
  const items = makeSampleItems(); // 共 20 首：14 首有 subgenres，6 首无 subgenres（哪怕其中 5 首 has_wiki=true）
  const mockCtx = {
    items,
    refineCoverage() {
      let subgenreDone = 0;
      let aiDone = 0;
      let pending = 0;
      for (const it of this.items) {
        const hasSub = Boolean(it.subgenres && it.subgenres.length);
        const src = it.source || "";
        const isAi = src === "agent" || src === "llm" || src.startsWith("llm:");
        const isDraft = src === "unlocked" || src === "manual_draft";
        if (hasSub) subgenreDone += 1;
        if (isAi) aiDone += 1;
        if (!it.locked && !isAi && (!hasSub || isDraft)) pending += 1;
      }
      return { total: this.items.length, subgenreDone, aiDone, pending };
    },
  };
  const cov = mockCtx.refineCoverage();
  const pendingList = getPendingAiItems(mockCtx);
  assert.equal(cov.total, 20);
  assert.equal(cov.subgenreDone, 14);
  assert.equal(cov.pending, 6);
  assert.equal(pendingList.length, cov.pending);
  assert.equal(cov.subgenreDone + cov.pending, cov.total);
});

test("computeAnalyticsReport：生成完整的年代、矩阵、5阶段时间轴与常听歌手画像", () => {
  const items = makeSampleItems();
  const rep = computeAnalyticsReport(items, {
    buckets: [
      { id: "cantonese", name: "粤语经典" },
      { id: "mandarin", name: "华语抒情" },
    ],
  });
  assert.equal(rep.has_data, true);
  assert.equal(rep.kpis.total_songs, 20);
  assert.equal(rep.kpis.unique_artists, 3);
  assert.equal(rep.taste_timeline.length, 5);
  assert.equal(rep.subgenres[0].label, "华语流行");
  assert.equal(rep.subgenres[0].count, 14);
  assert.equal(rep.lang_mood_matrix.rows.length, 2);
});

test("computeHealthReport：准确识别变灰、VIP、同曲多版本重复与合并去重", () => {
  const items = makeSampleItems();
  const rep = computeHealthReport(items, { dedupRemovedCount: 3 });
  assert.equal(rep.grey_count, 1);
  assert.equal(rep.vip_count, 1);
  assert.equal(rep.dup_group_count, 1);
  assert.equal(rep.duplicate_groups[0].title, "晴天");
  assert.equal(rep.dedup_removed_count, 3);
});

test("drawArchaeology：从沉底池抽取、自动跳过变灰并避开已抽记录", () => {
  const items = makeSampleItems(); // 后 50% 是 11~20（10 首，其中第 20 首是 unavailable）
  const res1 = drawArchaeology(items, { dustPercent: 50, count: 5, excludeGrey: true, excludeRecent: true, artistSpread: false }, {});
  assert.equal(res1.pool_total, 9);
  assert.equal(res1.items.length, 5);
  assert.ok(res1.items.every((it) => it.order >= 11 && it.playable !== "unavailable"));

  const seen = Object.fromEntries(res1.items.map((it) => [String(it.id), 1]));
  const res2 = drawArchaeology(items, { dustPercent: 50, count: 4, excludeGrey: true, excludeRecent: true, artistSpread: false }, seen);
  assert.equal(res2.fresh_remaining, 4);
  assert.equal(res2.used_fallback, false);
  assert.ok(res2.items.every((it) => !seen[String(it.id)]));
});
