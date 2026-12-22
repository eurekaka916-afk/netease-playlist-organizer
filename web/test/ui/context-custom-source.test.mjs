import test from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../../js/store.js";
import * as engine from "../../js/engine.js";
import * as filters from "../../js/filters.js";
import * as enrich from "../../js/enrich.js";
import { createContext, normalizeCustomBuckets, findFallbackBucket } from "../../js/ui/context.js";

const E = { engine, filters, enrich };

test("normalizeCustomBuckets 确保唯一 ID 且恰好有 1 个默认归类（兜底）", () => {
  const buckets = normalizeCustomBuckets([
    { id: "kpop", name: "韩流舞曲", rules: { languages: ["韩语"] } },
    { id: "kpop", name: "粤语港乐", rules: { languages: ["粤语"] } },
    { id: "other", name: "我的兜底歌单", rules: {} },
  ]);
  assert.equal(buckets.length, 3);
  assert.notEqual(buckets[0].id, buckets[1].id);
  // 未勾选 fallback 时自动把最后一个设为默认归类
  const fb = findFallbackBucket(buckets);
  assert.equal(fb.name, "我的兜底歌单");
  assert.equal(buckets[2].rules.fallback, true);
  assert.equal(Boolean(buckets[0].rules.fallback), false);

  // 若显式把第 1 个设为 fallback，则只有第 1 个为 fallback
  const customFb = normalizeCustomBuckets([
    { id: "fb_first", name: "主歌单兜底", rules: { fallback: true, languages: ["国语"] } },
    { id: "rock", name: "摇滚专场", rules: { genres: ["摇滚与乐队"] } },
  ]);
  assert.equal(customFb[0].rules.fallback, true);
  assert.deepEqual(customFb[0].rules, { fallback: true });
  assert.equal(Boolean(customFb[1].rules.fallback), false);
  assert.equal(findFallbackBucket(customFb).id, "fb_first");
});

test("createContext 支持单歌单作用域切换（activeSourceId）与自定义分类重分桶", async () => {
  const store = await openStore({ indexedDB: null });
  const songs = [
    { id: 101, name: "富士山下", artists: ["陈奕迅"], album: "What's Going On", publishTime: 1164000000000 },
    { id: 102, name: "晴天", artists: ["周杰伦"], album: "叶惠美", publishTime: 1059600000000 },
    { id: 103, name: "Shape of You", artists: ["Ed Sheeran"], album: "Divide", publishTime: 1483660800000 },
  ];
  await store.put("workspace", "current", {
    sources: [
      { id: "p1", name: "港台经典", trackCount: 2 },
      { id: "p2", name: "欧美精选", trackCount: 2 },
    ],
    songs,
    fromPlaylists: {
      "101": ["港台经典"],
      "102": ["港台经典", "欧美精选"],
      "103": ["欧美精选"],
    },
    sourceSongIds: {
      p1: [101, 102],
      p2: [102, 103],
    },
    importStatus: "done",
    updatedAt: Date.now(),
  });

  const ctx = await createContext({ store, E, defaultRelayUrl: "http://127.0.0.1:8787" });
  ctx.cls = engine.classifyAll(ctx.ws.songs, ctx.cls, ctx.wiki, ctx.bucketsConfig());
  ctx.rebuildItems();

  // 默认查看全部合并（3 首去重后）
  assert.equal(ctx.activeSourceId, "all");
  assert.equal(ctx.items.length, 3);
  assert.deepEqual(
    ctx.sourcesWithCounts().map((s) => ({ id: s.id, count: s.count })),
    [
      { id: "p1", count: 2 },
      { id: "p2", count: 2 },
    ],
  );

  // 切换到单独查看歌单 p1（仅含 101、102）
  await ctx.setActiveSource("p1");
  assert.equal(ctx.items.length, 2);
  assert.deepEqual(
    ctx.items.map((it) => it.id),
    [101, 102],
  );
  // 全局字典仍能查到任意单曲
  assert.equal(ctx.allItems.length, 3);
  assert.ok(ctx.itemById.get(103));

  // 切回全部合并并应用自定义 2 分法（粤语单独一桶，其余归入自定义兜底桶）
  await ctx.setActiveSource("all");
  assert.equal(ctx.items.length, 3);

  await ctx.saveCustomBuckets({
    name: "我的粤语二元分法",
    buckets: [
      { id: "my_yue", name: "纯粤语私藏", rules: { languages: ["粤语"] } },
      { id: "my_rest", name: "其余全部好歌", rules: { fallback: true } },
    ],
  });

  assert.equal(ctx.templateId, "custom");
  assert.equal(ctx.template().isCustom, true);
  assert.equal(ctx.fallbackBucket().id, "my_rest");
  assert.equal(ctx.isFallbackBucket("my_rest"), true);
  assert.equal(ctx.itemById.get(101).bucket_id, "my_yue");
  assert.equal(ctx.itemById.get(102).bucket_id, "my_rest");
  assert.equal(ctx.itemById.get(103).bucket_id, "my_rest");
});
