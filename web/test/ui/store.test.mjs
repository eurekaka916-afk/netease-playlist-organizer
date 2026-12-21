import test from "node:test";
import assert from "node:assert/strict";
import { openStore, STORE_NAMES } from "../../js/store.js";
import { parsePlaylistInput } from "../../js/ui/link-parse.js";

test("没有 indexedDB 时退回内存并给出中文提示", async () => {
  const store = await openStore({ indexedDB: null });
  assert.equal(store.mode, "memory");
  assert.match(store.warning, /隐私模式|不支持/);
  await store.put("workspace", "current", { songs: [{ id: 1 }] });
  const v = await store.get("workspace", "current");
  assert.deepEqual(v, { songs: [{ id: 1 }] });
  // 读出来的是拷贝，改它不影响存储
  v.songs.push({ id: 2 });
  assert.equal((await store.get("workspace", "current")).songs.length, 1);
});

test("indexedDB.open 抛错或失败时同样退回内存，不崩溃", async () => {
  const throwing = { open: () => { throw new Error("SecurityError"); } };
  const s1 = await openStore({ indexedDB: throwing });
  assert.equal(s1.mode, "memory");
  assert.match(s1.warning, /SecurityError/);

  const failing = {
    open: () => {
      const req = {};
      setTimeout(() => req.onerror && req.onerror(), 0);
      Object.defineProperty(req, "error", { get: () => new Error("denied") });
      return req;
    },
  };
  const s2 = await openStore({ indexedDB: failing });
  assert.equal(s2.mode, "memory");
});

test("putMany、getAll、del、count、clear", async () => {
  const store = await openStore({ indexedDB: null });
  await store.putMany("wiki", { 1: { genres: ["流行"] }, 2: { empty: true } });
  assert.equal(await store.count("wiki"), 2);
  assert.deepEqual(Object.keys(await store.getAll("wiki")).sort(), ["1", "2"]);
  await store.del("wiki", 1);
  assert.equal(await store.get("wiki", 1), undefined);
  await store.clear("wiki");
  assert.equal(await store.count("wiki"), 0);
});

test("退出登录只清 session；清除全部会清空所有仓库", async () => {
  const store = await openStore({ indexedDB: null });
  await store.put("session", "current", { cookie: "MUSIC_U=x", account: { nickname: "小明" } });
  await store.put("settings", "templateId", "balanced_zh");
  await store.clearSession();
  assert.equal(await store.get("session", "current"), undefined);
  assert.equal(await store.get("settings", "templateId"), "balanced_zh");
  await store.put("session", "current", { cookie: "y" });
  await store.clearAll();
  for (const name of STORE_NAMES) assert.equal(await store.count(name), 0);
});

test("读写未知仓库不抛到界面", async () => {
  const store = await openStore({ indexedDB: null });
  assert.equal(await store.put("nope", "k", 1), false);
  assert.ok(store.lastError);
});

test("解析链接：长链、分享文案、纯数字、多个合并去重", () => {
  const a = parsePlaylistInput("分享歌单：我的歌单 https://y.music.163.com/m/playlist?id=3778678&userid=1&creatorId=1 (来自@网易云音乐)");
  assert.deepEqual(a.ids, ["3778678"]);
  const b = parsePlaylistInput("https://music.163.com/#/playlist?id=123456\nhttps://music.163.com/playlist?id=123456&uct2=x\nmusic.163.com/playlist?id=777777");
  assert.deepEqual(b.ids, ["123456", "777777"]);
  const c = parsePlaylistInput("3778678, 19723756");
  assert.deepEqual(c.ids, ["3778678", "19723756"]);
  const d = parsePlaylistInput("https://music.163.com/discover/toplist?id=3778678");
  assert.deepEqual(d.ids, ["3778678"]);
  const e = parsePlaylistInput("https://music.163.com/playlist/9988776/123");
  assert.deepEqual(e.ids, ["9988776"]);
});

test("解析链接：短链识别但不解析，非歌单链接忽略", () => {
  const a = parsePlaylistInput("分享给你 http://163cn.tv/AbCd12 快来听");
  assert.deepEqual(a.ids, []);
  assert.equal(a.shortLinks.length, 1);
  const b = parsePlaylistInput("163cn.tv/xyz");
  assert.equal(b.shortLinks.length, 1);
  const c = parsePlaylistInput("https://music.163.com/song?id=123456");
  assert.deepEqual(c.ids, []);
  const d = parsePlaylistInput("今年 2024 年 12 月，共 30 首");
  assert.deepEqual(d.ids, []);
  const both = parsePlaylistInput("http://163cn.tv/AbCd12 https://y.music.163.com/m/playlist?id=555555");
  assert.deepEqual(both.ids, ["555555"]);
});
