/* Importação de arquivos de texto simples (.txt) e legendas (.srt).
   O conteúdo é convertido para o mesmo formato de capítulos usado pelo
   leitor de EPUB/PDF, sem dependências externas. */

import { guessLanguage } from './epub.js';

const MAX_CHAPTER_CHARS = 9000;

function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function titleFromFileName(fileName = '') {
  const base = String(fileName).replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim();
  if (!base) return 'Documento';
  return base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function decodeBuffer(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let decoder;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    decoder = new TextDecoder('utf-16le');
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    decoder = new TextDecoder('utf-16be');
  } else {
    decoder = new TextDecoder('utf-8');
  }
  return decoder.decode(bytes).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function cleanText(value = '') {
  return String(value)
    .replace(/\u00ad/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function paragraphsHtml(paragraphs) {
  return paragraphs
    .filter((paragraph) => paragraph.trim())
    .map((paragraph) => `<p>${escapeHtml(paragraph.trim()).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

function chapterTitle(chapterLabel, index) {
  return typeof chapterLabel === 'function'
    ? chapterLabel(index + 1)
    : String(chapterLabel || 'Parte {n}').replace('{n}', String(index + 1));
}

function makeBook({ title, language, chapters, fileName, format, author = '', chapterLabel }) {
  const cleanChapters = chapters
    .filter((chapter) => chapter.text.trim())
    .map((chapter, index) => ({
      index,
      href: `${format}-${index + 1}`,
      title: chapter.title || chapterTitle(chapterLabel, index),
      titleInBody: false,
      html: paragraphsHtml(chapter.paragraphs),
      text: chapter.text.trim(),
      chars: Math.max(1, chapter.text.trim().length)
    }));

  if (!cleanChapters.length) {
    throw new Error('O arquivo não contém texto legível.');
  }

  const allText = cleanChapters.map((chapter) => chapter.text).join('\n\n');
  return {
    title,
    author,
    language,
    detectedLanguage: language,
    cover: '',
    chapters: cleanChapters,
    totalChars: cleanChapters.reduce((sum, chapter) => sum + chapter.chars, 0),
    fileName,
    format
  };
}

function chunkParagraphs(paragraphs) {
  const chunks = [];
  let current = [];
  let size = 0;

  for (const paragraph of paragraphs) {
    const length = paragraph.length;
    if (current.length && size + length > MAX_CHAPTER_CHARS) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(paragraph);
    size += length;
  }
  if (current.length) chunks.push(current);
  return chunks.length ? chunks : [[]];
}

export function parseTxt(arrayBuffer, fileName = '', { chapterLabel } = {}) {
  const raw = cleanText(decodeBuffer(arrayBuffer));
  if (!raw) throw new Error('O arquivo de texto está vazio.');

  const blocks = raw
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  const paragraphs = blocks.length ? blocks : [raw];
  const chunks = chunkParagraphs(paragraphs);
  const title = titleFromFileName(fileName);
  const language = guessLanguage(raw);

  const chapters = chunks.map((chunk, index) => ({
    title: chunks.length === 1 ? title : chapterTitle(chapterLabel, index),
    paragraphs: chunk,
    text: chunk.join('\n\n')
  }));

  return makeBook({ title, language, chapters, fileName, format: 'txt', chapterLabel });
}

function stripSubtitleMarkup(line = '') {
  return String(line)
    .replace(/<[^>]*>/g, '')
    .replace(/\{\\[^}]+\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseSrt(arrayBuffer, fileName = '', { chapterLabel } = {}) {
  const raw = cleanText(decodeBuffer(arrayBuffer));
  if (!raw) throw new Error('O arquivo de legenda está vazio.');

  const cues = raw
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
      if (!lines.length) return '';
      let start = 0;
      if (/^\d+$/.test(lines[0])) start = 1;
      if (/^\d{1,2}:\d{2}(?::\d{2})?[,.]\d{1,3}\s*-->/.test(lines[start] || '')) start += 1;
      return stripSubtitleMarkup(lines.slice(start).join(' '));
    })
    .filter(Boolean);

  if (!cues.length) throw new Error('Não encontrei falas legíveis nesta legenda.');

  const chunks = [];
  let current = [];
  let size = 0;
  for (const cue of cues) {
    if (current.length && (size + cue.length > MAX_CHAPTER_CHARS || current.length >= 45)) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(cue);
    size += cue.length;
  }
  if (current.length) chunks.push(current);

  const title = titleFromFileName(fileName);
  const language = guessLanguage(cues.join(' '));
  const chapters = chunks.map((chunk, index) => ({
    title: chunks.length === 1 ? title : chapterTitle(chapterLabel, index),
    paragraphs: chunk,
    text: chunk.join('\n')
  }));

  return makeBook({ title, language, chapters, fileName, format: 'srt', chapterLabel });
}

/* Cria um livro a partir de texto colado pelo usuário. O texto é dividido em
   parágrafos e agrupado em capítulos do mesmo tamanho usado nos arquivos .txt. */
export function parsePastedText(text, { title = '', language = '', chapterLabel } = {}) {
  const raw = cleanText(text);
  if (!raw) throw new Error('O texto está vazio.');

  const blocks = raw
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  const paragraphs = blocks.length ? blocks : [raw];
  const chunks = chunkParagraphs(paragraphs);

  const finalTitle = String(title || '').trim() || 'Documento colado';
  const lang = language || guessLanguage(raw);
  const chapters = chunks.map((chunk, index) => ({
    title: chunks.length === 1 ? finalTitle : chapterTitle(chapterLabel, index),
    paragraphs: chunk,
    text: chunk.join('\n\n')
  }));

  return makeBook({
    title: finalTitle,
    language: lang,
    chapters,
    fileName: '',
    format: 'paste',
    chapterLabel
  });
}
