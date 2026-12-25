/* 网易云歌单整理助手前端逻辑（兼容上游 v2.0.0 全能力 + V2 升级功能） */
const DIM_META = {
  language: {
    title: '筛选语种（支持多选与排除）',
    hint: '点选标签表示「包含」，点右侧「排」表示「排除」。',
    incKey: 'languages',
    excKey: 'exclude_languages',
  },
  mood: {
    title: '筛选情绪氛围（支持多选与排除）',
    hint: '6 档精细情绪：暗黑氛围、燃向动感、轻快日常、慵懒放松、深情伤感、温暖抒情。',
    incKey: 'moods',
    excKey: 'exclude_moods',
  },
  genre: {
    title: '筛选曲风（支持多选与排除）',
    hint: '11 种主流与细分曲风，可自由多选组合或排除特定流派。',
    incKey: 'genres',
    excKey: 'exclude_genres',
  },
  tag: {
    title: '筛选场景与体检标签',
    hint: '快速筛出深夜氛围、适合开车、工作学习、二次元/游戏、沉底老歌或变灰曲目。',
    incKey: 'tags',
    excKey: 'exclude_tags',
  },
  subgenre: {
    title: '筛选细分曲风（支持多选与排除）',
    hint: '网易云官方二级曲风，如华语流行、中文说唱、日系摇滚。需先补全官方百科。',
    incKey: 'subgenres',
    excKey: 'exclude_subgenres',
  },
};

const MOOD_CLASS = {
  '暗黑氛围': 'mood-dark',
  '燃向动感': 'mood-energy',
  '轻快日常': 'mood-sunny',
  '深情伤感': 'mood-sad',
  '慵懒放松': 'mood-chill',
  '温暖抒情': 'mood-warm',
};

const SOFT_PALETTE = ['#ec4141', '#e68a3e', '#2ea873', '#3b82f6', '#8b6ce8', '#d96b94', '#1f9fa8', '#788396'];

const PLAT_ORDER = ['netease', 'qq', 'kugou'];
const PLAT_META = {
  netease: {
    name: '网易云音乐',
    short: '网易云',
    pill: '云',
    compact: '云',
    cls: 'ne',
    site: 'https://music.163.com',
    qrAppHint: '打开手机网易云音乐 App 扫一扫',
    cookieLabel: '粘贴 MUSIC_U 值或完整 Cookie（仅存本地，不上传）',
    cookiePlaceholder: '直接粘贴 music.163.com 下的 MUSIC_U 值或整段 Cookie',
  },
  qq: {
    name: 'QQ 音乐',
    short: 'Q音',
    pill: 'Q音',
    compact: 'Q',
    cls: 'qq',
    site: 'https://y.qq.com',
    qrAppHint: '打开手机 QQ 扫一扫授权登录 QQ 音乐',
    wxAppHint: '打开手机微信扫一扫授权登录 QQ 音乐',
    cookieLabel: '粘贴 QQ 音乐网页版 Cookie（需含 uin/wxuin 与 qm_keyst/qqmusic_key）',
    cookiePlaceholder: '在浏览器登录 y.qq.com 后粘贴完整 Cookie 字符串',
  },
  kugou: {
    name: '酷狗音乐',
    short: '酷狗',
    pill: '酷狗',
    compact: '酷',
    cls: 'kg',
    site: 'https://www.kugou.com',
    qrAppHint: '打开手机酷狗音乐 App 扫一扫',
    cookieLabel: '粘贴酷狗凭证（userid=...; token=... 或完整 Cookie）',
    cookiePlaceholder: '粘贴 userid=xxx; token=yyy 或 www.kugou.com 下的 Cookie',
  },
};

const state = {
  view: 'library',
  overview: null,
  facets: null,
  filters: createEmptyFilters(),
  page: 1,
  totalPages: 1,
  totalMatched: 0,
  currentItems: [],
  selectedIds: new Set(),
  activeFacetDim: null,
  editingSong: null,
  drawerSong: null,
  drawerOutchainUrl: '',
  editorBuckets: [],
  accountPlaylists: [],
  accountPlaylistsByPlatform: { netease: [], qq: [], kugou: [] },
  selectedMergePlaylists: new Map(),
  mergeTab: 'account',
  mergePlatform: 'netease',
  loginPlatform: 'netease',
  loginTab: 'qr',
  qqQrType: 'qq',
  settingsTab: 'buckets',
  agentMode: 'local',
  syncPlatform: 'netease',
  syncMode: 'copy',
  syncSort: 'recent',
  syncPrivacy: true,
  syncPlan: [],
  syncNameDrafts: {},
  healthData: null,
  healthTab: 'grey',
  analyticsData: null,
  archItems: [],
  archTargetPlatform: 'netease',
  smartList: [],
  qrTimer: null,
  qrSeq: 0,
  qrPollingActive: false,
  returnToMergeAfterLogin: false,
  syncTimer: null,
  wikiTimer: null,
};

let searchTimer = null;

function createEmptyFilters() {
  return {
    bucket: 'all',
    languages: [],
    exclude_languages: [],
    moods: [],
    exclude_moods: [],
    genres: [],
    exclude_genres: [],
    subgenres: [],
    exclude_subgenres: [],
    tags: [],
    exclude_tags: [],
    year_min: null,
    year_max: null,
    playable: 'all',
    artist: '',
    source_playlist: '',
    source_platform: 'all',
  };
}

function getPlatformAccounts() {
  const ov = state.overview || {};
  if (ov.accounts && typeof ov.accounts === 'object') {
    return ov.accounts;
  }
  return {
    netease: ov.account || { logged_in: false },
    qq: { logged_in: false },
    kugou: { logged_in: false },
  };
}

function isPlatformLoggedIn(plat) {
  const accs = getPlatformAccounts();
  return !!(accs[plat] && accs[plat].logged_in);
}

function getPreferredLoggedInPlatform(preferred = 'netease') {
  if (preferred && isPlatformLoggedIn(preferred)) return preferred;
  for (const p of PLAT_ORDER) {
    if (isPlatformLoggedIn(p)) return p;
  }
  return preferred || 'netease';
}

function coerceSongIdForApi(rawId) {
  const s = String(rawId ?? '').trim();
  return /^\d+$/.test(s) ? Number(s) : s;
}

function findSongInClientState(songId) {
  const target = String(songId ?? '');
  return state.currentItems.find((x) => String(x.id) === target)
    || state.archItems.find((x) => String(x.id) === target)
    || (state.healthData && (state.healthData.grey_songs || []).find((x) => String(x.id) === target))
    || (state.healthData && (state.healthData.vip_songs || []).find((x) => String(x.id) === target))
    || null;
}

function renderPlatformBadge(song) {
  const rawPlats = Array.isArray(song?.platforms) && song.platforms.length
    ? song.platforms
    : [song?.platform || 'netease'];
  const uniq = [...new Set(rawPlats.filter((p) => PLAT_META[p]))];
  if (!uniq.length) return '';
  if (uniq.length === 1) {
    const m = PLAT_META[uniq[0]];
    return `<span class="badge-plat badge-plat-${m.cls}" title="来源平台：${escapeHtml(m.name)}">${escapeHtml(m.pill)}</span>`;
  }
  const shortCombo = uniq.map((p) => PLAT_META[p].compact).join('+');
  const fullNames = uniq.map((p) => PLAT_META[p].name).join(' + ');
  return `<span class="badge-plat badge-plat-multi" title="跨平台合并曲目：${escapeHtml(fullNames)}">${escapeHtml(shortCombo)}</span>`;
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function escapeJs(str) {
  return String(str ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, ' ');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove('show'), 2800);
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('show');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('show');
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `请求失败 (${res.status})`);
  return data;
}

/* ---------- 视图切换 ---------- */
function switchView(viewName) {
  state.view = viewName;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewName}`);
  });

  if (viewName === 'analytics') loadAnalytics();
  else if (viewName === 'health') loadHealth();
  else if (viewName === 'smart') loadSmartAndLocal();
}

/* ---------- 概览与左侧歌单栏 ---------- */
async function loadOverview() {
  const data = await api('/api/overview');
  state.overview = data;

  const hasPl = !!data.has_playlist;
  document.getElementById('onboardingCard').style.display = hasPl ? 'none' : 'block';
  document.getElementById('appBody').style.display = hasPl ? 'block' : 'none';

  // 多平台账号徽章区域
  const accArea = document.getElementById('accountArea');
  const accounts = getPlatformAccounts();
  const connectedPlats = PLAT_ORDER.filter((p) => accounts[p] && accounts[p].logged_in);
  if (connectedPlats.length > 0) {
    const chipsHtml = connectedPlats.map((p) => {
      const m = PLAT_META[p];
      const nick = accounts[p].nickname || '已登录';
      return `<button class="plat-acc-chip is-${m.cls}" onclick="openQrModal('${p}')" title="管理 ${escapeHtml(m.name)} 账号">
        <span class="plat-tag">${escapeHtml(m.short)}:</span>
        <span class="acc-nick">${escapeHtml(nick)}</span>
      </button>`;
    }).join('');
    const addMoreBtn = connectedPlats.length < PLAT_ORDER.length
      ? `<button class="btn btn-xs" onclick="openQrModal()" title="连接更多音乐平台">+ 平台</button>`
      : '';
    accArea.innerHTML = `<div class="account-badges-wrap">${chipsHtml}${addMoreBtn}</div>`;
  } else {
    accArea.innerHTML = `<button class="btn btn-sm" onclick="openQrModal('netease')">连接音乐账号</button>`;
  }

  // 自动将页面目标平台下拉对齐到已登录平台
  const prefPlat = getPreferredLoggedInPlatform(state.syncPlatform);
  state.syncPlatform = prefPlat;
  ['greyTargetPlatform', 'ownedPlatformSelect', 'customTargetPlatform', 'smartTargetPlatform'].forEach((selId) => {
    const el = document.getElementById(selId);
    if (el && !isPlatformLoggedIn(el.value) && isPlatformLoggedIn(prefPlat)) {
      el.value = prefPlat;
    }
  });

  // 体检角标
  const h = data.health || {};
  const healthBadge = document.getElementById('navHealthBadge');
  if (h.unavailable_count > 0) {
    healthBadge.textContent = String(h.unavailable_count);
    healthBadge.style.display = 'inline-block';
  } else {
    healthBadge.style.display = 'none';
  }

  if (!hasPl) return;

  const sp = data.source_playlist || {};
  document.getElementById('sourceTitle').textContent = sp.name || '未命名歌单';
  document.getElementById('sourceModeBadge').textContent =
    sp.source_playlists && sp.source_playlists.length > 1
      ? `合并 ${sp.source_playlists.length} 个`
      : '单歌单';

  const metaParts = [`${sp.track_count || 0} 首`];
  if (data.manual_locked_count > 0) metaParts.push(`已锁 ${data.manual_locked_count} 首`);
  if (h.dedup_removed > 0) metaParts.push(`去重 ${h.dedup_removed} 首`);
  if (h.unavailable_count > 0) metaParts.push(`变灰 ${h.unavailable_count} 首`);
  document.getElementById('sourceMeta').textContent = metaParts.join(' · ');

  // 模板快速胶囊
  const rec = data.recommended_template || {};
  document.getElementById('tplQuickBar').innerHTML = (data.templates || []).map((t) => {
    const isAct = data.template_id === t.id;
    const isRec = rec.template_id === t.id && !isAct;
    return `<button class="tpl-chip ${isAct ? 'active' : ''} ${isRec ? 'recommended' : ''}"
      title="${escapeHtml(t.summary)}"
      onclick="applyTemplate('${escapeJs(t.id)}', '${escapeJs(t.name)}')">${escapeHtml(t.name)}</button>`;
  }).join('');

  // 智能模板推荐条（仅当推荐不同于当前模板时轻量提示）
  const recBanner = document.getElementById('recBanner');
  if (rec.template_id && rec.reason && rec.template_id !== data.template_id) {
    const recObj = (data.templates || []).find((t) => t.id === rec.template_id);
    const recName = recObj ? recObj.name : rec.template_id;
    recBanner.className = 'rec-strip show';
    recBanner.innerHTML = `
      <span>${escapeHtml(rec.reason)}</span>
      <button class="btn btn-xs btn-brand" onclick="applyTemplate('${escapeJs(rec.template_id)}', '${escapeJs(recName)}')">切换到「${escapeHtml(recName)}」</button>`;
  } else {
    recBanner.className = 'rec-strip';
    recBanner.innerHTML = '';
  }

  // 待精分进度与角标
  const prog = data.agent_progress || {};
  const unrefCnt = prog.unrefined_count ?? (data.low_confidence_count || 0);
  const lowPill = document.getElementById('lowConfPill');
  if (unrefCnt > 0) {
    lowPill.textContent = String(unrefCnt);
    lowPill.style.display = 'inline-block';
  } else {
    lowPill.style.display = 'none';
  }
  updateAgentRefinePanel();
  updateWikiPanel(data.wiki_progress);
  if (data.wiki_progress && data.wiki_progress.running && !state.wikiTimer) {
    startWikiPolling();
  }
  document.getElementById('unlockAllBtn').style.display = data.manual_locked_count > 0 ? 'inline-flex' : 'none';

  // 批量操作下拉
  populateBatchSelects();
  renderBucketRail();
}

function renderBucketRail() {
  const data = state.overview;
  if (!data) return;
  const buckets = data.buckets || [];
  const totalTracks = (data.source_playlist && data.source_playlist.track_count) || 0;
  document.getElementById('schemeLabel').textContent = data.scheme_name || '分类歌单';
  document.getElementById('bucketCountBadge').textContent = `${buckets.length} 类`;

  document.getElementById('distBar').innerHTML = buckets.map((b) => `
    <div class="bucket-dist-seg" style="width:${b.percent}%;background-color:${escapeHtml(b.color || '#ec4141')};"
      title="${escapeHtml(b.name)}：${b.count} 首 (${b.percent}%)"
      onclick="toggleBucket('${escapeJs(b.id)}')"></div>
  `).join('');

  const allRow = `
    <div class="bucket-nav-item ${state.filters.bucket === 'all' ? 'active' : ''}" onclick="toggleBucket('all')">
      <div class="bucket-nav-left">
        <span class="bucket-dot" style="background-color:#86909c;"></span>
        <span class="bucket-nav-name">全部歌曲</span>
      </div>
      <div class="bucket-nav-right">
        <span class="bucket-nav-count">${totalTracks}</span>
      </div>
    </div>`;

  const bucketRows = buckets.map((b) => `
    <div class="bucket-nav-item ${state.filters.bucket === b.id ? 'active' : ''}"
      title="${escapeHtml(b.description || b.name)}"
      onclick="toggleBucket('${escapeJs(b.id)}')">
      <div class="bucket-nav-left">
        <span class="bucket-dot" style="background-color:${escapeHtml(b.color || '#ec4141')};"></span>
        <span class="bucket-nav-name">${escapeHtml(b.name)}</span>
      </div>
      <div class="bucket-nav-right">
        <button class="bucket-export-btn" onclick="event.stopPropagation(); copyBucketText('${escapeJs(b.id)}')">导出</button>
        <span class="bucket-nav-count">${b.count}</span>
      </div>
    </div>`).join('');

  document.getElementById('bucketNavList').innerHTML = allRow + bucketRows;
}

function populateBatchSelects() {
  const data = state.overview;
  if (!data) return;
  const bSel = document.getElementById('batchBucketSel');
  bSel.innerHTML = `<option value="">更改分类归属...</option>` +
    (data.buckets || []).map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`).join('');
  const mSel = document.getElementById('batchMoodSel');
  mSel.innerHTML = `<option value="">更改情绪（可选）</option>` +
    ((data.options && data.options.moods) || []).map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
}

async function applyTemplate(tplId, tplName) {
  if (state.overview && state.overview.template_id === tplId) return;
  try {
    await api('/api/templates/apply', {
      method: 'POST',
      body: JSON.stringify({ template_id: tplId }),
    });
    state.filters.bucket = 'all';
    showToast(`已切换为「${tplName}」`);
    await loadOverview();
    await loadSongs(1);
  } catch (e) {
    showToast('切换失败：' + e.message);
  }
}

function toggleBucket(bid) {
  state.filters.bucket = bid === 'all' || state.filters.bucket === bid ? 'all' : bid;
  renderBucketRail();
  loadSongs(1);
}

