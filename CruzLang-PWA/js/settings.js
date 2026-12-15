import { setLocale } from './i18n.js';

const KEY = 'glossa.settings.v1';

export const INTERFACE_LOCALE_OPTIONS = ['en', 'fr', 'es', 'pt'];

export const GOAL_TYPES = ['saved', 'read', 'minutes'];

export const GOAL_LIMITS = {
  saved: 9999,
  read: 99999,
  minutes: 999
};

export const defaultSettings = {
  locale: 'pt',            // en | fr | es | pt — idioma da interface e alvo das traduções
  theme: 'system',         // system | light | dark
  readerFont: 'serif',     // serif | sans
  readerSize: 19,          // px
  readerLeading: 1.75,
  readerWidth: 680,        // px
  autoPlayWords: true,     // fala a palavra ao selecioná-la
  autoPlayCards: true,     // fala o cartão ao aparecer na revisão
  autoPlayCardSentence: false, // fala também a frase de contexto do cartão
  sidebarMode: 'fixed',    // fixed | floating
  goals: {},               // metas diárias por idioma: { en: { saved: 5, read: 1000, minutes: 20 } }
  streakDays: [0, 1, 2, 3, 4, 5, 6] // dias (0 = domingo) que contam para a ofensiva
};

function normalizeGoals(raw) {
  const goals = {};
  if (!raw || typeof raw !== 'object') return goals;
  for (const [lang, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object') continue;
    const entry = {};
    for (const type of GOAL_TYPES) {
      const amount = Math.round(Number(value[type]) || 0);
      if (amount > 0) entry[type] = Math.min(amount, GOAL_LIMITS[type]);
    }
    if (Object.keys(entry).length) goals[lang] = entry;
  }
  return goals;
}

function migrateLegacyWordGoals(stored, goals) {
  if (!stored?.wordGoals || typeof stored.wordGoals !== 'object') return;
  for (const [lang, value] of Object.entries(stored.wordGoals)) {
    const amount = Math.round(Number(value) || 0);
    if (amount <= 0) continue;
    const entry = { ...(goals[lang] || {}) };
    if (!entry.saved) entry.saved = Math.min(amount, GOAL_LIMITS.saved);
    goals[lang] = entry;
  }
}

export function getSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) || '{}');
    const goals = normalizeGoals(stored.goals);
    migrateLegacyWordGoals(stored, goals);
    const { wordGoals, ...rest } = stored;
    return { ...defaultSettings, ...rest, goals };
  } catch {
    return { ...defaultSettings, goals: {} };
  }
}

export function resolvedTheme(settings = getSettings()) {
  if (settings.theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return settings.theme === 'dark' ? 'dark' : 'light';
}

export function applySettings(settings = getSettings()) {
  const root = document.documentElement;
  setLocale(settings.locale);
  const theme = resolvedTheme(settings);
  root.dataset.theme = theme;
  root.style.setProperty('--reader-size', `${settings.readerSize}px`);
  root.style.setProperty('--reader-leading', String(settings.readerLeading));
  root.style.setProperty('--reading-width', `${settings.readerWidth}px`);
  root.style.setProperty(
    '--reading-font',
    settings.readerFont === 'sans'
      ? 'var(--ui)'
      : '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, Cambria, serif'
  );
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#141513' : '#f7f5f1');
}

export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  if (patch?.goals) next.goals = normalizeGoals(patch.goals);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* modo privado pode bloquear o localStorage — o app segue funcionando na sessão */
  }
  applySettings(next);
  return next;
}

export function watchSystemTheme(callback) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = () => {
    if (getSettings().theme === 'system') {
      applySettings();
      callback?.();
    }
  };
  if (mq.addEventListener) mq.addEventListener('change', handler);
  else mq.addListener(handler);
}
