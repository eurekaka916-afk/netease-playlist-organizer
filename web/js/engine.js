// 分类引擎：由 app/classifier/engine.py 的 PlaylistClassifier 移植而来（纯 ES Module，浏览器与 Node 通用）。
// 手机端不拉歌词：raw_lyric 恒为空字符串，歌词语种识别分支（detect_lyric_language）不移植，
// 但「无歌词文本时的字符与艺人兜底」以及官方百科语种分支与 Python 在 raw_lyric="" 时逐行等价。
import * as K from "./knowledge.generated.js";

const { RE, INLINE_RE } = K;

export const ENGINE_VERSION = K.ENGINE_VERSION;
export const TEMPLATES = K.TEMPLATES;
export const DEFAULT_BUCKETS = K.DEFAULT_BUCKETS;
export const VALID = Object.freeze({
  languages: K.VALID_LANGUAGES,
  moods: K.VALID_MOODS,
  genres: K.VALID_GENRES,
  sceneTags: K.VALID_SCENE_TAGS,
});

// ---------- Python 语义的小工具（保证与桌面版判定一致） ----------

/** Python 真值判定：null/0/""/空数组/空对象均为假。 */
export function pyTruthy(v) {
  if (v === null || v === undefined || v === false) return false;
  if (typeof v === "number") return v !== 0 && !Number.isNaN(v);
  if (typeof v === "string") return v !== "";
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

/** 对应 Python 的 str(v or "")。 */
export function pyStr(v) {
  return pyTruthy(v) ? String(v) : "";
}

/** 对应 Python 3 的 round()（银行家舍入，半数向偶数取整）。 */
export function pyRound(x) {
  const fl = Math.floor(x);
  const diff = x - fl;
  if (diff < 0.5) return fl;
  if (diff > 0.5) return fl + 1;
  return fl % 2 === 0 ? fl : fl + 1;
}

const lower = (s) => String(s).toLowerCase();
const intersects = (items, set) => items.some((x) => set.has(x));
const nowSec = () => Math.floor(Date.now() / 1000);
const HAN_RE = /[\u4e00-\u9fff]/u;
const HANGUL_RE = /[\uac00-\ud7af]/u;
const KANA_RE = /[\u3040-\u30ff]/u;
const LATIN_RE = /[A-Za-z]/u;

function artistsOf(song) {
  return (pyTruthy(song.artists) ? song.artists : []).map((a) => String(a));
}

function songTextBlob(song) {
  const name = pyStr(song.name);
  const album = pyStr(song.album);
  const alia = (song.alia || []).join(" ");
  const tns = (song.tns || []).join(" ");
  return `${name} ${album} ${alia} ${tns}`.trim();
}

// ---------- 官方音乐百科映射 ----------

/** 对应 _valid_wiki：空百科或无任何有效字段视为无百科。 */
export function validWiki(wiki) {
  if (!wiki || typeof wiki !== "object" || Array.isArray(wiki) || pyTruthy(wiki.empty)) return null;
  if (pyTruthy(wiki.genres) || pyTruthy(wiki.tags) || pyTruthy(wiki.language) || pyTruthy(wiki.bpm) || pyTruthy(wiki.ost)) {
    return wiki;
  }
  return null;
}

function cleanList(list) {
  return (pyTruthy(list) ? list : []).map((x) => String(x).trim()).filter((x) => x !== "");
}

export function mapWikiLanguage(wiki) {
  const w = validWiki(wiki);
  if (!w) return null;
  const raw = pyStr(w.language).trim();
  if (!raw) return null;
  const mapped = K.LANGUAGE_ALIASES[raw] ?? raw;
  if (K.VALID_LANGUAGES.includes(mapped)) return mapped;
  if (raw.includes("纯音乐") || raw.includes("器乐")) return "无歌词";
  if (raw.includes("国语") || raw.includes("华语") || raw.includes("普通话")) return "国语";
  if (raw.includes("粤语") || raw.includes("广东")) return "粤语";
  if (raw.includes("闽南") || raw.includes("台语")) return "闽南语";
  for (const lang of ["英语", "日语", "韩语", "法语", "西班牙语", "泰语"]) {
    if (raw.includes(lang)) return lang;
  }
  return "其他外语";
}

export function mapWikiGenre(wiki) {
  const w = validWiki(wiki);
  if (!w) return null;
  const genres = cleanList(w.genres);
  if (!genres.length) return null;
  const joinedLow = lower(genres.join(" "));
  for (const [keywords, target] of K.WIKI_GENRE_RULES) {
    if (keywords.some((kw) => joinedLow.includes(lower(kw)))) return target;
  }
  return null;
}

/** 提取官方二级曲风（如「流行-华语流行」取「华语流行」），最多 3 个，去重保序。 */
export function wikiSubgenres(wiki) {
  const w = validWiki(wiki);
  if (!w) return [];
  const out = [];
  for (const g of pyTruthy(w.genres) ? w.genres : []) {
    const text = String(g).trim();
    const pos = text.indexOf("-");
    if (pos < 0) continue;
    const sub = text.slice(pos + 1).trim();
    if (sub && !out.includes(sub)) out.push(sub);
  }
  return out.slice(0, 3);
}

const MOOD_PRIORITY = ["燃向动感", "暗黑氛围", "深情伤感", "轻快日常", "慵懒放松", "温暖抒情"];

export function mapWikiMood(wiki) {
  const w = validWiki(wiki);
  if (!w) return null;
  const rawTags = cleanList(w.tags);
  if (!rawTags.length) return null;
  const scores = new Map();
  const bump = (m, pts) => scores.set(m, (scores.get(m) || 0) + pts);
  for (const tag of rawTags) {
    if (K.WIKI_MOOD_SCORES.has(tag)) {
      const [m, pts] = K.WIKI_MOOD_SCORES.get(tag);
      bump(m, pts);
      continue;
    }
    let bestKw = "";
    let bestHit = null;
    for (const [kw, hit] of K.WIKI_MOOD_SCORES) {
      if (tag.includes(kw) && kw.length > bestKw.length) {
        bestKw = kw;
        bestHit = hit;
      }
    }
    if (bestHit) bump(bestHit[0], bestHit[1]);
  }
  if (!scores.size) return null;
  let best = null;
  let bestKey = null;
  for (const [m, score] of scores) {
    const idx = MOOD_PRIORITY.indexOf(m);
    const key = [score, idx >= 0 ? -idx : -99];
    if (bestKey === null || key[0] > bestKey[0] || (key[0] === bestKey[0] && key[1] > bestKey[1])) {
      best = m;
      bestKey = key;
    }
  }
  return best;
}

// ---------- 语种 / 曲风 / 情绪 / 场景标签 ----------

/** 精细语种识别（raw_lyric 为空时的路径）：返回 [语种, 说明]。 */
function detectFineLanguage(song, wiki) {
  const name = pyStr(song.name);
  const arts = artistsOf(song);
  const album = pyStr(song.album);
  const alia = (song.alia || []).join(" ");
  const blob = `${name} ${album} ${alia}`;
  const artsLower = arts.map(lower);
  const wikiLang = mapWikiLanguage(wiki);

  // 0. 无歌词 / 纯音乐
  if (wikiLang === "无歌词" || RE.INSTRUMENTAL_TITLE_RE.test(blob) || intersects(artsLower, K.INSTRUMENTAL_ARTISTS_LOWER)) {
    return ["无歌词", "纯音乐/无词"];
  }

  // 1. 泰语
  if (RE.THAI_RE.test(`${name} ${arts.join(" ")} ${album}`)) return ["泰语", "泰语字符"];

  // 2. 粤语（官方百科语种 / 港乐经典曲库 / 核心港乐歌手）
  const isExplicitMandarin = INLINE_RE.EXPLICIT_MANDARIN.test(name);
  const isHkArtist = arts.some((a) => K.HK_ARTISTS.has(a));
  if (!isExplicitMandarin) {
    if (wikiLang === "粤语") return ["粤语", "官方百科语种"];
    if (RE.CANTONESE_TITLE_RE.test(`${name} ${alia}`) && (isHkArtist || INLINE_RE.HK_HINT.test(blob))) {
      return ["粤语", "港乐经典粤语曲目"];
    }
    if (arts.some((a) => K.PURE_CANTONESE_ARTISTS.has(a)) && HAN_RE.test(name)) {
      return ["粤语", "核心港乐粤语歌手"];
    }
  }

  // 2.5 闽南语（官方百科标明闽南语时优先于普通汉字归类）
  if (wikiLang === "闽南语") return ["闽南语", "官方百科语种"];

  // 4.5 无歌词缓存时优先采用官方音乐百科语种
  if (wikiLang) return [wikiLang, "官方百科语种"];

  // 5.1 韩语（字符或 K-Pop 艺人，排除已知全英文单曲）
  const knownEnByKpop = INLINE_RE.KNOWN_EN_BY_KPOP.test(name);
  if (
    !knownEnByKpop &&
    (HANGUL_RE.test(`${name} ${arts.join(" ")} ${album}`) ||
      intersects(artsLower, K.KPOP_UPBEAT_LOWER) ||
      intersects(artsLower, K.KR_BALLAD_LOWER))
  ) {
    return ["韩语", "韩语曲目/艺人"];
  }

  // 5.2 日语
  if (KANA_RE.test(`${name} ${arts.join(" ")}`) || intersects(artsLower, K.JP_ARTISTS_LOWER)) {
    return ["日语", "日语曲目/艺人"];
  }

  // 5.3 闽南语 / 台语
  if (RE.MINNAN_TITLE_RE.test(`${name} ${alia}`)) return ["闽南语", "闽南语/台语特征"];

  // 5.4 华语国语
  const hasHanName = HAN_RE.test(name);
  const primaryArt = arts.length ? arts[0] : "";
  const hasHanPrimary = HAN_RE.test(primaryArt);
  const isZhEnArtist = intersects(artsLower, K.CHINESE_ENGLISH_NAME_LOWER);
  if (hasHanName || hasHanPrimary || isZhEnArtist) return ["国语", "华语国语"];

  // 5.5 法语 / 西班牙语 / 英语
  if (intersects(artsLower, K.FRENCH_ARTISTS_LOWER) || RE.FRENCH_TITLE_RE.test(name)) {
    if (!INLINE_RE.FRENCH_STOP.test(name)) return ["法语", "法语香颂/法语特征"];
  }
  if (intersects(artsLower, K.SPANISH_ARTISTS_LOWER) || RE.SPANISH_TITLE_RE.test(name)) {
    if (!INLINE_RE.SPANISH_STOP.test(name)) return ["西班牙语", "西班牙语/拉丁流行"];
  }
  if (LATIN_RE.test(name)) return ["英语", "欧美英语"];
  return ["其他外语", "小语种"];
}

/** 按歌手顺序匹配多维画像库，返回 [genre, default_mood, scene_tags] 或 null。 */
function lookupArtistProfile(artists) {
  for (const art of artists) {
    const key = lower(pyStr(art).trim());
    if (K.ARTIST_PROFILES.has(key)) return K.ARTIST_PROFILES.get(key);
  }
  return null;
}

function detectGenre(song, language, profile, wiki) {
  const arts = artistsOf(song);
  const blob = songTextBlob(song);
  const artsLower = arts.map(lower);

  // 1. 强特征单曲级版本覆盖
  if (language === "无歌词" || RE.INSTRUMENTAL_TITLE_RE.test(blob)) return "纯音乐与器乐";
  if (RE.EDM_TITLE_RE.test(blob)) return "电音与EDM";
  if (RE.RAP_TITLE_RE.test(blob)) return "说唱与Hip-Hop";
  if (RE.JAZZ_CHILL_TITLE_RE.test(blob)) return "爵士与轻电子";
  if (RE.GUFENG_TITLE_RE.test(blob)) return "古风与国风";

  // 2. 官方音乐百科单曲级曲风
  const wikiGenre = mapWikiGenre(wiki);
  if (wikiGenre) return wikiGenre;

  // 3. 歌手多维画像库
  if (profile) {
    const profGenre = profile[0];
    if (language === "韩语" && profGenre === "舞曲与K-Pop" && INLINE_RE.OST_WORD.test(blob)) return "流行";
    return profGenre;
  }

  // 4. 未知歌手的通用曲名/专辑/语种推断
  if (language === "韩语") {
    if (intersects(artsLower, K.KPOP_UPBEAT_LOWER) && !INLINE_RE.OST_WORD.test(blob)) return "舞曲与K-Pop";
    return "流行";
  }
  if (INLINE_RE.ROCK_WORD.test(blob)) return "摇滚与乐队";
  if (RE.ACOUSTIC_TITLE_RE.test(blob)) return "民谣与独立";
  if (INLINE_RE.RNB_WORD.test(blob)) return "R&B与灵魂";
  if (INLINE_RE.COUNTRY_WORD.test(blob)) return "乡村与蓝调";
  if (language === "法语" || language === "西班牙语") return "爵士与轻电子";
  if (INLINE_RE.DANCE_WORD.test(blob)) return "舞曲与K-Pop";
  return "流行";
}

function detectMood(song, language, genre, profile, wiki) {
  const name = pyStr(song.name);
  const blob = songTextBlob(song);
  const w = validWiki(wiki);
  const wikiMood = mapWikiMood(w);
  const wikiGenre = mapWikiGenre(w);
  const bpm = w && Number.isInteger(w.bpm) ? w.bpm : null;

  const isSadTitle = RE.SAD_TITLE_RE.test(name);
  const isUpbeatTitle = RE.UPBEAT_TITLE_RE.test(name);
  const isDarkTitle = RE.DARK_TITLE_RE.test(blob);
  const isEdmVersion = RE.EDM_TITLE_RE.test(blob);
  const isDriveTitle = RE.DRIVE_ENERGETIC_TITLE_RE.test(name) || isEdmVersion;
  const isChillVersion = RE.JAZZ_CHILL_TITLE_RE.test(blob) || RE.ACOUSTIC_TITLE_RE.test(blob);

  // 1. 强版本级覆盖
  if (isEdmVersion && !isSadTitle) return "燃向动感";
  if (isChillVersion && !isSadTitle) return "慵懒放松";

  // 2. 官方音乐百科单曲级情绪标签
  if (wikiMood) return wikiMood;

  // 3. 单曲级标题强情绪信号
  if (isDriveTitle && !isSadTitle) return "燃向动感";
  if (isDarkTitle && !isUpbeatTitle) return "暗黑氛围";
  if (isUpbeatTitle && !isSadTitle) return "轻快日常";
  if (isSadTitle) return "深情伤感";

  // 4. 歌手画像默认情绪（仅当官方百科未将本曲判为与歌手画像截然不同的曲风时沿用）
  if (profile && (!wikiGenre || wikiGenre === profile[0])) return profile[1];

  // 5. 按精细流派 + 官方 BPM 推断情绪
  if (genre === "电音与EDM" || genre === "说唱与Hip-Hop" || genre === "摇滚与乐队") {
    if (bpm && bpm <= 78) return genre === "说唱与Hip-Hop" ? "暗黑氛围" : "深情伤感";
    return "燃向动感";
  }
  if (genre === "舞曲与K-Pop" || language === "西班牙语") {
    if (bpm && bpm >= 126) return "燃向动感";
    return "轻快日常";
  }
  if (genre === "R&B与灵魂") return language === "英语" ? "暗黑氛围" : "慵懒放松";
  if (["纯音乐与器乐", "民谣与独立", "爵士与轻电子", "乡村与蓝调"].includes(genre)) return "慵懒放松";
  if (bpm && bpm >= 132) return "轻快日常";
  return "温暖抒情";
}

function detectTags(song, genre, mood, profile, wiki) {
  const blob = songTextBlob(song);
  const w = validWiki(wiki);
  const wikiGenre = mapWikiGenre(w);
  const wikiMood = mapWikiMood(w);
  const tags = [];
  const add = (t) => {
    if (t && !tags.includes(t)) tags.push(t);
  };

  // 1. 官方音乐百科场景 / 影视 / 二次元标签
  if (w) {
    for (const wt of pyTruthy(w.tags) ? w.tags : []) {
      const wtStr = String(wt).trim();
      if (!wtStr) continue;
      if (K.WIKI_SCENE_MAP.has(wtStr)) {
        add(K.WIKI_SCENE_MAP.get(wtStr));
      } else {
        for (const [kw, st] of K.WIKI_SCENE_MAP) {
          if (wtStr.includes(kw)) {
            add(st);
            break;
          }
        }
      }
    }
    const wikiGenresStr = (pyTruthy(w.genres) ? w.genres : []).map(String).join(" ");
    if (RE.WIKI_ACG_RE.test(wikiGenresStr)) add("二次元/游戏");
    for (const ostItem of pyTruthy(w.ost) ? w.ost : []) {
      const ostStr = String(ostItem).trim();
      if (!ostStr || ostStr.includes("综艺")) continue;
      if (RE.WIKI_OST_REAL_RE.test(ostStr)) add("影视OST");
      if (RE.WIKI_ACG_RE.test(ostStr)) add("二次元/游戏");
    }
    const bpm = w.bpm;
    if (Number.isInteger(bpm) && bpm >= 122 && (mood === "燃向动感" || mood === "轻快日常")) {
      add("运动健身");
      add("适合开车");
    }
  }

  // 2. 场景标签：歌手画像（与百科一致时沿用）+ 精细曲风/情绪交叉推导
  if (profile && !wikiMood && (!wikiGenre || wikiGenre === profile[0])) {
    for (const st of profile[2]) add(st);
  }
  if (mood === "暗黑氛围" || RE.DARK_TITLE_RE.test(blob)) add("深夜氛围");
  if (mood === "燃向动感" || genre === "电音与EDM" || genre === "摇滚与乐队") add("适合开车");
  if (genre === "电音与EDM" || genre === "舞曲与K-Pop" || (genre === "说唱与Hip-Hop" && mood === "燃向动感")) {
    add("运动健身");
  }
  if (mood === "慵懒放松" || genre === "纯音乐与器乐" || genre === "爵士与轻电子" || RE.ACOUSTIC_TITLE_RE.test(blob)) {
    add("工作学习");
  }

  // 3. 来源/版本/年代特征标签
  if (INLINE_RE.OST_BLOB.test(blob)) add("影视OST");
  const artsLower = new Set(artistsOf(song).map(lower));
  const hasWikiAcgOrOst = Boolean(w && (pyTruthy(w.genres) || pyTruthy(w.ost)));
  if (RE.ACG_GAME_TITLE_RE.test(blob) || (!hasWikiAcgOrOst && intersects([...artsLower], K.ACG_GAME_ARTISTS_LOWER))) {
    const onlyZhoushen = artsLower.size === 1 && artsLower.has("周深");
    if (!(onlyZhoushen && !RE.ACG_GAME_TITLE_RE.test(blob))) add("二次元/游戏");
  }
  if (song.originCoverType === 2 || INLINE_RE.COVER_LIVE.test(blob)) add("翻唱/Live");

  const pt = pyTruthy(song.publishTime) ? song.publishTime : 0;
  if (pt > 0) {
    // 与 Python datetime.fromtimestamp 一致，按本机时区取年份
    const year = new Date(pt).getFullYear();
    if (Number.isFinite(year)) {
      if (year < 2010) add("怀旧金曲");
      else if (year >= 2020) add("近年新歌");
    }
  }
  return tags;
}

// ---------- 大类路由 ----------

function matchBucketRules(bucket, song, language, genre, mood, tags) {
  const rules = bucket.rules;
  if (!pyTruthy(rules) || pyTruthy(rules.fallback)) return false;
  const langs = rules.languages || [];
  const moods = rules.moods || [];
  const genres = rules.genres || [];
  const rtags = rules.tags || [];
  const keywords = rules.keywords || [];

  // languages + genres 同时配置时取交集；languages + moods 同理；其余维度做或匹配
  if (langs.length && genres.length && !moods.length && !rtags.length && !keywords.length) {
    return langs.includes(language) && genres.includes(genre);
  }
  if (langs.length && moods.length && !genres.length && !rtags.length && !keywords.length) {
    return langs.includes(language) && moods.includes(mood);
  }

  let hit = false;
  if (langs.length && langs.includes(language)) hit = true;
  if (moods.length && moods.includes(mood)) hit = true;
  if (genres.length && genres.includes(genre)) hit = true;
  if (rtags.length && rtags.some((t) => tags.includes(t))) hit = true;
  if (keywords.length) {
    const hay = lower(`${songTextBlob(song)} ${artistsOf(song).join(" ")}`);
    if (keywords.some((kw) => String(kw).trim() && hay.includes(lower(String(kw).trim())))) hit = true;
  }
  return hit;
}

const LEGACY_IDS = ["mandarin_ballad", "folk_indie", "cantonese", "groove_band", "western_foreign"];

function bucketLabel(b) {
  return b.short_name || b.name;
}

function mapToBucket(buckets, validIds, song, language, genre, mood, tags) {
  const tagList = tags || [];
  const hasDeclarativeRules = buckets.some((b) => pyTruthy(b.rules));

  if (hasDeclarativeRules) {
    let fallback = null;
    for (const b of buckets) {
      const rules = b.rules || {};
      if (rules.fallback) {
        fallback = b;
        continue;
      }
      if (matchBucketRules(b, song, language, genre, mood, tagList)) return [b.id, bucketLabel(b)];
    }
    if (fallback) return [fallback.id, bucketLabel(fallback)];
    // 在默认五分法基础上新增自定义规则大类，未命中时沿用最后一个桶
    if (!LEGACY_IDS.some((id) => validIds.has(id)) && buckets.length) {
      const last = buckets[buckets.length - 1];
      return [last.id, bucketLabel(last)];
    }
  }

  // 向下兼容旧版未带 rules 的默认 5 桶 ID
  const pick = (preferred) => {
    if (validIds.has(preferred)) return preferred;
    return buckets.length ? buckets[buckets.length - 1].id : preferred;
  };
  if (language === "粤语") return [pick("cantonese"), "港乐粤语经典"];
  if (language === "韩语") {
    if (genre === "舞曲与K-Pop" || genre === "电音与EDM" || mood === "轻快日常" || mood === "燃向动感") {
      return [pick("groove_band"), "K-Pop 节奏/舞曲"];
    }
    return [pick("western_foreign"), "韩语抒情 / 韩剧 OST"];
  }
  const GROOVE = ["摇滚与乐队", "说唱与Hip-Hop", "R&B与灵魂", "电音与EDM", "舞曲与K-Pop"];
  if (["英语", "日语", "法语", "西班牙语", "泰语", "其他外语"].includes(language)) {
    if (GROOVE.includes(genre)) return [pick("groove_band"), `${language}${genre}`];
    return [pick("western_foreign"), `${language}${genre}`];
  }
  if (GROOVE.includes(genre)) return [pick("groove_band"), `华语${genre}`];
  if (["民谣与独立", "古风与国风", "纯音乐与器乐", "爵士与轻电子", "乡村与蓝调"].includes(genre)) {
    return [pick("folk_indie"), `华语${genre}`];
  }
  return [pick("mandarin_ballad"), `华语抒情 · ${mood}`];
}

function sanitizeEnum(value, validList, fallback, aliases) {
  let text = pyStr(value).trim();
  if (aliases && aliases[text] !== undefined) text = aliases[text];
  return validList.includes(text) ? text : fallback;
}

// ---------- 分类器 ----------

/**
 * 创建分类器。bucketsConfig 形如 {buckets: [...]}（config/buckets.json 或模板拼装结果）。
 * 返回对象除 classifySong 外，还暴露 mapToBucket / detectTags 供切模板与测试使用。
 */
export function createClassifier(bucketsConfig) {
  const buckets = (bucketsConfig && bucketsConfig.buckets) || [];
  const validIds = new Set(buckets.map((b) => b.id));

  function classifySong(song, wiki = null) {
    const w = validWiki(wiki);
    const [language, langNote] = detectFineLanguage(song, w);
    const profile = lookupArtistProfile(song.artists || []);
    const genre = detectGenre(song, language, profile, w);
    const mood = detectMood(song, language, genre, profile, w);
    const tags = detectTags(song, genre, mood, profile, w);
    const [bucketId] = mapToBucket(buckets, validIds, song, language, genre, mood, tags);

    const wikiGenre = mapWikiGenre(w);
    const wikiMood = mapWikiMood(w);
    const hasWikiSignal = Boolean(wikiGenre || wikiMood);

    let reason;
    if (hasWikiSignal) reason = `${language} · ${mood} · ${genre}（官方百科）`;
    else if (language === "粤语") reason = `${langNote} · ${mood}`;
    else reason = `${language} · ${mood} · ${genre}`;

    const name = pyStr(song.name);
    const blob = songTextBlob(song);
    const hasSongSignal =
      RE.DRIVE_ENERGETIC_TITLE_RE.test(name) ||
      RE.EDM_TITLE_RE.test(blob) ||
      RE.RAP_TITLE_RE.test(blob) ||
      RE.DARK_TITLE_RE.test(blob) ||
      RE.JAZZ_CHILL_TITLE_RE.test(blob) ||
      RE.ACOUSTIC_TITLE_RE.test(blob) ||
      RE.UPBEAT_TITLE_RE.test(name) ||
      RE.SAD_TITLE_RE.test(name) ||
      RE.GUFENG_TITLE_RE.test(blob);

    let confidence;
    if (hasWikiSignal || hasSongSignal) confidence = "high";
    else if (profile !== null) confidence = "medium";
    else if (genre === "流行" && mood === "温暖抒情") confidence = "low";
    else confidence = "medium";

    return {
      bucket_id: bucketId,
      language,
      mood,
      genre,
      subgenres: wikiSubgenres(w),
      tags,
      confidence,
      source: hasWikiSignal ? "wiki" : "rule",
      engine_version: ENGINE_VERSION,
      locked: false,
      reason,
      updated_at: nowSec(),
    };
  }

  return {
    classifySong,
    buckets,
    validBucketIds: validIds,
    mapToBucket: (song, language, genre, mood, tags) => mapToBucket(buckets, validIds, song, language, genre, mood, tags),
    detectTags: (song, genre, mood, profile, wiki) => detectTags(song, genre, mood, profile, validWiki(wiki)),
  };
}

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/**
 * 对应 classify_all（不含 LLM）：locked 条目只补缺失字段；已是最新引擎且枚举合法的条目跳过。
 * opts: { onlyUnclassified = true, targetIds = null }。不修改传入的 existing。
 */
export function classifyAll(songs, existing, wikiMap, bucketsConfig, opts = {}) {
  const { onlyUnclassified = true, targetIds = null } = opts;
  const clf = createClassifier(bucketsConfig);
  const wikis = wikiMap || {};
  const merged = { ...(existing || {}) };
  const targets = [];
  for (const s of songs) {
    const sid = String(s.id);
    if (targetIds !== null && targetIds !== undefined) {
      const set = targetIds instanceof Set ? targetIds : new Set(targetIds.map(String));
      if (!set.has(sid)) continue;
    }
    const prev = merged[sid];
    if (prev && prev.locked) {
      if (!prev.language || !prev.mood) {
        const auto = clf.classifySong(s, wikis[sid] ?? null);
        const patched = { ...prev };
        for (const k of ["language", "mood", "genre", "tags"]) {
          if (!has(patched, k)) patched[k] = auto[k];
        }
        merged[sid] = patched;
      }
      continue;
    }
    if (
      onlyUnclassified &&
      prev &&
      (has(prev, "engine_version") ? prev.engine_version : 1) >= ENGINE_VERSION &&
      clf.validBucketIds.has(prev.bucket_id) &&
      K.VALID_LANGUAGES.includes(prev.language) &&
      K.VALID_MOODS.includes(prev.mood) &&
      K.VALID_GENRES.includes(prev.genre)
    ) {
      continue;
    }
    targets.push(s);
  }
  for (const s of targets) {
    const sid = String(s.id);
    merged[sid] = clf.classifySong(s, wikis[sid] ?? null);
  }
  return merged;
}

/**
 * 切换模板或增删桶后，复用已有四维标签极速重新分桶（对应 remap_existing_to_current_buckets）。
 * 保护逻辑：locked、source 为 agent / unlocked / manual_draft / llm: 开头的条目，
 * 只要原桶仍存在于当前方案，bucket_id 与 source 保持不变。
 */
export function remapToBuckets(songs, existing, wikiMap, bucketsConfig) {
  const clf = createClassifier(bucketsConfig);
  const wikis = wikiMap || {};
  const remapped = { ...(existing || {}) };
  const total = songs.length;
  const dustStart = total >= 20 ? Math.trunc(total * 0.65) : total;
  songs.forEach((s, idx) => {
    const sid = String(s.id);
    const prev = remapped[sid];
    const wiki = wikis[sid] ?? null;
    const prevVersion = prev && has(prev, "engine_version") ? prev.engine_version : 1;
    if (!pyTruthy(prev) || (!prev.locked && prevVersion < ENGINE_VERSION)) {
      const fresh = clf.classifySong(s, wiki);
      if (idx >= dustStart && !fresh.tags.includes("沉底老歌")) {
        fresh.tags.push("沉底老歌");
        fresh.bucket_id = clf.mapToBucket(s, fresh.language, fresh.genre, fresh.mood, fresh.tags)[0];
      }
      remapped[sid] = fresh;
      return;
    }
    // 规范化历史版本旧情绪/旧曲风名称，避免老数据与新模板失配
    const lang = sanitizeEnum(prev.language, K.VALID_LANGUAGES, "国语", K.LANGUAGE_ALIASES);
    const mood = sanitizeEnum(prev.mood, K.VALID_MOODS, "温暖抒情", K.MOOD_ALIASES);
    const genre = sanitizeEnum(prev.genre, K.VALID_GENRES, "流行", K.GENRE_ALIASES);
    const profile = lookupArtistProfile(s.artists || []);
    const tags = detectTags(s, genre, mood, profile, validWiki(wiki)).slice();
    if (idx >= dustStart && !tags.includes("沉底老歌")) tags.push("沉底老歌");

    const prevSrc = String(pyStr(prev.source));
    const keepExistingBucket =
      clf.validBucketIds.has(prev.bucket_id) &&
      (pyTruthy(prev.locked) || ["unlocked", "manual_draft", "agent"].includes(prevSrc) || prevSrc.startsWith("llm:"));
    if (keepExistingBucket) {
      remapped[sid] = { ...prev, language: lang, mood, genre, tags };
      return;
    }

    const newBid = clf.mapToBucket(s, lang, genre, mood, tags)[0];
    const updated = { ...prev, language: lang, mood, genre, tags, bucket_id: newBid };
    updated.reason = `${lang} · ${mood} · ${genre}`;
    updated.updated_at = nowSec();
    if (prev.locked && !clf.validBucketIds.has(prev.bucket_id)) updated.locked = false;
    remapped[sid] = updated;
  });
  return remapped;
}

/**
 * 根据当前曲库画像推荐分类模板（对应 server.py _recommend_template）。
 * 入参为 buildEnrichedSongs 的条目；少于 5 首时无推荐，返回 null。
 */
export function recommendTemplate(enrichedItems) {
  const items = enrichedItems || [];
  const n = items.length;
  if (n < 5) return null;
  const langCnt = new Map();
  const genreCnt = new Map();
  let acgCnt = 0;
  const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (const it of items) {
    const lang = it.language || "国语";
    const rawGenre = it.genre || "流行";
    const genre = K.GENRE_ALIASES[rawGenre] ?? rawGenre;
    const tags = it.tags || [];
    inc(langCnt, lang);
    inc(genreCnt, genre);
    if (tags.includes("二次元/游戏") || lang === "日语" || lang === "无歌词") acgCnt += 1;
  }
  const cnt = (m, k) => m.get(k) || 0;
  const enRatio = cnt(langCnt, "英语") / n;
  const foreignRatio = ["英语", "日语", "韩语", "法语", "西班牙语", "泰语", "其他外语"].reduce((a, x) => a + cnt(langCnt, x), 0) / n;
  const acgRatio = acgCnt / n;
  const rhythmRatio = ["说唱与Hip-Hop", "电音与EDM", "R&B与灵魂", "摇滚与乐队"].reduce((a, g) => a + cnt(genreCnt, g), 0) / n;

  if (acgRatio >= 0.25) {
    return { id: "acg_gaming", reason: `检测到二次元/日音/纯音乐占比约 ${pyRound(acgRatio * 100)}%，推荐切换「二次元与游戏原声版」` };
  }
  if (enRatio >= 0.4 || (foreignRatio >= 0.48 && rhythmRatio >= 0.22)) {
    return {
      id: "mood_genre_8",
      reason: `检测到欧美与多流派曲目占比约 ${pyRound(Math.max(enRatio, foreignRatio) * 100)}%，推荐切换「氛围与流派 8 分法」避免全挤在欧美大类里`,
    };
  }
  if (rhythmRatio >= 0.35) {
    return {
      id: "western_focus",
      reason: `检测到说唱/电音/R&B/摇滚占比约 ${pyRound(rhythmRatio * 100)}%，推荐切换「欧美与节奏细分版」或「氛围与流派 8 分法」`,
    };
  }
  return {
    id: "balanced_zh",
    reason: "当前曲库以华语及综合曲风为主，「华语均衡 5 分法」较贴合，也可切到「氛围与流派 8 分法」按场景细拆",
  };
}
