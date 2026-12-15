/* Dados de demonstração usados apenas com ?demo=1 (e nos testes visuais).
   Não interfere no uso normal do aplicativo. */

import { get, put } from './db.js';
import { parseEpub } from './epub.js';
import { primeTranslation, primeSentence } from './translate.js';

const BOOK_ID = 'demo-book';
const DAY = 24 * 60 * 60 * 1000;

const VOCAB = [
  {
    id: 'demo-vocab-1',
    word: 'lantern',
    display: 'lantern',
    lang: 'en',
    translation: 'lanterna',
    alternatives: [
      { pos: 'Substantivo', terms: ['lanterna', 'farol', 'luz'] },
      { pos: 'Verbo', terms: ['iluminar'] }
    ],
    context: 'The stranger set a small lantern on the table between them.',
    sentenceTranslation: 'O estranho colocou uma pequena lanterna na mesa entre eles.',
    chapterIndex: 1,
    chapterTitle: 'A Stranger at the Door',
    createdAt: Date.now() - 1000 * 60 * 60 * 26,
    srs: { state: 'new', due: Date.now(), interval: 0, ease: 2.5, reps: 0, lapses: 0, step: 0 }
  },
  {
    id: 'demo-vocab-2',
    word: 'harbour',
    display: 'harbour',
    lang: 'en',
    translation: 'porto',
    alternatives: [
      { pos: 'Substantivo', terms: ['porto', 'abrigo', 'ancoradouro'] }
    ],
    context: 'Every evening, when the tide pulled back from the harbour, Elias climbed the narrow path to the lighthouse on the cliff.',
    sentenceTranslation: 'Todas as tardes, quando a maré recuava do porto, Elias subia o caminho estreito até o farol no penhasco.',
    chapterIndex: 0,
    chapterTitle: 'The Light on the Cliff',
    createdAt: Date.now() - 1000 * 60 * 60 * 20,
    srs: {
      state: 'learning',
      due: Date.now() - 1000 * 60 * 4,
      interval: 0,
      ease: 2.5,
      reps: 2,
      lapses: 0,
      step: 0,
      lastReview: Date.now() - 1000 * 60 * 14
    }
  },
  {
    id: 'demo-vocab-3',
    word: 'stubborn',
    display: 'stubborn',
    lang: 'en',
    translation: 'teimoso',
    alternatives: [
      { pos: 'Adjetivo', terms: ['teimoso', 'obstinado', 'cabeçudo'] }
    ],
    context: '“You are stubborn,” his mother used to say.',
    sentenceTranslation: '“Você é teimoso”, sua mãe costumava dizer.',
    chapterIndex: 0,
    chapterTitle: 'The Light on the Cliff',
    createdAt: Date.now() - 1000 * 60 * 60 * 8,
    srs: {
      state: 'review',
      due: Date.now() - DAY * 2,
      interval: 6,
      ease: 2.6,
      reps: 5,
      lapses: 1,
      step: 0,
      lastReview: Date.now() - DAY * 8
    }
  },
  {
    id: 'demo-vocab-4',
    word: 'glimmer',
    display: 'glimmer',
    lang: 'en',
    translation: 'lampejo',
    alternatives: [
      { pos: 'Substantivo', terms: ['lampejo', 'brilho fraco', 'cintilação'] },
      { pos: 'Verbo', terms: ['cintilar', 'bruxulear'] }
    ],
    context: 'One autumn evening, a faint glimmer moved across the water, too steady to be a star.',
    sentenceTranslation: 'Certa noite de outono, um fraco lampejo se moveu sobre a água, estável demais para ser uma estrela.',
    chapterIndex: 0,
    chapterTitle: 'The Light on the Cliff',
    createdAt: Date.now() - 1000 * 60 * 60 * 3,
    srs: { state: 'new', due: Date.now() + DAY, interval: 0, ease: 2.5, reps: 0, lapses: 0, step: 0 }
  },
  {
    id: 'demo-vocab-5',
    word: 'ashore',
    display: 'ashore',
    lang: 'en',
    translation: 'em terra',
    alternatives: [
      { pos: 'Advérbio', terms: ['em terra', 'na costa', 'à praia'] }
    ],
    context: '“I came ashore because of your light,” the stranger said at last.',
    sentenceTranslation: '“Eu vim para terra por causa da sua luz”, disse o estranho por fim.',
    chapterIndex: 1,
    chapterTitle: 'A Stranger at the Door',
    createdAt: Date.now() - 1000 * 60 * 90,
    srs: {
      state: 'learning',
      due: Date.now() + 1000 * 60 * 10,
      interval: 0,
      ease: 2.5,
      reps: 1,
      lapses: 0,
      step: 1,
      lastReview: Date.now() - 1000 * 60 * 2
    }
  }
];

