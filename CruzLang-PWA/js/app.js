import { getAll, get, put, remove, removeWhere, clear, getVocab, deleteBookData } from './db.js';
import { parseEpub, SUPPORTED_LANGUAGES } from './epub.js';
import { parsePdf, openPdf, drawPdfPage, renderPageTextLayer } from './pdf.js';
import { parseTxt, parseSrt, parsePastedText } from './plain.js';
import { translateWord, translateSentence } from './translate.js';
import { getSettings, saveSettings, applySettings, resolvedTheme, watchSystemTheme, defaultSettings, GOAL_LIMITS, INTERFACE_LOCALE_OPTIONS } from './settings.js';
import { readStats, dayStats, addStat, addGoalBonus, subtractWords, clearStats, clearStatsForLanguage, aggregateStats } from './stats.js';
import {
  defaultSrs,
  ensureSrs,
  withSrs,
  statusOf,
  statusLabel,
  statusCounts,
  isDue,
  dueCards,
  gradeCard,
  dueLabel,
  nextIntervals,
  formatInterval
} from './srs.js';
import {
  icons,
  LANGUAGES,
  escapeHtml,
  normalizeWord,
  languageName,
  languageShort,
  formatDate,
  percentLabel,
  debounce,
  toast,
  confirmDialog,
  formDialog,
  progressDialog,
  modalShell,
  contextSentence,
  sentenceAt,
  highlightWord,
  initialsCover,
  downloadFile
} from './ui.js';
import { t, tn, getLocale, languageLabel, localeTag } from './i18n.js';
import {
  speak,
  speakSequence,
  startSpeech,
  stopSpeech,
  pauseSpeech,
  toggleSpeech,
  skipSpeech,
  getSpeechState,
  onSpeechChange,
  splitParagraphs
} from './speech.js';

const app = document.getElementById('app');
const PROGRESS_MIRROR_KEY = 'cruz.progress.v1';
const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue'];
const HIGHLIGHT_API = Boolean(window.CSS?.highlights && window.Highlight);
document.documentElement.classList.toggle('has-highlight-api', HIGHLIGHT_API);

const state = {
  view: 'library',
  books: [],
  vocab: [],
  highlights: [],
  settings: getSettings(),
  book: null,
  content: null,
  progress: null,
  chapterIndex: 0,
  currentRatio: 0,
  currentPercent: 0,
  selectedWord: null,
  translation: null,
  translationLoading: false,
  translationError: '',
  chosenTranslation: '',
  sentenceText: '',
  sentenceTranslation: null,
  sentenceLoading: false,
  sentenceError: '',
  sidebarOpen: false,
  sidebarTab: 'translation',
  savedView: 'words',
  vocabQuery: '',
  sentenceQuery: '',
  vocabBook: 'all',
  vocabStatus: 'all',
  libraryLang: 'all',
  libraryStatus: 'all',
  reviewLang: '',
  reviewSession: null,
  sentences: [],
  customTranslationOpen: false,
  pdfDoc: null,
  pdfRenderToken: 0,
  pdfPageWidth: 0,
  restoringScroll: false,
  checkpointRestore: false,
  checkpointBaseline: null,
  checkpointPoint: null,
  goalMenuTarget: null
};

let cleanups = [];
let activePopover = null;
let popoverCleanup = null;
let translationRequest = 0;
let sentenceRequest = 0;
let selectedSpan = null;
let pdfWordClick = false;
let selectionToolbar = null;
let pendingSelection = null;
let selectionTimer = null;
let lastSpokenCardKey = '';

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

function addCleanup(fn) {
  if (typeof fn === 'function') cleanups.push(fn);
}

function runCleanups() {
  for (const fn of cleanups) {
    try { fn(); } catch { /* ignora */ }
  }
  cleanups = [];
  closePopover();
  hideSelectionToolbar();
  clearCssHighlights();
  state.pdfRenderToken += 1;
  if (state.pdfDoc) {
    try { state.pdfDoc.destroy(); } catch { /* ignora */ }
    state.pdfDoc = null;
  }
  stopSpeech();
  window.speechSynthesis?.cancel();
}

function makeId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function chapterCountLabel(count) {
  return tn('chapter', count);
}

function themeIcon() {
  return resolvedTheme() === 'dark' ? icons.sun : icons.moon;
}

