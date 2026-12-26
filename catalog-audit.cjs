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

  const tests = [
    { name: 'WITHOUT_FILTER', filter: {} },
    { name: 'WITHOUT_BLOGS', filter: { is_blog: false } }
  ];

  const results = {};

  for (const test of tests) {
    console.log(`\n=== ${test.name} ===`);

    results[test.name] = [];

    for (let page = 0; page <= 8; page++) {
      try {
        const response = await client.endpoints.channel.channels(
          page,
          test.filter
        );

        const content = Array.isArray(response?.content)
          ? response.content
          : [];

        const item = {
          requestedPage: page,
          code: response?.code,
          responseKeys: Object.keys(response || {}),
          currentPage: response?.current_page ?? null,
          totalCount: response?.total_count ?? null,
          totalPageCount: response?.total_page_count ?? null,
          channels: content.length,
          blogs: content.filter(x => x?.is_blog === true).length,
          deleted: content.filter(x => x?.is_deleted === true).length,
          ids: content.map(x => x?.id).filter(Boolean),
          sample: content.slice(0, 3).map(x => ({
            id: x?.id,
            title: x?.title,
            is_blog: x?.is_blog,
            is_deleted: x?.is_deleted
          }))
        };

        results[test.name].push(item);

        console.log(JSON.stringify({
          page: item.requestedPage,
          code: item.code,
          currentPage: item.currentPage,
          totalCount: item.totalCount,
          totalPageCount: item.totalPageCount,
          channels: item.channels,
          blogs: item.blogs,
          deleted: item.deleted,
          firstIds: item.ids.slice(0, 5)
        }));

      } catch (error) {
        console.log(JSON.stringify({
          requestedPage: page,
          error: error.message
        }));
      }

      await sleep(300);
    }
  }

  console.log('\n=== FULL_DIAGNOSTIC_RESULT ===');

  console.log(
    'CATALOG_PAGE_DIAGNOSTIC=' +
    JSON.stringify(results, null, 2)
  );

  console.log('\nДиагностика завершена.');
  console.log('Основная база проекта не изменялась.');
}

main().catch(error => {
  console.error('CATALOG_DIAGNOSTIC_FAILED:', error);
  process.exitCode = 1;
});
