// 筛选、统计与排序：由 app/server.py 的 normalize_filter_spec / matches_filters /
// _compute_facets_from_spec / sort_song_items / smart_shuffle_items 移植而来。
import { SUBGENRE_NONE as _NONE, TAG_ORDER, VALID_GENRES, VALID_LANGUAGES, VALID_MOODS } from "./knowledge.generated.js";

export const SUBGENRE_NONE = _NONE;

const LANG_ORDER = VALID_LANGUAGES;
const MOOD_ORDER = VALID_MOODS;
const GENRE_ORDER = VALID_GENRES;

const isStr = (v) => typeof v === "string";

/** 对应 _split_csv：逗号切分，去空白，忽略 all。 */
function splitCsv(val) {
  if (!val) return [];
  return String(val)
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && p.toLowerCase() !== "all");
}

/** 对应 _as_int：能转整数则转，否则返回 null。 */
function asInt(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isStr(v) && /^\s*[+-]?\d+\s*$/.test(v)) return parseInt(v.trim(), 10);
  return null;
}

/** 统一兼容单选参数与多选/排除/年代/版权/歌手等高级筛选条件。 */
export function normalizeFilterSpec(raw) {
  const r = raw || {};
  const asList = (pluralKey, singularKey) => {
    const val = r[pluralKey];
    let res;
    if (Array.isArray(val)) {
      res = val.map((x) => String(x).trim()).filter((x) => x && x.toLowerCase() !== "all");
    } else if (isStr(val)) {
      res = splitCsv(val);
    } else {
      res = [];
    }
    if (!res.length && singularKey) {
      const sv = r[singularKey];
      if (isStr(sv) && sv.trim() && sv.trim().toLowerCase() !== "all") res = splitCsv(sv);
    }
    return res;
  };
  const text = (v) => (v ? String(v) : "");
  return {
    buckets: asList("buckets", "bucket"),
    languages: asList("languages", "language"),
    exclude_languages: asList("exclude_languages"),
    moods: asList("moods", "mood"),
    exclude_moods: asList("exclude_moods"),
    genres: asList("genres", "genre"),
    exclude_genres: asList("exclude_genres"),
    subgenres: asList("subgenres", "subgenre"),
    exclude_subgenres: asList("exclude_subgenres"),
    tags: asList("tags", "tag"),
    exclude_tags: asList("exclude_tags"),
    year_min: asInt(r.year_min),
    year_max: asInt(r.year_max),
    playable: (text(r.playable) || text(r.availability) || "all").trim(),
    confidence: (text(r.confidence) || "all").trim(),
    artist: text(r.artist).trim(),
    source_playlist: text(r.source_playlist).trim(),
    q_low: text(r.q).trim().toLowerCase(),
  };
}

/** 条目是否命中筛选条件。ignoreDim 取 bucket / language / mood / genre / subgenre / tag，用于统计「去掉本维度」的候选集。 */
export function matchesFilters(item, spec, { ignoreDim = null } = {}) {
  if (ignoreDim !== "bucket" && spec.buckets.length && !spec.buckets.includes(item.bucket_id)) return false;
  if (ignoreDim !== "language") {
    if (spec.languages.length && !spec.languages.includes(item.language)) return false;
    if (spec.exclude_languages.length && spec.exclude_languages.includes(item.language)) return false;
  }
  if (ignoreDim !== "mood") {
    if (spec.moods.length && !spec.moods.includes(item.mood)) return false;
    if (spec.exclude_moods.length && spec.exclude_moods.includes(item.mood)) return false;
  }
  if (ignoreDim !== "genre") {
    if (spec.genres.length && !spec.genres.includes(item.genre)) return false;
    if (spec.exclude_genres.length && spec.exclude_genres.includes(item.genre)) return false;
  }
  if (ignoreDim !== "subgenre") {
    // 没有二级曲风的条目按 ["未细分"] 参与筛选
    const itemSubs = item.subgenres && item.subgenres.length ? item.subgenres : [SUBGENRE_NONE];
    if (spec.subgenres && spec.subgenres.length && !spec.subgenres.some((s) => itemSubs.includes(s))) return false;
    if (spec.exclude_subgenres && spec.exclude_subgenres.length && spec.exclude_subgenres.some((s) => itemSubs.includes(s))) {
      return false;
    }
  }
  if (ignoreDim !== "tag") {
    if (spec.tags.length && !spec.tags.some((t) => item.tags.includes(t))) return false;
    if (spec.exclude_tags.length && spec.exclude_tags.some((t) => item.tags.includes(t))) return false;
  }
  if (spec.year_min !== null) {
    if (item.year_int === null || item.year_int === undefined || item.year_int < spec.year_min) return false;
  }
  if (spec.year_max !== null) {
    if (item.year_int === null || item.year_int === undefined || item.year_int > spec.year_max) return false;
  }
  const play = spec.playable;
  if (play && play !== "all") {
    if (play === "playable" || play === "ok_or_vip") {
      if (item.playable === "unavailable") return false;
    } else if (play === "grey") {
      if (item.playable !== "unavailable") return false;
    } else if (play === "vip_preview") {
      if (item.playable !== "vip") return false;
    } else if (item.playable !== play) {
      return false;
    }
  }
  const conf = spec.confidence;
  if (conf && conf !== "all") {
    if (conf === "locked") {
      if (!item.locked) return false;
    } else if (conf === "unlocked") {
      if (item.locked) return false;
    } else if (item.confidence !== conf) {
      return false;
    }
  }
  if (spec.artist) {
    const target = spec.artist.toLowerCase();
    if (!(item.artist_list || []).some((a) => String(a).toLowerCase() === target)) {
      if (!item.artists.toLowerCase().includes(target)) return false;
    }
  }
  if (spec.source_playlist) {
    if (!(item.from_playlists || []).includes(spec.source_playlist)) return false;
  }
  if (spec.q_low) {
    const hay = `${item.name} ${item.artists} ${item.album} ${(item.from_playlists || []).join(" ")}`.toLowerCase();
    if (!hay.includes(spec.q_low)) return false;
  }
  return true;
}