/* ---------- 曲库多选 / 排除筛选与歌曲列表 ---------- */
function buildSongQueryParams(extra = {}) {
  const f = state.filters;
  const q = (document.getElementById('searchInput')?.value || '').trim();
  const sort = document.getElementById('sortSelect')?.value || 'recent';
  const params = new URLSearchParams();
  if (f.bucket && f.bucket !== 'all') params.set('bucket', f.bucket);
  if (f.languages.length) params.set('languages', f.languages.join(','));
  if (f.exclude_languages.length) params.set('exclude_languages', f.exclude_languages.join(','));
  if (f.moods.length) params.set('moods', f.moods.join(','));
  if (f.exclude_moods.length) params.set('exclude_moods', f.exclude_moods.join(','));
  if (f.genres.length) params.set('genres', f.genres.join(','));
  if (f.exclude_genres.length) params.set('exclude_genres', f.exclude_genres.join(','));
  if (f.subgenres.length) params.set('subgenres', f.subgenres.join(','));
  if (f.exclude_subgenres.length) params.set('exclude_subgenres', f.exclude_subgenres.join(','));
  if (f.tags.length) params.set('tags', f.tags.join(','));
  if (f.exclude_tags.length) params.set('exclude_tags', f.exclude_tags.join(','));
  if (f.year_min) params.set('year_min', String(f.year_min));
  if (f.year_max) params.set('year_max', String(f.year_max));
  if (f.playable && f.playable !== 'all') params.set('playable', f.playable);
  if (f.artist) params.set('artist', f.artist);
  if (f.source_playlist) params.set('source_playlist', f.source_playlist);
  if (f.source_platform && f.source_platform !== 'all') params.set('source_platform', f.source_platform);
  if (q) params.set('q', q);
  params.set('sort', sort);
  Object.entries(extra).forEach(([k, v]) => params.set(k, String(v)));
  return params;
}

function buildFilterPayloadObject() {
  const f = state.filters;
  return {
    bucket: f.bucket || 'all',
    languages: f.languages,
    exclude_languages: f.exclude_languages,
    moods: f.moods,
    exclude_moods: f.exclude_moods,
    genres: f.genres,
    exclude_genres: f.exclude_genres,
    subgenres: f.subgenres,
    exclude_subgenres: f.exclude_subgenres,
    tags: f.tags,
    exclude_tags: f.exclude_tags,
    year_min: f.year_min,
    year_max: f.year_max,
    playable: f.playable || 'all',
    artist: f.artist || '',
    source_playlist: f.source_playlist || '',
    source_platform: (f.source_platform && f.source_platform !== 'all') ? f.source_platform : null,
    q: (document.getElementById('searchInput')?.value || '').trim(),
  };
}

function debouncedSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadSongs(1), 220);
}

function onPlatformFilterChange() {
  state.filters.source_platform = document.getElementById('platformSelect')?.value || 'all';
  loadSongs(1);
}

function onSimpleFilterChange() {
  state.filters.playable = document.getElementById('playableSelect').value || 'all';
  loadSongs(1);
}

function onDecadeSelectChange() {
  const val = document.getElementById('decadeSelect').value;
  if (!val) {
    state.filters.year_min = null;
    state.filters.year_max = null;
  } else {
    const [lo, hi] = val.split('-').map(Number);
    state.filters.year_min = lo;
    state.filters.year_max = hi;
  }
  loadSongs(1);
}

function applyQuickPreset(preset) {
  state.filters = createEmptyFilters();
  Object.assign(state.filters, preset);
  syncSimpleFilterControls();
  renderBucketRail();
  loadSongs(1);
}

function filterByArtist(artistName) {
  state.filters.artist = artistName;
  switchView('library');
  loadSongs(1);
}

function resetAllFilters() {
  state.filters = createEmptyFilters();
  document.getElementById('searchInput').value = '';
  syncSimpleFilterControls();
  renderBucketRail();
  loadSongs(1);
}

function syncSimpleFilterControls() {
  document.getElementById('playableSelect').value = state.filters.playable || 'all';
  const platEl = document.getElementById('platformSelect');
  if (platEl) platEl.value = state.filters.source_platform || 'all';
  const decEl = document.getElementById('decadeSelect');
  if (state.filters.year_min && state.filters.year_max) {
    const val = `${state.filters.year_min}-${state.filters.year_max}`;
    decEl.value = [...decEl.options].some((o) => o.value === val) ? val : '';
  } else {
    decEl.value = '';
  }
}

function renderFilterSummary() {
  const f = state.filters;
  ['language', 'mood', 'genre', 'subgenre', 'tag'].forEach((dim) => {
    const meta = DIM_META[dim];
    const inc = f[meta.incKey] || [];
    const exc = f[meta.excKey] || [];
    const trig = document.getElementById(`trig-${dim}`);
    const valEl = document.getElementById(`val-${dim}`);
    const total = inc.length + exc.length;
    trig.classList.toggle('has-val', total > 0);
    if (total === 0) {
      valEl.textContent = '全部';
    } else if (inc.length === 1 && exc.length === 0) {
      valEl.textContent = inc[0];
    } else {
      valEl.textContent = `${inc.length ? `含${inc.length}` : ''}${exc.length ? `排${exc.length}` : ''}`;
    }
  });

  const chips = [];
  if (f.bucket !== 'all' && state.overview) {
    const b = (state.overview.buckets || []).find((x) => x.id === f.bucket);
    chips.push({ label: b ? b.name : f.bucket, exclude: false, rm: `clearChip('bucket')` });
  }
  ['language', 'mood', 'genre', 'subgenre', 'tag'].forEach((dim) => {
    const meta = DIM_META[dim];
    (f[meta.incKey] || []).forEach((v) => {
      chips.push({ label: v, exclude: false, rm: `removeChipVal('${meta.incKey}','${escapeJs(v)}')` });
    });
    (f[meta.excKey] || []).forEach((v) => {
      chips.push({ label: `排除 ${v}`, exclude: true, rm: `removeChipVal('${meta.excKey}','${escapeJs(v)}')` });
    });
  });
  if (f.source_platform && f.source_platform !== 'all') {
    const pm = PLAT_META[f.source_platform];
    chips.push({ label: `平台：${pm ? pm.name : f.source_platform}`, exclude: false, rm: `clearChip('source_platform')` });
  }
  if (f.playable && f.playable !== 'all') {
    const map = { playable: '仅可播放', unavailable: '变灰无版权', vip: 'VIP 曲目' };
    chips.push({ label: map[f.playable] || f.playable, exclude: false, rm: `clearChip('playable')` });
  }
  if (f.year_min || f.year_max) {
    chips.push({ label: `${f.year_min || ''}–${f.year_max || ''} 年`, exclude: false, rm: `clearChip('year')` });
  }
  if (f.artist) {
    chips.push({ label: `歌手：${f.artist}`, exclude: false, rm: `clearChip('artist')` });
  }
  const q = (document.getElementById('searchInput')?.value || '').trim();
  if (q) {
    chips.push({ label: `搜索：${q}`, exclude: false, rm: `clearChip('q')` });
  }

  const hasAny = chips.length > 0;
  document.getElementById('resetFiltersBtn').style.display = hasAny ? 'inline-flex' : 'none';
  const bar = document.getElementById('activeComboBar');
  if (hasAny) {
    bar.classList.add('show');
    document.getElementById('comboChips').innerHTML = chips.map((c) => `
      <span class="filter-chip ${c.exclude ? 'exclude' : ''}">
        ${escapeHtml(c.label)}<span class="chip-x" onclick="${c.rm}">×</span>
      </span>`).join('');
    document.getElementById('pushCustomBtn').disabled = state.totalMatched === 0;
    document.getElementById('pushReplaceBtn').disabled = state.totalMatched === 0;
  } else {
    bar.classList.remove('show');
  }
}

function clearChip(kind) {
  if (kind === 'bucket') {
    state.filters.bucket = 'all';
    renderBucketRail();
  } else if (kind === 'source_platform') {
    state.filters.source_platform = 'all';
    syncSimpleFilterControls();
  } else if (kind === 'playable') {
    state.filters.playable = 'all';
    syncSimpleFilterControls();
  } else if (kind === 'year') {
    state.filters.year_min = null;
    state.filters.year_max = null;
    syncSimpleFilterControls();
  } else if (kind === 'artist') {
    state.filters.artist = '';
  } else if (kind === 'q') {
    document.getElementById('searchInput').value = '';
  }
  loadSongs(1);
}

function removeChipVal(key, val) {
  state.filters[key] = (state.filters[key] || []).filter((x) => x !== val);
  loadSongs(1);
}

function openFacetModal(dim) {
  if (!state.facets || !state.facets[dim]) return;
  state.activeFacetDim = dim;
  const meta = DIM_META[dim];
  document.getElementById('facetModalTitle').textContent = meta.title;
  document.getElementById('facetModalHint').textContent = meta.hint;
  if (dim === 'subgenre') {
    const opts = state.facets.subgenre.options || [];
    const none = opts.find((o) => o.value === '未细分');
    const total = state.facets.subgenre.total || 0;
    const covered = total - (none ? none.count : 0);
    document.getElementById('facetModalHint').textContent = `${meta.hint} 当前已细分 ${covered} / ${total} 首。`;
  }
  renderFacetModalPills();
  openModal('facetModal');
}

function renderFacetModalPills() {
  const dim = state.activeFacetDim;
  if (!dim || !state.facets || !state.facets[dim]) return;
  const meta = DIM_META[dim];
  const inc = new Set(state.filters[meta.incKey] || []);
  const exc = new Set(state.filters[meta.excKey] || []);
  const opts = state.facets[dim].options || [];

  document.getElementById('facetModalPills').innerHTML = opts.map((opt) => {
    const isInc = inc.has(opt.value);
    const isExc = exc.has(opt.value);
    const cls = isInc ? 'inc' : (isExc ? 'exc' : '');
    return `
      <div class="picker-item ${cls}">
        <button class="picker-main" onclick="toggleFacetOption('${dim}','${escapeJs(opt.value)}','inc')">
          <span>${escapeHtml(opt.value)}</span>
          <span class="picker-cnt tnum">${opt.count}</span>
        </button>
        <button class="picker-exc-btn" title="排除该项" onclick="toggleFacetOption('${dim}','${escapeJs(opt.value)}','exc')">排</button>
      </div>`;
  }).join('');
}

function toggleFacetOption(dim, value, mode) {
  const meta = DIM_META[dim];
  const inc = new Set(state.filters[meta.incKey] || []);
  const exc = new Set(state.filters[meta.excKey] || []);
  if (mode === 'inc') {
    exc.delete(value);
    if (inc.has(value)) inc.delete(value);
    else inc.add(value);
  } else {
    inc.delete(value);
    if (exc.has(value)) exc.delete(value);
    else exc.add(value);
  }
  state.filters[meta.incKey] = [...inc];
  state.filters[meta.excKey] = [...exc];
  renderFacetModalPills();
  loadSongs(1);
}

function clearCurrentFacetModal() {
  const dim = state.activeFacetDim;
  if (!dim) return;
  const meta = DIM_META[dim];
  state.filters[meta.incKey] = [];
  state.filters[meta.excKey] = [];
  renderFacetModalPills();
  loadSongs(1);
}

async function loadSongs(page = 1) {
  state.page = page;
  const params = buildSongQueryParams({ page, page_size: 60 });
  const data = await api('/api/songs?' + params.toString());
  state.totalPages = data.total_pages;
  state.totalMatched = data.total;
  state.facets = data.facets;
  state.currentItems = data.items || [];

  renderFilterSummary();
  document.getElementById('matchedCount').innerHTML = `共 <strong>${data.total}</strong> 首`;
  document.getElementById('pageInfo').textContent = `第 ${data.page} / ${data.total_pages} 页`;
  document.getElementById('prevBtn').disabled = data.page <= 1;
  document.getElementById('nextBtn').disabled = data.page >= data.total_pages;
  document.getElementById('selectPageCb').checked = false;

  const buckets = (state.overview && state.overview.buckets) || [];
  const tbody = document.getElementById('songsTbody');
  if (!state.currentItems.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">当前条件下没有匹配的歌曲</td></tr>`;
    return;
  }

  tbody.innerHTML = state.currentItems.map((s) => {
    const sidStr = String(s.id);
    const sidJs = escapeJs(sidStr);
    const checked = state.selectedIds.has(sidStr);
    const opts = buckets.map((b) =>
      `<option value="${escapeHtml(b.id)}" ${s.bucket_id === b.id ? 'selected' : ''}>${escapeHtml(b.name)}</option>`
    ).join('');
    const badges = [renderPlatformBadge(s)];
    if (s.playable === 'unavailable') badges.push('<span class="badge-mini badge-grey">变灰</span>');
    else if (s.playable === 'vip') badges.push('<span class="badge-mini badge-vip">VIP</span>');
    if (s.from_playlists && s.from_playlists.length > 1) {
      badges.push(`<span class="badge-mini badge-dup" title="${escapeHtml(s.from_playlists.join(' / '))}">重×${s.from_playlists.length}</span>`);
    }
    if (s.is_dusty) badges.push('<span class="badge-mini badge-dust">沉底</span>');
    if (s.locked) {
      badges.push('<span class="badge-mini badge-lock">已锁</span>');
    } else if (s.source === 'unlocked' || s.source === 'manual_draft') {
      badges.push('<span class="badge-mini badge-review">待复核</span>');
    } else if (s.source === 'agent' || String(s.source || '').startsWith('llm:')) {
      badges.push('<span class="badge-mini badge-dup">AI</span>');
    }

    const subParts = [];
    if (s.alia && s.alia.length) subParts.push(s.alia[0]);
    if (s.album) subParts.push(s.album);
    const subRest = subParts.join(' · ');
    const subHtml = `<div class="song-sub"><span class="mobile-artist-inline">${escapeHtml(s.artists)}${subRest ? ' · ' : ''}</span>${escapeHtml(subRest)}</div>`;
    const moodCls = MOOD_CLASS[s.mood] || 'mood-warm';

    return `
      <tr class="${checked ? 'selected' : ''}">
        <td><input type="checkbox" class="song-cb" value="${escapeHtml(sidStr)}" ${checked ? 'checked' : ''} onchange="toggleSelectSong('${sidJs}', this.checked)" /></td>
        <td class="tnum" style="color:var(--ink-muted);">${s.order}</td>
        <td>
          <div>
            <button class="song-title-btn ${s.playable === 'unavailable' ? 'is-grey' : ''}" onclick="openLyricDrawer('${sidJs}')">${escapeHtml(s.name)}</button>${badges.join('')}
          </div>
          ${subHtml}
        </td>
        <td>
          <button class="artist-link" title="筛选 ${escapeHtml(s.primary_artist)}" onclick="filterByArtist('${escapeJs(s.primary_artist)}')">${escapeHtml(s.artists)}</button>
        </td>
        <td class="tnum" style="color:var(--ink-muted);">${escapeHtml(s.year)}</td>
        <td>
          <div class="tag-cluster" onclick="openEditSongModal('${sidJs}')" title="点击微调这首歌的标签">
            <span class="meta-pill lang">${escapeHtml(s.language)}</span>
            <span class="meta-pill ${moodCls}">${escapeHtml(s.mood)}</span>
            <span class="meta-pill">${escapeHtml(s.genre)}</span>
            ${(s.subgenres && s.subgenres.length) ? `<span class="meta-pill sub" title="${escapeHtml(s.subgenres.join(' / '))}">${escapeHtml(s.subgenres[0])}</span>` : ''}
          </div>
        </td>
        <td>
          <select class="row-bucket-select" onchange="quickChangeBucket('${sidJs}', this.value)">${opts}</select>
        </td>
      </tr>`;
  }).join('');
}

function changePage(delta) {
  const next = state.page + delta;
  if (next >= 1 && next <= state.totalPages) loadSongs(next);
}

/* ---------- 批量选择与编辑 ---------- */
function toggleSelectSong(songId, checked) {
  const key = String(songId);
  if (checked) state.selectedIds.add(key);
  else state.selectedIds.delete(key);
  updateBatchBar();
}

function toggleSelectPage(checked) {
  state.currentItems.forEach((s) => {
    const key = String(s.id);
    if (checked) state.selectedIds.add(key);
    else state.selectedIds.delete(key);
  });
  document.querySelectorAll('.song-cb').forEach((cb) => {
    cb.checked = checked;
    cb.closest('tr')?.classList.toggle('selected', checked);
  });
  updateBatchBar();
}

function clearSongSelection() {
  state.selectedIds.clear();
  document.getElementById('selectPageCb').checked = false;
  document.querySelectorAll('.song-cb').forEach((cb) => {
    cb.checked = false;
    cb.closest('tr')?.classList.remove('selected');
  });
  updateBatchBar();
}

function updateBatchBar() {
  const cnt = state.selectedIds.size;
  const bar = document.getElementById('batchBar');
  bar.classList.toggle('show', cnt > 0);
  document.getElementById('batchCountText').textContent = `已选 ${cnt} 首歌曲`;
}

async function applyBatchEdit() {
  const ids = [...state.selectedIds].map(coerceSongIdForApi);
  if (!ids.length) return;
  const bucket_id = document.getElementById('batchBucketSel').value || null;
  const mood = document.getElementById('batchMoodSel').value || null;
  if (!bucket_id && !mood) {
    showToast('请先选择要批量修改的分类或情绪');
    return;
  }
  const lock = document.getElementById('batchLockCb')?.checked !== false;
  try {
    const res = await api('/api/songs/batch', {
      method: 'POST',
      body: JSON.stringify({ song_ids: ids, bucket_id, mood, lock }),
    });
    showToast(lock ? `已批量修改并锁定 ${res.updated} 首歌曲` : `已暂存修改 ${res.updated} 首（未锁定，待 AI 复核）`);
    clearSongSelection();
    await loadOverview();
    await loadSongs(state.page);
  } catch (e) {
    showToast('批量修改失败：' + e.message);
  }
}

