// 需要登录的接口：账号、歌单列表、读取曲目、创建歌单、单批加/删曲目（支持 netease / qq / kugou）。
import { upstreamError, badRequest, unauthorized } from "../errors.js";
import {
  parseBoolFlag,
  parseId,
  parseIdList,
  parsePlatformPlaylistId,
  parsePlatformTrackIds,
  parsePlaylistName,
} from "../validate.js";

export async function me(ctx) {
  if (ctx.platform === "qq") {
    return { account: await ctx.qq.getMe(ctx.cookie) };
  }
  if (ctx.platform === "kugou") {
    return { account: await ctx.kg.getMe(ctx.cookie) };
  }
  const account = await ctx.ne.getAccount(ctx.cookie);
  if (!account) throw unauthorized();
  return { account };
}

export async function myPlaylists(ctx) {
  const include = parseBoolFlag(ctx.query.get("include_subscribed"), false);
  if (ctx.platform === "qq") {
    const { account, playlists } = await ctx.qq.getMyPlaylists(ctx.cookie, { includeSubscribed: include });
    await ctx.guard.prime(ctx.cookie, account.user_id, playlists, "qq");
    return { playlists };
  }
  if (ctx.platform === "kugou") {
    const { account, playlists } = await ctx.kg.getMyPlaylists(ctx.cookie, { includeSubscribed: include });
    await ctx.guard.prime(ctx.cookie, account.user_id, playlists, "kugou");
    return { playlists };
  }
  const { account, playlists } = await ctx.ne.listUserPlaylists(ctx.cookie, { includeSubscribed: include });
  await ctx.guard.prime(ctx.cookie, account.user_id, playlists, "netease");
  return { playlists };
}

export async function playlistTracks(ctx) {
  if (ctx.platform === "qq") {
    const pid = parsePlatformPlaylistId(ctx.query.get("id"), "qq");
    return { track_ids: await ctx.qq.getPlaylistTrackIds(pid, ctx.cookie) };
  }
  if (ctx.platform === "kugou") {
    const pid = parsePlatformPlaylistId(ctx.query.get("id"), "kugou");
    return { track_ids: await ctx.kg.getPlaylistTrackIds(pid, ctx.cookie) };
  }
  const pid = parseId(ctx.query.get("id"), "歌单 ID");
  return { track_ids: await ctx.ne.getPlaylistTrackIds(pid, ctx.cookie) };
}

export async function createPlaylist(ctx) {
  const name = parsePlaylistName(ctx.body.name);
  let privacy = true;
  if (ctx.body.privacy !== undefined) {
    if (typeof ctx.body.privacy !== "boolean") throw badRequest("privacy 只能是 true 或 false");
    privacy = ctx.body.privacy;
  }
  if (ctx.platform === "qq") {
    const created = await ctx.qq.createPlaylist(ctx.cookie, { name, privacy });
    await ctx.guard.noteCreated(ctx.cookie, created, "qq");
    return created;
  }
  if (ctx.platform === "kugou") {
    const created = await ctx.kg.createPlaylist(ctx.cookie, { name, privacy });
    await ctx.guard.noteCreated(ctx.cookie, created, "kugou");
    return created;
  }
  const created = await ctx.ne.createPlaylist(name, privacy, ctx.cookie);
  if (!created.id) throw upstreamError("创建歌单没有返回歌单 ID，请到网易云确认后再试");
  await ctx.guard.noteCreated(ctx.cookie, created.id, "netease");
  return created;
}

export async function addTracks(ctx) {
  if (ctx.platform === "qq") {
    const pid = parsePlatformPlaylistId(ctx.body.pid, "qq");
    const ids = parsePlatformTrackIds(ctx.body.track_ids, "qq", { label: "歌曲 ID", max: 50 });
    const ownerMeta = await ctx.guard.assertWritable(ctx.cookie, pid, "qq");
    const tracksMeta = ctx.body.tracks || ctx.body.tracks_meta || ctx.body.tracksMeta || null;
    return ctx.qq.addTracks(ctx.cookie, pid, ids, tracksMeta, ownerMeta);
  }
  if (ctx.platform === "kugou") {
    const pid = parsePlatformPlaylistId(ctx.body.pid, "kugou");
    const ids = parsePlatformTrackIds(ctx.body.track_ids, "kugou", { label: "歌曲 ID", max: 50 });
    const ownerMeta = await ctx.guard.assertWritable(ctx.cookie, pid, "kugou");
    const tracksMeta = ctx.body.tracks || ctx.body.tracks_meta || ctx.body.tracksMeta || null;
    return ctx.kg.addTracks(ctx.cookie, pid, ids, tracksMeta, ownerMeta);
  }
  const pid = parseId(ctx.body.pid, "歌单 ID");
  const ids = parseIdList(ctx.body.track_ids, { label: "歌曲 ID", max: 50 });
  await ctx.guard.assertWritable(ctx.cookie, pid, "netease");
  const code = await ctx.ne.manipulateTracks("add", pid, ids, ctx.cookie);
  if (code === 200 || code === 502) return { added: ids.length };
  throw upstreamError(`添加歌曲失败（网易云返回 ${code}），请稍后再试`);
}

export async function removeTracks(ctx) {
  if (ctx.platform === "qq") {
    const pid = parsePlatformPlaylistId(ctx.body.pid, "qq");
    const ids = parsePlatformTrackIds(ctx.body.track_ids, "qq", { label: "歌曲 ID", max: 50 });
    const ownerMeta = await ctx.guard.assertWritable(ctx.cookie, pid, "qq");
    const tracksMeta = ctx.body.tracks || ctx.body.tracks_meta || ctx.body.tracksMeta || null;
    return ctx.qq.removeTracks(ctx.cookie, pid, ids, tracksMeta, ownerMeta);
  }
  if (ctx.platform === "kugou") {
    const pid = parsePlatformPlaylistId(ctx.body.pid, "kugou");
    const ids = parsePlatformTrackIds(ctx.body.track_ids, "kugou", { label: "歌曲 ID", max: 50 });
    const ownerMeta = await ctx.guard.assertWritable(ctx.cookie, pid, "kugou");
    const tracksMeta = ctx.body.tracks || ctx.body.tracks_meta || ctx.body.tracksMeta || null;
    return ctx.kg.removeTracks(ctx.cookie, pid, ids, tracksMeta, ownerMeta);
  }
  const pid = parseId(ctx.body.pid, "歌单 ID");
  const ids = parseIdList(ctx.body.track_ids, { label: "歌曲 ID", max: 50 });
  await ctx.guard.assertWritable(ctx.cookie, pid, "netease");
  const code = await ctx.ne.manipulateTracks("del", pid, ids, ctx.cookie);
  if (code === 200) return { removed: ids.length };
  throw upstreamError(`移除歌曲失败（网易云返回 ${code}），请稍后再试`);
}
