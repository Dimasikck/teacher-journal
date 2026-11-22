/**
 * HTTP-клиент к REST API сервера.
 * Все некритичные для офлайна запросы идут через очередь синхронизации (sync.js),
 * поэтому сюда попадают только «серверные» операции: PDF/XLSX, отчёты, бэкап.
 */

export function csrfToken() {
  const meta = document.querySelector('meta[name="csrf-token"]');
  return meta ? meta.content : '';
}

export function isOnline() {
  return navigator.onLine;
}

/** Дружелюбная ошибка для функций, которым нужна сеть. */
export function requireOnline(feature = 'Эта функция') {
  if (!isOnline()) {
    const err = new Error(`${feature} доступна только при подключении к интернету. ` +
      'Данные сохранены локально и будут синхронизированы автоматически.');
    err.offline = true;
    throw err;
  }
}

async function request(path, options = {}) {
  const opts = { credentials: 'same-origin', ...options };
  opts.headers = {
    Accept: 'application/json',
    'X-CSRFToken': csrfToken(),
    ...(opts.headers || {}),
  };
  if (opts.body && typeof opts.body !== 'string') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  let response;
  try {
    response = await fetch(path, opts);
  } catch (networkError) {
    const err = new Error('Нет соединения с сервером. Попробуйте позже.');
    err.offline = true;
    throw err;
  }
  if (response.status === 401 || response.status === 403) {
    const text = await response.text();
    if (text.includes('csrf') || response.status === 401) {
      // Сессия истекла или CSRF-токен протух — перезагружаем страницу на вход.
      window.location.href = '/auth/login';
    }
    const err = new Error('Недостаточно прав или требуется вход');
    err.status = response.status;
    throw err;
  }
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    const message = (data && data.error) || `Ошибка сервера (${response.status})`;
    const err = new Error(message);
    err.status = response.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export const apiGet = (path) => request(path);
export const apiPost = (path, body) => request(path, { method: 'POST', body });
export const apiPut = (path, body) => request(path, { method: 'PUT', body });
export const apiDelete = (path) => request(path, { method: 'DELETE' });

/** Скачивание файла (PDF/XLSX) через временный iframe/ссылку. */
export async function downloadFile(path, filename) {
  requireOnline('Скачивание файла');
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'X-CSRFToken': csrfToken() },
  });
  if (!response.ok) throw new Error(`Не удалось скачать файл (${response.status})`);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || path.split('/').pop();
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}