function refreshThemeControls() {
  document.querySelectorAll('[data-theme-icon]').forEach((el) => {
    el.innerHTML = themeIcon();
  });
  const theme = getSettings().theme;
  document.querySelectorAll('[data-setting="theme"] [data-value]').forEach((button) => {
    const active = button.dataset.value === theme;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function savedEntryForBook(word, lang, bookId) {
  return state.vocab.find(
    (item) => item.word === word && item.lang === lang && item.bookId === bookId
  ) || null;
}

function anySavedEntry(word, lang) {
  return state.vocab.find((item) => item.word === word && item.lang === lang) || null;
}

function currentSavedEntry() {
  const sel = state.selectedWord;
  if (!sel) return null;
  return savedEntryForBook(sel.word, sel.lang, state.book?.id);
}

function currentSavedSentence() {
  const text = String(state.sentenceText || '').trim();
  if (!text || !state.book) return null;
  return state.sentences.find(
    (item) => item.bookId === state.book.id
      && item.chapterIndex === state.chapterIndex
      && item.text === text
  ) || null;
}

function savedWordSet(lang = state.book?.language) {
  return new Set(
    state.vocab
      .filter((item) => !lang || item.lang === lang)
      .map((item) => item.word)
  );
}

function readProgressMirror(bookId) {
  try {
    const map = JSON.parse(localStorage.getItem(PROGRESS_MIRROR_KEY) || '{}');
    return map[bookId] || null;
  } catch {
    return null;
  }
}

function writeProgressMirror(record) {
  try {
    const map = JSON.parse(localStorage.getItem(PROGRESS_MIRROR_KEY) || '{}');
    map[record.bookId] = record;
    const entries = Object.entries(map)
      .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
      .slice(0, 60);
    localStorage.setItem(PROGRESS_MIRROR_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* modo privado: o IndexedDB continua sendo a fonte principal */
  }
}

function clearProgressMirror(bookId) {
  try {
    const map = JSON.parse(localStorage.getItem(PROGRESS_MIRROR_KEY) || '{}');
    if (!(bookId in map)) return;
    delete map[bookId];
    localStorage.setItem(PROGRESS_MIRROR_KEY, JSON.stringify(map));
  } catch {
    /* sem espelho para limpar */
  }
}

async function refreshData() {
  const [books, vocab, progressList, highlights, sentences] = await Promise.all([
    getAll('books'),
    getVocab(),
    getAll('progress'),
    getAll('highlights'),
    getAll('sentences')
  ]);
  const progressMap = new Map(progressList.map((entry) => [entry.bookId, entry]));
  state.books = books
    .map((book) => ({ ...book, progress: progressMap.get(book.id) || null }))
    .sort((a, b) => (b.lastOpenedAt || b.addedAt || 0) - (a.lastOpenedAt || a.addedAt || 0));
  state.highlights = highlights
    .map((item) => ({ ...item, color: HIGHLIGHT_COLORS.includes(item.color) ? item.color : 'yellow' }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  state.sentences = sentences.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const normalized = vocab.map((item) => withSrs(item));
  const missing = normalized.filter((item, index) => !vocab[index].srs);
  if (missing.length) {
    Promise.all(missing.map((item) => put('vocab', item))).catch(() => { /* ajusta na próxima abertura */ });
  }
  state.vocab = normalized;
}

function totalDue() {
  return state.vocab.filter((item) => isDue(item)).length;
}

function topbarHtml(active) {
  const due = totalDue();
  const navButton = (action, icon, label, count, key, extraClass = 'ghost') => `
    <button class="btn ${extraClass} nav-btn ${active === key ? 'is-active' : ''}" data-action="${action}">
      ${icon}<span class="btn-label">${label}</span>
      ${count ? `<span class="count">${count}</span>` : ''}
    </button>`;

  return `
    <header class="topbar">
      <a class="brand" href="#" data-action="home" aria-label="${escapeHtml(t('brand.home'))}">
        <span class="brand-dot"></span>${escapeHtml(t('brand'))}
      </a>
      <nav class="topbar-actions" aria-label="${escapeHtml(t('nav.mainActions'))}">
        ${navButton('open-vocab', icons.bookmark, t('nav.vocab'), state.vocab.length, 'vocab')}
        ${navButton('open-highlights', icons.highlighter, t('nav.highlights'), state.highlights.length, 'highlights')}
        ${navButton('open-review', icons.cards, t('nav.review'), due, 'review')}
        ${active === 'library' ? `
          <button class="btn primary" data-action="add-book">
            ${icons.plus}<span class="btn-label">${escapeHtml(t('nav.add'))}</span>
          </button>` : ''}
        <button class="icon-btn" data-action="open-settings" aria-label="${escapeHtml(t('nav.settings'))}" title="${escapeHtml(t('nav.settings'))}">
          ${icons.settings}
        </button>
        <button class="icon-btn" data-action="toggle-theme" aria-label="${escapeHtml(t('nav.theme'))}" title="${escapeHtml(t('nav.theme'))}">
          <span data-theme-icon>${themeIcon()}</span>
        </button>
      </nav>
    </header>
  `;
}

function siteFooterHtml() {
  return `
    <footer class="site-footer">
      <span>${escapeHtml(t('footer.madeBy'))} <strong>Pedro G. C. Rocha</strong> e <strong>Big Pickle</strong></span>
      <span class="site-footer__brand" aria-hidden="true">${escapeHtml(t('brand'))}</span>
    </footer>
  `;
}

async function rerenderCurrentView() {
  if (state.view === 'reader' && state.book) {
    await saveProgressNow();
    await openBook(state.book.id);
  } else if (state.view === 'vocab') {
    renderVocab();
  } else if (state.view === 'highlights') {
    renderHighlights();
  } else if (state.view === 'review') {
    renderReview();
  } else {
    renderLibrary();
  }
}

async function handleCommonAction(event, target) {
  const action = target.dataset.action;
  if (action === 'home') {
    event.preventDefault();
    renderLibrary();
    return true;
  }
  if (action === 'open-vocab') {
    await openVocab();
    return true;
  }
  if (action === 'open-highlights') {
    await openHighlights();
    return true;
  }
  if (action === 'open-review') {
    await openReview();
    return true;
  }
  if (action === 'open-settings') {
    openSettingsDialog();
    return true;
  }
  if (action === 'toggle-theme') {
    state.settings = saveSettings({ theme: resolvedTheme() === 'dark' ? 'light' : 'dark' });
    refreshThemeControls();
    return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Popovers                                                            */
/* ------------------------------------------------------------------ */

function closePopover() {
  if (activePopover) {
    activePopover.remove();
    activePopover = null;
  }
  if (popoverCleanup) {
    popoverCleanup();
    popoverCleanup = null;
  }
}

function mountPopover(element, { onOutside } = {}) {
  closePopover();
  document.body.appendChild(element);
  activePopover = element;

  const onPointerDown = (event) => {
    if (!element.contains(event.target)) {
      if (onOutside) onOutside();
      closePopover();
    }
  };
  const timer = setTimeout(() => document.addEventListener('mousedown', onPointerDown), 0);
  const onKey = (event) => {
    if (event.key === 'Escape') {
      if (onOutside) onOutside();
      closePopover();
    }
  };
  document.addEventListener('keydown', onKey);
  popoverCleanup = () => {
    clearTimeout(timer);
    document.removeEventListener('mousedown', onPointerDown);
    document.removeEventListener('keydown', onKey);
  };
  return element;
}

/* ------------------------------------------------------------------ */
/* Metas diárias e ofensiva                                            */
/* ------------------------------------------------------------------ */

const GOAL_ORDER = ['saved', 'read', 'minutes'];
const GOAL_META = {
  saved: { icon: 'fire' },
  read: { icon: 'bookOpen' },
  minutes: { icon: 'clock' }
};

function goalUnitLabel(type) {
  return t(`goals.${type}`);
}

function goalSettingLabel(type) {
  return t(`goals.setting.${type}`);
}

function weekdayLabels() {
  const formatter = new Intl.DateTimeFormat(localeTag(), { weekday: 'short' });
  const base = new Date(2024, 0, 7); // domingo
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(base);
    date.setDate(base.getDate() + index);
    const label = formatter.format(date).replace('.', '');
    return [index, label.charAt(0).toUpperCase() + label.slice(1)];
  });
}

const goalCountFormatter = () => new Intl.NumberFormat(localeTag());

function formatGoalCount(value) {
  return goalCountFormatter().format(Math.max(0, Math.round(Number(value) || 0)));
}

function goalEntry(lang) {
  if (!lang) return null;
  const entry = state.settings.goals?.[lang];
  if (!entry) return null;
  const types = GOAL_ORDER.filter((type) => Number(entry[type]) > 0);
  return types.length ? { lang, types } : null;
}

function goalLanguages() {
  return Object.keys(LANGUAGES).filter((code) => goalEntry(code));
}

function activeStreakWeekdays(source = state.settings.streakDays) {
  const raw = Array.isArray(source) ? source : defaultSettings.streakDays;
  const days = new Set(
    raw.map(Number).filter((value) => Number.isInteger(value) && value >= 0 && value <= 6)
  );
  return days.size ? days : new Set(defaultSettings.streakDays);
}

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function wordsPerDay(lang) {
  const counts = new Map();
  for (const item of state.vocab) {
    if (item.lang !== lang || !item.createdAt) continue;
    const key = localDateKey(new Date(item.createdAt));
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function goalDayValues(lang, date, savedCounts = wordsPerDay(lang), stats = readStats()) {
  const stat = dayStats(stats, lang, date);
  return {
    saved: (savedCounts.get(localDateKey(date)) || 0) + stat.bonus.saved,
    read: stat.words + stat.bonus.read,
    minutes: stat.minutes + stat.bonus.minutes
  };
}

function goalInfos(lang, date = new Date()) {
  const entry = goalEntry(lang);
  if (!entry) return [];
  const savedCounts = wordsPerDay(lang);
  const stats = readStats();
  const values = goalDayValues(lang, date, savedCounts, stats);

  return entry.types.map((type) => {
    const goal = Number(state.settings.goals[lang][type]) || 0;
    const count = values[type];
    return {
      lang,
      key: type,
      icon: GOAL_META[type].icon,
      label: goalUnitLabel(type),
      goal,
      count,
      displayCount: type === 'minutes' ? Math.floor(count) : count,
      percent: Math.min(100, Math.round((count / goal) * 100)),
      complete: count >= goal
    };
  });
}

function goalStreak(lang) {
  const entry = goalEntry(lang);
  if (!entry) return 0;
  const weekdays = activeStreakWeekdays();
  const savedCounts = wordsPerDay(lang);
  const stats = readStats();
  const cursor = new Date();
  cursor.setHours(12, 0, 0, 0);
  let streak = 0;

  // Hoje ainda está em andamento: a sequência só é quebrada quando um dia
  // ativo anterior termina sem atingir todas as metas do idioma.
  for (let index = 0; index < 3660; index += 1) {
    if (weekdays.has(cursor.getDay())) {
      const values = goalDayValues(lang, cursor, savedCounts, stats);
      const complete = entry.types.every((type) => {
        const goal = Number(state.settings.goals[lang][type]) || 0;
        return goal > 0 ? values[type] >= goal : true;
      });
      if (complete) streak += 1;
      else if (index > 0) break;
    }
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function goalStreakLabel(streak) {
  if (!streak) return t('goals.none');
  return tn('goals.days', streak);
}

function goalRowHtml(info) {
  return `
    <div class="goal-row ${info.complete ? 'is-complete' : ''}"
      data-goal-lang="${info.lang}" data-goal-type="${info.key}"
      title="${escapeHtml(t('goals.markDone'))}">
      <span class="goal-row__icon">${icons[info.icon]}</span>
      <span class="goal-row__text">
        ${escapeHtml(t('goals.progress', {
          count: formatGoalCount(info.displayCount),
          goal: formatGoalCount(info.goal),
          label: info.label
        }))}
      </span>
      <span class="goal-row__state">${info.complete ? escapeHtml(t('goals.done')) : `${info.percent}%`}</span>
      <span class="goal-row__bar" role="progressbar" aria-valuemin="0" aria-valuemax="${info.goal}"
        aria-valuenow="${Math.min(Math.round(info.count), info.goal)}"
        aria-label="${escapeHtml(t('goals.aria', { label: info.label, lang: languageName(info.lang) }))}">
        <span style="width:${info.percent}%"></span>
      </span>
    </div>
  `;
}

function goalCardHtml(lang) {
  const infos = goalInfos(lang);
  if (!infos.length) return '';
  const streak = goalStreak(lang);
  const complete = infos.every((info) => info.complete);
  return `
    <article class="goal-card ${complete ? 'is-complete' : ''}" data-lang="${lang}">
      <div class="goal-card__top">
        <span class="lang-badge">${languageShort(lang)}</span>
        <span class="goal-card__lang">${languageName(lang)}</span>
        <span class="goal-card__streak ${streak ? '' : 'is-empty'}"
          title="${escapeHtml(t('goals.streakTitle'))}">
          ${icons.fire}<span>${goalStreakLabel(streak)}</span>
        </span>
      </div>
      <div class="goal-card__rows">
        ${infos.map(goalRowHtml).join('')}
      </div>
    </article>
  `;
}

function goalSummaryHtml() {
  const langs = goalLanguages();
  if (!langs.length) return '<section class="goal-summary" id="goal-summary" hidden></section>';
  return `
    <section class="goal-summary" id="goal-summary">
      <div class="goal-summary__head">
        <h2>${escapeHtml(t('goals.title'))}</h2>
        <p>${escapeHtml(t('goals.body'))}</p>
      </div>
      <div class="goal-cards">
        ${langs.map(goalCardHtml).join('')}
      </div>
    </section>
  `;
}

function goalBadgeTitle(info) {
  const unit = goalUnitLabel(info.key);
  return t('goals.aria', { label: unit, lang: languageName(info.lang) })
    + ' · '
    + t('goals.progress', {
      count: formatGoalCount(info.displayCount),
      goal: formatGoalCount(info.goal),
      label: unit
    })
    + ' · '
    + t('goals.markDone');
}

function readerGoalBadgeHtml(info) {
  return `
    <div class="goal-badge ${info.complete ? 'is-complete' : ''}" id="reader-goal-${info.key}"
      data-goal-lang="${info.lang}" data-goal-type="${info.key}" role="status"
      title="${goalBadgeTitle(info)}">
      <span class="goal-badge__top">
        <span class="goal-fire">${icons[info.icon]}</span>
        <span class="goal-badge__count">${formatGoalCount(info.displayCount)}/${formatGoalCount(info.goal)}</span>
      </span>
      <span class="goal-badge__bar"><span style="width:${info.percent}%"></span></span>
    </div>
  `;
}

function readerGoalBadgesHtml() {
  const infos = goalInfos(state.book?.language);
  if (!infos.length) return '';
  return `
    <div class="reader-goals" id="reader-goals" data-goals="${infos.map((info) => info.key).join(',')}">
      ${infos.map(readerGoalBadgeHtml).join('')}
    </div>
  `;
}

function bumpGoalBadge(type) {
  const badge = document.getElementById(`reader-goal-${type}`);
  if (!badge) return;
  badge.classList.remove('is-bump');
  void badge.offsetWidth;
  badge.classList.add('is-bump');
  window.setTimeout(() => badge.classList.remove('is-bump'), 800);
}

function updateReaderGoalBadges(animateType = '') {
  const holder = document.getElementById('reader-goals');
  if (!holder) return;
  const infos = goalInfos(state.book?.language);
  if (!infos.length) {
    holder.remove();
    return;
  }

  const signature = infos.map((info) => info.key).join(',');
  if (holder.dataset.goals !== signature) {
    holder.dataset.goals = signature;
    holder.innerHTML = infos.map(readerGoalBadgeHtml).join('');
  }

  for (const info of infos) {
    const badge = document.getElementById(`reader-goal-${info.key}`);
    if (!badge) continue;
    badge.classList.toggle('is-complete', info.complete);
    badge.title = goalBadgeTitle(info);
    const count = badge.querySelector('.goal-badge__count');
    if (count) count.textContent = `${formatGoalCount(info.displayCount)}/${formatGoalCount(info.goal)}`;
    const fill = badge.querySelector('.goal-badge__bar span');
    if (fill) fill.style.width = `${info.percent}%`;
  }

  if (animateType) bumpGoalBadge(animateType);
}

function refreshGoalUI(animateType = '') {
  const summary = document.getElementById('goal-summary');
  if (summary) summary.outerHTML = goalSummaryHtml();
  if (state.view === 'reader') updateReaderGoalBadges(animateType);
}

/* Menu de contexto das metas: marca uma meta como cumprida manualmente. */

let goalMenuBound = false;

function ensureGoalMenu() {
  const existing = document.getElementById('goal-menu');
  if (existing) return existing;

  const menu = document.createElement('div');
  menu.className = 'reader-menu goal-menu';
  menu.id = 'goal-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  menu.innerHTML = `
    <div class="goal-menu__head" id="goal-menu-head"></div>
    <button class="reader-menu__item" type="button" data-goal-action="done" role="menuitem">
      ${icons.check}<span>${escapeHtml(t('goals.done'))}</span>
    </button>
  `;
  document.body.appendChild(menu);

  menu.addEventListener('click', (event) => {
    if (!event.target.closest('[data-goal-action="done"]')) return;
    const target = state.goalMenuTarget;
    closeGoalMenu();
    if (target) markGoalDone(target.lang, target.type);
  });

  return menu;
}

function closeGoalMenu() {
  const menu = document.getElementById('goal-menu');
  if (menu) menu.hidden = true;
  state.goalMenuTarget = null;
}

function openGoalMenu(x, y, lang, type) {
  const menu = ensureGoalMenu();
  if (!menu) return;

  const head = document.getElementById('goal-menu-head');
  if (head) head.textContent = `${languageName(lang)} · ${goalUnitLabel(type)}`;

  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
  const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
  menu.style.left = `${clamp(x, margin, maxLeft)}px`;
  menu.style.top = `${clamp(y, margin, maxTop)}px`;
}

function markGoalDone(lang, type) {
  const info = goalInfos(lang).find((item) => item.key === type);
  if (!info) return;
  if (info.complete) {
    toast(t('goals.done'));
    return;
  }

  const missing = info.goal - info.count;
  if (!(missing > 0)) return;

  addGoalBonus(lang, type, missing);
  refreshGoalUI(type);
  toast(t('goals.doneToast', { label: goalUnitLabel(type), lang: languageName(lang) }));
}

function bindGoalMenu() {
  ensureGoalMenu();
  if (goalMenuBound) return;
  goalMenuBound = true;

  document.addEventListener('contextmenu', (event) => {
    if (event.target.closest?.('#goal-menu')) {
      event.preventDefault();
      return;
    }
    const target = event.target.closest?.('[data-goal-lang][data-goal-type]');
    if (!target) return;
    event.preventDefault();
    state.goalMenuTarget = {
      lang: target.dataset.goalLang,
      type: target.dataset.goalType
    };
    openGoalMenu(event.clientX, event.clientY, state.goalMenuTarget.lang, state.goalMenuTarget.type);
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest?.('#goal-menu')) closeGoalMenu();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeGoalMenu();
  });

  window.addEventListener('resize', closeGoalMenu);
  document.addEventListener('scroll', closeGoalMenu, true);
}

/* ------------------------------------------------------------------ */
/* Biblioteca                                                          */
/* ------------------------------------------------------------------ */

function bookReadingStatus(book) {
  const percent = clamp(book.progress?.percent || 0, 0, 100);
  if (percent >= 99.5) return 'done';
  if (percent > 0) return 'reading';
  return 'new';
}

function libraryLanguages() {
  const present = new Set(state.books.map((book) => book.language));
  return Object.keys(LANGUAGES).filter((code) => present.has(code));
}

function libraryFilteredBooks() {
  return state.books.filter((book) => {
    if (state.libraryLang !== 'all' && book.language !== state.libraryLang) return false;
    if (state.libraryStatus !== 'all' && bookReadingStatus(book) !== state.libraryStatus) return false;
    return true;
  });
}

function libraryFiltersHtml() {
  const languages = libraryLanguages();
  if (state.libraryLang !== 'all' && !languages.includes(state.libraryLang)) {
    state.libraryLang = 'all';
  }
  const languagePool = state.libraryLang === 'all'
    ? state.books
    : state.books.filter((book) => book.language === state.libraryLang);
  const statusCountsMap = { all: languagePool.length, new: 0, reading: 0, done: 0 };
  for (const book of languagePool) statusCountsMap[bookReadingStatus(book)] += 1;

  const statusLabels = [
    ['all', t('status.all')],
    ['new', t('status.new')],
    ['reading', t('status.reading')],
    ['done', t('status.done')]
  ];

  return `
    <div class="library-filters">
      <div class="filter-row" role="group" aria-label="${escapeHtml(t('library.filterLang'))}">
        <span class="filter-label">${escapeHtml(t('filters.language'))}</span>
        <div class="filter-chips">
          <button class="filter-chip ${state.libraryLang === 'all' ? 'is-active' : ''}"
            data-action="library-lang" data-lang="all" aria-pressed="${state.libraryLang === 'all'}">
            ${escapeHtml(t('filters.all'))}<span>${state.books.length}</span>
          </button>
          ${languages.map((code) => {
            const count = state.books.filter((book) => book.language === code).length;
            return `
              <button class="filter-chip ${state.libraryLang === code ? 'is-active' : ''}"
                data-action="library-lang" data-lang="${code}" aria-pressed="${state.libraryLang === code}">
                <span class="lang-badge">${languageShort(code)}</span>${escapeHtml(languageName(code))}<span>${count}</span>
              </button>`;
          }).join('')}
        </div>
      </div>
      <div class="filter-row" role="group" aria-label="${escapeHtml(t('library.filterStatus'))}">
        <span class="filter-label">${escapeHtml(t('filters.status'))}</span>
        <div class="filter-chips">
          ${statusLabels.map(([value, label]) => `
            <button class="filter-chip ${state.libraryStatus === value ? 'is-active' : ''}"
              data-action="library-status" data-status="${value}" aria-pressed="${state.libraryStatus === value}">
              ${escapeHtml(label)}<span>${statusCountsMap[value]}</span>
            </button>`).join('')}
        </div>
      </div>
    </div>
  `;
}

function libraryFilterEmpty() {
  return `
    <section class="empty empty--compact">
      <div class="empty-icon">${icons.search}</div>
      <h2>${escapeHtml(t('library.filterEmpty.title'))}</h2>
      <p>${escapeHtml(t('library.filterEmpty.body'))}</p>
      <div class="empty-actions">
        <button class="btn ghost" data-action="library-clear-filters">${escapeHtml(t('library.clearFilters'))}</button>
      </div>
    </section>
  `;
}

function renderLibrary() {
  runCleanups();
  state.view = 'library';
  state.book = null;
  state.content = null;
  state.sidebarOpen = false;
  document.body.className = 'view-library';
  document.title = `${t('brand')} — ${t('library.title')}`;

  const totalWords = state.vocab.length;
  const readCount = state.books.filter((book) => bookReadingStatus(book) !== 'new').length;
  const filtered = libraryFilteredBooks();

  app.innerHTML = `
    ${topbarHtml('library')}

    <main class="library">
      <div class="library-head">
        <div>
          <h1>${escapeHtml(t('library.title'))}</h1>
          <p class="subtitle">
            ${state.books.length
              ? escapeHtml(t('library.summary', {
                  books: tn('library.books', state.books.length),
                  reading: readCount,
                  words: tn('library.words', totalWords)
                }))
              : escapeHtml(t('library.subtitleEmpty'))}
          </p>
        </div>
        ${state.books.length ? `
          <div class="library-add-group">
            <button class="btn ghost library-add" data-action="add-paste">
              ${icons.plus}<span class="btn-label">${escapeHtml(t('library.addPaste'))}</span>
            </button>
            <button class="btn ghost library-add" data-action="add-book">
              ${icons.plus}<span class="btn-label">${escapeHtml(t('library.add'))}</span>
            </button>
          </div>` : ''}
      </div>

      ${goalSummaryHtml()}

      ${state.books.length ? libraryFiltersHtml() : ''}

      ${!state.books.length
        ? emptyLibrary()
        : filtered.length
          ? `<div class="book-grid">
              ${filtered.map(bookCard).join('')}
            </div>`
          : libraryFilterEmpty()}

      ${siteFooterHtml()}
    </main>

    <input id="file-input" type="file" accept=".epub,.pdf,.txt,.srt,application/epub+zip,application/pdf,text/plain" multiple hidden>

    <div class="drop-zone" id="drop-zone" aria-hidden="true">
      <div class="drop-zone__inner">
        ${icons.bookOpen}
        <strong>${escapeHtml(t('drop.title'))}</strong>
        <span>${escapeHtml(t('drop.formats'))}</span>
      </div>
    </div>
  `;

  bindLibrary();
  refreshThemeControls();
}

function bookCard(book) {
  const percent = clamp(book.progress?.percent || 0, 0, 100);
  const finished = percent >= 99.5;
  const cover = book.cover
    ? `<img src="${escapeHtml(book.cover)}" alt="" loading="lazy">`
    : initialsCover(book);

  return `
    <article class="book-card" data-book-id="${escapeHtml(book.id)}">
      <button class="book-open" data-action="open-book" data-id="${escapeHtml(book.id)}"
        aria-label="${escapeHtml(t('book.open', { title: book.title }))}">
        <div class="cover">${cover}</div>
        <div class="book-info">
          <h3 class="book-title">${escapeHtml(book.title)}</h3>
          <p class="book-author">${escapeHtml(book.author || t('book.authorUnknown'))}</p>
          <div class="book-progress">
            <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"
              aria-valuenow="${Math.round(percent)}" aria-label="${escapeHtml(t('book.progress'))}">
              <span style="width:${percent}%"></span>
            </div>
            <span class="pct">${percentLabel(percent)}</span>
          </div>
          <div class="book-foot">
            <span class="book-tags">
              <span class="lang-badge">${languageShort(book.language)}</span>
              <span class="format-badge">${String(book.format || 'epub').toUpperCase()}</span>
            </span>
            <span class="book-state">${escapeHtml(finished ? t('book.state.done') : percent > 0 ? t('book.state.continue') : t('book.state.new'))}</span>
          </div>
        </div>
      </button>
      <button class="card-more" data-action="book-menu" data-id="${escapeHtml(book.id)}"
        aria-label="${escapeHtml(t('book.options', { title: book.title }))}" title="${escapeHtml(t('book.options', { title: book.title }))}">
        ${icons.more}
      </button>
    </article>
  `;
}

function emptyLibrary() {
  return `
    <section class="empty">
      <div class="empty-icon">${icons.bookOpen}</div>
      <h2>${escapeHtml(t('library.empty.title'))}</h2>
      <p>${escapeHtml(t('library.empty.body'))}</p>
      <div class="empty-actions">
        <button class="btn primary" data-action="add-book">${icons.plus} ${escapeHtml(t('library.empty.choose'))}</button>
        <button class="btn ghost" data-action="add-paste">${icons.plus} ${escapeHtml(t('library.addPaste'))}</button>
        <button class="btn ghost" data-action="sample">${escapeHtml(t('library.empty.sample'))}</button>
      </div>
      <p class="empty-hint">${escapeHtml(t('library.empty.hint'))}</p>
    </section>
  `;
}

function bindLibrary() {
  const input = document.getElementById('file-input');
  const dropZone = document.getElementById('drop-zone');

  app.addEventListener('click', onLibraryClick);
  addCleanup(() => app.removeEventListener('click', onLibraryClick));

  input?.addEventListener('change', async () => {
    const files = [...(input.files || [])];
    input.value = '';
    await handleFiles(files);
  });

  let dragDepth = 0;
  const onDragEnter = (event) => {
    if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
    event.preventDefault();
    dragDepth += 1;
    dropZone?.classList.add('is-active');
  };
  const onDragOver = (event) => {
    if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
  };
  const onDragLeave = () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropZone?.classList.remove('is-active');
  };
  const onDrop = async (event) => {
    event.preventDefault();
    dragDepth = 0;
    dropZone?.classList.remove('is-active');
    if (event.dataTransfer?.files?.length) {
      await handleFiles([...event.dataTransfer.files]);
    }
  };

  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);
  addCleanup(() => {
    window.removeEventListener('dragenter', onDragEnter);
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('dragleave', onDragLeave);
    window.removeEventListener('drop', onDrop);
  });
}

async function onLibraryClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;

  if (await handleCommonAction(event, target)) return;

  const action = target.dataset.action;
  if (action === 'add-book') {
    document.getElementById('file-input')?.click();
  } else if (action === 'add-paste') {
    await openPasteDialog();
  } else if (action === 'sample') {
    await addSampleBook();
  } else if (action === 'open-book') {
    await openBook(target.dataset.id);
  } else if (action === 'book-menu') {
    const book = state.books.find((item) => item.id === target.dataset.id);
    if (book) openBookMenu(target, book);
  } else if (action === 'library-lang') {
    state.libraryLang = target.dataset.lang || 'all';
    renderLibrary();
  } else if (action === 'library-status') {
    state.libraryStatus = target.dataset.status || 'all';
    renderLibrary();
  } else if (action === 'library-clear-filters') {
    state.libraryLang = 'all';
    state.libraryStatus = 'all';
    renderLibrary();
  }
}

function openBookMenu(anchor, book) {
  const pop = document.createElement('div');
  pop.className = 'popover';
  pop.dataset.popover = '';
  pop.innerHTML = `
    <button data-menu="continue">${icons.bookOpen}<span>${escapeHtml(t('book.continue'))}</span></button>
    <button data-menu="reset" ${book.progress ? '' : 'disabled'}>${icons.arrowLeft}<span>${escapeHtml(t('book.restart'))}</span></button>
    <hr>
    <button data-menu="remove" class="is-danger">${icons.trash}<span>${escapeHtml(t('book.remove'))}</span></button>
  `;

  mountPopover(pop);
  const rect = anchor.getBoundingClientRect();
  const width = 214;
  pop.style.top = `${Math.min(window.innerHeight - 200, rect.bottom + 8)}px`;
  pop.style.left = `${Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width))}px`;

  pop.addEventListener('click', async (event) => {
    const item = event.target.closest('[data-menu]');
    if (!item) return;
    const action = item.dataset.menu;
    closePopover();

    if (action === 'continue') {
      await openBook(book.id);
    } else if (action === 'reset') {
      const confirmed = await confirmDialog({
        title: t('book.restart.title'),
        message: t('book.restart.message'),
        confirmLabel: t('book.restart.confirm'),
        cancelLabel: t('actions.cancel')
      });
      if (confirmed) {
        await remove('progress', book.id);
        clearProgressMirror(book.id);
        await refreshData();
        renderLibrary();
        toast(t('book.restart.toast'));
      }
    } else if (action === 'remove') {
      const confirmed = await confirmDialog({
        title: t('book.remove.title'),
        message: t('book.remove.message', { title: book.title }),
        confirmLabel: t('book.remove.confirm'),
        cancelLabel: t('actions.cancel'),
        danger: true
      });
      if (confirmed) {
        await deleteBookData(book.id);
        clearProgressMirror(book.id);
        await refreshData();
        renderLibrary();
        toast(t('book.remove.toast'));
      }
    }
  });
}

/* Importação ------------------------------------------------------- */

async function handleFiles(files) {
  const accepted = files.filter((file) => /\.(epub|pdf|txt|srt)$/i.test(file.name));
  if (!accepted.length) {
    toast(t('drop.formats'), 'error');
    return;
  }

  let added = 0;
  for (const file of accepted) {
    try {
      const ok = await importBookFile(file);
      if (ok) added += 1;
    } catch (error) {
      console.error(error);
      toast(error?.message || t('import.fileError', { name: file.name }), 'error', 5000);
    }
  }

  await refreshData();
  renderLibrary();
  if (added) toast(tn('import.added', added));
}

async function importBookFile(file) {
  const extension = (file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '');
  const isPdf = extension === 'pdf';
  const dialog = progressDialog(t('import.opening', { name: file.name }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  let parsed;
  let buffer = null;
  try {
    if (isPdf) {
      buffer = await file.arrayBuffer();
      // Clona para o PDF.js: o worker pode transferir (detach) o buffer original.
      parsed = await parsePdf(buffer.slice(0), file.name, (done, total) => {
        dialog.setMessage(t('import.readingPage', { done, total }));
      });
    } else if (extension === 'txt' || extension === 'srt') {
      buffer = await file.arrayBuffer();
      const chapterLabel = (n) => t('chapter.part', { n });
      parsed = extension === 'srt'
        ? parseSrt(buffer, file.name, { chapterLabel })
        : parseTxt(buffer, file.name, { chapterLabel });
    } else {
      parsed = await parseEpub(await file.arrayBuffer(), file.name);
      parsed.format = 'epub';
    }
  } finally {
    dialog.close();
  }

  const duplicate = state.books.find(
    (book) => book.fileName === file.name && book.totalChars === parsed.totalChars
  );
  if (duplicate) {
    toast(`“${parsed.title}” já está na biblioteca.`);
    return false;
  }

  const meta = await askBookMeta(parsed);
  if (!meta) return false;

  await persistParsedBook(parsed, meta, buffer);
  return true;
}

function askBookMeta(parsed) {
  const options = SUPPORTED_LANGUAGES.map((code) => ({
    value: code,
    label: languageLabel(code)
  }));
  const kind = String(parsed.format || 'epub').toUpperCase();
  const fields = [
    { name: 'title', label: t('import.field.title'), value: parsed.title, required: true },
    { name: 'author', label: t('import.field.author'), value: parsed.author },
    { name: 'language', label: t('import.field.language'), type: 'select', value: parsed.language, options }
  ];

  if (parsed.format === 'pdf') {
    fields.push({
      name: 'pdfMode',
      label: t('import.field.pdfMode'),
      type: 'select',
      value: 'page',
      options: [
        { value: 'page', label: t('import.pdfPage') },
        { value: 'text', label: t('import.pdfText') }
      ]
    });
  }

  const languageList = SUPPORTED_LANGUAGES.map(languageLabel).join(', ');
  const description = t('import.description', {
    kind,
    chapters: chapterCountLabel(parsed.chapters.length),
    chars: parsed.totalChars.toLocaleString(localeTag()),
    languages: languageList
  }) + (parsed.format === 'pdf' ? t('import.descriptionPdf') : '');

  return formDialog({
    title: t('import.title'),
    description,
    confirmLabel: t('import.confirm'),
    cancelLabel: t('actions.cancel'),
    fields
  }).then((values) => {
    if (!values) return null;
    return {
      title: values.title || parsed.title,
      author: values.author || t('book.authorUnknown'),
      language: SUPPORTED_LANGUAGES.includes(values.language) ? values.language : parsed.language,
      pdfMode: parsed.format === 'pdf' && values.pdfMode === 'text' ? 'text' : 'page'
    };
  });
}

async function persistParsedBook(parsed, meta, pdfBuffer = null) {
  const id = makeId();
  const now = Date.now();
  const pdfMode = parsed.format === 'pdf' ? (meta.pdfMode === 'text' ? 'text' : 'page') : null;
  const book = {
    id,
    title: meta.title,
    author: meta.author,
    language: meta.language,
    cover: parsed.cover || '',
    fileName: parsed.fileName || '',
    format: parsed.format || 'epub',
    pdfMode,
    chapterCount: parsed.chapters.length,
    totalChars: parsed.totalChars,
    addedAt: now,
    lastOpenedAt: 0
  };
  await put('books', book);

  const contentRecord = {
    bookId: id,
    totalChars: parsed.totalChars,
    chapters: parsed.chapters
  };
  if (pdfMode === 'page' && pdfBuffer) contentRecord.pdfData = pdfBuffer;
  await put('contents', contentRecord);
  return book;
}

async function addSampleBook() {
  try {
    const response = await fetch('exemplos/lantern-keeper.epub');
    if (!response.ok) throw new Error(t('sample.missing'));
    const buffer = await response.arrayBuffer();
    const dialog = progressDialog(t('import.sample.preparing'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    let parsed;
    try {
      parsed = await parseEpub(buffer, 'the-lantern-keeper.epub');
    } finally {
      dialog.close();
    }
    const exists = state.books.some(
      (book) => book.fileName === 'the-lantern-keeper.epub' || book.title === parsed.title
    );
    if (exists) {
      toast(t('import.sample.exists'));
      return;
    }
    await persistParsedBook(parsed, {
      title: parsed.title,
      author: parsed.author,
      language: parsed.language
    });
    await refreshData();
    renderLibrary();
    toast(t('import.sample.added'));
  } catch (error) {
    console.error(error);
    toast(error?.message || t('import.sample.error'), 'error');
  }
}

/* Colar texto ------------------------------------------------------ */

async function openPasteDialog() {
  const languageOptions = SUPPORTED_LANGUAGES.map((code) => ({
    value: code,
    label: languageLabel(code)
  }));
  const values = await formDialog({
    title: t('import.paste.title'),
    description: t('import.paste.description'),
    confirmLabel: t('import.paste.confirm'),
    cancelLabel: t('actions.cancel'),
    fields: [
      {
        name: 'title',
        label: t('import.paste.field.title'),
        value: '',
        placeholder: t('import.paste.defaultTitle')
      },
      {
        name: 'language',
        label: t('import.paste.field.language'),
        type: 'select',
        value: getLocale() || 'en',
        options: languageOptions
      },
      {
        name: 'text',
        label: t('import.paste.field.text'),
        type: 'textarea',
        rows: 12,
        required: true,
        placeholder: t('import.paste.placeholder')
      }
    ]
  });
  if (!values) return;

  if (!String(values.text || '').trim()) {
    toast(t('import.paste.empty'), 'error');
    return;
  }

  try {
    const parsed = parsePastedText(values.text, {
      title: values.title || t('import.paste.defaultTitle'),
      language: SUPPORTED_LANGUAGES.includes(values.language) ? values.language : '',
      chapterLabel: (n) => t('chapter.part', { n })
    });
    const meta = await askBookMeta(parsed);
    if (!meta) return;
    await persistParsedBook(parsed, meta);
    await refreshData();
    renderLibrary();
    toast(t('import.paste.toast'));
  } catch (error) {
    console.error(error);
    toast(error?.message || t('import.sample.error'), 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Vocabulário                                                         */
/* ------------------------------------------------------------------ */

function vocabBaseFiltered() {
  const query = state.vocabQuery.trim().toLowerCase();
  return state.vocab.filter((item) => {
    if (state.vocabBook !== 'all' && item.bookId !== state.vocabBook) return false;
    if (!query) return true;
    return [item.word, item.display, item.translation, item.context, item.bookTitle]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query));
  });
}

function filteredVocab() {
  const items = vocabBaseFiltered();
  if (state.vocabStatus === 'all') return items;
  return items.filter((item) => statusOf(item) === state.vocabStatus);
}

function vocabStatusChipsHtml() {
  const counts = statusCounts(vocabBaseFiltered());
  const chips = [
    ['all', t('vocab.chip.all'), counts.all],
    ['new', t('vocab.chip.new'), counts.new],
    ['learning', t('vocab.chip.learning'), counts.learning],
    ['review', t('vocab.chip.review'), counts.review]
  ];
  return `
    <div class="status-chips" id="vocab-status" role="group" aria-label="${escapeHtml(t('vocab.filterStatus'))}">
      ${chips.map(([value, label, count]) => `
        <button class="status-chip ${state.vocabStatus === value ? 'is-active' : ''}"
          data-action="vocab-status" data-status="${value}" aria-pressed="${state.vocabStatus === value}">
          ${escapeHtml(label)}<span>${count}</span>
        </button>
      `).join('')}
      <span class="status-due">${escapeHtml(t('vocab.dueToday', { n: counts.due }))}</span>
    </div>
  `;
}

async function openVocab() {
  await refreshData();
  runCleanups();
  state.view = 'vocab';
  state.vocabQuery = '';
  state.vocabBook = 'all';
  state.vocabStatus = 'all';
  document.body.className = 'view-vocab';
  document.title = `${t('vocab.title')} — ${t('brand')}`;
  renderVocab();
}

function renderVocab() {
  runCleanups();
  state.view = 'vocab';
  document.body.className = 'view-vocab';
  const booksInVocab = [...new Map(state.vocab.map((item) => [item.bookId, item.bookTitle])).entries()];
  const due = totalDue();

  app.innerHTML = `
    ${topbarHtml('vocab')}

    <main class="vocab-view">
      <div class="vocab-head">
        <div>
          <button class="back-link" data-action="home">${icons.arrowLeft} ${escapeHtml(t('actions.library'))}</button>
          <h1>${escapeHtml(t('vocab.title'))}</h1>
          <p class="subtitle" id="vocab-count">${vocabCountLabel()}</p>
        </div>
        <div class="vocab-actions">
          ${due ? `<button class="btn primary" data-action="open-review">${icons.cards}<span class="btn-label">${escapeHtml(t('vocab.review'))}</span></button>` : ''}
          <button class="btn ghost" data-action="export-csv" ${state.vocab.length ? '' : 'disabled'}>
            ${icons.download}<span class="btn-label">CSV</span>
          </button>
          <button class="btn ghost" data-action="export-json" ${state.vocab.length ? '' : 'disabled'}>
            ${icons.download}<span class="btn-label">JSON</span>
          </button>
        </div>
      </div>

      ${state.vocab.length ? `
        <div class="vocab-controls">
          <div class="search-box">
            ${icons.search}
            <input id="vocab-search" type="search" placeholder="${escapeHtml(t('vocab.search'))}"
              value="${escapeHtml(state.vocabQuery)}" aria-label="${escapeHtml(t('vocab.searchLabel'))}">
          </div>
          <select id="vocab-book" class="input input--compact" aria-label="${escapeHtml(t('vocab.filterBook'))}">
            <option value="all">${escapeHtml(t('vocab.allBooks'))}</option>
            ${booksInVocab.map(([id, title]) => `
              <option value="${escapeHtml(id)}" ${state.vocabBook === id ? 'selected' : ''}>${escapeHtml(title || t('vocab.bookRemoved'))}</option>
            `).join('')}
          </select>
        </div>
        ${vocabStatusChipsHtml()}
        <ul class="vocab-list" id="vocab-list"></ul>
      ` : vocabEmpty()}

      ${savedSentencesSectionHtml()}

      ${siteFooterHtml()}
    </main>
  `;

  bindVocab();
  renderVocabList();
}

function savedSentencesSectionHtml() {
  if (!state.sentences.length) return '';
  return `
    <section class="vocab-sentences">
      <div class="vocab-sentences__head">
        <h2>${escapeHtml(t('vocab.sentences.title'))} <span class="tab-count">${state.sentences.length}</span></h2>
        <p>${escapeHtml(t('vocab.sentences.body'))}</p>
      </div>
      <ul class="sentence-list">
        ${state.sentences.map((item) => `
          <li class="sentence-card">
            <div class="sentence-card__head">
              <span class="lang-badge">${languageShort(item.lang)}</span>
              <div class="sentence-card__tools">
                <button class="icon-btn icon-btn--sm" data-action="speak-saved-sentence"
                  data-text="${escapeHtml(item.text)}" data-lang="${escapeHtml(item.lang || 'en')}"
                  aria-label="${escapeHtml(t('vocab.listenSentence'))}" title="${escapeHtml(t('vocab.listenSentence'))}">
                  ${icons.speaker}
                </button>
                <button class="icon-btn icon-btn--sm" data-action="delete-sentence" data-id="${escapeHtml(item.id)}"
                  aria-label="${escapeHtml(t('vocab.removeSentence'))}" title="${escapeHtml(t('vocab.removeSentence'))}">
                  ${icons.trash}
                </button>
              </div>
            </div>
            <blockquote class="sentence-card__quote">“${escapeHtml(item.text)}”</blockquote>
            ${item.translation ? `<p class="sentence-card__translation">${escapeHtml(item.translation)}</p>` : ''}
            <p class="sentence-card__meta">${escapeHtml(item.bookTitle || t('vocab.bookRemoved'))} · ${escapeHtml(item.chapterTitle || '')} · ${formatDate(item.createdAt)}</p>
          </li>
        `).join('')}
      </ul>
    </section>
  `;
}

function vocabCountLabel() {
  const total = state.vocab.length;
  if (!total) return t('vocab.countEmpty');
  const books = new Set(state.vocab.map((item) => item.bookId)).size;
  const due = totalDue();
  return t('vocab.count', {
    words: tn('vocab.words', total),
    books: tn('vocab.books', books),
    due: due ? t('vocab.dueCount', { n: due }) : ''
  });
}

function vocabEmpty() {
  return `
    <section class="empty empty--compact">
      <div class="empty-icon">${icons.bookmark}</div>
      <h2>${escapeHtml(t('vocab.empty.title'))}</h2>
      <p>${escapeHtml(t('vocab.empty.body'))}</p>
      <div class="empty-actions">
        <button class="btn primary" data-action="home">${icons.bookOpen} ${escapeHtml(t('vocab.empty.library'))}</button>
      </div>
    </section>
  `;
}

function vocabItemHtml(item) {
  const altTerms = (item.alternatives || []).flatMap((group) => group.terms || []).slice(0, 4);
  const status = statusOf(item);
  return `
    <li class="vocab-card" data-vocab-id="${escapeHtml(item.id)}">
      <div class="vocab-card__head">
        <div class="vocab-word-row">
          <span class="lang-badge">${languageShort(item.lang)}</span>
          <h3>${escapeHtml(item.display || item.word)}</h3>
          <span class="srs-badge srs-${status}">${statusLabel(item)}</span>
        </div>
        <button class="icon-btn" data-action="delete-vocab" data-id="${escapeHtml(item.id)}"
          aria-label="${escapeHtml(t('vocab.removeLabel', { word: item.display || item.word }))}" title="${escapeHtml(t('vocab.remove'))}">
          ${icons.trash}
        </button>
      </div>
      <p class="vocab-translation">${escapeHtml(item.translation)}</p>
      ${altTerms.length ? `<p class="vocab-alts">${altTerms.map(escapeHtml).join(' · ')}</p>` : ''}
      <blockquote class="vocab-context">“${highlightWord(item.context || '', item.display || item.word)}”</blockquote>
      <p class="vocab-source">
        <span>${escapeHtml(item.bookTitle || t('vocab.bookRemoved'))}</span>
        <span class="dot-sep">·</span>
        <span>${escapeHtml(item.chapterTitle || '')}</span>
        <span class="dot-sep">·</span>
        <span>${formatDate(item.createdAt)}</span>
        <span class="dot-sep">·</span>
        <span class="srs-due">${escapeHtml(dueLabel(item))}</span>
      </p>
    </li>
  `;
}

function renderVocabList() {
  const list = document.getElementById('vocab-list');
  if (!list) return;
  const chips = document.getElementById('vocab-status');
  if (chips) chips.outerHTML = vocabStatusChipsHtml();
  const items = filteredVocab();
  if (!items.length) {
    list.innerHTML = `
      <li class="list-empty">
        ${icons.search}
        <p>${escapeHtml(state.vocabQuery ? t('vocab.listEmptyQuery', { q: state.vocabQuery }) : t('vocab.listEmpty'))}</p>
      </li>`;
    return;
  }
  list.innerHTML = items.map(vocabItemHtml).join('');
}

function bindVocab() {
  const onSearch = (event) => {
    state.vocabQuery = event.target.value;
    renderVocabList();
  };
  const onFilter = (event) => {
    state.vocabBook = event.target.value;
    renderVocabList();
  };

  document.getElementById('vocab-search')?.addEventListener('input', onSearch);
  document.getElementById('vocab-book')?.addEventListener('change', onFilter);

  app.addEventListener('click', onVocabClick);
  addCleanup(() => app.removeEventListener('click', onVocabClick));
}

async function onVocabClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;

  if (await handleCommonAction(event, target)) return;

  const action = target.dataset.action;
  if (action === 'delete-vocab') {
    const id = target.dataset.id;
    await remove('vocab', id);
    state.vocab = (await getVocab()).map(withSrs);
    renderVocab();
    toast(t('vocab.deleteToast'));
  } else if (action === 'delete-sentence') {
    await remove('sentences', target.dataset.id);
    state.sentences = (await getAll('sentences')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    renderVocab();
    toast(t('vocab.sentenceRemoved'));
  } else if (action === 'speak-saved-sentence') {
    speak(target.dataset.text || '', target.dataset.lang || 'en');
  } else if (action === 'vocab-status') {
    state.vocabStatus = target.dataset.status || 'all';
    renderVocabList();
  } else if (action === 'export-csv' || action === 'export-json') {
    exportVocab(action === 'export-csv' ? 'csv' : 'json');
  }
}

function exportVocab(format) {
  if (!state.vocab.length) {
    toast(t('vocab.exportEmpty'));
    return;
  }
  const rows = state.vocab.map((item) => {
    const srs = ensureSrs(item);
    return {
      palavra: item.display || item.word,
      traducao: item.translation,
      contexto: item.context,
      frase_traduzida: item.sentenceTranslation || '',
      livro: item.bookTitle,
      capitulo: item.chapterTitle,
      idioma: languageName(item.lang),
      classificacao: statusLabel(item, true),
      proxima_revisao: new Date(srs.due).toISOString(),
      intervalo_dias: srs.interval,
      facilidade: Number(srs.ease.toFixed(2)),
      revisoes: srs.reps,
      salvo_em: new Date(item.createdAt).toISOString()
    };
  });

  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'json') {
    downloadFile(JSON.stringify(rows, null, 2), `cruzlang-vocabulario-${stamp}.json`, 'application/json;charset=utf-8');
  } else {
    const escapeCell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const header = Object.keys(rows[0]).map(escapeCell).join(',');
    const body = rows.map((row) => Object.values(row).map(escapeCell).join(',')).join('\r\n');
    downloadFile(`\uFEFF${header}\r\n${body}`, `cruzlang-vocabulario-${stamp}.csv`, 'text/csv;charset=utf-8');
  }
  toast(t('vocab.exported'));
}

/* ------------------------------------------------------------------ */
/* Leitor                                                              */
/* ------------------------------------------------------------------ */

function isPdfPageBook() {
  return state.book?.format === 'pdf'
    && state.book?.pdfMode === 'page'
    && Boolean(state.content?.pdfData);
}

function isPdfPageMode() {
  return isPdfPageBook() && Boolean(state.pdfDoc);
}

function currentPageText() {
  const chapter = state.content?.chapters?.[state.chapterIndex];
  const stored = String(chapter?.text || '').trim();
  if (stored) return stored;
  return String(document.getElementById('chapter-body')?.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
}

const SPEECH_BLOCK_SELECTOR = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6';

function pageSpeechParagraphs() {
  const chapter = state.content?.chapters?.[state.chapterIndex];

  if (isPdfPageMode()) {
    // No modo página o corpo exibido é o canvas; os parágrafos vivem no HTML
    // extraído pelo PDF.js.
    const holder = document.createElement('div');
    holder.innerHTML = chapter?.html || '';
    const blocks = [...holder.querySelectorAll(SPEECH_BLOCK_SELECTOR)]
      .map((block) => block.textContent.replace(/\s+/g, ' ').trim())
      .filter((text) => text.length > 1);
    return blocks.length ? blocks : splitParagraphs(currentPageText());
  }

  const body = document.getElementById('chapter-body');
  const blocks = body
    ? [...body.querySelectorAll(SPEECH_BLOCK_SELECTOR)]
      .map((block) => block.textContent.replace(/\s+/g, ' ').trim())
      .filter((text) => text.length > 1)
    : [];
  return blocks.length ? blocks : splitParagraphs(currentPageText());
}

function speakCurrentPage() {
  const active = getSpeechState();
  if (active) {
    toggleSpeech();
    return;
  }

  const paragraphs = pageSpeechParagraphs();
  if (!paragraphs.length) {
    toast(t('reader.noText'), 'error');
    return;
  }

  const chapter = state.content?.chapters?.[state.chapterIndex];
  const label = isPdfPageMode()
    ? t('reader.pageN', { n: state.chapterIndex + 1 })
    : (chapter?.title || t('chapter.one', { n: state.chapterIndex + 1 }));
  const started = startSpeech({
    paragraphs,
    lang: state.book?.language || 'en',
    label
  });
  if (!started) {
    toast(t('reader.noAudio'), 'error');
    return;
  }
  toast(isPdfPageMode() ? t('reader.readingPage') : t('reader.speakingPage'));
}

function renderSpeechPill() {
  const pill = document.getElementById('speech-pill');
  if (!pill) return;

  const info = getSpeechState();
  const headerButton = document.querySelector('[data-action="speak-page"]');
  if (!info) {
    pill.hidden = true;
    pill.innerHTML = '';
    if (headerButton) {
      headerButton.setAttribute('aria-label', t('reader.speakPage'));
      headerButton.setAttribute('title', t('reader.speakPage'));
    }
    return;
  }

  if (headerButton) {
    const actionLabel = info.paused ? t('reader.resume') : t('reader.pause');
    headerButton.setAttribute('aria-label', actionLabel);
    headerButton.setAttribute('title', actionLabel);
  }

  const label = info.label || t('reader.speech');
  pill.hidden = false;
  pill.innerHTML = `
    <span class="speech-pill__meta">
      <span class="speech-pill__label">${escapeHtml(label)}</span>
      <span class="speech-pill__count">${escapeHtml(t('reader.paragraph', { i: info.index + 1, total: info.total }))}</span>
    </span>
    <span class="speech-pill__controls">
      <button class="icon-btn icon-btn--sm" data-action="speech-prev"
        aria-label="${escapeHtml(t('reader.prev'))}" title="${escapeHtml(t('reader.prev'))}" ${info.index <= 0 ? 'disabled' : ''}>
        ${icons.arrowLeft}
      </button>
      <button class="icon-btn icon-btn--sm speech-pill__toggle" data-action="speech-toggle"
        aria-label="${escapeHtml(info.paused ? t('reader.resume') : t('reader.pause'))}" title="${escapeHtml(info.paused ? t('reader.resume') : t('reader.pause'))}">
        ${info.paused ? icons.play : icons.pause}
      </button>
      <button class="icon-btn icon-btn--sm" data-action="speech-next"
        aria-label="${escapeHtml(t('reader.next'))}" title="${escapeHtml(t('reader.next'))}">
        ${icons.arrowRight}
      </button>
      <button class="icon-btn icon-btn--sm" data-action="speech-stop"
        aria-label="${escapeHtml(t('reader.stop'))}" title="${escapeHtml(t('reader.stop'))}">
        ${icons.stop}
      </button>
    </span>
  `;
}

async function renderPdfPageInto(index) {
  const body = document.getElementById('chapter-body');
  const scroll = document.getElementById('reader-scroll');
  const chapter = state.content?.chapters?.[index];
  if (!body || !chapter || !state.pdfDoc) return;

  const token = ++state.pdfRenderToken;
  body.innerHTML = `
    <div class="pdf-page-wrap">
      <div class="pdf-page" data-page="${index + 1}">
        <div class="pdf-page-status">
          <span class="spinner" aria-hidden="true"></span>
          <span>${escapeHtml(t('pdf.preparingPage'))}</span>
        </div>
      </div>
    </div>
  `;

  try {
    const pageNumber = chapter.pageNumber || index + 1;
    const column = Math.floor(body.clientWidth || 0);
    const available = Math.min(860, Math.max(240, column || ((scroll?.clientWidth || 760) - 32)));
    const { canvas, viewport, page } = await drawPdfPage(state.pdfDoc, pageNumber, { maxWidth: available });
    if (token !== state.pdfRenderToken) {
      try { page.cleanup(); } catch { /* ignora */ }
      return;
    }

    const pageEl = body.querySelector('.pdf-page');
    if (!pageEl) return;
    pageEl.innerHTML = '';
    pageEl.style.width = canvas.style.width;
    pageEl.style.height = canvas.style.height;
    state.pdfPageWidth = available;
    canvas.className = 'pdf-canvas';
    canvas.setAttribute('aria-label', t('reader.pageN', { n: pageNumber }));

    const textLayer = document.createElement('div');
    textLayer.className = 'pdf-text-layer';
    pageEl.append(canvas, textLayer);

    await renderPageTextLayer(page, textLayer, viewport);
    if (token !== state.pdfRenderToken) return;

    try { page.cleanup(); } catch { /* ignora */ }
    applyHighlights();
    renderCheckpointMarker();
    if (state.checkpointRestore) {
      state.checkpointRestore = false;
      scrollCheckpointIntoView();
    }
  } catch (error) {
    console.error(error);
    if (token !== state.pdfRenderToken) return;
    body.innerHTML = `
      <div class="pdf-page-error">
        <strong>${escapeHtml(t('pdf.drawError'))}</strong>
        <p>${escapeHtml(error?.message || t('pdf.retry'))}</p>
      </div>
    `;
  }
}

function refreshPdfPageWidth() {
  if (state.view !== 'reader' || !isPdfPageMode() || !state.pdfDoc) return;
  const body = document.getElementById('chapter-body');
  if (!body) return;
  const width = Math.floor(body.clientWidth || 0);
  if (!width) return;
  const target = Math.min(860, Math.max(240, width));
  if (!state.pdfPageWidth) return;
  if (Math.abs(target - state.pdfPageWidth) < 8) return;
  renderPdfPageInto(state.chapterIndex);
}

function pdfContextSentence(span) {
  const chapter = state.content?.chapters?.[state.chapterIndex];
  const text = String(chapter?.text || '').replace(/\s+/g, ' ').trim();
  if (!text) return contextSentence(span);

  const word = String(span?.dataset?.w || span?.textContent || '').toLowerCase();
  const index = word ? text.toLowerCase().indexOf(word) : -1;
  const sentence = sentenceAt(text, index >= 0 ? index : 0);
  return sentence || contextSentence(span);
}

function pdfWordAtPoint(event) {
  let node = null;
  let offset = 0;
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(event.clientX, event.clientY);
    node = position?.offsetNode || null;
    offset = position?.offset || 0;
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(event.clientX, event.clientY);
    node = range?.startContainer || null;
    offset = range?.startOffset || 0;
  }

  const layer = document.querySelector('#chapter-body .pdf-text-layer');
  if (!layer || !node || node.nodeType !== Node.TEXT_NODE || !layer.contains(node)) return null;

  const existing = node.parentElement?.closest('.pdf-text-layer .w');
  if (existing) return existing;

  const text = node.nodeValue;
  const re = /[\p{L}\p{M}]+/gu;
  let match;
  let found = null;
  while ((match = re.exec(text))) {
    const end = match.index + match[0].length;
    if (offset >= match.index && offset <= end) {
      found = match;
      break;
    }
  }
  if (!found) return null;

  const range = document.createRange();
  range.setStart(node, found.index);
  range.setEnd(node, found.index + found[0].length);
  const span = document.createElement('span');
  span.className = 'w pdf-word';
  span.dataset.w = found[0];
  span.textContent = found[0];
  range.deleteContents();
  range.insertNode(span);
  return span;
}

async function openBook(id, options = {}) {
  try {
    const [book, content, progress, highlights] = await Promise.all([
      get('books', id),
      get('contents', id),
      get('progress', id),
      getAll('highlights')
    ]);
    if (!book || !content) {
      toast(t('reader.openError'), 'error');
      return;
    }

    const mirror = readProgressMirror(id);
    const effectiveProgress = mirror && (!progress || (mirror.updatedAt || 0) > (progress.updatedAt || 0))
      ? mirror
      : progress;

    runCleanups();
    state.view = 'reader';
    state.book = book;
    state.content = content;
    state.progress = effectiveProgress || null;
    state.highlights = highlights.map((item) => ({
      ...item,
      color: HIGHLIGHT_COLORS.includes(item.color) ? item.color : 'yellow'
    }));

    const checkpoint = book.checkpoint;
    const useCheckpoint = Boolean(
      checkpoint
      && Number.isInteger(checkpoint.chapterIndex)
      && !Number.isInteger(options.chapterIndex)
      && !options.highlightId
    );

    state.chapterIndex = useCheckpoint
      ? clamp(checkpoint.chapterIndex, 0, content.chapters.length - 1)
      : Number.isInteger(options.chapterIndex)
        ? clamp(options.chapterIndex, 0, content.chapters.length - 1)
        : clamp(effectiveProgress?.chapterIndex ?? 0, 0, content.chapters.length - 1);
    state.currentRatio = useCheckpoint
      ? clamp(checkpoint.scrollRatio || 0, 0, 1)
      : Number.isInteger(options.chapterIndex)
        ? 0
        : clamp(effectiveProgress?.scrollRatio || 0, 0, 1);
    state.checkpointRestore = useCheckpoint;
    state.checkpointBaseline = useCheckpoint
      ? Number(checkpoint.wordIndex) || approximateWordIndex(state.chapterIndex, state.currentRatio)
      : approximateWordIndex(state.chapterIndex, state.currentRatio);
    state.checkpointPoint = null;
    state.selectedWord = null;
    state.translation = null;
    state.translationError = '';
    state.chosenTranslation = '';
    state.sentenceText = '';
    state.sentenceTranslation = null;
    state.sentenceLoading = false;
    state.sentenceError = '';
    state.customTranslationOpen = false;
    state.sidebarOpen = sidebarPinned();
    state.sidebarTab = 'translation';
    state.vocabQuery = '';
    state.restoringScroll = true;
    state.pdfDoc = null;

    if (isPdfPageBook()) {
      try {
        // O worker do PDF.js pode transferir o buffer; usamos sempre uma cópia.
        state.pdfDoc = await openPdf(content.pdfData.slice(0));
      } catch (error) {
        console.error(error);
        state.book.pdfMode = 'text';
        await put('books', state.book).catch(() => { /* silencioso */ });
        toast(t('reader.pdfFallback'), 'error', 5000);
      }
    }

    book.lastOpenedAt = Date.now();
    await put('books', book);
    document.title = `${book.title} — ${t('brand')}`;
    renderReader(state.currentRatio);

    if (options.highlightId) {
      setTimeout(() => scrollToHighlight(options.highlightId), 260);
    }
  } catch (error) {
    console.error(error);
    toast(t('reader.openGenericError'), 'error');
  }
}

function renderReader(restoreRatio) {
  document.body.className = 'view-reader';
  const book = state.book;
  const pinned = sidebarPinned();
  const sidebarOpen = state.sidebarOpen || pinned;

  app.innerHTML = `
    <div class="reader ${pinned ? 'reader--sidebar-pinned' : ''}">
      <header class="reader-bar">
        <button class="icon-btn" data-action="back" aria-label="${escapeHtml(t('reader.back'))}" title="${escapeHtml(t('reader.library'))}">
          ${icons.arrowLeft}
        </button>
        <div class="reader-heading">
          <span class="reader-book" title="${escapeHtml(book.title)}">${escapeHtml(book.title)}</span>
          <span class="reader-chapter" id="reader-chapter-label"></span>
        </div>
        <div class="reader-tools">
          ${readerGoalBadgesHtml()}
          <span class="reader-pct" id="reader-pct" aria-live="off">0%</span>
          <button class="icon-btn" data-action="speak-page" aria-label="${escapeHtml(t('reader.speakPage'))}" title="${escapeHtml(t('reader.speakPage'))}">
            ${icons.speaker}
          </button>
          <button class="icon-btn" data-action="open-highlights" aria-label="${escapeHtml(t('reader.highlights'))}" title="${escapeHtml(t('reader.highlightsTitle'))}">
            ${icons.highlighter}
          </button>
          <button class="icon-btn" data-action="toggle-sidebar" aria-label="${escapeHtml(t('reader.sidebar'))}" title="${escapeHtml(t('nav.vocab'))}">
            ${icons.bookmark}
          </button>
          <button class="icon-btn icon-btn--text" data-action="settings" aria-label="${escapeHtml(t('reader.appearance'))}" title="${escapeHtml(t('reader.appearanceTitle'))}">
            <span class="aa">Aa</span>
          </button>
          <button class="icon-btn" data-action="toggle-theme" aria-label="${escapeHtml(t('reader.theme'))}" title="${escapeHtml(t('reader.theme'))}">
            <span data-theme-icon>${themeIcon()}</span>
          </button>
        </div>
      </header>

      <div class="reader-progress" aria-hidden="true">
        <span id="reader-progress-fill"></span>
      </div>

      <div class="speech-pill" id="speech-pill" role="group" aria-label="${escapeHtml(t('reader.speech'))}" hidden></div>

      <div class="reader-scroll" id="reader-scroll">
        <article class="page">
          <p class="chapter-kicker" id="chapter-kicker"></p>
          <h1 class="chapter-title" id="chapter-title"></h1>
          <div class="chapter-body" id="chapter-body"></div>
          <nav class="chapter-nav" id="chapter-nav" aria-label="${escapeHtml(t('reader.chapterNav'))}"></nav>
        </article>
      </div>

      <div class="reader-menu" id="reader-menu" role="menu" hidden>
        <button class="reader-menu__item" type="button" data-action="read-from-here" role="menuitem">
          ${icons.speaker}<span>${escapeHtml(t('reader.readFromHere'))}</span>
        </button>
        <button class="reader-menu__item" type="button" data-action="set-checkpoint" role="menuitem">
          ${icons.bookmark}<span>${escapeHtml(t('reader.checkpoint'))}</span>
        </button>
        <button class="reader-menu__item reader-menu__item--muted" type="button" data-action="remove-checkpoint" role="menuitem"
          ${book.checkpoint ? '' : 'hidden'}>
          ${icons.close}<span>${escapeHtml(t('reader.removeCheckpoint'))}</span>
        </button>
      </div>

      ${pinned ? '' : '<div class="sidebar-scrim" data-action="close-sidebar"></div>'}
      <aside class="sidebar ${sidebarOpen ? 'is-open' : ''}" id="sidebar" aria-label="${escapeHtml(t('reader.sidebarAria'))}" aria-hidden="${sidebarOpen ? 'false' : 'true'}">
        <div class="sidebar-head">
          <div class="sidebar-tabs" role="tablist">
            <button data-action="tab" data-tab="translation" class="is-active" role="tab">${escapeHtml(t('reader.tab.translation'))}</button>
            <button data-action="tab" data-tab="saved" role="tab">${escapeHtml(t('reader.tab.saved'))} <span id="saved-count" class="tab-count">${state.vocab.length}</span></button>
          </div>
          <button class="icon-btn" data-sidebar-close data-action="close-sidebar" aria-label="${escapeHtml(t('reader.closePanel'))}" title="${escapeHtml(t('actions.close'))}" ${pinned ? 'hidden' : ''}>
            ${icons.close}
          </button>
        </div>
        <div class="sidebar-body" id="sidebar-body"></div>
      </aside>
    </div>
  `;

  bindReader();
  refreshThemeControls();
  renderChapter(state.chapterIndex, restoreRatio);
  renderSpeechPill();
  updateSavedCount();
}

function bindReader() {
  const scroll = document.getElementById('reader-scroll');
  const saveDebounced = debounce(() => saveProgressNow(), 500);
  let rafPending = false;

  startReadingClock();

  const onScroll = () => {
    closeReaderMenu();
    if (state.restoringScroll) return;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      updateProgressUI();
      saveDebounced();
    });
  };
  scroll?.addEventListener('scroll', onScroll, { passive: true });

  const onContextMenu = (event) => {
    if (!state.book || !event.target.closest?.('#chapter-body')) return;
    if (event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault();
    hideSelectionToolbar();
    state.checkpointPoint = { x: event.clientX, y: event.clientY };
    openReaderMenu(event.clientX, event.clientY);
  };
  app.addEventListener('contextmenu', onContextMenu);

  const onSelectionChange = () => scheduleSelectionToolbar();
  const onScrollHide = () => hideSelectionToolbar();
  document.addEventListener('selectionchange', onSelectionChange);
  document.addEventListener('mouseup', onSelectionChange);
  document.addEventListener('keyup', onSelectionChange);
  scroll?.addEventListener('scroll', onScrollHide, { passive: true });

  const saveOnHide = () => {
    if (document.visibilityState === 'hidden') {
      flushReadingTime();
      readingLastTick = 0;
      saveProgressNow();
    } else {
      readingLastTick = Date.now();
    }
  };
  const saveOnPageHide = () => {
    flushReadingTime();
    saveProgressNow();
  };
  document.addEventListener('visibilitychange', saveOnHide);
  window.addEventListener('pagehide', saveOnPageHide);

  const onOutsideClick = (event) => {
    if (!event.target.closest('#reader-menu')) closeReaderMenu();
    if (pdfWordClick) return;
    if (!state.sidebarOpen || sidebarPinned()) return;
    if (event.target.closest('.sidebar, .chapter-body .w, .selection-toolbar, .modal-overlay, [data-action="toggle-sidebar"], [data-action="tab"], [data-action="close-sidebar"], [data-sidebar-close]')) return;
    closeSidebar();
  };
  document.addEventListener('click', onOutsideClick);

  const onResize = debounce(() => {
    refreshSidebarLayout();
    refreshPdfPageWidth();
  }, 140);
  window.addEventListener('resize', onResize);

  // Re-renderiza a página do PDF quando a coluna de leitura muda de largura
  // (painel fixo, zoom do navegador, rotação de tela etc.).
  const refreshPdfDebounced = debounce(() => refreshPdfPageWidth(), 180);
  const chapterBody = document.getElementById('chapter-body');
  const pdfObserver = typeof ResizeObserver === 'function' && chapterBody
    ? new ResizeObserver(() => refreshPdfDebounced())
    : null;
  pdfObserver?.observe(chapterBody);

  app.addEventListener('click', onReaderClick);
  app.addEventListener('click', onWordClick);
  document.addEventListener('keydown', onReaderKey);
  const unsubscribeSpeech = onSpeechChange(() => renderSpeechPill());

  addCleanup(() => {
    flushReadingTime();
    stopReadingClock();
    saveDebounced.flush();
    saveDebounced.cancel();
    onResize.cancel();
    refreshPdfDebounced.cancel();
    pdfObserver?.disconnect();
    unsubscribeSpeech();
    scroll?.removeEventListener('scroll', onScroll);
    scroll?.removeEventListener('scroll', onScrollHide);
    document.removeEventListener('selectionchange', onSelectionChange);
    document.removeEventListener('mouseup', onSelectionChange);
    document.removeEventListener('keyup', onSelectionChange);
    document.removeEventListener('visibilitychange', saveOnHide);
    document.removeEventListener('click', onOutsideClick);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pagehide', saveOnPageHide);
    app.removeEventListener('contextmenu', onContextMenu);
    app.removeEventListener('click', onReaderClick);
    app.removeEventListener('click', onWordClick);
    document.removeEventListener('keydown', onReaderKey);
    hideSelectionToolbar();
    closeReaderMenu();
  });
}

function onReaderKey(event) {
  if (event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (event.key === 'Escape') {
    const menu = document.getElementById('reader-menu');
    if (menu && !menu.hidden) {
      closeReaderMenu();
      return;
    }
    if (activePopover) {
      closePopover();
      return;
    }
    if (state.sidebarOpen) {
      closeSidebar();
      return;
    }
  }
  if (event.key === ']') {
    event.preventDefault();
    goToChapter(state.chapterIndex + 1);
  } else if (event.key === '[') {
    event.preventDefault();
    goToChapter(state.chapterIndex - 1);
  }
}

async function onReaderClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;

  if (action === 'open-highlights' || action === 'open-review' || action === 'open-vocab') {
    await saveProgressNow();
    await handleCommonAction(event, target);
    return;
  }

  if (action === 'back') {
    await saveProgressNow();
    await refreshData();
    renderLibrary();
  } else if (action === 'toggle-theme') {
    state.settings = saveSettings({ theme: resolvedTheme() === 'dark' ? 'light' : 'dark' });
    refreshThemeControls();
  } else if (action === 'settings' || action === 'open-settings') {
    openSettingsDialog();
  } else if (action === 'read-from-here') {
    const point = state.checkpointPoint || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    closeReaderMenu();
    readFromPoint(point.x, point.y);
  } else if (action === 'set-checkpoint') {
    const point = state.checkpointPoint || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    closeReaderMenu();
    await setCheckpointAtPoint(point.x, point.y);
  } else if (action === 'remove-checkpoint') {
    closeReaderMenu();
    await clearBookCheckpoint();
  } else if (action === 'toggle-sidebar') {
    if (state.sidebarOpen && state.sidebarTab === 'saved' && !sidebarPinned()) {
      closeSidebar();
    } else {
      openSidebar('saved');
    }
  } else if (action === 'close-sidebar') {
    closeSidebar();
  } else if (action === 'tab') {
    openSidebar(target.dataset.tab === 'saved' ? 'saved' : 'translation');
  } else if (action === 'saved-view') {
    state.savedView = target.dataset.view === 'sentences' ? 'sentences' : 'words';
    renderSidebarBody();
  } else if (action === 'speak-page') {
    speakCurrentPage();
  } else if (action === 'speech-toggle') {
    toggleSpeech();
  } else if (action === 'speech-prev') {
    skipSpeech(-1);
  } else if (action === 'speech-next') {
    skipSpeech(1);
  } else if (action === 'speech-stop') {
    stopSpeech();
  } else if (action === 'choose-term') {
    state.chosenTranslation = target.dataset.term || '';
    const main = document.querySelector('.translation-main');
    if (main) main.textContent = state.chosenTranslation;
    document.querySelectorAll('.alt-terms .term').forEach((term) => {
      term.classList.toggle('is-active', term.dataset.term === state.chosenTranslation);
    });
    renderSidebarBody();
  } else if (action === 'save-word') {
    await toggleSaveWord();
  } else if (action === 'save-sentence') {
    await toggleSaveSentence();
  } else if (action === 'delete-sentence') {
    await remove('sentences', target.dataset.id);
    state.sentences = (await getAll('sentences')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    updateSavedCount();
    renderSidebarBody();
    toast(t('vocab.sentenceRemoved'));
  } else if (action === 'speak-saved-sentence') {
    speak(target.dataset.text || '', target.dataset.lang || 'en');
  } else if (action === 'delete-saved') {
    const id = target.dataset.id;
    await remove('vocab', id);
    state.vocab = (await getVocab()).map(withSrs);
    if (state.selectedWord) {
      const saved = currentSavedEntry();
      state.selectedWord.savedId = saved?.id || null;
    }
    markSavedWords();
    updateSavedCount();
    renderSidebarBody();
    refreshGoalUI('saved');
    toast(t('word.removed'));
  } else if (action === 'toggle-custom-translation') {
    state.customTranslationOpen = !state.customTranslationOpen;
    renderSidebarBody();
  } else if (action === 'cancel-custom-translation') {
    state.customTranslationOpen = false;
    renderSidebarBody();
  } else if (action === 'save-custom-translation') {
    await saveCustomTranslation();
  } else if (action === 'speak') {
    const text = target.dataset.text || state.selectedWord?.display || '';
    speak(text, target.dataset.lang || state.selectedWord?.lang || 'en');
  } else if (action === 'speak-sentence') {
    const text = state.sentenceText || state.selectedWord?.context || '';
    if (text) speak(text, state.selectedWord?.lang || state.book?.language || 'en');
  } else if (action === 'remove-highlight') {
    await removeHighlight(target.dataset.id);
  } else if (action === 'go-prev') {
    goToChapter(state.chapterIndex - 1);
  } else if (action === 'go-next') {
    goToChapter(state.chapterIndex + 1);
  } else if (action === 'clear-word') {
    clearSelection();
    openSidebar('saved');
  }
}

function onWordClick(event) {
  if (event.target.closest('button, a, input, select, textarea')) return;
  let wordEl = event.target.closest('.chapter-body .w');
  if (!wordEl && isPdfPageMode()) {
    wordEl = pdfWordAtPoint(event);
    if (wordEl) {
      // O clique na camada de texto do PDF abre o painel; evita que o
      // handler de "clicou fora" o feche no mesmo evento.
      pdfWordClick = true;
      setTimeout(() => { pdfWordClick = false; }, 0);
    }
  }
  if (!wordEl) return;

  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString().trim()) return;

  selectWord(wordEl);
}

function wrapWords(container) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('script, style, code, pre, kbd, samp')) return NodeFilter.FILTER_REJECT;
      if (!/\p{L}/u.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);

  for (const node of nodes) {
    const text = node.nodeValue;
    const fragment = document.createDocumentFragment();
    const re = /[\p{L}\p{M}]+/gu;
    let last = 0;
    let match;
    while ((match = re.exec(text))) {
      if (match.index > last) {
        fragment.appendChild(document.createTextNode(text.slice(last, match.index)));
      }
      const span = document.createElement('span');
      span.className = 'w';
      span.dataset.w = match[0];
      span.textContent = match[0];
      fragment.appendChild(span);
      last = match.index + match[0].length;
    }
    if (last < text.length) fragment.appendChild(document.createTextNode(text.slice(last)));
    node.replaceWith(fragment);
  }
}

function renderChapter(index, restoreRatio = 0) {
  const chapters = state.content.chapters;
  const chapter = chapters[index];
  if (!chapter) return;

  state.chapterIndex = index;
  const targetRatio = clamp(restoreRatio, 0, 1);
  state.currentRatio = targetRatio;
  state.restoringScroll = true;
  stopSpeech();
  clearSelection(false);
  closeSidebar();

  const kicker = document.getElementById('chapter-kicker');
  const title = document.getElementById('chapter-title');
  const body = document.getElementById('chapter-body');
  const scroll = document.getElementById('reader-scroll');
  const chapterLabel = document.getElementById('reader-chapter-label');

  const pageMode = isPdfPageMode();
  if (kicker) kicker.textContent = pageMode
    ? `Página ${index + 1} de ${chapters.length}`
    : `Capítulo ${index + 1} de ${chapters.length}`;
  if (title) {
    title.textContent = pageMode || chapter.titleInBody ? '' : chapter.title;
    title.hidden = pageMode || Boolean(chapter.titleInBody);
  }
  if (chapterLabel) {
    chapterLabel.textContent = pageMode ? (chapter.title || `Página ${index + 1}`) : chapter.title;
  }
  if (body) {
    body.classList.toggle('chapter-body--pdf', pageMode);
    body.innerHTML = '';
    if (pageMode) {
      renderPdfPageInto(index);
    } else {
      body.innerHTML = chapter.html;
      wrapWords(body);
      markSavedWords();
      applyHighlights();
      renderCheckpointMarker();
    }
  }
  if (scroll) scroll.scrollTop = 0;

  renderChapterNav();
  updateProgressUI();

  const targetPercent = computePercent(index, targetRatio);
  state.currentRatio = targetRatio;
  state.currentPercent = targetPercent;
  const fill = document.getElementById('reader-progress-fill');
  const pct = document.getElementById('reader-pct');
  if (fill) fill.style.width = `${targetPercent}%`;
  if (pct) pct.textContent = percentLabel(targetPercent);

  const applyRestore = () => {
    if (!scroll) return;
    const max = scroll.scrollHeight - scroll.clientHeight;
    scroll.scrollTop = max > 0 ? max * targetRatio : 0;
    updateProgressUI();
    if (state.checkpointRestore) {
      scrollCheckpointIntoView();
      state.checkpointRestore = false;
    }
  };

  requestAnimationFrame(applyRestore);
  const images = body ? [...body.querySelectorAll('img')].filter((img) => !img.complete) : [];
  if (images.length) {
    Promise.all(images.map((img) => new Promise((resolve) => {
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
    }))).then(() => {
      applyRestore();
      state.restoringScroll = false;
    });
  }
  setTimeout(() => {
    applyRestore();
    state.restoringScroll = false;
  }, 180);

  saveProgressNow(index, targetRatio);
}

function renderChapterNav() {
  const nav = document.getElementById('chapter-nav');
  if (!nav) return;
  const chapters = state.content.chapters;
  const prev = chapters[state.chapterIndex - 1];
  const next = chapters[state.chapterIndex + 1];

  nav.innerHTML = `
    ${prev ? `
      <button class="chapter-link chapter-link--prev" data-action="go-prev">
        <span class="chapter-link__label">${icons.arrowLeft} ${escapeHtml(t('reader.chapterPrev'))}</span>
        <span class="chapter-link__title">${escapeHtml(prev.title)}</span>
      </button>` : '<span></span>'}
    ${next ? `
      <button class="chapter-link chapter-link--next" data-action="go-next">
        <span class="chapter-link__label">${escapeHtml(t('reader.chapterNext'))} ${icons.arrowRight}</span>
        <span class="chapter-link__title">${escapeHtml(next.title)}</span>
      </button>` : '<span></span>'}
  `;
}

function goToChapter(index) {
  if (index < 0 || index >= state.content.chapters.length) return;
  saveProgressNow(state.chapterIndex, state.currentRatio);
  renderChapter(index, 0);
  const scroll = document.getElementById('reader-scroll');
  if (scroll) scroll.scrollTop = 0;
}

function computePercent(chapterIndex, ratio) {
  const chapters = state.content.chapters;
  const total = state.content.totalChars || chapters.reduce((sum, chapter) => sum + chapter.chars, 0);
  let before = 0;
  for (let i = 0; i < chapterIndex; i += 1) before += chapters[i].chars;
  const chapter = chapters[chapterIndex];
  const percent = ((before + chapter.chars * clamp(ratio, 0, 1)) / total) * 100;
  return clamp(percent, 0, 100);
}

function updateProgressUI() {
  const scroll = document.getElementById('reader-scroll');
  const fill = document.getElementById('reader-progress-fill');
  const label = document.getElementById('reader-pct');
  if (!scroll || !state.content) return;

  const max = scroll.scrollHeight - scroll.clientHeight;
  const ratio = max > 0 ? clamp(scroll.scrollTop / max, 0, 1) : 1;
  const percent = computePercent(state.chapterIndex, ratio);
  state.currentRatio = ratio;
  state.currentPercent = percent;

  if (fill) fill.style.width = `${percent}%`;
  if (label) label.textContent = percentLabel(percent);
}

function saveProgressNow(chapterIndex = state.chapterIndex, ratio = state.currentRatio) {
  if (!state.book || !state.content) return Promise.resolve();
  const percent = computePercent(chapterIndex, ratio);
  const record = {
    bookId: state.book.id,
    chapterIndex,
    scrollRatio: clamp(ratio, 0, 1),
    percent,
    updatedAt: Date.now()
  };
  state.progress = record;
  writeProgressMirror(record);
  return put('progress', record).catch(() => { /* silencioso */ });
}

/* Check Point, palavras lidas e tempo de estudo --------------------- */

const WORD_PATTERN = /[\p{L}\p{M}]+/gu;
const READING_TICK_MS = 5000;

let readingClockTimer = null;
let readingLastTick = 0;

function countChapterWords(chapter) {
  if (!chapter) return 0;
  if (Number.isInteger(chapter.wordCount)) return chapter.wordCount;

  let count = 0;
  if (chapter.html) {
    // Conta por nó de texto, como wrapWords faz, para não juntar palavras de
    // blocos vizinhos (ex.: fim de um parágrafo com o começo do próximo).
    const holder = document.createElement('div');
    holder.innerHTML = chapter.html;
    const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('script, style, code, pre, kbd, samp')) return NodeFilter.FILTER_REJECT;
        if (!/\p{L}/u.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) {
      count += (walker.currentNode.nodeValue.match(WORD_PATTERN) || []).length;
    }
  } else if (chapter.text) {
    count = (String(chapter.text).match(WORD_PATTERN) || []).length;
  }

  chapter.wordCount = count;
  return count;
}

function chapterWordsBefore(index) {
  const chapters = state.content?.chapters || [];
  let total = 0;
  for (let i = 0; i < index && i < chapters.length; i += 1) {
    total += countChapterWords(chapters[i]);
  }
  return total;
}

function approximateWordIndex(chapterIndex, ratio = 0) {
  const chapter = state.content?.chapters?.[chapterIndex];
  if (!chapter) return 0;
  return chapterWordsBefore(chapterIndex)
    + Math.round(countChapterWords(chapter) * clamp(ratio, 0, 1));
}

function checkpointWordIndex(checkpoint) {
  if (!checkpoint) return NaN;
  const stored = Number(checkpoint.wordIndex);
  if (Number.isFinite(stored)) return stored;
  return chapterWordsBefore(Number(checkpoint.chapterIndex) || 0)
    + (Number(checkpoint.wordInChapter) || 0);
}

function wordElementsInChapter() {
  const body = document.getElementById('chapter-body');
  return body ? [...body.querySelectorAll('.w')] : [];
}

function wordAtPoint(x, y) {
  const body = document.getElementById('chapter-body');
  if (!body) return null;

  const direct = document.elementFromPoint(x, y)?.closest?.('.w');
  if (direct && body.contains(direct)) return direct;

  const words = wordElementsInChapter();
  if (!words.length) return null;

  let best = null;
  let bestScore = Infinity;
  for (const word of words) {
    const rect = word.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
    const vertical = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    const horizontal = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    const score = vertical * 10 + horizontal;
    if (score < bestScore) {
      bestScore = score;
      best = word;
    }
  }
  return best || words[0];
}

/* "Ler daqui": descobre o parágrafo e a posição da palavra clicada ----- */

function speechPositionForWord(word) {
  const body = document.getElementById('chapter-body');
  if (!body || !word || !body.contains(word)) return null;

  const block = word.closest(SPEECH_BLOCK_SELECTOR);
  if (!block || !body.contains(block)) return null;

  const entries = [...body.querySelectorAll(SPEECH_BLOCK_SELECTOR)]
    .map((element) => ({
      element,
      text: element.textContent.replace(/\s+/g, ' ').trim()
    }))
    .filter((entry) => entry.text.length > 1);

  const index = entries.findIndex((entry) => entry.element === block);
  if (index < 0) return null;

  const text = entries[index].text;
  const range = document.createRange();
  range.setStart(block, 0);
  range.setEndBefore(word);
  const prefix = range.toString().replace(/\s+/g, ' ');
  const leading = prefix.length - prefix.trimStart().length;
  const offset = clamp(prefix.length - leading, 0, text.length);

  return { paragraphs: entries.map((entry) => entry.text), index, offset };
}

/* No modo página do PDF o texto vive em uma camada separada do HTML dos
   parágrafos. Usa a posição do cursor para contar as palavras até ali. */
function speechOrdinalAtCaret(x, y) {
  const layer = document.querySelector('#chapter-body .pdf-text-layer');
  if (!layer) return null;

  let node = null;
  let offset = 0;
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y);
    node = position?.offsetNode || null;
    offset = position?.offset || 0;
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y);
    node = range?.startContainer || null;
    offset = range?.startOffset || 0;
  }
  if (!node || node.nodeType !== Node.TEXT_NODE || !layer.contains(node)) return null;

  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  let ordinal = 0;
  while (walker.nextNode()) {
    const textNode = walker.currentNode;
    if (textNode === node) {
      const before = String(textNode.nodeValue || '').slice(0, offset);
      return ordinal + (before.match(WORD_PATTERN) || []).length;
    }
    ordinal += (String(textNode.nodeValue || '').match(WORD_PATTERN) || []).length;
  }
  return null;
}

function speechPositionFromOrdinal(ordinal, paragraphs) {
  if (!Number.isFinite(ordinal) || ordinal < 0) return null;
  let remaining = ordinal;
  for (let index = 0; index < paragraphs.length; index += 1) {
    const matches = [...String(paragraphs[index]).matchAll(WORD_PATTERN)];
    if (remaining < matches.length) {
      return { paragraphs, index, offset: matches[remaining].index };
    }
    remaining -= matches.length;
  }
  return null;
}

function readFromPoint(x, y) {
  if (!state.book || !state.content) return;

  let position = null;
  if (isPdfPageMode()) {
    position = speechPositionFromOrdinal(speechOrdinalAtCaret(x, y), pageSpeechParagraphs());
  } else {
    const word = wordAtPoint(x, y);
    position = word ? speechPositionForWord(word) : null;
    if (!position && word) {
      // Texto sem um bloco reconhecido (por exemplo, direto em uma div):
      // usa a ordem das palavras como aproximação.
      const ordinal = wordElementsInChapter().indexOf(word);
      position = speechPositionFromOrdinal(ordinal, pageSpeechParagraphs());
    }
  }

  if (!position) {
    toast(t('reader.noText'), 'error');
    return;
  }

  stopSpeech();
  const chapter = state.content.chapters[state.chapterIndex];
  const label = isPdfPageMode()
    ? t('reader.pageN', { n: state.chapterIndex + 1 })
    : (chapter?.title || t('chapter.one', { n: state.chapterIndex + 1 }));
  const started = startSpeech({
    paragraphs: position.paragraphs,
    lang: state.book.language || 'en',
    label,
    index: position.index,
    startChar: position.offset
  });
  if (!started) {
    toast(t('reader.noAudio'), 'error');
    return;
  }
  toast(t('reader.reading'));
}

function removeCheckpointMarker() {
  document.querySelectorAll('.checkpoint-mark').forEach((mark) => mark.remove());
}

function renderCheckpointMarker() {
  removeCheckpointMarker();
  const checkpoint = state.book?.checkpoint;
  if (!checkpoint || Number(checkpoint.chapterIndex) !== state.chapterIndex) return;

  const words = wordElementsInChapter();
  if (!words.length) return;
  const index = clamp(Number(checkpoint.wordInChapter) || 0, 0, words.length - 1);
  const word = words[index];
  if (!word) return;

  const mark = document.createElement('span');
  mark.className = 'checkpoint-mark';
  mark.id = 'checkpoint-mark';
  mark.title = t('reader.checkpointTitle');
  mark.setAttribute('aria-label', t('reader.checkpoint'));
  word.parentNode.insertBefore(mark, word);
}

function scrollCheckpointIntoView() {
  const mark = document.getElementById('checkpoint-mark');
  const scroll = document.getElementById('reader-scroll');
  if (!mark || !scroll) return;
  const markRect = mark.getBoundingClientRect();
  const scrollRect = scroll.getBoundingClientRect();
  if (markRect.top >= scrollRect.top + 24 && markRect.bottom <= scrollRect.bottom - 24) return;
  const delta = markRect.top - scrollRect.top - scrollRect.height * 0.28;
  scroll.scrollTop = clamp(scroll.scrollTop + delta, 0, scroll.scrollHeight);
  updateProgressUI();
}

function closeReaderMenu() {
  const menu = document.getElementById('reader-menu');
  if (menu) menu.hidden = true;
  state.checkpointPoint = null;
}

function openReaderMenu(x, y) {
  const menu = document.getElementById('reader-menu');
  if (!menu) return;

  const remove = menu.querySelector('[data-action="remove-checkpoint"]');
  if (remove) remove.hidden = !state.book?.checkpoint;

  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
  const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
  menu.style.left = `${clamp(x, margin, maxLeft)}px`;
  menu.style.top = `${clamp(y, margin, maxTop)}px`;
}

async function setCheckpointAtPoint(x, y) {
  if (!state.book || !state.content) return;
  const word = wordAtPoint(x, y);
  if (!word) {
    toast(t('reader.markNoText'), 'error');
    return;
  }

  const words = wordElementsInChapter();
  const inChapter = words.indexOf(word);
  if (inChapter < 0) return;

  const wordIndex = chapterWordsBefore(state.chapterIndex) + inChapter;
  const previous = state.book.checkpoint;
  const previousIndex = previous ? checkpointWordIndex(previous) : Number(state.checkpointBaseline);
  const base = Number.isFinite(previousIndex) ? previousIndex : wordIndex;
  const delta = wordIndex - base;

  const scroll = document.getElementById('reader-scroll');
  const ratio = scroll && scroll.scrollHeight > scroll.clientHeight
    ? clamp(scroll.scrollTop / (scroll.scrollHeight - scroll.clientHeight), 0, 1)
    : 0;

  state.book.checkpoint = {
    chapterIndex: state.chapterIndex,
    wordInChapter: inChapter,
    wordIndex,
    scrollRatio: ratio,
    updatedAt: Date.now()
  };
  state.checkpointBaseline = wordIndex;

  await put('books', state.book);
  await saveProgressNow(state.chapterIndex, ratio);
  renderCheckpointMarker();

  if (delta > 0) {
    addStat(state.book.language, 'words', delta);
    refreshGoalUI('read');
    toast(tn('reader.wordCounted', delta));
  } else if (delta < 0) {
    const removed = subtractWords(state.book.language, -delta);
    refreshGoalUI();
    toast(removed > 0
      ? tn('reader.wordRemoved', removed)
      : t('reader.checkpointUpdated'));
  } else {
    refreshGoalUI();
    toast(t('reader.checkpointSet'));
  }
}

async function clearBookCheckpoint() {
  if (!state.book?.checkpoint) return;
  delete state.book.checkpoint;
  state.checkpointBaseline = approximateWordIndex(state.chapterIndex, state.currentRatio);
  await put('books', state.book);
  removeCheckpointMarker();
  toast(t('reader.checkpointRemoved'));
}

function flushReadingTime() {
  const now = Date.now();
  if (!readingLastTick) {
    readingLastTick = now;
    return 0;
  }

  const elapsed = (now - readingLastTick) / 1000;
  readingLastTick = now;
  if (state.view !== 'reader' || !state.book?.language) return 0;
  if (document.visibilityState === 'hidden') return 0;
  if (!Number.isFinite(elapsed) || elapsed <= 0) return 0;

  const seconds = Math.min(elapsed, 20);
  addStat(state.book.language, 'minutes', seconds / 60);
  return seconds;
}

function startReadingClock() {
  stopReadingClock();
  readingLastTick = Date.now();
  readingClockTimer = window.setInterval(() => {
    if (flushReadingTime() > 0) refreshGoalUI();
  }, READING_TICK_MS);
}

function stopReadingClock() {
  if (readingClockTimer) window.clearInterval(readingClockTimer);
  readingClockTimer = null;
  readingLastTick = 0;
}

/* Marcações e palavras salvas --------------------------------------- */

function markSavedWords() {
  const body = document.getElementById('chapter-body');
  if (!body || !state.book) return;
  const saved = savedWordSet(state.book.language);
  body.querySelectorAll('.w').forEach((span) => {
    const word = normalizeWord(span.dataset.w || span.textContent);
    span.classList.toggle('is-saved', Boolean(word) && saved.has(word));
    if (span.classList.contains('is-saved')) {
      span.title = t('word.savedTitle');
    } else {
      span.removeAttribute('title');
    }
  });
}

function clearCssHighlights() {
  if (!HIGHLIGHT_API) return;
  for (const color of HIGHLIGHT_COLORS) CSS.highlights.delete(`hl-${color}`);
}

function walkTextNodes(root, callback) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent || parent.closest('script, style')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  let offset = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    callback(node, offset);
    offset += node.nodeValue.length;
  }
  return offset;
}

function rangeFromOffsets(root, start, end) {
  let startNode = null;
  let startOffset = 0;
  let endNode = null;
  let endOffset = 0;

  walkTextNodes(root, (node, offset) => {
    const length = node.nodeValue.length;
    const nodeEnd = offset + length;
    if (!startNode && start >= offset && start < nodeEnd) {
      startNode = node;
      startOffset = start - offset;
    }
    if (!endNode && end > offset && end <= nodeEnd) {
      endNode = node;
      endOffset = end - offset;
    }
  });

  if (!startNode || !endNode) return null;
  const range = document.createRange();
  try {
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
  } catch {
    return null;
  }
  return range;
}

function clearHighlightMarks() {
  clearCssHighlights();
  document.querySelectorAll('#chapter-body .w.is-highlighted').forEach((span) => {
    span.classList.remove('is-highlighted', 'hl-yellow', 'hl-green', 'hl-blue', 'is-flash');
    delete span.dataset.highlightId;
  });
}

function applyHighlights() {
  const body = document.getElementById('chapter-body');
  if (!body || !state.book) return;
  clearCssHighlights();

  const items = state.highlights.filter(
    (item) => item.bookId === state.book.id && item.chapterIndex === state.chapterIndex
  );
  if (!items.length) return;

  const spans = [];
  walkTextNodes(body, (node, offset) => {
    const parent = node.parentElement;
    if (parent?.classList.contains('w')) {
      spans.push({ span: parent, start: offset, end: offset + node.nodeValue.length });
    }
  });

  const ranges = { yellow: [], green: [], blue: [] };

  for (const item of items) {
    const start = Math.max(0, Number(item.start) || 0);
    const end = Number(item.end) || 0;
    if (end <= start) continue;
    const color = HIGHLIGHT_COLORS.includes(item.color) ? item.color : 'yellow';

    // Mantém as classes por palavra para interação, testes e navegação.
    for (const info of spans) {
      if (info.end <= start || info.start >= end) continue;
      info.span.classList.add('is-highlighted', `hl-${color}`);
      if (!info.span.dataset.highlightId) info.span.dataset.highlightId = item.id;
    }

    // A pintura contínua fica a cargo da CSS Custom Highlight API.
    if (HIGHLIGHT_API) {
      const range = rangeFromOffsets(body, start, end);
      if (range) ranges[color].push(range);
    }
  }

  if (HIGHLIGHT_API) {
    for (const color of HIGHLIGHT_COLORS) {
      if (ranges[color].length) {
        CSS.highlights.set(`hl-${color}`, new Highlight(...ranges[color]));
      }
    }
  }
}

async function removeHighlight(id) {
  await remove('highlights', id);
  state.highlights = state.highlights.filter((item) => item.id !== id);
  if (state.selectedWord?.highlightId === id) state.selectedWord.highlightId = null;
  if (state.view === 'reader') {
    clearHighlightMarks();
    applyHighlights();
    renderSidebarBody();
  } else if (state.view === 'highlights') {
    renderHighlights();
  }
  toast(t('highlight.removed'));
}

function flashHighlight(id) {
  const el = document.querySelector(`#chapter-body [data-highlight-id="${CSS.escape(id)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('is-flash');
  setTimeout(() => el.classList.remove('is-flash'), 1500);
}

function scrollToHighlight(id) {
  const item = state.highlights.find((entry) => entry.id === id);
  if (!item) return;
  if (Number.isInteger(item.chapterIndex) && item.chapterIndex !== state.chapterIndex) {
    renderChapter(item.chapterIndex, 0);
    setTimeout(() => flashHighlight(id), 240);
    return;
  }
  flashHighlight(id);
}

/* Seleção de trechos ------------------------------------------------ */

function hideSelectionToolbar() {
  if (selectionTimer) {
    clearTimeout(selectionTimer);
    selectionTimer = null;
  }
  pendingSelection = null;
  if (selectionToolbar) {
    selectionToolbar.remove();
    selectionToolbar = null;
  }
}

function selectionInfoFromWindow() {
  if (state.view !== 'reader') return null;
  const body = document.getElementById('chapter-body');
  const selection = window.getSelection();
  if (!body || !selection || selection.isCollapsed || !selection.rangeCount) return null;

  const range = selection.getRangeAt(0);
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return null;
  if (!String(selection.toString()).trim()) return null;

  let start = 0;
  try {
    const before = document.createRange();
    before.selectNodeContents(body);
    before.setEnd(range.startContainer, range.startOffset);
    start = before.toString().length;
  } catch {
    return null;
  }

  const end = start + range.toString().length;
  const text = body.textContent;
  if (end <= start || start >= text.length) return null;

  return {
    start,
    end: Math.min(end, text.length),
    quote: text.slice(start, Math.min(end, text.length)),
    rect: range.getBoundingClientRect()
  };
}

function showSelectionToolbar(rect) {
  if (!selectionToolbar) {
    selectionToolbar = document.createElement('div');
    selectionToolbar.className = 'selection-toolbar';
    selectionToolbar.setAttribute('role', 'toolbar');
    selectionToolbar.setAttribute('aria-label', t('selection.toolbarAria'));
    selectionToolbar.innerHTML = `
      <span class="selection-toolbar__label">${escapeHtml(t('selection.mark'))}</span>
      ${HIGHLIGHT_COLORS.map((color) => `
        <button class="hl-swatch hl-swatch--${color}" data-hl-color="${color}"
          aria-label="${escapeHtml(t('selection.markAria', { color: highlightColorLabel(color) }))}"
          title="${escapeHtml(t('selection.markAria', { color: highlightColorLabel(color) }))}"></button>
      `).join('')}
    `;
    selectionToolbar.addEventListener('mousedown', (event) => event.preventDefault());
    selectionToolbar.addEventListener('click', onSelectionToolbarClick);
    document.body.appendChild(selectionToolbar);
  }

  const width = selectionToolbar.offsetWidth || 170;
  const center = rect.left + rect.width / 2;
  const left = Math.min(Math.max(center, width / 2 + 12), window.innerWidth - width / 2 - 12);
  const above = rect.top > 96;
  const top = above ? rect.top - 50 : rect.bottom + 12;
  selectionToolbar.style.left = `${left}px`;
  selectionToolbar.style.top = `${Math.max(12, Math.min(top, window.innerHeight - 56))}px`;
  selectionToolbar.classList.toggle('is-below', !above);
}

function scheduleSelectionToolbar() {
  if (state.view !== 'reader') {
    hideSelectionToolbar();
    return;
  }
  if (selectionTimer) clearTimeout(selectionTimer);
  selectionTimer = setTimeout(() => {
    selectionTimer = null;
    const info = selectionInfoFromWindow();
    if (!info) {
      hideSelectionToolbar();
      return;
    }
    pendingSelection = info;
    showSelectionToolbar(info.rect);
  }, 130);
}

async function onSelectionToolbarClick(event) {
  const button = event.target.closest('[data-hl-color]');
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  await createHighlight(button.dataset.hlColor || 'yellow');
}

async function createHighlight(color) {
  const info = pendingSelection;
  const body = document.getElementById('chapter-body');
  if (!info || !body || !state.book || !state.content) return;
  const text = body.textContent;
  const start = Math.max(0, Math.min(info.start, text.length));
  const end = Math.max(start, Math.min(info.end, text.length));
  const quote = text.slice(start, end);
  if (!quote.trim()) {
    hideSelectionToolbar();
    return;
  }

  const existing = state.highlights.find(
    (item) => item.bookId === state.book.id
      && item.chapterIndex === state.chapterIndex
      && item.start === start
      && item.end === end
  );
  const chapter = state.content.chapters[state.chapterIndex];
  const record = existing
    ? { ...existing, color, updatedAt: Date.now() }
    : {
        id: makeId(),
        bookId: state.book.id,
        bookTitle: state.book.title,
        language: state.book.language,
        chapterIndex: state.chapterIndex,
        chapterTitle: chapter?.title || '',
        start,
        end,
        quote,
        prefix: text.slice(Math.max(0, start - 40), start),
        suffix: text.slice(end, Math.min(text.length, end + 40)),
        color,
        createdAt: Date.now()
      };

  await put('highlights', record);
  if (existing) {
    state.highlights = state.highlights.map((item) => (item.id === existing.id ? record : item));
  } else {
    state.highlights = [...state.highlights, record];
  }

  window.getSelection()?.removeAllRanges();
  hideSelectionToolbar();
  clearHighlightMarks();
  applyHighlights();
  toast(existing ? t('mark.updated') : t('mark.saved'));
}

function highlightColorLabel(color) {
  if (color === 'green') return t('color.green');
  if (color === 'blue') return t('color.blue');
  return t('color.yellow');
}

/* Tradução / sidebar ------------------------------------------------ */

function clearSelection(render = true) {
  if (selectedSpan) selectedSpan.classList.remove('is-selected');
  selectedSpan = null;
  state.selectedWord = null;
  state.translation = null;
  state.translationError = '';
  state.chosenTranslation = '';
  state.sentenceText = '';
  state.sentenceTranslation = null;
  state.sentenceLoading = false;
  state.sentenceError = '';
  translationRequest += 1;
  sentenceRequest += 1;
  if (render) renderSidebarBody();
}

function sidebarPinned() {
  return state.settings.sidebarMode === 'fixed'
    && window.innerWidth >= 1024
    && state.view === 'reader';
}

function refreshSidebarLayout() {
  if (state.view !== 'reader') return;
  const reader = document.querySelector('.reader');
  const sidebar = document.getElementById('sidebar');
  if (!reader || !sidebar) return;

  const pinned = sidebarPinned();
  reader.classList.toggle('reader--sidebar-pinned', pinned);

  let scrim = document.querySelector('.sidebar-scrim');
  const closeButton = sidebar.querySelector('[data-sidebar-close]');

  if (pinned) {
    scrim?.remove();
    state.sidebarOpen = true;
    sidebar.classList.add('is-open');
    sidebar.setAttribute('aria-hidden', 'false');
    closeButton?.setAttribute('hidden', '');
  } else {
    if (!scrim) {
      scrim = document.createElement('div');
      scrim.className = 'sidebar-scrim';
      scrim.dataset.action = 'close-sidebar';
      reader.appendChild(scrim);
    }
    state.sidebarOpen = false;
    sidebar.classList.remove('is-open');
    sidebar.setAttribute('aria-hidden', 'true');
    closeButton?.removeAttribute('hidden');
    scrim.classList.remove('is-visible');
  }

  updateProgressUI();
}

function openSidebar(tab = 'translation') {
  state.sidebarTab = tab;
  state.sidebarOpen = true;
  const sidebar = document.getElementById('sidebar');
  sidebar?.classList.add('is-open');
  sidebar?.setAttribute('aria-hidden', 'false');
  const scrim = document.querySelector('.sidebar-scrim');
  if (sidebarPinned()) {
    scrim?.classList.remove('is-visible');
  } else {
    scrim?.classList.add('is-visible');
  }
  document.querySelectorAll('.sidebar-tabs button').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.tab === tab);
    button.setAttribute('aria-selected', String(button.dataset.tab === tab));
  });
  renderSidebarBody();
}

function closeSidebar() {
  if (sidebarPinned()) return;
  if (!state.sidebarOpen) return;
  state.sidebarOpen = false;
  const sidebar = document.getElementById('sidebar');
  sidebar?.classList.remove('is-open');
  sidebar?.setAttribute('aria-hidden', 'true');
  document.querySelector('.sidebar-scrim')?.classList.remove('is-visible');
  if (selectedSpan) {
    selectedSpan.classList.remove('is-selected');
    selectedSpan = null;
  }
}

function updateSavedCount() {
  const count = document.getElementById('saved-count');
  if (count) count.textContent = state.vocab.length + state.sentences.length;
}

function selectWord(span) {
  if (selectedSpan && selectedSpan !== span) selectedSpan.classList.remove('is-selected');
  selectedSpan = span;
  span.classList.add('is-selected');
  // Ao consultar uma palavra, a leitura em voz alta da página é pausada.
  pauseSpeech();

  const display = span.dataset.w || span.textContent;
  const word = normalizeWord(display);
  if (!word) return;

  const lang = state.book.language;
  const context = isPdfPageMode() ? pdfContextSentence(span) : contextSentence(span);
  const chapter = state.content.chapters[state.chapterIndex];
  const saved = savedEntryForBook(word, lang, state.book.id);
  const known = saved || anySavedEntry(word, lang);
  const savedSentence = saved?.sentenceTranslation && saved?.context === context
    ? saved.sentenceTranslation
    : '';

  state.selectedWord = {
    display,
    word,
    lang,
    context,
    chapterIndex: state.chapterIndex,
    chapterTitle: chapter?.title || '',
    savedId: saved?.id || null,
    savedElsewhere: Boolean(known && !saved),
    highlightId: span.dataset.highlightId || null
  };
  state.translation = known
    ? {
        translation: known.translation,
        alternatives: known.alternatives || [],
        source: known.source || 'saved',
        cached: true
      }
    : null;
  state.chosenTranslation = known?.translation || '';
  state.translationError = '';
  state.translationLoading = !known;
  state.customTranslationOpen = false;
  state.sentenceText = context;
  state.sentenceTranslation = savedSentence
    ? { translation: savedSentence, source: saved?.sentenceSource || 'saved', cached: true }
    : null;
  state.sentenceLoading = Boolean(context) && !savedSentence;
  state.sentenceError = '';

  openSidebar('translation');

  if (state.settings.autoPlayWords) speak(display, lang);
  if (!known) fetchTranslation(word, lang);
  if (context && !savedSentence) fetchSentence(context, lang);
}

async function fetchTranslation(word, lang) {
  const requestId = ++translationRequest;
  state.translationLoading = true;
  state.translationError = '';
  renderSidebarBody();

  try {
    const result = await translateWord(word, lang, { target: getLocale() });
    if (requestId !== translationRequest) return;
    state.translation = result;
    state.chosenTranslation = result.translation;
    state.translationLoading = false;
    state.translationError = '';
  } catch (error) {
    if (requestId !== translationRequest) return;
    state.translationLoading = false;
    state.translation = null;
    state.translationError = error?.message || t('translation.wordError');
  }
  renderSidebarBody();
}

async function fetchSentence(text, lang) {
  const requestId = ++sentenceRequest;
  state.sentenceLoading = true;
  state.sentenceError = '';
  renderSidebarBody();

  try {
    const result = await translateSentence(text, lang, { target: getLocale() });
    if (requestId !== sentenceRequest) return;
    state.sentenceTranslation = result;
    state.sentenceLoading = false;
    state.sentenceError = '';
    const savedSentence = currentSavedSentence();
    if (savedSentence && !savedSentence.translation && result?.translation) {
      const updated = { ...savedSentence, translation: result.translation, source: result.source || '' };
      await put('sentences', updated).catch(() => { /* silencioso */ });
      state.sentences = state.sentences.map((item) => (item.id === updated.id ? updated : item));
    }
  } catch (error) {
    if (requestId !== sentenceRequest) return;
    state.sentenceLoading = false;
    state.sentenceTranslation = null;
    state.sentenceError = error?.message || t('translation.sentenceError');
  }
  renderSidebarBody();
}

function renderSidebarBody() {
  const body = document.getElementById('sidebar-body');
  if (!body) return;

  document.querySelectorAll('.sidebar-tabs button').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.tab === state.sidebarTab);
    button.setAttribute('aria-selected', String(button.dataset.tab === state.sidebarTab));
  });

  if (state.sidebarTab === 'saved') {
    body.innerHTML = savedPanelHtml();
    const search = document.getElementById('saved-search');
    if (search) {
      search.addEventListener('input', (event) => {
        if (state.savedView === 'sentences') {
          state.sentenceQuery = event.target.value;
          renderSavedSentences();
        } else {
          state.vocabQuery = event.target.value;
          renderSavedList();
        }
      });
    }
    if (state.savedView === 'sentences') renderSavedSentences();
    else renderSavedList();
    return;
  }

  body.innerHTML = translationPanelHtml();
}

function translationPanelHtml() {
  const sel = state.selectedWord;
  if (!sel) {
    return `
      <div class="sidebar-empty">
        <div class="sidebar-empty__icon">${icons.bookReader}</div>
        <h3>${escapeHtml(t('side.empty.title'))}</h3>
        <p>${escapeHtml(t('side.empty.body'))}</p>
        <button class="btn ghost" data-action="clear-word">${escapeHtml(t('side.empty.saved'))}</button>
      </div>
    `;
  }

  const saved = currentSavedEntry();
  const translation = state.translation;
  const chosen = state.chosenTranslation || translation?.translation || '';
  const highlight = sel.highlightId
    ? state.highlights.find((item) => item.id === sel.highlightId)
    : null;

  const alternatives = (translation?.alternatives || [])
    .filter((group) => group.terms?.length)
    .map((group) => `
      <div class="alt-group">
        <span class="alt-pos">${escapeHtml(group.pos)}</span>
        <div class="alt-terms">
          ${group.terms.map((term) => `
            <button class="term ${term === chosen ? 'is-active' : ''}" data-action="choose-term" data-term="${escapeHtml(term)}">${escapeHtml(term)}</button>
          `).join('')}
        </div>
      </div>
    `).join('');

  let content = '';
  if (state.translationLoading) {
    content = `
      <div class="translation-loading" aria-label="${escapeHtml(t('side.translating'))}">
        <div class="skeleton skeleton--lg"></div>
        <div class="skeleton skeleton--sm"></div>
        <div class="skeleton skeleton--md"></div>
      </div>`;
  } else if (state.translationError) {
    content = `
      <div class="translation-error">
        <p>${escapeHtml(state.translationError)}</p>
        <label class="field">
          <span class="field-label">${escapeHtml(t('side.manual.label'))}</span>
          <input class="input" id="manual-translation" type="text" placeholder="${escapeHtml(t('side.manual.placeholder', { lang: languageName(getLocale()) }))}" autocomplete="off">
        </label>
      </div>`;
  } else if (translation) {
    content = `
      <div class="translation-block">
        <span class="eyebrow">${escapeHtml(t('side.translation'))}</span>
        <p class="translation-main">${escapeHtml(chosen)}</p>
      </div>
      ${alternatives ? `<div class="alternatives"><span class="eyebrow">${escapeHtml(t('side.others'))}</span>${alternatives}</div>` : ''}
    `;
  }

  const sourceLabel = translation?.source === 'google'
    ? 'Google Translate'
    : translation?.source === 'mymemory'
      ? 'MyMemory'
      : translation?.cached
        ? t('side.source.saved')
        : t('side.source.auto');

  const sentenceTranslation = state.sentenceTranslation?.translation || '';
  const sentenceSaved = Boolean(currentSavedSentence());
  const customEditor = state.customTranslationOpen ? `
    <div class="custom-translation">
      <label class="field" for="custom-translation-input">
        <span class="field-label">${escapeHtml(t('side.custom.label'))}</span>
        <input class="input" id="custom-translation-input" type="text"
          value="${escapeHtml(chosen)}" placeholder="${escapeHtml(t('side.custom.placeholder'))}" autocomplete="off">
      </label>
      <div class="custom-translation__actions">
        <button class="btn ghost btn--sm" data-action="cancel-custom-translation">${escapeHtml(t('actions.cancel'))}</button>
        <button class="btn primary btn--sm" data-action="save-custom-translation">${escapeHtml(t('side.custom.save'))}</button>
      </div>
    </div>
  ` : '';
  const sentenceBlock = sel.context ? `
    <div class="sentence-block">
      <div class="sentence-head">
        <span class="eyebrow">${escapeHtml(t('side.sentence.label', { lang: languageName(getLocale()) }))}</span>
        <div class="sentence-tools">
          <button class="btn ghost btn--sm btn--icon-text" data-action="speak-sentence"
            aria-label="${escapeHtml(t('side.sentence.listen'))}" title="${escapeHtml(t('side.sentence.listen'))}">
            ${icons.speaker}<span>${escapeHtml(t('side.sentence.listenShort'))}</span>
          </button>
          <button class="btn ${sentenceSaved ? 'ghost' : 'quiet'} btn--sm btn--icon-text" data-action="save-sentence"
            aria-label="${escapeHtml(sentenceSaved ? t('side.sentence.remove') : t('side.sentence.save'))}"
            title="${escapeHtml(sentenceSaved ? t('side.sentence.remove') : t('side.sentence.save'))}">
            ${sentenceSaved ? icons.bookmarkFilled : icons.bookmark}<span>${escapeHtml(sentenceSaved ? t('side.sentence.saved') : t('side.sentence.save'))}</span>
          </button>
        </div>
      </div>
      <blockquote class="context-quote">“${highlightWord(sel.context, sel.display)}”</blockquote>
      ${state.sentenceLoading ? `
        <div class="sentence-loading" aria-label="${escapeHtml(t('side.sentence.translating'))}">
          <div class="skeleton skeleton--md"></div>
          <div class="skeleton skeleton--sm"></div>
        </div>` : ''}
      ${!state.sentenceLoading && state.sentenceError
        ? `<p class="sentence-error">${escapeHtml(state.sentenceError)}</p>` : ''}
      ${!state.sentenceLoading && sentenceTranslation
        ? `<p class="sentence-translation">${highlightWord(sentenceTranslation, chosen)}</p>` : ''}
    </div>
  ` : '';

  const highlightBlock = highlight ? `
    <div class="highlight-note">
      <span class="hl-dot hl-dot--${highlight.color}"></span>
      <span>${escapeHtml(t('side.highlight.marked', { color: highlightColorLabel(highlight.color) }))}</span>
      <button class="btn ghost btn--sm" data-action="remove-highlight" data-id="${escapeHtml(highlight.id)}">
        ${icons.trash}<span>${escapeHtml(t('side.highlight.remove'))}</span>
      </button>
    </div>
  ` : '';

  return `
    <div class="word-panel">
      <p class="word-lang">${languageName(sel.lang)} <span>→</span> ${languageName(getLocale())}</p>
      <div class="word-head">
        <h2 class="word-title">${escapeHtml(sel.display)}</h2>
        <button class="icon-btn" data-action="speak" data-text="${escapeHtml(sel.display)}"
          data-lang="${escapeHtml(sel.lang)}" aria-label="${escapeHtml(t('side.listen'))}" title="${escapeHtml(t('side.listenShort'))}">
          ${icons.speaker}
        </button>
      </div>

      ${content}
      <div class="translation-tools">
        <button class="btn quiet btn--sm" data-action="toggle-custom-translation">
          ${escapeHtml(state.customTranslationOpen ? t('side.custom.close') : t('side.custom.open'))}
        </button>
      </div>
      ${customEditor}
      ${highlightBlock}
      ${sentenceBlock}

      <div class="word-actions">
        <button class="btn ${saved ? 'ghost' : 'primary'} btn--block" data-action="save-word">
          ${saved
            ? `${icons.bookmarkFilled}<span>${escapeHtml(t('side.savedRemove'))}</span>`
            : `${icons.bookmark}<span>${escapeHtml(sel.savedElsewhere ? t('side.saveHere') : t('side.save'))}</span>`}
        </button>
        ${sel.savedElsewhere ? `<p class="caption">${escapeHtml(t('side.savedElsewhere'))}</p>` : ''}
        <p class="caption">${translation && !state.translationLoading && !state.translationError ? escapeHtml(sourceLabel) : escapeHtml(t('side.tapOther'))}</p>
      </div>
    </div>
  `;
}

function savedPanelHtml() {
  const view = state.savedView === 'sentences' ? 'sentences' : 'words';
  const isSentences = view === 'sentences';
  const wordsTab = `
    <button data-action="saved-view" data-view="words" class="${isSentences ? '' : 'is-active'}" aria-pressed="${!isSentences}">
      ${escapeHtml(t('saved.words'))}<span class="tab-count">${state.vocab.length}</span>
    </button>`;
  const sentencesTab = `
    <button data-action="saved-view" data-view="sentences" class="${isSentences ? 'is-active' : ''}" aria-pressed="${isSentences}">
      ${escapeHtml(t('saved.sentences'))}<span class="tab-count">${state.sentences.length}</span>
    </button>`;

  return `
    <div class="saved-panel">
      <div class="seg saved-switch" role="group" aria-label="${escapeHtml(t('saved.typeAria'))}">
        ${wordsTab}
        ${sentencesTab}
      </div>
      <div class="search-box">
        ${icons.search}
        <input id="saved-search" type="search" placeholder="${escapeHtml(isSentences ? t('saved.searchSentence') : t('saved.searchWord'))}"
          value="${escapeHtml(isSentences ? state.sentenceQuery : state.vocabQuery)}"
          aria-label="${escapeHtml(isSentences ? t('saved.searchSentencesAria') : t('saved.searchWordsAria'))}">
      </div>
      <div id="saved-list"></div>
    </div>
  `;
}

function savedSentenceItemHtml(item) {
  return `
    <li class="saved-item saved-item--sentence">
      <div class="saved-item__top">
        <div class="saved-item__word">
          <span class="lang-badge">${languageShort(item.lang)}</span>
          <strong>${escapeHtml(t('saved.sentenceLabel'))}</strong>
        </div>
        <div class="saved-item__tools">
          <button class="icon-btn icon-btn--sm" data-action="speak-saved-sentence"
            data-text="${escapeHtml(item.text)}" data-lang="${escapeHtml(item.lang || 'en')}"
            aria-label="${escapeHtml(t('saved.listenSentence'))}" title="${escapeHtml(t('saved.listenSentence'))}">
            ${icons.speaker}
          </button>
          <button class="icon-btn icon-btn--sm" data-action="delete-sentence" data-id="${escapeHtml(item.id)}"
            aria-label="${escapeHtml(t('saved.removeSentence'))}" title="${escapeHtml(t('saved.removeSentence'))}">
            ${icons.trash}
          </button>
        </div>
      </div>
      <p class="saved-item__context saved-item__quote">“${escapeHtml(item.text)}”</p>
      ${item.translation ? `<p class="saved-item__translation">${escapeHtml(item.translation)}</p>` : ''}
      <p class="saved-item__meta">${escapeHtml(item.bookTitle || t('vocab.bookRemoved'))} · ${escapeHtml(item.chapterTitle || '')}</p>
      <p class="saved-item__meta saved-item__due">${escapeHtml(t('saved.savedOn', { date: formatDate(item.createdAt) }))}</p>
    </li>
  `;
}

function renderSavedSentences() {
  const list = document.getElementById('saved-list');
  if (!list) return;
  const query = state.sentenceQuery.trim().toLowerCase();
  const items = state.sentences.filter((item) => {
    if (!query) return true;
    return [item.text, item.translation, item.bookTitle, item.chapterTitle]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query));
  });

  if (!items.length) {
    list.innerHTML = `
      <div class="sidebar-empty sidebar-empty--small">
        <div class="sidebar-empty__icon">${icons.bookReader}</div>
        <h3>${escapeHtml(state.sentences.length ? t('saved.notFound') : t('saved.noSentences'))}</h3>
        <p>${escapeHtml(state.sentences.length
          ? t('saved.tryOther')
          : t('saved.noSentencesBody'))}</p>
      </div>`;
    return;
  }

  list.innerHTML = `<ul class="saved-list">${items.map(savedSentenceItemHtml).join('')}</ul>`;
}