async function unlockSelectedSongs(reclassify = false) {
  const ids = [...state.selectedIds].map(coerceSongIdForApi);
  if (!ids.length) return;
  if (reclassify && !window.confirm(`确认解锁这 ${ids.length} 首曲目，并按内置规则重新归类？（将放弃当前手动分类）`)) {
    return;
  }
  try {
    const res = await api('/api/songs/unlock', {
      method: 'POST',
      body: JSON.stringify({ song_ids: ids, reclassify }),
    });
    showToast(reclassify
      ? `已解锁 ${res.unlocked} 首并恢复内置规则分类`
      : `已解锁 ${res.unlocked} 首（保留当前分类，已加入待 AI 精分队列）`);
    clearSongSelection();
    await loadOverview();
    await loadSongs(state.page);
  } catch (e) {
    showToast('解锁失败：' + e.message);
  }
}

async function unlockAllSongs() {
  if (!window.confirm('确认解锁全部手动修改的曲目？\n解锁后会保留你当前的分类结果（不会跳回原规则），并自动加入待 AI 精分队列。')) return;
  try {
    const res = await api('/api/songs/unlock', {
      method: 'POST',
      body: JSON.stringify({ unlock_all: true, reclassify: false }),
    });
    showToast(`已解锁 ${res.unlocked} 首（保留当前分类，已加入待 AI 复核队列）`);
    await loadOverview();
    await loadSongs(state.page);
  } catch (e) {
    showToast('操作失败：' + e.message);
  }
}

async function copySelectedForAgent() {
  const ids = [...state.selectedIds];
  if (!ids.length) return;
  try {
    const scope = `ids:${ids.join(',')}`;
    const data = await api(`/api/agent/export?scope=${encodeURIComponent(scope)}&limit=${Math.min(300, ids.length)}&include_locked=true`);
    if (!data.exported_count) {
      showToast('未导出任何曲目');
      return;
    }
    const prompt = buildAgentPromptText(data);
    await navigator.clipboard.writeText(prompt);
    showToast(`已复制所选 ${data.exported_count} 首精分提示词，粘贴给 DeepSeek / 豆包 / Agent 即可`);
  } catch (e) {
    showToast('导出失败：' + e.message);
  }
}

async function quickChangeBucket(songId, newBucketId) {
  try {
    await api(`/api/songs/${encodeURIComponent(String(songId))}/bucket`, {
      method: 'PATCH',
      body: JSON.stringify({ bucket_id: newBucketId }),
    });
    showToast('已修改归属并锁定');
    await loadOverview();
    await loadSongs(state.page);
  } catch (e) {
    showToast('修改失败：' + e.message);
  }
}

/* ---------- 歌词抽屉与单曲微调 ---------- */
async function openLyricDrawer(songId) {
  const song = findSongInClientState(songId);
  state.drawerSong = song || { id: songId, name: `歌曲 #${songId}`, primary_artist: '' };
  document.getElementById('drawerSongTitle').textContent = state.drawerSong.name;
  document.getElementById('drawerSongMeta').textContent = state.drawerSong.artists || '';
  const wikiStrip = document.getElementById('drawerWikiStrip');
  if (song && song.has_wiki) {
    renderDrawerWikiStrip({
      genres: song.wiki_genres || [],
      tags: song.wiki_tags || [],
      bpm: song.bpm,
      ost: song.wiki_ost || [],
    });
  } else if (wikiStrip) {
    wikiStrip.style.display = 'none';
    wikiStrip.innerHTML = '';
  }
  document.getElementById('drawerPlayerSlot').style.display = 'none';
  document.getElementById('drawerPlayerSlot').innerHTML = '';
  document.getElementById('drawerLyricBody').innerHTML = '<div class="empty-state">正在加载歌词...</div>';

  document.getElementById('drawerEditBtn').onclick = () => {
    closeLyricDrawer();
    openEditSongModal(songId);
  };
  document.getElementById('drawerFixArtistBtn').onclick = () => {
    closeLyricDrawer();
    openEditSongModal(songId);
  };

  document.getElementById('lyricDrawer').classList.add('show');
  try {
    const data = await api(`/api/songs/${encodeURIComponent(String(songId))}/lyric`);
    document.getElementById('drawerSongTitle').textContent = data.name;
    document.getElementById('drawerSongMeta').textContent = [data.artists, data.album].filter(Boolean).join(' · ');
    document.getElementById('drawerAppLink').href = data.app_url;
    document.getElementById('drawerWebLink').href = data.web_url;
    state.drawerOutchainUrl = data.outchain_url || '';
    const playerBtn = document.getElementById('drawerPlayerBtn');
    if (playerBtn) {
      playerBtn.style.display = state.drawerOutchainUrl ? 'inline-flex' : 'none';
    }
    renderDrawerWikiStrip(data.wiki);

    const body = document.getElementById('drawerLyricBody');
    const platName = (PLAT_META[data.platform] || PLAT_META.netease).name;
    if (data.is_instrumental) {
      body.innerHTML = '<div class="empty-state">这是一首纯音乐作品，暂无歌词。</div>';
    } else if (data.lines && data.lines.length) {
      body.innerHTML = data.lines.map((l) => `<p class="lyric-line">${escapeHtml(l)}</p>`).join('');
    } else {
      body.innerHTML = `<div class="empty-state">暂未获取到歌词，可点击上方按钮在 ${escapeHtml(platName)} 查看。</div>`;
    }
  } catch (e) {
    document.getElementById('drawerLyricBody').innerHTML = `<div class="empty-state">加载歌词失败：${escapeHtml(e.message)}</div>`;
  }
}

function renderDrawerWikiStrip(wiki) {
  const strip = document.getElementById('drawerWikiStrip');
  if (!strip) return;
  if (!wiki) {
    strip.style.display = 'none';
    strip.innerHTML = '';
    return;
  }
  const pills = [];
  (wiki.genres || []).slice(0, 3).forEach((g) => {
    pills.push(`<span class="wiki-pill is-accent">${escapeHtml(g)}</span>`);
  });
  (wiki.tags || []).slice(0, 5).forEach((t) => {
    pills.push(`<span class="wiki-pill">${escapeHtml(t)}</span>`);
  });
  if (wiki.bpm) {
    pills.push(`<span class="wiki-pill tnum">BPM ${escapeHtml(String(wiki.bpm))}</span>`);
  }
  (wiki.ost || []).slice(0, 2).forEach((o) => {
    pills.push(`<span class="wiki-pill">${escapeHtml(o)}</span>`);
  });
  if (!pills.length) {
    strip.style.display = 'none';
    strip.innerHTML = '';
    return;
  }
  strip.innerHTML = `<span style="font-size:11.5px;color:var(--ink-muted);margin-right:2px;">官方百科</span>${pills.join('')}`;
  strip.style.display = 'flex';
}

function toggleOutchainPlayer() {
  const slot = document.getElementById('drawerPlayerSlot');
  if (slot.style.display === 'block') {
    slot.style.display = 'none';
    slot.innerHTML = '';
    return;
  }
  if (!state.drawerOutchainUrl) return;
  slot.style.display = 'block';
  slot.innerHTML = `<iframe frameborder="no" border="0" marginwidth="0" marginheight="0" width="100%" height="86" src="${escapeHtml(state.drawerOutchainUrl)}"></iframe>`;
}

function closeLyricDrawer() {
  document.getElementById('lyricDrawer').classList.remove('show');
  document.getElementById('drawerPlayerSlot').innerHTML = '';
  document.getElementById('drawerPlayerSlot').style.display = 'none';
}

function openEditSongModal(songId) {
  const s = findSongInClientState(songId);
  if (!s || !state.overview) {
    showToast('请在曲库列表中编辑该歌曲');
    return;
  }
  state.editingSong = s;
  document.getElementById('editSongTitle').textContent = `修改：${s.name}`;
  const fill = (id, list, cur) => {
    document.getElementById(id).innerHTML = list.map((v) =>
      `<option value="${escapeHtml(v)}" ${v === cur ? 'selected' : ''}>${escapeHtml(v)}</option>`
    ).join('');
  };
  fill('editLang', state.overview.options.languages, s.language);
  fill('editMood', state.overview.options.moods, s.mood);
  fill('editGenre', state.overview.options.genres, s.genre);
  document.getElementById('editBucket').innerHTML = state.overview.buckets.map((b) =>
    `<option value="${escapeHtml(b.id)}" ${b.id === s.bucket_id ? 'selected' : ''}>${escapeHtml(b.name)}</option>`
  ).join('');
  document.getElementById('editApplyArtistBtn').textContent = `整批应用到「${s.primary_artist}」`;
  const lockCb = document.getElementById('editLockCb');
  if (lockCb) lockCb.checked = s.locked || (s.source !== 'unlocked' && s.source !== 'manual_draft');
  const unlockBtn = document.getElementById('editUnlockOnlyBtn');
  if (unlockBtn) unlockBtn.style.display = s.locked ? 'inline-flex' : 'none';
  openModal('editSongModal');
}

async function saveSongEdit() {
  if (!state.editingSong) return;
  const lock = document.getElementById('editLockCb')?.checked !== false;
  try {
    await api(`/api/songs/${encodeURIComponent(String(state.editingSong.id))}/bucket`, {
      method: 'PATCH',
      body: JSON.stringify({
        language: document.getElementById('editLang').value,
        mood: document.getElementById('editMood').value,
        genre: document.getElementById('editGenre').value,
        bucket_id: document.getElementById('editBucket').value,
        lock,
      }),
    });
    closeModal('editSongModal');
    showToast(lock ? '已保存并锁定' : '已暂存修改（未锁定，留给 AI 复核）');
    await loadOverview();
    await loadSongs(state.page);
  } catch (e) {
    showToast('保存失败：' + e.message);
  }
}

async function unlockEditingSongOnly() {
  if (!state.editingSong) return;
  try {
    await api('/api/songs/unlock', {
      method: 'POST',
      body: JSON.stringify({ song_ids: [coerceSongIdForApi(state.editingSong.id)], reclassify: false }),
    });
    closeModal('editSongModal');
    showToast('已解锁并保留当前分类，已加入待 AI 精分队列');
    await loadOverview();
    await loadSongs(state.page);
  } catch (e) {
    showToast('解锁失败：' + e.message);
  }
}

async function applyEditToWholeArtist() {
  if (!state.editingSong) return;
  const artist = state.editingSong.primary_artist;
  if (!window.confirm(`确定将当前曲库中「${artist}」的全部歌曲都按此分类与标签修改并锁定吗？`)) return;
  try {
    const res = await api('/api/songs/batch_by_artist', {
      method: 'POST',
      body: JSON.stringify({
        artist,
        language: document.getElementById('editLang').value,
        mood: document.getElementById('editMood').value,
        genre: document.getElementById('editGenre').value,
        bucket_id: document.getElementById('editBucket').value,
      }),
    });
    closeModal('editSongModal');
    showToast(`已按歌手修正「${artist}」共 ${res.updated} 首`);
    await loadOverview();
    await loadSongs(state.page);
  } catch (e) {
    showToast('按歌手修改失败：' + e.message);
  }
}

