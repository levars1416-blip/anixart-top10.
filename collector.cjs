'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Anixart, DefaultResult } = require('anixapi');

const CONFIG = {
  feedPages: 5,
  refreshSubscribersHours: 0.083333, // примерно 5 минут
  subscribersPerRun: 10,
  processedArticleLimit: 10000,
  targetArticleId: 381235,
  targetChannelId: 22147,
};

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'data');
const DOCS_DIR = path.join(ROOT, 'docs');
const CHANNELS_FILE = path.join(DATA_DIR, 'channels.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

function ensureDirectories() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(DOCS_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temporary, file);
}

function validDate(value) {
  if (value === null || value === undefined || value === '') return null;

  let normalized = value;

  if (typeof normalized === 'string' && /^\d+$/.test(normalized)) {
    normalized = Number(normalized);
  }

  if (typeof normalized === 'number' && Math.abs(normalized) < 1e12) {
    normalized *= 1000;
  }

  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function normalizeChannel(channel, article, old = {}) {
  const rawDate = article?.creation_date ?? article?.creationDate;
  const articleDate = validDate(rawDate);
  const countValue = channel?.subscriber_count ?? channel?.subscriberCount;
  const subscriberCount = Number(countValue);
  const channelId = Number(channel?.id);

  return {
    id: channelId,
    title: String(channel?.title || old.title || `Канал ${channelId}`),
    subscribers: Number.isFinite(subscriberCount) && subscriberCount >= 0
      ? subscriberCount
      : Number(old.subscribers || 0),
    isBlog: false,
    isDeleted: (channel?.is_deleted ?? channel?.isDeleted) === true,
    blogProfileId: Number(
      channel?.blog_profile_id ?? channel?.blogProfileId ?? 0
    ),
    articleCount: Number(
      channel?.article_count ??
      channel?.articleCount ??
      old.articleCount ??
      0
    ),
    channelUrl: `https://anixart-app.com/channel/${channelId}`,
    lastArticleAt: articleDate
      ? articleDate.toISOString()
      : old.lastArticleAt || null,
    lastSeenAt: new Date().toISOString(),
    subscriberCheckedAt: old.subscriberCheckedAt || null,
  };
}

async function collectFeed(client, channels, state) {
  let articlesRead = 0;
  let pagesRead = 0;
  let newArticles = 0;
  let channelsUpdated = 0;
  let blogsSkipped = 0;
  const errors = [];

  const processed = new Set(
    Array.isArray(state.processedArticleIds)
      ? state.processedArticleIds.map(String)
      : []
  );

  const newlyProcessed = [];

  for (let page = 1; page <= CONFIG.feedPages; page++) {
    try {
      const response = await client.endpoints.feed.latestArticles(page);

      if (response?.code !== 0 || !Array.isArray(response.content)) {
        throw new Error(`Некорректный ответ ленты: код ${response?.code}`);
      }

      const articles = response.content;
      pagesRead++;
      articlesRead += articles.length;

      for (const article of articles) {
        const channel = article?.channel;
        const articleId = article?.id;

        if (!channel || !Number.isFinite(Number(channel.id))) continue;

        const channelId = String(channel.id);
        const blogValue = channel.is_blog ?? channel.isBlog;

        if (blogValue === true) {
          delete channels[channelId];
          blogsSkipped++;
          continue;
        }

        if (blogValue !== false) {
          console.warn(`Канал ${channelId}: тип неизвестен, пропускаем.`);
          continue;
        }

        if (articleId === null || articleId === undefined) {
          console.warn(`У публикации канала ${channelId} отсутствует ID.`);
          continue;
        }

        const id = String(articleId);

        // Уже обработанные публикации не запускают повторную обработку.
        if (processed.has(id)) continue;

        const old = channels[channelId] || {};
        const fresh = normalizeChannel(channel, article, old);

        const oldDate = validDate(old.lastArticleAt);
        const newDate = validDate(fresh.lastArticleAt);

        if (oldDate && newDate && oldDate > newDate) {
          fresh.lastArticleAt = old.lastArticleAt;
        }

        channels[channelId] = {
          ...old,
          ...fresh,
          isBlog: false,
          lastSeenAt: new Date().toISOString(),
        };

        processed.add(id);
        newlyProcessed.push(id);
        newArticles++;
        channelsUpdated++;
      }

      console.log(`Страница ${page}: получено ${articles.length} публикаций`);
      if (articles.length === 0) break;
    } catch (error) {
      const message = `Страница ${page}: ${error.message}`;
      errors.push(message);
      console.error(message);
      break;
    }
  }

  if (pagesRead === 0) {
    throw new Error('Не удалось прочитать ни одной страницы ленты');
  }

  // Храним ограниченную историю ID, чтобы state.json не рос бесконечно.
  const allIds = [
    ...newlyProcessed,
    ...(Array.isArray(state.processedArticleIds)
      ? state.processedArticleIds.map(String)
      : []),
  ];
  state.processedArticleIds = [...new Set(allIds)]
    .slice(0, CONFIG.processedArticleLimit);

  console.log(`Новых публикаций обработано: ${newArticles}`);
  console.log(`Обновлено записей каналов по новым публикациям: ${channelsUpdated}`);
  console.log(`Пропущено публикаций блогов: ${blogsSkipped}`);

  return {
    articlesRead,
    pagesRead,
    newArticles,
    channelsUpdated,
    blogsSkipped,
    errors,
  };
}

async function refreshSubscribers(client, channels) {
  const now = Date.now();
  const interval = CONFIG.refreshSubscribersHours * 60 * 60 * 1000;

  const candidates = Object.values(channels)
    .filter(channel => {
      if (channel.isDeleted === true || channel.isBlog === true) return false;
      const checked = validDate(channel.subscriberCheckedAt);
      return !checked || now - checked.getTime() >= interval;
    })
    .sort((a, b) => {
      const aDate = validDate(a.subscriberCheckedAt)?.getTime() || 0;
      const bDate = validDate(b.subscriberCheckedAt)?.getTime() || 0;
      return aDate - bDate;
    })
    .slice(0, CONFIG.subscribersPerRun);

  let updated = 0;

  for (const old of candidates) {
    try {
      const response = await client.endpoints.channel.channel(Number(old.id));

      if (response?.code !== 0 || !response.channel) {
        throw new Error(`API не вернул канал. Код: ${response?.code}`);
      }

      const channel = response.channel;
      const blogValue = channel.is_blog ?? channel.isBlog;

      if (blogValue === true) {
        delete channels[String(old.id)];
        console.log(`Канал ${old.id}: обнаружен блог, удалён из базы.`);
        updated++;
        continue;
      }

      if (blogValue !== false) {
        throw new Error('Не удалось определить тип канала.');
      }

      const countValue = channel.subscriber_count ?? channel.subscriberCount;

      if (countValue === undefined || countValue === null || countValue === '') {
        throw new Error('API не вернул число подписчиков.');
      }

      const count = Number(countValue);
      if (!Number.isFinite(count) || count < 0) {
        throw new Error(`Некорректное число подписчиков: ${countValue}`);
      }

      const deletedValue = channel.is_deleted ?? channel.isDeleted;

      channels[String(old.id)] = {
        ...old,
        title: String(channel.title || old.title || `Канал ${old.id}`),
        subscribers: count,
        isBlog: false,
        isDeleted: deletedValue === true,
        articleCount: Number(
          channel.article_count ??
          channel.articleCount ??
          old.articleCount ??
          0
        ),
        channelUrl: `https://anixart-app.com/channel/${old.id}`,
        subscriberCheckedAt: new Date().toISOString(),
      };

      updated++;
      console.log(
        `Канал ${old.id}: подписчиков ${count.toLocaleString('ru-RU')}`
      );
    } catch (error) {
      console.warn(`Не удалось обновить канал ${old.id}: ${error.message}`);
    }
  }

  return updated;
}

// Извлекает текст блока с учётом нескольких возможных форматов ответа API.
function getBlockText(block) {
  const candidates = [
    block?.data?.text,
    block?.data?.content,
    block?.text,
    block?.content,
  ];

  for (const value of candidates) {
    if (typeof value === 'string') return value.trim();
  }

  return '';
}

// Распознаёт автоматические блоки рейтинга по ID ИЛИ по их содержимому.
// Это важно: AniXart может изменить ID блока после сохранения.
function isRatingBlock(block) {
  const id = String(block?.id ?? '');
  const text = getBlockText(block);

  if (/^t10[hr]\d{5}$/i.test(id)) return true;
  if (text === '🏆 ТОП-10 каналов AniXart') return true;
  if (/^🕒\s*Обновлено\s*:/u.test(text)) return true;

  // Строка рейтинга: медаль, номер, название, разделитель и число подписчиков.
  return /^(?:🥇|🥈|🥉|🏅)\s*\d+\.\s*.+\s+—\s+[\d\s.,\u00A0]+\s+подписчик(?:а|ов)?$/u.test(text);
}

async function checkTargetArticle(client, channels) {
  try {
    const response = await client.endpoints.article.article(CONFIG.targetArticleId);

    if (response?.code !== 0 || !response.article) {
      throw new Error('Не удалось получить публикацию.');
    }

    const article = response.article;
    const channel = article.channel;

    if (!channel) throw new Error('У публикации не найден канал.');
    if (Number(channel.id) !== CONFIG.targetChannelId) {
      throw new Error('ID канала не совпадает. Обновление отменено.');
    }

    const blogValue = channel.is_blog ?? channel.isBlog;
    if (blogValue !== false) {
      throw new Error('Это не подтверждённый обычный канал.');
    }

    if (article.is_deleted === true || article.isDeleted === true) {
      throw new Error('Публикация удалена.');
    }

    const blocks = article.payload?.blocks;
    if (!Array.isArray(blocks)) {
      throw new Error('Не удалось прочитать блоки публикации.');
    }

    const now = new Date();

    const top = Object.values(channels)
      .filter(item => item.isBlog === false && item.isDeleted !== true)
      .sort((a, b) => Number(b.subscribers || 0) - Number(a.subscribers || 0))
      .slice(0, 10);

    const dateText = now.toLocaleString('ru-RU', {
      timeZone: 'Europe/Moscow',
    });

    const generatedBlocks = [
      {
        id: 't10h00001',
        type: 'paragraph',
        name: 'paragraph',
        data: {
          text: '🏆 ТОП-10 каналов AniXart',
          text_length: '🏆 ТОП-10 каналов AniXart'.length,
        },
      },
      {
        id: 't10r00001',
        type: 'paragraph',
        name: 'paragraph',
        data: {
          text: `🕒 Обновлено: ${dateText}`,
          text_length: `🕒 Обновлено: ${dateText}`.length,
        },
      },
      ...top.map((item, index) => {
        const medals = ['🥇', '🥈', '🥉'];
        const medal = medals[index] || '🏅';
        const text =
          `${medal} ${index + 1}. ${item.title} — ` +
          `${Number(item.subscribers || 0).toLocaleString('ru-RU')} подписчиков`;

        return {
          id: `t10r${String(index + 2).padStart(5, '0')}`,
          type: 'paragraph',
          name: 'paragraph',
          data: { text, text_length: text.length },
        };
      }),
    ];

    // Удаляем предыдущий рейтинг как по ID, так и по тексту.
    // Остальные блоки публикации, включая вступление пользователя, сохраняются.
    const preservedBlocks = blocks.filter(block => !isRatingBlock(block));
    const updatedBlocks = [...preservedBlocks, ...generatedBlocks];

    if (updatedBlocks.length > 25) {
      throw new Error(
        `Превышен лимит блоков AniXart: ${updatedBlocks.length} из 25. Исходное содержимое не изменено.`
      );
    }

    const editResult = await client.endpoints.article.edit(
      CONFIG.targetArticleId,
      {
        is_signed: article.is_signed === true,
        repost_article_id: article.repost_article?.id ?? null,
        payload: {
          time: Date.now(),
          version: article.payload.version || '2.29.0-rc.1',
          blocks: updatedBlocks,
          block_count: updatedBlocks.length,
        },
      }
    );

    if (editResult?.code !== 0) {
      throw new Error(`AniXart отклонил обновление. Код: ${editResult?.code}`);
    }

    const verification = await client.endpoints.article.article(CONFIG.targetArticleId);
    const savedArticle = verification?.article;

    if (
      verification?.code !== 0 ||
      !savedArticle ||
      Number(savedArticle.channel?.id) !== CONFIG.targetChannelId
    ) {
      throw new Error('Не удалось подтвердить сохранение публикации.');
    }

    const savedBlocks = savedArticle.payload?.blocks;
    if (!Array.isArray(savedBlocks)) {
      throw new Error('AniXart сохранил запрос, но блоки не удалось перечитать.');
    }

    // Сверяем текст каждого созданного блока, а не ID:
    // сервер может присвоить блокам другие идентификаторы.
    const savedTexts = savedBlocks.map(getBlockText);
    const missingTexts = generatedBlocks
      .map(block => String(block.data.text))
      .filter(expectedText => !savedTexts.includes(expectedText));

    if (missingTexts.length > 0) {
      throw new Error(
        `AniXart принял запрос, но проверка текста не пройдена: отсутствует ${missingTexts.length} блок(ов).`
      );
    }

    // Дополнительная защита от дублей: после сохранения должен остаться
    // ровно один заголовок автоматически создаваемого рейтинга.
    const savedRatingTitles = savedBlocks.filter(block =>
      getBlockText(block) === '🏆 ТОП-10 каналов AniXart'
    );

    if (savedRatingTitles.length !== 1) {
      throw new Error(
        `После сохранения найдено заголовков рейтинга: ${savedRatingTitles.length}, ожидался 1.`
      );
    }

    return {
      checked: true,
      found: true,
      updated: true,
      targetArticleId: CONFIG.targetArticleId,
      targetChannelId: CONFIG.targetChannelId,
      topCount: top.length,
      updatedAt: now.toISOString(),
      message: `ТОП-${top.length} каналов успешно опубликован и проверен.`,
    };
  } catch (error) {
    return {
      checked: false,
      found: false,
      updated: false,
      targetArticleId: CONFIG.targetArticleId,
      targetChannelId: CONFIG.targetChannelId,
      message: `Обновление публикации не удалось: ${error.message}`,
    };
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

function renderPage(channels, state) {
  const all = Object.values(channels);

  const ordinary = all
    .filter(channel => channel.isBlog === false && channel.isDeleted !== true)
    .sort((a, b) => Number(b.subscribers || 0) - Number(a.subscribers || 0));

  const top = ordinary.slice(0, 10);

  const rows = top.map((channel, index) => `
    <tr>
      <td class="rank">${index + 1}</td>
      <td>
        <a href="${escapeHtml(channel.channelUrl)}" target="_blank" rel="noopener">
          ${escapeHtml(channel.title)}
        </a>
        <div class="muted">ID: ${escapeHtml(channel.id)}</div>
      </td>
      <td class="number">${Number(channel.subscribers || 0).toLocaleString('ru-RU')}</td>
      <td class="number">${Number(channel.articleCount || 0).toLocaleString('ru-RU')}</td>
    </tr>
  `).join('');

  const errorText = state.lastError
    ? `<p class="warning">${escapeHtml(state.lastError)}</p>`
    : '';

  const updated = state.lastRunAt
    ? new Date(state.lastRunAt).toLocaleString('ru-RU', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Europe/Moscow',
      })
    : 'Пока не запускалось';

  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#111111">
<title>AniXart — ТОП-10 каналов</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#101010;color:#f3f3f3;font-family:Arial,sans-serif}
main{width:min(900px,94%);margin:40px auto}
h1{font-size:clamp(25px,5vw,38px);margin:0 0 8px}
.subtitle,.muted{color:#999}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:25px 0}
.stat{background:#1b1b1b;border:1px solid #303030;border-radius:14px;padding:16px}
.stat strong{display:block;font-size:25px;margin-bottom:5px}
.stat span{font-size:13px;color:#999}
.table-wrap{overflow-x:auto;background:#191919;border:1px solid #303030;border-radius:14px}
table{width:100%;border-collapse:collapse;min-width:500px}
th,td{text-align:left;padding:15px 12px;border-bottom:1px solid #303030}
th{font-size:12px;color:#999;font-weight:normal}
tr:last-child td{border-bottom:0}
a{color:#fff;text-decoration:none}
a:hover{color:#ff6b55}
.rank{font-weight:bold;color:#ff705e;width:45px}
.number{text-align:right;font-variant-numeric:tabular-nums}
.muted{font-size:12px;margin-top:5px}
.warning{color:#ff9b76}
footer{margin-top:25px;color:#777;font-size:12px;line-height:1.7}
@media(max-width:550px){
 main{margin:25px auto}
 .stats{gap:7px}
 .stat{padding:12px 9px}
 .stat strong{font-size:20px}
 .stat span{font-size:11px}
 th,td{padding:12px 9px}
}
</style>
</head>
<body>
<main>
  <h1>AniXart — ТОП-10</h1>
  <div class="subtitle">Самые популярные каналы по числу подписчиков</div>

  <section class="stats">
    <div class="stat">
      <strong>${top.length}</strong>
      <span>Каналов в рейтинге</span>
    </div>
    <div class="stat">
      <strong>${ordinary.length}</strong>
      <span>Обычных каналов в базе</span>
    </div>
    <div class="stat">
      <strong>${all.length}</strong>
      <span>Всего найдено</span>
    </div>
  </section>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Место</th>
          <th>Канал</th>
          <th style="text-align:right">Подписчики</th>
          <th style="text-align:right">Публикации</th>
        </tr>
      </thead>
      <tbody>
        ${rows || '<tr><td colspan="4">Пока нет данных. Дождитесь первого сбора.</td></tr>'}
      </tbody>
    </table>
  </div>

  ${errorText}

  <footer>
    Последнее обновление: ${escapeHtml(updated)}<br>
    В рейтинге участвуют все найденные обычные каналы, независимо от даты последней публикации.<br>
    Подписчики проверяются партиями при каждом запуске сборщика.<br>
    Данные собираются автоматически из публичной ленты AniXart.
  </footer>
</main>
</body>
</html>`;
}

async function main() {
  ensureDirectories();

  const channels = readJson(CHANNELS_FILE, {});
  const state = readJson(STATE_FILE, {
    firstRunAt: new Date().toISOString(),
    lastRunAt: null,
    lastError: null,
    totalRuns: 0,
    processedArticleIds: [],
  });

  if (!Array.isArray(state.processedArticleIds)) {
    state.processedArticleIds = [];
  }

  // Удаляем блоги, которые могли попасть в базу в старых запусках.
  for (const [id, channel] of Object.entries(channels)) {
    if (channel?.isBlog === true) {
      delete channels[id];
      console.log(`Старая запись блога ${id} удалена из базы.`);
    }
  }

  const client = new Anixart();
  const login = process.env.ANIXART_LOGIN;
  const password = process.env.ANIXART_PASSWORD;

  if (!login || !password) {
    throw new Error('Не заданы ANIXART_LOGIN и ANIXART_PASSWORD в GitHub Secrets');
  }

  console.log('Начинаю сбор данных AniXart...');

  let feedResult;
  let refreshed = 0;
  let targetCheck;

  try {
    console.log('Выполняю вход в AniXart...');
    const loginCode = await client.login(login, password);

    if (loginCode !== DefaultResult.Ok) {
      throw new Error(`Ошибка авторизации AniXart. Код: ${loginCode}`);
    }

    console.log('Авторизация AniXart успешна.');

    feedResult = await collectFeed(client, channels, state);
    refreshed = await refreshSubscribers(client, channels);

    // Пересчитываем и публикуем рейтинг после каждого успешного сбора.
    targetCheck = await checkTargetArticle(client, channels);

    state.lastError = feedResult.errors.length
      ? feedResult.errors.join(' | ')
      : null;
  } catch (error) {
    state.lastError = error.message;
    console.error('Ошибка сбора:', error);
    throw error;
  } finally {
    state.lastRunAt = new Date().toISOString();
    state.totalRuns = Number(state.totalRuns || 0) + 1;

    if (targetCheck) state.targetArticleCheck = targetCheck;

    writeJson(CHANNELS_FILE, channels);
    writeJson(STATE_FILE, state);

    const html = renderPage(channels, state);
    fs.writeFileSync(path.join(DOCS_DIR, 'index.html'), html, 'utf8');
    writeJson(path.join(DOCS_DIR, 'channels.json'), channels);
    writeJson(path.join(DOCS_DIR, 'status.json'), state);
  }

  console.log('Сбор завершён.');
  console.log(`Прочитано публикаций: ${feedResult.articlesRead}`);
  console.log(`Новых публикаций: ${feedResult.newArticles}`);
  console.log(`Обработано страниц: ${feedResult.pagesRead}`);
  console.log(`Проверено каналов по подписчикам: ${refreshed}`);
  console.log(`Всего каналов в базе: ${Object.keys(channels).length}`);
  console.log(`Проверка записи ${CONFIG.targetArticleId}: ${
    targetCheck?.message || 'не выполнена'
  }`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