function renderSavedList() {
  const list = document.getElementById('saved-list');
  if (!list) return;
  const query = state.vocabQuery.trim().toLowerCase();
  const items = state.vocab.filter((item) => {
    if (!query) return true;
    return [item.word, item.display, item.translation, item.context]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query));
  });

  if (!items.length) {
    list.innerHTML = `
      <div class="sidebar-empty sidebar-empty--small">
        <div class="sidebar-empty__icon">${icons.bookmark}</div>
        <h3>${escapeHtml(state.vocab.length ? t('saved.notFound') : t('saved.noWords'))}</h3>
        <p>${escapeHtml(state.vocab.length
          ? t('saved.tryOther')
          : t('saved.noWordsBody'))}</p>
      </div>`;
    return;
  }

  list.innerHTML = `
    <ul class="saved-list">
      ${items.map((item) => `
        <li class="saved-item">
          <div class="saved-item__top">
            <div class="saved-item__word">
              <span class="lang-badge">${languageShort(item.lang)}</span>
              <strong>${escapeHtml(item.display || item.word)}</strong>
              <span class="srs-badge srs-${statusOf(item)}">${statusLabel(item)}</span>
            </div>
            <button class="icon-btn icon-btn--sm" data-action="delete-saved" data-id="${escapeHtml(item.id)}"
              aria-label="${escapeHtml(t('saved.removeLabel', { word: item.display || item.word }))}" title="${escapeHtml(t('actions.remove'))}">
              ${icons.trash}
            </button>
          </div>
          <p class="saved-item__translation">${escapeHtml(item.translation)}</p>
          ${item.context ? `<p class="saved-item__context">“${highlightWord(item.context, item.display || item.word)}”</p>` : ''}
          <p class="saved-item__meta">${escapeHtml(item.bookTitle || '')} · ${escapeHtml(item.chapterTitle || '')}</p>
          <p class="saved-item__meta saved-item__due">${escapeHtml(dueLabel(item))}</p>
        </li>
      `).join('')}
    </ul>
  `;
}

