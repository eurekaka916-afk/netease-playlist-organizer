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
  mergeTab: 'account',
  settingsTab: 'buckets',
  agentMode: 'local',
  syncMode: 'copy',
  syncSort: 'recent',
  syncPrivacy: true,
  syncPlan: [],
  syncNameDrafts: {},
  healthData: null,
  healthTab: 'grey',
  analyticsData: null,
  archItems: [],
  smartList: [],
  qrTimer: null,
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
  };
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

  // 账号区域
  const accArea = document.getElementById('accountArea');
  if (data.account && data.account.logged_in) {
    const avatarHtml = data.account.avatar_url
      ? `<img src="${escapeHtml(data.account.avatar_url)}" alt="" />`
      : '';
    accArea.innerHTML = `
      <div class="account-chip">
        ${avatarHtml}
        <span class="acc-name">${escapeHtml(data.account.nickname || '已登录')}</span>
        <button class="acc-logout" onclick="logoutNetease()">退出</button>
      </div>`;
  } else {
    accArea.innerHTML = `<button class="btn btn-sm" onclick="openQrModal()">登录网易云</button>`;
  }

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
    q: (document.getElementById('searchInput')?.value || '').trim(),
  };
}

function debouncedSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadSongs(1), 220);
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
    const checked = state.selectedIds.has(s.id);
    const opts = buckets.map((b) =>
      `<option value="${escapeHtml(b.id)}" ${s.bucket_id === b.id ? 'selected' : ''}>${escapeHtml(b.name)}</option>`
    ).join('');
    const badges = [];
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
        <td><input type="checkbox" class="song-cb" value="${s.id}" ${checked ? 'checked' : ''} onchange="toggleSelectSong(${s.id}, this.checked)" /></td>
        <td class="tnum" style="color:var(--ink-muted);">${s.order}</td>
        <td>
          <div>
            <button class="song-title-btn ${s.playable === 'unavailable' ? 'is-grey' : ''}" onclick="openLyricDrawer(${s.id})">${escapeHtml(s.name)}</button>${badges.join('')}
          </div>
          ${subHtml}
        </td>
        <td>
          <button class="artist-link" title="筛选 ${escapeHtml(s.primary_artist)}" onclick="filterByArtist('${escapeJs(s.primary_artist)}')">${escapeHtml(s.artists)}</button>
        </td>
        <td class="tnum" style="color:var(--ink-muted);">${escapeHtml(s.year)}</td>
        <td>
          <div class="tag-cluster" onclick="openEditSongModal(${s.id})" title="点击微调这首歌的标签">
            <span class="meta-pill lang">${escapeHtml(s.language)}</span>
            <span class="meta-pill ${moodCls}">${escapeHtml(s.mood)}</span>
            <span class="meta-pill">${escapeHtml(s.genre)}</span>
            ${(s.subgenres && s.subgenres.length) ? `<span class="meta-pill sub" title="${escapeHtml(s.subgenres.join(' / '))}">${escapeHtml(s.subgenres[0])}</span>` : ''}
          </div>
        </td>
        <td>
          <select class="row-bucket-select" onchange="quickChangeBucket(${s.id}, this.value)">${opts}</select>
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
  if (checked) state.selectedIds.add(songId);
  else state.selectedIds.delete(songId);
  updateBatchBar();
}

