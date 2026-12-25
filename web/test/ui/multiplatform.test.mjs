import test from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../../js/store.js";
import * as engine from "../../js/engine.js";
import * as filters from "../../js/filters.js";
import * as enrich from "../../js/enrich.js";
import { createRelayClient } from "../../js/relay-client.js";
import { buildSyncPlan, diffIds, isLikedMusicName, isProtectedPlaylist, MODE_COPY, MODE_REPLACE, runSync } from "../../js/sync-plan.js";
import { buildAppImportPlainText, makeTrackFingerprint, normalizeEntityId } from "../../js/platforms.js";
import { parsePlaylistInput } from "../../js/ui/link-parse.js";
import { createContext } from "../../js/ui/context.js";
import { createImporter } from "../../js/ui/importer.js";

const E = { engine, filters, enrich };

test("parsePlaylistInput 支持网易云、QQ音乐、酷狗链接与分享短链混贴解析", () => {
  const input = [
    "https://music.163.com/#/playlist?id=3778678",
    "https://y.qq.com/n/ryqq/playlist/7891591354",
    "https://i.y.qq.com/n2/m/share/details/taoge.html?id=900100200&ADTAG=ryqq",
    "https://www.kugou.com/yy/special/single/4567890.html",
    "kugou:collection_3_1330096768_117_0",
    "https://t1.kugou.com/5Ss5PadG8V2",
    "https://c6.y.qq.com/base/fcgi-bin/u?__=abcXYZ12",
    "https://163cn.tv/xyz987",
  ].join("\n");

  const parsed = parsePlaylistInput(input);
  assert.deepEqual(parsed.entries, [
    { platform: "netease", id: "3778678" },
    { platform: "qq", id: "qq:7891591354" },
    { platform: "qq", id: "qq:900100200" },
    { platform: "kugou", id: "kugou:sp_4567890" },
    { platform: "kugou", id: "kugou:collection_3_1330096768_117_0" },
  ]);
  assert.deepEqual(parsed.shortLinks, [
    "https://t1.kugou.com/5Ss5PadG8V2",
    "https://c6.y.qq.com/base/fcgi-bin/u?__=abcXYZ12",
    "https://163cn.tv/xyz987",
  ]);

  // 裸数字遵循 defaultPlatform
  const bareQq = parsePlaylistInput("7891591354", { defaultPlatform: "qq" });
  assert.deepEqual(bareQq.entries, [{ platform: "qq", id: "qq:7891591354" }]);
});

test("makeTrackFingerprint 跨平台同名同歌手归一化且保留 Live/Remix 版本区分", () => {
  assert.equal(
    makeTrackFingerprint("晴天", ["周杰伦"]),
    makeTrackFingerprint("晴天 ", "周杰伦 / Jay Chou"),
  );
  // Live 版与录音室版不可误合并
  assert.notEqual(
    makeTrackFingerprint("晴天 (Live)", ["周杰伦"]),
    makeTrackFingerprint("晴天", ["周杰伦"]),
  );
  assert.equal(normalizeEntityId("3778678"), 3778678);
  assert.equal(normalizeEntityId("qq:97773"), "qq:97773");
  assert.equal(
    buildAppImportPlainText([
      { name: "晴天", artists: ["周杰伦"] },
      { name: "富士山下", artists: "陈奕迅" },
    ]),
    "晴天 - 周杰伦\n富士山下 - 陈奕迅",
  );
});

