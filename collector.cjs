'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Anixart, DefaultResult } = require('anixapi');

const CONFIG = {
  feedPages: 5,
  refreshSubscribersHours: 24,
  targetArticleId: 381235,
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
  if (value === null || value === undefined || value === '') {
    return null;
  }

  let normalized = value;

  if (typeof normalized === 'string' && /^\d+$/.test(normalized)) {
    normalized = Number(normalized);
  }

  if (typeof normalized === 'number') {
    // AniXart может возвращать Unix-время в секундах.
    if (Math.abs(normalized) < 1e12) {
      normalized *= 1000;
    }
  }

  const date = new Date(normalized);

  return Number.isNaN(date.getTime()) ? null : date;
}

function normalizeChannel(channel, article, old = {}) {
  const rawDate = article?.creation_date ?? article?.creationDate;
  const articleDate = validDate(rawDate);

  const subscriberCount = Number(
    channel?.subscriber_count ?? channel?.subscriberCount
  );

  const channelId = Number(channel?.id);

  return {
    id: channelId,
    title: String(
      channel?.title || old.title || `Канал ${channelId}`
    ),
    subscribers: Number.isFinite(subscriberCount)
      ? subscriberCount
      : Number(old.subscribers || 0),

    isBlog: Boolean(channel?.is_blog ?? channel?.isBlog),
    isDeleted: Boolean(channel?.is_deleted ?? channel?.isDeleted),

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

    // Не подменяем неизвестную дату текущим временем.
    lastArticleAt: articleDate
      ? articleDate.toISOString()
      : old.lastArticleAt || null,

    lastSeenAt: new Date().toISOString(),
    subscriberCheckedAt: old.subscriberCheckedAt || null,
  };
}

function isActive(channel, now) {
  const date = validDate(channel.lastArticleAt);
  if (!date) return false;

  const age = now - date.getTime();
  return age >= 0 && age <= CONFIG.activeDays * 24 * 60 * 60 * 1000;
}

