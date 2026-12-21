// 需要登录的接口：账号、歌单列表、读取曲目、创建歌单、单批加/删曲目。
import { upstreamError, badRequest, unauthorized } from "../errors.js";
import { parseBoolFlag, parseId, parseIdList, parsePlaylistName } from "../validate.js";

export async function me(ctx) {
  const account = await ctx.ne.getAccount(ctx.cookie);
  if (!account) throw unauthorized();
  return { account };
}

export async function myPlaylists(ctx) {
  const include = parseBoolFlag(ctx.query.get("include_subscribed"), false);
  const { account, playlists } = await ctx.ne.listUserPlaylists(ctx.cookie, { includeSubscribed: include });
  await ctx.guard.prime(ctx.cookie, account.user_id, playlists);
  return { playlists };
}

export async function playlistTracks(ctx) {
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
  const created = await ctx.ne.createPlaylist(name, privacy, ctx.cookie);
  if (!created.id) throw upstreamError("创建歌单没有返回歌单 ID，请到网易云确认后再试");
  await ctx.guard.noteCreated(ctx.cookie, created.id);
  return created;
}

export async function addTracks(ctx) {
  const pid = parseId(ctx.body.pid, "歌单 ID");
  const ids = parseIdList(ctx.body.track_ids, { label: "歌曲 ID", max: 50 });
  await ctx.guard.assertWritable(ctx.cookie, pid);
  const code = await ctx.ne.manipulateTracks("add", pid, ids, ctx.cookie);
  // 与桌面版一致：200 与 502（歌曲已在歌单里）都视为成功
  if (code === 200 || code === 502) return { added: ids.length };
  throw upstreamError(`添加歌曲失败（网易云返回 ${code}），请稍后再试`);
}

export async function removeTracks(ctx) {
  const pid = parseId(ctx.body.pid, "歌单 ID");
  const ids = parseIdList(ctx.body.track_ids, { label: "歌曲 ID", max: 50 });
  await ctx.guard.assertWritable(ctx.cookie, pid);
  const code = await ctx.ne.manipulateTracks("del", pid, ids, ctx.cookie);
  if (code === 200) return { removed: ids.length };
  throw upstreamError(`移除歌曲失败（网易云返回 ${code}），请稍后再试`);
}
