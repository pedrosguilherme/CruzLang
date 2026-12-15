/* Leitor de EPUB: abre o arquivo, extrai metadados, sumário e capítulos
   já limpos e prontos para a leitura. Usa JSZip (vendorizado). */

const ALLOWED_TAGS = new Set([
  'p', 'div', 'span', 'br', 'hr', 'em', 'i', 'b', 'strong', 'u', 's', 'small',
  'sub', 'sup', 'blockquote', 'q', 'cite', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figure', 'figcaption', 'img', 'pre',
  'code', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption',
  'section', 'article', 'aside', 'header', 'footer', 'main', 'nav'
]);

const DROP_TAGS = [
  'script', 'style', 'link', 'meta', 'iframe', 'object', 'embed', 'video',
  'audio', 'canvas', 'form', 'input', 'button', 'select', 'textarea', 'svg',
  'noscript', 'template'
];

const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif'
};

export const SUPPORTED_LANGUAGES = ['en', 'fr', 'de', 'pt', 'it', 'es', 'ja', 'ko'];

function parseXml(text) {
  let doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) {
    doc = new DOMParser().parseFromString(text, 'text/html');
  }
  return doc;
}

function parseHtml(text) {
  return new DOMParser().parseFromString(text, 'text/html');
}

function tags(root, name) {
  let list = root.getElementsByTagNameNS('*', name);
  if (!list.length) list = root.getElementsByTagName(name);
  if (!list.length) list = root.getElementsByTagName(name.toLowerCase());
  return [...list];
}

