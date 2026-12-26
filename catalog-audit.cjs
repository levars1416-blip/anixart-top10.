
'use strict';

const { Anixart, DefaultResult } = require('anixapi');

const PAGES = [0, 1, 2, 10, 50, 100, 127];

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
  console.log('Проверяем subscriber_count.');

  const all = [];
  const seen = new Set();

  for (const page of PAGES) {
    const response = await client.endpoints.channel.channels(
      page,
      { is_blog: false, sort: 1 }
    );

    if (response?.code !== DefaultResult.Ok) {
      throw new Error(`Ошибка API на странице ${page}: ${response?.code}`);
    }

    if (!Array.isArray(response.content)) {
      throw new Error(`Некорректный ответ на странице ${page}`);
    }

    const channels = response.content;

    for (const channel of channels) {
      if (channel?.id == null) continue;

      const id = String(channel.id);
      if (seen.has(id)) continue;

      seen.add(id);

      all.push({
        id: channel.id,
        title: channel.title ?? null,
        subscriber_count: channel.subscriber_count ?? null,
        fieldType: typeof channel.subscriber_count,
        is_blog: channel.is_blog ?? null
      });
    }

    console.log('PAGE_RESULT=' + JSON.stringify({
      page,
      received: channels.length,
      sample: channels.slice(0, 3).map(c => ({
        id: c.id,
        title: c.title,
        subscriber_count: c.subscriber_count ?? null,
        type: typeof c.subscriber_count
      }))
    }));
  }

  const valid = all.filter(c =>
    typeof c.subscriber_count === 'number' &&
    Number.isFinite(c.subscriber_count)
  );

  const missing = all.filter(c =>
    c.subscriber_count == null
  );

  const result = {
    pagesChecked: PAGES,
    uniqueChannels: all.length,
    withSubscriberCount: valid.length,
    missingSubscriberCount: missing.length,
    zeroSubscribers: valid.filter(c => c.subscriber_count === 0).length,
    minSubscribers: valid.length
      ? Math.min(...valid.map(c => c.subscriber_count))
      : null,
    maxSubscribers: valid.length
      ? Math.max(...valid.map(c => c.subscriber_count))
      : null,
    samples: all.slice(0, 15),
    missingSamples: missing.slice(0, 10)
  };

  console.log('\n========== SUBSCRIBER AUDIT ==========');
  console.log(JSON.stringify(result, null, 2));
  console.log('\nОсновная база и публикация не изменялись.');
}

main().catch(error => {
  console.error('SUBSCRIBER_AUDIT_FAILED:', error);
  process.exitCode = 1;
});