/* ---------- 视图 2：听歌画像 ---------- */
async function loadAnalytics() {
  try {
    const data = await api('/api/analytics');
    state.analyticsData = data;
    if (!data.has_data) return;

    const k = data.kpis;
    document.getElementById('analyticsKpis').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">曲库总曲目</div>
        <div class="kpi-value accent tnum">${k.total_songs}</div>
        <div class="kpi-sub">覆盖 ${k.unique_artists} 位歌手</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">发行年代跨度</div>
        <div class="kpi-value tnum">${k.min_year || '-'}–${k.max_year || '-'}</div>
        <div class="kpi-sub">主力年代：${escapeHtml(k.peak_decade)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">常听 Top 10 集中度</div>
        <div class="kpi-value tnum">${k.top10_artist_share}%</div>
        <div class="kpi-sub">前 10 位本命歌手占比</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">沉底老歌 / 影视 OST</div>
        <div class="kpi-value tnum">${k.dusty_count} <span style="font-size:15px;color:var(--ink-muted);font-weight:500;">/ ${k.ost_count}</span></div>
        <div class="kpi-sub">影视原声占比 ${k.ost_percent}%</div>
      </div>`;

    // 年代红柱图（借鉴小红书白卡红柱清晰视觉）
    const decades = data.decades || [];
    const maxPct = Math.max(...decades.map((d) => d.percent), 1);
    const decadeRanges = {
      '1970s及以前': [1900, 1979],
      '1980s': [1980, 1989],
      '1990s': [1990, 1999],
      '2000s': [2000, 2009],
      '2010s': [2010, 2019],
      '2020s': [2020, 2029],
    };
    document.getElementById('decadeChart').innerHTML = decades.map((d) => {
      const h = Math.max(4, Math.round((d.percent / maxPct) * 124));
      const range = decadeRanges[d.label] || [1900, 2099];
      return `
        <div class="vbar-col" title="${escapeHtml(d.label)}：${d.count} 首" onclick="jumpToDecade(${range[0]}, ${range[1]})">
          <div class="vbar-pct">${d.percent}%</div>
          <div class="vbar-fill" style="height:${h}px;"></div>
          <div class="vbar-label">${escapeHtml(d.label.replace('及以前', '前'))}</div>
        </div>`;
    }).join('');

    // 曲风横向条
    const genres = (data.genres || []).slice(0, 8);
    const maxG = Math.max(...genres.map((g) => g.percent), 1);
    document.getElementById('genreChart').innerHTML = genres.map((g) => `
      <div class="hbar-row" onclick="jumpToGenre('${escapeJs(g.label)}')">
        <div class="hbar-name">${escapeHtml(g.label)}</div>
        <div class="hbar-track"><div class="hbar-fill" style="width:${Math.max(3, Math.round((g.percent / maxG) * 100))}%;"></div></div>
        <div class="hbar-val">${g.count} 首</div>
      </div>`).join('');

    // 语种 × 情绪轻盈热力矩阵
    const m = data.lang_mood_matrix || { moods: [], rows: [], max_count: 1 };
    const maxC = m.max_count || 1;
    const headCells = (m.moods || []).map((md) => `<th>${escapeHtml(md.slice(0, 2))}</th>`).join('');
    const bodyRows = (m.rows || []).map((row) => {
      const tds = row.cells.map((c) => {
        const ratio = c.count / maxC;
        let bg = '#f7f8fa';
        let fg = '#86909c';
        if (c.count > 0) {
          if (ratio >= 0.65) { bg = '#ec4141'; fg = '#ffffff'; }
          else if (ratio >= 0.35) { bg = '#f79c9c'; fg = '#6e1919'; }
          else if (ratio >= 0.14) { bg = '#fdd5d5'; fg = '#8c2323'; }
          else { bg = '#fff1f1'; fg = '#a83333'; }
        }
        return `<td class="matrix-cell" style="background-color:${bg};color:${fg};"
          title="${escapeHtml(row.language)} · ${escapeHtml(c.mood)}：${c.count} 首"
          onclick="jumpToLangMood('${escapeJs(row.language)}','${escapeJs(c.mood)}')">${c.count || '·'}</td>`;
      }).join('');
      return `<tr><td class="matrix-lang">${escapeHtml(row.language)}</td>${tds}</tr>`;
    }).join('');
    document.getElementById('matrixChart').innerHTML = `
      <table class="matrix-table">
        <thead><tr><th>语种</th>${headCells}</tr></thead>
        <tbody>${bodyRows}</tbody>
      </table>`;

    // 5 阶段收藏时间线（清爽 5 行，零单字折行）
    document.getElementById('timelineChart').innerHTML = (data.taste_timeline || []).map((st) => `
      <div class="timeline-step">
        <div class="timeline-left">
          <span class="timeline-dot"></span>
          <span class="timeline-stage">${escapeHtml(st.stage)}</span>
          <span class="timeline-range tnum">${escapeHtml(st.range_label)}</span>
        </div>
        <div class="timeline-right">
          <span class="meta-pill lang">${escapeHtml(st.top_language)}</span>
          <span class="meta-pill ${MOOD_CLASS[st.top_mood] || 'mood-warm'}">${escapeHtml(st.top_mood)}</span>
          <span class="timeline-artist" title="代表歌手：${escapeHtml(st.signature_artist)}">${escapeHtml(st.signature_artist)}</span>
        </div>
      </div>`).join('');

    // Top 20 本命歌手
    document.getElementById('topArtistsGrid').innerHTML = (data.top_artists || []).map((a, idx) => `
      <div class="artist-item" onclick="filterByArtist('${escapeJs(a.name)}')">
        <span class="artist-rank tnum ${idx < 3 ? 'top3' : ''}">${idx + 1}</span>
        <div class="artist-info">
          <div class="artist-name">${escapeHtml(a.name)}</div>
          <div class="artist-sub">${escapeHtml(a.main_language)} · ${escapeHtml(a.main_mood)}</div>
        </div>
        <span class="artist-cnt tnum">${a.count} 首</span>
      </div>`).join('');
  } catch (e) {
    showToast('加载画像失败：' + e.message);
  }
}

function jumpToDecade(lo, hi) {
  state.filters = createEmptyFilters();
  state.filters.year_min = lo;
  state.filters.year_max = hi;
  syncSimpleFilterControls();
  renderBucketRail();
  switchView('library');
  loadSongs(1);
}

function jumpToGenre(g) {
  state.filters = createEmptyFilters();
  state.filters.genres = [g];
  syncSimpleFilterControls();
  renderBucketRail();
  switchView('library');
  loadSongs(1);
}

function jumpToLangMood(lang, mood) {
  state.filters = createEmptyFilters();
  state.filters.languages = [lang];
  state.filters.moods = [mood];
  syncSimpleFilterControls();
  renderBucketRail();
  switchView('library');
  loadSongs(1);
}

/* ---------- 视图 3：歌单体检与独立灰歌待复活 ---------- */
async function loadHealth() {
  try {
    const data = await api('/api/health');
    state.healthData = data;
    document.getElementById('healthKpis').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">变灰无版权</div>
        <div class="kpi-value accent tnum">${data.grey_count}</div>
        <div class="kpi-sub">${data.has_playable_data ? '已含最新版权检测数据' : '点击下方按钮扫描最新版权'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">VIP 曲目</div>
        <div class="kpi-value tnum">${data.vip_count}</div>
        <div class="kpi-sub">需黑胶 VIP 完整播放</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">同曲多版本重复</div>
        <div class="kpi-value tnum">${data.dup_group_count} 组</div>
        <div class="kpi-sub">含多余版本约 ${data.dup_extra_count} 首</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">多歌单合并去重</div>
        <div class="kpi-value tnum">${data.dedup_removed_count || 0}</div>
        <div class="kpi-sub">合并导入时已自动剔除</div>
      </div>`;

    document.getElementById('syncGreyBtn').disabled = data.grey_count === 0;
    renderHealthTabBody();
  } catch (e) {
    showToast('加载体检失败：' + e.message);
  }
}

function switchHealthTab(tab) {
  state.healthTab = tab;
  document.querySelectorAll('.sub-tab[data-htab]').forEach((el) => {
    el.classList.toggle('active', el.dataset.htab === tab);
  });
  renderHealthTabBody();
}

function renderHealthTabBody() {
  const data = state.healthData;
  const panel = document.getElementById('healthListPanel');
  if (!data) return;

  if (state.healthTab === 'grey') {
    const list = data.grey_songs || [];
    if (!list.length) {
      panel.innerHTML = `<div class="empty-state">${data.has_playable_data ? '目前没有检测到变灰无版权歌曲，曲库很健康。' : '暂未检测到灰歌，可点击上方「扫描最新版权状态」补全历史缓存歌单的版权信息。'}</div>`;
      return;
    }
    panel.innerHTML = list.map((s) => `
      <div class="list-row">
        <div>
          <button class="song-title-btn is-grey" onclick="openLyricDrawer('${escapeJs(String(s.id))}')">${escapeHtml(s.name)}</button>${renderPlatformBadge(s)}
          <div class="song-sub">${escapeHtml(s.artists)} · ${escapeHtml(s.album || '')}</div>
        </div>
        <span class="badge-mini badge-grey">无版权</span>
      </div>`).join('');
  } else if (state.healthTab === 'dup') {
    const groups = data.duplicate_groups || [];
    if (!groups.length) {
      panel.innerHTML = '<div class="empty-state">未发现同曲不同版本（如 Studio + Live / 翻唱）重复曲目。</div>';
      return;
    }
    panel.innerHTML = groups.map((g) => `
      <div class="list-row" style="align-items:flex-start;flex-direction:column;gap:6px;">
        <div style="display:flex;justify-content:space-between;width:100%;">
          <strong>${escapeHtml(g.title)} · ${escapeHtml(g.artist)}</strong>
          <span class="badge-mini badge-dup">共 ${g.count} 个版本</span>
        </div>
        <div style="font-size:12.5px;color:var(--ink-secondary);width:100%;">
          ${g.songs.map((s) => `<span style="margin-right:14px;">#${s.order} ${escapeHtml(s.name)}（${escapeHtml(s.album || '-')}）</span>`).join('')}
        </div>
      </div>`).join('');
  } else if (state.healthTab === 'vip') {
    const list = data.vip_songs || [];
    if (!list.length) {
      panel.innerHTML = '<div class="empty-state">未检测到 VIP 曲目。</div>';
      return;
    }
    panel.innerHTML = list.map((s) => `
      <div class="list-row">
        <div>
          <button class="song-title-btn" onclick="openLyricDrawer('${escapeJs(String(s.id))}')">${escapeHtml(s.name)}</button>${renderPlatformBadge(s)}
          <div class="song-sub">${escapeHtml(s.artists)} · ${escapeHtml(s.year)}</div>
        </div>
        <span class="badge-mini badge-vip">VIP</span>
      </div>`).join('');
  } else {
    const ex = data.duplicate_examples || [];
    if (!ex.length) {
      panel.innerHTML = '<div class="empty-state">当前为单歌单工作区，或合并的歌单之间没有重复曲目。</div>';
      return;
    }
    panel.innerHTML = ex.map((d) => `
      <div class="list-row">
        <div>
          <strong>${escapeHtml(d.name)}</strong>${renderPlatformBadge(d)}
          <div class="song-sub">${escapeHtml(d.artists)} · 出现在：${escapeHtml((d.playlists || []).join(' / '))}</div>
        </div>
        <span class="badge-mini badge-dup">重复 ${d.count} 次</span>
      </div>`).join('');
  }
}

async function scanPrivileges() {
  const btn = document.getElementById('scanPrivBtn');
  btn.disabled = true;
  btn.textContent = '扫描版权中...';
  try {
    const res = await api('/api/health/scan_privileges', { method: 'POST' });
    showToast(`扫描完成（${res.scanned} 首）：变灰 ${res.grey_count} 首，VIP ${res.vip_count} 首`);
    await loadOverview();
    await loadHealth();
  } catch (e) {
    showToast('扫描失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '扫描最新版权状态';
  }
}

async function copyGreyText() {
  try {
    const res = await fetch('/api/export/grey');
    const txt = await res.text();
    if (!txt.trim()) {
      showToast('当前没有可复制的变灰歌曲');
      return;
    }
    await navigator.clipboard.writeText(txt);
    showToast('已复制变灰歌曲名单');
  } catch (e) {
    showToast('复制失败：' + e.message);
  }
}

async function syncGreyPlaylist() {
  const plat = document.getElementById('greyTargetPlatform')?.value || getPreferredLoggedInPlatform('netease');
  if (!ensureLoggedIn(plat)) return;
  const name = document.getElementById('greyPlaylistName').value.trim() || '灰歌待复活';
  try {
    await api('/api/sync/grey_playlist', {
      method: 'POST',
      body: JSON.stringify({ playlist_name: name, mode: 'replace', privacy: true, platform: plat }),
    });
    openModal('syncModal');
    document.getElementById('confirmSyncBtn').disabled = true;
    document.getElementById('syncSelectAllWrap').style.display = 'none';
    pollSyncProgress();
  } catch (e) {
    showToast('同步失败：' + e.message);
  }
}

/* ---------- 视图 4：沉底考古 ---------- */
async function drawArchaeology() {
  try {
    const res = await api('/api/archaeology/draw', {
      method: 'POST',
      body: JSON.stringify({
        dust_percent: Number(document.getElementById('archDustPct').value || 30),
        count: Number(document.getElementById('archCount').value || 30),
        exclude_recent: document.getElementById('archExcludeRecent').checked,
        exclude_grey: document.getElementById('archExcludeGrey').checked,
        artist_spread: document.getElementById('archArtistSpread').checked,
      }),
    });
    state.archItems = res.items || [];
    state.archTargetPlatform = getPreferredLoggedInPlatform(state.archTargetPlatform);
    const panel = document.getElementById('archResultPanel');
    if (!state.archItems.length) {
      panel.innerHTML = '<div class="empty-state">沉底候选池为空，可调大沉底范围或取消屏蔽项重试。</div>';
      return;
    }
    const platOpts = PLAT_ORDER.map((p) =>
      `<option value="${p}" ${state.archTargetPlatform === p ? 'selected' : ''}>同步到${escapeHtml(PLAT_META[p].short)}</option>`
    ).join('');
    const header = `
      <div class="section-card-head">
        <div>
          <h3 style="display:inline;">本轮打捞 ${state.archItems.length} 首</h3>
          <span style="font-size:12.5px;color:var(--ink-muted);margin-left:8px;">候选池 ${res.pool_total} 首 · 未抽余量 ${res.fresh_remaining} 首</span>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <button class="btn btn-xs" onclick="copyArchaeologyText()">复制歌单文本</button>
          <select class="compact-select" id="archTargetPlatSel" style="height:29px;font-size:12.5px;" onchange="state.archTargetPlatform=this.value">${platOpts}</select>
          <input type="text" id="archPlaylistName" value="每日考古" style="width:120px;height:29px;padding:0 9px;border:1px solid var(--border-strong);border-radius:7px;font-size:12.5px;" />
          <button class="btn btn-xs btn-brand" onclick="syncArchaeologyBatch()">推送到隐私歌单</button>
        </div>
      </div>`;
    const rows = state.archItems.map((s, idx) => `
      <div class="list-row">
        <div style="display:flex;align-items:center;gap:12px;min-width:0;">
          <span class="tnum" style="color:var(--ink-muted);width:24px;">${idx + 1}</span>
          <div style="min-width:0;">
            <button class="song-title-btn" onclick="openLyricDrawer('${escapeJs(String(s.id))}')">${escapeHtml(s.name)}</button>${renderPlatformBadge(s)}
            <div class="song-sub">${escapeHtml(s.artists)} · 原第 #${s.order} 位 · ${escapeHtml(s.year)}</div>
          </div>
        </div>
        <div class="tag-cluster" style="pointer-events:none;">
          <span class="meta-pill lang">${escapeHtml(s.language)}</span>
          <span class="meta-pill ${MOOD_CLASS[s.mood] || 'mood-warm'}">${escapeHtml(s.mood)}</span>
        </div>
      </div>`).join('');
    panel.innerHTML = header + rows;
  } catch (e) {
    showToast('抽取失败：' + e.message);
  }
}

async function copyArchaeologyText() {
  if (!state.archItems.length) return;
  try {
    const txt = state.archItems.map((s) => `${s.name} - ${s.artists}`).join('\n');
    await navigator.clipboard.writeText(txt);
    showToast(`已复制 ${state.archItems.length} 首考古曲目文本，可去音乐 App 文字导入歌单`);
  } catch (e) {
    showToast('复制失败：' + e.message);
  }
}

async function syncArchaeologyBatch() {
  const plat = document.getElementById('archTargetPlatSel')?.value || state.archTargetPlatform || 'netease';
  if (!ensureLoggedIn(plat)) return;
  if (!state.archItems.length) return;
  const name = document.getElementById('archPlaylistName')?.value.trim() || '每日考古';
  try {
    await api('/api/archaeology/sync', {
      method: 'POST',
      body: JSON.stringify({
        song_ids: state.archItems.map((x) => coerceSongIdForApi(x.id)),
        playlist_name: name,
        privacy: true,
        platform: plat,
      }),
    });
    openModal('syncModal');
    document.getElementById('confirmSyncBtn').disabled = true;
    document.getElementById('syncSelectAllWrap').style.display = 'none';
    pollSyncProgress();
  } catch (e) {
    showToast('推送失败：' + e.message);
  }
}

async function resetArchaeologyHistory() {
  try {
    await api('/api/archaeology/reset', { method: 'POST' });
    showToast('已重置考古记录，全部沉底曲目重新进入候选池');
  } catch (e) {
    showToast('重置失败：' + e.message);
  }
}

/* ---------- 视图 5：智能歌单与本地多源缓存 ---------- */
async function loadSmartAndLocal() {
  try {
    const [spRes, locRes] = await Promise.all([
      api('/api/smart_playlists'),
      api('/api/playlists/local'),
    ]);
    state.smartList = spRes.items || [];
    const spWrap = document.getElementById('smartPlaylistsBody');
    document.getElementById('syncAllSmartBtn').disabled = state.smartList.length === 0;
    if (!state.smartList.length) {
      spWrap.innerHTML = '<div class="empty-state">还没有智能歌单。在「曲库整理」中组合筛选条件后，点击「存为智能歌单」即可创建。</div>';
    } else {
      spWrap.innerHTML = state.smartList.map((sp) => {
        const spPlat = sp.platform || 'netease';
        return `
        <div class="list-row">
          <div>
            <strong>${escapeHtml(sp.name)}</strong>${renderPlatformBadge({ platform: spPlat })}
            <div class="song-sub tnum">当前命中 ${sp.matched_count} 首${sp.limit ? `（取前 ${sp.limit} 首）` : ''} · 排序：${escapeHtml(sp.sort || 'recent')}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-xs" onclick="syncSingleSmart('${escapeJs(sp.id)}', '${escapeJs(spPlat)}')">同步</button>
            <button class="btn btn-xs btn-danger-text" onclick="deleteSmartPlaylist('${escapeJs(sp.id)}')">删除</button>
          </div>
        </div>`;
      }).join('');
    }

    const locals = locRes.playlists || [];
    const locWrap = document.getElementById('localPlaylistsBody');
    if (!locals.length) {
      locWrap.innerHTML = '<div class="empty-state">还没有已导入的歌单记录，可从上方选择账号歌单导入。</div>';
    } else {
      locWrap.innerHTML = locals.map((pl) => {
        const isCur = String(pl.playlist_id) === String(locRes.current_id) && locRes.current_mode === 'single';
        return `
          <div class="list-row">
            <div>
              <strong>${escapeHtml(pl.name)}</strong>${renderPlatformBadge({ platform: pl.platform || 'netease' })}${isCur ? '<span class="badge-mini badge-dup">当前工作区</span>' : ''}
              <div class="song-sub tnum">${pl.track_count} 首 · ID ${escapeHtml(String(pl.playlist_id))}</div>
            </div>
            <div style="display:flex;gap:6px;">
              ${isCur ? '' : `<button class="btn btn-xs" onclick="switchLocalPlaylist('${escapeJs(String(pl.playlist_id))}')">切换</button>`}
              ${isCur ? '' : `<button class="btn btn-xs btn-ghost" onclick="deleteLocalPlaylist('${escapeJs(String(pl.playlist_id))}')">移除记录</button>`}
            </div>
          </div>`;
      }).join('');
    }
  } catch (e) {
    showToast('加载失败：' + e.message);
  }
}

function openSaveSmartModal() {
  document.getElementById('smartNameInput').value = buildComboLabel();
  document.getElementById('smartLimitInput').value = '';
  const pEl = document.getElementById('smartTargetPlatform');
  if (pEl) pEl.value = getPreferredLoggedInPlatform(pEl.value || 'netease');
  openModal('saveSmartModal');
}

async function saveSmartPlaylist() {
  const name = document.getElementById('smartNameInput').value.trim();
  if (!name) { showToast('请输入智能歌单名称'); return; }
  const rawLimit = document.getElementById('smartLimitInput').value.trim();
  const platform = document.getElementById('smartTargetPlatform')?.value || 'netease';
  try {
    await api('/api/smart_playlists', {
      method: 'POST',
      body: JSON.stringify({
        name,
        filters: buildFilterPayloadObject(),
        sort: document.getElementById('smartSortSelect').value,
        limit: rawLimit ? Number(rawLimit) : null,
        privacy: document.getElementById('smartPrivacyCheck').checked,
        mode: 'replace',
        platform,
      }),
    });
    closeModal('saveSmartModal');
    showToast(`已保存智能歌单「${name}」`);
    await loadOverview();
  } catch (e) {
    showToast('保存失败：' + e.message);
  }
}

async function deleteSmartPlaylist(spId) {
  try {
    await api(`/api/smart_playlists/${encodeURIComponent(spId)}`, { method: 'DELETE' });
    showToast('已删除智能歌单');
    await loadSmartAndLocal();
  } catch (e) {
    showToast('删除失败：' + e.message);
  }
}

async function syncSingleSmart(spId, defaultPlat = 'netease') {
  const overridePlat = document.getElementById('smartSyncPlatformSelect')?.value || '';
  const targetPlat = overridePlat || defaultPlat || 'netease';
  if (!ensureLoggedIn(targetPlat)) return;
  try {
    await api('/api/smart_playlists/sync', {
      method: 'POST',
      body: JSON.stringify({ ids: [spId], platform: overridePlat || null }),
    });
    openModal('syncModal');
    document.getElementById('confirmSyncBtn').disabled = true;
    document.getElementById('syncSelectAllWrap').style.display = 'none';
    pollSyncProgress();
  } catch (e) {
    showToast('同步失败：' + e.message);
  }
}

async function syncAllSmartPlaylists() {
  const overridePlat = document.getElementById('smartSyncPlatformSelect')?.value || '';
  if (overridePlat) {
    if (!ensureLoggedIn(overridePlat)) return;
  } else {
    const reqPlats = [...new Set(state.smartList.map((s) => s.platform || 'netease'))];
    for (const rp of reqPlats) {
      if (!ensureLoggedIn(rp)) return;
    }
  }
  try {
    await api('/api/smart_playlists/sync', {
      method: 'POST',
      body: JSON.stringify({ platform: overridePlat || null }),
    });
    openModal('syncModal');
    document.getElementById('confirmSyncBtn').disabled = true;
    document.getElementById('syncSelectAllWrap').style.display = 'none';
    pollSyncProgress();
  } catch (e) {
    showToast('同步失败：' + e.message);
  }
}

async function switchLocalPlaylist(pid) {
  try {
    const res = await api('/api/playlists/switch', {
      method: 'POST',
      body: JSON.stringify({ playlist_id: coerceSongIdForApi(pid) }),
    });
    showToast(`已切换至「${res.name}」`);
    state.filters = createEmptyFilters();
    syncSimpleFilterControls();
    await loadOverview();
    switchView('library');
    await loadSongs(1);
  } catch (e) {
    showToast('切换失败：' + e.message);
  }
}

async function deleteLocalPlaylist(pid) {
  try {
    await api(`/api/playlists/local/${encodeURIComponent(String(pid))}`, { method: 'DELETE' });
    showToast('已移除该歌单记录');
    await loadSmartAndLocal();
  } catch (e) {
    showToast('删除失败：' + e.message);
  }
}

async function loadAllOwnedPlaylists() {
  const plat = document.getElementById('ownedPlatformSelect')?.value || getPreferredLoggedInPlatform('netease');
  if (!ensureLoggedIn(plat)) return;
  const platName = PLAT_META[plat].name;
  if (!window.confirm(`将自动拉取你 ${platName} 账号下的全部自建源歌单（跳过本工具生成的分类歌单）并合并去重，确定继续吗？`)) return;
  const btn = document.getElementById('loadAllOwnedBtn');
  btn.disabled = true;
  btn.textContent = '合并整理中...';
  try {
    const res = await api('/api/playlist/load_all_owned', {
      method: 'POST',
      body: JSON.stringify({ include_subscribed: false, exclude_tool_generated: true, platform: plat }),
    });
    showToast(`已合并 ${res.source_playlists.length} 个自建歌单，共 ${res.total_songs} 首`);
    state.filters = createEmptyFilters();
    syncSimpleFilterControls();
    await loadOverview();
    switchView('library');
    await loadSongs(1);
  } catch (e) {
    showToast('整理失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '一键整理该平台自建歌单';
  }
}

/* ---------- 选择 / 跨平台合并账号歌单弹窗 ---------- */
function formatMergeSelectionKey(plat, rawId) {
  const s = String(rawId ?? '').trim();
  if (s.startsWith('netease:') || s.startsWith('qq:') || s.startsWith('kugou:')) return s;
  return `${plat}:${s}`;
}

function openMergeModal(defaultTab = null) {
  const anyLoggedIn = PLAT_ORDER.some(isPlatformLoggedIn);
  state.mergePlatform = getPreferredLoggedInPlatform(state.mergePlatform);
  state.selectedMergePlaylists = new Map();
  const curSources = (state.overview?.source_playlist?.source_playlists) || [];
  curSources.forEach((sp) => {
    const plat = sp.platform || (String(sp.id).startsWith('qq:') ? 'qq' : (String(sp.id).startsWith('kugou:') ? 'kugou' : 'netease'));
    const key = formatMergeSelectionKey(plat, sp.id);
    state.selectedMergePlaylists.set(key, {
      input: key,
      id: sp.id,
      name: sp.name || String(sp.id),
      trackCount: sp.raw_count || 0,
      platform: plat,
    });
  });
  updateMergePlatTabButtons();
  openModal('mergeModal');
  switchMergeTab(defaultTab || (anyLoggedIn ? 'account' : 'links'));
}

function updateMergePlatTabButtons() {
  PLAT_ORDER.forEach((p) => {
    const btn = document.getElementById(`mergePlatBtn_${p}`);
    if (!btn) return;
    btn.classList.toggle('active', state.mergePlatform === p);
    const shortName = p === 'qq' ? 'QQ 音乐' : PLAT_META[p].short;
    const countOnPlat = [...state.selectedMergePlaylists.values()].filter((x) => x.platform === p).length;
    btn.textContent = countOnPlat > 0 ? `${shortName} (${countOnPlat})` : shortName;
  });
}

async function switchMergePlatform(plat) {
  state.mergePlatform = plat;
  updateMergePlatTabButtons();
  await loadAccountPlaylists();
}

async function switchMergeTab(tab) {
  state.mergeTab = tab;
  const isAcc = tab === 'account';
  document.getElementById('mergeTabAccount').style.display = isAcc ? 'block' : 'none';
  document.getElementById('mergeTabLinks').style.display = isAcc ? 'none' : 'block';
  const platTabs = document.getElementById('mergePlatTabs');
  if (platTabs) platTabs.style.display = isAcc ? 'inline-flex' : 'none';
  document.getElementById('mergeTabAccountBtn').classList.toggle('active', isAcc);
  document.getElementById('mergeTabLinksBtn').classList.toggle('active', !isAcc);
  if (isAcc) await loadAccountPlaylists();
}

async function loadAccountPlaylists() {
  const wrap = document.getElementById('accountPlaylistsWrap');
  const plat = state.mergePlatform || 'netease';
  const meta = PLAT_META[plat];
  if (!isPlatformLoggedIn(plat)) {
    wrap.innerHTML = `<div class="empty-state">尚未连接 ${escapeHtml(meta.name)} 账号。<br/><button class="btn btn-sm btn-brand" style="margin-top:10px;" onclick="closeModal('mergeModal'); openQrModal('${plat}', true);">立即登录 ${escapeHtml(meta.name)}</button></div>`;
    updateSelectedPlSummary();
    return;
  }
  wrap.innerHTML = `<div class="empty-state">正在读取你的 ${escapeHtml(meta.name)} 歌单...</div>`;
  try {
    const incSub = document.getElementById('includeSubscribedCb')?.checked ? 'true' : 'false';
    const data = await api(`/api/platforms/${plat}/playlists?include_subscribed=${incSub}`);
    state.accountPlaylists = data.playlists || [];
    state.accountPlaylistsByPlatform[plat] = state.accountPlaylists;
    if (state.selectedMergePlaylists.size === 0 && state.accountPlaylists.length > 0 && !(state.overview?.has_playlist)) {
      const defPl = state.accountPlaylists.find((p) => p.is_liked && (p.trackCount || 0) > 0)
        || state.accountPlaylists.find((p) => (p.trackCount || 0) > 0)
        || state.accountPlaylists[0];
      if (defPl) {
        const key = formatMergeSelectionKey(plat, defPl.id);
        state.selectedMergePlaylists.set(key, {
          input: key,
          id: defPl.id,
          name: defPl.name,
          trackCount: defPl.trackCount || 0,
          platform: plat,
        });
      }
    }
    renderAccountPlaylistsList();
  } catch (e) {
    wrap.innerHTML = `<div class="empty-state">读取失败：${escapeHtml(e.message)}</div>`;
    updateSelectedPlSummary();
  }
}

function renderAccountPlaylistsList() {
  const wrap = document.getElementById('accountPlaylistsWrap');
  const plat = state.mergePlatform || 'netease';
  const q = (document.getElementById('accPlSearch')?.value || '').trim().toLowerCase();
  const items = state.accountPlaylists.filter((pl) => !q || (pl.name || '').toLowerCase().includes(q));
  if (!items.length) {
    wrap.innerHTML = '<div class="empty-state">没有匹配的歌单</div>';
    updateSelectedPlSummary();
    return;
  }
  wrap.innerHTML = items.map((pl) => {
    const key = formatMergeSelectionKey(plat, pl.id);
    const checked = state.selectedMergePlaylists.has(key);
    const badges = [renderPlatformBadge({ platform: plat })];
    if (pl.is_liked) badges.push('<span class="badge-mini badge-grey">我喜欢</span>');
    if (pl.is_tool_generated) badges.push('<span class="badge-mini badge-lock">工具生成</span>');
    if (pl.is_owner === false) badges.push('<span class="badge-mini badge-dust">收藏</span>');
    if (pl.privacy === 10) badges.push('<span class="badge-mini badge-vip">隐私</span>');
    return `
      <label class="list-row" style="cursor:pointer;">
        <div style="display:flex;align-items:center;gap:10px;min-width:0;">
          <input type="checkbox" class="acc-pl-cb" value="${escapeHtml(key)}" data-id="${escapeHtml(String(pl.id))}" data-owner="${pl.is_owner !== false}" data-tool="${!!pl.is_tool_generated}" ${checked ? 'checked' : ''} onchange="onToggleMergePlaylist('${escapeJs(key)}', this.checked)" />
          <div style="min-width:0;">
            <div style="font-weight:500;">${escapeHtml(pl.name)}${badges.join('')}</div>
            <div class="song-sub tnum">ID ${escapeHtml(String(pl.id))}${pl.creator_name && pl.is_owner === false ? ` · ${escapeHtml(pl.creator_name)}` : ''}</div>
          </div>
        </div>
        <span class="tnum" style="font-size:12.5px;color:var(--ink-muted);white-space:nowrap;">${pl.trackCount} 首</span>
      </label>`;
  }).join('');
  updateSelectedPlSummary();
}

function onToggleMergePlaylist(key, checked) {
  const plat = state.mergePlatform || 'netease';
  if (checked) {
    const found = state.accountPlaylists.find((p) => formatMergeSelectionKey(plat, p.id) === key);
    state.selectedMergePlaylists.set(key, {
      input: key,
      id: found ? found.id : key,
      name: found ? found.name : key,
      trackCount: found ? (found.trackCount || 0) : 0,
      platform: plat,
    });
  } else {
    state.selectedMergePlaylists.delete(key);
  }
  updateMergePlatTabButtons();
  updateSelectedPlSummary();
}

function selectAllSourcePlaylists() {
  const plat = state.mergePlatform || 'netease';
  state.accountPlaylists.forEach((pl) => {
    const key = formatMergeSelectionKey(plat, pl.id);
    if (pl.is_owner !== false && !pl.is_tool_generated && (pl.trackCount || 0) > 0) {
      state.selectedMergePlaylists.set(key, {
        input: key,
        id: pl.id,
        name: pl.name,
        trackCount: pl.trackCount || 0,
        platform: plat,
      });
    }
  });
  renderAccountPlaylistsList();
  updateMergePlatTabButtons();
}

function toggleAllAccountPlaylists(flag) {
  if (!flag) {
    state.selectedMergePlaylists.clear();
  }
  renderAccountPlaylistsList();
  updateMergePlatTabButtons();
}

function updateSelectedPlSummary() {
  const entries = [...state.selectedMergePlaylists.values()];
  const total = entries.reduce((acc, item) => acc + (item.trackCount || 0), 0);
  const plats = [...new Set(entries.map((x) => PLAT_META[x.platform]?.short || x.platform))];
  const platSuffix = plats.length > 1 ? ` · 跨平台（${plats.join('+')}）` : '';
  const el = document.getElementById('selectedPlSummary');
  if (el) el.textContent = `已选 ${entries.length} 个歌单（约 ${total} 首${platSuffix}）`;
}

async function executeMerge() {
  let inputs = [];
  if (state.mergeTab === 'account') {
    inputs = [...state.selectedMergePlaylists.keys()];
    if (!inputs.length) { showToast('请至少勾选一个歌单'); return; }
  } else {
    inputs = document.getElementById('mergeLinksInput').value.trim().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!inputs.length) { showToast('请至少粘贴一条链接或 ID'); return; }
  }
  const btn = document.getElementById('doMergeBtn');
  btn.disabled = true;
  btn.textContent = '载入并整理中...';
  try {
    const res = await api('/api/playlists/merge', {
      method: 'POST',
      body: JSON.stringify({
        playlist_inputs: inputs,
        merge_name: document.getElementById('mergeCustomName')?.value.trim() || null,
        use_llm: document.getElementById('mergeUseLlm').checked,
        platform: state.mergePlatform || 'netease',
      }),
    });
    closeModal('mergeModal');
    showToast(`整理完成：共 ${res.total_songs} 首${res.dedup_removed_count ? `（已去重 ${res.dedup_removed_count} 首）` : ''}`);
    state.filters = createEmptyFilters();
    syncSimpleFilterControls();
    await loadOverview();
    switchView('library');
    await loadSongs(1);
  } catch (e) {
    showToast('载入失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '载入并自动整理';
  }
}

async function refreshCurrentSource() {
  const btn = document.getElementById('refreshSourceBtn');
  btn.disabled = true;
  btn.textContent = '刷新中';
  try {
    const res = await api('/api/playlist/refresh', { method: 'POST', body: JSON.stringify({}) });
    showToast(`已刷新「${res.playlist_name}」，共 ${res.total_songs} 首（新增 ${res.new_songs} 首）`);
    await loadOverview();
    await loadSongs(1);
  } catch (e) {
    showToast('刷新失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '刷新';
  }
}

async function onboardImport() {
  const parts = document.getElementById('onboardInput').value.trim().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) { showToast('请先粘贴歌单链接或 ID'); return; }
  const btn = document.getElementById('onboardImportBtn');
  btn.disabled = true;
  btn.textContent = '正在解析...';
  try {
    const res = await api('/api/playlists/merge', {
      method: 'POST',
      body: JSON.stringify({ playlist_inputs: parts }),
    });
    showToast(`导入成功：「${res.playlist_name}」共 ${res.total_songs} 首`);
    await loadOverview();
    await loadSongs(1);
  } catch (e) {
    showToast('导入失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '解析并整理';
  }
}

async function loadMyLikedPlaylist() {
  const plat = getPreferredLoggedInPlatform('netease');
  if (!ensureLoggedIn(plat)) return;
  const btn = document.getElementById('loadMyLikedBtn');
  if (btn) { btn.disabled = true; btn.textContent = '拉取中...'; }
  try {
    const res = await api(`/api/playlist/load_my_liked?platform=${encodeURIComponent(plat)}`, { method: 'POST' });
    showToast(`已载入「${res.playlist_name}」共 ${res.total_songs} 首`);
    await loadOverview();
    await loadSongs(1);
  } catch (e) {
    showToast('载入失败：' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '一键导入「我喜欢的音乐」'; }
  }
}

/* ---------- 同步弹窗（三平台同步 + Move/Copy + 曲目级 Diff + 一键复制文字导入兜底） ---------- */
function ensureLoggedIn(plat = null) {
  const target = plat || getPreferredLoggedInPlatform('netease');
  if (isPlatformLoggedIn(target)) return true;
  const meta = PLAT_META[target] || PLAT_META.netease;
  showToast(`请先登录 ${meta.name}`);
  openQrModal(target);
  return false;
}

function closeSyncModal() {
  if (state.syncTimer) { clearInterval(state.syncTimer); state.syncTimer = null; }
  closeModal('syncModal');
}

async function openSyncModal() {
  state.syncPlatform = getPreferredLoggedInPlatform(state.syncPlatform);
  state.syncPrivacy = (state.overview && state.overview.default_privacy !== false);
  state.syncNameDrafts = {};
  openModal('syncModal');
  await refreshSyncPreview();
}

function captureSyncNameDrafts() {
  document.querySelectorAll('.sync-name-input').forEach((inp) => {
    const bid = inp.getAttribute('data-bucket-id');
    const val = inp.value.trim();
    if (bid && val) state.syncNameDrafts[bid] = val;
  });
}

function buildSyncControlsBarHtml() {
  const platOpts = PLAT_ORDER.map((p) => {
    const logged = isPlatformLoggedIn(p);
    return `<option value="${p}" ${state.syncPlatform === p ? 'selected' : ''}>同步到：${escapeHtml(PLAT_META[p].name)}${logged ? '' : '（未登录）'}</option>`;
  }).join('');
  return `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--divider);">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <select class="compact-select" style="font-weight:600;" onchange="setSyncPlatform(this.value)" aria-label="同步目标平台">
          ${platOpts}
        </select>
        <div class="seg-tabs">
          <button class="seg-btn ${state.syncMode === 'copy' ? 'active' : ''}" onclick="setSyncMode('copy')">复制增量（只加不删）</button>
          <button class="seg-btn ${state.syncMode === 'move' ? 'active' : ''}" onclick="setSyncMode('move')">移动对齐（移出改类旧歌）</button>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <select class="compact-select" onchange="setSyncSort(this.value)">
          <option value="recent" ${state.syncSort === 'recent' ? 'selected' : ''}>原歌单顺序</option>
          <option value="shuffle" ${state.syncSort === 'shuffle' ? 'selected' : ''}>打散同歌手洗牌</option>
          <option value="pop" ${state.syncSort === 'pop' ? 'selected' : ''}>按热度</option>
          <option value="dust" ${state.syncSort === 'dust' ? 'selected' : ''}>沉底优先</option>
        </select>
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;cursor:pointer;">
          <input type="checkbox" ${state.syncPrivacy ? 'checked' : ''} onchange="setSyncPrivacy(this.checked)" /> 隐私歌单
        </label>
      </div>
    </div>`;
}

async function refreshSyncPreview() {
  captureSyncNameDrafts();
  const plat = state.syncPlatform || 'netease';
  const meta = PLAT_META[plat] || PLAT_META.netease;
  const titleEl = document.getElementById('syncModalTitle');
  if (titleEl) titleEl.textContent = `同步分类歌单到 ${meta.name}`;

  const body = document.getElementById('syncModalBody');
  const btn = document.getElementById('confirmSyncBtn');
  const selWrap = document.getElementById('syncSelectAllWrap');
  btn.disabled = true;
  selWrap.style.display = 'none';

  const controlsHtml = buildSyncControlsBarHtml();
  if (!isPlatformLoggedIn(plat)) {
    state.syncPlan = [];
    body.innerHTML = controlsHtml + `
      <div class="empty-state">
        尚未连接 ${escapeHtml(meta.name)} 账号。<br/>
        你可以先登录直接写入账号歌单，或点击下方「复制歌单文本（去 App 文字导入）」零登录导入。<br/>
        <button class="btn btn-sm btn-brand" style="margin-top:12px;" onclick="closeSyncModal(); openQrModal('${plat}');">去连接 ${escapeHtml(meta.name)}</button>
      </div>`;
    return;
  }

  body.innerHTML = controlsHtml + `<div class="empty-state">正在比对你的 ${escapeHtml(meta.name)} 账号歌单并匹配曲目，请稍候...</div>`;

  try {
    const url = `/api/sync/preview?platform=${encodeURIComponent(plat)}&privacy=${state.syncPrivacy}&mode=${encodeURIComponent(state.syncMode)}&sort=${encodeURIComponent(state.syncSort)}`;
    const data = await api(url);
    state.syncPlan = data.plan || [];

    const rowsHtml = state.syncPlan.map((p, idx) => {
      if (p.blocked) {
        return `
          <div class="sync-plan-item blocked">
            <div class="sync-plan-top">
              <div>
                <strong style="color:var(--brand-ink);">${escapeHtml(p.name)}</strong>
                <div style="font-size:12px;color:var(--brand-ink);">${escapeHtml(p.block_reason)}</div>
              </div>
              <span class="badge-mini badge-grey">已拦截</span>
            </div>
          </div>`;
      }
      const hasDiff = (p.to_add_songs && p.to_add_songs.length) || (p.to_remove_songs && p.to_remove_songs.length);
      const diffHtml = hasDiff ? `
        <div class="sync-diff-body" id="diffBody_${idx}">
          ${(p.to_add_songs || []).map((s) => `<div class="diff-line diff-add"><span>+</span><span>${escapeHtml(s.name)} - ${escapeHtml(s.artists)}</span></div>`).join('')}
          ${(p.to_remove_songs || []).map((s) => `<div class="diff-line diff-del"><span>-</span><span>${escapeHtml(s.name)} - ${escapeHtml(s.artists)}</span></div>`).join('')}
        </div>` : '';

      const matchNote = typeof p.matched_count === 'number'
        ? ` · 匹配 ${p.matched_count}/${p.target_total} 首${p.unmatched_count > 0 ? `（未匹配 ${p.unmatched_count} 首）` : ''}`
        : '';

      return `
        <div class="sync-plan-item">
          <div class="sync-plan-top">
            <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;">
              <input type="checkbox" class="sync-bucket-cb" value="${escapeHtml(p.bucket_id)}" checked onchange="updateSyncSelectAllState()" />
              <div style="flex:1;min-width:0;">
                <input type="text" class="sync-name-input" data-bucket-id="${escapeHtml(p.bucket_id)}" value="${escapeHtml(state.syncNameDrafts[p.bucket_id] || p.name)}" oninput="state.syncNameDrafts['${escapeJs(p.bucket_id)}']=this.value.trim()"
                  style="width:100%;max-width:240px;height:29px;padding:0 8px;border:1px solid var(--border);border-radius:6px;font-size:13.5px;font-weight:600;" />
                <div style="font-size:12px;color:var(--ink-muted);margin-top:2px;">
                  ${p.action === 'create' ? (state.syncPrivacy ? '将新建隐私歌单' : '将新建公开歌单') : `复用已有歌单（现有 ${p.existing_count} 首）`}${escapeHtml(matchNote)}
                </div>
              </div>
            </div>
            <div style="text-align:right;font-size:12.5px;white-space:nowrap;">
              <div>
                <span style="color:var(--ok-ink);font-weight:600;">+${p.will_add}</span>
                ${p.will_remove > 0 ? `<span style="color:var(--brand-ink);font-weight:600;margin-left:6px;">-${p.will_remove}</span>` : ''}
                <span style="color:var(--ink-muted);margin-left:6px;">跳过 ${p.will_skip}</span>
              </div>
              ${hasDiff ? `<button class="btn btn-xs btn-ghost" style="margin-top:2px;" onclick="toggleDiffBody(${idx}, this)">展开曲目差异</button>` : ''}
            </div>
          </div>
          ${diffHtml}
        </div>`;
    }).join('');

    body.innerHTML = buildSyncControlsBarHtml() + rowsHtml +
      `<p style="margin:8px 0 0;font-size:12px;color:var(--ink-muted);">各平台的「我喜欢 / 默认收藏」原歌单绝不会被修改；也可随时点击下方「复制歌单文本」到手机 App 文字导入。</p>`;
    selWrap.style.display = state.syncPlan.some((p) => !p.blocked) ? 'inline-flex' : 'none';
    updateSyncSelectAllState();
  } catch (e) {
    body.innerHTML = buildSyncControlsBarHtml() + `<div class="empty-state">预览失败：${escapeHtml(e.message)}</div>`;
  }
}

function setSyncPlatform(plat) { state.syncPlatform = plat; refreshSyncPreview(); }
function setSyncMode(mode) { state.syncMode = mode; refreshSyncPreview(); }
function setSyncSort(sort) { state.syncSort = sort; refreshSyncPreview(); }
function setSyncPrivacy(flag) { state.syncPrivacy = flag; refreshSyncPreview(); }

async function copySelectedBucketsTextForImport() {
  try {
    const checkedBoxes = [...document.querySelectorAll('.sync-bucket-cb:checked:not(:disabled)')];
    const allBuckets = (state.overview && state.overview.buckets) || [];
    let targetIds = checkedBoxes.map((el) => el.value);
    if (!targetIds.length) {
      targetIds = allBuckets.filter((b) => (b.count || 0) > 0).map((b) => b.id);
    }
    if (!targetIds.length) {
      showToast('当前没有可导出的分类曲目');
      return;
    }
    if (targetIds.length === 1) {
      const bid = targetIds[0];
      const bObj = allBuckets.find((b) => b.id === bid);
      const res = await fetch(`/api/export/${encodeURIComponent(bid)}`);
      const txt = (await res.text()).trim();
      if (!txt) {
        showToast('该分类下暂无歌曲');
        return;
      }
      await navigator.clipboard.writeText(txt);
      showToast(`已复制「${bObj ? bObj.name : bid}」歌单文本，可直接去音乐 App 文字导入`);
      return;
    }

    const blocks = [];
    for (const bid of targetIds) {
      const bObj = allBuckets.find((b) => b.id === bid);
      const customName = state.syncNameDrafts[bid] || (bObj ? bObj.name : bid);
      const res = await fetch(`/api/export/${encodeURIComponent(bid)}`);
      const txt = (await res.text()).trim();
      if (txt) {
        blocks.push(`【${customName}】\n${txt}`);
      }
    }
    if (!blocks.length) {
      showToast('所选分类下暂无歌曲');
      return;
    }
    await navigator.clipboard.writeText(blocks.join('\n\n'));
    showToast(`已复制 ${blocks.length} 个分类歌单文本，可粘贴到 QQ 音乐 / 酷狗 / 网易云 App 文字导入`);
  } catch (e) {
    showToast('复制失败：' + e.message);
  }
}

function toggleDiffBody(idx, btn) {
  const el = document.getElementById(`diffBody_${idx}`);
  if (!el) return;
  const open = el.classList.toggle('show');
  btn.textContent = open ? '收起曲目差异' : '展开曲目差异';
}

function toggleSyncSelectAll(checked) {
  document.querySelectorAll('.sync-bucket-cb:not(:disabled)').forEach((el) => { el.checked = checked; });
  updateSyncSelectAllState();
}

function updateSyncSelectAllState() {
  const enabled = [...document.querySelectorAll('.sync-bucket-cb:not(:disabled)')];
  const checked = enabled.filter((el) => el.checked).length;
  const allCb = document.getElementById('syncSelectAllCb');
  allCb.checked = enabled.length > 0 && checked === enabled.length;
  allCb.indeterminate = checked > 0 && checked < enabled.length;
  document.getElementById('syncSelectAllLabel').textContent = `已选 ${checked}/${enabled.length} 个`;
  document.getElementById('confirmSyncBtn').disabled = checked === 0;
}

async function executeSync() {
  const plat = state.syncPlatform || 'netease';
  if (!ensureLoggedIn(plat)) return;
  const checked = [...document.querySelectorAll('.sync-bucket-cb:checked:not(:disabled)')].map((el) => el.value);
  if (!checked.length) return;
  if (state.syncMode === 'move') {
    const checkedSet = new Set(checked);
    const totalRemove = (state.syncPlan || [])
      .filter((p) => !p.blocked && checkedSet.has(p.bucket_id))
      .reduce((acc, p) => acc + (p.will_remove || 0), 0);
    if (totalRemove > 0) {
      const ok = window.confirm(
        `移动对齐模式将从已选目标歌单中移出共 ${totalRemove} 首不在当前分类里的旧歌（原「我喜欢」不受影响），确认继续吗？`
      );
      if (!ok) return;
    }
  }
  const nameOverrides = {};
  document.querySelectorAll('.sync-name-input').forEach((inp) => {
    const bid = inp.getAttribute('data-bucket-id');
    const val = inp.value.trim();
    if (bid && val) nameOverrides[bid] = val;
  });
  document.getElementById('confirmSyncBtn').disabled = true;
  document.getElementById('syncSelectAllWrap').style.display = 'none';
  try {
    await api('/api/sync/execute', {
      method: 'POST',
      body: JSON.stringify({
        privacy: state.syncPrivacy,
        bucket_ids: checked,
        name_overrides: nameOverrides,
        mode: state.syncMode,
        sort: state.syncSort,
        platform: plat,
      }),
    });
    pollSyncProgress();
  } catch (e) {
    showToast('启动同步失败：' + e.message);
    document.getElementById('confirmSyncBtn').disabled = false;
  }
}

function pollSyncProgress() {
  if (state.syncTimer) { clearInterval(state.syncTimer); state.syncTimer = null; }
  const body = document.getElementById('syncModalBody');
  const tick = async () => {
    try {
      const st = await api('/api/sync/status');
      const total = st.total_buckets || 1;
      const pct = Math.round((st.done_buckets / total) * 100);
      const platName = (PLAT_META[st.platform] || PLAT_META.netease).name;
      const rows = (st.results || []).map((r) => {
        const unm = r.unmatched_count ? ` · 未匹配 ${r.unmatched_count}` : '';
        return `
        <div class="list-row" style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;margin-bottom:8px;">
          <div><strong>${escapeHtml(r.name)}</strong> <span class="badge-mini badge-dust">${escapeHtml(r.action)}</span></div>
          <div class="tnum" style="font-size:12.5px;">+${r.added || 0}${r.removed ? ` / -${r.removed}` : ''} · 跳过 ${r.skipped || 0}${escapeHtml(unm)}
            ${(r.errors && r.errors.length) ? `<div style="color:var(--brand-ink);">${escapeHtml(r.errors[0])}</div>` : ''}
          </div>
        </div>`;
      }).join('');
      body.innerHTML = `
        <div style="font-weight:600;font-size:14px;">
          ${st.running ? `正在同步至 ${escapeHtml(platName)}：${escapeHtml(st.current_bucket || '')}（${st.done_buckets}/${total}）` : (st.error ? '同步出错：' + escapeHtml(st.error) : `全部同步完成，打开 ${escapeHtml(platName)} 即可直接收听`)}
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${st.running ? Math.max(12, pct) : 100}%;"></div></div>
        ${rows}`;
      if (!st.running) {
        clearInterval(state.syncTimer);
        state.syncTimer = null;
        if (!st.error) showToast('同步完成');
      }
    } catch (err) {
      clearInterval(state.syncTimer);
      state.syncTimer = null;
      body.innerHTML = `<div class="empty-state">状态获取失败：${escapeHtml(err.message)}</div>`;
    }
  };
  tick();
  state.syncTimer = setInterval(tick, 1200);
}

/* ---------- 筛选结果导出与自定义同步 ---------- */
function buildComboLabel() {
  const f = state.filters;
  const parts = [...f.languages, ...f.moods, ...f.genres, ...f.tags];
  if (f.artist) parts.push(f.artist);
  return parts.length ? parts.slice(0, 3).join(' · ') : '自选组合';
}

function openCustomSyncModal(defaultMode = 'append') {
  const pEl = document.getElementById('customTargetPlatform');
  if (pEl) pEl.value = getPreferredLoggedInPlatform(pEl.value || 'netease');
  document.getElementById('customSyncSummary').innerHTML =
    `当前筛选组合：<strong>${escapeHtml(buildComboLabel())}</strong>（共 <strong>${state.totalMatched}</strong> 首）。`;
  document.getElementById('customSyncMode').value = defaultMode;
  onCustomModeChange();
  openModal('customSyncModal');
}

function onCustomModeChange() {
  const mode = document.getElementById('customSyncMode').value;
  document.getElementById('customPlaylistName').value = mode === 'replace' ? '随心听' : buildComboLabel();
}

async function executeCustomSync() {
  const plat = document.getElementById('customTargetPlatform')?.value || 'netease';
  if (!ensureLoggedIn(plat)) return;
  const playlistName = document.getElementById('customPlaylistName').value.trim() || '随心听';
  const mode = document.getElementById('customSyncMode').value;
  if (mode === 'replace' && playlistName !== '随心听') {
    if (!window.confirm(`替换更新「${playlistName}」会移除不在当前筛选里的旧歌，确认继续吗？`)) return;
  }
  const btn = document.getElementById('doCustomSyncBtn');
  btn.disabled = true;
  try {
    await api('/api/sync/custom', {
      method: 'POST',
      body: JSON.stringify({
        playlist_name: playlistName,
        mode,
        privacy: document.getElementById('customPrivacyCheck').checked,
        sort: document.getElementById('customSyncSort').value,
        platform: plat,
        ...buildFilterPayloadObject(),
      }),
    });
    closeModal('customSyncModal');
    openModal('syncModal');
    document.getElementById('confirmSyncBtn').disabled = true;
    document.getElementById('syncSelectAllWrap').style.display = 'none';
    pollSyncProgress();
  } catch (e) {
    showToast('同步失败：' + e.message);
  } finally {
    btn.disabled = false;
  }
}

async function copyFilteredText() {
  try {
    const res = await fetch('/api/export_filtered?' + buildSongQueryParams().toString());
    await navigator.clipboard.writeText(await res.text());
    showToast(`已复制 ${state.totalMatched} 首歌曲纯文本`);
  } catch (e) {
    showToast('复制失败：' + e.message);
  }
}

async function copyBucketText(bucketId) {
  try {
    const bucket = (state.overview?.buckets || []).find((b) => b.id === bucketId);
    const res = await fetch(`/api/export/${encodeURIComponent(bucketId)}`);
    await navigator.clipboard.writeText(await res.text());
    showToast(`已复制「${bucket ? bucket.name : bucketId}」纯文本`);
  } catch (e) {
    showToast('复制失败：' + e.message);
  }
}

/* ---------- 分类设置与 AI / Agent 精分 ---------- */
function openSettingsModal(tab = 'buckets') {
  if (!state.overview) return;
  state.editorBuckets = JSON.parse(JSON.stringify(state.overview.buckets || []));
  renderBucketEditor();
  document.getElementById('defaultPrivacyCheck').checked = state.overview.default_privacy !== false;
  document.getElementById('llmEnabled').checked = !!(state.overview.llm && state.overview.llm.enabled);
  document.getElementById('llmBaseUrl').value = (state.overview.llm && state.overview.llm.base_url) || 'https://api.deepseek.com/v1';
  document.getElementById('llmModel').value = (state.overview.llm && state.overview.llm.model) || 'deepseek-chat';
  document.getElementById('llmApiKey').value = '';
  updateAgentRefinePanel();
  updateWikiPanel(state.overview.wiki_progress);
  switchSettingsTab(tab);
  openModal('settingsModal');
}

function switchSettingsTab(tab) {
  state.settingsTab = tab;
  const isB = tab === 'buckets';
  document.getElementById('setTabBuckets').style.display = isB ? 'block' : 'none';
  document.getElementById('setTabAi').style.display = isB ? 'none' : 'block';
  document.getElementById('setTabBucketsBtn').classList.toggle('active', isB);
  document.getElementById('setTabAiBtn').classList.toggle('active', !isB);
}

function renderBucketEditor() {
  const wrap = document.getElementById('bucketEditorList');
  wrap.innerHTML = state.editorBuckets.map((b, idx) => {
    const r = b.rules || {};
    return `
      <div class="bucket-editor-row" data-idx="${idx}">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="bucket-dot" style="background-color:${escapeHtml(b.color || SOFT_PALETTE[idx % SOFT_PALETTE.length])};"></span>
          <input type="text" class="be-name" value="${escapeHtml(b.name)}" placeholder="分类名" style="width:155px;height:30px;padding:0 8px;border:1px solid var(--border-strong);border-radius:7px;font-size:13px;" />
          <input type="text" class="be-desc" value="${escapeHtml(b.description || '')}" placeholder="简短说明" style="flex:1;min-width:150px;height:30px;padding:0 8px;border:1px solid var(--border);border-radius:7px;font-size:12.5px;" />
          <label style="font-size:12px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;white-space:nowrap;" title="当一首歌不符合其他分类的条件时，会自动归入这个歌单">
            <input type="checkbox" class="be-fallback" ${r.fallback ? 'checked' : ''} /> 默认归类
          </label>
          <button class="btn btn-xs btn-danger-text" onclick="removeEditorBucket(${idx})">删除</button>
        </div>
        <div class="rule-grid">
          <input type="text" class="be-langs" value="${escapeHtml((r.languages || []).join(','))}" placeholder="语种（逗号隔开，如 粤语,日语）" style="height:28px;padding:0 8px;border:1px solid var(--border);border-radius:6px;font-size:12px;" />
          <input type="text" class="be-moods" value="${escapeHtml((r.moods || []).join(','))}" placeholder="情绪（如 暗黑氛围,轻快日常）" style="height:28px;padding:0 8px;border:1px solid var(--border);border-radius:6px;font-size:12px;" />
          <input type="text" class="be-genres" value="${escapeHtml((r.genres || []).join(','))}" placeholder="曲风（如 摇滚与乐队,R&B与灵魂）" style="height:28px;padding:0 8px;border:1px solid var(--border);border-radius:6px;font-size:12px;" />
          <input type="text" class="be-kws" value="${escapeHtml((r.keywords || []).join(','))}" placeholder="关键词 / 歌手（如 周杰伦,原神）" style="height:28px;padding:0 8px;border:1px solid var(--border);border-radius:6px;font-size:12px;" />
        </div>
      </div>`;
  }).join('');
}

function syncEditorFromDom() {
  const split = (s) => s.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  const cards = [...document.querySelectorAll('#bucketEditorList .bucket-editor-row')];
  state.editorBuckets = cards.map((card, i) => {
    const old = state.editorBuckets[i] || {};
    const langs = split(card.querySelector('.be-langs').value);
    const moods = split(card.querySelector('.be-moods').value);
    const genres = split(card.querySelector('.be-genres').value);
    const kws = split(card.querySelector('.be-kws').value);
    return {
      id: old.id || `custom_${Date.now()}_${i}`,
      name: card.querySelector('.be-name').value.trim() || `分类${i + 1}`,
      color: old.color || SOFT_PALETTE[i % SOFT_PALETTE.length],
      description: card.querySelector('.be-desc').value.trim(),
      rules: {
        languages: langs.length ? langs : null,
        moods: moods.length ? moods : null,
        genres: genres.length ? genres : null,
        tags: (old.rules && old.rules.tags) || null,
        keywords: kws.length ? kws : null,
        fallback: card.querySelector('.be-fallback').checked,
      },
    };
  });
}

function addCustomBucketRow() {
  syncEditorFromDom();
  const idx = state.editorBuckets.length;
  state.editorBuckets.push({
    id: `custom_${Date.now()}`,
    name: `新分类 ${idx + 1}`,
    color: SOFT_PALETTE[idx % SOFT_PALETTE.length],
    description: '',
    rules: {},
  });
  renderBucketEditor();
}

function removeEditorBucket(idx) {
  syncEditorFromDom();
  if (state.editorBuckets.length <= 1) { showToast('至少需要保留 1 个分类'); return; }
  state.editorBuckets.splice(idx, 1);
  renderBucketEditor();
}

async function saveSettings() {
  syncEditorFromDom();
  try {
    await api('/api/config/buckets', {
      method: 'POST',
      body: JSON.stringify({
        default_privacy: document.getElementById('defaultPrivacyCheck').checked,
        scheme_name: `自定义 ${state.editorBuckets.length} 分法`,
        template_id: 'custom',
        buckets: state.editorBuckets,
        reclassify: true,
      }),
    });
    await api('/api/config/llm', {
      method: 'POST',
      body: JSON.stringify({
        enabled: document.getElementById('llmEnabled').checked,
        base_url: document.getElementById('llmBaseUrl').value,
        model: document.getElementById('llmModel').value,
        api_key: document.getElementById('llmApiKey').value,
      }),
    });
    closeModal('settingsModal');
    state.filters.bucket = 'all';
    showToast('已保存设置并重新归类');
    await loadOverview();
    await loadSongs(1);
  } catch (e) {
    showToast('保存失败：' + e.message);
  }
}

function updateAgentRefinePanel() {
  const data = state.overview;
  if (!data) return;
  const prog = data.agent_progress || {
    total_unlocked: 0,
    ai_refined_count: 0,
    unrefined_count: data.low_confidence_count || 0,
    low_confidence_count: data.low_confidence_count || 0,
    unlocked_review_count: 0,
  };
  const scopeSel = document.getElementById('agentScopeSelect');
  const localScopeSel = document.getElementById('agentLocalScopeSelect');
  if (scopeSel || localScopeSel) {
    const prevVal = (localScopeSel && localScopeSel.value) || (scopeSel && scopeSel.value) || 'unrefined';
    const baseOpts = [
      { value: 'unrefined', label: `全部未精分（${prog.unrefined_count} 首，自动续批）` },
      { value: 'low_confidence', label: `不太确定 / 待复核（${prog.low_confidence_count} 首）` },
      { value: 'unlocked_review', label: `仅解锁待 AI 复核（${prog.unlocked_review_count} 首）` },
      { value: 'all_unlocked', label: `全部未锁定（${prog.total_unlocked} 首，含已精分）` },
    ];
    const bucketOpts = (data.buckets || []).map((b) => ({
      value: `bucket:${b.id}`,
      label: `分类「${b.name}」（${b.count} 首）`,
    }));
    const html = [...baseOpts, ...bucketOpts]
      .map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`)
      .join('');
    [scopeSel, localScopeSel].forEach((sel) => {
      if (!sel) return;
      sel.innerHTML = html;
      if ([...sel.options].some((o) => o.value === prevVal)) sel.value = prevVal;
    });
  }

  const badge = document.getElementById('agentCandidateBadge');
  if (badge) badge.textContent = `未精分 ${prog.unrefined_count} / ${prog.total_unlocked} 首`;
  const sumEl = document.getElementById('agentProgressSummary');
  if (sumEl) {
    sumEl.textContent = `已 AI 精分 ${prog.ai_refined_count} 首 · 未精分 ${prog.unrefined_count} 首 · 已解锁待复核 ${prog.unlocked_review_count} 首`;
  }
  const fillEl = document.getElementById('agentProgressFill');
  if (fillEl) {
    const pct = prog.total_unlocked > 0 ? Math.round((prog.ai_refined_count / prog.total_unlocked) * 100) : 0;
    fillEl.style.width = `${pct}%`;
  }
  onAgentExportOptionChange();
  updateLocalAgentPreview();
}

