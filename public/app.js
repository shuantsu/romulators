const PAGINATION_KEY = 'roms-pagination';
const SORT_KEY = 'roms-sort';
const PAGE_SIZES = ['10', '20', '50', '100', 'all'];

const state = {
  q: '',
  system: '',
  sort: 'name',
  dir: 'ASC',
  onlyImages: false,
  view: 'jogos',
  page: 1,
  limit: 20,
  total: 0,
  pages: 1
};

const VIEWS = ['jogos', 'lixeira', 'favoritos', 'reviews'];
const REVIEW_STUB = `INTRODUÇÃO\n\nGRÁFICOS\n\nAUDIO\n\nJOGABILIDADE\n\nDIVERSÃO\n\nHISTÓRIA\n\nQUANTIA DE MISTICISMO/VIOLENCIA/OUTROS\n\nCONCLUSÃO`;
const romById = new Map();
const systemsCache = new Map();
let statsCache = null;
const el = (id) => document.getElementById(id);

function readPagination() {
  try {
    const saved = JSON.parse(localStorage.getItem(PAGINATION_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return;
    const page = Number.parseInt(saved.page, 10);
    if (Number.isInteger(page) && page > 0) state.page = page;
    const limit = String(saved.limit);
    if (PAGE_SIZES.includes(limit)) state.limit = limit === 'all' ? 'all' : Number(limit);
  } catch {
    return;
  }
}

function persistPagination() {
  try {
    localStorage.setItem(PAGINATION_KEY, JSON.stringify({ page: state.page, limit: state.limit }));
  } catch {
    return;
  }
}

function syncPaginationControls() {
  el('pageSize').value = String(state.limit);
}

function readSort() {
  try {
    const value = localStorage.getItem(SORT_KEY);
    if (!value) return;
    const [sort, dir] = value.split(':');
    state.sort = sort;
    state.dir = (dir || 'ASC').toUpperCase();
    el('sort').value = value;
  } catch {
    return;
  }
}

function persistSort() {
  try {
    localStorage.setItem(SORT_KEY, el('sort').value);
  } catch {
    return;
  }
}

function syncViewControls() {
  for (const [view, id] of [['jogos', 'gamesBtn'], ['lixeira', 'trashBtn'], ['favoritos', 'favoritesBtn'], ['reviews', 'reviewsBtn']]) {
    const button = el(id);
    const active = state.view === view;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('border-edge', !active);
    button.classList.toggle('border-amber-400', active);
    button.classList.toggle('text-amber-300', active);
  }
}

function syncQuickSort() {
  for (const [id, sort, dir] of [['quickAlpha', 'name', 'ASC'], ['quickPlayed', 'open_count', 'DESC']]) {
    const button = el(id);
    const active = state.sort === sort && state.dir === dir;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('border-edge', !active);
    button.classList.toggle('text-slate-400', !active);
    button.classList.toggle('border-amber-400', active);
    button.classList.toggle('text-amber-300', active);
  }
}

function setQuickSort(sort, dir, value) {
  state.sort = sort;
  state.dir = dir;
  state.page = 1;
  el('sort').value = value;
  persistSort();
  syncQuickSort();
  loadRoms();
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatOpenCount(value) {
  const count = Number(value) || 0;
  if (count === 0) return 'Nunca foi jogado';
  return `Aberto ${count.toLocaleString('pt-BR')} ${count === 1 ? 'vez' : 'vezes'}`;
}

function openCountClass(value) {
  return (Number(value) || 0) > 0 ? 'text-amber-300' : 'text-white';
}

function launchCommand(rom) {
  const extension = rom.filename.split('.').pop().toLowerCase();
  const emulator = emulatorBySystem[rom.system] || emulatorByExtension[extension] || '';
  return `${emulator} "${rom.rom_path}"`.trim();
}

let toastTimer;
function toast(message, error = false) {
  const node = el('toast');
  node.textContent = message;
  node.className = `fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] px-4 py-2 rounded-lg ${error ? 'bg-rose-500 text-white' : 'bg-emerald-400 text-slate-950'} text-sm font-medium shadow-lg`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('hidden'), 2200);
}

async function api(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function renderStats(stats) {
  el('statRoms').textContent = stats.roms.toLocaleString('pt-BR');
  el('statImages').textContent = stats.images.toLocaleString('pt-BR');
  el('statSystems').textContent = stats.systems;
  el('statSize').textContent = formatBytes(stats.bytes);
  el('statOpens').textContent = (stats.totalOpens ?? 0).toLocaleString('pt-BR');
  el('trashCount').textContent = stats.lixeira.toLocaleString('pt-BR');
  el('favoriteCount').textContent = stats.favoritos.toLocaleString('pt-BR');
  el('reviewCount').textContent = (stats.reviews ?? 0).toLocaleString('pt-BR');
}

async function loadStats() {
  statsCache = await api('/api/stats');
  renderStats(statsCache);
}

async function fetchSystems(view, { force = false } = {}) {
  if (!force && systemsCache.has(view)) return systemsCache.get(view);
  const systems = await api(`/api/systems?${new URLSearchParams({ view })}`);
  systemsCache.set(view, systems);
  return systems;
}

function renderSystemFilter(systems) {
  const select = el('systemFilter');
  const previous = select.value;
  select.innerHTML = '<option value="">Todos os sistemas</option>';
  for (const item of systems) {
    const option = document.createElement('option');
    option.value = item.system;
    option.textContent = `${item.system} (${item.total})`;
    select.appendChild(option);
  }
  select.value = systems.some((item) => item.system === previous) ? previous : '';
  if (select.value !== previous) state.system = '';
}

async function loadSystems() {
  renderSystemFilter(await fetchSystems(state.view));
}

async function primeSystems() {
  await Promise.all(VIEWS.map((view) => fetchSystems(view)));
}

function belongsToView(rom, view = state.view) {
  if (view === 'lixeira') return rom.lixeira === 1;
  if (view === 'reviews') return rom.lixeira === 0 && (rom.open_count || 0) > 0;
  return rom.lixeira === 0 && (view !== 'favoritos' || rom.favorito === 1);
}

function computePages(total = state.total) {
  const limit = state.limit === 'all' ? Math.max(1, total) : state.limit;
  return Math.max(1, Math.ceil(total / limit));
}

async function withCardTransition(update) {
  if (typeof document.startViewTransition === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    await document.startViewTransition(update).finished.catch(() => {});
  } else {
    update();
  }
}

function cardTemplate(rom) {
  const imageError = "this.style.display='none';this.nextElementSibling.classList.remove('hidden')";
  const trashData = rom.lixeira ? `data-restore-id="${rom.id}"` : `data-trash-id="${rom.id}"`;
  const trashIcon = rom.lixeira ? '#icon-restore' : '#icon-trash';
  const trashLabel = rom.lixeira ? `Restaurar ${rom.name}` : `Mandar ${rom.name} para a lixeira`;
  const trashHover = rom.lixeira ? 'hover:border-emerald-400/60 hover:text-emerald-300' : 'hover:border-rose-400/60 hover:text-rose-300';
  const favoriteIcon = rom.favorito ? '#icon-heart-filled' : '#icon-heart';
  const favoriteLabel = rom.favorito ? `Remover ${rom.name} dos favoritos` : `Adicionar ${rom.name} aos favoritos`;
  const favoriteColor = rom.favorito ? 'text-rose-400' : 'text-slate-400';
  return `
    <article data-rom-id="${rom.id}" class="card rom-card rounded-xl border border-edge bg-panel/70 overflow-hidden flex flex-col">
      <div class="relative aspect-square bg-[#070a0f] border-b border-edge/60 overflow-hidden grid place-items-center">
        <img src="/api/rom/${rom.id}/image?v=${encodeURIComponent(`${rom.system}/${rom.filename}`)}" alt="${escapeHtml(rom.name)}" loading="lazy"
          class="w-full h-full object-contain p-3" onerror="${imageError}">
        <div class="hidden absolute inset-0 place-items-center text-slate-700 text-xs">sem imagem</div>
        <span class="absolute top-2 left-2 text-[10px] px-2 py-1 rounded bg-black/70 text-amber-300 border border-amber-400/20">
          ${escapeHtml(rom.system)}
        </span>
      </div>
      <div class="p-4 flex flex-col gap-2 flex-1">
        <div class="flex items-center gap-2">
          <button ${trashData} type="button" aria-label="${escapeHtml(trashLabel)}" class="w-8 h-8 shrink-0 grid place-items-center rounded-md border border-edge ${trashHover} transition">
            <svg aria-hidden="true" class="w-4 h-4"><use href="${trashIcon}"></use></svg>
          </button>
          <h3 class="flex-1 min-w-0 font-semibold text-sm text-white leading-snug line-clamp-2" title="${escapeHtml(rom.name)}">${escapeHtml(rom.name)}</h3>
          <button data-favorite-id="${rom.id}" type="button" aria-pressed="${rom.favorito ? 'true' : 'false'}" aria-label="${escapeHtml(favoriteLabel)}" class="w-8 h-8 shrink-0 grid place-items-center rounded-md border border-edge ${favoriteColor} hover:border-rose-400/60 hover:text-rose-300 transition">
            <svg aria-hidden="true" class="w-4 h-4"><use href="${favoriteIcon}"></use></svg>
          </button>
        </div>
        <p class="text-[11px] text-slate-500 truncate" title="${escapeHtml(rom.filename)}">${escapeHtml(rom.filename)}</p>
        ${rom.added_at ? `<p class="text-[11px] text-slate-600">Adicionado em ${escapeHtml(formatDate(rom.added_at))}</p>` : ''}
        <p data-open-count class="text-sm font-semibold tracking-tight ${openCountClass(rom.open_count)}">${formatOpenCount(rom.open_count)}</p>
        <div class="flex items-center justify-between gap-2 mt-auto pt-1">
          <span class="text-[11px] text-slate-600">${formatBytes(rom.size)}</span>
          <div class="flex gap-2">
            <button data-run-id="${rom.id}" class="px-2.5 py-1.5 text-[11px] rounded-md border border-edge hover:border-emerald-400/60 hover:text-emerald-300 transition">Executar comando</button>
          </div>
        </div>
      </div>
    </article>`;
}

function buildCard(rom) {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = cardTemplate(rom).trim();
  return wrapper.firstElementChild;
}

function reviewRowTemplate(rom) {
  const imageError = "this.style.display='none';this.nextElementSibling.classList.remove('hidden')";
  const review = rom.review && rom.review.trim() ? rom.review : REVIEW_STUB;
  return `
    <article data-rom-id="${rom.id}" class="card rom-card rounded-xl border border-edge bg-panel/70 p-4 flex flex-col sm:flex-row gap-4">
      <div class="relative w-full sm:w-40 aspect-square shrink-0 bg-[#070a0f] border border-edge/60 rounded-lg overflow-hidden grid place-items-center">
        <img src="/api/rom/${rom.id}/image?v=${encodeURIComponent(`${rom.system}/${rom.filename}`)}" alt="${escapeHtml(rom.name)}" loading="lazy"
          class="w-full h-full object-contain p-3" onerror="${imageError}">
        <div class="hidden absolute inset-0 place-items-center text-slate-700 text-xs">sem imagem</div>
        <span class="absolute top-2 left-2 text-[10px] px-2 py-1 rounded bg-black/70 text-amber-300 border border-amber-400/20">
          ${escapeHtml(rom.system)}
        </span>
      </div>
      <div class="flex-1 min-w-0 flex flex-col gap-2">
        <div class="flex items-center gap-2">
          <h3 class="flex-1 min-w-0 font-semibold text-white leading-snug line-clamp-2" title="${escapeHtml(rom.name)}">${escapeHtml(rom.name)}</h3>
          <button data-run-id="${rom.id}" class="px-2.5 py-1.5 text-[11px] rounded-md border border-edge hover:border-emerald-400/60 hover:text-emerald-300 transition">Executar</button>
        </div>
        <p data-open-count class="text-sm font-semibold tracking-tight ${openCountClass(rom.open_count)}">${formatOpenCount(rom.open_count)}</p>
        <textarea data-review-id="${rom.id}" rows="12" spellcheck="true" placeholder="Escreva seu review..."
          class="w-full bg-ink border border-edge rounded-lg p-3 font-mono text-xs text-slate-200 outline-none focus:border-amber-400/70 resize-y leading-relaxed">${escapeHtml(review)}</textarea>
      </div>
    </article>`;
}

function renderResultsMeta() {
  el('resultCount').textContent = state.total.toLocaleString('pt-BR');
  el('empty').classList.toggle('hidden', state.total !== 0);
  el('emptyTitle').textContent = {
    jogos: 'Nenhuma ROM encontrada.',
    lixeira: 'A lixeira esta vazia.',
    favoritos: 'Nenhum favorito ainda.',
    reviews: 'Nenhum jogo aberto ainda.'
  }[state.view];
  el('pagination').classList.toggle('hidden', state.pages <= 1);
  el('pageInfo').textContent = `${state.page} / ${state.pages}`;
  el('prevPage').disabled = state.page <= 1;
  el('nextPage').disabled = state.page >= state.pages;
  el('prevPage').classList.toggle('opacity-40', state.page <= 1);
  el('nextPage').classList.toggle('opacity-40', state.page >= state.pages);
}

async function loadRoms({ persist = true, scroll = true } = {}) {
  const isReviews = state.view === 'reviews';
  const grid = el('grid');
  const list = el('reviewsList');
  const target = isReviews ? list : grid;
  const skeleton = Array.from({ length: 8 }, () => '<div class="skeleton"></div>').join('');
  target.innerHTML = skeleton;
  grid.classList.toggle('hidden', isReviews);
  list.classList.toggle('hidden', !isReviews);
  el('empty').classList.add('hidden');
  el('pagination').classList.add('hidden');

  const params = new URLSearchParams({
    q: state.q,
    system: state.system,
    sort: state.sort,
    dir: state.dir,
    onlyImages: state.onlyImages ? '1' : '0',
    view: state.view,
    page: String(state.page),
    limit: String(state.limit)
  });

  if (persist) persistPagination();

  try {
    const data = await api(`/api/roms?${params}`);
    romById.clear();
    data.rows.forEach((rom) => romById.set(rom.id, rom));

    if (data.page > data.pages) {
      state.page = Math.max(1, data.pages);
      return loadRoms();
    }

    state.page = data.page;
    state.total = data.total;
    state.pages = data.pages;

    target.innerHTML = isReviews
      ? data.rows.map(reviewRowTemplate).join('')
      : data.rows.map(cardTemplate).join('');
    renderResultsMeta();

    if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (error) {
    target.innerHTML = `<p class="col-span-full text-center text-rose-400 text-sm">${escapeHtml(error.message)}</p>`;
  }
}

function debounce(fn, delay) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

const reviewTimers = new Map();

function scheduleReviewSave(id, value) {
  clearTimeout(reviewTimers.get(id));
  reviewTimers.set(id, setTimeout(() => saveReview(id, value), 600));
}

async function saveReview(id, value) {
  reviewTimers.delete(id);
  try {
    await api(`/api/rom/${id}/review`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ review: value })
    });
    const rom = romById.get(id);
    if (rom) rom.review = value;
    toast('Review salvo');
  } catch (error) {
    toast(error.message, true);
  }
}

async function runCommand(id) {
  const button = document.querySelector(`[data-run-id="${id}"]`);
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    const data = await api(`/api/rom/${id}/run`, { method: 'POST' });
    const rom = romById.get(id);
    if (rom) rom.open_count = data.open_count;
    const counter = document.querySelector(`[data-rom-id="${id}"] [data-open-count]`);
    if (counter) {
      counter.textContent = formatOpenCount(data.open_count);
      counter.className = `text-sm font-semibold tracking-tight ${openCountClass(data.open_count)}`;
    }
    if (statsCache) {
      statsCache.totalOpens = (Number(statsCache.totalOpens) || 0) + 1;
      renderStats(statsCache);
    }
    if (state.sort === 'open_count') {
      await loadRoms({ scroll: false });
      const card = document.querySelector(`[data-rom-id="${id}"]`);
      if (card) {
        const header = document.querySelector('header');
        const offset = header ? header.offsetHeight : 0;
        const top = card.getBoundingClientRect().top + window.scrollY - offset;
        window.scrollTo({ top, behavior: 'smooth' });
      }
    }
    toast(`Aberto pela ${data.open_count}ª vez`);
  } catch (error) {
    toast(error.message, true);
  } finally {
    if (button) button.disabled = false;
  }
}