async function toggleSaveWord() {
  const sel = state.selectedWord;
  if (!sel) return;

  const existing = currentSavedEntry();
  if (existing) {
    await remove('vocab', existing.id);
    state.vocab = (await getVocab()).map(withSrs);
    sel.savedId = null;
    sel.savedElsewhere = Boolean(anySavedEntry(sel.word, sel.lang));
    markSavedWords();
    updateSavedCount();
    renderSidebarBody();
    refreshGoalUI('saved');
    toast(t('word.vocabRemoved'));
    return;
  }

  let translation = state.chosenTranslation || state.translation?.translation || '';
  if (!translation) {
    translation = document.getElementById('manual-translation')?.value?.trim() || '';
  }
  if (!translation) {
    toast(t('word.needTranslation'), 'error');
    return;
  }

  const now = Date.now();
  const entry = {
    id: makeId(),
    word: sel.word,
    display: sel.display,
    lang: sel.lang,
    translation,
    alternatives: state.translation?.alternatives || [],
    source: state.translation?.source || 'manual',
    context: sel.context,
    sentenceTranslation: state.sentenceTranslation?.translation || '',
    sentenceSource: state.sentenceTranslation?.source || '',
    bookId: state.book.id,
    bookTitle: state.book.title,
    chapterIndex: sel.chapterIndex,
    chapterTitle: sel.chapterTitle,
    createdAt: now,
    srs: defaultSrs(now)
  };
  await put('vocab', entry);
  state.vocab = (await getVocab()).map(withSrs);
  sel.savedId = entry.id;
  sel.savedElsewhere = false;
  if (!state.translation) {
    state.translation = { translation, alternatives: [], source: 'manual' };
  }
  state.chosenTranslation = translation;
  state.translationError = '';
  state.translationLoading = false;
  markSavedWords();
  updateSavedCount();
  renderSidebarBody();
  refreshGoalUI('saved');
  toast(t('word.savedToast'));
}