function switchAgentMode(mode) {
  state.agentMode = mode === 'web' ? 'web' : 'local';
  const isLocal = state.agentMode === 'local';
  const localBox = document.getElementById('agentModeLocal');
  const webBox = document.getElementById('agentModeWeb');
  const localBtn = document.getElementById('agentModeLocalBtn');
  const webBtn = document.getElementById('agentModeWebBtn');
  if (localBox) localBox.style.display = isLocal ? 'block' : 'none';
  if (webBox) webBox.style.display = isLocal ? 'none' : 'block';
  if (localBtn) localBtn.classList.toggle('active', isLocal);
  if (webBtn) webBtn.classList.toggle('active', !isLocal);
  if (isLocal) updateLocalAgentPreview();
}

function onLocalAgentScopeChange() {
  const localSel = document.getElementById('agentLocalScopeSelect');
  const webSel = document.getElementById('agentScopeSelect');
  if (localSel && webSel) {
    webSel.value = localSel.value;
    onAgentExportOptionChange();
  }
  updateLocalAgentPreview();
}

function buildLocalAgentInstruction() {
  const scope = document.getElementById('agentLocalScopeSelect')?.value
    || document.getElementById('agentScopeSelect')?.value
    || 'unrefined';
  const count = getEstimatedScopeTotal(scope);
  const wp = state.overview?.wiki_progress;
  const wikiStep = wp && wp.missing_count > 0
    ? '先运行 scripts/agent_classify.py wiki 补全网易云官方音乐百科缓存，再'
    : '';
  const scopeDescMap = {
    unrefined: '全部尚未精分的未锁定歌曲',
    low_confidence: '不太确定与已解锁待复核的歌曲',
    unlocked_review: '手动解锁 / 暂存待复核的歌曲',
    all_unlocked: '全部未锁定歌曲',
  };
  let scopeDesc = scopeDescMap[scope] || '指定范围的未锁定歌曲';
  if (scope.startsWith('bucket:')) {
    const bid = scope.slice(7);
    const b = (state.overview?.buckets || []).find((x) => x.id === bid);
    scopeDesc = `分类「${b ? b.name : bid}」内的未锁定歌曲`;
  }
  return `请直接用你自己的模型自动帮我精分当前歌单：${wikiStep}循环调用 scripts/agent_classify.py export --scope ${scope} --limit 80，分批完成「${scopeDesc}」（当前约 ${count} 首）的四维语义分类，并用 scripts/agent_classify.py apply 自动写回，直到全部处理完成并汇报结果。`;
}

