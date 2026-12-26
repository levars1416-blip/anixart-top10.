
'use strict';

const { Anixart, DefaultResult } = require('anixapi');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const SORT = 1;
const MAX_PAGES = 500;
const DELAY_MS = 250;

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
  console.log(`Полное сканирование каталога: sort=${SORT}`);

  const ids = new Set();
  let received = 0;
  let blogs = 0;
  let duplicateCount = 0;
  let pagesScanned = 0;
  let lastTotalCount = null;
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
    received += content.length;
    pagesScanned++;
    lastTotalCount = response.total_count ?? lastTotalCount;

    for (const channel of content) {
      if (channel?.id == null) continue;

      const id = String(channel.id);

      if (ids.has(id)) {
        duplicateCount++;
      } else {
        ids.add(id);
      }

      if (channel.is_blog === true) blogs++;
    }

    console.log('PAGE=' + JSON.stringify({
      page,
      received: content.length,
      uniqueSoFar: ids.size,
      totalCount: response.total_count ?? null,
      firstId: content[0]?.id ?? null,
      lastId: content.at(-1)?.id ?? null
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

  const result = {
    sort: SORT,
    pagesScanned,
    received,
    uniqueChannels: ids.size,
    duplicateCount,
    blogs,
    ordinaryChannels: ids.size - blogs,
    lastTotalCount,
    stoppedReason,
    minId: Math.min(...[...ids].map(Number)),
    maxId: Math.max(...[...ids].map(Number))
  };

  console.log('\n========== FULL SORT 1 RESULT ==========');
  console.log(JSON.stringify(result, null, 2));
  console.log('Основная база и публикация не изменялись.');
}

main().catch(error => {
  console.error('FULL_SORT_AUDIT_FAILED:', error);
  process.exitCode = 1;
});
