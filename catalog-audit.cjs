'use strict';

const { Anixart, DefaultResult } = require('anixapi');

function inspectShape(value, depth = 0) {
  if (value === null) return null;

  if (Array.isArray(value)) {
    return {
      type: 'array',
      length: value.length,
      firstItemKeys:
        value.length && value[0] && typeof value[0] === 'object'
          ? Object.keys(value[0])
          : []
    };
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (depth >= 3) {
    return { type: 'object', keys: Object.keys(value) };
  }

  const result = {};

  for (const [key, item] of Object.entries(value)) {
    if (key === 'content') {
      result[key] = inspectShape(item, depth + 1);
    } else {
      result[key] = inspectShape(item, depth + 1);
    }
  }

  return result;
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
  console.log('Запрашиваю первую страницу каталога...');

  const response = await client.endpoints.channel.channels(1, {
    is_blog: false
  });

  console.log('API_RESPONSE_KEYS=' + JSON.stringify(
    Object.keys(response || {})
  ));

  console.log('API_RESPONSE_SHAPE=' + JSON.stringify(
    inspectShape(response),
    null,
    2
  ));

  console.log('API_RESPONSE_CODE=' + response?.code);
  console.log('CONTENT_IS_ARRAY=' + Array.isArray(response?.content));

  if (Array.isArray(response?.content)) {
    console.log('CHANNELS_ON_PAGE=' + response.content.length);

    console.log('CHANNEL_SAMPLE=' + JSON.stringify(
      response.content.slice(0, 3).map(channel => ({
        id: channel?.id,
        title: channel?.title,
        is_blog: channel?.is_blog,
        is_deleted: channel?.is_deleted
      })),
      null,
      2
    ));
  }

  console.log('CATALOG_DIAGNOSTIC_FINISHED');
  console.log('Существующая база проекта не изменялась.');
}

main().catch(error => {
  console.error('CATALOG_DIAGNOSTIC_FAILED:', error);
  process.exitCode = 1;
});
