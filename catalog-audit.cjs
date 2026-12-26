
'use strict';

const { Anixart, DefaultResult } = require('anixapi');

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

  const ids = new Set();
  let totalFromApi = null;
  let pagesFromApi = null;
  let scanned = 0;
  let blogsReturned = 0;
  let missingIds = 0;
  let firstSample = [];
  let lastSample = [];

  for (let page = 1; page <= 2000; page++) {
    const response = await client.endpoints.channel.channels(page, {
      is_blog: false
    });

    if (response?.code !== 0 || !Array.isArray(response.content)) {
      throw new Error(`Ошибка страницы ${page}: ${response?.code}`);
    }

    if (page === 1) {
      totalFromApi = Number(response.total_count);
      pagesFromApi = Number(response.total_page_count);

      if (!Number.isFinite(totalFromApi) ||
          !Number.isFinite(pagesFromApi) ||
          pagesFromApi < 1) {
        throw new Error('API не вернул корректное количество каналов или страниц');
      }

      console.log(`Всего каналов по API: ${totalFromApi}`);
      console.log(`Всего страниц: ${pagesFromApi}`);

      firstSample = response.content.slice(0, 5);
    }

    for (const channel of response.content) {
      scanned++;

      const id = Number(channel?.id);

      if (!Number.isFinite(id)) {
        missingIds++;
        continue;
      }

      if (ids.has(String(id))) {
        console.warn(`Повторный ID: ${id}`);
      }

      ids.add(String(id));

      if (channel.is_blog === true) {
        blogsReturned++;
      }
    }

    lastSample = response.content.slice(-5);

    console.log(
      `Страница ${page}/${pagesFromApi}: ${response.content.length}; всего ${scanned}`
    );

    if (page >= pagesFromApi) break;

    if (response.content.length === 0) {
      throw new Error(`Неожиданно пустая страница ${page}`);
    }

    if (page === 2000) {
      throw new Error('Превышен предел страниц');
    }

    await sleep(250);
  }

  const result = {
    success:
      scanned === totalFromApi &&
      ids.size === totalFromApi &&
      blogsReturned === 0 &&
      missingIds === 0,
    totalFromApi,
    pagesFromApi,
    scanned,
    uniqueChannels: ids.size,
    blogsReturned,
    missingIds,
    firstSample,
    lastSample
  };

  console.log(
    'CATALOG_AUDIT_RESULT=' +
    JSON.stringify(result, null, 2)
  );

  if (!result.success) {
    throw new Error('Проверка полноты каталога не пройдена');
  }

  console.log('УСПЕХ: все страницы каталога проверены.');
  console.log('Существующая база проекта не изменялась.');
}

main().catch(error => {
  console.error('CATALOG_AUDIT_FAILED:', error);
  process.exitCode = 1;
});