test("createImporter 跨三平台导入自动合并去重、保留 platform_refs 并支持按平台作用域切换", async () => {
  const store = await openStore({ indexedDB: null });
  const wikiCalledIds = [];
  const fakeFetch = async (url) => {
    const u = new URL(url);
    if (u.pathname === "/v1/playlist") {
      const plat = u.searchParams.get("platform") || "netease";
      const id = u.searchParams.get("id");
      if (plat === "netease") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              playlist_id: Number(id),
              name: "云村红心",
              songs: [
                { id: 186016, name: "晴天", artists: ["周杰伦"], album: "叶惠美", publishTime: 1059600000000, playable: "ok" },
                { id: 25706282, name: "夜空中最亮的星", artists: ["逃跑计划"], album: "世界", publishTime: 1325376000000, playable: "ok" },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (plat === "qq") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              playlist_id: `qq:${id}`,
              name: "Q音我喜欢",
              songs: [
                {
                  id: "qq:97773",
                  raw_id: "97773",
                  qq_mid: "0039MnYb0qxYhV",
                  qq_type: 0,
                  platform: "qq",
                  name: "晴天",
                  artists: ["周杰伦"],
                  album: "叶惠美",
                  publishTime: 1059600000000,
                  playable: "ok",
                  native_wiki: { genres: ["流行"], styles: ["流行-华语流行"], language: "国语" },
                },
                {
                  id: "qq:102030",
                  raw_id: "102030",
                  qq_mid: "001abc",
                  qq_type: 0,
                  platform: "qq",
                  name: "喜帖街",
                  artists: ["谢安琪"],
                  album: "Binary",
                  publishTime: 1216915200000,
                  playable: "ok",
                  native_wiki: { genres: ["流行"], styles: ["流行-粤语流行"], language: "粤语" },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (plat === "kugou") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              playlist_id: `kugou:${id}`,
              name: "酷狗默认收藏",
              songs: [
                {
                  id: "kugou:AABBCC112233",
                  raw_id: "AABBCC112233",
                  kg_album_id: "9988",
                  kg_mixsongid: 556677,
                  platform: "kugou",
                  name: "Lemon",
                  artists: ["米津玄師"],
                  album: "Lemon",
                  publishTime: 1520985600000,
                  playable: "ok",
                  native_wiki: { genres: ["流行"], language: "日语", bpm: 87 },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
    }
    if (u.pathname === "/v1/wiki") {
      const body = {};
      wikiCalledIds.push(u.pathname);
      return new Response(JSON.stringify({ ok: true, data: { wikis: { "186016": { styles: ["流行-华语流行"] }, "25706282": { styles: ["摇滚-独立摇滚"] } } } }), {
        status: 200,
      });
    }
    throw new Error(`unexpected url: ${url}`);
  };

  const ctx = await createContext({ store, E, defaultRelayUrl: "http://127.0.0.1:8787" });
  ctx.client = createRelayClient({ baseUrl: "http://127.0.0.1:8787", fetchImpl: fakeFetch });
  const importer = createImporter(ctx);

  const res = await importer.addPlaylists([
    { platform: "netease", id: "3778678" },
    { platform: "qq", id: "7891591354" },
    { platform: "kugou", id: "collection_3_1330096768_117_0" },
  ]);
  assert.equal(res.errors.length, 0);
  // 5 首原始曲目中《晴天 - 周杰伦》跨网易云与 QQ 音乐自动合并去重，最终保留 4 首
  assert.equal(ctx.ws.songs.length, 4);
  assert.equal(ctx.ws.dedupRemovedCount, 1);

  const qingtian = ctx.itemById.get(186016);
  assert.ok(qingtian);
  assert.deepEqual(qingtian.platforms, ["netease", "qq"]);
  assert.equal(qingtian.platform_refs.qq.qq_mid, "0039MnYb0qxYhV");

  const xitiejie = ctx.itemById.get("qq:102030");
  assert.ok(xitiejie);
  assert.equal(xitiejie.language, "粤语");

  const lemon = ctx.itemById.get("kugou:AABBCC112233");
  assert.ok(lemon);
  assert.equal(lemon.language, "日语");

  // 平台分布计数：网易云 2 首、QQ音乐 2 首（含合并曲《晴天》）、酷狗 1 首
  assert.deepEqual(
    ctx.platformsWithCounts().map((p) => ({ platform: p.platform, count: p.count })),
    [
      { platform: "netease", count: 2 },
      { platform: "qq", count: 2 },
      { platform: "kugou", count: 1 },
    ],
  );

  // 切换到仅看 QQ 音乐：应命中《晴天》与《喜帖街》2 首
  await ctx.setActiveSource("plat:qq");
  assert.equal(ctx.items.length, 2);
  assert.deepEqual(
    ctx.items.map((it) => it.name),
    ["晴天", "喜帖街"],
  );

  // 切换到仅看酷狗：应命中《Lemon》1 首
  await ctx.setActiveSource("plat:kugou");
  assert.equal(ctx.items.length, 1);
  assert.equal(ctx.items[0].name, "Lemon");

  await ctx.setActiveSource("all");
  assert.equal(ctx.items.length, 4);
});

test("多平台登录会话隔离、旧单会话迁移与中转请求头隔离", async () => {
  const store = await openStore({ indexedDB: null });
  // 模拟旧版只存了 session.current
  await store.put("session", "current", {
    cookie: "MUSIC_U=legacy123",
    account: { userId: 42, nickname: "云村老用户" },
  });

  const ctx = await createContext({ store, E, defaultRelayUrl: "http://127.0.0.1:8787" });
  assert.deepEqual(ctx.loggedInPlatforms(), ["netease"]);
  assert.equal(ctx.getSession("netease").account.nickname, "云村老用户");

  await ctx.setPlatformSession("qq", {
    cookie: "uin=10001; qm_keyst=Q_H_L_abc",
    account: { userId: "10001", nickname: "Q音用户" },
  });
  await ctx.setPlatformSession("kugou", {
    cookie: "token=kg_tok; userid=20002",
    account: { userId: "20002", nickname: "酷狗用户" },
  });

  assert.deepEqual(ctx.loggedInPlatforms(), ["netease", "qq", "kugou"]);

  // 验证不同平台发出的鉴权请求头互不串号
  const seenHeaders = [];
  const client = createRelayClient({
    baseUrl: "http://127.0.0.1:8787",
    getCookie: (p) => ctx.getCookie(p),
    fetchImpl: async (url, init) => {
      seenHeaders.push({ url, headers: init.headers });
      return new Response(JSON.stringify({ ok: true, data: { playlists: [] } }), { status: 200 });
    },
  });

  await client.getMyPlaylists(false, { platform: "netease" });
  await client.getMyPlaylists(false, { platform: "qq" });
  await client.getMyPlaylists(false, { platform: "kugou" });

  assert.equal(seenHeaders[0].headers["X-NE-Cookie"], "MUSIC_U=legacy123");
  assert.equal(seenHeaders[0].headers["X-Platform"], undefined);

  assert.equal(seenHeaders[1].headers["X-Platform"], "qq");
  assert.equal(seenHeaders[1].headers["X-Auth-Cookie"], "uin=10001; qm_keyst=Q_H_L_abc");
  assert.equal(seenHeaders[1].headers["X-NE-Cookie"], undefined);

  assert.equal(seenHeaders[2].headers["X-Platform"], "kugou");
  assert.equal(seenHeaders[2].headers["X-Auth-Cookie"], "token=kg_tok; userid=20002");

  // 单独退出 QQ 音乐不影响网易云和酷狗
  await ctx.clearPlatformSession("qq");
  assert.deepEqual(ctx.loggedInPlatforms(), ["netease", "kugou"]);
});

test("sync-plan 支持 QQ音乐与酷狗字符串曲目 ID、我喜欢/默认收藏禁写保护及 tracks 元数据透传", async () => {
  // 三平台核心红心/收藏歌单禁写识别
  assert.equal(isProtectedPlaylist({ id: "qq:201", dirid: 201, name: "我喜欢" }), true);
  assert.equal(isProtectedPlaylist({ id: "kugou:1", listid: 1, name: "我喜欢" }), true);
  assert.equal(isProtectedPlaylist({ id: "kugou:2", listid: 2, name: "默认收藏" }), true);
  assert.equal(isLikedMusicName("我喜欢"), true);
  assert.equal(isLikedMusicName("默认收藏"), true);

  // 字符串 ID diff（diffIds(desired, existing, mode)）
  const diff = diffIds(["qq:200", "qq:300"], ["qq:100", "qq:200"], MODE_REPLACE);
  assert.deepEqual(diff, { add: ["qq:300"], remove: ["qq:100"], keep: 1 });
  const copyDiff = diffIds(["kugou:AAA", "kugou:BBB"], ["kugou:AAA"], MODE_COPY);
  assert.deepEqual(copyDiff, { add: ["kugou:BBB"], remove: [], keep: 1 });

  const calls = [];
  const fakeClient = {
    getPlaylistTracks: async () => ({
      track_ids: ["kugou:OLD1"],
      tracks: [{ id: "kugou:OLD1", fileid: 77 }],
    }),
    createPlaylist: async (name, privacy, opts) => {
      calls.push({ op: "create", name, privacy, opts });
      return { id: "kugou:list_99" };
    },
    addTracks: async (pid, ids, opts) => {
      calls.push({ op: "add", pid, ids, opts });
      return {};
    },
    removeTracks: async (pid, ids, opts) => {
      calls.push({ op: "del", pid, ids, opts });
      return {};
    },
  };

  const trackMetaMap = new Map([
    ["kugou:NEW1", { id: "kugou:NEW1", raw_id: "NEW1", name: "晴天", kg_album_id: "12", kg_mixsongid: 34 }],
  ]);

  const myPlaylists = [{ id: "kugou:list_88", name: "华语精选", is_owner: true }];
  const plan = await buildSyncPlan({
    client: fakeClient,
    targets: [{ key: "b1", name: "华语精选", ids: ["kugou:NEW1"], trackMetaMap }],
    myPlaylists,
    resolutions: { b1: "append" },
    mode: MODE_REPLACE,
    privacy: true,
    platform: "kugou",
  });

  const summary = await runSync({
    client: fakeClient,
    plan,
    myPlaylists,
    platform: "kugou",
    sleep: async () => {},
    minIntervalMs: 0,
  });
  assert.equal(summary.status, "done");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].op, "add");
  assert.equal(calls[0].opts.platform, "kugou");
  assert.equal(calls[0].opts.tracks[0].kg_mixsongid, 34);
  assert.equal(calls[1].op, "del");
  assert.deepEqual(calls[1].ids, ["kugou:OLD1"]);
  assert.equal(calls[1].opts.tracks[0].fileid, 77);
});
