import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSyncPlan,
  runSync,
  diffIds,
  chunk,
  detectConflicts,
  validateTargetNames,
  isProtectedPlaylist,
  isLikedMusicName,
  buildPlaylistText,
  MODE_COPY,
  MODE_REPLACE,
} from "../../js/sync-plan.js";

// 假时钟：sleep 直接推进时间，不真等
function makeClock() {
  let t = 1_000_000;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    advance: (ms) => {
      t += ms;
    },
  };
}

// 假中转：记录每次调用与时间
function makeClient({ existing = {}, failAdd = () => false, failRemove = () => false, clock, callMs = 100 } = {}) {
  const calls = [];
  let nextId = 5000;
  const rec = (type, extra) => {
    calls.push({ type, at: clock.now(), ...extra });
    clock.advance(callMs);
  };
  return {
    calls,
    async getPlaylistTracks(id) {
      return { track_ids: existing[id] || [] };
    },
    async createPlaylist(name, privacy) {
      rec("create", { name, privacy });
      nextId += 1;
      return { id: nextId, name, privacy };
    },
    async addTracks(pid, ids) {
      const n = calls.filter((c) => c.type === "add").length;
      rec("add", { pid, ids });
      if (failAdd(n, pid, ids)) {
        const e = new Error("网易云出错了");
        e.code = "UPSTREAM_ERROR";
        e.status = 502;
        throw e;
      }
      return { added: ids.length };
    },
    async removeTracks(pid, ids) {
      const n = calls.filter((c) => c.type === "remove").length;
      rec("remove", { pid, ids });
      if (failRemove(n, pid, ids)) throw new Error("删除失败");
      return { removed: ids.length };
    },
  };
}

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test("diffIds：复制模式只加不删，替换模式会删多余的", () => {
  const copy = diffIds([1, 2, 3, 3], [2, 9], MODE_COPY);
  assert.deepEqual(copy.add, [1, 3]);
  assert.deepEqual(copy.remove, []);
  const rep = diffIds([1, 2, 3], [2, 9], MODE_REPLACE);
  assert.deepEqual(rep.add, [1, 3]);
  assert.deepEqual(rep.remove, [9]);
  assert.equal(rep.keep, 1);
});

test("chunk：每批 50 首", () => {
  const parts = chunk(range(1, 120), 50);
  assert.deepEqual(parts.map((p) => p.length), [50, 50, 20]);
});

test("红心歌单与喜欢的音乐同名目标被识别", () => {
  assert.equal(isProtectedPlaylist({ specialType: 5 }), true);
  assert.equal(isProtectedPlaylist({ specialType: "5" }), true);
  assert.equal(isProtectedPlaylist({ specialType: 0 }), false);
  assert.equal(isLikedMusicName("小明喜欢的音乐"), true);
  assert.equal(isLikedMusicName("粤语经典", { nickname: "小明" }), false);
  assert.equal(isLikedMusicName("小明喜欢的音乐", { nickname: "小明" }), true);
  const errs = validateTargetNames(
    [
      { key: "a", name: "小明喜欢的音乐" },
      { key: "b", name: "" },
      { key: "c", name: "同名" },
      { key: "d", name: "同名" },
      { key: "e", name: "正常" },
    ],
    { account: { nickname: "小明" } },
  );
  assert.ok(errs.a && errs.b && errs.c && errs.d);
  assert.equal(errs.e, undefined);
});

test("同名冲突只看自己创建且非红心的歌单", () => {
  const mine = [
    { id: 1, name: "我喜欢的音乐", specialType: 5, is_owner: true },
    { id: 2, name: "粤语经典", specialType: 0, is_owner: true },
    { id: 3, name: "别人的", specialType: 0, is_owner: false },
  ];
  const conflicts = detectConflicts(
    [
      { key: "x", name: "粤语经典" },
      { key: "y", name: "别人的" },
      { key: "z", name: "我喜欢的音乐" },
    ],
    mine,
  );
  assert.deepEqual(conflicts.map((c) => c.key), ["x"]);
});

