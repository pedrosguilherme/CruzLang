/* Leitor de PDF baseado no PDF.js (vendorizado).
   O PDF é convertido em páginas de texto limpo, no mesmo formato dos
   capítulos de EPUB, para reutilizar todo o leitor. */

import { guessLanguage, normalizeLanguage, SUPPORTED_LANGUAGES } from './epub.js';

let configured = false;

function pdfjs() {
  const lib = window.pdfjsLib;
  if (!lib) {
    throw new Error('A biblioteca de PDF não foi carregada. Recarregue a página e tente novamente.');
  }
  if (!configured) {
    try {
      lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', import.meta.url).href;
    } catch {
      lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    }
    configured = true;
  }
  return lib;
}

function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function cleanLine(value) {
  return String(value || '')
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function paragraphsFromItems(items) {
  const lines = [];
  let current = '';

  const flushLine = () => {
    const value = cleanLine(current);
    if (value) lines.push(value);
    current = '';
  };

  for (const item of items) {
    const text = String(item?.str || '');
    if (text) {
      if (current && !current.endsWith(' ') && !text.startsWith(' ')) current += ' ';
      current += text;
    }
    if (item?.hasEOL) flushLine();
  }
  flushLine();

  // Junta linhas quebradas por hifenização e separa parágrafos por pontuação.
  const merged = [];
  for (const line of lines) {
    const previous = merged[merged.length - 1];
    if (previous && previous.endsWith('-') && /^[\p{Ll}]/u.test(line)) {
      merged[merged.length - 1] = `${previous.slice(0, -1)}${line}`;
    } else {
      merged.push(line);
    }
  }

  const paragraphs = [];
  let paragraph = '';
  const flushParagraph = () => {
    const value = cleanLine(paragraph);
    if (value) paragraphs.push(value);
    paragraph = '';
  };

  for (const line of merged) {
    if (!paragraph) {
      paragraph = line;
    } else if (paragraph.endsWith('-') && /^[\p{Ll}]/u.test(line)) {
      paragraph = `${paragraph.slice(0, -1)}${line}`;
    } else {
      paragraph += ` ${line}`;
    }

    if (/([.!?…”"']|[.!?…”"'][)”"'])$/.test(line) && paragraph.length > 60) {
      flushParagraph();
    } else if (paragraph.length > 1400) {
      flushParagraph();
    }
  }
  flushParagraph();

  if (!paragraphs.length && lines.length) paragraphs.push(...lines);
  return paragraphs;
}

async function renderCover(pdf) {
  try {
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(1.8, Math.max(0.5, 300 / base.width));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: context, viewport }).promise;
    return canvas.toDataURL('image/jpeg', 0.78);
  } catch {
    return '';
  }
}

export async function parsePdf(arrayBuffer, fileName = '', onProgress = null) {
  const lib = pdfjs();
  const task = lib.getDocument({
    data: arrayBuffer,
    useSystemFonts: true,
    isEvalSupported: false
  });
  const pdf = await task.promise;

  let info = {};
  try {
    const metadata = await pdf.getMetadata();
    info = metadata?.info || {};
  } catch {
    info = {};
  }

  const fallbackTitle = String(fileName || '')
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim() || 'Documento PDF';
  const title = cleanLine(info.Title) || fallbackTitle;
  const author = cleanLine(info.Author) || 'Autor desconhecido';

  const chapters = [];
  let allText = '';

  for (let number = 1; number <= pdf.numPages; number += 1) {
    if (typeof onProgress === 'function') onProgress(number, pdf.numPages);
    let paragraphs = [];
    let pageText = '';
    try {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      paragraphs = paragraphsFromItems(content.items || []);
      pageText = paragraphs.join(' ').replace(/\s+/g, ' ').trim();
    } catch {
      paragraphs = [];
      pageText = '';
    }

    if (!paragraphs.length) {
      paragraphs = [`Página ${number} sem texto selecionável.`];
      pageText = '';
    }

    const html = paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('');
    chapters.push({
      index: chapters.length,
      href: `page-${number}`,
      pageNumber: number,
      title: `Página ${number}`,
      titleInBody: false,
      html,
      text: pageText,
      chars: Math.max(1, pageText.length || 1)
    });

    if (pageText) {
      allText += ` ${pageText.slice(0, 8000)}`;
      if (allText.length > 40000) allText = allText.slice(0, 40000);
    }
  }

  if (!chapters.length) throw new Error('Este PDF não contém páginas legíveis.');

  const metadataLanguage = normalizeLanguage(info.Language || info.Lang);
  const language = metadataLanguage || guessLanguage(allText || title);
  const cover = await renderCover(pdf);
  const totalChars = chapters.reduce((sum, chapter) => sum + chapter.chars, 0);

  try { await pdf.destroy(); } catch { /* ignora */ }

  return {
    title,
    author,
    language: SUPPORTED_LANGUAGES.includes(language) ? language : 'en',
    detectedLanguage: language,
    cover,
    chapters,
    totalChars,
    fileName,
    format: 'pdf'
  };
}

/* Modo página ---------------------------------------------------------
   Reabre o PDF original para desenhar cada página em um canvas e sobrepor
   uma camada de texto selecionável. */

export async function openPdf(arrayBuffer) {
  const lib = pdfjs();
  const task = lib.getDocument({
    data: arrayBuffer,
    useSystemFonts: true,
    isEvalSupported: false
  });
  return task.promise;
}

export async function drawPdfPage(pdf, pageNumber, { maxWidth = 760 } = {}) {
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const available = Math.max(220, Math.floor(Number(maxWidth) || 760));
  const scale = Math.max(0.2, Math.min(3, available / base.width));
  const viewport = page.getViewport({ scale });
  const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1));

  // O canvas é exibido exatamente no tamanho do viewport usado pela camada
  // de texto. Qualquer "max-width: 100%" no CSS deformaria só a imagem e
  // deixaria a seleção desalinhada.
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width * ratio);
  canvas.height = Math.ceil(viewport.height * ratio);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;

  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({
    canvasContext: context,
    viewport,
    transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined
  }).promise;

  return { canvas, viewport, page };
}

export async function renderPageTextLayer(page, container, viewport) {
  const lib = pdfjs();
  container.style.setProperty('--scale-factor', String(viewport.scale));
  const source = typeof page.streamTextContent === 'function'
    ? page.streamTextContent()
    : await page.getTextContent();
  const task = lib.renderTextLayer({
    textContentSource: source,
    container,
    viewport,
    textDivs: []
  });
  await task.promise;
}
