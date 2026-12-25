// 条目组装：由 app/server.py 的 _build_enriched_songs 移植而来，字段与桌面版一一对应（含 subgenres）。
import { GENRE_ALIASES, MOOD_ALIASES } from "./knowledge.generated.js";
import { pyRound, pyStr, pyTruthy, wikiSubgenres } from "./engine.js";

/** 对应 _song_year_int：按本机时区取年份，无发布时间返回 null。 */
function songYearInt(publishTime) {
  if (!publishTime || publishTime <= 0) return null;
  const y = new Date(publishTime).getFullYear();
  return Number.isFinite(y) ? y : null;
}

/** 对应 _resolve_song_playable：兼容 playable 字段与旧版缓存的 availability / fee。 */
function resolvePlayable(song) {
  const p = song.playable;
  if (p === "ok" || p === "vip" || p === "unavailable") return p;
  if (song.availability === "grey") return "unavailable";
  if (song.availability === "vip_preview") return "vip";
  if (song.fee === 1 || song.fee === 4) return "vip";
  return "ok";
}

/**
 * 把歌曲、分类结果、百科缓存合并成界面和筛选使用的条目。
 * - songs：中转返回的歌曲数组（保持歌单顺序）
 * - classifications / wikiCache：以字符串歌曲 ID 为键的对象
 * - fromPlaylistsBySongId：可选，歌曲 ID 到来源歌单名数组（多歌单合并时使用）
 */
export function buildEnrichedSongs({ songs, classifications, wikiCache, fromPlaylistsBySongId } = {}) {
  const list = songs || [];
  const clsMap = classifications || {};
  const wikis = wikiCache || {};
  const fromMap = fromPlaylistsBySongId || {};
  const total = list.length;
  const dustThreshold = Math.trunc(total * 0.7);

  return list.map((s, idx) => {
    const sid = String(s.id);
    const entry = clsMap[sid] || {};
    const rawWiki = wikis[sid];
    const wiki = rawWiki && typeof rawWiki === "object" && !Array.isArray(rawWiki) && !rawWiki.empty ? rawWiki : null;
    const hasWiki = Boolean(wiki && Object.keys(wiki).length);
    const isDusty = total >= 20 && idx >= dustThreshold;
    const tags = (entry.tags || []).slice();
    if (isDusty && !tags.includes("沉底老歌")) tags.push("沉底老歌");
    const playable = resolvePlayable(s);
    if (playable === "unavailable" && !tags.includes("变灰不可播")) tags.push("变灰不可播");
    if (playable === "vip" && !tags.includes("VIP曲目")) tags.push("VIP曲目");
    const fromPls = pyTruthy(s.from_playlists) ? s.from_playlists : fromMap[sid] || [];
    if (fromPls.length > 1 && !tags.includes("多歌单重复曲")) tags.push("多歌单重复曲");

    const artsList = pyTruthy(s.artists) ? s.artists : [];
    const artistsStr = artsList.join(" / ");
    const primaryArtist = artsList.length ? artsList[0] : "未知歌手";
    const yearInt = songYearInt(s.publishTime);
    const dtMs = s.dt || 0;
    const durationSec = dtMs ? pyRound(dtMs / 1000) : 0;

    const rawMood = entry.mood || "温暖抒情";
    const normMood = MOOD_ALIASES[rawMood] ?? rawMood;
    const rawGenre = entry.genre || "流行";
    const normGenre = GENRE_ALIASES[rawGenre] ?? rawGenre;

    let conf = entry.confidence;
    const src = entry.source || "";
    if (src === "unlocked" || src === "manual_draft") {
      conf = "low";
    } else if (!conf) {
      if (entry.locked || src.startsWith("llm:") || src === "agent" || src === "wiki" || src === "wiki+lyric") conf = "high";
      else if (normGenre === "流行" && normMood === "温暖抒情" && src !== "rule+lyric") conf = "low";
      else conf = "medium";
    }

    const rawId = s.id;
    const normId =
      typeof rawId === "number"
        ? rawId
        : /^\d{1,16}$/.test(String(rawId ?? "").trim())
          ? Number(String(rawId).trim())
          : String(rawId ?? "");

    const out = {
      id: normId,
      order: idx + 1,
      is_dusty: isDusty,
      playable,
      has_playable_field: Object.prototype.hasOwnProperty.call(s, "playable"),
      from_playlists: fromPls,
      name: pyStr(s.name),
      artists: artistsStr,
      artist_list: artsList,
      primary_artist: primaryArtist,
      album: pyStr(s.album),
      year: yearInt ? String(yearInt) : "-",
      year_int: yearInt,
      duration_sec: durationSec,
      pop: s.pop || 0,
      alia: (s.alia || []).slice(0, 1),
      bucket_id: entry.bucket_id || "unclassified",
      language: entry.language || "国语",
      mood: normMood,
      genre: normGenre,
      tags,
      confidence: conf,
      source: entry.source || "",
      locked: Boolean(entry.locked),
      reason: entry.reason || "",
      has_wiki: hasWiki,
      bpm: wiki ? (wiki.bpm === undefined ? null : wiki.bpm) : null,
      wiki_genres: wiki ? (wiki.genres || []).slice(0, 3) : [],
      subgenres: wiki ? wikiSubgenres(wiki) : [],
      wiki_tags: wiki ? (wiki.tags || []).slice(0, 5) : [],
      wiki_ost: wiki ? (wiki.ost || []).slice(0, 2) : [],
    };
    if (s.platform) out.platform = s.platform;
    if (Array.isArray(s.platforms) && s.platforms.length) out.platforms = s.platforms.slice();
    if (s.platform_refs && typeof s.platform_refs === "object") out.platform_refs = s.platform_refs;
    return out;
  });
}