function updateStatsCache(before, after) {
  if (!statsCache) return;

  const trashDelta = Number(after.lixeira) - Number(before.lixeira);
  if (trashDelta) {
    const activeSystems = systemsCache.get('jogos');
    const activeSystem = activeSystems?.find((item) => item.system === before.system);
    statsCache.lixeira = Math.max(0, statsCache.lixeira + trashDelta);
    statsCache.roms = Math.max(0, statsCache.roms - trashDelta);
    statsCache.images = Math.max(0, statsCache.images - (before.has_image ? trashDelta : 0));
    statsCache.bytes = Math.max(0, statsCache.bytes - before.size * trashDelta);
    if (trashDelta === 1 && (activeSystem?.total ?? 1) <= 1) statsCache.systems = Math.max(0, statsCache.systems - 1);
    if (trashDelta === -1 && !(activeSystem?.total > 0)) statsCache.systems += 1;
  }

  const favoriteDelta = Number(after.favorito && !after.lixeira) - Number(before.favorito && !before.lixeira);
  statsCache.favoritos = Math.max(0, statsCache.favoritos + favoriteDelta);
}

function updateSystemsCache(before, after) {
  for (const view of VIEWS) {
    const systems = systemsCache.get(view);
    if (!systems) continue;
    const beforeIn = belongsToView(before, view);
    const afterIn = belongsToView(after, view);
    if (beforeIn === afterIn) continue;

    const index = systems.findIndex((item) => item.system === before.system);
    if (beforeIn && !afterIn) {
      if (index >= 0) {
        systems[index].total -= 1;
        if (systems[index].total <= 0) systems.splice(index, 1);
      }
    } else {
      if (index >= 0) systems[index].total += 1;
      else systems.push({ system: before.system, total: 1, images: before.has_image });
      systems.sort((a, b) => a.system.localeCompare(b.system, undefined, { sensitivity: 'base' }));
    }
  }
}

