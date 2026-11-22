/**
 * Синхронизация с сервером.
 *
 * Каждое изменение сначала лежит в IndexedDB и в очереди outbox.
 * Очередь отправляется на POST /api/sync: при старте, при появлении сети,
 * периодически (каждые 60 с), по кнопке «Синхронизировать».
 *
 * Устойчивость:
 *  - запись удаляется из очереди только после подтверждения сервера,
 *    поэтому закрытие вкладки не теряет данные (повторная отправка идемпотентна);
 *  - при ошибке — экспоненциальная пауза и повтор;
 *  - изменения других устройств применяются к локальной базе (LWW на сервере).
 */

import * as db from './db.js';
import { apiGet, apiPost } from './api.js';
import { applyServerChanges, ENTITIES } from './store.js';
import { toast } from './ui.js';
import { fmtTime, parseISO } from './time.js';

let syncing = false;
let retryTimer = null;
let retryDelay = 5000;
const MAX_RETRY_DELAY = 5 * 60 * 1000;

const statusEl = () => document.getElementById('sync-status');

export async function initSync() {
  const button = statusEl();
  if (button) {
    button.addEventListener('click', () => runSync({ manual: true }));
  }
  window.addEventListener('online', () => {
    updateStatus();
    runSync();
  });
  window.addEventListener('offline', () => updateStatus());
  setInterval(() => runSync(), 60000);
  await updateStatus();
  runSync();
}

/** Текущее состояние для индикатора в шапке. */
export async function syncState() {
  const pending = await db.countOutbox();
  return {
    online: navigator.onLine,
    syncing,
    pending,
    lastSyncAt: await db.getMeta('lastSyncAt', null),
    lastError: await db.getMeta('lastSyncError', null),
  };
}

export async function updateStatus() {
  const state = await syncState();
  const el = statusEl();
  if (!el) return state;
  const label = el.querySelector('.sync-label');
  el.classList.remove('online', 'offline', 'syncing', 'error');

  if (state.syncing) {
    el.classList.add('syncing');
    label.textContent = 'Синхронизация…';
  } else if (!state.online) {
    el.classList.add('offline');
    label.textContent = state.pending
      ? `Офлайн · не отправлено: ${state.pending}` : 'Офлайн';
  } else if (state.lastError) {
    el.classList.add('error');
    label.textContent = 'Ошибка · Повторить';
  } else if (state.pending) {
    el.classList.add('online');
    label.textContent = `Не отправлено: ${state.pending}`;
  } else {
    el.classList.add('online');
    label.textContent = state.lastSyncAt
      ? `Онлайн · ${fmtTime(parseISO(state.lastSyncAt))}` : 'Онлайн';
  }
  return state;
}

/** Полная начальная синхронизация (после первого входа / смены устройства). */
async function initialSync() {
  const state = await apiGet('/api/sync/state');
  const grouped = {};
  for (const change of state.changes || []) {
    if (!ENTITIES.includes(change.entity)) continue;
    if (!grouped[change.entity]) grouped[change.entity] = [];
    grouped[change.entity].push(change);
  }
  for (const [entity, rows] of Object.entries(grouped)) {
    await db.putRecords(entity, rows);
  }
  await db.setMeta('lastSyncToken', state.token || 0);
  return (state.changes || []).length;
}

export async function runSync({ manual = false } = {}) {
  if (syncing) return false;
  if (!navigator.onLine) {
    if (manual) toast('Нет соединения. Изменения сохранены локально и будут отправлены позже.');
    await updateStatus();
    return false;
  }

  syncing = true;
  await updateStatus();
  try {
    let token = await db.getMeta('lastSyncToken', 0);
    let received = 0;

    if (!token) {
      received += await initialSync();
      token = await db.getMeta('lastSyncToken', 0);
    }

    const items = await db.allOutbox();
    const payload = {
      last_sync_token: token,
      changes: items.map(({ entity, op, id, payload: data, version, updated_at }) => ({
        entity, op, id, payload: data, version, updated_at,
      })),
    };

    const response = await apiPost('/api/sync', payload);

    // Очередь чистим только после подтверждения сервера (защита от потери данных).
    await db.removeOutbox(items.map((item) => item.qid));
    received += await applyServerChanges(response.changes || []);
    await db.setMeta('lastSyncToken', response.token || 0);
    await db.setMeta('lastSyncAt', response.server_time || new Date().toISOString());
    await db.setMeta('lastSyncError', null);
    retryDelay = 5000;

    const conflicts = (response.conflicts || []).length;
    if (manual) {
      toast(conflicts
        ? `Синхронизация завершена. Обновлено при синхронизации: ${conflicts} записей`
        : 'Синхронизация завершена', 'ok');
    } else if (conflicts) {
      toast(`Обновлено при синхронизации: ${conflicts} записей`);
    } else if (received > 0) {
      toast(`Получено обновлений: ${received}`);
    }
    window.dispatchEvent(new CustomEvent('data-synced', { detail: { received, conflicts } }));
  } catch (error) {
    await db.setMeta('lastSyncError', error.message || 'Ошибка синхронизации');
    if (manual) toast(`Ошибка синхронизации: ${error.message}`, 'error');
    scheduleRetry();
  } finally {
    syncing = false;
    await updateStatus();
  }
  return true;
}

/** Повтор с экспоненциальной паузой. */
function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    runSync();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, MAX_RETRY_DELAY);
}

/** Число неотправленных изменений (для страниц и отчётов). */
export async function pendingCount() {
  return db.countOutbox();
}