async function toggleSaveSentence() {
  const text = String(state.sentenceText || state.selectedWord?.context || '').trim();
  if (!text) {
    toast(t('sentence.selectWord'), 'error');
    return;
  }

  const existing = currentSavedSentence();
  if (existing) {
    await remove('sentences', existing.id);
    state.sentences = (await getAll('sentences')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    updateSavedCount();
    renderSidebarBody();
    toast(t('vocab.sentenceRemoved'));
    return;
  }

  const chapter = state.content?.chapters?.[state.chapterIndex];
  const record = {
    id: makeId(),
    text,
    translation: state.sentenceTranslation?.translation || '',
    source: state.sentenceTranslation?.source || '',
    lang: state.selectedWord?.lang || state.book?.language || 'en',
    bookId: state.book?.id || '',
    bookTitle: state.book?.title || '',
    chapterIndex: state.chapterIndex,
    chapterTitle: chapter?.title || '',
    createdAt: Date.now()
  };
  await put('sentences', record);
  state.sentences = (await getAll('sentences')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  updateSavedCount();
  renderSidebarBody();
  toast(t('side.sentence.saved'));
}

async function saveCustomTranslation() {
  const sel = state.selectedWord;
  if (!sel) return;
  const input = document.getElementById('custom-translation-input');
  const value = String(input?.value || '').trim();
  if (!value) {
    toast(t('translation.needValue'), 'error');
    input?.focus();
    return;
  }

  state.translation = {
    ...(state.translation || { alternatives: [] }),
    translation: value,
    source: 'manual',
    cached: false
  };
  state.chosenTranslation = value;
  state.translationError = '';
  state.translationLoading = false;
  state.customTranslationOpen = false;

  const saved = currentSavedEntry();
  if (saved) {
    await put('vocab', { ...saved, translation: value, source: 'manual' });
    state.vocab = (await getVocab()).map(withSrs);
  }

  renderSidebarBody();
  toast(saved ? t('translation.customSaved') : t('translation.customApplied'));
}

/* Marcações --------------------------------------------------------- */

function highlightGroups() {
  const map = new Map();
  for (const item of state.highlights) {
    const key = item.bookId || 'unknown';
    if (!map.has(key)) {
      const book = state.books.find((entry) => entry.id === key);
      map.set(key, {
        bookId: key,
        title: book?.title || item.bookTitle || t('vocab.bookRemoved'),
        language: book?.language || item.language || '',
        items: []
      });
    }
    map.get(key).items.push(item);
  }
  return [...map.values()]
    .map((group) => ({
      ...group,
      items: group.items.sort(
        (a, b) => (a.chapterIndex - b.chapterIndex) || (a.start - b.start)
      )
    }))
    .sort((a, b) => String(a.title).localeCompare(String(b.title), 'pt-BR'));
}

async function openHighlights() {
  await refreshData();
  runCleanups();
  state.view = 'highlights';
  document.body.className = 'view-highlights';
  document.title = `${t('highlights.title')} — ${t('brand')}`;
  renderHighlights();
}

function renderHighlights() {
  runCleanups();
  state.view = 'highlights';
  document.body.className = 'view-highlights';
  const groups = highlightGroups();
  const total = state.highlights.length;
  const bookCount = groups.length;

  app.innerHTML = `
    ${topbarHtml('highlights')}

    <main class="highlights-view">
      <div class="vocab-head">
        <div>
          <button class="back-link" data-action="home">${icons.arrowLeft} ${escapeHtml(t('actions.library'))}</button>
          <h1>${escapeHtml(t('nav.highlights'))}</h1>
          <p class="subtitle">
            ${total
              ? escapeHtml(t('highlights.summary', {
                  marks: tn('highlights.mark', total),
                  books: tn('library.books', bookCount)
                }))
              : escapeHtml(t('highlights.emptySubtitle'))}
          </p>
        </div>
        <div class="vocab-actions">
          <button class="btn ghost" data-action="export-highlights-csv" ${total ? '' : 'disabled'}>
            ${icons.download}<span class="btn-label">CSV</span>
          </button>
          <button class="btn ghost" data-action="export-highlights-json" ${total ? '' : 'disabled'}>
            ${icons.download}<span class="btn-label">JSON</span>
          </button>
        </div>
      </div>

      ${total ? groups.map(highlightGroupHtml).join('') : highlightsEmpty()}

      ${siteFooterHtml()}
    </main>
  `;

  bindHighlights();
}

function highlightGroupHtml(group) {
  const count = group.items.length;
  return `
    <section class="highlight-group">
      <header class="highlight-group__head">
        <div>
          <h2>${escapeHtml(group.title)}</h2>
          <p>${group.language ? `${languageName(group.language)} · ` : ''}${escapeHtml(tn('highlights.mark', count))}</p>
        </div>
        <span class="lang-badge">${group.language ? languageShort(group.language) : '—'}</span>
      </header>
      <ul class="highlight-list">
        ${group.items.map((item) => {
          const quote = String(item.quote || '').replace(/\s+/g, ' ').trim();
          const short = quote.length > 260 ? `${quote.slice(0, 257).trim()}…` : quote;
          return `
            <li class="highlight-item">
              <span class="hl-rail hl-rail--${item.color}" aria-hidden="true"></span>
              <div class="highlight-item__body">
                <blockquote title="${escapeHtml(quote)}">“${escapeHtml(short)}”</blockquote>
                <p class="highlight-meta">
                  ${item.chapterTitle ? `<span>${escapeHtml(item.chapterTitle)}</span><span class="dot-sep">·</span>` : ''}
                  <span>${formatDate(item.createdAt)}</span>
                </p>
              </div>
              <div class="highlight-item__actions">
                <button class="btn ghost btn--sm" data-action="open-highlight" data-id="${escapeHtml(item.id)}">
                  ${icons.bookOpen}<span>${escapeHtml(t('highlights.open'))}</span>
                </button>
                <button class="icon-btn icon-btn--sm" data-action="delete-highlight" data-id="${escapeHtml(item.id)}"
                  aria-label="${escapeHtml(t('highlights.remove'))}" title="${escapeHtml(t('highlights.remove'))}">
                  ${icons.trash}
                </button>
              </div>
            </li>
          `;
        }).join('')}
      </ul>
    </section>
  `;
}

function highlightsEmpty() {
  return `
    <section class="empty empty--compact">
      <div class="empty-icon">${icons.highlighter}</div>
      <h2>${escapeHtml(t('highlights.empty.title'))}</h2>
      <p>${escapeHtml(t('highlights.empty.body'))}</p>
      <div class="empty-actions">
        <button class="btn primary" data-action="home">${icons.bookReader} ${escapeHtml(t('actions.library'))}</button>
      </div>
    </section>
  `;
}

function bindHighlights() {
  app.addEventListener('click', onHighlightsClick);
  addCleanup(() => app.removeEventListener('click', onHighlightsClick));
}

async function onHighlightsClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  if (await handleCommonAction(event, target)) return;

  const action = target.dataset.action;
  if (action === 'open-highlight') {
    const item = state.highlights.find((entry) => entry.id === target.dataset.id);
    if (!item) return;
    const book = state.books.find((entry) => entry.id === item.bookId);
    if (!book) {
      toast(t('highlights.bookMissing'), 'error');
      return;
    }
    await openBook(item.bookId, {
      chapterIndex: item.chapterIndex,
      highlightId: item.id
    });
  } else if (action === 'delete-highlight') {
    await removeHighlight(target.dataset.id);
  } else if (action === 'export-highlights-csv' || action === 'export-highlights-json') {
    exportHighlights(action.endsWith('csv') ? 'csv' : 'json');
  }
}

function exportHighlights(format) {
  if (!state.highlights.length) {
    toast(t('highlights.exportEmpty'));
    return;
  }
  const rows = [...state.highlights]
    .sort((a, b) => (a.bookTitle || '').localeCompare(b.bookTitle || '', 'pt-BR')
      || (a.chapterIndex - b.chapterIndex)
      || (a.start - b.start))
    .map((item) => ({
      livro: item.bookTitle || '',
      capitulo: item.chapterTitle || '',
      trecho: item.quote || '',
      contexto_anterior: item.prefix || '',
      contexto_seguinte: item.suffix || '',
      cor: highlightColorLabel(item.color),
      posicao_inicio: item.start,
      posicao_fim: item.end,
      criado_em: item.createdAt ? new Date(item.createdAt).toISOString() : ''
    }));

  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'json') {
    downloadFile(
      JSON.stringify(rows, null, 2),
      `cruzlang-marcacoes-${stamp}.json`,
      'application/json;charset=utf-8'
    );
  } else {
    const escapeCell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const header = Object.keys(rows[0]).map(escapeCell).join(',');
    const body = rows.map((row) => Object.values(row).map(escapeCell).join(',')).join('\r\n');
    downloadFile(
      `\uFEFF${header}\r\n${body}`,
      `cruzlang-marcacoes-${stamp}.csv`,
      'text/csv;charset=utf-8'
    );
  }
  toast(t('highlights.exported'));
}

