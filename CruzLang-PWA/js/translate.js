/* Tradução sob demanda (texto → português) com cache local.
   Usa o endpoint público do Google Translate e, como alternativa,
   o MyMemory. Tudo é guardado no IndexedDB para funcionar offline. */

import { get as cacheGet, put as cachePut, remove as cacheRemove } from './db.js';
import { LANGUAGES, normalizeWord } from './ui.js';
import { getLocale } from './i18n.js';

const WORD_CACHE_PREFIX = 'tr:v2:';
const SENTENCE_CACHE_PREFIX = 'ts:v1:';
const CACHE_TTL = 1000 * 60 * 60 * 24 * 90; // 90 dias

function targetLocale(target) {
  return target || getLocale();
}

const POS_LABELS = {
  noun: 'Substantivo',
  verb: 'Verbo',
  adjective: 'Adjetivo',
  adverb: 'Advérbio',
  pronoun: 'Pronome',
  preposition: 'Preposição',
  conjunction: 'Conjunção',
  interjection: 'Interjeição',
  numeral: 'Numeral',
  article: 'Artigo',
  particle: 'Partícula',
  phrase: 'Expressão',
  abbreviation: 'Abreviação',
  'proper noun': 'Nome próprio',
  'auxiliary verb': 'Verbo auxiliar',
  'modal verb': 'Verbo modal'
};

const memoryCache = new Map();

function posLabel(pos) {
  if (!pos) return 'Outras';
  const clean = String(pos).toLowerCase().trim();
  return POS_LABELS[clean] || clean.charAt(0).toUpperCase() + clean.slice(1);
}

function cleanTranslation(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^["“]|["”]$/g, '')
    .trim();
}

async function timedFetch(url, ms = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { signal: controller.signal, mode: 'cors' });
  } finally {
    clearTimeout(timer);
  }
}

async function googleRequest(text, lang, { target = 'pt', dictionary = false } = {}) {
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', lang);
  url.searchParams.set('tl', target);
  url.searchParams.append('dt', 't');
  if (dictionary) url.searchParams.append('dt', 'bd');
  url.searchParams.set('dj', '1');
  url.searchParams.set('q', text);

  const response = await timedFetch(url.toString());
  if (!response.ok) throw new Error(`Google respondeu ${response.status}`);
  return response.json();
}

function dictionaryGroups(data, translate = null) {
  return (data.dict || [])
    .map((entry) => {
      const terms = [...new Set((entry.terms || []).filter(Boolean))]
        .map((term) => (translate ? translate(term) : term))
        .filter(Boolean)
        .slice(0, 8);
      return { pos: posLabel(entry.pos), terms };
    })
    .filter((entry) => entry.terms.length);
}

/* O dicionário do Google só devolve sinônimos quando o destino é o inglês.
   Para outras línguas, pedimos o dicionário em inglês e traduzimos os termos
   de uma vez para o idioma de destino. Assim as alternativas também aparecem
   nesse idioma. */
async function googleDictionaryInTarget(word, lang, target) {
  const data = await googleRequest(word, lang, { target: 'en', dictionary: true });
  const groups = dictionaryGroups(data);
  if (!groups.length) return [];

  const terms = [...new Set(groups.flatMap((group) => group.terms))].slice(0, 24);
  const translations = new Map();
  try {
    const batch = await googleRequest(terms.join('\n'), 'en', { target });
    const text = (batch.sentences || []).map((sentence) => sentence.trans || '').join('');
    const lines = text
      .split('\n')
      .map((line) => cleanTranslation(line))
      .filter((line) => line.length > 0);
    if (lines.length >= terms.length) {
      terms.forEach((term, index) => translations.set(term, lines[index]));
    }
  } catch {
    /* se a tradução em lote falhar, mantém os termos em inglês */
  }

  return dictionaryGroups(data, (term) => translations.get(term) || term)
    .map((group) => {
      const unique = [...new Set(group.terms)].filter(
        (term) => term.toLocaleLowerCase() !== word.toLocaleLowerCase()
      );
      return { ...group, terms: unique };
    })
    .filter((group) => group.terms.length);
}

