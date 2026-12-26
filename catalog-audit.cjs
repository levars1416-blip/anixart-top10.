'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Anixart, DefaultResult } = require('anixapi');

const CONFIG = {
  sort: 1,
  maxPages: 500,
  delayMs: 200,
  targetArticleId: 381235,
  targetChannelId: 22147,
  channelUrl: id => `https://anixart-app.com/channel/${id}`,
  timezone: 'Europe/Moscow',
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function formatNumber(value) {
  return Number(value).toLocaleString('ru-RU');
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeHtml(value) {
  return String(value)
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function normalizeText(value) {
  return decodeHtml(String(value))
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeParagraph(id, text) {
  return {
    id,
    type: 'paragraph',
    name: 'paragraph',
    data: { text, text_length: text.length },
  };
}

function makeHeader(id, text) {
  return {
    id,
    type: 'header',
    name: 'header',
    data: { text, text_length: text.length, level: 3 },
  };
}

async function collectAllChannels(client) {
  const channels = new Map();
  let pagesScanned = 0;
  let received = 0;
  let duplicateCount = 0;
  let missingCount = 0;
  let skippedCount = 0;
  let stoppedReason = 'MAX_PAGES';

  console.log('Начинаем полный сбор обычных каналов AniXart.');

  for (let page = 0; page < CONFIG.maxPages; page++) {
    const response = await client.endpoints.channel.channels(page, {
      is_blog: false,
      sort: CONFIG.sort,
    });

    if (response?.code !== DefaultResult.Ok) {
      throw new Error(`Ошибка API на странице ${page}: ${response?.code}`);
    }
    if (!Array.isArray(response.content)) {
      throw new Error(`Некорректный ответ API на странице ${page}.`);
    }

    const content = response.content;
    pagesScanned++;
    received += content.length;

    for (const channel of content) {
      if (!channel || channel.id == null || channel.is_blog !== false) {
        skippedCount++;
        continue;
      }

      const id = String(channel.id);
      if (channels.has(id)) {
        duplicateCount++;
        continue;
      }

      const count = channel.subscriber_count;
      const validCount = typeof count === 'number' && Number.isFinite(count) && count >= 0;
      if (!validCount) missingCount++;

      channels.set(id, {
        id: Number(channel.id),
        title: String(channel.title || `Канал ${id}`),
        subscriber_count: validCount ? count : null,
        is_blog: false,
        is_deleted: channel.is_deleted === true,
        channel_url: CONFIG.channelUrl(id),
      });
    }

    console.log('PROGRESS=' + JSON.stringify({
      page,
      received: content.length,
      uniqueChannels: channels.size,
    }));

    if (content.length === 0) {
      stoppedReason = 'EMPTY_PAGE';
      break;
    }
    if (content.length < 25) {
      stoppedReason = 'SHORT_PAGE';
      break;
    }

    await sleep(CONFIG.delayMs);
  }

  if (!['SHORT_PAGE', 'EMPTY_PAGE'].includes(stoppedReason)) {
    throw new Error(`Сбор не завершён корректно: ${stoppedReason}.`);
  }

  const result = [...channels.values()].sort((a, b) =>
    (b.subscriber_count ?? -1) - (a.subscriber_count ?? -1) ||
    a.title.localeCompare(b.title, 'ru')
  );

  if (result.length === 0) throw new Error('Каталог пуст.');
  if (duplicateCount > 0) {
    throw new Error(`Обнаружены дубли каналов: ${duplicateCount}. Публикация отменена.`);
  }
  if (missingCount > 0) {
    throw new Error(`У ${missingCount} каналов отсутствует корректное число подписчиков. Публикация отменена.`);
  }

  const activeChannels = result.filter(channel => !channel.is_deleted);
  const totalSubscribers = activeChannels.reduce((sum, channel) => sum + channel.subscriber_count, 0);
  if (!Number.isSafeInteger(totalSubscribers)) {
    throw new Error('Сумма подписчиков вышла за безопасный диапазон чисел.');
  }

  return {
    collectedAt: new Date().toISOString(),
    source: 'AniXart API',
    filter: { is_blog: false, sort: CONFIG.sort },
    pagesScanned,
    received,
    uniqueChannels: result.length,
    activeChannels: activeChannels.length,
    deletedChannels: result.length - activeChannels.length,
    duplicateCount,
    missingSubscriberCount: missingCount,
    skippedCount,
    stoppedReason,
    totalSubscribers,
    channels: result,
  };
}

function buildRankingBlocks(database) {
  const top = database.channels
    .filter(item => item.is_deleted !== true)
    .sort((a, b) => b.subscriber_count - a.subscriber_count)
    .slice(0, 10);

  if (top.length !== 10) throw new Error(`Для рейтинга найдено только ${top.length} каналов.`);

  const now = new Date();
  const dateText = now.toLocaleString('ru-RU', {
    timeZone: CONFIG.timezone,
    dateStyle: 'long',
    timeStyle: 'short',
  });

  const blocks = [
    makeHeader('t10h00001', '🏆 ТОП-10 каналов AniXart'),
    makeParagraph('t10r00001', 'Рейтинг всех обычных каналов AniXart по числу подписчиков.'),
    makeParagraph('t10r00002', `🕒 Обновлено: ${dateText}`),
    makeParagraph('t10r00003',
      `📚 Обычных каналов: ${formatNumber(database.activeChannels)}\n` +
      `👥 Суммарное число подписчиков: ${formatNumber(database.totalSubscribers)}`),
    makeHeader('t10h00002', 'Лидеры рейтинга'),
  ];

  const medals = ['🥇', '🥈', '🥉'];
  for (let index = 0; index < top.length; index++) {
    const item = top[index];
    const medal = medals[index] || '🏅';
    const linkedTitle = `<a href="${escapeHtml(item.channel_url)}">${escapeHtml(item.title)}</a>`;
    const text = `${medal} ${index + 1}. ${linkedTitle} — ${formatNumber(item.subscriber_count)} подписчиков`;
    blocks.push(makeParagraph(`t10r${String(index + 1).padStart(5, '0')}`, text));
  }

  return { blocks, top, now };
}

function extractAnchors(text) {
  const anchors = [];
  const source = String(text || '');
  const regex = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match;

  while ((match = regex.exec(source)) !== null) {
    const hrefMatch = match[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const href = hrefMatch ? decodeHtml(hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '') : '';
    const title = normalizeText(match[2]);
    anchors.push({ href, title });
  }

  return anchors;
}

function isExpectedChannelLink(anchor, item) {
  if (!anchor.href || !anchor.title) return false;

  let parsed;
  try {
    parsed = new URL(anchor.href);
  } catch {
    return false;
  }

  const allowedHost = parsed.hostname === 'anixart-app.com' || parsed.hostname === 'www.anixart-app.com';
  const pathHasChannelId = new RegExp(`(?:^|/)channel/${Number(item.id)}(?:/|$|[?#])`).test(parsed.pathname + parsed.search + parsed.hash);
  const titleMatches = anchor.title === normalizeText(item.title);

  return allowedHost && pathHasChannelId && titleMatches;
}

async function publishRanking(client, database) {
  console.log('Проверяем целевую публикацию.');
  const response = await client.endpoints.article.article(CONFIG.targetArticleId);
  if (response?.code !== DefaultResult.Ok || !response.article) {
    throw new Error('Не удалось получить целевую публикацию.');
  }

  const article = response.article;
  const channel = article.channel;
  if (!channel || Number(channel.id) !== CONFIG.targetChannelId) {
    throw new Error('ID канала целевой публикации не совпадает. Обновление отменено.');
  }
  if (channel.is_blog !== false) throw new Error('Целевой канал не подтверждён как обычный канал.');
  if (article.is_deleted === true) throw new Error('Целевая публикация удалена.');
  if (!Array.isArray(article.payload?.blocks)) throw new Error('Не удалось прочитать исходные блоки публикации.');

  const { blocks, top, now } = buildRankingBlocks(database);
  if (blocks.length > 25) throw new Error(`Подготовлено ${blocks.length} блоков; лимит библиотеки — 25.`);

  const linkedParagraphs = blocks.filter(block =>
    block.type === 'paragraph' && /<a\s+href=/i.test(block.data.text)
  );
  if (linkedParagraphs.length !== 10) {
    throw new Error(`Подготовлено ${linkedParagraphs.length} inline-ссылок вместо 10.`);
  }

  console.log('Подготовлено блоков:', blocks.length);
  console.log('Подготовлено inline-ссылок:', linkedParagraphs.length);
  console.log('Карточки embed не используются. Токен редактора не требуется.');
  console.log('Отправляем замену содержимого публикации.');

  const repost = article.repost_article;
  const repostArticleId = typeof repost === 'number' ? repost : (repost?.id ?? null);
  const editResult = await client.endpoints.article.edit(CONFIG.targetArticleId, {
    is_signed: article.is_signed === true,
    repost_article_id: repostArticleId,
    payload: {
      time: Date.now(),
      version: article.payload.version || '2.29.0-rc.1',
      blocks,
      block_count: blocks.length,
    },
  });

  if (editResult?.code !== DefaultResult.Ok) {
    throw new Error(`AniXart отклонил обновление. Код: ${editResult?.code}`);
  }

  console.log('Запрос принят. Перечитываем публикацию для проверки.');
  const verification = await client.endpoints.article.article(CONFIG.targetArticleId);
  const savedArticle = verification?.article;
  const savedBlocks = savedArticle?.payload?.blocks;

  if (verification?.code !== DefaultResult.Ok || !savedArticle ||
      Number(savedArticle.channel?.id) !== CONFIG.targetChannelId || !Array.isArray(savedBlocks)) {
    throw new Error('Не удалось подтвердить сохранённую публикацию.');
  }
  if (savedBlocks.length !== blocks.length) {
    throw new Error(`После сохранения найдено ${savedBlocks.length} блоков, ожидалось ${blocks.length}.`);
  }

  const savedTexts = savedBlocks
    .filter(block => block?.type === 'paragraph')
    .map(block => String(block?.data?.text || ''));
  const savedAnchors = savedTexts.flatMap(extractAnchors);

  // AniXart may normalize/serialize the anchor HTML differently on read-back.
  // Verify each visible channel title inside a real anchor and check its channel ID,
  // rather than comparing the entire href/title HTML string byte-for-byte.
  const missing = top.filter(item =>
    !savedAnchors.some(anchor => isExpectedChannelLink(anchor, item))
  );
  if (missing.length) {
    throw new Error(`После сохранения не подтверждены ссылки: ${missing.map(x => x.title).join(', ')}.`);
  }

  const allSavedText = savedBlocks.map(block => String(block?.data?.text || '')).join('\n');
  if (!allSavedText.includes('🏆 ТОП-10 каналов AniXart')) {
    throw new Error('Заголовок рейтинга не найден после сохранения.');
  }

  console.log('VERIFY_INLINE_LINKS=' + JSON.stringify(savedAnchors, null, 2));
  return {
    success: true,
    articleId: CONFIG.targetArticleId,
    blocks: savedBlocks.length,
    inlineLinks: savedAnchors.length,
    embedCards: 0,
    topCount: top.length,
    updatedAt: now.toISOString(),
  };
}

async function main() {
  const login = process.env.ANIXART_LOGIN;
  const password = process.env.ANIXART_PASSWORD;
  if (!login || !password) throw new Error('Не заданы ANIXART_LOGIN и ANIXART_PASSWORD.');

  const client = new Anixart();
  console.log('Входим в AniXart.');
  const loginCode = await client.login(login, password);
  if (loginCode !== DefaultResult.Ok) throw new Error(`Ошибка авторизации: ${loginCode}`);
  console.log('Авторизация успешна.');

  const database = await collectAllChannels(client);
  const outputDir = path.join(process.cwd(), 'data');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'channel-subscribers.json'), JSON.stringify(database, null, 2), 'utf8');

  console.log('\n========== DATABASE RESULT ==========');
  console.log(JSON.stringify({
    pagesScanned: database.pagesScanned,
    uniqueChannels: database.uniqueChannels,
    activeChannels: database.activeChannels,
    deletedChannels: database.deletedChannels,
    duplicateCount: database.duplicateCount,
    missingSubscriberCount: database.missingSubscriberCount,
    totalSubscribers: database.totalSubscribers,
    stoppedReason: database.stoppedReason,
    top10: database.channels.filter(item => item.is_deleted !== true).slice(0, 10),
  }, null, 2));

  const publication = await publishRanking(client, database);
  console.log('\n========== PUBLICATION VERIFIED ==========');
  console.log(JSON.stringify(publication, null, 2));
  console.log('\nПолный сбор и публикация завершены.');
}

main().catch(error => {
  console.error('ANIXART_UPDATE_FAILED:', error);
  process.exitCode = 1;
});