/* Revisão espaçada -------------------------------------------------- */

function reviewLanguages() {
  const present = new Set(state.vocab.map((item) => item.lang));
  return Object.keys(LANGUAGES).filter((lang) => present.has(lang));
}

function reviewItems() {
  return state.vocab.filter((item) => !state.reviewLang || item.lang === state.reviewLang);
}

async function openReview(lang = '') {
  await refreshData();
  runCleanups();
  state.view = 'review';
  document.body.className = 'view-review';
  state.reviewSession = null;

  const languages = reviewLanguages();
  if (lang && languages.includes(lang)) {
    state.reviewLang = lang;
  } else if (!languages.includes(state.reviewLang)) {
    const withDue = languages.find((code) => dueCards(state.vocab.filter((item) => item.lang === code), code).length);
    state.reviewLang = withDue || languages[0] || '';
  }

  document.title = `${t('review.title')} — ${t('brand')}`;
  renderReview();
}

function reviewLanguageTabsHtml() {
  const languages = reviewLanguages();
  if (!languages.length) return '';
  return `
    <div class="review-langs" role="tablist" aria-label="${escapeHtml(t('review.langsAria'))}">
      ${languages.map((lang) => {
        const items = state.vocab.filter((item) => item.lang === lang);
        const due = dueCards(items, lang).length;
        return `
          <button class="review-lang ${state.reviewLang === lang ? 'is-active' : ''}"
            data-action="review-lang" data-lang="${lang}" role="tab"
            aria-selected="${state.reviewLang === lang}">
            <span class="lang-badge">${languageShort(lang)}</span>
            <span>${languageName(lang)}</span>
            ${due ? `<span class="count">${due}</span>` : ''}
          </button>
        `;
      }).join('')}
    </div>
  `;
}

