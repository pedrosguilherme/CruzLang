/* Componentes e utilidades de interface. */

import { languageLabel, localeTag } from './i18n.js';

export const LANGUAGES = {
  en: { label: 'Inglês', short: 'EN', tts: 'en-US' },
  fr: { label: 'Francês', short: 'FR', tts: 'fr-FR' },
  de: { label: 'Alemão', short: 'DE', tts: 'de-DE' },
  pt: { label: 'Português', short: 'PT', tts: 'pt-BR' },
  it: { label: 'Italiano', short: 'IT', tts: 'it-IT' },
  es: { label: 'Espanhol', short: 'ES', tts: 'es-ES' },
  ja: { label: 'Japonês', short: 'JA', tts: 'ja-JP' },
  ko: { label: 'Coreano', short: 'KO', tts: 'ko-KR' }
};

const svg = (paths, viewBox = '0 0 24 24') =>
  `<svg viewBox="${viewBox}" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const icons = {
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  arrowLeft: svg('<path d="M19 12H5M11 18l-6-6 6-6"/>'),
  arrowRight: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  close: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
  trash: svg('<path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v5M14 11v5"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: svg('<path d="M20 14.5A8 8 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/>'),
  book: svg('<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5V5.5Z"/><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 18.5"/>'),
  bookmark: svg('<path d="M6 3h12v18l-6-4.5L6 21V3Z"/>'),
  bookmarkFilled: svg('<path fill="currentColor" d="M6 3h12v18l-6-4.5L6 21V3Z"/>'),
  speaker: svg('<path d="M11 5 6.5 9H3v6h3.5L11 19V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 6a9 9 0 0 1 0 12"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>'),
  settings: svg('<path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.88V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>'),
  list: svg('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'),
  bookOpen: svg('<path d="M12 6.5C10.5 5 8.5 4.5 4 4.5v14c4.5 0 6.5.5 8 2 1.5-1.5 3.5-2 8-2v-14c-4.5 0-6.5.5-8 2Z"/><path d="M12 6.5v14"/>'),
  download: svg('<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>'),
  more: svg('<circle cx="5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="19" cy="12" r="1.2" fill="currentColor"/>'),
  check: svg('<path d="m5 12 5 5L20 7"/>'),
  bookReader: svg('<path d="M4 4h7a3 3 0 0 1 3 3v13a2.5 2.5 0 0 0-2.5-2.5H4V4Z"/><path d="M20 4h-4a3 3 0 0 0-3 3v13a2.5 2.5 0 0 1 2.5-2.5H20V4Z"/>'),
  spark: svg('<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'),
  fire: svg('<path fill="currentColor" stroke="none" d="M12 22c-4 0-6.7-2.7-6.7-6.4 0-2.5 1.3-4.6 2.9-6.3.5-.6 1.4-.2 1.4.6 0 .7.2 1.3.6 1.8.5-2.8 2-5.2 3.5-6.7.3-.3.8-.2.9.2.9 2.7 3.7 5.2 3.7 9.8C18.3 19.2 15.9 22 12 22Z"/>'),
  highlighter: svg('<path d="m9 14 5 5M5 21h5l9.5-9.5a2.1 2.1 0 0 0-3-3L7 18v3H4l1-3Z"/>'),
  cards: svg('<rect x="3" y="6" width="13" height="15" rx="2"/><path d="M8 3h10a3 3 0 0 1 3 3v11"/>'),
  play: svg('<path fill="currentColor" stroke="none" d="M8 5.5v13l11-6.5-11-6.5Z"/>'),
  pause: svg('<path d="M9 5v14M15 5v14"/>'),
  stop: svg('<rect x="6" y="6" width="12" height="12" rx="1.5"/>'),
  rotate: svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>')
};

export function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function normalizeWord(word) {
  return String(word || '')
    .normalize('NFC')
    .toLocaleLowerCase()
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
}

export function languageName(lang) {
  if (!lang) return 'Idioma';
  return languageLabel(lang);
}

export function languageShort(lang) {
  return LANGUAGES[lang]?.short || String(lang || '—').toUpperCase();
}

export function formatDate(timestamp) {
  if (!timestamp) return '';
  return new Intl.DateTimeFormat(localeTag(), {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  }).format(new Date(timestamp));
}

export function percentLabel(value) {
  const n = Math.max(0, Math.min(100, Number(value) || 0));
  if (n >= 99.5) return '100%';
  return `${Math.round(n)}%`;
}

export function debounce(fn, wait = 300) {
  let timer = null;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  debounced.flush = (...args) => {
    clearTimeout(timer);
    fn(...args);
  };
  debounced.cancel = () => clearTimeout(timer);
  return debounced;
}

let toastTimer = null;
export function toast(message, kind = 'default', duration = 3200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  root.querySelectorAll('.toast').forEach((el) => el.remove());
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.textContent = message;
  root.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('toast--out');
    setTimeout(() => el.remove(), 220);
  }, duration);
}

export function modalShell(inner, { className = '', dismissible = true } = {}) {
  const root = document.getElementById('modal-root');
  const overlay = document.createElement('div');
  overlay.className = `modal-overlay ${className}`;
  overlay.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${inner}</div>`;
  root.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('is-visible'));

  let closed = false;
  let resolveClose;
  const onKey = (event) => {
    if (event.key === 'Escape' && dismissible) close(null);
  };
  const close = (value) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    overlay.classList.remove('is-visible');
    setTimeout(() => overlay.remove(), 180);
    resolveClose?.(value);
  };

  overlay.addEventListener('mousedown', (event) => {
    if (dismissible && event.target === overlay) close(null);
  });
  document.addEventListener('keydown', onKey);

  const promise = new Promise((resolve) => { resolveClose = resolve; });
  return { overlay, close, promise };
}