/** 对应 _sort_facet_items：按给定顺序表排序，其余按数量降序；同分保持首次出现顺序。 */
function sortFacetItems(counter, orderList) {
  const orderMap = new Map(orderList.map((k, i) => [k, i]));
  const keys = [...counter.keys()].sort((a, b) => {
    const oa = orderMap.has(a) ? orderMap.get(a) : 999;
    const ob = orderMap.has(b) ? orderMap.get(b) : 999;
    if (oa !== ob) return oa - ob;
    return counter.get(b) - counter.get(a);
  });
  return keys.filter((k) => counter.get(k) > 0).map((k) => ({ value: k, count: counter.get(k) }));
}

/** 统计各维度选项数量；每个维度统计时忽略自身的筛选条件，「未细分」排在二级曲风选项最后。 */
export function computeFacets(items, spec) {
  const langC = new Map();
  const moodC = new Map();
  const genreC = new Map();
  const tagC = new Map();
  const subC = new Map();
  let langTotal = 0;
  let moodTotal = 0;
  let genreTotal = 0;
  let tagTotal = 0;
  let subTotal = 0;
  const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);

  for (const it of items) {
    if (matchesFilters(it, spec, { ignoreDim: "language" })) {
      inc(langC, it.language);
      langTotal += 1;
    }
    if (matchesFilters(it, spec, { ignoreDim: "mood" })) {
      inc(moodC, it.mood);
      moodTotal += 1;
    }
    if (matchesFilters(it, spec, { ignoreDim: "genre" })) {
      inc(genreC, it.genre);
      genreTotal += 1;
    }
    if (matchesFilters(it, spec, { ignoreDim: "subgenre" })) {
      subTotal += 1;
      for (const sg of it.subgenres && it.subgenres.length ? it.subgenres : [SUBGENRE_NONE]) inc(subC, sg);
    }
    if (matchesFilters(it, spec, { ignoreDim: "tag" })) {
      tagTotal += 1;
      for (const t of it.tags) inc(tagC, t);
    }
  }

  const subOptions = sortFacetItems(subC, []);
  // 稳定排序：把「未细分」挪到最后，其余相对顺序不变
  const subSorted = subOptions.filter((o) => o.value !== SUBGENRE_NONE).concat(subOptions.filter((o) => o.value === SUBGENRE_NONE));
  return {
    language: { total: langTotal, options: sortFacetItems(langC, LANG_ORDER) },
    mood: { total: moodTotal, options: sortFacetItems(moodC, MOOD_ORDER) },
    genre: { total: genreTotal, options: sortFacetItems(genreC, GENRE_ORDER) },
    subgenre: { total: subTotal, options: subSorted },
    tag: { total: tagTotal, options: sortFacetItems(tagC, TAG_ORDER) },
  };
}

// ---------- 排序与歌手打散 ----------

/** 可复现的 32 位随机数发生器（mulberry32）。seed 缺省时使用 Math.random。 */
function makeRng(seed) {
  if (seed === undefined || seed === null) return Math.random;
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 随机洗牌 + 贪心歌手打散（尽量避免同一歌手连续出现）。 */
export function smartShuffle(items, seed) {
  if (items.length <= 2) return items.slice();
  const rng = makeRng(seed);
  const pool = items.slice();
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const byArtist = new Map();
  for (const it of pool) {
    const key = String(it.primary_artist || it.artists || it.id).toLowerCase();
    if (!byArtist.has(key)) byArtist.set(key, []);
    byArtist.get(key).push(it);
  }
  const result = [];
  let last = null;
  while (byArtist.size) {
    let keys = [...byArtist.keys()].filter((k) => k !== last);
    if (!keys.length) keys = [...byArtist.keys()];
    const weights = keys.map((k) => byArtist.get(k).length);
    const total = weights.reduce((a, b) => a + b, 0);
    let r = rng() * total;
    let chosen = keys[keys.length - 1];
    for (let i = 0; i < keys.length; i += 1) {
      r -= weights[i];
      if (r < 0) {
        chosen = keys[i];
        break;
      }
    }
    const bucket = byArtist.get(chosen);
    result.push(bucket.pop());
    last = chosen;
    if (!bucket.length) byArtist.delete(chosen);
  }
  return result;
}

/** 排序：recent（歌单顺序）| dust（倒序）| pop | year_asc | year_desc | shuffle。 */
export function sortSongItems(items, sort = "recent", seed) {
  let out = items.slice();
  if (sort === "dust") out.sort((a, b) => b.order - a.order);
  else if (sort === "pop") out.sort((a, b) => b.pop - a.pop);
  else if (sort === "year_asc") out.sort((a, b) => (a.year_int ?? 9999) - (b.year_int ?? 9999));
  else if (sort === "year_desc") out.sort((a, b) => (b.year_int ?? 0) - (a.year_int ?? 0));
  else if (sort === "shuffle") out = smartShuffle(out, seed);
  else out.sort((a, b) => a.order - b.order);
  return out;
}