function reviewStatsHtml(items) {
  const counts = statusCounts(items);
  return `
    <div class="review-stats">
      <div class="review-stat review-stat--new">
        <span class="review-stat__value">${counts.new}</span>
        <span class="review-stat__label">${escapeHtml(t('vocab.chip.new'))}</span>
      </div>
      <div class="review-stat review-stat--learning">
        <span class="review-stat__value">${counts.learning}</span>
        <span class="review-stat__label">${escapeHtml(t('vocab.chip.learning'))}</span>
      </div>
      <div class="review-stat review-stat--review">
        <span class="review-stat__value">${counts.review}</span>
        <span class="review-stat__label">${escapeHtml(t('vocab.chip.review'))}</span>
      </div>
      <div class="review-stat review-stat--due">
        <span class="review-stat__value">${counts.due}</span>
        <span class="review-stat__label">${escapeHtml(t('review.stat.due'))}</span>
      </div>
    </div>
  `;
}

function renderReview() {
  runCleanups();
  state.view = 'review';
  document.body.className = 'view-review';
  const languages = reviewLanguages();
  const items = reviewItems();
  const counts = statusCounts(items);
  const due = counts.due;

  app.innerHTML = `
    ${topbarHtml('review')}

    <main class="review-view">
      <div class="vocab-head">
        <div>
          <button class="back-link" data-action="home">${icons.arrowLeft} ${escapeHtml(t('actions.library'))}</button>
          <h1>${escapeHtml(t('review.fullTitle'))}</h1>
          <p class="subtitle">
            ${state.vocab.length
              ? escapeHtml(t('review.subtitle', {
                  lang: state.reviewLang ? languageName(state.reviewLang) : t('filters.all'),
                  due: tn('review.cardsDue', due)
                }))
              : escapeHtml(t('review.subtitleEmpty'))}
          </p>
        </div>
        ${state.reviewSession ? '' : `
          <div class="vocab-actions">
            <button class="btn ghost" data-action="open-vocab">${icons.book}<span class="btn-label">${escapeHtml(t('nav.vocab'))}</span></button>
          </div>`}
      </div>

      ${state.vocab.length ? reviewLanguageTabsHtml() : ''}

      ${!state.vocab.length ? reviewEmpty()
        : state.reviewSession ? reviewSessionHtml()
          : `
            ${reviewStatsHtml(items)}
            <section class="review-start">
              <div>
                <h2>${escapeHtml(due ? tn('review.start.waiting', due) : t('review.start.allDone'))}</h2>
                <p>${escapeHtml(t('review.start.body'))}</p>
              </div>
              ${items.length ? `
                <button class="btn primary" data-action="review-start">
                  ${icons.cards}<span>${escapeHtml(due ? t('review.start.begin') : t('review.start.anyway'))}</span>
                </button>` : ''}
            </section>
            ${items.length ? reviewBrowseHtml(items) : reviewEmpty()}
          `}

      ${siteFooterHtml()}
    </main>
  `;

  bindReview();
  maybeAutoPlayReviewCard();
}

function maybeAutoPlayReviewCard() {
  const session = state.reviewSession;
  if (!session) return;
  const card = state.vocab.find((item) => item.id === session.queue[session.index]);
  if (!card) return;

  const key = `${session.index}:${card.id}`;
  if (key === lastSpokenCardKey) return;
  lastSpokenCardKey = key;

  const parts = [];
  if (state.settings.autoPlayCards) {
    parts.push({ text: card.display || card.word, lang: card.lang });
  }
  if (state.settings.autoPlayCardSentence && card.context) {
    parts.push({ text: card.context, lang: card.lang });
  }
  if (parts.length) speakSequence(parts);
}

function reviewEmpty() {
  return `
    <section class="empty empty--compact">
      <div class="empty-icon">${icons.cards}</div>
      <h2>${escapeHtml(t('review.empty.title'))}</h2>
      <p>${escapeHtml(t('review.empty.body'))}</p>
      <div class="empty-actions">
        <button class="btn primary" data-action="home">${icons.bookReader} ${escapeHtml(t('actions.library'))}</button>
      </div>
    </section>
  `;
}

function reviewBrowseHtml(items) {
  const groups = [
    ['new', t('vocab.chip.new')],
    ['learning', t('vocab.chip.learning')],
    ['review', t('vocab.chip.review')]
  ];
  return `
    <div class="review-groups">
      ${groups.map(([status, label]) => {
        const group = items
          .filter((item) => statusOf(item) === status)
          .sort((a, b) => ensureSrs(a).due - ensureSrs(b).due);
        return `
          <section class="review-group">
            <header>
              <h3>${label}</h3>
              <span class="count">${group.length}</span>
            </header>
            ${group.length ? `
              <ul>
                ${group.slice(0, 24).map((item) => `
                  <li>
                    <span class="rg-word">${escapeHtml(item.display || item.word)}</span>
                    <span class="rg-translation">${escapeHtml(item.translation)}</span>
                    <span class="rg-due">${escapeHtml(dueLabel(item))}</span>
                  </li>
                `).join('')}
              </ul>` : `<p class="rg-empty">${escapeHtml(t('review.group.empty'))}</p>`}
          </section>
        `;
      }).join('')}
    </div>
  `;
}

function reviewSessionHtml() {
  const session = state.reviewSession;
  const card = session ? state.vocab.find((item) => item.id === session.queue[session.index]) : null;
  if (!session || !card) return reviewDoneHtml();
  const alternatives = (card.alternatives || []).flatMap((group) => group.terms || []).slice(0, 6);
  const intervals = nextIntervals(card);

  return `
    <section class="review-card-wrap">
      <div class="review-card-top">
        <span class="review-counter">${escapeHtml(t('review.counter', { i: session.index + 1, total: session.queue.length }))}</span>
        <button class="btn ghost btn--sm" data-action="review-end">${escapeHtml(t('review.end'))}</button>
      </div>

      <article class="review-card">
        <div class="review-card__head">
          <span class="lang-badge">${languageShort(card.lang)}</span>
          <span class="srs-badge srs-${statusOf(card)}">${statusLabel(card)}</span>
          <button class="icon-btn icon-btn--sm" data-action="speak"
            data-text="${escapeHtml(card.display || card.word)}" data-lang="${escapeHtml(card.lang)}"
            aria-label="${escapeHtml(t('review.listen'))}" title="${escapeHtml(t('side.listenShort'))}">
            ${icons.speaker}
          </button>
        </div>

        <h2 class="review-word">${escapeHtml(card.display || card.word)}</h2>
        ${card.context ? `
          <div class="review-context">
            <blockquote class="context-quote">“${highlightWord(card.context, card.display || card.word)}”</blockquote>
            <button class="icon-btn icon-btn--sm review-context__speak" data-action="speak-card-sentence"
              data-text="${escapeHtml(card.context)}" data-lang="${escapeHtml(card.lang)}"
              aria-label="${escapeHtml(t('review.listenSentence'))}" title="${escapeHtml(t('side.sentence.listen'))}">
              ${icons.speaker}
            </button>
          </div>` : ''}

        ${!session.revealed ? `
          <button class="btn primary btn--block review-reveal" data-action="review-reveal">
            ${escapeHtml(t('review.reveal'))}
          </button>
          <p class="caption review-hint">${escapeHtml(t('review.hint'))}</p>
        ` : `
          <div class="review-answer">
            <span class="eyebrow">${escapeHtml(t('side.translation'))}</span>
            <p class="review-translation">${escapeHtml(card.translation)}</p>
            ${alternatives.length ? `<p class="review-alts">${alternatives.map(escapeHtml).join(' · ')}</p>` : ''}
            ${card.sentenceTranslation ? `<p class="review-sentence">${escapeHtml(card.sentenceTranslation)}</p>` : ''}
          </div>

          <div class="review-grades">
            ${reviewGradeButton('again', t('review.grade.again'), intervals.again)}
            ${reviewGradeButton('hard', t('review.grade.hard'), intervals.hard)}
            ${reviewGradeButton('good', t('review.grade.good'), intervals.good)}
            ${reviewGradeButton('easy', t('review.grade.easy'), intervals.easy)}
          </div>
          <p class="caption review-hint">${escapeHtml(t('review.shortcuts'))}</p>
        `}
      </article>
    </section>
  `;
}

function reviewGradeButton(rating, label, interval) {
  return `
    <button class="grade-btn grade-btn--${rating}" data-action="review-grade" data-rating="${rating}">
      <span>${label}</span>
      <small>${escapeHtml(interval)}</small>
    </button>
  `;
}

function reviewDoneHtml() {
  const session = state.reviewSession;
  return `
    <section class="review-done">
      <div class="review-done__icon">${icons.cards}</div>
      <h2>${escapeHtml(t('review.done.title'))}</h2>
      <p>${escapeHtml(tn('review.cardsDone', session?.graded || 0))}. ${escapeHtml(t('review.done.body'))}</p>
      <div class="review-done__actions">
        <button class="btn primary" data-action="review-restart">${escapeHtml(t('review.done.again'))}</button>
        <button class="btn ghost" data-action="home">${escapeHtml(t('actions.library'))}</button>
      </div>
    </section>
  `;
}

function startReview() {
  const items = reviewItems();
  if (!items.length) return;
  let queue = dueCards(items, state.reviewLang);
  if (!queue.length) {
    const order = { learning: 0, new: 1, review: 2 };
    queue = [...items].sort((a, b) =>
      (order[statusOf(a)] - order[statusOf(b)]) || (ensureSrs(a).due - ensureSrs(b).due)
    );
  }
  state.reviewSession = {
    lang: state.reviewLang,
    queue: queue.map((item) => item.id),
    index: 0,
    revealed: false,
    graded: 0
  };
  lastSpokenCardKey = '';
  renderReview();
}