async function applyFlagChange(before, after) {
  romById.set(after.id, after);

  const card = el('grid').querySelector(`[data-rom-id="${after.id}"]`);
  const staysInView = belongsToView(after);
  if (card) {
    const transitionName = `rom-${after.id}`;
    card.style.viewTransitionName = transitionName;
    const replacement = staysInView ? buildCard(after) : null;
    if (replacement) replacement.style.viewTransitionName = transitionName;
    await withCardTransition(() => {
      if (replacement) card.replaceWith(replacement);
      else card.remove();
    });
    if (replacement) replacement.style.viewTransitionName = '';
  }

  updateStatsCache(before, after);
  updateSystemsCache(before, after);
  if (statsCache) renderStats(statsCache);

  const previousSystem = state.system;
  renderSystemFilter(systemsCache.get(state.view) || []);

  if (belongsToView(before) !== staysInView) state.total = Math.max(0, state.total + (staysInView ? 1 : -1));
  state.pages = computePages();
  const pageChanged = state.page > state.pages;
  if (pageChanged) state.page = state.pages;
  renderResultsMeta();

  const gridIsEmpty = !el('grid').querySelector('[data-rom-id]');
  if (state.system !== previousSystem || pageChanged || (gridIsEmpty && state.total > 0)) {
    await loadRoms({ scroll: false });
  }
}

