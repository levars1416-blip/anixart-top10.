
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Anixart, DefaultResult } = require('anixapi');

const SORT = 1;
const MAX_PAGES = 500;
const DELAY_MS = 200;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const login = process.env.ANIXART_LOGIN;
  const password = process.env.ANIXART_PASSWORD;

  if (!login || !password) {
    throw new Error('Не заданы ANIXART_LOGIN и ANIXART_PASSWORD');
  }

  const client = new Anixart();

  console.log('Вход в AniXart...');
  const loginCode = await client.login(login, password);

  if (loginCode !== DefaultResult.Ok) {
    throw new Error(`Ошибка авторизации: ${loginCode}`);
  }

  console.log('Авторизация успешна.');
  console.log('Начинаем полный сбор подписчиков.');

  const channels = new Map();
  let pagesScanned = 0;
  let received = 0;
  let duplicateCount = 0;
  let missingCount = 0;
  let stoppedReason = 'MAX_PAGES';

  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await client.endpoints.channel.channels(
      page,
      { is_blog: false, sort: SORT }
    );

    if (response?.code !== DefaultResult.Ok) {
      throw new Error(`Ошибка API на странице ${page}: ${response?.code}`);
    }

    if (!Array.isArray(response.content)) {
      throw new Error(`Некорректный ответ на странице ${page}`);
    }

    const content = response.content;
    pagesScanned++;
    received += content.length;

    for (const channel of content) {
      if (channel?.id == null || channel.is_blog === true) continue;

      const id = String(channel.id);

      if (channels.has(id)) {
        duplicateCount++;
        continue;
      }

      const count = channel.subscriber_count;

      if (typeof count !== 'number' ||
          !Number.isFinite(count) ||
          count < 0) {
        missingCount++;
      }

      channels.set(id, {
        id: channel.id,
        title: channel.title ?? '',
        subscriber_count:
          typeof count === 'number' && Number.isFinite(count)
            ? count
            : null
      });
    }

    console.log('PROGRESS=' + JSON.stringify({
      page,
      received: content.length,
      uniqueChannels: channels.size
    }));

    if (content.length === 0) {
      stoppedReason = 'EMPTY_PAGE';
      break;
    }

    if (content.length < 25) {
      stoppedReason = 'SHORT_PAGE';
      break;
    }

    await sleep(DELAY_MS);
  }

  const result = [...channels.values()];

  result.sort((a, b) =>
    (b.subscriber_count ?? -1) - (a.subscriber_count ?? -1) ||
    a.title.localeCompare(b.title, 'ru')
  );

  const output = {
    collectedAt: new Date().toISOString(),
    source: 'AniXart API',
    filter: {
      is_blog: false,
      sort: SORT
    },
    pagesScanned,
    received,
    uniqueChannels: result.length,
    duplicateCount,
    missingSubscriberCount: missingCount,
    stoppedReason,
    channels: result
  };

  const outputDir = path.join(process.cwd(), 'data');
  fs.mkdirSync(outputDir, { recursive: true });

  const outputPath = path.join(outputDir, 'channel-subscribers.json');

  fs.writeFileSync(
    outputPath,
    JSON.stringify(output, null, 2),
    'utf8'
  );

  console.log('\n========== COLLECTION RESULT ==========');
  console.log(JSON.stringify({
    pagesScanned,
    received,
    uniqueChannels: result.length,
    duplicateCount,
    missingSubscriberCount: missingCount,
    stoppedReason,
    file: 'data/channel-subscribers.json',
    top10: result.slice(0, 10)
  }, null, 2));

  if (result.length === 0) {
    throw new Error('Не удалось собрать ни одного канала');
  }

  if (missingCount > 0) {
    console.log('WARNING: Есть каналы без корректного subscriber_count.');
  }

  console.log('\nФайл с данными создан.');
  console.log('Основная база и публикация не изменялись.');
}

main().catch(error => {
  console.error('SUBSCRIBER_COLLECTION_FAILED:', error);
  process.exitCode = 1;
});
