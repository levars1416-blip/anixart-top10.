'use strict';

const { Anixart, DefaultResult } = require('anixapi');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const MAX_PAGE = 300;
const PAGE_SIZE = 25;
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
  console.log('Начинаем сканирование обычных каналов.');
  console.log(`Диапазон страниц: 0–${MAX_PAGE}`);

  const channels = new Map();

  let duplicateCount = 0;
  let pagesScanned = 0;
  let stoppedReason = 'LIMIT_REACHED_NOT_COMPLETE';
  let lastPageCount = 0;

  for (let page = 0; page <= MAX_PAGE; page++) {
    const response = await client.endpoints.channel.channels(page, {
      is_blog: false
    });

    if (response?.code !== DefaultResult.Ok) {
      throw new Error(
        `Ошибка API на странице ${page}: ${response?.code}`
      );
    }

    if (!Array.isArray(response.content)) {
      throw new Error(
        `Некорректный ответ API на странице ${page}: content не является массивом`
      );
    }

    const content = response.content;
    let pageDuplicates = 0;

    for (const channel of content) {
      if (!channel || channel.id == null) continue;

      if (channels.has(channel.id)) {
        duplicateCount++;
        pageDuplicates++;
      } else {
        channels.set(channel.id, channel);
      }
    }

    pagesScanned++;
    lastPageCount = content.length;

    const stats = {
      page,
      currentPage: response.current_page,
      total_count: response.total_count,
      received: content.length,
      uniqueSoFar: channels.size,
      duplicates: pageDuplicates,
      firstId: content[0]?.id ?? null,
      lastId: content.at(-1)?.id ?? null
    };

    console.log('PAGE_STATS=' + JSON.stringify(stats));

    if (content.length === 0) {
      stoppedReason = 'EMPTY_PAGE';
      break;
    }

    if (content.length < PAGE_SIZE) {
      stoppedReason = 'SHORT_PAGE';
      break;
    }

    if (page < MAX_PAGE) {
      await sleep(DELAY_MS);
    }
  }

  const result = [...channels.values()];
  const ids = result
    .map(channel => Number(channel.id))
    .filter(Number.isFinite);

  const summary = {
    pagesScanned,
    uniqueChannels: result.length,
    blogs: result.filter(x => x.is_blog === true).length,
    ordinaryChannels: result.filter(x => x.is_blog === false).length,
    deleted: result.filter(x => x.is_deleted === true).length,
    stoppedReason,
    lastPageCount,
    duplicateCount,
    minId: ids.length ? Math.min(...ids) : null,
    maxId: ids.length ? Math.max(...ids) : null
  };

  console.log('\n========== FINAL SUMMARY ==========');
  console.log('FINAL_SUMMARY=' + JSON.stringify(summary, null, 2));

  if (stoppedReason === 'LIMIT_REACHED_NOT_COMPLETE') {
    console.log(
      'ВНИМАНИЕ: достигнут защитный предел. Полнота каталога НЕ подтверждена.'
    );
  } else {
    console.log(
      'Сканирование остановлено по размеру ответа API. Это ещё не абсолютная гарантия полноты каталога.'
    );
  }

  console.log('Основная база и публикация не изменялись.');
}

main().catch(error => {
  console.error('AUDIT_FAILED:', error);
  process.exitCode = 1;
});