async function googleTranslate(word, lang, target) {
  const data = await googleRequest(word, lang, { target, dictionary: true });

  const translation = cleanTranslation(
    (data.sentences || []).map((sentence) => sentence.trans || '').join('')
  );
  if (!translation) throw new Error('Tradução vazia');

  let alternatives = dictionaryGroups(data);

  // Dicionários em outras línguas → destino vêm vazios do Google.
  if (!alternatives.length && target !== 'en' && /^[\p{L}\p{M}'’ -]+$/u.test(word) && word.length <= 40) {
    try {
      alternatives = await googleDictionaryInTarget(word, lang, target);
    } catch {
      alternatives = [];
    }
  }

  return {
    translation,
    alternatives,
    phonetic: data.sentences?.find((sentence) => sentence.src_translit)?.src_translit || '',
    source: 'google'
  };
}

function decodeEntities(text) {
  const el = document.createElement('textarea');
  el.innerHTML = text;
  return el.value;
}

async function myMemoryTranslate(word, lang, target) {
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=${lang}|${target}`;
  const response = await timedFetch(url);
  if (!response.ok) throw new Error(`MyMemory respondeu ${response.status}`);
  const data = await response.json();
  const translation = cleanTranslation(decodeEntities(data?.responseData?.translatedText || ''));
  if (!translation || /MYMEMORY WARNING/i.test(translation)) throw new Error('Tradução vazia');
  return { translation, alternatives: [], phonetic: '', source: 'mymemory' };
}

async function readCache(key) {
  if (memoryCache.has(key)) return memoryCache.get(key);
  try {
    const entry = await cacheGet('cache', key);
    if (!entry) return null;
    if (Date.now() - entry.ts > CACHE_TTL) {
      await cacheRemove('cache', key);
      return null;
    }
    memoryCache.set(key, entry.value);
    return entry.value;
  } catch {
    return null;
  }
}

async function writeCache(key, value) {
  memoryCache.set(key, value);
  try {
    await cachePut('cache', { key, value, ts: Date.now() });
  } catch {
    /* sem espaço/private mode: segue com cache em memória */
  }
}

async function translateWithFallback(text, lang, target) {
  let result = null;
  let firstError = null;

  try {
    result = await googleTranslate(text, lang, target);
  } catch (error) {
    firstError = error;
  }

  if (!result) {
    try {
      result = await myMemoryTranslate(text, lang, target);
    } catch (error) {
      const reason = firstError?.name === 'AbortError'
        ? 'A tradução demorou demais para responder.'
        : 'Não foi possível traduzir agora.';
      const wrapped = new Error(reason);
      wrapped.cause = error;
      throw wrapped;
    }
  }

  return result;
}

export async function translateWord(rawWord, lang, { refresh = false, target } = {}) {
  const word = String(rawWord || '').trim();
  if (!word) throw new Error('Palavra vazia');
  if (!LANGUAGES[lang]) throw new Error('Idioma não suportado');
  const into = targetLocale(target);

  const key = `${WORD_CACHE_PREFIX}${lang}>${into}:${normalizeWord(word) || word.toLowerCase()}`;

  if (!refresh) {
    const cached = await readCache(key);
    if (cached) return { ...cached, cached: true };
  }

  const result = await translateWithFallback(word, lang, into);
  const value = {
    ...result,
    lang,
    target: into,
    word,
    updatedAt: Date.now()
  };
  await writeCache(key, value);
  return value;
}

export async function translateSentence(rawText, lang, { refresh = false, target } = {}) {
  const text = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('Frase vazia');
  if (!LANGUAGES[lang]) throw new Error('Idioma não suportado');
  const into = targetLocale(target);

  const key = `${SENTENCE_CACHE_PREFIX}${lang}>${into}:${text.toLocaleLowerCase()}`;

  if (!refresh) {
    const cached = await readCache(key);
    if (cached) return { ...cached, cached: true };
  }

  const result = await translateWithFallback(text, lang, into);
  const value = {
    translation: result.translation,
    source: result.source,
    lang,
    target: into,
    text,
    updatedAt: Date.now()
  };
  await writeCache(key, value);
  return value;
}

export async function primeTranslation(word, lang, value) {
  const into = targetLocale(value?.target);
  const key = `${WORD_CACHE_PREFIX}${lang}>${into}:${normalizeWord(word) || word.toLowerCase()}`;
  await writeCache(key, { ...value, word, lang, target: into, updatedAt: Date.now() });
}

export async function primeSentence(text, lang, value) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const into = targetLocale(value?.target);
  const key = `${SENTENCE_CACHE_PREFIX}${lang}>${into}:${clean.toLocaleLowerCase()}`;
  await writeCache(key, { ...value, text: clean, lang, target: into, updatedAt: Date.now() });
}

export function clearTranslationMemory() {
  memoryCache.clear();
}
