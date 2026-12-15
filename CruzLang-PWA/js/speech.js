/* Motor de leitura em voz alta.

   Além da pronúncia avulsa (palavra, frase, cartão), mantém uma sessão com
   vários parágrafos, permitindo pausar, continuar, pular e encerrar. */

import { LANGUAGES } from './ui.js';

const TTS_FALLBACK = {
  en: 'en-US',
  fr: 'fr-FR',
  de: 'de-DE',
  pt: 'pt-BR',
  it: 'it-IT',
  es: 'es-ES'
};

let session = null;        // leitura contínua (página/capítulo)
let singleQueue = [];      // falas avulsas em sequência (palavra + frase)
let singleUtterance = null;
let singleTimer = 0;
const listeners = new Set();

function synth() {
  return 'speechSynthesis' in window ? window.speechSynthesis : null;
}

function supported() {
  return Boolean(synth()) && typeof SpeechSynthesisUtterance !== 'undefined';
}

function ttsLang(lang) {
  return LANGUAGES[lang]?.tts || TTS_FALLBACK[lang] || 'en-US';
}

function makeUtterance(text, lang) {
  if (!supported()) return null;
  const utterance = new SpeechSynthesisUtterance(text);
  const target = ttsLang(lang);
  utterance.lang = target;
  utterance.rate = 0.92;
  utterance.pitch = 1;
  utterance.volume = 1;

  const voices = synth().getVoices();
  const exact = voices.find((voice) => voice.lang?.toLowerCase() === target.toLowerCase());
  const prefix = target.slice(0, 2).toLowerCase();
  const match = exact || voices.find((voice) => voice.lang?.toLowerCase().startsWith(prefix));
  if (match) {
    try {
      utterance.voice = match;
    } catch {
      // Alguns navegadores devolvem vozes incompatíveis com a utterance.
    }
  }
  return utterance;
}

function notify() {
  const snapshot = getSpeechState();
  for (const listener of listeners) {
    try { listener(snapshot); } catch { /* ignora */ }
  }
}