async function gradeReview(rating) {
  const session = state.reviewSession;
  if (!session) return;
  const id = session.queue[session.index];
  const card = state.vocab.find((item) => item.id === id);
  if (!card) {
    session.index += 1;
    renderReview();
    return;
  }

  const updated = gradeCard(card, rating);
  await put('vocab', updated);
  state.vocab = state.vocab.map((item) => (item.id === updated.id ? updated : item));
  session.graded += 1;
  if (rating === 'again') session.queue.push(updated.id);
  session.index += 1;
  session.revealed = false;
  renderReview();
}

function bindReview() {
  app.addEventListener('click', onReviewClick);
  document.addEventListener('keydown', onReviewKey);
  addCleanup(() => {
    app.removeEventListener('click', onReviewClick);
    document.removeEventListener('keydown', onReviewKey);
  });
}

async function onReviewClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  if (await handleCommonAction(event, target)) return;

  const action = target.dataset.action;
  if (action === 'review-lang') {
    state.reviewLang = target.dataset.lang || '';
    state.reviewSession = null;
    renderReview();
  } else if (action === 'review-start' || action === 'review-restart') {
    startReview();
  } else if (action === 'review-reveal') {
    if (!state.reviewSession) return;
    state.reviewSession.revealed = true;
    renderReview();
  } else if (action === 'review-grade') {
    await gradeReview(target.dataset.rating);
  } else if (action === 'review-end') {
    state.reviewSession = null;
    lastSpokenCardKey = '';
    renderReview();
  } else if (action === 'speak-card-sentence') {
    const cardId = state.reviewSession?.queue?.[state.reviewSession.index];
    const card = state.vocab.find((item) => item.id === cardId);
    const sentence = target.dataset.text || card?.context || '';
    const lang = target.dataset.lang || card?.lang || state.reviewLang || 'en';
    if (sentence) speak(sentence, lang);
  } else if (action === 'speak') {
    const cardId = state.reviewSession?.queue?.[state.reviewSession.index];
    const card = state.vocab.find((item) => item.id === cardId);
    const text = target.dataset.text || card?.display || card?.word || '';
    const lang = target.dataset.lang || card?.lang || state.reviewLang || 'en';
    if (text) speak(text, lang);
  }
}

function onReviewKey(event) {
  if (event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (state.view !== 'review' || !state.reviewSession) return;
  if (event.key === ' ' && !state.reviewSession.revealed) {
    event.preventDefault();
    state.reviewSession.revealed = true;
    renderReview();
    return;
  }
  if (!state.reviewSession.revealed) return;
  const map = { '1': 'again', '2': 'hard', '3': 'good', '4': 'easy' };
  const rating = map[event.key];
  if (rating) {
    event.preventDefault();
    gradeReview(rating);
  }
}

/* Aparência --------------------------------------------------------- */

function toggleRowHtml(name, title, description, checked) {
  return `
    <label class="toggle-row">
      <span class="toggle-copy">
        <span class="toggle-title">${escapeHtml(title)}</span>
        <span class="toggle-desc">${escapeHtml(description)}</span>
      </span>
      <input type="checkbox" data-toggle="${escapeHtml(name)}" ${checked ? 'checked' : ''}>
      <span class="toggle" aria-hidden="true"></span>
    </label>
  `;
}

function openSettingsDialog() {
  closePopover();
  const settings = getSettings();

  const localeButtons = INTERFACE_LOCALE_OPTIONS.map((code) =>
    segButton('locale', code, t(`settings.locale.${code}`), settings.locale === code)
  ).join('');

  const statCard = (title, totals) => {
    const n = (value) => Number(value || 0).toLocaleString(localeTag());
    return `
      <div class="stat-card">
        <h4>${escapeHtml(title)}</h4>
        <div class="stat-grid">
          <div><strong>${n(totals.words)}</strong><span>${escapeHtml(t('settings.stats.words'))}</span></div>
          <div><strong>${n(totals.minutes)}</strong><span>${escapeHtml(t('settings.stats.minutes'))}</span></div>
          <div><strong>${n(totals.saved)}</strong><span>${escapeHtml(t('settings.stats.saved'))}</span></div>
          <div><strong>${n(totals.days)}</strong><span>${escapeHtml(t('settings.stats.days'))}</span></div>
        </div>
      </div>`;
  };

  const resetSelect = (kind) => `
    <select class="input input--compact" data-reset-select="${kind}"
      aria-label="${escapeHtml(t('settings.reset.allLanguages'))}">
      <option value="all">${escapeHtml(t('settings.reset.allLanguages'))}</option>
      ${SUPPORTED_LANGUAGES.map((code) => `<option value="${code}">${escapeHtml(languageLabel(code))}</option>`).join('')}
    </select>`;

  const { overlay, close } = modalShell(`
    <div class="settings-dialog">
      <div class="settings-dialog__head">
        <div>
          <h2 class="modal-title">${escapeHtml(t('settings.title'))}</h2>
          <p class="modal-text">${escapeHtml(t('settings.subtitle'))}</p>
        </div>
        <button class="icon-btn" data-close-settings aria-label="${escapeHtml(t('settings.close'))}" title="${escapeHtml(t('actions.close'))}">
          ${icons.close}
        </button>
      </div>

      <section class="settings-section">
        <h3 class="settings-section__title">${escapeHtml(t('settings.language'))}</h3>
        <div class="settings-field">
          <span class="settings-label">${escapeHtml(t('settings.language'))}</span>
          <div class="seg" data-setting="locale">${localeButtons}</div>
          <p class="settings-hint">${escapeHtml(t('settings.languageHint'))}</p>
        </div>
      </section>

      <section class="settings-section">
        <h3 class="settings-section__title">${escapeHtml(t('settings.stats'))}</h3>
        <div class="stats-cards">
          ${statCard(t('settings.stats.week'), aggregateStats('week'))}
          ${statCard(t('settings.stats.month'), aggregateStats('month'))}
        </div>
      </section>

      <section class="settings-section">
        <h3 class="settings-section__title">${escapeHtml(t('settings.appearance'))}</h3>

        <div class="settings-field">
          <span class="settings-label">${escapeHtml(t('settings.theme'))}</span>
          <div class="seg" data-setting="theme">
            ${segButton('theme', 'light', t('settings.theme.light'), settings.theme === 'light')}
            ${segButton('theme', 'dark', t('settings.theme.dark'), settings.theme === 'dark')}
            ${segButton('theme', 'system', t('settings.theme.system'), settings.theme === 'system')}
          </div>
        </div>

        <div class="settings-field">
          <span class="settings-label">${escapeHtml(t('settings.font'))}</span>
          <div class="seg" data-setting="readerFont">
            ${segButton('readerFont', 'serif', t('settings.font.serif'), settings.readerFont === 'serif')}
            ${segButton('readerFont', 'sans', t('settings.font.sans'), settings.readerFont === 'sans')}
          </div>
        </div>

        <div class="settings-two">
          <div class="settings-field">
            <span class="settings-label">${escapeHtml(t('settings.size'))}</span>
            <div class="stepper">
              <button data-size="-1" aria-label="${escapeHtml(t('settings.size.decrease'))}">A−</button>
              <span id="size-value">${settings.readerSize}</span>
              <button data-size="1" aria-label="${escapeHtml(t('settings.size.increase'))}">A+</button>
            </div>
          </div>
          <div class="settings-field">
            <span class="settings-label">${escapeHtml(t('settings.leading'))}</span>
            <div class="seg" data-setting="readerLeading">
              ${segButton('readerLeading', '1.55', t('settings.leading.low'), settings.readerLeading < 1.65)}
              ${segButton('readerLeading', '1.75', t('settings.leading.medium'), settings.readerLeading >= 1.65 && settings.readerLeading < 1.85)}
              ${segButton('readerLeading', '1.95', t('settings.leading.high'), settings.readerLeading >= 1.85)}
            </div>
          </div>
        </div>

        <div class="settings-field">
          <span class="settings-label">${escapeHtml(t('settings.width'))}</span>
          <div class="seg" data-setting="readerWidth">
            ${segButton('readerWidth', '600', t('settings.width.narrow'), settings.readerWidth <= 620)}
            ${segButton('readerWidth', '680', t('settings.width.medium'), settings.readerWidth > 620 && settings.readerWidth < 740)}
            ${segButton('readerWidth', '780', t('settings.width.wide'), settings.readerWidth >= 740)}
          </div>
        </div>

        <div class="settings-field">
          <span class="settings-label">${escapeHtml(t('settings.sidebarMode'))}</span>
          <div class="seg" data-setting="sidebarMode">
            ${segButton('sidebarMode', 'fixed', t('settings.sidebar.fixed'), settings.sidebarMode === 'fixed')}
            ${segButton('sidebarMode', 'floating', t('settings.sidebar.floating'), settings.sidebarMode !== 'fixed')}
          </div>
          <p class="settings-hint">${escapeHtml(t('settings.sidebarHint'))}</p>
        </div>
      </section>

      <section class="settings-section">
        <h3 class="settings-section__title">${escapeHtml(t('settings.audio'))}</h3>
        ${toggleRowHtml(
          'autoPlayWords',
          t('settings.audio.words'),
          t('settings.audio.wordsHint'),
          settings.autoPlayWords
        )}
        ${toggleRowHtml(
          'autoPlayCards',
          t('settings.audio.cards'),
          t('settings.audio.cardsHint'),
          settings.autoPlayCards
        )}
        ${toggleRowHtml(
          'autoPlayCardSentence',
          t('settings.audio.sentence'),
          t('settings.audio.sentenceHint'),
          settings.autoPlayCardSentence
        )}
      </section>

      <section class="settings-section">
        <h3 class="settings-section__title">${escapeHtml(t('settings.goals'))}</h3>
        <p class="settings-hint">${escapeHtml(t('settings.goalsHint'))}</p>

        <div class="goal-settings">
          ${Object.keys(LANGUAGES).map((code) => `
            <div class="goal-setting">
              <div class="goal-setting__lang">
                <span class="lang-badge">${languageShort(code)}</span>
                <span class="goal-setting__name">${escapeHtml(languageLabel(code))}</span>
              </div>
              <div class="goal-setting__fields">
                ${GOAL_ORDER.map((type) => {
                  const label = goalSettingLabel(type);
                  const value = Number(settings.goals?.[code]?.[type]) || 0;
                  const aria = t('goals.aria', { label: goalUnitLabel(type), lang: languageLabel(code) });
                  return `
                    <label class="goal-field" title="${escapeHtml(aria)}">
                      <span class="goal-field__label">${escapeHtml(label)}</span>
                      <span class="goal-field__input">
                        <input class="input input--compact goal-input" type="number" min="0"
                          max="${GOAL_LIMITS[type]}" step="1" inputmode="numeric"
                          data-goal="${code}" data-goal-type="${type}" value="${value}"
                          aria-label="${escapeHtml(aria)}">
                        <span class="goal-field__unit">${escapeHtml(t('settings.goalPerDay'))}</span>
                      </span>
                    </label>
                  `;
                }).join('')}
              </div>
            </div>
          `).join('')}
        </div>
        <p class="settings-hint">${escapeHtml(t('settings.goalsZeroHint'))}</p>

        <div class="settings-field">
          <span class="settings-label">${escapeHtml(t('settings.streakDays'))}</span>
          <div class="weekday-chips" role="group" aria-label="${escapeHtml(t('settings.streakDaysAria'))}">
            ${weekdayLabels().map(([value, label]) => {
              const active = activeStreakWeekdays(settings.streakDays).has(value);
              return `
                <button type="button" class="weekday-chip ${active ? 'is-active' : ''}"
                  data-weekday="${value}" aria-pressed="${active}">${label}</button>`;
            }).join('')}
          </div>
          <p class="settings-hint">${escapeHtml(t('settings.streakDaysHint'))}</p>
        </div>
      </section>

      <section class="settings-section settings-section--danger">
        <h3 class="settings-section__title">${escapeHtml(t('settings.data'))}</h3>
        <p class="settings-hint">${escapeHtml(t('settings.dataHint'))}</p>
        <div class="settings-danger-actions">
          <div class="settings-reset-row">
            <span class="settings-label">${escapeHtml(t('settings.reset.vocab'))}</span>
            ${resetSelect('vocab')}
            <button class="btn ghost" data-reset="vocab">${icons.trash}<span>${escapeHtml(t('settings.reset.vocab'))}</span></button>
          </div>
          <div class="settings-reset-row">
            <span class="settings-label">${escapeHtml(t('settings.reset.books'))}</span>
            ${resetSelect('books')}
            <button class="btn ghost" data-reset="books">${icons.trash}<span>${escapeHtml(t('settings.reset.books'))}</span></button>
          </div>
          <div class="settings-reset-row settings-reset-row--all">
            <span class="settings-label">${escapeHtml(t('settings.reset.all'))}</span>
            <button class="btn danger" data-reset="all">${icons.trash}<span>${escapeHtml(t('settings.reset.all'))}</span></button>
          </div>
        </div>
      </section>

      <div class="modal-actions">
        <button class="btn ghost" data-close-settings>${escapeHtml(t('actions.close'))}</button>
      </div>
    </div>
  `, { className: 'modal-overlay--settings' });

  const refreshSeg = (setting, value) => {
    overlay.querySelectorAll(`[data-setting="${setting}"] [data-value]`).forEach((button) => {
      const active = button.dataset.value === value;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  };

  overlay.addEventListener('click', async (event) => {
    if (event.target.closest('[data-close-settings]')) {
      close(null);
      return;
    }

    const weekdayButton = event.target.closest('[data-weekday]');
    if (weekdayButton) {
      const value = Number(weekdayButton.dataset.weekday);
      const days = new Set(activeStreakWeekdays());
      if (days.has(value)) {
        if (days.size === 1) {
          toast(t('settings.streakMin'));
          return;
        }
        days.delete(value);
      } else {
        days.add(value);
      }
      const ordered = Array.from({ length: 7 }, (_, day) => day).filter((day) => days.has(day));
      state.settings = saveSettings({ streakDays: ordered });
      weekdayButton.classList.toggle('is-active', days.has(value));
      weekdayButton.setAttribute('aria-pressed', String(days.has(value)));
      refreshGoalUI();
      return;
    }

    const seg = event.target.closest('[data-value]');
    if (seg) {
      const setting = seg.closest('[data-setting]')?.dataset.setting;
      if (!setting) return;
      const value = seg.dataset.value;
      if (setting === 'locale') {
        if (getSettings().locale === value) return;
        state.settings = saveSettings({ locale: value });
        close(null);
        await rerenderCurrentView();
        toast(t('settings.localeChanged'));
        setTimeout(() => openSettingsDialog(), 200);
        return;
      }
      const patch = {};
      if (setting === 'readerLeading' || setting === 'readerWidth') patch[setting] = Number(value);
      else patch[setting] = value;
      state.settings = saveSettings(patch);
      refreshThemeControls();
      refreshSeg(setting, value);
      if (setting === 'sidebarMode') refreshSidebarLayout();
      return;
    }

    const resetButton = event.target.closest('[data-reset]');
    if (resetButton) {
      const kind = resetButton.dataset.reset;
      const lang = resetButton.closest('.settings-reset-row')
        ?.querySelector('[data-reset-select]')?.value || 'all';
      const changed = await resetData(kind, kind === 'all' ? 'all' : lang);
      if (changed) {
        close(null);
        if (kind !== 'all') setTimeout(() => openSettingsDialog(), 220);
      }
      return;
    }

    const stepButton = event.target.closest('[data-size]');
    if (stepButton) {
      const direction = Number(stepButton.dataset.size);
      const next = clamp((getSettings().readerSize || 19) + direction, 16, 25);
      state.settings = saveSettings({ readerSize: next });
      const label = overlay.querySelector('#size-value');
      if (label) label.textContent = String(next);
    }
  });

  overlay.addEventListener('change', (event) => {
    const goalInput = event.target.closest('[data-goal]');
    if (goalInput) {
      const lang = goalInput.dataset.goal;
      const type = goalInput.dataset.goalType || 'saved';
      const max = GOAL_LIMITS[type] || 9999;
      const value = clamp(Math.round(Number(goalInput.value) || 0), 0, max);
      goalInput.value = String(value);

      const goals = JSON.parse(JSON.stringify(getSettings().goals || {}));
      const entry = { ...(goals[lang] || {}) };
      if (value > 0) entry[type] = value;
      else delete entry[type];
      if (Object.keys(entry).length) goals[lang] = entry;
      else delete goals[lang];

      state.settings = saveSettings({ goals });
      refreshGoalUI();
      return;
    }

    const input = event.target.closest('[data-toggle]');
    if (!input) return;
    state.settings = saveSettings({ [input.dataset.toggle]: input.checked });
    toast(input.checked ? t('settings.audio.on') : t('settings.audio.off'));
  });

  requestAnimationFrame(() => overlay.querySelector('[data-close-settings]')?.focus());
}

function segButton(setting, value, label, active) {
  return `<button data-value="${value}" class="${active ? 'is-active' : ''}" aria-pressed="${active}">${label}</button>`;
}

async function resetData(kind, lang = 'all') {
  const scope = lang && lang !== 'all' ? lang : 'all';
  const scopeLabel = scope === 'all' ? t('settings.reset.allLanguages') : languageLabel(scope);
  const configs = {
    vocab: {
      title: t('settings.reset.title.vocab', { lang: scopeLabel }),
      message: t('settings.reset.message.vocab', { lang: scopeLabel }),
      confirmLabel: t('settings.reset.vocab')
    },
    books: {
      title: t('settings.reset.title.books', { lang: scopeLabel }),
      message: t('settings.reset.message.books', { lang: scopeLabel }),
      confirmLabel: t('settings.reset.books')
    },
    all: {
      title: t('settings.reset.title.all'),
      message: t('settings.reset.message.all'),
      confirmLabel: t('settings.reset.all')
    }
  };
  const config = configs[kind];
  if (!config) return false;

  const confirmed = await confirmDialog({
    ...config,
    cancelLabel: t('actions.cancel'),
    danger: kind !== 'vocab'
  });
  if (!confirmed) return false;

  if (kind === 'vocab') {
    if (scope === 'all') {
      await Promise.all([clear('vocab'), clear('sentences')]);
      clearStats();
    } else {
      await Promise.all([
        removeWhere('vocab', 'lang', scope),
        removeWhere('sentences', 'lang', scope)
      ]);
      clearStatsForLanguage(scope);
    }
  } else if (kind === 'books') {
    if (scope === 'all') {
      await Promise.all([
        clear('books'),
        clear('contents'),
        clear('progress'),
        clear('highlights'),
        clear('sentences')
      ]);
      localStorage.removeItem(PROGRESS_MIRROR_KEY);
      clearStats();
    } else {
      const books = (await getAll('books')).filter((book) => book.language === scope);
      const ids = books.map((book) => book.id);
      await Promise.all(ids.flatMap((id) => [
        deleteBookData(id),
        removeWhere('sentences', 'bookId', id)
      ]));
      for (const id of ids) clearProgressMirror(id);
      clearStatsForLanguage(scope);
    }
  } else {
    await Promise.all([
      clear('books'),
      clear('contents'),
      clear('progress'),
      clear('vocab'),
      clear('highlights'),
      clear('sentences'),
      clear('cache')
    ]);
    localStorage.removeItem(PROGRESS_MIRROR_KEY);
    clearStats();
  }

  await refreshData();
  if (state.view === 'reader' && !state.books.some((book) => book.id === state.book?.id)) {
    renderLibrary();
  } else {
    await rerenderCurrentView();
  }
  toast(t(`settings.reset.toast.${kind}`));
  return true;
}

/* ------------------------------------------------------------------ */
/* Inicialização                                                       */
/* ------------------------------------------------------------------ */

async function maybeSeedDemo(params) {
  if (!params.get('demo')) return false;
  try {
    const { seedDemo } = await import('./demo.js');
    await seedDemo();
    return true;
  } catch (error) {
    console.error('Demo:', error);
    return false;
  }
}

async function boot() {
  applySettings(state.settings);
  bindGoalMenu();
  watchSystemTheme(() => refreshThemeControls());

  const params = new URLSearchParams(window.location.search);
  const demo = await maybeSeedDemo(params);

  if (demo) {
    const theme = params.get('theme');
    if (theme === 'light' || theme === 'dark') {
      state.settings = saveSettings({ theme });
    }
  }

  await refreshData();
  renderLibrary();

  if (demo && params.get('view') === 'reader') {
    await openBook('demo-book');
    const word = params.get('word');
    if (word) {
      const target = [...document.querySelectorAll('.chapter-body .w')]
        .find((span) => span.dataset.w?.toLowerCase() === word.toLowerCase());
      if (target) selectWord(target);
    }
    if (params.get('panel') === 'saved') openSidebar('saved');
  } else if (demo && params.get('view') === 'highlights') {
    await openHighlights();
  } else if (demo && params.get('view') === 'review') {
    await openReview(params.get('lang') || '');
  }
}

boot().catch((error) => {
  console.error(error);
  app.innerHTML = `
    <div class="fatal">
      <h1>${escapeHtml(t('error.title'))}</h1>
      <p>${escapeHtml(error?.message || t('error.unexpected'))}</p>
      <button class="btn primary" onclick="location.reload()">${escapeHtml(t('error.reload'))}</button>
    </div>`;
});