export function confirmDialog({
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = false
}) {
  const { overlay, close, promise } = modalShell(`
    <h2 class="modal-title">${escapeHtml(title)}</h2>
    <p class="modal-text">${escapeHtml(message)}</p>
    <div class="modal-actions">
      <button class="btn ghost" data-cancel>${escapeHtml(cancelLabel)}</button>
      <button class="btn ${danger ? 'danger' : 'primary'}" data-confirm>${escapeHtml(confirmLabel)}</button>
    </div>
  `);
  overlay.querySelector('[data-cancel]').addEventListener('click', () => close(false));
  overlay.querySelector('[data-confirm]').addEventListener('click', () => close(true));
  requestAnimationFrame(() => overlay.querySelector('[data-confirm]')?.focus());
  return promise;
}

export function formDialog({ title, fields, confirmLabel = 'Salvar', cancelLabel = 'Cancelar', description = '' }) {
  const fieldHtml = fields.map((field) => {
    const id = `f-${field.name}`;
    if (field.type === 'select') {
      return `
        <label class="field" for="${id}">
          <span class="field-label">${escapeHtml(field.label)}</span>
          <select class="input" id="${id}" name="${escapeHtml(field.name)}">
            ${field.options.map((opt) => `<option value="${escapeHtml(opt.value)}" ${opt.value === field.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`).join('')}
          </select>
        </label>`;
    }
    if (field.type === 'textarea') {
      return `
        <label class="field field--wide" for="${id}">
          <span class="field-label">${escapeHtml(field.label)}</span>
          <textarea class="input input--textarea" id="${id}" name="${escapeHtml(field.name)}" rows="${field.rows || 10}"
            placeholder="${escapeHtml(field.placeholder || '')}" ${field.required ? 'required' : ''}>${escapeHtml(field.value || '')}</textarea>
        </label>`;
    }
    return `
      <label class="field" for="${id}">
        <span class="field-label">${escapeHtml(field.label)}</span>
        <input class="input" id="${id}" name="${escapeHtml(field.name)}" type="${field.type || 'text'}"
          value="${escapeHtml(field.value || '')}" placeholder="${escapeHtml(field.placeholder || '')}"
          ${field.required ? 'required' : ''} autocomplete="off">
      </label>`;
  }).join('');

  const { overlay, close, promise } = modalShell(`
    <h2 class="modal-title">${escapeHtml(title)}</h2>
    ${description ? `<p class="modal-text">${escapeHtml(description)}</p>` : ''}
    <form class="modal-form ${fields.some((field) => field.type === 'textarea') ? 'modal-form--wide' : ''}" novalidate>
      ${fieldHtml}
      <div class="modal-actions">
        <button type="button" class="btn ghost" data-cancel>${escapeHtml(cancelLabel)}</button>
        <button type="submit" class="btn primary">${escapeHtml(confirmLabel)}</button>
      </div>
    </form>
  `);

  const form = overlay.querySelector('form');
  overlay.querySelector('[data-cancel]').addEventListener('click', () => close(null));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const values = {};
    for (const field of fields) values[field.name] = String(data.get(field.name) || '').trim();
    close(values);
  });
  requestAnimationFrame(() => overlay.querySelector('input, select, textarea')?.focus());
  return promise;
}

