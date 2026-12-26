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
  channelUrl: id => `https://anixart-app.com/channel/${id}`,
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

function formatNumber(value) {
  return Number(value).toLocaleString('ru-RU');
}

function makeEmbedBlock(id, embedData) {
  // generateEmbedData() в anixapi@0.4.4 возвращает IEmbedData напрямую,
  // а не API-обёртку вида { code, hash, ... }. ArticleBuilder принимает
  // этот объект целиком в поле data.
  return {
    id,
    type: 'embed',
    name: 'embed',
    data: embedData,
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
      const validCount =
        typeof count === 'number' &&
        Number.isFinite(count) &&
        count >= 0;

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

  const result = [...channels.values()];

  result.sort((a, b) =>
    (b.subscriber_count ?? -1) - (a.subscriber_count ?? -1) ||
    a.title.localeCompare(b.title, 'ru')
  );

  if (result.length === 0) {
    throw new Error('Каталог пуст.');
  }

  if (duplicateCount > 0) {
    throw new Error(`Обнаружены дубли каналов: ${duplicateCount}. Публикация отменена.`);
  }

  if (missingCount > 0) {
    throw new Error(
      `У ${missingCount} каналов отсутствует корректное число подписчиков. Публикация отменена.`
    );
  }

  const activeChannels = result.filter(channel => !channel.is_deleted);
  const totalSubscribers = activeChannels.reduce(
    (sum, channel) => sum + channel.subscriber_count,
    0
  );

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

  if (channel.is_blog !== false) {
    throw new Error('Целевой канал не подтверждён как обычный канал.');
  }

  if (article.is_deleted === true) {
    throw new Error('Целевая публикация удалена.');
  }

  if (!Array.isArray(article.payload?.blocks)) {
    throw new Error('Не удалось прочитать исходные блоки публикации.');
  }

  const top = database.channels
    .filter(item => item.is_deleted !== true)
    .sort((a, b) => b.subscriber_count - a.subscriber_count)
    .slice(0, 10);

  if (top.length !== 10) {
    throw new Error(`Для рейтинга найдено только ${top.length} каналов.`);
  }

  console.log('Получаем разрешение редактора для встроенных ссылок.');

  const ownerChannel = await client.getChannelById(CONFIG.targetChannelId);
  if (!ownerChannel) {
    throw new Error('Не удалось получить канал публикации.');
  }

  const mediaToken = await ownerChannel.getMediaToken(false, true);
  if (!mediaToken) {
    throw new Error('AniXart не выдал токен редактора.');
  }

  const now = new Date();
  const dateText = now.toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow',
    dateStyle: 'long',
    timeStyle: 'short',
  });

  // 5 информационных блоков + 10 подписей + 10 embed-карточек = 25.
  const blocks = [
    makeHeader('t10h00001', '🏆 ТОП-10 каналов AniXart'),
    makeParagraph(
      't10r00001',
      'Рейтинг всех обычных каналов AniXart по числу подписчиков.'
    ),
    makeParagraph('t10r00002', `🕒 Обновлено: ${dateText}`),
    makeParagraph(
      't10r00003',
      `📚 Обычных каналов: ${formatNumber(database.activeChannels)}\n` +
      `👥 Суммарное число подписчиков: ${formatNumber(database.totalSubscribers)}`
    ),
    makeHeader('t10h00002', 'Лидеры рейтинга'),
  ];

  console.log('Создаём встроенные карточки каналов.');

  for (let index = 0; index < top.length; index++) {
    const item = top[index];
    const medals = ['🥇', '🥈', '🥉'];
    const medal = medals[index] || '🏅';

    blocks.push(makeParagraph(
      `t10r${String(index + 1).padStart(5, '0')}`,
      `${medal} ${index + 1}. ${item.title}\n` +
      `Подписчиков: ${formatNumber(item.subscriber_count)}`
    ));

    // В anixapi@0.4.4 метод возвращает объект IEmbedData напрямую.
    // Не проверяем embed.code: такого поля у IEmbedData нет.
    const embedData = await client.endpoints.article.generateEmbedData(
      'link',
      mediaToken,
      item.channel_url
    );

    if (
      !embedData ||
      typeof embedData !== 'object' ||
      !embedData.hash ||
      !embedData.url
    ) {
      console.error(
        'EMBED_RESPONSE=' +
        JSON.stringify(embedData, (key, value) =>
          /token|password|authorization/i.test(key) ? '[REDACTED]' : value
        )
      );
      throw new Error(
        `AniXart не вернул корректные данные встроенной карточки «${item.title}».`
      );
    }

    blocks.push(makeEmbedBlock(
      `t10e${String(index + 1).padStart(5, '0')}`,
      embedData
    ));

    console.log(`Карточка ${index + 1}/10 подготовлена: ${item.title}`);
    await sleep(150);
  }

  if (blocks.length !== CONFIG.maxArticleBlocks) {
    throw new Error(
      `Внутренняя ошибка: подготовлено ${blocks.length} блоков вместо ${CONFIG.maxArticleBlocks}.`
    );
  }

  const preparedEmbeds = blocks.filter(block => block.type === 'embed');
  if (preparedEmbeds.length !== 10) {
    throw new Error(
      `Подготовлено встроенных карточек: ${preparedEmbeds.length}, ожидалось 10.`
    );
  }

  // Финальная проверка структуры до отправки запроса на редактирование.
  for (const block of preparedEmbeds) {
    if (!block.data || !block.data.hash || !block.data.url) {
      throw new Error(`Встроенная карточка ${block.id} имеет неполные данные.`);
    }
  }

  console.log('Подготовлено ровно 25 блоков. Отправляем замену публикации.');

  const editResult = await client.endpoints.article.edit(
    CONFIG.targetArticleId,
    {
      is_signed: article.is_signed === true,
      repost_article_id: article.repost_article?.id ?? null,
      payload: {
        time: Date.now(),
        version: article.payload.version || '2.29.0-rc.1',
        blocks,
        block_count: blocks.length,
      },
    }
  );

  if (editResult?.code !== DefaultResult.Ok) {
    throw new Error(`AniXart отклонил обновление. Код: ${editResult?.code}`);
  }

  console.log('Запрос принят. Перечитываем публикацию для проверки.');

  const verification = await client.endpoints.article.article(CONFIG.targetArticleId);
  const savedArticle = verification?.article;
  const savedBlocks = savedArticle?.payload?.blocks;

  if (
    verification?.code !== DefaultResult.Ok ||
    !savedArticle ||
    Number(savedArticle.channel?.id) !== CONFIG.targetChannelId ||
    !Array.isArray(savedBlocks)
  ) {
    throw new Error('Не удалось подтвердить сохранённую публикацию.');
  }

  console.log('VERIFY_SNAPSHOT=' + JSON.stringify(
    savedBlocks.map(block => ({
      id: block?.id,
      type: block?.type,
      name: block?.name,
      data: block?.data,
    })),
    null,
    2
  ));

  if (savedBlocks.length !== blocks.length) {
    throw new Error(
      `Количество блоков после сохранения: ${savedBlocks.length}, ожидалось ${blocks.length}.`
    );
  }

  const savedJson = JSON.stringify(savedBlocks);
  const missingTitles = top.filter(item => !savedJson.includes(item.title));
  if (missingTitles.length) {
    throw new Error(
      `Не найдены названия каналов: ${missingTitles.map(item => item.title).join(', ')}.`
    );
  }

  const savedEmbeds = savedBlocks.filter(block => block?.type === 'embed');
  if (savedEmbeds.length !== 10) {
    throw new Error(
      `Сохранено встроенных карточек: ${savedEmbeds.length}, ожидалось 10.`
    );
  }

  const missingUrls = top.filter(item => !savedJson.includes(item.channel_url));
  if (missingUrls.length) {
    throw new Error(
      `Не найдены адреса ${missingUrls.length} встроенных карточек: ` +
      missingUrls.map(item => item.title).join(', ')
    );
  }

  if (!savedJson.includes('🏆 ТОП-10 каналов AniXart')) {
    throw new Error('Заголовок рейтинга не найден после сохранения.');
  }

  return {
    success: true,
    articleId: CONFIG.targetArticleId,
    blocks: savedBlocks.length,
    embeddedLinks: savedEmbeds.length,
    topCount: top.length,
    updatedAt: now.toISOString(),
  };
}

async function main() {
  const login = process.env.ANIXART_LOGIN;
  const password = process.env.ANIXART_PASSWORD;

  if (!login || !password) {
    throw new Error('Не заданы ANIXART_LOGIN и ANIXART_PASSWORD.');
  }

  const client = new Anixart();

  console.log('Входим в AniXart.');
  const loginCode = await client.login(login, password);

  if (loginCode !== DefaultResult.Ok) {
    throw new Error(`Ошибка авторизации: ${loginCode}`);
  }

  console.log('Авторизация успешна.');

  const database = await collectAllChannels(client);

  const outputDir = path.join(process.cwd(), 'data');
  fs.mkdirSync(outputDir, { recursive: true });

  const outputPath = path.join(outputDir, 'channel-subscribers.json');
  fs.writeFileSync(outputPath, JSON.stringify(database, null, 2), 'utf8');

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
    top10: database.channels
      .filter(item => item.is_deleted !== true)
      .slice(0, 10),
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
