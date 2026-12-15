/* Repetição espaçada no estilo Anki.
   Estados simplificados: nova → aprendendo → aprendida (revisão).
   O agendamento acontece no próprio registro de vocabulário (campo `srs`). */

import { t, tn } from './i18n.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export const LEARNING_STEPS = [1, 10]; // minutos
const GRADUATING_INTERVAL = 1; // dias
const EASY_INTERVAL = 4; // dias
const STARTING_EASE = 2.5;
const MIN_EASE = 1.3;

export const SRS_STATUS = {
  new: { singular: 'Nova', plural: 'Novas' },
  learning: { singular: 'Aprendendo', plural: 'Aprendendo' },
  review: { singular: 'Aprendida', plural: 'Aprendidas' }
};

export function defaultSrs(createdAt = Date.now()) {
  return {
    state: 'new',
    due: createdAt,
    interval: 0,
    ease: STARTING_EASE,
    reps: 0,
    lapses: 0,
    step: 0,
    lastReview: 0,
    relearning: false
  };
}

export function ensureSrs(entry) {
  if (!entry) return defaultSrs();
  if (!entry.srs || typeof entry.srs !== 'object') {
    return defaultSrs(entry.createdAt || Date.now());
  }
  const srs = entry.srs;
  return {
    ...defaultSrs(entry.createdAt || Date.now()),
    ...srs,
    due: Number(srs.due) || entry.createdAt || Date.now(),
    interval: Number(srs.interval) || 0,
    ease: Number(srs.ease) || STARTING_EASE,
    reps: Number(srs.reps) || 0,
    lapses: Number(srs.lapses) || 0,
    step: Number(srs.step) || 0
  };
}

export function withSrs(entry) {
  return { ...entry, srs: ensureSrs(entry) };
}

export function statusOf(entry) {
  const state = ensureSrs(entry).state;
  if (state === 'review') return 'review';
  if (state === 'learning') return 'learning';
  return 'new';
}

export function statusLabel(entry, plural = false) {
  const status = statusOf(entry);
  return tn(`srs.${status}`, plural ? 2 : 1);
}

export function isDue(entry, now = Date.now()) {
  return ensureSrs(entry).due <= now;
}

export function isLearned(entry) {
  return statusOf(entry) === 'review';
}

function graduate(srs, days, now) {
  const interval = Math.max(1, Math.round(days * 10) / 10);
  srs.state = 'review';
  srs.step = 0;
  srs.interval = interval;
  srs.due = now + interval * DAY_MS;
  srs.relearning = false;
  return srs;
}

/**
 * Aplica uma nota ("again" | "hard" | "good" | "easy") e devolve uma nova
 * cópia do registro com o campo `srs` atualizado.
 */
export function gradeCard(entry, rating, now = Date.now()) {
  const srs = { ...ensureSrs(entry) };
  const grade = ['again', 'hard', 'good', 'easy'].includes(rating) ? rating : 'good';
  const status = statusOf(entry);

  srs.reps += 1;
  srs.lastReview = now;

  if (status === 'review') {
    if (grade === 'again') {
      srs.state = 'learning';
      srs.step = 0;
      srs.relearning = true;
      srs.lapses += 1;
      srs.interval = Math.max(1, Math.round(srs.interval * 0.5 * 10) / 10);
      srs.ease = Math.max(MIN_EASE, srs.ease - 0.2);
      srs.due = now + 10 * MINUTE_MS;
    } else if (grade === 'hard') {
      srs.interval = Math.max(srs.interval + 1, Math.round(srs.interval * 1.2 * 10) / 10);
      srs.ease = Math.max(MIN_EASE, srs.ease - 0.15);
      srs.due = now + srs.interval * DAY_MS;
    } else if (grade === 'easy') {
      srs.interval = Math.max(srs.interval + 1, Math.round(srs.interval * srs.ease * 1.3 * 10) / 10);
      srs.ease = Math.min(4, srs.ease + 0.15);
      srs.due = now + srs.interval * DAY_MS;
    } else {
      srs.interval = Math.max(srs.interval + 1, Math.round(srs.interval * srs.ease * 10) / 10);
      srs.due = now + srs.interval * DAY_MS;
    }
    return { ...entry, srs };
  }

  // Cartões novos ou em aprendizado.
  if (grade === 'again') {
    srs.state = 'learning';
    srs.step = 0;
    srs.relearning = false;
    srs.due = now + LEARNING_STEPS[0] * MINUTE_MS;
  } else if (grade === 'hard') {
    srs.state = 'learning';
    srs.relearning = false;
    const minutes = srs.step === 0 ? 6 : 15;
    srs.due = now + minutes * MINUTE_MS;
  } else if (grade === 'easy') {
    graduate(srs, srs.relearning ? Math.max(EASY_INTERVAL, srs.interval || 0) : EASY_INTERVAL, now);
    srs.ease = Math.min(4, srs.ease + 0.15);
  } else if (srs.step < LEARNING_STEPS.length - 1) {
    srs.state = 'learning';
    srs.step += 1;
    srs.relearning = false;
    srs.due = now + LEARNING_STEPS[srs.step] * MINUTE_MS;
  } else {
    graduate(srs, srs.relearning ? Math.max(1, srs.interval || 1) : GRADUATING_INTERVAL, now);
  }

  return { ...entry, srs };
}

export function formatInterval(ms) {
  const value = Math.max(0, Number(ms) || 0);
  if (value < 55 * 1000) return t('time.now');
  if (value < 60 * 60 * 1000) return t('time.minutes', { n: Math.max(1, Math.round(value / MINUTE_MS)) });
  if (value < DAY_MS) {
    const hours = Math.round(value / (60 * 60 * 1000));
    return t('time.hours', { n: hours });
  }
  const days = value / DAY_MS;
  if (days < 30) return t('time.days', { n: Math.round(days) });
  if (days < 365) {
    const months = Math.round(days / 30);
    return tn('time.months', months);
  }
  const years = Math.round(days / 365);
  return tn('time.years', years);
}

export function intervalLabel(entry, rating, now = Date.now()) {
  const next = gradeCard(entry, rating, now);
  return formatInterval(next.srs.due - now);
}

export function nextIntervals(entry, now = Date.now()) {
  return {
    again: intervalLabel(entry, 'again', now),
    hard: intervalLabel(entry, 'hard', now),
    good: intervalLabel(entry, 'good', now),
    easy: intervalLabel(entry, 'easy', now)
  };
}

export function dueLabel(entry, now = Date.now()) {
  const srs = ensureSrs(entry);
  if (srs.due <= now) {
    if (statusOf(entry) === 'new') return t('due.available');
    const late = now - srs.due;
    return late < MINUTE_MS ? t('time.now') : t('due.late', { interval: formatInterval(late) });
  }
  return t('due.in', { interval: formatInterval(srs.due - now) });
}

export function statusCounts(items) {
  const counts = { all: items.length, new: 0, learning: 0, review: 0, due: 0 };
  const now = Date.now();
  for (const item of items) {
    counts[statusOf(item)] += 1;
    if (isDue(item, now)) counts.due += 1;
  }
  return counts;
}

export function dueCards(items, language = '', now = Date.now()) {
  return items
    .filter((item) => (!language || item.lang === language) && isDue(item, now))
    .sort((a, b) => {
      const sa = ensureSrs(a);
      const sb = ensureSrs(b);
      if (statusOf(a) !== statusOf(b)) {
        const order = { learning: 0, new: 1, review: 2 };
        return order[statusOf(a)] - order[statusOf(b)];
      }
      return sa.due - sb.due;
    });
}
