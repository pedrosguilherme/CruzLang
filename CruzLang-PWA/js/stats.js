/* Estatísticas diárias de leitura (palavras lidas e tempo de estudo).
   Ficam no localStorage porque são leves e precisam ser lidas rápido pela
   biblioteca e pelo leitor. */

const KEY = 'cruz.stats.v1';
const MAX_DAYS = 500;

export function statsDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function readStats() {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (stored && typeof stored === 'object' && stored.days && typeof stored.days === 'object') {
      return stored;
    }
  } catch {
    /* modo privado ou JSON inválido */
  }
  return { days: {} };
}

function writeStats(stats) {
  try {
    const keys = Object.keys(stats.days).sort();
    if (keys.length > MAX_DAYS) {
      for (const key of keys.slice(0, keys.length - MAX_DAYS)) delete stats.days[key];
    }
    localStorage.setItem(KEY, JSON.stringify(stats));
  } catch {
    /* modo privado: segue valendo durante a sessão */
  }
}

export function dayStats(stats, lang, date = new Date()) {
  const entry = stats?.days?.[statsDateKey(date)]?.[lang];
  const bonus = entry?.bonus || {};
  return {
    words: Math.max(0, Number(entry?.words) || 0),
    minutes: Math.max(0, Number(entry?.minutes) || 0),
    bonus: {
      saved: Math.max(0, Number(bonus.saved) || 0),
      read: Math.max(0, Number(bonus.read) || 0),
      minutes: Math.max(0, Number(bonus.minutes) || 0)
    }
  };
}

function bonusTotal(entry) {
  const bonus = entry?.bonus;
  if (!bonus) return 0;
  return (Number(bonus.saved) || 0) + (Number(bonus.read) || 0) + (Number(bonus.minutes) || 0);
}

/* Soma um valor artificial à meta do dia. Serve para marcar uma meta como
   cumprida manualmente sem inventar palavras ou tempo de leitura reais. */
export function addGoalBonus(lang, field, amount, date = new Date()) {
  if (!lang || !['saved', 'read', 'minutes'].includes(field)) return readStats();
  let value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) return readStats();
  value = field === 'minutes'
    ? Math.ceil(value * 1000) / 1000
    : Math.round(value);

  const stats = readStats();
  const key = statsDateKey(date);
  const day = stats.days[key] || (stats.days[key] = {});
  const entry = day[lang] || (day[lang] = { words: 0, minutes: 0 });
  const bonus = entry.bonus || (entry.bonus = {});
  bonus[field] = Math.round(((Number(bonus[field]) || 0) + value) * 1000) / 1000;
  writeStats(stats);
  return stats;
}

export function addStat(lang, field, amount, date = new Date()) {
  if (!lang || !field || !Number.isFinite(amount) || amount <= 0) return readStats();
  const stats = readStats();
  const key = statsDateKey(date);
  const day = stats.days[key] || (stats.days[key] = {});
  const entry = day[lang] || (day[lang] = { words: 0, minutes: 0 });
  entry[field] = Math.max(0, (Number(entry[field]) || 0) + amount);
  if (field === 'minutes') entry.minutes = Math.round(entry.minutes * 1000) / 1000;
  else entry.words = Math.round(entry.words);
  writeStats(stats);
  return stats;
}

/* Remove palavras dos dias mais recentes primeiro. Serve para desfazer um
   Check Point colocado acidentalmente à frente do último. */
export function subtractWords(lang, amount) {
  if (!lang || !Number.isFinite(amount) || amount <= 0) return 0;
  const stats = readStats();
  let remaining = Math.round(amount);
  const removed = remaining;
  const keys = Object.keys(stats.days).sort().reverse();

  for (const key of keys) {
    if (remaining <= 0) break;
    const entry = stats.days[key]?.[lang];
    if (!entry || !(Number(entry.words) > 0)) continue;
    const take = Math.min(Number(entry.words) || 0, remaining);
    entry.words = Math.max(0, (Number(entry.words) || 0) - take);
    remaining -= take;
    if (!entry.words && !entry.minutes && !bonusTotal(entry)) delete stats.days[key][lang];
  }

  writeStats(stats);
  return removed - remaining;
}

export function clearStats() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* modo privado */
  }
}

/* Apaga apenas os registros de um idioma, mantendo o histórico dos demais. */
export function clearStatsForLanguage(lang) {
  if (!lang) return;
  const stats = readStats();
  for (const key of Object.keys(stats.days)) {
    delete stats.days[key][lang];
    if (!Object.keys(stats.days[key]).length) delete stats.days[key];
  }
  writeStats(stats);
}

/* Agrega o uso em períodos: 'week' (últimos 7 dias, incluindo hoje) e
   'month' (do dia 1º do mês atual até hoje). `lang` vazio soma todos os
   idiomas. Retorna palavras lidas, minutos de estudo, palavras salvas
   (bônus de meta) e dias com atividade. */
export function aggregateStats(range = 'week', lang = '', now = new Date()) {
  const stats = readStats();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let start;
  if (range === 'month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
  } else {
    start = new Date(end.getTime() - 6 * 24 * 60 * 60 * 1000);
  }

  const totals = { words: 0, minutes: 0, saved: 0, days: 0 };
  const cursor = new Date(start);
  while (cursor <= end) {
    const key = statsDateKey(cursor);
    const day = stats.days[key];
    if (day) {
      let active = false;
      const entries = lang ? [[lang, day[lang]]] : Object.entries(day);
      for (const [, entry] of entries) {
        if (!entry) continue;
        const words = Math.max(0, Number(entry.words) || 0);
        const minutes = Math.max(0, Number(entry.minutes) || 0);
        const saved = Math.max(0, Number(entry?.bonus?.saved) || 0);
        if (words || minutes || saved) active = true;
        totals.words += words;
        totals.minutes += minutes;
        totals.saved += saved;
      }
      if (active) totals.days += 1;
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  totals.words = Math.round(totals.words);
  totals.minutes = Math.round(totals.minutes * 10) / 10;
  totals.saved = Math.round(totals.saved);
  return totals;
}