test("未解决同名冲突时不允许生成计划", async () => {
  const clock = makeClock();
  const client = makeClient({ clock });
  await assert.rejects(
    buildSyncPlan({
      client,
      targets: [{ key: "a", name: "粤语经典", ids: [1, 2] }],
      myPlaylists: [{ id: 2, name: "粤语经典", specialType: 0, is_owner: true }],
    }),
    /同名/,
  );
});

test("追加到已有：读现有曲目做差量，复制模式不删", async () => {
  const clock = makeClock();
  const client = makeClient({ clock, existing: { 2: [1, 99] } });
  const plan = await buildSyncPlan({
    client,
    targets: [{ key: "a", name: "粤语经典", ids: [1, 2, 3] }],
    myPlaylists: [{ id: 2, name: "粤语经典", specialType: 0, is_owner: true }],
    resolutions: { a: "append" },
    mode: MODE_COPY,
  });
  const t = plan.targets[0];
  assert.equal(t.pid, 2);
  assert.equal(t.addCount, 2);
  assert.equal(t.removeCount, 0);
  const plan2 = await buildSyncPlan({
    client,
    targets: [{ key: "a", name: "粤语经典", ids: [1, 2, 3] }],
    myPlaylists: [{ id: 2, name: "粤语经典", specialType: 0, is_owner: true }],
    resolutions: { a: "append" },
    mode: MODE_REPLACE,
  });
  assert.equal(plan2.targets[0].removeCount, 1);
});

test("新建同名：不读现有曲目，直接创建", async () => {
  const clock = makeClock();
  const client = makeClient({ clock });
  const plan = await buildSyncPlan({
    client,
    targets: [{ key: "a", name: "粤语经典", ids: [1, 2, 3] }],
    myPlaylists: [{ id: 2, name: "粤语经典", specialType: 0, is_owner: true }],
    resolutions: { a: "create" },
    mode: MODE_REPLACE,
  });
  assert.equal(plan.targets[0].create, true);
  assert.equal(plan.targets[0].removeCount, 0);
  assert.equal(plan.targets[0].pid, null);
});

test("先加后删：所有新增完成后才开始删除，且每批 50 首", async () => {
  const clock = makeClock();
  const client = makeClient({ clock, existing: { 7: range(1000, 1060) } });
  const plan = await buildSyncPlan({
    client,
    targets: [
      { key: "a", name: "A", ids: range(1, 120) },
      { key: "b", name: "已有", ids: range(1, 10).concat(range(1000, 1010)) },
    ],
    myPlaylists: [{ id: 7, name: "已有", specialType: 0, is_owner: true }],
    resolutions: { b: "append" },
    mode: MODE_REPLACE,
  });
  const res = await runSync({ client, plan, sleep: clock.sleep, now: clock.now });
  assert.equal(res.status, "done");
  const types = client.calls.map((c) => c.type);
  const lastAdd = types.lastIndexOf("add");
  const firstRemove = types.indexOf("remove");
  assert.ok(firstRemove > lastAdd, "删除必须在所有新增之后");
  for (const c of client.calls) if (c.ids) assert.ok(c.ids.length <= 50);
  const aAdds = client.calls.filter((c) => c.type === "add" && c.pid !== 7);
  assert.deepEqual(aAdds.map((c) => c.ids.length), [50, 50, 20]);
  assert.equal(res.removed, 50); // 1011..1060
});

test("批间隔不少于 0.8 秒", async () => {
  const clock = makeClock();
  const client = makeClient({ clock, callMs: 0 });
  const plan = await buildSyncPlan({ client, targets: [{ key: "a", name: "A", ids: range(1, 130) }] });
  await runSync({ client, plan, sleep: clock.sleep, now: clock.now });
  assert.ok(client.calls.length >= 4);
  for (let i = 1; i < client.calls.length; i += 1) {
    assert.ok(client.calls[i].at - client.calls[i - 1].at >= 800, `第 ${i} 次请求间隔不足`);
  }
});