async function collectFeed(client, channels) {
  let articlesRead = 0;
  let pagesRead = 0;
  const errors = [];

  for (let page = 1; page <= CONFIG.feedPages; page++) {
    try {

const response = await client.endpoints.feed.latestArticles(page);

if (response?.code !== 0 || !Array.isArray(response.content)) {
  throw new Error(
    `Некорректный ответ ленты: код ${response?.code}`
  );
}

const articles = response.content;

      if (!Array.isArray(articles)) {
        throw new Error('AniXart вернул неожиданный формат ленты');
      }

      pagesRead++;
      articlesRead += articles.length;

      for (const article of articles) {
        const channel = article?.channel;
        if (!channel || !Number.isFinite(Number(channel.id))) continue;

        const id = String(channel.id);
        const old = channels[id] || {};
        const fresh = normalizeChannel(channel, article, old);

        const oldDate = validDate(old.lastArticleAt);
        const newDate = validDate(fresh.lastArticleAt);

        // Не заменяем более свежую публикацию старой.
        if (oldDate && newDate && oldDate > newDate) {
          fresh.lastArticleAt = old.lastArticleAt;
        }

        channels[id] = {
          ...old,
          ...fresh,
          lastSeenAt: new Date().toISOString(),
        };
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

  return { articlesRead, pagesRead, errors };
}

async function refreshSubscribers(client, channels) {
  const now = Date.now();
  const interval = CONFIG.refreshSubscribersHours * 60 * 60 * 1000;

  const candidates = Object.values(channels)
    .filter(channel => {
      if (channel.isDeleted) return false;

      const checked = validDate(channel.subscriberCheckedAt);
      return !checked || now - checked.getTime() >= interval;
    })
    .sort((a, b) => {
      const aDate = validDate(a.subscriberCheckedAt)?.getTime() || 0;
      const bDate = validDate(b.subscriberCheckedAt)?.getTime() || 0;
      return aDate - bDate;
    })
    .slice(0, 25);

  let updated = 0;

  for (const old of candidates) {
    try {
      const channel = await client.getChannelById(Number(old.id));
      if (!channel) continue;

      const count = Number(channel.subscriberCount);

      channels[String(old.id)] = {
        ...old,
        title: String(channel.title || old.title),
        subscribers: Number.isFinite(count) ? count : old.subscribers,
        isBlog: Boolean(channel.isBlog),
        isDeleted: Boolean(channel.isDeleted),
        blogProfileId: Number(channel.blogProfileId || 0),
        articleCount: Number(channel.articleCount || old.articleCount),
        subscriberCheckedAt: new Date().toISOString(),
      };

      updated++;
    } catch (error) {
      // При ошибке не ставим отметку проверки:
      // канал можно будет повторить в следующем запуске.
      console.warn(`Не удалось обновить канал ${old.id}: ${error.message}`);
    }
  }

  return updated;
}

async function checkTargetArticle(client, channels) {
  try {
    const response = await client.endpoints.article.article(
      CONFIG.targetArticleId
    );

    if (response?.code !== 0 || !response.article) {
      throw new Error('Не удалось получить исходную запись.');
    }

    const article = response.article;
    const channel = article.channel;

    if (
      !channel ||
      !channel.is_blog ||
      Number(channel.blog_profile_id) !== CONFIG.targetProfileId
    ) {
      throw new Error('Запись не принадлежит указанному личному блогу.');
    }

    if (article.is_deleted) {
      throw new Error('Запись удалена.');
    }

    const blocks = article.payload?.blocks;

    if (!Array.isArray(blocks)) {
      throw new Error('Не удалось прочитать блоки исходной записи.');
    }

    const now = new Date();

    const top = Object.values(channels)
      .filter(item => !item.isDeleted && isActive(item, now))
      .sort((a, b) => b.subscribers - a.subscribers)
      .slice(0, 10);

    const lines = [
      'ТОП-10 активных каналов AniXart',
      `Обновлено: ${now.toLocaleString('ru-RU', {
        timeZone: 'Europe/Moscow'
      })}`,
      '',
      ...top.map((item, index) =>
        `${index + 1}. ${item.title} — ${
          Number(item.subscribers || 0).toLocaleString('ru-RU')
        } подписчиков`
      ),
    ];

    if (top.length === 0) {
      lines.push('Пока нет активных каналов.');
    }

    const text = lines.join('\n');

    const marker = 'ТОП-10 активных каналов AniXart\n';

    const existingIndex = blocks.findIndex(block =>
      block.type === 'paragraph' &&
      String(block.data?.text || '').startsWith(marker)
    );

    const newBlock = {
      id: existingIndex >= 0
        ? blocks[existingIndex].id
        : Math.random().toString(36).slice(2, 11),
      type: 'paragraph',
      name: 'paragraph',
      data: {
        text,
        text_length: text.length,
      },
    };

    const updatedBlocks = [...blocks];

    if (existingIndex >= 0) {
      updatedBlocks[existingIndex] = newBlock;
    } else {
      if (updatedBlocks.length >= 25) {
        throw new Error(
          'В записи уже 25 блоков. Нельзя безопасно добавить рейтинг.'
        );
      }

      updatedBlocks.push(newBlock);
    }

    const editResult = await client.endpoints.article.edit(
      CONFIG.targetArticleId,
      {
        is_signed: Boolean(article.is_signed),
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
      throw new Error(

        async function checkTargetArticle(client, channels) {
  try {
    const response = await client.endpoints.article.article(
      CONFIG.targetArticleId
    );

    if (response?.code !== 0 || !response.article) {
      throw new Error('Не удалось получить новую публикацию.');
    }

    const article = response.article;
    const channel = article.channel;

    if (!channel) {
      throw new Error('У публикации не найден канал.');
    }

    const isBlog = channel.is_blog ?? channel.isBlog;

    if (isBlog === true) {
      throw new Error('Эта публикация принадлежит личному блогу.');
    }

    if (isBlog !== false) {
      throw new Error(
        'AniXart не сообщил тип канала. Безопасное обновление отменено.'
      );
    }

    if (article.is_deleted) {
      throw new Error('Публикация удалена.');
    }

    return {
      checked: true,
      found: true,
      isOwnBlog: false,
      updated: false,
      targetArticleId: CONFIG.targetArticleId,
      targetChannelId: Number(channel.id),
      targetChannelTitle: String(channel.title || 'Без названия'),
      isBlog: false,
      message: 'Публикация проверена. Это обычный канал, обновление пока не выполнялось.',
    };
  } catch (error) {
    return {
      checked: false,
      found: false,
      isOwnBlog: false,
      updated: false,
      message: `Проверка новой публикации не удалась: ${error.message}`,
    };
  }
}
  
function renderPage(channels, state) {
  const now = new Date();
  const all = Object.values(channels);

  const active = all
    .filter(channel => !channel.isDeleted && isActive(channel, now))
    .sort((a, b) => b.subscribers - a.subscribers);

  const top = active.slice(0, 10);

  const rows = top.map((channel, index) => `
    <tr>
      <td class="rank">${index + 1}</td>
      <td>
        <a href="${escapeHtml(channel.channelUrl)}" target="_blank" rel="noopener">
          ${escapeHtml(channel.title)}
        </a>
        <div class="muted">ID: ${escapeHtml(channel.id)}</div>
      </td>
      <td class="number">${Number(channel.subscribers).toLocaleString('ru-RU')}</td>
      <td class="number">${Number(channel.articleCount).toLocaleString('ru-RU')}</td>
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
<title>AniXart — ТОП-10 активных каналов</title>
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
  <div class="subtitle">Самые популярные активные каналы</div>

  <section class="stats">
    <div class="stat">
      <strong>${top.length}</strong>
      <span>Каналов в рейтинге</span>
    </div>
    <div class="stat">
      <strong>${active.length}</strong>
      <span>Активных каналов</span>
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
    Активность: публикация за последние ${CONFIG.activeDays} дней.<br>
    Данные собираются автоматически из публичной ленты AniXart.
  </footer>
</main>
</body>
</html>`;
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

async function main() {
  ensureDirectories();

  const channels = readJson(CHANNELS_FILE, {});
  const state = readJson(STATE_FILE, {
    firstRunAt: new Date().toISOString(),
    lastRunAt: null,
    lastError: null,
    totalRuns: 0,
  });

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

    feedResult = await collectFeed(client, channels);
    refreshed = await refreshSubscribers(client, channels);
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

    if (targetCheck) {
      state.targetArticleCheck = targetCheck;
    }

    writeJson(CHANNELS_FILE, channels);
    writeJson(STATE_FILE, state);

    const html = renderPage(channels, state);
    fs.writeFileSync(path.join(DOCS_DIR, 'index.html'), html, 'utf8');

    writeJson(path.join(DOCS_DIR, 'channels.json'), channels);
    writeJson(path.join(DOCS_DIR, 'status.json'), state);
  }

  console.log('Сбор завершён.');
  console.log(`Прочитано публикаций: ${feedResult.articlesRead}`);
  console.log(`Обработано страниц: ${feedResult.pagesRead}`);
  console.log(`Обновлено каналов: ${refreshed}`);
  console.log(`Всего каналов в базе: ${Object.keys(channels).length}`);
  console.log(`Проверка записи ${CONFIG.targetArticleId}: ${
    targetCheck?.message || 'не выполнена'
  }`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