export function onSpeechChange(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSpeechState() {
  if (!session) return null;
  return {
    index: session.index,
    total: session.paragraphs.length,
    paused: session.paused,
    lang: session.lang,
    label: session.label,
    charIndex: session.charIndex || 0
  };
}

/* Divide um texto em parágrafos/chunks legíveis. */
export function splitParagraphs(text, maxLength = 420) {
  const value = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!value) return [];

  const blocks = value
    .split(/\n\s*\n+/)
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  if (blocks.length > 1) return blocks;

  const flat = blocks[0] || value.replace(/\s+/g, ' ').trim();
  const sentences = flat.match(/[^.!?…]+[.!?…]+["'”’)\]]*\s*|[^.!?…]+$/g) || [flat];
  const chunks = [];
  let current = '';
  for (const sentence of sentences) {
    const part = sentence.trim();
    if (!part) continue;
    if (!current) {
      current = part;
    } else if (`${current} ${part}`.length <= maxLength) {
      current = `${current} ${part}`;
    } else {
      chunks.push(current);
      current = part;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

const DEFAULT_CHARS_PER_MS = 0.0145;
const WORD_PATTERN = /[\p{L}\p{N}][\p{L}\p{N}'’]*/gu;

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/* Início da palavra que contém o índice ou que vem logo depois dele. */
function wordStartAt(text, index) {
  const value = String(text || '');
  const target = clampNumber(Math.floor(Number(index) || 0), 0, value.length);
  if (!target) return 0;

  let lastEnd = 0;
  const pattern = new RegExp(WORD_PATTERN.source, 'gu');
  let match;
  while ((match = pattern.exec(value))) {
    if (match.index > target) return match.index;
    if (target < match.index + match[0].length) return match.index;
    lastEnd = match.index + match[0].length;
  }
  return target >= lastEnd ? value.length : lastEnd;
}

/* Estimativa usada só quando a voz não informa boundaries (vozes remotas). */
function estimateSpeechChar(current) {
  if (!current) return 0;
  const paragraph = current.paragraphs[current.index] || '';
  const now = performance.now();
  let elapsed = now - (current.utteranceStartedAt || now) - (current.pausedAccum || 0);
  if (current.paused && current.pausedAt) elapsed -= now - current.pausedAt;
  const rate = current.rateEstimate || DEFAULT_CHARS_PER_MS;
  return clampNumber((current.charBase || 0) + Math.max(0, elapsed) * rate, 0, paragraph.length);
}

function detachSessionUtterance() {
  if (!session) return;
  const utterance = session.utterance;
  session.utterance = null;
  if (utterance) {
    utterance.onend = null;
    utterance.onerror = null;
  }
}

function clearSingleQueue() {
  singleQueue = [];
  clearTimeout(singleTimer);
  singleTimer = 0;
  if (singleUtterance) {
    singleUtterance.onend = null;
    singleUtterance.onerror = null;
    singleUtterance = null;
  }
}

function pauseForSingleSpeech() {
  if (!session) return;
  const engine = synth();
  if (session.utterance) {
    // A pronúncia avulsa usa o mesmo canal de áudio. Antes de liberá-lo,
    // guarda a posição atual: boundary quando existe, estimativa pela
    // duração quando a voz é remota e não informa boundaries.
    if (!session.boundarySeen) {
      const paragraph = session.paragraphs[session.index] || '';
      session.charIndex = wordStartAt(paragraph, estimateSpeechChar(session));
    }
    // Soma a pausa em andamento antes de reiniciar a contagem, senão o
    // tempo parado entra como se tivesse sido falado.
    if (session.paused && session.pausedAt) {
      session.pausedAccum += performance.now() - session.pausedAt;
    }
    session.paused = true;
    session.pausedAt = performance.now();
    session.resumeMode = 'snippet';
    detachSessionUtterance();
    engine?.cancel();
  } else if (!session.paused) {
    session.paused = true;
    session.pausedAt = performance.now();
    session.resumeMode = 'snippet';
  }
  notify();
}

function finishSession() {
  if (!session) return;
  detachSessionUtterance();
  session = null;
  synth()?.cancel();
  notify();
}

function speakSessionParagraph(start = 0) {
  if (!session) return;
  const paragraph = session.paragraphs[session.index];
  if (!paragraph) {
    finishSession();
    return;
  }

  // Retoma a partir da última palavra falada. O trecho é recriado porque
  // alguns navegadores reiniciam o parágrafo inteiro no resume() nativo.
  const offset = clampNumber(Math.floor(Number(start) || 0), 0, paragraph.length);
  const snippet = paragraph.slice(offset);
  const leading = snippet.length - snippet.trimStart().length;
  const text = snippet.trimStart();

  if (!text) {
    session.charIndex = 0;
    if (session.index >= session.paragraphs.length - 1) {
      finishSession();
      return;
    }
    session.index += 1;
    speakSessionParagraph(0);
    return;
  }

  const utterance = makeUtterance(text, session.lang);
  if (!utterance) {
    finishSession();
    return;
  }

  session.utterance = utterance;
  session.paused = false;
  session.pausedAt = 0;
  session.pausedAccum = 0;
  session.utterancePaused = false;
  session.boundarySeen = false;
  session.resumeMode = 'snippet';
  session.utteranceStartedAt = performance.now();
  session.charBase = offset + leading;
  session.charIndex = session.charBase;

  utterance.onboundary = (event) => {
    if (!session || session.utterance !== utterance) return;
    const index = Number(event?.charIndex);
    if (!Number.isFinite(index)) return;
    session.boundarySeen = true;
    session.charIndex = clampNumber(session.charBase + index, session.charBase, paragraph.length);
  };

  utterance.onend = () => {
    if (!session || session.utterance !== utterance) return;
    session.utterance = null;
    if (session.paused) return;

    const elapsed = performance.now() - session.utteranceStartedAt - session.pausedAccum;
    if (!session.utterancePaused && elapsed > 800 && paragraph.length - session.charBase > 40) {
      session.rateEstimate = (paragraph.length - session.charBase) / elapsed;
    }

    session.charIndex = 0;
    if (session.index >= session.paragraphs.length - 1) {
      finishSession();
      return;
    }
    session.index += 1;
    speakSessionParagraph(0);
    notify();
  };

  utterance.onerror = (event) => {
    if (!session || session.utterance !== utterance) return;
    if (event?.error === 'interrupted' || event?.error === 'canceled') return;
    // Falha de síntese (voz indisponível, por exemplo): mantém a sessão
    // pausada no parágrafo atual em vez de pular o conteúdo em silêncio.
    session.utterance = null;
    session.paused = true;
    session.pausedAt = performance.now();
    session.resumeMode = 'snippet';
    notify();
  };

  const engine = synth();
  engine.cancel();
  engine.resume();
  engine.speak(utterance);
  notify();
}

/* Sessão contínua -------------------------------------------------- */

export function startSpeech({ paragraphs, text, lang = 'en', label = '', index = 0, startChar = 0 } = {}) {
  const list = (Array.isArray(paragraphs) ? paragraphs : splitParagraphs(text))
    .map((paragraph) => String(paragraph || '').replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph.length > 1);

  if (!list.length) return null;
  if (!supported()) return null;

  clearSingleQueue();
  finishSession();

  session = {
    paragraphs: list,
    index: Math.max(0, Math.min(list.length - 1, Number(index) || 0)),
    lang,
    label,
    paused: false,
    pausedAt: 0,
    pausedAccum: 0,
    utterance: null,
    utteranceStartedAt: 0,
    utterancePaused: false,
    boundarySeen: false,
    resumeMode: 'snippet',
    rateEstimate: 0,
    charIndex: 0,
    charBase: 0
  };
  speakSessionParagraph(Math.max(0, Number(startChar) || 0));
  return getSpeechState();
}

export function pauseSpeech() {
  if (!session || session.paused) return false;
  const engine = synth();
  session.paused = true;
  session.pausedAt = performance.now();

  // Vozes remotas do Chrome (Google) não emitem onboundary. Nelas o
  // pause/resume nativo é o único jeito de manter a posição exata; com
  // boundaries disponíveis recriamos o trecho na palavra salva.
  const canPauseNative = Boolean(session.utterance)
    && (!session.boundarySeen || session.charIndex <= session.charBase);

  if (canPauseNative) {
    session.resumeMode = 'native';
    session.utterancePaused = true;
    engine?.pause();
  } else {
    session.resumeMode = 'snippet';
    if (!session.boundarySeen) {
      const paragraph = session.paragraphs[session.index] || '';
      session.charIndex = wordStartAt(paragraph, estimateSpeechChar(session));
    }
    detachSessionUtterance();
    engine?.cancel();
  }
  notify();
  return true;
}

export function resumeSpeech() {
  if (!session || !session.paused) return false;
  const engine = synth();
  const now = performance.now();

  if (session.resumeMode === 'native' && session.utterance) {
    session.pausedAccum += now - (session.pausedAt || now);
    session.paused = false;
    session.pausedAt = 0;
    engine?.resume();
  } else {
    const paragraph = session.paragraphs[session.index] || '';
    const target = session.boundarySeen
      ? session.charIndex
      : wordStartAt(paragraph, estimateSpeechChar(session));
    session.paused = false;
    session.pausedAt = 0;
    speakSessionParagraph(target);
  }
  notify();
  return true;
}

export function toggleSpeech() {
  if (!session) return false;
  return session.paused ? resumeSpeech() : pauseSpeech();
}

export function skipSpeech(delta = 1) {
  if (!session) return false;
  const step = Number(delta) || 0;
  if (!step) return false;

  detachSessionUtterance();
  synth()?.cancel();
  session.charIndex = 0;
  session.charBase = 0;
  session.pausedAt = 0;
  session.pausedAccum = 0;
  session.boundarySeen = false;
  session.resumeMode = 'snippet';

  const next = session.index + step;
  if (next < 0) {
    session.index = 0;
  } else if (next >= session.paragraphs.length) {
    finishSession();
    return true;
  } else {
    session.index = next;
  }
  session.paused = false;
  speakSessionParagraph(0);
  return true;
}

export function stopSpeech() {
  const hadSession = Boolean(session);
  clearTimeout(singleTimer);
  clearSingleQueue();
  synth()?.cancel();
  if (!hadSession) return false;
  session = null;
  notify();
  return true;
}

/* Falas avulsas ---------------------------------------------------- */

function playSingleQueue() {
  if (!singleQueue.length) return;
  const item = singleQueue.shift();
  const utterance = makeUtterance(item.text, item.lang);
  if (!utterance) {
    playSingleQueue();
    return;
  }

  singleUtterance = utterance;
  const next = () => {
    if (singleUtterance !== utterance) return;
    singleUtterance = null;
    singleTimer = setTimeout(playSingleQueue, singleQueue.length ? 180 : 0);
  };
  utterance.onend = next;
  utterance.onerror = (event) => {
    if (event?.error === 'interrupted' || event?.error === 'canceled') return;
    next();
  };

  const engine = synth();
  engine.resume();
  engine.speak(utterance);
}

export function speakSequence(parts = []) {
  const list = parts
    .map((part) => ({
      text: String(part?.text || '').trim(),
      lang: part?.lang || 'en'
    }))
    .filter((part) => part.text.length > 0);

  if (!list.length || !supported()) return false;

  pauseForSingleSpeech();
  clearSingleQueue();
  synth()?.cancel();
  singleQueue = list;
  playSingleQueue();
  return true;
}

export function speak(text, lang = 'en') {
  return speakSequence([{ text, lang }]);
}

export function stopAllSpeech() {
  clearSingleQueue();
  finishSession();
  synth()?.cancel();
}
