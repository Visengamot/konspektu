'use strict';

const $ = (id) => document.getElementById(id);
const modal = $('modal');
const subjects = {
  'Алгоритмы': ['alg', 'green'], 'Линейная алгебра': ['math', 'blue'], 'Базы данных': ['data', 'amber'],
  'Физика': ['phys', 'lilac'], 'Английский язык': ['lang', 'peach']
};
const types = ['Конспект', 'Памятка', 'Практика'];
const statusLabels = { draft: 'Черновик', pending: 'На модерации', published: 'В каталоге', rejected: 'Отклонён', hidden: 'Скрыт по жалобе' };
const historyLabels = { approve: 'Материал одобрен', reject: 'Материал отклонён', keep: 'Жалоба рассмотрена: материал оставлен', hide: 'Жалоба рассмотрена: материал скрыт' };
const reportReasons = ['Ошибка в материале', 'Некорректное содержимое', 'Нарушение авторских прав', 'Персональные данные', 'Другое'];
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const maxPhotoSize = 5 * 1024 * 1024;
const materialFields = 'id,title,subject,kind,description,status,has_photo,vote_average,vote_count,created_at';
const privateMaterialFields = `${materialFields},author_id`;
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const normalize = (x) => x.trim().toLocaleLowerCase('ru').replace(/ё/g, 'е');
const normalizeSubject = (x) => x.trim().replace(/\s+/gu, ' ');
const plural = (n, forms) => forms[n % 100 >= 11 && n % 100 <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2];
const options = (values, placeholder) => (placeholder ? `<option value="">${esc(placeholder)}</option>` : '') + values.map((x) => `<option>${esc(x)}</option>`).join('');
const action = (cmd, label, id = '', cls = 'outline', symbol = '') => `<button type="button" class="btn ${cls}" data-action="${cmd}" data-id="${esc(id)}">${symbol ? icon(symbol) : ''}${esc(label)}</button>`;
const iconAction = (cmd, label, id, symbol) => `<button type="button" class="icon-btn" data-action="${cmd}" data-id="${esc(id)}" title="${esc(label)}" aria-label="${esc(label)}">${icon(symbol)}</button>`;
const empty = (msg, controls = '') => `<div class="empty"><p>${esc(msg)}</p>${controls}</div>`;
const row = (title, text, buttons = '', badge = '') => `<article class="row"><div><h3>${esc(title)}</h3><p>${esc(text)}</p>${badge}</div>${buttons ? `<div class="actions">${buttons}</div>` : ''}</article>`;
const badge = (status) => `<span class="badge ${status === 'draft' || status === 'pending' ? 'warning' : ['hidden', 'rejected'].includes(status) ? 'red' : ''}">${esc(statusLabels[status] || 'Статус неизвестен')}</span>`;
const time = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' });
const formatTime = (value) => { const parsed = Date.parse(value); return Number.isFinite(parsed) ? time.format(parsed) : ''; };
const browser = new URL(location.href);
const authErrorCode = browser.searchParams.get('error_code') || new URLSearchParams(browser.hash.slice(1)).get('error_code');
let api, session = null, profile = null, profileError = false, authReady = false, authBusy = false, authRevision = 0, authReload, lastUserId;
let view = 'catalog', modalRevision = 0, viewRevision = 0, catalogRevision = 0, previewRevision = 0;
let catalog = null, catalogError = false, catalogLoading = false, mine = [], moderation = [], reports = [], events = [];
let sectionState = 'idle', noticeTimer, photoURL, previewURL;
const isStudent = () => profile?.role === 'student';
const isModerator = () => profile?.role === 'moderator';
const isAnonymous = () => session?.user?.is_anonymous === true;
const availableSubjects = () => [...new Set([...Object.keys(subjects), ...(catalog || []).map((m) => m.subject)])];

function notify(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('toast').hidden = true; }, 5500);
}
function clearObjectUrls() {
  if (photoURL) URL.revokeObjectURL(photoURL);
  if (previewURL) URL.revokeObjectURL(previewURL);
  photoURL = previewURL = null;
  ++previewRevision;
}
function showDialog(title, content) {
  const ticket = ++modalRevision;
  clearObjectUrls();
  modal.innerHTML = `<div class="dialog-inner"><div class="dialog-heading"><h2 id="dialog-title">${esc(title)}</h2>${iconAction('close', 'Закрыть', '', 'close')}</div>${content}<p id="dialog-action-error" class="form-error" role="alert" hidden></p></div>`;
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
  return ticket;
}
function wipeDialog() {
  ++modalRevision;
  clearObjectUrls();
  modal.replaceChildren();
}
function closeDialog() {
  if (modal.open) modal.close();
  wipeDialog();
}
modal.addEventListener('close', () => { if (!modal.open) wipeDialog(); });