function firstTagText(root, name) {
  const el = tags(root, name)[0];
  return el?.textContent?.trim() || '';
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function resolvePath(baseFile, href) {
  const clean = String(href || '').split('#')[0].trim();
  if (!clean) return '';
  const base = baseFile.includes('/') ? baseFile.slice(0, baseFile.lastIndexOf('/') + 1) : '';
  try {
    const url = new URL(clean, `http://epub.local/${base}`);
    return safeDecode(url.pathname.replace(/^\//, ''));
  } catch {
    return safeDecode(clean);
  }
}

function zipFile(zip, path) {
  if (!path) return null;
  const candidates = [path, safeDecode(path)];
  for (const candidate of candidates) {
    const found = zip.file(candidate);
    if (found) return found;
  }
  const lower = path.toLowerCase();
  const key = Object.keys(zip.files).find((name) => name.toLowerCase() === lower);
  return key ? zip.file(key) : null;
}

function mimeFromPath(path) {
  const ext = String(path).split('.').pop()?.toLowerCase() || '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function normalizeText(value) {
  return String(value || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .trim();
}

function headingAtStart(body) {
  for (const child of body.children) {
    const tag = child.tagName?.toLowerCase();
    if (['h1', 'h2', 'h3', 'h4'].includes(tag)) return child;
    if (['section', 'div', 'article', 'header'].includes(tag)) {
      const heading = child.querySelector('h1, h2, h3, h4');
      if (heading) return heading;
      if (child.textContent.trim()) return null;
    } else if (child.textContent.trim()) {
      return null;
    }
  }
  return null;
}

async function inlineImage(zip, chapterPath, img) {
  const src = img.getAttribute('src') || img.getAttribute('data-src') || '';
  if (!src || src.startsWith('data:')) return;
  const path = resolvePath(chapterPath, src);
  const file = zipFile(zip, path);
  if (!file) {
    img.remove();
    return;
  }
  try {
    const base64 = await file.async('base64');
    // Evita inflar demais o IndexedDB com ilustrações gigantes.
    if (base64.length > 2_600_000) {
      img.remove();
      return;
    }
    const alt = img.getAttribute('alt') || '';
    for (const attr of [...img.attributes]) img.removeAttribute(attr.name);
    img.setAttribute('src', `data:${mimeFromPath(path)};base64,${base64}`);
    if (alt) img.setAttribute('alt', alt);
  } catch {
    img.remove();
  }
}

async function sanitizeBody(body, zip, chapterPath) {
  body.querySelectorAll(DROP_TAGS.join(',')).forEach((el) => el.remove());

  for (const img of [...body.querySelectorAll('img')]) {
    await inlineImage(zip, chapterPath, img);
  }

  body.querySelectorAll('a').forEach((anchor) => {
    anchor.replaceWith(...anchor.childNodes);
  });

  for (const el of [...body.querySelectorAll('*')]) {
    const tag = el.tagName.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      el.replaceWith(...el.childNodes);
      continue;
    }
    for (const attr of [...el.attributes]) {
      if (tag === 'img' && (attr.name === 'src' || attr.name === 'alt')) continue;
      el.removeAttribute(attr.name);
    }
  }

  body.querySelectorAll('img').forEach((img) => {
    if (!img.getAttribute('src')?.startsWith('data:')) img.remove();
  });
}

function tocFromNav(doc, navPath) {
  const map = new Map();
  const navs = [...doc.querySelectorAll('nav')];
  const tocNav = navs.find((nav) => {
    const type = nav.getAttribute('epub:type') || nav.getAttribute('type') || '';
    return type.toLowerCase().includes('toc');
  }) || navs[0];

  if (!tocNav) return map;
  for (const link of tocNav.querySelectorAll('a[href]')) {
    const path = resolvePath(navPath, link.getAttribute('href'));
    const title = link.textContent.replace(/\s+/g, ' ').trim();
    if (path && title && !map.has(path)) map.set(path, title);
  }
  return map;
}

function tocFromNcx(doc, ncxPath) {
  const map = new Map();
  for (const point of tags(doc, 'navPoint')) {
    const label = firstTagText(point, 'text') || point.querySelector('text')?.textContent?.trim();
    const content = tags(point, 'content')[0];
    const src = content?.getAttribute('src');
    if (!src) continue;
    const path = resolvePath(ncxPath, src);
    if (path && label && !map.has(path)) map.set(path, label);
  }
  return map;
}

export function guessLanguage(text) {
  const raw = String(text).slice(0, 24000);
  // Japonês e coreano usam escritas próprias: detectamos pelos caracteres.
  const sampleChars = raw.slice(0, 8000);
  if (/[\u3040-\u30ff\u31f0-\u31ff]/.test(sampleChars)) return 'ja';
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(sampleChars)) return 'ko';

  const sample = ` ${raw.toLowerCase().replace(/[^\p{L}\s']/gu, ' ').replace(/\s+/g, ' ')} `;
  const hints = {
    en: ['the', 'and', 'of', 'to', 'in', 'he', 'she', 'was', 'that', 'it', 'with', 'for', 'his', 'her', 'you', 'not', 'this', 'but', 'they', 'have', 'from', 'at', 'as', 'be'],
    fr: ['le', 'la', 'les', 'et', 'de', 'des', 'un', 'une', 'il', 'elle', 'était', 'que', 'qui', 'dans', 'pour', 'pas', 'vous', 'nous', 'avec', 'sur', 'du', 'au', 'ce', 'son', 'mais'],
    de: ['der', 'die', 'das', 'und', 'zu', 'in', 'er', 'sie', 'es', 'war', 'dass', 'mit', 'für', 'nicht', 'ein', 'eine', 'ist', 'den', 'von', 'sich', 'auf', 'dem', 'auch', 'als'],
    pt: ['que', 'não', 'uma', 'ele', 'ela', 'era', 'para', 'com', 'você', 'no', 'na', 'do', 'da', 'se', 'por', 'mais', 'como', 'mas', 'foi', 'dos', 'das', 'um', 'em', 'ao'],
    it: ['il', 'lo', 'gli', 'che', 'è', 'della', 'dei', 'delle', 'sono', 'era', 'come', 'più', 'questo', 'questa', 'anche', 'suo', 'sua', 'alla', 'nel', 'nella', 'per', 'con', 'non', 'si', 'un', 'una'],
    es: ['el', 'los', 'las', 'es', 'y', 'del', 'al', 'por', 'más', 'pero', 'fue', 'este', 'esta', 'son', 'está', 'muy', 'también', 'como', 'con', 'para', 'una', 'sus', 'su', 'no', 'se']
  };
  const scores = {};
  for (const [lang, words] of Object.entries(hints)) {
    let score = 0;
    for (const word of words) {
      const matches = sample.split(` ${word} `).length - 1;
      score += matches;
    }
    scores[lang] = score;
  }
  const sorted = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  if (!sorted[1] || sorted[0][1] === 0 || sorted[0][1] === sorted[1][1]) return 'en';
  return sorted[0][0];
}

export function normalizeLanguage(raw) {
  const code = String(raw || '').trim().toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_LANGUAGES.includes(code) ? code : '';
}

export async function parseEpub(arrayBuffer, fileName = '') {
  if (!window.JSZip) throw new Error('Biblioteca de leitura de EPUB não carregada.');
  const zip = await window.JSZip.loadAsync(arrayBuffer);

  const containerEntry = zip.file('META-INF/container.xml') || zip.file('META-INF/Container.xml');
  if (!containerEntry) throw new Error('Este arquivo não parece ser um EPUB válido.');

  const container = parseXml(await containerEntry.async('string'));
  const rootfile = tags(container, 'rootfile')[0];
  const opfPath = rootfile?.getAttribute('full-path');
  if (!opfPath) throw new Error('Não foi possível localizar o conteúdo do EPUB.');

  const opfEntry = zipFile(zip, opfPath);
  if (!opfEntry) throw new Error('Arquivo de conteúdo (OPF) não encontrado.');

  const opf = parseXml(await opfEntry.async('string'));

  const title = firstTagText(opf, 'title') || fileName.replace(/\.epub$/i, '') || 'Sem título';
  const author = firstTagText(opf, 'creator') || 'Autor desconhecido';
  const metadataLanguage = normalizeLanguage(firstTagText(opf, 'language'));

  const items = tags(opf, 'item').map((item) => ({
    id: item.getAttribute('id') || '',
    href: resolvePath(opfPath, item.getAttribute('href') || ''),
    mediaType: item.getAttribute('media-type') || '',
    properties: item.getAttribute('properties') || ''
  }));
  const itemsById = new Map(items.map((item) => [item.id, item]));

  const spineEl = tags(opf, 'spine')[0];
  const spineItems = tags(spineEl || opf, 'itemref')
    .filter((ref) => (ref.getAttribute('linear') || 'yes') !== 'no')
    .map((ref) => itemsById.get(ref.getAttribute('idref') || ''))
    .filter(Boolean);

  if (!spineItems.length) throw new Error('O EPUB não contém capítulos legíveis.');

  // Sumário (EPUB3 nav ou EPUB2 NCX)
  let toc = new Map();
  const navItem = items.find((item) => item.properties.split(/\s+/).includes('nav'));
  if (navItem) {
    const navEntry = zipFile(zip, navItem.href);
    if (navEntry) toc = tocFromNav(parseHtml(await navEntry.async('string')), navItem.href);
  }
  if (!toc.size) {
    const ncxId = spineEl?.getAttribute('toc');
    const ncxItem = (ncxId && itemsById.get(ncxId)) ||
      items.find((item) => item.mediaType.includes('dtbncx')) ||
      items.find((item) => item.href.toLowerCase().endsWith('.ncx'));
    if (ncxItem) {
      const ncxEntry = zipFile(zip, ncxItem.href);
      if (ncxEntry) toc = tocFromNcx(parseXml(await ncxEntry.async('string')), ncxItem.href);
    }
  }

  // Capa
  let cover = '';
  const coverMeta = tags(opf, 'meta').find((meta) => (meta.getAttribute('name') || '').toLowerCase() === 'cover');
  const coverId = coverMeta?.getAttribute('content');
  const coverItem = (coverId && itemsById.get(coverId)) ||
    items.find((item) => item.properties.includes('cover-image')) ||
    items.find((item) => item.id.toLowerCase().includes('cover') && item.mediaType.startsWith('image/'));

  if (coverItem) {
    const coverEntry = zipFile(zip, coverItem.href);
    if (coverEntry) {
      try {
        const base64 = await coverEntry.async('base64');
        if (base64.length < 8_000_000) {
          cover = `data:${coverItem.mediaType || mimeFromPath(coverItem.href)};base64,${base64}`;
        }
      } catch {
        cover = '';
      }
    }
  }

  const chapters = [];
  let allText = '';

  for (const item of spineItems) {
    if (item.href === navItem?.href) continue;
    const entry = zipFile(zip, item.href);
    if (!entry) continue;

    let raw = '';
    try {
      raw = await entry.async('string');
    } catch {
      continue;
    }

    const doc = parseHtml(raw);
    const body = doc.body;
    if (!body) continue;

    await sanitizeBody(body, zip, item.href);

    const text = body.textContent.replace(/\s+/g, ' ').trim();
    if (text.length < 20) continue;

    let chapterTitle = toc.get(item.href) || '';
    let titleInBody = false;
    const leading = headingAtStart(body);
    if (leading) {
      const headingText = leading.textContent.replace(/\s+/g, ' ').trim();
      if (chapterTitle && normalizeText(headingText) === normalizeText(chapterTitle)) {
        leading.remove();
      } else if (!chapterTitle) {
        chapterTitle = headingText;
        titleInBody = true;
      } else if (normalizeText(chapterTitle).includes(normalizeText(headingText)) && headingText.length > 3) {
        leading.remove();
      }
    }

    if (!chapterTitle) chapterTitle = `Capítulo ${chapters.length + 1}`;

    chapters.push({
      index: chapters.length,
      href: item.href,
      title: chapterTitle,
      titleInBody,
      html: body.innerHTML,
      chars: Math.max(1, text.length)
    });
    allText += ` ${text.slice(0, 12000)}`;
    if (allText.length > 40000) allText = allText.slice(0, 40000);
  }

  if (!chapters.length) throw new Error('Nenhum texto legível foi encontrado neste EPUB.');

  const totalChars = chapters.reduce((sum, chapter) => sum + chapter.chars, 0);
  const language = metadataLanguage || guessLanguage(allText);

  return {
    title,
    author,
    language: SUPPORTED_LANGUAGES.includes(language) ? language : 'en',
    detectedLanguage: language,
    cover,
    chapters,
    totalChars,
    fileName
  };
}