function toggleSelectPage(checked) {
  state.currentItems.forEach((s) => {
    if (checked) state.selectedIds.add(s.id);
    else state.selectedIds.delete(s.id);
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
  const ids = [...state.selectedIds];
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
  const ids = [...state.selectedIds];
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
    await api(`/api/songs/${songId}/bucket`, {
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
  const song = state.currentItems.find((x) => x.id === songId)
    || state.archItems.find((x) => x.id === songId)
    || (state.healthData && (state.healthData.grey_songs || []).find((x) => x.id === songId))
    || null;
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
    const data = await api(`/api/songs/${songId}/lyric`);
    document.getElementById('drawerSongTitle').textContent = data.name;
    document.getElementById('drawerSongMeta').textContent = [data.artists, data.album].filter(Boolean).join(' · ');
    document.getElementById('drawerAppLink').href = data.app_url;
    document.getElementById('drawerWebLink').href = data.web_url;
    state.drawerOutchainUrl = data.outchain_url;
    renderDrawerWikiStrip(data.wiki);

    const body = document.getElementById('drawerLyricBody');
    if (data.is_instrumental) {
      body.innerHTML = '<div class="empty-state">这是一首纯音乐作品，暂无歌词。</div>';
    } else if (data.lines && data.lines.length) {
      body.innerHTML = data.lines.map((l) => `<p class="lyric-line">${escapeHtml(l)}</p>`).join('');
    } else {
      body.innerHTML = '<div class="empty-state">暂未获取到歌词，可点击上方按钮在网易云客户端查看。</div>';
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
  const s = state.currentItems.find((x) => x.id === songId);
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
    await api(`/api/songs/${state.editingSong.id}/bucket`, {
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
      body: JSON.stringify({ song_ids: [state.editingSong.id], reclassify: false }),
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
          <button class="song-title-btn is-grey" onclick="openLyricDrawer(${s.id})">${escapeHtml(s.name)}</button>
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
          <button class="song-title-btn" onclick="openLyricDrawer(${s.id})">${escapeHtml(s.name)}</button>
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
          <strong>${escapeHtml(d.name)}</strong>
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
  if (!ensureLoggedIn()) return;
  const name = document.getElementById('greyPlaylistName').value.trim() || '灰歌待复活';
  try {
    await api('/api/sync/grey_playlist', {
      method: 'POST',
      body: JSON.stringify({ playlist_name: name, mode: 'replace', privacy: true }),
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
    const panel = document.getElementById('archResultPanel');
    if (!state.archItems.length) {
      panel.innerHTML = '<div class="empty-state">沉底候选池为空，可调大沉底范围或取消屏蔽项重试。</div>';
      return;
    }
    const header = `
      <div class="section-card-head">
        <div>
          <h3 style="display:inline;">本轮打捞 ${state.archItems.length} 首</h3>
          <span style="font-size:12.5px;color:var(--ink-muted);margin-left:8px;">候选池 ${res.pool_total} 首 · 未抽余量 ${res.fresh_remaining} 首</span>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <input type="text" id="archPlaylistName" value="每日考古" style="width:120px;height:29px;padding:0 9px;border:1px solid var(--border-strong);border-radius:7px;font-size:12.5px;" />
          <button class="btn btn-xs btn-brand" onclick="syncArchaeologyBatch()">推送到隐私歌单</button>
        </div>
      </div>`;
    const rows = state.archItems.map((s, idx) => `
      <div class="list-row">
        <div style="display:flex;align-items:center;gap:12px;min-width:0;">
          <span class="tnum" style="color:var(--ink-muted);width:24px;">${idx + 1}</span>
          <div style="min-width:0;">
            <button class="song-title-btn" onclick="openLyricDrawer(${s.id})">${escapeHtml(s.name)}</button>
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

async function syncArchaeologyBatch() {
  if (!ensureLoggedIn()) return;
  if (!state.archItems.length) return;
  const name = document.getElementById('archPlaylistName')?.value.trim() || '每日考古';
  try {
    await api('/api/archaeology/sync', {
      method: 'POST',
      body: JSON.stringify({
        song_ids: state.archItems.map((x) => x.id),
        playlist_name: name,
        privacy: true,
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
      spWrap.innerHTML = state.smartList.map((sp) => `
        <div class="list-row">
          <div>
            <strong>${escapeHtml(sp.name)}</strong>
            <div class="song-sub tnum">当前命中 ${sp.matched_count} 首${sp.limit ? `（取前 ${sp.limit} 首）` : ''} · 排序：${escapeHtml(sp.sort || 'recent')}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-xs" onclick="syncSingleSmart('${escapeJs(sp.id)}')">同步</button>
            <button class="btn btn-xs btn-danger-text" onclick="deleteSmartPlaylist('${escapeJs(sp.id)}')">删除</button>
          </div>
        </div>`).join('');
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
              <strong>${escapeHtml(pl.name)}</strong>${isCur ? '<span class="badge-mini badge-dup">当前工作区</span>' : ''}
              <div class="song-sub tnum">${pl.track_count} 首 · ID ${pl.playlist_id}</div>
            </div>
            <div style="display:flex;gap:6px;">
              ${isCur ? '' : `<button class="btn btn-xs" onclick="switchLocalPlaylist('${escapeJs(pl.playlist_id)}')">切换</button>`}
              ${isCur ? '' : `<button class="btn btn-xs btn-ghost" onclick="deleteLocalPlaylist('${escapeJs(pl.playlist_id)}')">移除记录</button>`}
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
  openModal('saveSmartModal');
}

async function saveSmartPlaylist() {
  const name = document.getElementById('smartNameInput').value.trim();
  if (!name) { showToast('请输入智能歌单名称'); return; }
  const rawLimit = document.getElementById('smartLimitInput').value.trim();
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

async function syncSingleSmart(spId) {
  if (!ensureLoggedIn()) return;
  try {
    await api('/api/smart_playlists/sync', { method: 'POST', body: JSON.stringify({ ids: [spId] }) });
    openModal('syncModal');
    document.getElementById('confirmSyncBtn').disabled = true;
    document.getElementById('syncSelectAllWrap').style.display = 'none';
    pollSyncProgress();
  } catch (e) {
    showToast('同步失败：' + e.message);
  }
}

async function syncAllSmartPlaylists() {
  if (!ensureLoggedIn()) return;
  try {
    await api('/api/smart_playlists/sync', { method: 'POST', body: JSON.stringify({}) });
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
      body: JSON.stringify({ playlist_id: pid }),
    });
    showToast(`已切换至「${res.name}」`);
    state.filters = createEmptyFilters();
    await loadOverview();
    switchView('library');
    await loadSongs(1);
  } catch (e) {
    showToast('切换失败：' + e.message);
  }
}

async function deleteLocalPlaylist(pid) {
  try {
    await api(`/api/playlists/local/${encodeURIComponent(pid)}`, { method: 'DELETE' });
    showToast('已移除该歌单记录');
    await loadSmartAndLocal();
  } catch (e) {
    showToast('删除失败：' + e.message);
  }
}

async function loadAllOwnedPlaylists() {
  if (!ensureLoggedIn()) return;
  if (!window.confirm('将自动拉取你账号下的全部自建源歌单（跳过本工具生成的分类歌单）并合并去重，可能需要十几秒，确定继续吗？')) return;
  const btn = document.getElementById('loadAllOwnedBtn');
  btn.disabled = true;
  btn.textContent = '合并整理中...';
  try {
    const res = await api('/api/playlist/load_all_owned', {
      method: 'POST',
      body: JSON.stringify({ include_subscribed: false, exclude_tool_generated: true }),
    });
    showToast(`已合并 ${res.source_playlists.length} 个自建歌单，共 ${res.total_songs} 首`);
    state.filters = createEmptyFilters();
    await loadOverview();
    switchView('library');
    await loadSongs(1);
  } catch (e) {
    showToast('整理失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '一键整理全部自建歌单';
  }
}

/* ---------- 选择 / 合并账号歌单弹窗 ---------- */
function openMergeModal(defaultTab = null) {
  const loggedIn = !!(state.overview && state.overview.account && state.overview.account.logged_in);
  openModal('mergeModal');
  switchMergeTab(defaultTab || (loggedIn ? 'account' : 'links'));
}

async function switchMergeTab(tab) {
  state.mergeTab = tab;
  const isAcc = tab === 'account';
  document.getElementById('mergeTabAccount').style.display = isAcc ? 'block' : 'none';
  document.getElementById('mergeTabLinks').style.display = isAcc ? 'none' : 'block';
  document.getElementById('mergeTabAccountBtn').classList.toggle('active', isAcc);
  document.getElementById('mergeTabLinksBtn').classList.toggle('active', !isAcc);
  if (isAcc) await loadAccountPlaylists();
}

async function loadAccountPlaylists() {
  const wrap = document.getElementById('accountPlaylistsWrap');
  if (!state.overview || !state.overview.account || !state.overview.account.logged_in) {
    wrap.innerHTML = `<div class="empty-state">请先登录网易云账号，再勾选你的歌单。<br/><button class="btn btn-sm btn-brand" style="margin-top:10px;" onclick="closeModal('mergeModal'); openQrModal();">立即登录</button></div>`;
    return;
  }
  wrap.innerHTML = '<div class="empty-state">正在读取你的账号歌单...</div>';
  try {
    const incSub = document.getElementById('includeSubscribedCb')?.checked ? 'true' : 'false';
    const data = await api(`/api/netease/playlists?include_subscribed=${incSub}`);
    state.accountPlaylists = data.playlists || [];
    renderAccountPlaylistsList();
  } catch (e) {
    wrap.innerHTML = `<div class="empty-state">读取失败：${escapeHtml(e.message)}</div>`;
  }
}

function renderAccountPlaylistsList() {
  const wrap = document.getElementById('accountPlaylistsWrap');
  const q = (document.getElementById('accPlSearch')?.value || '').trim().toLowerCase();
  const curIds = new Set(((state.overview?.source_playlist?.source_playlists) || []).map((x) => Number(x.id)));
  const items = state.accountPlaylists.filter((pl) => !q || (pl.name || '').toLowerCase().includes(q));
  if (!items.length) {
    wrap.innerHTML = '<div class="empty-state">没有匹配的歌单</div>';
    updateSelectedPlSummary();
    return;
  }
  wrap.innerHTML = items.map((pl, idx) => {
    const checked = curIds.size ? curIds.has(Number(pl.id)) : (pl.is_liked || idx === 0);
    const badges = [];
    if (pl.is_liked) badges.push('<span class="badge-mini badge-grey">红心</span>');
    if (pl.is_tool_generated) badges.push('<span class="badge-mini badge-lock">工具生成</span>');
    if (pl.is_owner === false) badges.push('<span class="badge-mini badge-dust">收藏</span>');
    if (pl.privacy === 10) badges.push('<span class="badge-mini badge-vip">隐私</span>');
    return `
      <label class="list-row" style="cursor:pointer;">
        <div style="display:flex;align-items:center;gap:10px;min-width:0;">
          <input type="checkbox" class="acc-pl-cb" value="${pl.id}" data-owner="${pl.is_owner !== false}" data-tool="${!!pl.is_tool_generated}" ${checked ? 'checked' : ''} onchange="updateSelectedPlSummary()" />
          <div style="min-width:0;">
            <div style="font-weight:500;">${escapeHtml(pl.name)}${badges.join('')}</div>
            <div class="song-sub tnum">ID ${pl.id}${pl.creator_name && pl.is_owner === false ? ` · ${escapeHtml(pl.creator_name)}` : ''}</div>
          </div>
        </div>
        <span class="tnum" style="font-size:12.5px;color:var(--ink-muted);white-space:nowrap;">${pl.trackCount} 首</span>
      </label>`;
  }).join('');
  updateSelectedPlSummary();
}

function selectAllSourcePlaylists() {
  document.querySelectorAll('.acc-pl-cb').forEach((el) => {
    el.checked = el.dataset.owner === 'true' && el.dataset.tool !== 'true';
  });
  updateSelectedPlSummary();
}

function toggleAllAccountPlaylists(flag) {
  document.querySelectorAll('.acc-pl-cb').forEach((el) => { el.checked = flag; });
  updateSelectedPlSummary();
}

function updateSelectedPlSummary() {
  const cbs = [...document.querySelectorAll('.acc-pl-cb:checked')];
  const byId = new Map(state.accountPlaylists.map((p) => [String(p.id), p]));
  const total = cbs.reduce((acc, el) => acc + ((byId.get(el.value) || {}).trackCount || 0), 0);
  document.getElementById('selectedPlSummary').textContent = `已选 ${cbs.length} 个歌单（约 ${total} 首）`;
}

async function executeMerge() {
  let inputs = [];
  if (state.mergeTab === 'account') {
    inputs = [...document.querySelectorAll('.acc-pl-cb:checked')].map((el) => el.value);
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
  if (!ensureLoggedIn()) return;
  const btn = document.getElementById('loadMyLikedBtn');
  if (btn) { btn.disabled = true; btn.textContent = '拉取中...'; }
  try {
    const res = await api('/api/playlist/load_my_liked', { method: 'POST' });
    showToast(`已载入「${res.playlist_name}」共 ${res.total_songs} 首`);
    await loadOverview();
    await loadSongs(1);
  } catch (e) {
    showToast('载入失败：' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '一键导入「我喜欢的音乐」'; }
  }
}

/* ---------- 同步弹窗（Move/Copy + 曲目级 Diff + 行内改名 + 歌手打散） ---------- */
function ensureLoggedIn() {
  if (state.overview && state.overview.account && state.overview.account.logged_in) return true;
  showToast('请先登录网易云音乐');
  openQrModal();
  return false;
}

function closeSyncModal() {
  if (state.syncTimer) { clearInterval(state.syncTimer); state.syncTimer = null; }
  closeModal('syncModal');
}

async function openSyncModal() {
  if (!ensureLoggedIn()) return;
  state.syncPrivacy = state.overview.default_privacy !== false;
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

async function refreshSyncPreview() {
  captureSyncNameDrafts();
  const body = document.getElementById('syncModalBody');
  const btn = document.getElementById('confirmSyncBtn');
  const selWrap = document.getElementById('syncSelectAllWrap');
  btn.disabled = true;
  selWrap.style.display = 'none';
  body.innerHTML = '<div class="empty-state">正在比对你的网易云账号歌单，计算曲目差异...</div>';

  try {
    const url = `/api/sync/preview?privacy=${state.syncPrivacy}&mode=${encodeURIComponent(state.syncMode)}&sort=${encodeURIComponent(state.syncSort)}`;
    const data = await api(url);
    state.syncPlan = data.plan || [];

    const controlsHtml = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--divider);">
        <div class="seg-tabs">
          <button class="seg-btn ${state.syncMode === 'copy' ? 'active' : ''}" onclick="setSyncMode('copy')">复制增量（只加不删）</button>
          <button class="seg-btn ${state.syncMode === 'move' ? 'active' : ''}" onclick="setSyncMode('move')">移动对齐（移出改类旧歌）</button>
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

      return `
        <div class="sync-plan-item">
          <div class="sync-plan-top">
            <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;">
              <input type="checkbox" class="sync-bucket-cb" value="${escapeHtml(p.bucket_id)}" checked onchange="updateSyncSelectAllState()" />
              <div style="flex:1;min-width:0;">
                <input type="text" class="sync-name-input" data-bucket-id="${escapeHtml(p.bucket_id)}" value="${escapeHtml(state.syncNameDrafts[p.bucket_id] || p.name)}" oninput="state.syncNameDrafts['${escapeJs(p.bucket_id)}']=this.value.trim()"
                  style="width:100%;max-width:240px;height:29px;padding:0 8px;border:1px solid var(--border);border-radius:6px;font-size:13.5px;font-weight:600;" />
                <div style="font-size:12px;color:var(--ink-muted);margin-top:2px;">
                  ${p.action === 'create' ? (state.syncPrivacy ? '将新建隐私歌单' : '将新建公开歌单') : `复用已有歌单（现有 ${p.existing_count} 首）`}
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

    body.innerHTML = controlsHtml + rowsHtml +
      `<p style="margin:8px 0 0;font-size:12px;color:var(--ink-muted);">红心源歌单「我喜欢的音乐」绝不会被修改；分批限速写入，可放心同步。</p>`;
    selWrap.style.display = state.syncPlan.some((p) => !p.blocked) ? 'inline-flex' : 'none';
    updateSyncSelectAllState();
  } catch (e) {
    body.innerHTML = `<div class="empty-state">预览失败：${escapeHtml(e.message)}</div>`;
  }
}

function setSyncMode(mode) { state.syncMode = mode; refreshSyncPreview(); }
function setSyncSort(sort) { state.syncSort = sort; refreshSyncPreview(); }
function setSyncPrivacy(flag) { state.syncPrivacy = flag; refreshSyncPreview(); }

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
  const checked = [...document.querySelectorAll('.sync-bucket-cb:checked:not(:disabled)')].map((el) => el.value);
  if (!checked.length) return;
  if (state.syncMode === 'move') {
    const checkedSet = new Set(checked);
    const totalRemove = (state.syncPlan || [])
      .filter((p) => !p.blocked && checkedSet.has(p.bucket_id))
      .reduce((acc, p) => acc + (p.will_remove || 0), 0);
    if (totalRemove > 0) {
      const ok = window.confirm(
        `移动对齐模式将从已选目标歌单中移出共 ${totalRemove} 首不在当前分类里的旧歌（原「我喜欢的音乐」不受影响），确认继续吗？`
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
      const rows = (st.results || []).map((r) => `
        <div class="list-row" style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;margin-bottom:8px;">
          <div><strong>${escapeHtml(r.name)}</strong> <span class="badge-mini badge-dust">${escapeHtml(r.action)}</span></div>
          <div class="tnum" style="font-size:12.5px;">+${r.added || 0}${r.removed ? ` / -${r.removed}` : ''} · 跳过 ${r.skipped || 0}
            ${(r.errors && r.errors.length) ? `<div style="color:var(--brand-ink);">${escapeHtml(r.errors[0])}</div>` : ''}
          </div>
        </div>`).join('');
      body.innerHTML = `
        <div style="font-weight:600;font-size:14px;">
          ${st.running ? `正在同步：${escapeHtml(st.current_bucket || '')}（${st.done_buckets}/${total}）` : (st.error ? '同步出错：' + escapeHtml(st.error) : '全部同步完成，打开网易云音乐即可直接听')}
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
  if (!ensureLoggedIn()) return;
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

/* ---------- 登录（扫码 / 插件 / Cookie） ---------- */
function openQrModal() {
  openModal('qrModal');
  switchLoginTab('qr');
}

function closeQrModal() {
  clearInterval(state.qrTimer);
  closeModal('qrModal');
}

function switchLoginTab(tab) {
  ['qr', 'ext', 'cookie'].forEach((t) => {
    document.getElementById(`loginTab${t.charAt(0).toUpperCase() + t.slice(1)}`).style.display = t === tab ? 'block' : 'none';
    document.getElementById(`tab${t.charAt(0).toUpperCase() + t.slice(1)}Btn`).classList.toggle('active', t === tab);
  });
  if (tab === 'qr') startQrFlow();
  else clearInterval(state.qrTimer);
}

async function startQrFlow() {
  document.getElementById('qrSvgWrap').innerHTML = '生成中...';
  document.getElementById('qrStatusText').textContent = '打开手机网易云 App 扫一扫';
  clearInterval(state.qrTimer);
  try {
    const data = await api('/api/netease/qr/create', { method: 'POST' });
    document.getElementById('qrSvgWrap').innerHTML = data.qr_svg;
    state.qrTimer = setInterval(async () => {
      try {
        const st = await api(`/api/netease/qr/check?unikey=${encodeURIComponent(data.unikey)}`);
        if (st.code === 800) {
          document.getElementById('qrStatusText').textContent = '二维码已过期，请关闭重新打开';
          clearInterval(state.qrTimer);
        } else if (st.code === 802) {
          document.getElementById('qrStatusText').textContent = `已扫码（${st.nickname || ''}），请在手机上确认`;
        } else if (st.code === 803) {
          clearInterval(state.qrTimer);
          closeQrModal();
          showToast('登录成功');
          await loadOverview();
        } else if (st.code !== 801) {
          clearInterval(state.qrTimer);
          document.getElementById('qrStatusText').textContent = `扫码受限 (${st.code})，请切换「插件一键登」或粘贴 Cookie`;
        }
      } catch (_) {}
    }, 1800);
  } catch (e) {
    document.getElementById('qrStatusText').textContent = '获取二维码失败：' + e.message;
  }
}

async function checkLoginRefreshed() {
  await loadOverview();
  if (state.overview && state.overview.account && state.overview.account.logged_in) {
    closeQrModal();
    showToast(`已连接账号：${state.overview.account.nickname}`);
  } else {
    showToast('尚未检测到登录状态，请确认已在 music.163.com 登录后点击插件图标');
  }
}

async function submitCookieLogin() {
  const val = document.getElementById('cookieInput').value.trim();
  if (!val) { showToast('请先粘贴 MUSIC_U 或 Cookie'); return; }
  const btn = document.getElementById('doCookieLoginBtn');
  btn.disabled = true;
  btn.textContent = '验证中...';
  try {
    const res = await api('/api/netease/cookie_login', {
      method: 'POST',
      body: JSON.stringify({ cookie: val }),
    });
    closeQrModal();
    showToast(`登录成功，欢迎 ${res.account.nickname}`);
    await loadOverview();
  } catch (e) {
    showToast(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '验证并保存登录';
  }
}

async function logoutNetease() {
  await api('/api/netease/logout', { method: 'POST' });
  showToast('已退出登录');
  await loadOverview();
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
