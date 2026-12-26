
'use strict';

const { Anixart, DefaultResult } = require('anixapi');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const SORT_VALUES = [0, 1, 2, 3, 4, 5];
const PAGES_TO_CHECK = 4;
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
  console.log('Проверяем варианты сортировки каталога.');
  console.log(`Страниц на вариант: ${PAGES_TO_CHECK}`);

  const variants = [
    { name: 'DEFAULT', body: { is_blog: false } },
    ...SORT_VALUES.map(sort => ({
      name: `SORT_${sort}`,
      body: { is_blog: false, sort }
    }))
  ];

  const results = [];
  const baseline = new Set();

  for (const variant of variants) {
    const ids = new Set();
    let blogs = 0;
    let failed = false;
    let totalReceived = 0;

    console.log(`\n===== ${variant.name} =====`);

    for (let page = 0; page < PAGES_TO_CHECK; page++) {
      try {
        const response = await client.endpoints.channel.channels(
          page,
          variant.body
        );

        if (response?.code !== DefaultResult.Ok) {
          console.log(`PAGE_ERROR=${page}, CODE=${response?.code}`);
          failed = true;
          break;
        }

        if (!Array.isArray(response.content)) {
          throw new Error('Ответ не содержит массив content');
        }

        const content = response.content;
        totalReceived += content.length;

        for (const channel of content) {
          if (channel?.id == null) continue;

          ids.add(String(channel.id));

          if (channel.is_blog === true) blogs++;

          if (variant.name === 'DEFAULT') {
            baseline.add(String(channel.id));
          }
        }

        console.log('PAGE=' + JSON.stringify({
          page,
          received: content.length,
          totalCount: response.total_count,
          firstId: content[0]?.id ?? null,
          lastId: content.at(-1)?.id ?? null
        }));

        if (content.length === 0 || content.length < 25) break;

        await sleep(DELAY_MS);
      } catch (error) {
        console.log(`PAGE_ERROR=${page}: ${error.message}`);
        failed = true;
        break;
      }
    }

    const overlap = [...ids].filter(id => baseline.has(id)).length;

    const result = {
      variant: variant.name,
      requestedSort: variant.body.sort ?? null,
      received: totalReceived,
      uniqueIds: ids.size,
      blogs,
      ordinary: ids.size - blogs,
      overlapWithDefault: variant.name === 'DEFAULT' ? null : overlap,
      newComparedWithDefault: variant.name === 'DEFAULT'
        ? null
        : [...ids].filter(id => !baseline.has(id)).length,
      failed
    };

    results.push(result);
    console.log('VARIANT_RESULT=' + JSON.stringify(result));
  }

  console.log('\n========== FINAL SORT COMPARISON ==========');
  console.log(JSON.stringify(results, null, 2));
  console.log('\nОсновная база и публикация не изменялись.');
}

main().catch(error => {
  console.error('SORT_AUDIT_FAILED:', error);
  process.exitCode = 1;
});