export function progressDialog(message) {
  const { overlay, close } = modalShell(`
    <div class="modal-progress">
      <span class="spinner" aria-hidden="true"></span>
      <div>
        <h2 class="modal-title modal-title--sm">${escapeHtml(message)}</h2>
        <p class="modal-text">Preparando seu livro…</p>
      </div>
    </div>
  `, { dismissible: false, className: 'modal-overlay--static' });
  return {
    close,
    setMessage(value) {
      const title = overlay.querySelector('.modal-title');
      if (title) title.textContent = value;
    }
  };
}

export function downloadFile(content, filename, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function sentenceAt(value, offset = 0, maxLength = 320) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const at = Math.max(0, Math.min(Number(offset) || 0, text.length));

  const bounds = /[.!?…]|\n/g;
  let start = 0;
  let end = text.length;
  let match;
  while ((match = bounds.exec(text))) {
    const index = match.index;
    if (index < at) start = index + 1;
    else if (index >= at) { end = index + 1; break; }
    if (match[0] === '\n') break;
  }

  let sentence = text.slice(start, end).trim();
  if (sentence.length <= maxLength) return sentence;
  // Se a frase for longa, recorta em torno da palavra selecionada.
  const originalLength = sentence.length;
  const local = Math.max(0, Math.min(at - start, sentence.length));
  const half = Math.floor(maxLength / 2);
  let from = Math.max(0, local - half);
  let to = Math.min(originalLength, from + maxLength);
  from = Math.max(0, to - maxLength);
  sentence = sentence.slice(from, to).trim();
  return `${from > 0 ? '…' : ''}${sentence}${to < originalLength ? '…' : ''}`;
}

export function contextSentence(span) {
  const block = span.closest('p, li, blockquote, td, dd, figcaption, h1, h2, h3, h4, h5, h6, div, section, article') || span.parentElement;
  if (!block) return span.textContent;

  let offset = 0;
  try {
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEnd(span.firstChild || span, 0);
    offset = range.toString().length;
  } catch {
    offset = block.textContent.indexOf(span.textContent);
  }

  const text = block.textContent;
  if (!text.trim()) return span.textContent;
  const sentence = sentenceAt(text, offset);
  return sentence || span.textContent;
}

export function highlightWord(context, word) {
  const safe = escapeHtml(context);
  const escapedWord = escapeHtml(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escapedWord) return safe;
  const re = new RegExp(`(^|[^\\p{L}])(${escapedWord})(?=[^\\p{L}]|$)`, 'iu');
  return safe.replace(re, (m, pre, hit) => `${pre}<mark>${hit}</mark>`);
}

export function initialsCover(book) {
  const title = book?.title || '?';
  const letter = title.trim().charAt(0).toUpperCase();
  let hash = 0;
  for (const char of title) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return `<div class="cover-fallback" style="--cover-hue:${hash}">
      <span class="cover-fallback__letter">${escapeHtml(letter)}</span>
      <span class="cover-fallback__title">${escapeHtml(title)}</span>
    </div>`;
}

export function getFocusable() {
  return [...document.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
}