async function setFlag(id, column, flag, message) {
  const before = romById.get(id);
  if (!before) {
    await loadRoms({ scroll: false });
    return;
  }

  try {
    const data = await api(`/api/rom/${id}/${column}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [column]: flag })
    });
    await applyFlagChange(before, { ...before, [column]: data[column] ? 1 : 0 });
    toast(message);
  } catch (error) {
    toast(error.message, true);
  }
}

el('grid').addEventListener('click', (event) => {
  const trashButton = event.target.closest('[data-trash-id]');
  if (trashButton) return setFlag(Number(trashButton.dataset.trashId), 'lixeira', true, 'Jogo movido para a lixeira');
  const restoreButton = event.target.closest('[data-restore-id]');
  if (restoreButton) return setFlag(Number(restoreButton.dataset.restoreId), 'lixeira', false, 'Jogo restaurado');
  const favoriteButton = event.target.closest('[data-favorite-id]');
  if (favoriteButton) {
    const rom = romById.get(Number(favoriteButton.dataset.favoriteId));
    const flag = !rom?.favorito;
    return setFlag(Number(favoriteButton.dataset.favoriteId), 'favorito', flag, flag ? 'Adicionado aos favoritos' : 'Removido dos favoritos');
  }
  const runButton = event.target.closest('[data-run-id]');
  if (runButton) return runCommand(Number(runButton.dataset.runId));
});

el('search').addEventListener('input', debounce((event) => {
  state.q = event.target.value.trim();
  state.page = 1;
  loadRoms();
}, 250));

el('systemFilter').addEventListener('change', (event) => {
  state.system = event.target.value;
  state.page = 1;
  loadRoms();
});

el('onlyImages').addEventListener('change', (event) => {
  state.onlyImages = event.target.checked;
  state.page = 1;
  loadRoms();
});

el('sort').addEventListener('change', (event) => {
  const [sort, dir] = event.target.value.split(':');
  state.sort = sort;
  state.dir = (dir || 'ASC').toUpperCase();
  state.page = 1;
  persistSort();
  syncQuickSort();
  loadRoms();
});

el('quickAlpha').addEventListener('click', () => setQuickSort('name', 'ASC', 'name'));
el('quickPlayed').addEventListener('click', () => setQuickSort('open_count', 'DESC', 'open_count:desc'));

el('pageSize').addEventListener('change', (event) => {
  const value = event.target.value;
  state.limit = value === 'all' ? 'all' : Number(value);
  state.page = 1;
  loadRoms();
});

async function setView(view) {
  if (state.view === view) return;
  state.view = view;
  state.page = 1;
  const isReviews = view === 'reviews';
  if (isReviews) {
    state.sort = 'open_count';
    state.dir = 'DESC';
    el('sort').value = 'open_count:desc';
  } else {
    state.sort = 'name';
    state.dir = 'ASC';
    el('sort').value = 'name';
    readSort();
  }
  el('sort').classList.toggle('hidden', isReviews);
  el('quickSortGroup').classList.toggle('hidden', isReviews);
  syncViewControls();
  syncQuickSort();
  await loadSystems();
  loadRoms();
}

el('gamesBtn').addEventListener('click', () => setView('jogos'));
el('trashBtn').addEventListener('click', () => setView('lixeira'));
el('favoritesBtn').addEventListener('click', () => setView('favoritos'));
el('reviewsBtn').addEventListener('click', () => setView('reviews'));

el('reviewsList').addEventListener('keyup', (event) => {
  const area = event.target.closest('[data-review-id]');
  if (!area) return;
  scheduleReviewSave(Number(area.dataset.reviewId), area.value);
});

el('prevPage').addEventListener('click', () => {
  if (state.page > 1) {
    state.page -= 1;
    loadRoms();
  }
});

el('nextPage').addEventListener('click', () => {
  state.page += 1;
  loadRoms();
});

const modal = el('sqlModal');
el('sqlBtn').addEventListener('click', () => {
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  el('sqlInput').focus();
});
el('closeSql').addEventListener('click', () => {
  modal.classList.add('hidden');
  modal.classList.remove('flex');
});
modal.addEventListener('click', (event) => {
  if (event.target === modal) el('closeSql').click();
});

el('runSql').addEventListener('click', async () => {
  el('sqlInfo').textContent = 'executando...';
  try {
    const data = await api('/api/sql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: el('sqlInput').value })
    });
    el('sqlOutput').textContent = JSON.stringify(data.rows, null, 2);
    el('sqlInfo').textContent = `${data.count} linha(s)`;
  } catch (error) {
    el('sqlOutput').textContent = error.message;
    el('sqlInfo').textContent = 'erro';
  }
});

el('reindexBtn').addEventListener('click', async () => {
  const button = el('reindexBtn');
  button.textContent = 'Indexando...';
  button.disabled = true;
  try {
    const data = await api('/api/reindex', { method: 'POST' });
    toast(data.output);
    systemsCache.clear();
    await loadStats();
    await loadSystems();
    loadRoms();
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.textContent = 'Reindexar';
    button.disabled = false;
  }
});

const importModal = el('importModal');

async function openImport() {
  const select = el('importSystem');
  select.innerHTML = '<option value="">Selecione...</option>';
  el('importInfo').textContent = '';
  importModal.classList.remove('hidden');
  importModal.classList.add('flex');
  try {
    const systems = await api('/api/import/systems');
    for (const system of systems) {
      const option = document.createElement('option');
      option.value = system;
      option.textContent = system;
      select.appendChild(option);
    }
  } catch (error) {
    el('importInfo').textContent = error.message;
  }
}

function closeImport() {
  importModal.classList.add('hidden');
  importModal.classList.remove('flex');
}

el('importBtn').addEventListener('click', openImport);
el('closeImport').addEventListener('click', closeImport);
importModal.addEventListener('click', (event) => {
  if (event.target === importModal) closeImport();
});

el('importForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = el('importSubmit');
  button.disabled = true;
  el('importInfo').textContent = 'Importando...';
  try {
    const data = await api('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system: el('importSystem').value,
        romPath: el('importRomPath').value.trim(),
        imagePath: el('importImagePath').value.trim()
      })
    });
    toast(`Importado: ${data.rom.name}`);
    closeImport();
    el('importForm').reset();
    systemsCache.clear();
    await loadStats();
    await loadSystems();
    loadRoms({ scroll: false });
  } catch (error) {
    el('importInfo').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

window.addEventListener('storage', (event) => {
  if (event.key !== PAGINATION_KEY) return;
  readPagination();
  syncPaginationControls();
  loadRoms({ persist: false });
});

readPagination();
syncPaginationControls();
readSort();
syncViewControls();
syncQuickSort();
loadStats();
primeSystems().then(() => loadSystems()).catch(() => loadSystems());
loadRoms();
