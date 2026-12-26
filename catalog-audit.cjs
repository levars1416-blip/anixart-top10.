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
  maxArticleBlocks: 25,
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeParagraph(id, text) {
  return {
    id,
    type: 'paragraph',
    name: 'paragraph',
    data: {
      text,
      text_length: text.length,
    },
  };
}

function makeHeader(id, text) {
  return {
    id,
    type: 'header',
    name: 'header',
    data: {
      text,
      text_length: text.length,
      level: 3,
    },
  };
}

function formatNumber(value) {
  return Number(value).toLocaleString('ru-RU');
}

async function collectAllChannels(client) {
  const channels = new Map();

  let pagesScanned = 0;
  let received = 0;
  let duplicateCount = 0;
  let missingCount = 0;
  let skippedCount = 0;
  let stoppedReason = 'MAX_PAGES';

  console.log('Начинаем полный сбор каталога.');

  for (let page = 0; page < CONFIG.maxPages; page++) {
    const response = await client.endpoints.channel.channels(
      page,
      {
        is_blog: false,
        sort: CONFIG.sort,
      }
    );

    if (response?.code !== DefaultResult.Ok) {
      throw new Error(
        `Ошибка API на странице ${page}: ${response?.code}`
      );
    }

    if (!Array.isArray(response.content)) {
      throw new Error(
        `Некорректный ответ API на странице ${page}`
      );
    }

    const content = response.content;

    pagesScanned++;
    received += content.length;

    for (const channel of content) {
      if (
        !channel ||
        channel.id == null ||
        channel.is_blog !== false
      ) {
        skippedCount++;
        continue;
      }

      const id = String(channel.id);

      if (channels.has(id)) {
        duplicateCount++;
        continue;
      }

      const count = channel.subscriber_count;

      if (
        typeof count !== 'number' ||
        !Number.isFinite(count) ||
        count < 0
      ) {
        missingCount++;
      }

      channels.set(id, {
        id: Number(channel.id),
        title: String(channel.title || `Канал ${id}`),
        subscriber_count:
          typeof count === 'number' &&
          Number.isFinite(count) &&
          count >= 0
            ? count
            : null,
        is_blog: false,
        is_deleted: channel.is_deleted === true,
        channel_url:
          `https://anixart-app.com/channel/${id}`,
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

  if (
    stoppedReason !== 'SHORT_PAGE' &&
    stoppedReason !== 'EMPTY_PAGE'
  ) {
    throw new Error(
      `Сбор не завершён корректно: ${stoppedReason}`
    );
  }

  const result = [...channels.values()];

  result.sort((a, b) =>
    (b.subscriber_count ?? -1) -
      (a.subscriber_count ?? -1) ||
    a.title.localeCompare(b.title, 'ru')
  );

  if (result.length === 0) {
    throw new Error('Каталог пуст.');
  }

  if (duplicateCount > 0) {
    throw new Error(
      `Обнаружены дубли каналов: ${duplicateCount}. Публикация отменена.`
    );
  }

  if (missingCount > 0) {
    throw new Error(
      `У ${missingCount} каналов отсутствует корректное число подписчиков. Публикация отменена.`
    );
  }

  const activeChannels = result.filter(
    channel => channel.is_deleted !== true
  );

  const totalSubscribers = activeChannels.reduce(
    (sum, channel) => sum + channel.subscriber_count,
    0
  );

  if (!Number.isSafeInteger(totalSubscribers)) {
    throw new Error(
      'Сумма подписчиков вышла за безопасный диапазон чисел.'
    );
  }

  return {
    collectedAt: new Date().toISOString(),
    source: 'AniXart API',
    filter: {
      is_blog: false,
      sort: CONFIG.sort,
    },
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

async function publishRanking(client, database) {
  console.log('Проверяем целевую публикацию.');

  const response = await client.endpoints.article.article(
    CONFIG.targetArticleId
  );

  if (
    response?.code !== DefaultResult.Ok ||
    !response.article
  ) {
    throw new Error('Не удалось получить целевую публикацию.');
  }

  const article = response.article;
  const channel = article.channel;

  if (!channel) {
    throw new Error('У публикации отсутствует канал.');
  }

  if (Number(channel.id) !== CONFIG.targetChannelId) {
    throw new Error(
      'ID канала публикации не совпадает. Обновление отменено.'
    );
  }

  if (channel.is_blog !== false) {
    throw new Error(
      'Целевой канал не подтверждён как обычный канал.'
    );
  }

  if (article.is_deleted === true) {
    throw new Error('Целевая публикация удалена.');
  }

  if (!Array.isArray(article.payload?.blocks)) {
    throw new Error(
      'Не удалось прочитать исходные блоки публикации.'
    );
  }

  const activeChannels = database.channels
    .filter(channel => channel.is_deleted !== true)
    .sort((a, b) =>
      b.subscriber_count - a.subscriber_count
    );

  const top = activeChannels.slice(0, 10);

  if (top.length !== 10) {
    throw new Error(
      `Для рейтинга найдено только ${top.length} каналов.`
    );
  }

  const now = new Date();

  const dateText = now.toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow',
    dateStyle: 'long',
    timeStyle: 'short',
  });

  const blocks = [
    makeHeader(
      't10h00001',
      '🏆 ТОП-10 каналов AniXart'
    ),

    makeParagraph(
      't10r00001',
      'Рейтинг всех обычных каналов AniXart по числу подписчиков.'
    ),

    makeParagraph(
      't10r00002',
      `🕒 Обновлено: ${dateText}`
    ),

    makeParagraph(
      't10r00003',
      `📚 Обычных каналов в базе: ${formatNumber(database.activeChannels)}`
    ),

    makeParagraph(
      't10r00004',
      `👥 Суммарное число подписчиков: ${formatNumber(database.totalSubscribers)}`
    ),

    {
      id: 't10d00001',
      type: 'delimiter',
      name: 'delimiter',
      data: {},
    },

    makeHeader(
      't10h00002',
      'Лидеры рейтинга'
    ),

    ...top.map((item, index) => {
      const medals = ['🥇', '🥈', '🥉'];
      const medal = medals[index] || '🏅';

      const text =
        `${medal} ${index + 1}. ${item.title}\n` +
        `Подписчиков: ${formatNumber(item.subscriber_count)}\n` +
        `🔗 ${item.channel_url}`;

      return makeParagraph(
        `t10r${String(index + 3).padStart(5, '0')}`,
        text
      );
    }),
  ];

  if (blocks.length > CONFIG.maxArticleBlocks) {
    throw new Error(
      `Слишком много блоков: ${blocks.length} из ${CONFIG.maxArticleBlocks}.`
    );
  }

  console.log(`Подготовлено блоков: ${blocks.length}.`);
  console.log('Заменяем старое содержимое публикации.');

  const editResult = await client.endpoints.article.edit(
    CONFIG.targetArticleId,
    {
      is_signed: article.is_signed === true,
      repost_article_id:
        article.repost_article?.id ?? null,
      payload: {
        time: Date.now(),
        version:
          article.payload.version || '2.29.0-rc.1',
        blocks,
        block_count: blocks.length,
      },
    }
  );

  if (editResult?.code !== DefaultResult.Ok) {
    throw new Error(
      `AniXart отклонил обновление. Код: ${editResult?.code}`
    );
  }

  console.log('Запрос на обновление принят. Проверяем публикацию.');

  const verification =
    await client.endpoints.article.article(
      CONFIG.targetArticleId
    );

  const savedArticle = verification?.article;

  if (
    verification?.code !== DefaultResult.Ok ||
    !savedArticle ||
    Number(savedArticle.channel?.id) !== CONFIG.targetChannelId
  ) {
    throw new Error(
      'Не удалось подтвердить сохранение публикации.'
    );
  }

  const savedBlocks = savedArticle.payload?.blocks;

  if (!Array.isArray(savedBlocks)) {
    throw new Error(
      'Не удалось перечитать сохранённые блоки.'
    );
  }

  const savedTexts = savedBlocks.map(
    block => block?.data?.text
  );

  const expectedTexts = blocks.map(
    block => block?.data?.text
  );

  const missing = expectedTexts.filter(
    text => text && !savedTexts.includes(text)
  );

  if (missing.length > 0) {
    throw new Error(
      `Проверка не пройдена: отсутствует блоков ${missing.length}.`
    );
  }

  if (savedBlocks.length !== blocks.length) {
    throw new Error(
      `Проверка количества блоков не пройдена: ` +
      `${savedBlocks.length} вместо ${blocks.length}.`
    );
  }

  const titleCount = savedTexts.filter(
    text => text === '🏆 ТОП-10 каналов AniXart'
  ).length;

  if (titleCount !== 1) {
    throw new Error(
      `Найдено заголовков рейтинга: ${titleCount}, ожидался один.`
    );
  }

  return {
    success: true,
    articleId: CONFIG.targetArticleId,
    blocks: savedBlocks.length,
    topCount: top.length,
    updatedAt: now.toISOString(),
  };
}

async function main() {
  const login = process.env.ANIXART_LOGIN;
  const password = process.env.ANIXART_PASSWORD;

  if (!login || !password) {
    throw new Error(
      'Не заданы ANIXART_LOGIN и ANIXART_PASSWORD.'
    );
  }

  const client = new Anixart();

  console.log('Входим в AniXart.');

  const loginCode = await client.login(login, password);

  if (loginCode !== DefaultResult.Ok) {
    throw new Error(
      `Ошибка авторизации: ${loginCode}`
    );
  }

  console.log('Авторизация успешна.');

  const database = await collectAllChannels(client);

  const outputDir = path.join(process.cwd(), 'data');

  fs.mkdirSync(outputDir, { recursive: true });

  const outputPath = path.join(
    outputDir,
    'channel-subscribers.json'
  );

  fs.writeFileSync(
    outputPath,
    JSON.stringify(database, null, 2),
    'utf8'
  );

  console.log('\n========== DATABASE RESULT ==========');

  console.log(JSON.stringify({
    pagesScanned: database.pagesScanned,
    uniqueChannels: database.uniqueChannels,
    activeChannels: database.activeChannels,
    deletedChannels: database.deletedChannels,
    duplicateCount: database.duplicateCount,
    missingSubscriberCount:
      database.missingSubscriberCount,
    totalSubscribers: database.totalSubscribers,
    stoppedReason: database.stoppedReason,
    top10: database.channels
      .filter(channel => channel.is_deleted !== true)
      .slice(0, 10),
  }, null, 2));

  const publication = await publishRanking(
    client,
    database
  );

  console.log('\n========== PUBLICATION VERIFIED ==========');
  console.log(JSON.stringify(publication, null, 2));

  console.log('\nПолный сбор и публикация завершены.');
}

main().catch(error => {
  console.error('ANIXART_UPDATE_FAILED:', error);
  process.exitCode = 1;
});