test("任一新增批次失败：中止删除阶段，且失败后重试能续做", async () => {
  const clock = makeClock();
  let failing = true;
  const client = makeClient({
    clock,
    existing: { 7: [900, 901] },
    failAdd: (n, pid) => failing && pid === 7,
  });
  const plan = await buildSyncPlan({
    client,
    targets: [
      { key: "b", name: "已有", ids: [1, 2, 3] },
      { key: "a", name: "新的", ids: [10, 11] },
    ],
    myPlaylists: [{ id: 7, name: "已有", specialType: 0, is_owner: true }],
    resolutions: { b: "append" },
    mode: MODE_REPLACE,
  });
  const res = await runSync({ client, plan, sleep: clock.sleep, now: clock.now });
  assert.equal(res.status, "failed");
  assert.equal(res.removeSkipped, true);
  assert.equal(client.calls.filter((c) => c.type === "remove").length, 0);
  // 第二个目标不受影响，已建好
  const created = client.calls.filter((c) => c.type === "create");
  assert.equal(created.length, 1);
  // 重试：恢复后只补失败批次，不重复创建
  failing = false;
  const res2 = await runSync({ client, plan, sleep: clock.sleep, now: clock.now });
  assert.equal(res2.status, "done");
  assert.equal(client.calls.filter((c) => c.type === "create").length, 1);
  assert.equal(client.calls.filter((c) => c.type === "remove").length, 1);
});

test("可取消：取消后不再发请求，也不删除", async () => {
  const clock = makeClock();
  const ctrl = new AbortController();
  const client = makeClient({ clock });
  const origAdd = client.addTracks;
  let adds = 0;
  client.addTracks = async (...args) => {
    adds += 1;
    if (adds === 2) ctrl.abort();
    return origAdd.apply(client, args);
  };
  const plan = await buildSyncPlan({ client, targets: [{ key: "a", name: "A", ids: range(1, 200) }] });
  const res = await runSync({ client, plan, signal: ctrl.signal, sleep: clock.sleep, now: clock.now });
  assert.equal(res.status, "canceled");
  assert.equal(client.calls.filter((c) => c.type === "add").length, 2);
  assert.equal(client.calls.filter((c) => c.type === "remove").length, 0);
});

test("断网（network 错误）立即中止整个执行", async () => {
  const clock = makeClock();
  const client = makeClient({ clock });
  client.createPlaylist = async () => {
    const e = new Error("连不上");
    e.network = true;
    throw e;
  };
  const plan = await buildSyncPlan({
    client,
    targets: [
      { key: "a", name: "A", ids: [1] },
      { key: "b", name: "B", ids: [2] },
    ],
  });
  let createTries = 0;
  const orig = client.createPlaylist;
  client.createPlaylist = async (...a) => {
    createTries += 1;
    return orig(...a);
  };
  const res = await runSync({ client, plan, sleep: clock.sleep, now: clock.now });
  assert.equal(res.status, "failed");
  assert.equal(createTries, 1);
});

test("写入前再次确认目标不是红心歌单", async () => {
  const clock = makeClock();
  const client = makeClient({ clock });
  const plan = {
    mode: MODE_COPY,
    privacy: true,
    totals: { add: 1, remove: 0 },
    targets: [
      {
        key: "a",
        name: "A",
        pid: 3,
        create: false,
        addCount: 1,
        removeCount: 0,
        addBatches: [{ ids: [1], status: "pending", attempts: 0, error: "" }],
        removeBatches: [],
        status: "pending",
        error: "",
      },
    ],
  };
  const res = await runSync({
    client,
    plan,
    myPlaylists: [{ id: 3, name: "我喜欢的音乐", specialType: 5 }],
    sleep: clock.sleep,
    now: clock.now,
  });
  assert.equal(res.status, "failed");
  assert.equal(client.calls.length, 0);
});

test("进度回调包含歌单与批次信息", async () => {
  const clock = makeClock();
  const client = makeClient({ clock });
  const plan = await buildSyncPlan({ client, targets: [{ key: "a", name: "A", ids: range(1, 75) }] });
  const events = [];
  await runSync({ client, plan, sleep: clock.sleep, now: clock.now, onProgress: (e) => events.push(e) });
  const adds = events.filter((e) => e.phase === "add");
  assert.ok(adds.some((e) => e.batchIndex === 2 && e.batchCount === 2));
  assert.equal(events[events.length - 1].doneItems, 75);
});

test("复制为文本", () => {
  const text = buildPlaylistText("粤语经典", [{ name: "红日", artists: "李克勤" }]);
  assert.match(text, /粤语经典（共 1 首）/);
  assert.match(text, /1\. 红日 - 李克勤/);
});
