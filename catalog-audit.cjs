'use strict';

const { Anixart, DefaultResult } = require('anixapi');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function scan(client, name, filter) {
  console.log(`\n=== ${name} ===`);

  const all = new Map();
  const pageStats = [];
  let stoppedAt = null;

  for (let page = 0; page <= 60; page++) {
    const response = await client.endpoints.channel.channels(page, filter);

    if (response?.code !== DefaultResult.Ok) {
      throw new Error(`${name}: ошибка API на странице ${page}: ${response?.code}`);
    }

    const content = Array.isArray(response.content) ? response.content : [];

    let duplicates = 0;

    for (const channel of content) {
      if (!channel?.id) continue;

      if (all.has(channel.id)) {
        duplicates++;
      } else {
        all.set(channel.id, channel);
      }
    }

    const stats = {
      page,
      currentPage: response.current_page,
      totalCount: response.total_count,
      totalPageCount: response.total_page_count,
      received: content.length,
      uniqueSoFar: all.size,
      duplicates,
      blogs: content.filter(x => x.is_blog === true).length,
      deleted: content.filter(x => x.is_deleted === true).length,
      firstId: content[0]?.id ?? null,
      lastId: content.at(-1)?.id ?? null
    };

    pageStats.push(stats);

    console.log(JSON.stringify(stats));

    if (content.length === 0) {
      stoppedAt = page;
      break;
    }

    if (content.length < 25) {
      stoppedAt = page;
      break;
    }

    await sleep(250);
  }

  const channels = [...all.values()];

  const summary = {
    name,
    pagesScanned: pageStats.length,
    stoppedAt,
    uniqueChannels: channels.length,
    blogs: channels.filter(x => x.is_blog === true).length,
    ordinaryChannels: channels.filter(x => x.is_blog === false).length,
    deleted: channels.filter(x => x.is_deleted === true).length,
    minId: Math.min(...all.keys()),
    maxId: Math.max(...all.keys())
  };

  console.log(`\n${name}_SUMMARY=${JSON.stringify(summary)}`);

  return { channels, pageStats, summary };
}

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

  const all = await scan(client, 'ALL_CHANNELS', {});
  const ordinary = await scan(client, 'ORDINARY_FILTER', {
    is_blog: false
  });

  const allIds = new Set(all.channels.map(x => x.id));
  const filteredIds = new Set(ordinary.channels.map(x => x.id));

  const missingFromFilter = all.channels
    .filter(x => x.is_blog === false && !filteredIds.has(x.id))
    .map(x => ({ id: x.id, title: x.title }));

  const unexpectedInFilter = ordinary.channels
    .filter(x => x.is_blog === true)
    .map(x => ({ id: x.id, title: x.title }));

  const comparison = {
    allUnique: allIds.size,
    ordinaryFilterUnique: filteredIds.size,
    ordinaryInAll: all.channels.filter(x => x.is_blog === false).length,
    blogsInAll: all.channels.filter(x => x.is_blog === true).length,
    missingFromFilterCount: missingFromFilter.length,
    missingFromFilterSample: missingFromFilter.slice(0, 20),
    unexpectedBlogsInFilter: unexpectedInFilter.length,
    unexpectedBlogsSample: unexpectedInFilter.slice(0, 20)
  };

  console.log('\n=== FINAL_COMPARISON ===');
  console.log('FINAL_COMPARISON=' + JSON.stringify(comparison, null, 2));
  console.log('\nАудит завершён. Основная база не изменялась.');
}

main().catch(error => {
  console.error('AUDIT_FAILED:', error);
  process.exitCode = 1;
});
