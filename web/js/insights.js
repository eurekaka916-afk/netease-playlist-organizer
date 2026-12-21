// 手机端纯本地计算引擎：听歌画像（Analytics）、歌单体检（Health）与沉底考古（Archaeology）。
// 计算口径与桌面版 app/server.py 完全对齐。

const DUP_CLEAN_RE = /[\(（\[【][^\)）\]】]*(?:live|现场|演唱会|翻自|cover|remix|dj|acoustic|demo|伴奏|纯音乐|版|ver\.?|feat\.?|ft\.?|remaster|原声|主题曲|插曲|片尾曲)[^\)）\]】]*[\)）\]】]/gi;
const DUP_PUNCT_RE = /[\s\-_·.,，。!?！？'"`~()（）\[\]【】:：/]+/g;

export const DECADE_SPECS = [
  { label: "1970s及以前", short: "70年代前", min: null, max: 1979 },
  { label: "1980s", short: "80年代", min: 1980, max: 1989 },
  { label: "1990s", short: "90年代", min: 1990, max: 1999 },
  { label: "2000s", short: "00年代", min: 2000, max: 2009 },
  { label: "2010s", short: "10年代", min: 2010, max: 2019 },
  { label: "2020s", short: "20年代", min: 2020, max: null },
];

export function decadeLabel(yearInt) {
  if (!yearInt || yearInt <= 0) return null;
  if (yearInt < 1980) return "1970s及以前";
  if (yearInt < 1990) return "1980s";
  if (yearInt < 2000) return "1990s";
  if (yearInt < 2010) return "2000s";
  if (yearInt < 2020) return "2010s";
  return "2020s";
}

export function normalizeTitleForDup(name) {
  return String(name || "")
    .replace(DUP_CLEAN_RE, "")
    .replace(DUP_PUNCT_RE, "")
    .trim()
    .toLowerCase();
}

function round1(num) {
  return Math.round(num * 10) / 10;
}

function countBy(list, keyFn) {
  const map = new Map();
  for (const x of list) {
    const k = keyFn(x);
    if (k === null || k === undefined || k === "") continue;
    map.set(k, (map.get(k) || 0) + 1);
  }
  return map;
}

function mostCommon(map, limit = Infinity) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

/**
 * 生成听歌画像报告（KPI、年代分布、曲风与二级曲风榜、语种×情绪热力矩阵、5阶段口味时间轴、本命歌手 Top 20）。
 */
export function computeAnalyticsReport(items, { buckets = [], moodOrder = [] } = {}) {
  const list = items || [];
  const total = list.length;
  if (!total) return { has_data: false };

  const moods = moodOrder.length
    ? moodOrder
    : ["温暖抒情", "深情伤感", "轻快日常", "燃向动感", "慵懒放松", "暗黑氛围"];

  const years = list.map((it) => it.year_int).filter((y) => Number.isFinite(y) && y > 0);
  const minYear = years.length ? Math.min(...years) : null;
  const maxYear = years.length ? Math.max(...years) : null;

  const decadeMap = countBy(list, (it) => decadeLabel(it.year_int));
  const decades = DECADE_SPECS.map((d) => {
    const count = decadeMap.get(d.label) || 0;
    return { ...d, count, percent: round1((count / total) * 100) };
  });
  const peakDecadeObj = decades.reduce((best, cur) => (cur.count > best.count ? cur : best), decades[0]);

  const langMap = countBy(list, (it) => it.language);
  const genreMap = countBy(list, (it) => it.genre);
  const bucketMap = countBy(list, (it) => it.bucket_id);

  // 二级细分风格 Top 12
  const subMap = new Map();
  for (const it of list) {
    for (const sg of it.subgenres || []) {
      if (sg && sg !== "未细分") subMap.set(sg, (subMap.get(sg) || 0) + 1);
    }
  }
  const subgenres = mostCommon(subMap, 12).map(([label, count]) => ({
    label,
    count,
    percent: round1((count / total) * 100),
  }));

  // 语种 × 情绪热力矩阵（Top 6 语种）
  const topLangs = mostCommon(langMap, 6).map(([k]) => k);
  const matrixCells = {};
  for (const l of topLangs) {
    matrixCells[l] = {};
    for (const m of moods) matrixCells[l][m] = 0;
  }
  let maxCell = 0;
  for (const it of list) {
    const row = matrixCells[it.language];
    if (row && Object.prototype.hasOwnProperty.call(row, it.mood)) {
      row[it.mood] += 1;
      if (row[it.mood] > maxCell) maxCell = row[it.mood];
    }
  }
  const langMoodMatrix = {
    languages: topLangs,
    moods,
    max_count: maxCell,
    rows: topLangs.map((lang) => ({
      language: lang,
      total: langMap.get(lang) || 0,
      cells: moods.map((m) => ({ mood: m, count: matrixCells[lang][m] })),
    })),
  };

  // 常听歌手 Top 20
  const artistGroups = new Map();
  for (const it of list) {
    const art = it.primary_artist || "未知歌手";
    if (!artistGroups.has(art)) artistGroups.set(art, []);
    artistGroups.get(art).push(it);
  }
  const sortedArtists = [...artistGroups.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 20);
  const top10Sum = sortedArtists.slice(0, 10).reduce((s, [, grp]) => s + grp.length, 0);
  const topArtists = sortedArtists.map(([name, grp]) => ({
    name,
    count: grp.length,
    percent: round1((grp.length / total) * 100),
    main_language: mostCommon(countBy(grp, (x) => x.language), 1)[0]?.[0] || "",
    main_mood: mostCommon(countBy(grp, (x) => x.mood), 1)[0]?.[0] || "",
  }));

  // 5 阶段收藏口味变迁（按 order 倒序：最早收藏 → 最新收藏）
  const chrono = [...list].sort((a, b) => b.order - a.order);
  const stageNames = ["早期初心", "探索阶段", "过渡时期", "近期高频", "最新心动"];
  const nStages = total >= 15 ? 5 : 1;
  const chunkSize = Math.max(1, Math.floor(total / nStages));
  const tasteTimeline = [];
  for (let i = 0; i < nStages; i += 1) {
    const start = i * chunkSize;
    const end = i === nStages - 1 ? total : (i + 1) * chunkSize;
    const seg = chrono.slice(start, end);
    if (!seg.length) continue;
    const segLen = seg.length;
    const segLangs = countBy(seg, (x) => x.language);
    tasteTimeline.push({
      stage: nStages === 5 ? stageNames[i] : "全部收藏",
      range_label: `第 ${seg[seg.length - 1].order}–${seg[0].order} 首`,
      count: segLen,
      top_language: mostCommon(segLangs, 1)[0]?.[0] || "",
      top_mood: mostCommon(countBy(seg, (x) => x.mood), 1)[0]?.[0] || "",
      signature_artist: mostCommon(countBy(seg, (x) => x.primary_artist), 1)[0]?.[0] || "",
      language_mix: mostCommon(segLangs, 3).map(([label, count]) => ({
        label,
        count,
        percent: round1((count / segLen) * 100),
      })),
    });
  }

  const ostCount = list.filter((it) => (it.tags || []).includes("影视OST")).length;
  const greyCount = list.filter((it) => it.playable === "unavailable").length;
  const vipCount = list.filter((it) => it.playable === "vip").length;
  const dustyCount = list.filter((it) => it.is_dusty).length;

  return {
    has_data: true,
    kpis: {
      total_songs: total,
      min_year: minYear,
      max_year: maxYear,
      year_span: minYear && maxYear ? maxYear - minYear : 0,
      peak_decade: peakDecadeObj && peakDecadeObj.count > 0 ? peakDecadeObj.label : "-",
      unique_artists: artistGroups.size,
      top10_artist_share: round1((top10Sum / total) * 100),
      ost_count: ostCount,
      ost_percent: round1((ostCount / total) * 100),
      grey_count: greyCount,
      vip_count: vipCount,
      dusty_count: dustyCount,
    },
    decades,
    genres: mostCommon(genreMap).map(([label, count]) => ({ label, count, percent: round1((count / total) * 100) })),
    subgenres,
    languages: mostCommon(langMap).map(([label, count]) => ({ label, count, percent: round1((count / total) * 100) })),
    lang_mood_matrix: langMoodMatrix,
    top_artists: topArtists,
    taste_timeline: tasteTimeline,
    buckets: buckets.map((b) => {
      const count = bucketMap.get(b.id) || 0;
      return { id: b.id, name: b.short_name || b.name, count, percent: round1((count / total) * 100) };
    }),
  };
}

/**
 * 生成歌单体检报告：变灰无版权、VIP 曲目、同曲多版本重复、多歌单合并去重。
 */
export function computeHealthReport(items, ws = {}) {
  const list = items || [];
  const greySongs = list.filter((it) => it.playable === "unavailable");
  const vipSongs = list.filter((it) => it.playable === "vip");
  const multiPlaylistSongs = list.filter((it) => (it.from_playlists || []).length > 1);
  const hasPlayableData = list.some((it) => it.has_playable_field);

  const dupBuckets = new Map();
  for (const it of list) {
    const normTitle = normalizeTitleForDup(it.name);
    const normArt = String(it.primary_artist || "").replace(DUP_PUNCT_RE, "").toLowerCase();
    if (!normTitle || !normArt) continue;
    const key = `${normTitle}__${normArt}`;
    if (!dupBuckets.has(key)) dupBuckets.set(key, []);
    dupBuckets.get(key).push(it);
  }

  const duplicateGroups = [];
  let dupExtraCount = 0;
  for (const [key, group] of dupBuckets.entries()) {
    if (group.length >= 2) {
      dupExtraCount += group.length - 1;
      duplicateGroups.push({
        key,
        title: group[0].name,
        artist: group[0].primary_artist,
        count: group.length,
        songs: group,
      });
    }
  }
  duplicateGroups.sort((a, b) => b.count - a.count);

  const dedupRemoved =
    Number(ws.dedupRemovedCount || 0) ||
    multiPlaylistSongs.reduce((sum, it) => sum + Math.max(0, (it.from_playlists || []).length - 1), 0);

  return {
    total_songs: list.length,
    has_playable_data: hasPlayableData,
    grey_count: greySongs.length,
    vip_count: vipSongs.length,
    dup_group_count: duplicateGroups.length,
    dup_extra_count: dupExtraCount,
    dedup_removed_count: dedupRemoved,
    multi_playlist_count: multiPlaylistSongs.length,
    grey_songs: greySongs,
    vip_songs: vipSongs,
    duplicate_groups: duplicateGroups,
    multi_playlist_songs: multiPlaylistSongs,
  };
}

/**
 * 沉底考古盲盒抽取：从最早收藏的后 dustPercent% 曲目中随机抽取 count 首。
 */
export function drawArchaeology(
  items,
  { dustPercent = 50, count = 30, excludeGrey = true, excludeRecent = true, artistSpread = true } = {},
  drawnMap = {},
  smartShuffleFn = null,
) {
  const list = items || [];
  if (!list.length) return { pool_total: 0, fresh_remaining: 0, used_fallback: false, items: [] };

  const pct = Math.max(10, Math.min(80, Number(dustPercent) || 50));
  const startIdx = Math.trunc(list.length * (1 - pct / 100));
  let pool = list.slice(startIdx);
  if (excludeGrey) pool = pool.filter((it) => it.playable !== "unavailable");
  if (!pool.length) return { pool_total: 0, fresh_remaining: 0, used_fallback: false, items: [] };

  const seen = drawnMap || {};
  const freshPoolAll = pool.filter((it) => !seen[String(it.id)]);
  let candidate = excludeRecent ? freshPoolAll : pool;
  let usedFallback = false;
  const targetCount = Math.max(1, Math.min(Number(count) || 30, pool.length));
  if (candidate.length < targetCount) {
    candidate = pool;
    usedFallback = excludeRecent && freshPoolAll.length < targetCount;
  }

  let shuffled;
  if (artistSpread && typeof smartShuffleFn === "function") {
    shuffled = smartShuffleFn(candidate);
  } else {
    shuffled = [...candidate];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
  }

  return {
    pool_total: pool.length,
    fresh_remaining: freshPoolAll.length,
    used_fallback: usedFallback,
    items: shuffled.slice(0, targetCount),
  };
}