const HIGHLIGHTS = [
  { id: 'demo-hl-1', chapterIndex: 0, quote: 'a faint glimmer moved across the water', color: 'yellow' },
  { id: 'demo-hl-2', chapterIndex: 0, quote: 'Elias climbed the narrow path to the lighthouse', color: 'blue' },
  { id: 'demo-hl-3', chapterIndex: 1, quote: 'The stranger set a small lantern on the table between them.', color: 'green' }
];

function chapterText(html) {
  const node = document.createElement('div');
  node.innerHTML = html;
  return node.textContent;
}

function buildHighlight(parsed, fixture, now) {
  const chapter = parsed.chapters[fixture.chapterIndex];
  if (!chapter) return null;
  const text = chapterText(chapter.html);
  const start = text.indexOf(fixture.quote);
  if (start < 0) return null;
  const end = start + fixture.quote.length;
  return {
    id: fixture.id,
    bookId: BOOK_ID,
    bookTitle: parsed.title,
    language: parsed.language,
    chapterIndex: fixture.chapterIndex,
    chapterTitle: chapter.title,
    start,
    end,
    quote: fixture.quote,
    prefix: text.slice(Math.max(0, start - 40), start),
    suffix: text.slice(end, Math.min(text.length, end + 40)),
    color: fixture.color,
    createdAt: now - 1000 * 60 * 60 * 12
  };
}

export async function seedDemo() {
  const existing = await get('books', BOOK_ID);
  if (existing) return;

  const response = await fetch('exemplos/lantern-keeper.epub');
  if (!response.ok) throw new Error('Exemplo não encontrado');
  const parsed = await parseEpub(await response.arrayBuffer(), 'the-lantern-keeper.epub');
  const now = Date.now();

  await put('books', {
    id: BOOK_ID,
    title: parsed.title,
    author: parsed.author,
    language: parsed.language,
    cover: parsed.cover,
    fileName: 'the-lantern-keeper.epub',
    format: 'epub',
    chapterCount: parsed.chapters.length,
    totalChars: parsed.totalChars,
    addedAt: now - 1000 * 60 * 60 * 48,
    lastOpenedAt: now - 1000 * 60 * 5
  });

  await put('contents', {
    bookId: BOOK_ID,
    totalChars: parsed.totalChars,
    chapters: parsed.chapters
  });

  const chapters = parsed.chapters;
  const ratio = 0.34;
  const before = chapters[0]?.chars || 0;
  const current = chapters[1]?.chars || 1;
  const percent = ((before + current * ratio) / parsed.totalChars) * 100;

  await put('progress', {
    bookId: BOOK_ID,
    chapterIndex: 1,
    scrollRatio: ratio,
    percent,
    updatedAt: now
  });

  for (const item of VOCAB) {
    await put('vocab', {
      ...item,
      bookId: BOOK_ID,
      bookTitle: parsed.title,
      source: 'google',
      sentenceSource: 'google'
    });
  }

  for (const fixture of HIGHLIGHTS) {
    const record = buildHighlight(parsed, fixture, now);
    if (record) await put('highlights', record);
  }

  const fixtures = {
    lantern: {
      translation: 'lanterna',
      alternatives: [
        { pos: 'Substantivo', terms: ['lanterna', 'farol', 'luz'] },
        { pos: 'Verbo', terms: ['iluminar'] }
      ],
      source: 'google'
    },
    harbour: {
      translation: 'porto',
      alternatives: [{ pos: 'Substantivo', terms: ['porto', 'abrigo', 'ancoradouro'] }],
      source: 'google'
    },
    stubborn: {
      translation: 'teimoso',
      alternatives: [{ pos: 'Adjetivo', terms: ['teimoso', 'obstinado', 'cabeçudo'] }],
      source: 'google'
    },
    glimmer: {
      translation: 'lampejo',
      alternatives: [
        { pos: 'Substantivo', terms: ['lampejo', 'brilho fraco', 'cintilação'] },
        { pos: 'Verbo', terms: ['cintilar', 'bruxulear'] }
      ],
      source: 'google'
    },
    ashore: {
      translation: 'em terra',
      alternatives: [{ pos: 'Advérbio', terms: ['em terra', 'na costa', 'à praia'] }],
      source: 'google'
    }
  };

  for (const [word, value] of Object.entries(fixtures)) {
    await primeTranslation(word, 'en', value);
  }

  for (const item of VOCAB) {
    if (!item.sentenceTranslation) continue;
    await primeSentence(item.context, 'en', {
      translation: item.sentenceTranslation,
      source: 'google'
    });
  }
}