function updateLocalAgentPreview() {
  const el = document.getElementById('agentLocalCmdPreview');
  if (!el) return;
  el.textContent = buildLocalAgentInstruction();
}

async function copyLocalAgentInstruction() {
  try {
    const text = buildLocalAgentInstruction();
    await navigator.clipboard.writeText(text);
    showToast('已复制一键指令，发给 Antigravity / Codex / Claude Code 即可全自动精分');
  } catch (e) {
    showToast('复制失败：' + e.message);
  }
}

async function refreshAgentProgress() {
  try {
    await loadOverview();
    await loadSongs(state.page);
    showToast('已刷新最新精分与百科进度');
  } catch (e) {
    showToast('刷新失败：' + e.message);
  }
}

function getEstimatedScopeTotal(scope) {
  const data = state.overview;
  if (!data) return 0;
  const prog = data.agent_progress || {};
  if (scope === 'unrefined') return prog.unrefined_count || 0;
  if (scope === 'low_confidence') return prog.low_confidence_count || 0;
  if (scope === 'unlocked_review') return prog.unlocked_review_count || 0;
  if (scope === 'all_unlocked') return prog.total_unlocked || 0;
  if (scope.startsWith('bucket:')) {
    const bid = scope.slice(7);
    const b = (data.buckets || []).find((x) => x.id === bid);
    return b ? b.count : 0;
  }
  return prog.total_unlocked || 0;
}