const config = window.KONSPEKTU_CONFIG;
function configured(input) {
  const key = input?.supabaseAnonKey;
  try {
    const url = new URL(input?.supabaseUrl);
    if (!(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash || url.pathname !== '/') return false;
    if (typeof key !== 'string') return false;
    if (/^sb_publishable_[\w-]+$/.test(key)) return true;
    const payload = key.split('.');
    return payload.length === 3 && JSON.parse(atob(payload[1].replace(/-/g, '+').replace(/_/g, '/'))).role === 'anon';
  } catch { return false; }
}
function connectionState() {
  $('mode-marker').textContent = !api ? 'Не подключено' : catalogError ? 'Нет связи' : catalog ? 'Онлайн-каталог' : 'Подключение';
  $('mode-description').textContent = !api ? 'Сетевой режим ещё не настроен' : 'Единый каталог · Вход для отправки материалов, оценок и жалоб';
  const warning = !api ? 'Для работы онлайн подключите проект Supabase в config.js. Демо-данные не загружаются.'
    : catalogError ? 'Не удалось загрузить каталог из общей базы. Проверьте подключение и повторите.'
    : profileError ? 'Не удалось загрузить профиль. Действия для авторизованных пользователей недоступны, пока профиль не проверен.' : '';
  $('connection-alert').textContent = warning;
  $('connection-alert').hidden = !warning;
}
async function result(request) {
  const { data, error } = await request;
  if (error) throw error;
  return data;
}
async function all(build) {
  const rows = [];
  // Stay below the default PostgREST row limit and order deterministically.
  for (let start = 0; ; start += 100) {
    const page = await result(build().order('id').range(start, start + 99));
    rows.push(...page);
    if (page.length < 100) return rows;
  }
}
async function refreshCatalog() {
  if (!api) return;
  const revision = ++catalogRevision;
  catalogLoading = true;
  catalogError = false;
  connectionState();
  renderCatalog();
  try {
    const rows = await all(() => api.from('materials').select(materialFields).eq('status', 'published'));
    if (revision === catalogRevision) catalog = rows;
  } catch {
    if (revision === catalogRevision) { catalog = null; catalogError = true; }
  } finally {
    if (revision === catalogRevision) { catalogLoading = false; connectionState(); renderCatalog(); }
  }
}
function setupFilters() {
  $('subject-filter').innerHTML = options(Object.keys(subjects), 'Все дисциплины');
  $('type-filter').innerHTML = options(types, 'Все типы');
}
function mergeFilter(node, values, placeholder) {
  const old = node.value;
  node.innerHTML = options(values, placeholder);
  if (values.includes(old)) node.value = old;
  return node.value;
}
function stats(m) { return { avg: Number(m.vote_average) || 0, count: Number(m.vote_count) || 0 }; }
function ratingText(m) { return stats(m).avg.toFixed(1).replace('.', ','); }
function card(m) {
  const [symbol, tone] = Object.hasOwn(subjects, m.subject) ? subjects[m.subject] : ['brand', 'green'];
  const { count } = stats(m);
  return `<article class="card" data-tone="${tone}" data-material="${esc(m.id)}"><div class="card-top"><span class="material-icon">${icon(symbol)}</span><div><div class="card-subject">${esc(m.subject)}</div><div class="card-type">${esc(m.kind)}</div></div><span class="card-num">${m.has_photo ? 'TXT + ФОТО' : 'TXT'}</span></div><h3>${esc(m.title)}</h3><p>${esc(m.description || 'Текст доступен в карточке материала.')}</p><div class="card-bottom"><span class="rating" aria-label="${count ? `${ratingText(m)} из 5, оценок: ${count}` : 'Ещё нет оценок'}">${icon('star')}${count ? `${ratingText(m)} <small>(${count})</small>` : '<small>Без оценок</small>'}</span>${action('open', 'Открыть', m.id)}${iconAction('download', `Скачать: ${m.title}`, m.id, 'download')}</div></article>`;
}
function renderCatalog() {
  const query = normalize($('search').value).split(/\s+/).filter(Boolean);
  const subject = mergeFilter($('subject-filter'), availableSubjects(), 'Все дисциплины');
  const kind = mergeFilter($('type-filter'), [...new Set([...types, ...(catalog || []).map((m) => m.kind)])], 'Все типы');
  const sort = $('sort').value;
  $('chips').innerHTML = ['', ...Object.keys(subjects)].map((s) => `<button type="button" class="chip ${s === subject ? 'active' : ''}" data-action="subject" data-id="${esc(s)}" aria-pressed="${s === subject}">${esc(s || 'Все темы')}</button>`).join('');
  $('match-count').textContent = '';
  if (!catalog) {
    $('cards').innerHTML = !api ? empty('Каталог станет доступен после подключения общей базы.', '<p><a href="https://visengamot.github.io/konspektu/">Перейти в офлайн-демо</a> (данные только в браузере)</p>') : catalogLoading ? empty('Загружаем материалы…') : empty('Каталог недоступен.', action('refresh-catalog', 'Повторить'));
    return;
  }
  const hits = catalog.filter((m) => (!subject || m.subject === subject) && (!kind || m.kind === kind) && query.every((word) => normalize([m.title, m.subject, m.kind, m.description].join(' ')).includes(word)));
  hits.sort((a, b) => sort === 'rating' ? stats(b).avg - stats(a).avg || Date.parse(b.created_at) - Date.parse(a.created_at) : sort === 'alpha' ? a.title.localeCompare(b.title, 'ru') : Date.parse(b.created_at) - Date.parse(a.created_at));
  $('match-count').textContent = `${hits.length} ${plural(hits.length, ['материал', 'материала', 'материалов'])}`;
  $('cards').innerHTML = hits.length ? hits.map(card).join('') : query.length || subject || kind ? empty('Ничего не найдено. Попробуйте другой запрос или снимите фильтры.', action('clear', 'Очистить фильтры')) : empty('Опубликованных материалов пока нет.');
}
function renderHeader() {
  $('auth-button').textContent = session ? 'Выйти' : 'Войти';
  $('auth-button').disabled = !api || !authReady || authBusy;
  $('student-start').hidden = !api || !authReady || !!session;
  $('student-start').disabled = authBusy;
  $('account').hidden = !session;
  $('account').textContent = isAnonymous() ? 'Студент · без регистрации (этот браузер)' : session ? `${profile?.display_name || session.user.email || 'Аккаунт'}${isModerator() ? ' · Модератор' : ''}` : '';
  document.querySelector('.nav [data-view="moderation"]').hidden = !isModerator();
  const add = document.querySelector('.header-actions [data-action="add"]');
  add.hidden = isModerator();
  add.disabled = !api || !authReady || authBusy || (!!session && !isStudent());
}
function renderView() {
  renderHeader();
  for (const name of ['catalog', 'mine', 'moderation']) $(name).hidden = name !== view;
  document.querySelectorAll('.nav [data-view]').forEach((btn) => {
    const active = btn.dataset.view === view;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
  });
  if (view === 'catalog') { renderCatalog(); return; }
  const controls = !api ? empty('Для просмотра нужно подключить общую базу.') : !authReady ? empty('Проверяем вход…') : !session ? empty('Чтобы увидеть свои материалы, начните как студент или войдите в аккаунт.', action('student', 'Попробовать без регистрации', '', 'primary') + action('auth', 'Войти')) : !profile ? empty('Проверяем профиль…', profileError ? action('retry-profile', 'Повторить загрузку профиля') : '') : sectionState === 'loading' ? empty('Загружаем данные…') : sectionState === 'error' ? empty('Не удалось загрузить данные.', action('refresh-view', 'Повторить')) : '';
  if (view === 'mine') {
    $('mine-list').innerHTML = controls || (mine.length ? mine.map((m) => row(m.title, `${m.subject} · ${m.kind}`, action('open', m.status === 'draft' ? 'Продолжить подачу' : 'Посмотреть', m.id), badge(m.status))).join('') : empty('Вы ещё ничего не добавляли. Нажмите «Добавить материал», чтобы отправить конспект на модерацию.'));
  } else {
    const pending = moderation.filter((m) => m.status === 'pending');
    const openReports = reports.filter((r) => r.status === 'open');
    const title = (id) => moderation.find((m) => m.id === id)?.title || 'Материал';
    $('pending-count').textContent = controls ? '' : pending.length;
    $('report-count').textContent = controls ? '' : openReports.length;
    $('pending-list').innerHTML = controls || (pending.length ? pending.map((m) => row(m.title, `${m.subject} · ${m.kind}`, action('open', 'Посмотреть', m.id) + action('approve', 'Одобрить', m.id, 'primary') + action('reject', 'Отклонить', m.id, 'outline danger'))).join('') : empty('Очередь пуста.'));
    $('report-list').innerHTML = controls ? '' : openReports.length ? openReports.map((r) => row(title(r.material_id), r.reason, action('open', 'Посмотреть', r.material_id) + action('keep', 'Оставить', r.id) + action('hide', 'Скрыть', r.id, 'outline danger'))).join('') : empty('Открытых жалоб нет.');
    $('history-list').innerHTML = controls ? '' : events.length ? events.map((x) => row(title(x.material_id), [historyLabels[x.action] || x.action, formatTime(x.created_at), x.note].filter(Boolean).join(' · '))).join('') : empty('Решений пока нет.');
  }
}
async function loadView() {
  const revision = ++viewRevision;
  const latestFirst = (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at);
  if (!api || view === 'catalog' || !session || !profile || (view === 'moderation' && !isModerator())) return;
  sectionState = 'loading';
  renderView();
  try {
    if (view === 'mine') {
      const own = await all(() => api.from('materials').select(privateMaterialFields).eq('author_id', session.user.id));
      if (revision === viewRevision) mine = own.sort(latestFirst);
    } else {
      const [materials, complaints, history] = await Promise.all([
        all(() => api.from('materials').select(privateMaterialFields).in('status', ['pending', 'published', 'rejected', 'hidden'])),
        all(() => api.from('reports').select('id,material_id,reason,status,created_at').eq('status', 'open')),
        all(() => api.from('moderation_events').select('id,material_id,action,note,created_at'))
      ]);
      if (revision === viewRevision) { moderation = materials.sort(latestFirst); reports = complaints.sort(latestFirst); events = history.sort(latestFirst); }
    }
    if (revision === viewRevision) sectionState = 'ready';
  } catch { if (revision === viewRevision) sectionState = 'error'; }
  if (revision === viewRevision) renderView();
}
function setView(next) {
  if (next === 'moderation' && !isModerator()) next = 'catalog';
  view = next;
  renderView();
  if (view === 'catalog') refreshCatalog(); else loadView();
  window.scrollTo({ top: 0 });
}
async function reloadProfile() {
  const revision = ++authRevision;
  profileError = false;
  if (!session) return;
  const lastRole = profile?.role;
  try {
    const loaded = await result(api.from('profiles').select('role,display_name').eq('id', session.user.id).single());
    if (revision !== authRevision) return;
    if (!['student', 'moderator'].includes(loaded?.role)) throw Error('profile');
    profile = loaded;
  } catch {
    if (revision !== authRevision) return;
    profile = null;
    profileError = true;
  }
  if (lastRole && lastRole !== profile?.role) closeDialog();
  if (view === 'moderation' && !isModerator()) view = 'catalog';
  connectionState();
  renderView();
  loadView();
}
function applySession(next) {
  session = next;
  authReady = true;
  const nextId = next?.user?.id || null;
  if (lastUserId === nextId) return;
  if (lastUserId !== undefined && lastUserId !== nextId) closeDialog();
  lastUserId = nextId;
  ++authRevision;
  ++viewRevision;
  profile = null;
  profileError = false;
  mine = []; moderation = []; reports = []; events = [];
  sectionState = 'idle';
  if (view === 'moderation') view = 'catalog';
  connectionState();
  renderView();
  clearTimeout(authReload);
  if (session) authReload = setTimeout(reloadProfile, 0); // Do not call Supabase APIs inside the auth callback.
}
function authForm(mode = 'signin') {
  if (!api || !authReady || authBusy || session) return;
  const signup = mode === 'signup';
  showDialog(signup ? 'Создать аккаунт' : 'Войти в КонспектУ', `<div class="auth-mode">${action('auth-mode', 'Вход', 'signin', signup ? 'outline' : 'primary')}${action('auth-mode', 'Регистрация', 'signup', signup ? 'primary' : 'outline')}</div><form class="form-grid" id="auth-form" data-mode="${mode}">${signup ? '<label class="field">Имя <input name="name" maxlength="80" autocomplete="nickname" required></label>' : ''}<label class="field">Электронная почта <input type="email" name="email" autocomplete="email" maxlength="254" required></label><label class="field">Пароль <input type="password" name="password" autocomplete="${signup ? 'new-password' : 'current-password'}" ${signup ? 'minlength="8"' : ''} required>${signup ? '<span class="form-help">Не менее 8 символов.</span>' : ''}</label><p class="form-error" role="alert"></p><div class="dialog-actions" style="margin-top:0"><button type="submit" class="btn primary">${signup ? 'Зарегистрироваться' : 'Войти'}</button></div></form>`);
}
function studentForm() {
  if (!api || !authReady || authBusy || session) return;
  showDialog('Попробовать без регистрации', `<p>Почта и пароль не нужны. Вы сможете отправлять конспекты на модерацию, оценивать материалы и сообщать о проблемах.</p><p class="subtext">Профиль сохранится в этом браузере. Если выйти, очистить данные сайта или закрыть приватное окно, восстановить доступ к своим материалам не получится.</p><form id="student-form"><p class="form-error" role="alert"></p><div class="dialog-actions" style="margin-top:0"><button type="submit" class="btn primary">Начать как студент</button>${action('auth', 'Войти в аккаунт')}</div></form>`);
}
function studentSignOutForm() {
  showDialog('Выйти из профиля студента?', `<p>Вернуться в этот профиль без почты или пароля не получится. Ваши материалы останутся в системе, но вы потеряете к ним доступ в разделе «Мои материалы».</p><form id="student-signout-form"><p class="form-error" role="alert"></p><div class="dialog-actions" style="margin-top:0"><button type="submit" class="btn outline danger">Выйти</button>${action('close', 'Остаться', '', 'primary')}</div></form>`);
}
function friendlyError(error, fallback) {
  if (error?.messageInApp) return error.messageInApp;
  const code = error?.code;
  if (code === 'anonymous_provider_disabled') return 'Вход без регистрации пока недоступен. Каталог можно читать без входа.';
  if (code === 'invalid_credentials') return 'Проверьте электронную почту и пароль.';
  if (code === 'email_not_confirmed') return 'Подтвердите электронную почту по ссылке в письме, затем войдите.';
  if (code === 'weak_password') return 'Выберите более надёжный пароль.';
  if (code === 'user_already_exists' || code === 'email_exists') return 'Не удалось зарегистрироваться. Если у вас уже есть аккаунт, войдите.';
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit' || error?.status === 429) return 'Слишком много попыток. Подождите и повторите.';
  if (code === '23505') return 'Такое действие уже было отправлено.';
  if (code === '42501') return 'Сервер не разрешил действие. Проверьте права и состояние материала.';
  if (code === 'PGRST116') return 'Материал недоступен или больше не опубликован.';
  return fallback;
}
const appError = (message) => Object.assign(new Error(message), { messageInApp: message });
async function submitAuth(form, values) {
  const email = values.email.trim();
  if (form.dataset.mode === 'signup') {
    const displayName = values.name.trim();
    if (!displayName) throw appError('Укажите имя.');
    const redirect = new URL(location.href);
    redirect.search = redirect.hash = '';
    const data = await result(api.auth.signUp({ email, password: values.password, options: { emailRedirectTo: redirect.href, data: { display_name: displayName } } }));
    if (data.session) {
      if (form.isConnected) closeDialog();
      notify('Вы вошли в КонспектУ.');
    } else if (form.isConnected) {
      showDialog('Проверьте почту', `<p>Если для адреса <strong>${esc(email)}</strong> доступна регистрация, мы отправили ссылку. Откройте её, чтобы подтвердить почту, затем при необходимости войдите.</p><div class="dialog-actions">${action('auth-mode', 'К форме входа', 'signin', 'primary')}</div>`);
    }
  } else {
    await result(api.auth.signInWithPassword({ email, password: values.password }));
    if (form.isConnected && modal.open) closeDialog();
    notify('Вы вошли в КонспектУ.');
  }
}

async function startStudent(form) {
  if (session) return;
  const data = await result(api.auth.signInAnonymously());
  if (!data?.session) throw appError('Не удалось открыть профиль студента. Попробуйте снова.');
  if (form.isConnected && modal.open) closeDialog();
  notify('Вы вошли как студент без регистрации.');
}
async function signOut() {
  await result(api.auth.signOut({ scope: 'local' }));
  notify('Вы вышли из профиля.');
}

async function getMaterial(id) {
  return result(api.from('materials').select(`${privateMaterialFields},content`).eq('id', id).single());
}
function photoFields() {
  return '<label class="field">Фото (необязательно) <span class="form-help">Одно изображение JPEG, PNG или WebP, до 5 МБ.</span><input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label><img class="material-photo" alt="Предпросмотр фотографии" data-preview hidden><div data-photo-recovery hidden><button type="button" class="btn outline" data-action="skip-photo">Продолжить без этого фото</button></div>';
}
function voteContent(m, ownVote) {
  const { count } = stats(m);
  const total = count ? `Средняя оценка: ${ratingText(m)} из 5 · ${count} ${plural(count, ['голос', 'голоса', 'голосов'])}.` : 'Оценок пока нет.';
  const stars = [1, 2, 3, 4, 5].map((n) => `<button type="button" class="star${n <= ownVote ? ' filled' : ''}" data-action="vote" data-id="${esc(m.id)}" data-vote="${n}" aria-pressed="${n === ownVote}" aria-label="Оценить на ${n} из 5">★</button>`).join('');
  return `<strong>Ваша оценка</strong><div class="stars" role="group" aria-label="Оценить от 1 до 5">${stars}</div><p class="vote-text" aria-live="polite">${total} ${ownVote ? `Ваша оценка: ${ownVote}/5. Её можно изменить.` : 'Один изменяемый голос на аккаунт.'}</p>`;
}
async function openItem(id) {
  const ticket = showDialog('Загружаем материал…', '<p class="form-message" role="status">Получаем актуальные данные из каталога.</p>');
  const m = await getMaterial(id);
  if (ticket !== modalRevision || !modal.open) return;
  const published = m.status === 'published';
  const ownDraft = m.status === 'draft' && m.author_id === session?.user?.id && isStudent();
  const hasVoting = published && isStudent();
  const current = showDialog(m.title, `<p class="subtext">${esc(m.subject)} · ${esc(m.kind)} · TXT ${published ? '' : badge(m.status)}</p><div class="note" tabindex="0" aria-label="Текст материала">${esc(m.content)}</div>${m.has_photo ? '<p id="photo-message" class="form-message" role="status">Загружаем фото…</p><img id="material-photo" class="material-photo" alt="Фото к конспекту" hidden>' : ''}<div class="dialog-actions">${action('download', 'Скачать TXT', m.id, 'primary', 'download')}${published && !session ? action('student', 'Попробовать без регистрации') + '<p class="form-help">Чтобы поставить оценку или пожаловаться, начните как студент.</p>' : ''}${hasVoting ? action('report', 'Пожаловаться', m.id, 'outline danger', 'flag') : ''}</div>${ownDraft ? `<form id="draft-form" class="form-grid" data-id="${esc(m.id)}" data-needs-photo="${m.has_photo}" style="margin-top:12px"><p class="form-help">Черновик пока виден только вам. ${m.has_photo ? 'При необходимости выберите фото заново; повторная загрузка не заменяет ранее сохранённое фото.' : ''}</p>${m.has_photo ? photoFields() : ''}<p class="form-error" role="alert"></p><div><button type="submit" class="btn primary">Отправить черновик на модерацию</button></div></form>` : ''}${hasVoting ? '<div id="vote-panel" class="vote-panel"><p>Загружаем вашу оценку…</p></div>' : ''}`);
  if (m.has_photo) loadDetailPhoto(m.id, current, ownDraft);
  if (hasVoting) {
    try {
      const own = await result(api.from('votes').select('value').eq('material_id', m.id).eq('user_id', session.user.id).maybeSingle());
      if (current === modalRevision && modal.open) $('vote-panel').innerHTML = voteContent(m, Number(own?.value) || 0);
    } catch {
      if (current === modalRevision && modal.open) $('vote-panel').textContent = 'Не удалось получить вашу оценку. Откройте материал снова.';
    }
  }
}
async function loadDetailPhoto(id, ticket, ownDraft) {
  try {
    const headers = { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' };
    if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
    const response = await fetch(new URL('/functions/v1/read-material-photo', config.supabaseUrl), {
      method: 'POST', headers, cache: 'no-store', body: JSON.stringify({ material_id: id })
    });
    if (!response.ok) throw Error('photo');
    const file = await response.blob();
    if (ticket !== modalRevision || !modal.open) return;
    if (!photoTypes.has(file.type) || file.size < 1 || file.size > maxPhotoSize) throw Error('photo');
    photoURL = URL.createObjectURL(file);
    const image = $('material-photo');
    image.addEventListener('error', () => { image.hidden = true; if (image.isConnected) { $('photo-message').hidden = false; $('photo-message').textContent = 'Не удалось открыть фото.'; } }, { once: true });
    image.src = photoURL;
    image.hidden = false;
    $('photo-message').hidden = true;
  } catch {
    if (ticket === modalRevision && modal.open) $('photo-message').textContent = ownDraft ? 'Фото пока недоступно. При необходимости выберите его заново.' : 'Не удалось загрузить фото.';
  }
}
async function downloadItem(id) {
  const requester = session?.user?.id;
  const m = await getMaterial(id);
  if (requester !== session?.user?.id) return;
  const blob = new Blob(['\ufeff', m.content.replace(/\r?\n/g, '\r\n'), '\r\n'], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = (m.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' — ').replace(/[. ]+$/g, '').slice(0, 95) || 'Конспект') + '.txt';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function openAdd() {
  if (!session) { studentForm(); return; }
  if (!isStudent()) return;
  showDialog('Добавить материал', `<p class="subtext">После проверки материал появится в каталоге. Не добавляйте персональные данные и чужие работы.</p><form id="add-form" class="form-grid" style="margin-top:12px"><label class="field">Название <input name="title" required minlength="4" maxlength="80" placeholder="Например, Бинарный поиск: разбор"></label><div class="form-row"><label class="field">Дисциплина <input id="material-subject" name="subject" list="subject-suggestions" required autocomplete="off" aria-describedby="subject-help" placeholder="Например, История искусств"><span class="form-help" id="subject-help">Выберите из подсказок или введите свою (2–80 символов).</span></label><datalist id="subject-suggestions">${options(availableSubjects())}</datalist><label class="field">Тип<select name="kind" required>${options(types, 'Выберите тип')}</select></label></div><label class="field">Краткое описание <span class="form-help">Необязательно, до 160 символов.</span><input name="description" maxlength="160"></label><label class="field">Текст материала <span class="form-help">От 20 до 12 000 символов.</span><textarea name="content" required minlength="20" maxlength="12000" rows="5" placeholder="Вставьте текст своего конспекта"></textarea></label><label class="field">Или подставьте текст из файла <span class="form-help">Поддерживается .txt в UTF-8, до 64 КБ.</span><input id="import-txt" type="file" accept=".txt,text/plain"></label>${photoFields()}<p class="form-error" role="alert"></p><div class="dialog-actions" style="margin-top:0"><button type="submit" class="btn primary">Отправить на модерацию</button>${action('close', 'Отмена')}</div></form>`);
}
function validPhoto(file) {
  if (!file) return;
  if (!photoTypes.has(file.type) || file.size > maxPhotoSize || file.size === 0) throw appError('Выберите непустое фото в формате JPEG, PNG или WebP размером до 5 МБ.');
}
async function uploadPhoto(id, file) {
  const body = new FormData();
  body.append('material_id', id);
  body.append('photo', file);
  const response = await api.functions.invoke('upload-material-photo', { body });
  const status = response.error?.context?.status;
  if (status === 409) return; // Already uploaded; submit verifies the stored attachment on the server.
  if (response.error || response.data?.error) {
    if ([400, 413, 415, 422].includes(status)) throw appError('Сервер отклонил фото. Выберите корректное изображение JPEG, PNG или WebP размером до 5 МБ.');
    throw appError('Не удалось загрузить фото. Черновик сохранён; попробуйте снова.');
  }
}
async function completeDraft(id, file) {
  if (file) await uploadPhoto(id, file);
  try { await result(api.rpc('submit_material', { p_material_id: id })); }
  catch (error) {
    if (error?.code === '42501') throw error;
    throw appError('Не удалось отправить черновик. Если нужно, выберите фото снова, затем повторите подачу.');
  }
}
async function submitMaterial(form, values) {
  if (!isStudent()) return;
  if (form.dataset.photoInvalid) throw appError('Фото не прикреплено. Выберите другое изображение или нажмите «Продолжить без этого фото».');
  const file = form.elements.photo?.files[0];
  validPhoto(file);
  const ownerId = session.user.id;
  let id = form.dataset.id;
  if (form.id === 'add-form' && !id) {
    const title = values.title.trim(), content = values.content.trim(), description = values.description.trim();
    const subject = normalizeSubject(values.subject);
    const subjectLength = [...subject].length;
    if (subjectLength < 2 || subjectLength > 80) {
      form.elements.subject.focus();
      throw appError('Название дисциплины должно содержать от 2 до 80 символов.');
    }
    if (title.length < 4 || content.length < 20 || !types.includes(values.kind)) throw appError('Проверьте название, тип и длину текста.');
    try {
      id = await result(api.rpc('create_material', { p_title: title, p_subject: subject, p_kind: values.kind, p_description: description, p_content: content, p_has_photo: Boolean(file) }));
    } catch (error) {
      if (error?.code && error.code !== 'PGRST000') throw error;
      throw appError('Не удалось подтвердить создание черновика. Перед повторной попыткой проверьте раздел «Мои материалы».');
    }
    if (typeof id !== 'string' || !id) throw appError('Сервер не вернул черновик. Проверьте раздел «Мои материалы» перед повторной попыткой.');
    form.dataset.id = id;
    form.dataset.needsPhoto = String(Boolean(file));
    [...form.elements].filter((el) => el.name && el.name !== 'photo').forEach((el) => { el.disabled = true; });
  }
  if (ownerId !== session?.user?.id) return;
  try { await completeDraft(id, form.dataset.needsPhoto === 'true' ? file : undefined); }
  catch (error) {
    if (view === 'mine') loadView();
    if (!modal.open || !form.isConnected) notify('Не удалось отправить материал. Проверьте черновик в «Моих материалах».');
    throw error;
  }
  if (ownerId !== session?.user?.id) return;
  if (form.isConnected && modal.open) closeDialog();
  setView('mine');
  notify('Материал отправлен на модерацию.');
}
async function reportForm(id) {
  if (!isStudent()) return;
  const ticket = modalRevision;
  const m = await getMaterial(id);
  if (ticket !== modalRevision || !modal.open || m.status !== 'published') return;
  showDialog('Пожаловаться на материал', `<p class="subtext">${esc(m.title)}</p><form id="report-form" class="form-grid" style="margin-top:12px" data-id="${esc(id)}"><label class="field">Причина<select name="reason" required>${options(reportReasons, 'Выберите причину')}</select></label><label class="field">Комментарий <span class="form-help">Необязательно, до 300 символов.</span><textarea name="text" maxlength="300" rows="3"></textarea></label><p class="form-error" role="alert"></p><div class="dialog-actions" style="margin-top:0"><button type="submit" class="btn primary">Отправить жалобу</button>${action('open', 'Назад к материалу', id)}</div></form>`);
}
async function refreshRating(id, value, btn) {
  if (!isStudent() || !Number.isInteger(value) || value < 1 || value > 5) return;
  const ticket = modalRevision;
  const panel = btn.closest('.vote-panel');
  if (!panel) return;
  const buttons = [...panel.querySelectorAll('button')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const data = await result(api.rpc('set_vote', { p_material_id: id, p_value: value }));
    const changed = Array.isArray(data) ? data[0] : data;
    if (!changed) throw Error('rating');
    if (catalog) catalog = catalog.map((m) => m.id === id ? { ...m, ...changed } : m);
    renderCatalog();
    if (ticket === modalRevision && modal.open) {
      panel.innerHTML = voteContent({ id, ...changed }, value);
      panel.querySelector(`[data-vote="${value}"]`).focus({ preventScroll: true });
    }
  } finally { buttons.forEach((b) => { b.disabled = false; }); }
}
function decisionForm(id, cmd) {
  if (!isModerator()) return;
  const materialAction = cmd === 'approve' || cmd === 'reject';
  const row = (materialAction ? moderation : reports).find((x) => x.id === id);
  if (!row) return;
  const title = materialAction ? row.title : (moderation.find((x) => x.id === row.material_id)?.title || 'Материал');
  const labels = { approve: 'Одобрить материал', reject: 'Отклонить материал', keep: 'Оставить материал', hide: 'Скрыть материал' };
  showDialog(labels[cmd] + '?', `<p class="subtext">${esc(title)}</p><form id="decision-form" class="form-grid" style="margin-top:12px" data-id="${esc(id)}" data-decision="${cmd}"><label class="field">${cmd === 'reject' ? 'Причина отклонения' : 'Комментарий (необязательно)'}<textarea name="note" ${cmd === 'reject' ? 'required' : ''} maxlength="1000" rows="3"></textarea></label><p class="form-error" role="alert"></p><div class="dialog-actions" style="margin-top:0"><button type="submit" class="btn primary">${labels[cmd]}</button>${action('close', 'Отмена')}</div></form>`);
}

async function submitDecision(form, values) {
  if (!isModerator()) return;
  const cmd = form.dataset.decision, id = form.dataset.id, note = values.note.trim();
  if (cmd === 'reject' && !note) throw appError('Укажите причину отклонения.');
  const materialAction = cmd === 'approve' || cmd === 'reject';
  await result(api.rpc(materialAction ? 'moderate_material' : 'resolve_report', {
    [materialAction ? 'p_material_id' : 'p_report_id']: id, p_action: cmd, p_note: note || null
  }));
  if (form.isConnected && modal.open) closeDialog();
  await Promise.all([loadView(), refreshCatalog()]);
  notify(`${historyLabels[cmd]}.`);
}
modal.addEventListener('change', async ({ target }) => {
  if (target.id !== 'import-txt' && target.name !== 'photo') return;
  const file = target.files[0], form = target.form;
  if (!form || form.dataset.busy) return;
  const error = form.querySelector('.form-error');
  error.textContent = '';
  if (target.name === 'photo') {
    const preview = form.querySelector('[data-preview]');
    const recovery = form.querySelector('[data-photo-recovery]');
    delete form.dataset.photoInvalid;
    recovery.hidden = true;
    const revision = ++previewRevision;
    if (previewURL) URL.revokeObjectURL(previewURL);
    previewURL = null;
    preview.hidden = true;
    preview.removeAttribute('src');
    if (!file) return;
    try {
      validPhoto(file);
      previewURL = URL.createObjectURL(file);
      preview.src = previewURL;
      await preview.decode();
      if (revision === previewRevision) preview.hidden = false;
    } catch (err) {
      if (revision !== previewRevision) return;
      if (previewURL) URL.revokeObjectURL(previewURL);
      previewURL = null;
      preview.removeAttribute('src');
      error.textContent = friendlyError(err, 'Не удалось открыть изображение. Выберите другое фото.');
      target.value = '';
      form.dataset.photoInvalid = '1';
      recovery.hidden = false;
    }
    return;
  }
  if (!file) return;
  try {
    if (!/\.txt$/i.test(file.name) || file.size > 65536) throw appError('Выберите файл .txt размером до 64 КБ.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    if (text.length > 12000 || text.includes('\u0000')) throw Error('invalid text');
    if (form.isConnected && target.files[0] === file && !form.elements.content.disabled) form.elements.content.value = text;
  } catch (err) {
    if (form.isConnected && target.files[0] === file) {
      error.textContent = friendlyError(err, 'Нужен текст UTF-8 до 12 000 символов.');
      target.value = '';
    }
  }
});
modal.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  if (!api || form.dataset.busy) return;
  const errorNode = form.querySelector('.form-error');
  if (!errorNode) return;
  const isAuthForm = ['auth-form', 'student-form', 'student-signout-form'].includes(form.id);
  if (isAuthForm && authBusy) return;
  const values = Object.fromEntries(new FormData(form));
  const button = form.querySelector('[type="submit"]');
  if (isAuthForm) { authBusy = true; renderHeader(); }
  form.dataset.busy = '1';
  errorNode.textContent = '';
  button.disabled = true;
  try {
    if (form.id === 'auth-form') await submitAuth(form, values);
    if (form.id === 'student-form') await startStudent(form);
    if (form.id === 'student-signout-form' && isAnonymous()) await signOut();
    if (form.id === 'add-form' || form.id === 'draft-form') await submitMaterial(form, values);
    if (form.id === 'report-form' && isStudent()) {
      if (!reportReasons.includes(values.reason)) throw appError('Выберите причину жалобы.');
      const reason = [values.reason, values.text.trim()].filter(Boolean).join(': ');
      await result(api.rpc('report_material', { p_material_id: form.dataset.id, p_reason: reason }));
      if (form.isConnected && modal.open) closeDialog();
      notify('Жалоба отправлена модератору.');
    }
    if (form.id === 'decision-form') await submitDecision(form, values);
  } catch (err) {
    const message = friendlyError(err, isAuthForm ? 'Не удалось выполнить действие с профилем. Проверьте подключение и повторите.' : 'Не удалось отправить данные. Проверьте подключение и повторите.');
    if (form.isConnected && modal.open) errorNode.textContent = message;
  } finally {
    delete form.dataset.busy;
    button.disabled = false;
    if (isAuthForm) { authBusy = false; renderHeader(); }
  }
});
$('search').addEventListener('input', renderCatalog);
for (const id of ['subject-filter', 'type-filter', 'sort']) $(id).addEventListener('change', renderCatalog);
document.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action], button[data-view]');
  if (!btn || btn.disabled) return;
  if (btn.dataset.view) { setView(btn.dataset.view); return; }
  const { action: cmd, id } = btn.dataset;
  const ticket = modalRevision;
  const inlineError = modal.open ? $('dialog-action-error') : null;
  if (inlineError) inlineError.hidden = true;
  try {
    if (cmd === 'focus-search') { $('search').scrollIntoView({ block: 'center' }); $('search').focus({ preventScroll: true }); }
    if (cmd === 'subject') {
      $('subject-filter').value = id;
      renderCatalog();
      [...$('chips').children].find((x) => x.dataset.id === id)?.focus({ preventScroll: true });
    }
    if (cmd === 'clear') {
      for (const id of ['search', 'subject-filter', 'type-filter']) $(id).value = '';
      $('sort').value = 'recent'; renderCatalog(); $('search').focus();
    }
    if (cmd === 'close') closeDialog();
    if (cmd === 'skip-photo') {
      const form = btn.closest('form');
      delete form.dataset.photoInvalid;
      btn.parentElement.hidden = true;
      form.querySelector('.form-error').textContent = '';
    }
    if (cmd === 'open') await openItem(id);
    if (cmd === 'download') await downloadItem(id);
    if (cmd === 'add') openAdd();
    if (cmd === 'report') await reportForm(id);
    if (cmd === 'vote') await refreshRating(id, Number(btn.dataset.vote), btn);
    if (['approve', 'reject', 'keep', 'hide'].includes(cmd)) decisionForm(id, cmd);
    if (cmd === 'student') studentForm();
    if (cmd === 'auth-mode') authForm(id);
    if (cmd === 'auth' && !authBusy) {
      if (!session) authForm();
      else if (isAnonymous()) studentSignOutForm();
      else {
        authBusy = true;
        renderHeader();
        try { await signOut(); }
        finally { authBusy = false; renderHeader(); }
      }
    }
    if (cmd === 'refresh-catalog') await refreshCatalog();
    if (cmd === 'refresh-view') await loadView();
    if (cmd === 'retry-profile') await reloadProfile();
  } catch (err) {
    const message = friendlyError(err, 'Не удалось выполнить действие. Проверьте подключение и повторите.');
    if (cmd === 'open' && ticket + 1 === modalRevision && modal.open) showDialog('Материал недоступен', `<p>${esc(message)}</p>`);
    else if (inlineError?.isConnected && modal.open) { inlineError.textContent = message; inlineError.hidden = false; }
    else notify(message);
  }
});
setupFilters();
if (configured(config) && window.supabase?.createClient) {
  try {
    api = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, { auth: { detectSessionInUrl: true, persistSession: true, autoRefreshToken: true } });
    api.auth.onAuthStateChange((event, current) => {
      applySession(current);
      if (event === 'SIGNED_IN' && browser.hash.includes('type=signup')) notify('Почта подтверждена. Вы вошли в КонспектУ.');
    });
    if (authErrorCode) {
      notify('Ссылка подтверждения недействительна или истекла. Попробуйте войти или зарегистрироваться снова.');
      const clean = new URL(location.href);
      for (const field of ['error', 'error_code', 'error_description']) clean.searchParams.delete(field);
      if (new URLSearchParams(clean.hash.slice(1)).has('error_code')) clean.hash = '';
      history.replaceState(history.state, '', clean.href);
    }
    refreshCatalog();
  } catch { api = null; }
}
connectionState();
renderView();