function onAgentExportOptionChange() {
  const scopeSel = document.getElementById('agentScopeSelect');
  const limitSel = document.getElementById('agentLimitSelect');
  const batchSel = document.getElementById('agentBatchSelect');
  if (!scopeSel || !limitSel || !batchSel) return;
  const scope = scopeSel.value || 'unrefined';
  const localSel = document.getElementById('agentLocalScopeSelect');
  if (localSel && localSel.value !== scope) localSel.value = scope;
  updateLocalAgentPreview();
  const limit = Number(limitSel.value || 80);
  const total = getEstimatedScopeTotal(scope);
  const pages = Math.max(1, Math.ceil(total / limit));
  const prevOffset = Number(batchSel.value || 0);
  const opts = [];
  for (let p = 0; p < pages; p++) {
    const start = p * limit + 1;
    const end = Math.min((p + 1) * limit, total || limit);
    opts.push(`<option value="${p * limit}">第 ${p + 1} 批（${start}–${end}）</option>`);
  }
  batchSel.innerHTML = opts.join('');
  if (scope === 'unrefined') {
    batchSel.value = '0';
  } else if (prevOffset < total) {
    batchSel.value = String(prevOffset);
  }
}

function buildAgentPromptText(data) {
  return [
    '你是资深音乐编辑，请根据每首歌的歌名、歌手、专辑、年份、歌词摘要以及官方音乐百科（如有），逐首判断最准确的分类归属与四维标签。',
    '要求：',
    '1. bucket_id 必须从下方 buckets 列表中选择对应的 id；',
    '2. language / mood / genre 必须严格从 valid_enums 中选择；',
    '3. 请覆盖本次给出的全部曲目（共 ' + data.exported_count + ' 首），仅返回合法 JSON：',
    '{"items":[{"id":歌曲ID,"bucket_id":"...","language":"...","mood":"...","genre":"...","reason":"简短理由"}]}',
    '',
    JSON.stringify(data, null, 2),
  ].join('\n');
}

function updateWikiPanel(wp) {
  if (!wp) return;
  const total = wp.total_songs || 0;
  const cached = wp.cached_count || 0;
  const missing = wp.missing_count || 0;
  const running = !!wp.running;
  const pct = total > 0 ? Math.min(100, Math.round((cached / total) * 100)) : 0;

  const railPill = document.getElementById('wikiRailPill');
  if (railPill) {
    if (running) {
      railPill.textContent = `${pct}%`;
      railPill.style.display = 'inline-block';
    } else if (total > 0 && missing > 0) {
      railPill.textContent = `${cached}/${total}`;
      railPill.style.display = 'inline-block';
    } else if (total > 0 && missing === 0) {
      railPill.textContent = '已补全';
      railPill.style.display = 'inline-block';
    } else {
      railPill.style.display = 'none';
    }
  }

  const badge = document.getElementById('wikiCoverageBadge');
  if (badge) {
    badge.textContent = running
      ? `补全中 ${cached} / ${total} 首`
      : `已补全 ${cached} / ${total} 首（${pct}%）`;
  }
  const fill = document.getElementById('wikiProgressFill');
  if (fill) fill.style.width = `${pct}%`;

  const startBtn = document.getElementById('wikiEnrichStartBtn');
  const stopBtn = document.getElementById('wikiEnrichStopBtn');
  const hint = document.getElementById('wikiLiveHint');
  if (startBtn) {
    startBtn.disabled = running || total === 0;
    if (running) {
      startBtn.textContent = '正在后台补全...';
    } else if (missing === 0 && total > 0) {
      startBtn.textContent = '重新用官方百科校准未锁定歌曲';
    } else if (cached > 0 && missing > 0) {
      startBtn.textContent = `继续补全剩余 ${missing} 首官方百科`;
    } else {
      startBtn.textContent = '一键补全官方百科并优化分类';
    }
  }
  if (stopBtn) {
    stopBtn.style.display = running ? 'inline-flex' : 'none';
    if (!running) {
      stopBtn.disabled = false;
      stopBtn.textContent = '暂停';
    }
  }
  if (hint) {
    if (running) {
      const done = wp.done || 0;
      const taskTotal = wp.task_total || missing || total;
      hint.textContent = `本轮进度 ${done} / ${taskTotal} · 有效命中 ${wp.hit_count || 0} 首`;
    } else if (wp.error) {
      hint.textContent = `上次异常：${wp.error}`;
    } else if (wp.stopped && missing > 0) {
      hint.textContent = `已安全暂停，已保存 ${cached} 首，随时可断点继续`;
    } else if (total > 0 && missing === 0) {
      hint.textContent = `有效命中 ${wp.hit_count || 0} 首（再次整理无需重复拉取）`;
    } else if (missing > 0) {
      const estSec = Math.max(2, Math.round(missing * 0.08));
      hint.textContent = `约需 ${estSec} 秒，随时可暂停并保留进度`;
    } else {
      hint.textContent = '';
    }
  }
}

async function startWikiEnrich() {
  const startBtn = document.getElementById('wikiEnrichStartBtn');
  if (startBtn) startBtn.disabled = true;
  try {
    const res = await api('/api/wiki/enrich', {
      method: 'POST',
      body: JSON.stringify({ reclassify_unlocked: true, retry_empty: false }),
    });
    if (res.wiki_progress) updateWikiPanel(res.wiki_progress);
    if (res.already_cached) {
      showToast(`官方百科已全部补齐，已重新校准 ${res.reclassified || 0} 首未锁定歌曲`);
      await loadOverview();
      await loadSongs(state.page);
      return;
    }
    showToast(`已启动后台补全（待补全 ${res.total || 0} 首），可继续浏览曲库`);
    startWikiPolling();
  } catch (e) {
    showToast('启动官方百科补全失败：' + e.message);
    if (startBtn) startBtn.disabled = false;
  }
}

async function stopWikiEnrich() {
  const stopBtn = document.getElementById('wikiEnrichStopBtn');
  if (stopBtn) {
    stopBtn.disabled = true;
    stopBtn.textContent = '正在暂停...';
  }
  try {
    await api('/api/wiki/stop', { method: 'POST' });
  } catch (e) {
    showToast('暂停请求失败：' + e.message);
  }
}

function startWikiPolling() {
  if (state.wikiTimer) clearInterval(state.wikiTimer);
  state.wikiTimer = setInterval(async () => {
    try {
      const st = await api('/api/wiki/status');
      if (state.overview) state.overview.wiki_progress = st;
      updateWikiPanel(st);
      if (!st.running) {
        clearInterval(state.wikiTimer);
        state.wikiTimer = null;
        if (st.error) {
          showToast('官方百科补全异常：' + st.error);
        } else if (st.stopped) {
          showToast(`已暂停补全（已保存 ${st.cached_count} 首，已优化 ${st.reclassified || 0} 首分类）`);
        } else {
          showToast(`官方百科补全完成：命中 ${st.hit_count} 首，已优化 ${st.reclassified || 0} 首分类`);
        }
        await loadOverview();
        await loadSongs(state.page);
      }
    } catch (_) {
      clearInterval(state.wikiTimer);
      state.wikiTimer = null;
    }
  }, 1200);
}

function parseAgentJsonResponse(raw) {
  let text = String(raw || '').trim();
  // 去除 DeepSeek R1 等模型的 <think>...</think> 思考块
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // 优先提取 Markdown 代码块
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  try {
    return JSON.parse(text);
  } catch (_) {
    // 兜底提取最外层 JSON 数组或对象（按先出现的外层符号优先，容忍网页版 AI 回复前后的寒暄说明）
    const firstObj = text.indexOf('{');
    const lastObj = text.lastIndexOf('}');
    const firstArr = text.indexOf('[');
    const lastArr = text.lastIndexOf(']');
    const tryOrder = [];
    if (firstArr !== -1 && lastArr > firstArr && (firstObj === -1 || firstArr < firstObj)) {
      tryOrder.push(text.slice(firstArr, lastArr + 1));
      if (firstObj !== -1 && lastObj > firstObj) tryOrder.push(text.slice(firstObj, lastObj + 1));
    } else {
      if (firstObj !== -1 && lastObj > firstObj) tryOrder.push(text.slice(firstObj, lastObj + 1));
      if (firstArr !== -1 && lastArr > firstArr) tryOrder.push(text.slice(firstArr, lastArr + 1));
    }
    for (const candidate of tryOrder) {
      try {
        return JSON.parse(candidate);
      } catch (_) {}
    }
    throw new Error('未能从回复中解析出合法 JSON，请确认复制了完整的 JSON 内容');
  }
}

async function copyAgentExportPack() {
  try {
    const scope = document.getElementById('agentScopeSelect')?.value || 'unrefined';
    const limit = Number(document.getElementById('agentLimitSelect')?.value || 80);
    const offset = Number(document.getElementById('agentBatchSelect')?.value || 0);
    const data = await api(`/api/agent/export?scope=${encodeURIComponent(scope)}&limit=${limit}&offset=${offset}`);
    if (!data.exported_count) {
      showToast('当前范围内没有待导出的曲目，可切换导出范围');
      return;
    }
    const prompt = buildAgentPromptText(data);
    await navigator.clipboard.writeText(prompt);
    const remain = Math.max(0, data.total_candidates - (offset + data.exported_count));
    showToast(`已复制第 ${Math.floor(offset / limit) + 1} 批（${data.exported_count} 首，本范围剩余 ${remain} 首），粘贴给任意 AI 即可`);
  } catch (e) {
    showToast('导出失败：' + e.message);
  }
}

async function applyAgentJsonFromUi() {
  const raw = document.getElementById('agentApplyInput').value.trim();
  if (!raw) { showToast('请先粘贴 AI / Agent 返回的 JSON'); return; }
  const forceLocked = !!document.getElementById('agentForceLockedCb')?.checked;
  try {
    const parsed = parseAgentJsonResponse(raw);
    const items = Array.isArray(parsed) ? parsed : (parsed.items || []);
    if (!items.length) {
      showToast('JSON 中未找到 items 曲目数组');
      return;
    }
    const res = await api('/api/agent/apply', {
      method: 'POST',
      body: JSON.stringify({ items, force_locked: forceLocked }),
    });
    document.getElementById('agentApplyInput').value = '';
    const invalidNote = res.invalid ? `，无效 ${res.invalid} 条` : '';
    showToast(`写入完成：成功 ${res.applied} 首，跳过锁定 ${res.skipped_locked} 首${invalidNote}`);
    await loadOverview();
    await loadSongs(state.page);
  } catch (e) {
    showToast('解析或写入失败：' + e.message);
  }
}

async function rerunRuleClassify(scope, useLlm) {
  try {
    showToast(useLlm ? '正在调用大模型精分，请稍候...' : '正在重新分类...');
    const res = await api('/api/classify/rerun', {
      method: 'POST',
      body: JSON.stringify({ scope, use_llm: useLlm }),
    });
    showToast(`处理完成，共更新 ${res.processed} 首曲目`);
    await loadOverview();
    await loadSongs(state.page);
  } catch (e) {
    showToast('重分类失败：' + e.message);
  }
}

/* ---------- 多平台登录（网易云音乐 / QQ 音乐 / 酷狗音乐：扫码 / 插件 / Cookie） ---------- */
function stopQrPolling() {
  state.qrSeq += 1;
  state.qrPollingActive = false;
  if (state.qrTimer) {
    clearTimeout(state.qrTimer);
    clearInterval(state.qrTimer);
    state.qrTimer = null;
  }
}

function openQrModal(platform = null, returnToMerge = false) {
  state.returnToMergeAfterLogin = Boolean(returnToMerge);
  const initPlat = platform && PLAT_META[platform]
    ? platform
    : (PLAT_ORDER.find((p) => !isPlatformLoggedIn(p)) || 'netease');
  openModal('qrModal');
  switchLoginPlatform(initPlat, true);
}

function closeQrModal() {
  stopQrPolling();
  state.returnToMergeAfterLogin = false;
  closeModal('qrModal');
}

function renderLoginModalPlatformChrome() {
  const plat = state.loginPlatform || 'netease';
  const meta = PLAT_META[plat] || PLAT_META.netease;
  PLAT_ORDER.forEach((p) => {
    const btn = document.getElementById(`loginPlatBtn_${p}`);
    if (!btn) return;
    btn.classList.toggle('active', p === plat);
    const logged = isPlatformLoggedIn(p);
    btn.textContent = logged ? `${PLAT_META[p].name} (已连)` : PLAT_META[p].name;
  });

  const titleEl = document.getElementById('loginModalTitle');
  if (titleEl) titleEl.textContent = `连接 ${meta.name}`;

  const accBar = document.getElementById('loginCurrentAccountBar');
  const acc = getPlatformAccounts()[plat];
  if (accBar) {
    if (acc && acc.logged_in) {
      accBar.style.display = 'flex';
      accBar.innerHTML = `
        <span>当前已登录：<strong>${escapeHtml(acc.nickname || String(acc.user_id || ''))}</strong></span>
        <button class="btn btn-xs btn-danger-text" onclick="logoutPlatform('${plat}')">退出该平台</button>`;
    } else {
      accBar.style.display = 'none';
      accBar.innerHTML = '';
    }
  }

  const qrTabBtn = document.getElementById('tabQrBtn');
  const cookieTabBtn = document.getElementById('tabCookieBtn');
  if (qrTabBtn) qrTabBtn.textContent = plat === 'kugou' ? '酷狗 App 扫码' : '手机扫码';
  if (cookieTabBtn) cookieTabBtn.textContent = plat === 'kugou' ? '粘贴凭证' : '粘贴 Cookie';

  const qqSub = document.getElementById('qqQrSubToggle');
  if (qqSub) {
    qqSub.style.display = plat === 'qq' ? 'block' : 'none';
    document.getElementById('qqQrTypeBtn_qq')?.classList.toggle('active', state.qqQrType === 'qq');
    document.getElementById('qqQrTypeBtn_wx')?.classList.toggle('active', state.qqQrType === 'wx');
  }

  const extHint = document.getElementById('extStepSiteHint');
  if (extHint) {
    extHint.innerHTML = `在浏览器登录 <a href="${escapeHtml(meta.site)}" target="_blank" rel="noopener" style="color:var(--brand);">${escapeHtml(meta.site.replace('https://', ''))}</a> 后，点击插件图标即可一键同步登录态。`;
  }

  const cookieLabel = document.getElementById('cookieFieldLabel');
  const cookieInput = document.getElementById('cookieInput');
  if (cookieLabel) cookieLabel.textContent = meta.cookieLabel;
  if (cookieInput) {
    cookieInput.placeholder = meta.cookiePlaceholder;
    cookieInput.value = '';
  }
}

function switchLoginPlatform(plat, forceRefresh = false) {
  const nextPlat = PLAT_META[plat] ? plat : 'netease';
  if (!forceRefresh && state.loginPlatform === nextPlat && state.loginTab === 'qr' && state.qrPollingActive) {
    return;
  }
  state.loginPlatform = nextPlat;
  renderLoginModalPlatformChrome();
  switchLoginTab(state.loginTab || 'qr', true);
}

function switchQqQrType(qrType) {
  const nextType = qrType === 'wx' ? 'wx' : 'qq';
  if (state.qqQrType === nextType && state.qrPollingActive) return;
  state.qqQrType = nextType;
  document.getElementById('qqQrTypeBtn_qq')?.classList.toggle('active', state.qqQrType === 'qq');
  document.getElementById('qqQrTypeBtn_wx')?.classList.toggle('active', state.qqQrType === 'wx');
  if (state.loginPlatform === 'qq' && state.loginTab === 'qr') {
    startQrFlow();
  }
}

function switchLoginTab(tab, forceRefresh = false) {
  if (!forceRefresh && state.loginTab === tab && tab === 'qr' && state.qrPollingActive) {
    return;
  }
  state.loginTab = tab;
  ['qr', 'ext', 'cookie'].forEach((t) => {
    document.getElementById(`loginTab${t.charAt(0).toUpperCase() + t.slice(1)}`).style.display = t === tab ? 'block' : 'none';
    document.getElementById(`tab${t.charAt(0).toUpperCase() + t.slice(1)}Btn`).classList.toggle('active', t === tab);
  });
  if (tab === 'qr') startQrFlow();
  else stopQrPolling();
}

async function startQrFlow() {
  stopQrPolling();
  const mySeq = state.qrSeq;
  const plat = state.loginPlatform || 'netease';
  const meta = PLAT_META[plat] || PLAT_META.netease;
  const qrType = plat === 'qq' ? state.qqQrType : plat;
  const wrapEl = document.getElementById('qrSvgWrap');
  const statusEl = document.getElementById('qrStatusText');
  wrapEl.innerHTML = '生成二维码中...';
  statusEl.textContent = (plat === 'qq' && qrType === 'wx') ? meta.wxAppHint : meta.qrAppHint;

  try {
    const data = await api(`/api/auth/${plat}/qr/create`, {
      method: 'POST',
      body: JSON.stringify({ qr_type: qrType }),
    });
    if (mySeq !== state.qrSeq || plat !== state.loginPlatform || state.loginTab !== 'qr') return;
    if (data.qr_svg) {
      wrapEl.innerHTML = data.qr_svg;
    } else if (data.qr_image) {
      wrapEl.innerHTML = `<img src="${escapeHtml(data.qr_image)}" alt="登录二维码" />`;
    } else {
      throw new Error('未返回二维码图像数据');
    }

    state.qrPollingActive = true;
    const pollStartedAt = Date.now();

    const scheduleNext = (delayMs = 1500) => {
      if (mySeq !== state.qrSeq || !state.qrPollingActive) return;
      state.qrTimer = setTimeout(pollOnce, delayMs);
    };

    async function pollOnce() {
      if (mySeq !== state.qrSeq || plat !== state.loginPlatform || state.loginTab !== 'qr') {
        stopQrPolling();
        return;
      }
      if (Date.now() - pollStartedAt > 180000) {
        stopQrPolling();
        statusEl.innerHTML = '二维码已超时，<a href="javascript:void(0)" onclick="startQrFlow()" style="color:var(--brand);font-weight:600;">点击重新生成</a>';
        return;
      }
      try {
        const st = await api(`/api/auth/${plat}/qr/check?key=${encodeURIComponent(data.unikey)}`);
        if (mySeq !== state.qrSeq || plat !== state.loginPlatform || state.loginTab !== 'qr') return;
        if (st.code === 800) {
          stopQrPolling();
          statusEl.innerHTML = `${escapeHtml(st.message || '二维码已过期')}，<a href="javascript:void(0)" onclick="startQrFlow()" style="color:var(--brand);font-weight:600;">点击重新生成</a>`;
          return;
        }
        if (st.code === 802) {
          statusEl.textContent = `已扫码${st.nickname ? `（${st.nickname}）` : ''}，请在手机上点击确认登录`;
          scheduleNext(1100);
          return;
        }
        if (st.code === 803) {
          const shouldReopenMerge = state.returnToMergeAfterLogin;
          stopQrPolling();
          await loadOverview();
          renderLoginModalPlatformChrome();
          closeQrModal();
          showToast(`${meta.name} 登录成功`);
          if (shouldReopenMerge) {
            state.mergePlatform = plat;
            openMergeModal('account');
          }
          return;
        }
        if (st.code !== 801) {
          stopQrPolling();
          statusEl.textContent = `扫码受限 (${st.code})，请切换「插件一键登」或粘贴凭证`;
          return;
        }
      } catch (_) {
        // 单次网络抖动不中断轮询，等待下一拍继续检查同一二维码
      }
      scheduleNext(1600);
    }

    scheduleNext(1500);
  } catch (e) {
    if (mySeq !== state.qrSeq) return;
    state.qrPollingActive = false;
    wrapEl.innerHTML = '<button class="btn btn-sm" onclick="startQrFlow()">重新生成二维码</button>';
    statusEl.textContent = '获取二维码失败：' + e.message;
  }
}

async function checkLoginRefreshed() {
  const plat = state.loginPlatform || 'netease';
  const meta = PLAT_META[plat] || PLAT_META.netease;
  await loadOverview();
  renderLoginModalPlatformChrome();
  const acc = getPlatformAccounts()[plat];
  if (acc && acc.logged_in) {
    closeQrModal();
    showToast(`已连接 ${meta.name}：${acc.nickname}`);
  } else {
    showToast(`尚未检测到 ${meta.name} 登录状态，请确认已在官网登录后点击浏览器插件同步`);
  }
}

async function submitCookieLogin() {
  const plat = state.loginPlatform || 'netease';
  const meta = PLAT_META[plat] || PLAT_META.netease;
  const val = document.getElementById('cookieInput').value.trim();
  if (!val) { showToast(`请先粘贴 ${meta.name} 的登录凭证或 Cookie`); return; }
  const btn = document.getElementById('doCookieLoginBtn');
  btn.disabled = true;
  btn.textContent = '验证中...';
  try {
    const res = await api(`/api/auth/${plat}/cookie_login`, {
      method: 'POST',
      body: JSON.stringify({ cookie: val }),
    });
    await loadOverview();
    renderLoginModalPlatformChrome();
    closeQrModal();
    showToast(`${meta.name} 登录成功，欢迎 ${res.account.nickname}`);
  } catch (e) {
    showToast(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '验证并保存登录';
  }
}

async function logoutPlatform(plat = 'netease') {
  const meta = PLAT_META[plat] || PLAT_META.netease;
  await api(`/api/auth/${plat}/logout`, { method: 'POST' });
  showToast(`已退出 ${meta.name}`);
  await loadOverview();
  renderLoginModalPlatformChrome();
}

async function logoutNetease() {
  await logoutPlatform('netease');
}

/* ---------- 启动初始化 ---------- */
(async () => {
  try {
    await loadOverview();
    if (state.overview && state.overview.has_playlist) {
      await loadSongs(1);
    }
  } catch (e) {
    showToast('初始化失败：' + e.message);
  }
})();
