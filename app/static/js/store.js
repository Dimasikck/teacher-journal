/**
 * Локальное хранилище данных + доменная логика клиента.
 *
 * Все чтение/запись идут через IndexedDB (db.js), каждое изменение попадает
 * в очередь outbox и затем отправляется на сервер (sync.js).
 * Расчёт баланса, проверка пересечений и генерация серий дублируют серверную
 * логику (app/services.py), чтобы всё работало офлайн.
 */

import {
  allRecords, deleteRecordHard, getMeta, getRecord, putOutbox, putRecord, putRecords,
  setMeta,
} from './db.js';
import { nowISO, parseISO, toISO, zonedToUtc, keyToParts, dateKey, zonedParts,
  weekStartKey, shiftKey, keyMinutesToUtc } from './time.js';

export const ENTITIES = ['student', 'group', 'group_member', 'lesson', 'attendance',
  'payment', 'setting'];

export function uuid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/* ----------------------------- Настройки ----------------------------- */

let settingsCache = { ...(window.APP_SETTINGS || {}) };

export function getSettings() {
  return settingsCache;
}

export async function loadSettings() {
  const rows = await allRecords('setting');
  const merged = { ...(window.APP_SETTINGS || {}) };
  for (const row of rows) {
    if (row.deleted || !row.key) continue;
    try {
      merged[row.key] = JSON.parse(row.value);
    } catch (e) {
      merged[row.key] = row.value;
    }
  }
  settingsCache = merged;
  return merged;
}

export async function saveSettings(values) {
  const existing = (await allRecords('setting')).filter((r) => !r.deleted);
  for (const [key, value] of Object.entries(values)) {
    const previous = existing.find((r) => r.key === key);
    await saveEntity('setting', {
      id: previous ? previous.id : uuid(),
      key,
      value: JSON.stringify(value),
    });
  }
  settingsCache = { ...settingsCache, ...values };
  window.APP_SETTINGS = settingsCache;
  return settingsCache;
}

/* --------------------- Базовые операции с записями ------------------- */

/** Создать/обновить запись: локально + в очередь на синхронизацию. */
export async function saveEntity(entity, data, { op = 'upsert' } = {}) {
  const now = nowISO();
  const id = data.id || uuid();
  const existing = await getRecord(entity, id);
  const record = {
    ...data,
    id,
    created_at: (existing && existing.created_at) || data.created_at || now,
    updated_at: now,
    version: ((existing && existing.version) || 0) + 1,
    deleted: !!data.deleted,
  };
  await putRecord(entity, record);
  await putOutbox({
    qid: uuid(),
    entity,
    op,
    id,
    payload: record,
    version: record.version,
    updated_at: now,
    ts: Date.now(),
  });
  return record;
}

/** Мягкое удаление (tombstone), чтобы удаление разъехалось по устройствам. */
export async function removeEntity(entity, id) {
  const existing = await getRecord(entity, id);
  const now = nowISO();
  const record = {
    ...(existing || { id }),
    id,
    updated_at: now,
    version: ((existing && existing.version) || 0) + 1,
    deleted: true,
  };
  await putRecord(entity, record);
  await putOutbox({
    qid: uuid(),
    entity,
    op: 'delete',
    id,
    payload: record,
    version: record.version,
    updated_at: now,
    ts: Date.now(),
  });
  // Сообщаем приложению: удаление должно уйти в синхронизацию сразу,
  // а не дожидаться следующего изменения или периодического таймера.
  window.dispatchEvent(new CustomEvent('data-changed'));
  return record;
}

/* ------------------------------ Выборки ------------------------------ */

export async function listStudents({ includeDeleted = false, includeArchived = true } = {}) {
  const rows = await allRecords('student');
  return rows
    .filter((r) => (includeDeleted || !r.deleted) && (includeArchived || r.is_active !== false))
    .sort((a, b) => String(a.full_name).localeCompare(String(b.full_name), 'ru'));
}

export async function listGroups({ includeDeleted = false } = {}) {
  const rows = await allRecords('group');
  return rows
    .filter((r) => includeDeleted || !r.deleted)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ru'));
}

export async function listMembers(groupId) {
  const rows = await allRecords('group_member');
  return rows.filter((r) => !r.deleted && r.group_id === groupId);
}

/** Все членства (для календаря и отчётов). */
export async function allMembers() {
  const rows = await allRecords('group_member');
  return rows.filter((r) => !r.deleted);
}

export async function groupStudents(groupId) {
  const members = await listMembers(groupId);
  const ids = new Set(members.map((m) => m.student_id));
  return (await listStudents()).filter((s) => ids.has(s.id));
}

export async function studentGroups(studentId) {
  const rows = await allRecords('group_member');
  const ids = new Set(rows.filter((m) => !m.deleted && m.student_id === studentId)
    .map((m) => m.group_id));
  return (await listGroups()).filter((g) => ids.has(g.id));
}

export async function listPayments({ studentId = '', groupId = '', method = '',
  dateFrom = '', dateTo = '' } = {}) {
  let rows = (await allRecords('payment')).filter((p) => !p.deleted);
  if (groupId) {
    const ids = new Set((await listMembers(groupId)).map((m) => m.student_id));
    rows = rows.filter((p) => ids.has(p.student_id));
  }
  if (studentId) rows = rows.filter((p) => p.student_id === studentId);
  if (method) rows = rows.filter((p) => p.method === method);
  if (dateFrom) rows = rows.filter((p) => dateKey(parseISO(p.paid_at)) >= dateFrom);
  if (dateTo) rows = rows.filter((p) => dateKey(parseISO(p.paid_at)) <= dateTo);
  return rows.sort((a, b) => (a.paid_at < b.paid_at ? 1 : -1));
}

/**
 * Занятия в диапазоне ключей дней [fromKey, toKey] (в таймзоне учителя)
 * с фильтрами по ученику, группе и статусу.
 */
export async function listLessons({ fromKey = '', toKey = '', studentId = '', groupId = '',
  status = '', includeDeleted = false } = {}) {
  let rows = await allRecords('lesson');
  if (!includeDeleted) rows = rows.filter((l) => !l.deleted);
  if (fromKey) {
    const start = zonedToUtc(...keyTuple(fromKey), 0, 0);
    rows = rows.filter((l) => parseISO(l.end_at) > start);
  }
  if (toKey) {
    const endKey = shiftKey(toKey, 1);
    const end = zonedToUtc(...keyTuple(endKey), 0, 0);
    rows = rows.filter((l) => parseISO(l.start_at) < end);
  }
  if (studentId) rows = rows.filter((l) => l.student_id === studentId);
  if (groupId) rows = rows.filter((l) => l.group_id === groupId);
  if (status) rows = rows.filter((l) => l.status === status);
  return rows.sort((a, b) => (a.start_at > b.start_at ? 1 : -1));
}

function keyTuple(key) {
  const { year, month, day } = keyToParts(key);
  return [year, month, day];
}

export async function listAttendance(lessonId) {
  const rows = await allRecords('attendance');
  return rows.filter((a) => !a.deleted && a.lesson_id === lessonId);
}

/** Все списанные занятия ученика. */
export async function studentCharges(studentId) {
  const rows = await allRecords('attendance');
  return rows.filter((a) => !a.deleted && a.charged && a.student_id === studentId);
}

/* ------------------------------- Баланс ------------------------------ */

/**
 * Баланс = оплачено занятий − проведено (списано) занятий.
 * Долг появляется, когда проведённых занятий больше, чем оплачено.
 */
export function computeBalance(payments, charges) {
  const paidLessons = payments.reduce((sum, p) => sum + Number(p.lessons_count || 0), 0);
  const paidAmount = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
  // Уникальные занятия: строки дублей не должны задваивать списание.
  const conducted = new Set(charges.map((c) => c.lesson_id)).size;
  const remaining = paidLessons - conducted;
  return {
    paid_lessons: paidLessons,
    paid_amount: Math.round(paidAmount * 100) / 100,
    conducted,
    remaining,
    debt: remaining < 0 ? -remaining : 0,
    ok: remaining > 0,
  };
}

export async function studentBalance(studentId) {
  const payments = (await allRecords('payment'))
    .filter((p) => !p.deleted && p.student_id === studentId);
  return computeBalance(payments, await studentCharges(studentId));
}

export async function balancesMap() {
  const payments = (await allRecords('payment')).filter((p) => !p.deleted);
  const charges = (await allRecords('attendance')).filter((a) => !a.deleted && a.charged);
  const students = await listStudents();
  const map = {};
  for (const student of students) {
    map[student.id] = computeBalance(
      payments.filter((p) => p.student_id === student.id),
      charges.filter((a) => a.student_id === student.id),
    );
  }
  return map;
}

/** Ученики с долгом или остатком ≤ порога. */
export async function lowBalanceStudents() {
  const settings = getSettings();
  const threshold = Number(settings.low_balance_threshold ?? 2);
  const balances = await balancesMap();
  const students = await listStudents();
  return students
    .map((s) => ({ ...s, balance: balances[s.id] }))
    .filter((s) => s.balance.debt > 0 || s.balance.remaining <= threshold)
    .sort((a, b) => a.balance.remaining - b.balance.remaining);
}

/* --------------------------- Пересечения ----------------------------- */

/** Пересечения по времени с другими занятиями учителя (локально). */
export async function findOverlaps(startISO, endISO, excludeId = null) {
  const start = parseISO(startISO).getTime();
  const end = parseISO(endISO).getTime();
  const rows = await allRecords('lesson');
  return rows.filter((l) => {
    if (l.deleted || l.id === excludeId) return false;
    if (['cancelled_teacher', 'cancelled_student', 'rescheduled'].includes(l.status)) return false;
    return parseISO(l.start_at).getTime() < end && parseISO(l.end_at).getTime() > start;
  });
}

/* ------------------------- Повторяющиеся серии ----------------------- */

/**
 * Даты повторов: каждую неделю в выбранные дни недели (0 = понедельник),
 * до даты `until` или `count` раз. Считаем в часовом поясе учителя,
 * как и на сервере (app/services.py:build_series_dates).
 */
export function buildSeriesDates(startISO, weekdays, untilISO = null, count = null) {
  const start = parseISO(startISO);
  const startParts = zonedParts(start);
  const days = [...new Set((weekdays && weekdays.length ? weekdays : [startParts.weekday])
    .map(Number).filter((d) => d >= 0 && d <= 6))].sort((a, b) => a - b);
  const until = untilISO ? parseISO(untilISO).getTime() : null;
  const limit = count || 400;
  const startMinutes = startParts.hour * 60 + startParts.minute;
  const monday = weekStartKey(dateKey(start));
  const dates = [];
  let guard = 0;
  while (dates.length < limit && guard < 600) {
    guard += 1;
    for (const day of days) {
      const key = shiftKey(monday, (guard - 1) * 7 + day);
      const candidate = keyMinutesToUtc(key, startMinutes);
      if (candidate.getTime() < start.getTime()) continue;
      if (until && candidate.getTime() > until) return dates;
      dates.push(candidate);
      if (dates.length >= limit) return dates;
    }
  }
  return dates;
}

/** Создать серию занятий (каждое — отдельная запись с общим series_id). */
export async function createSeries(base, { weekdays = [], until = null, count = null } = {}) {
  const seriesId = base.series_id || uuid();
  const duration = parseISO(base.end_at).getTime() - parseISO(base.start_at).getTime();
  const created = [];
  for (const date of buildSeriesDates(base.start_at, weekdays, until, count)) {
    const record = await saveEntity('lesson', {
      ...base,
      id: uuid(),
      series_id: seriesId,
      start_at: toISO(date),
      end_at: toISO(new Date(date.getTime() + duration)),
    });
    await syncAttendance(record);
    created.push(record);
  }
  return created;
}

/** Занятия одной серии (по series_id). */
export async function seriesLessons(seriesId) {
  const rows = await allRecords('lesson');
  return rows.filter((l) => !l.deleted && l.series_id === seriesId)
    .sort((a, b) => (a.start_at > b.start_at ? 1 : -1));
}

/* ---------------------- Списание и посещаемость ---------------------- */

/** Правило списания для статуса занятия (см. app/services.py). */
export function chargeRuleForStatus(status, settings = getSettings()) {
  if (status === 'conducted') return true;
  if (status === 'cancelled_student') {
    return !!settings.charge_for_cancelled_by_student;
  }
  return false;
}

/** Правило списания для отметки посещаемости. */
export function chargeRuleForAttendance(status, settings = getSettings()) {
  if (status === 'sick') return !!settings.charge_for_sick;
  return status === 'present' || status === 'absent';
}

/**
 * Синхронизация строк посещаемости/списания с текущим статусом занятия.
 * Работает офлайн: строки создаются локально и улетают на сервер через outbox.
 */
export async function syncAttendance(lesson) {
  if (!lesson || lesson.deleted) return [];
  const settings = getSettings();
  const chargedByStatus = chargeRuleForStatus(lesson.status, settings);

  let targets = [];
  if (lesson.type === 'individual' && lesson.student_id) {
    targets = [{ student_id: lesson.student_id, status: 'present' }];
  } else if (lesson.type === 'group' && lesson.group_id) {
    targets = (await groupStudents(lesson.group_id))
      .map((s) => ({ student_id: s.id, status: 'present' }));
  } else {
    return [];
  }

  const existing = await listAttendance(lesson.id);
  const result = [];
  for (const target of targets) {
    let att = existing.find((a) => a.student_id === target.student_id);
    const status = att ? att.status : target.status;
    const charged = lesson.status === 'conducted'
      ? chargeRuleForAttendance(status, settings)
      : chargedByStatus;
    if (!att) {
      att = await saveEntity('attendance', {
        id: uuid(),
        lesson_id: lesson.id,
        student_id: target.student_id,
        status,
        charged,
      });
    } else if (att.charged !== charged || att.status !== status) {
      att = await saveEntity('attendance', { ...att, status, charged });
    }
    result.push(att);
  }
  return result;
}

/** Сохранить отметки посещаемости группового занятия. */
export async function saveAttendance(lessonId, items) {
  const settings = getSettings();
  const existing = await listAttendance(lessonId);
  const lesson = await getRecord('lesson', lessonId);
  for (const item of items) {
    let att = existing.find((a) => a.student_id === item.student_id);
    const charged = lesson && lesson.status === 'conducted'
      ? chargeRuleForAttendance(item.status, settings)
      : chargeRuleForStatus(lesson ? lesson.status : 'planned', settings);
    if (!att) {
      att = await saveEntity('attendance', {
        id: uuid(),
        lesson_id: lessonId,
        student_id: item.student_id,
        status: item.status,
        charged,
      });
    } else {
      att = await saveEntity('attendance', { ...att, status: item.status, charged });
    }
  }
}

/* --------------------- Слияние состояния с сервера -------------------- */

/**
 * Применить изменения, полученные от сервера.
 * Локальные неотправленные изменения имеют приоритет: пока запись стоит
 * в очереди outbox, серверное состояние для неё не применяется.
 */
export async function applyServerChanges(changes) {
  const { allOutbox } = await import('./db.js');
  const pending = new Set((await allOutbox()).map((item) => `${item.entity}:${item.id}`));
  let updated = 0;
  for (const change of changes || []) {
    if (!change || !change.entity || !change.id) continue;
    if (pending.has(`${change.entity}:${change.id}`)) continue;
    const local = await getRecord(change.entity, change.id);
    if (local && local.updated_at && change.updated_at &&
        local.updated_at > change.updated_at) continue;
    await putRecord(change.entity, change);
    updated += 1;
  }
  return updated;
}

/** Полный бэкап всех данных (работает офлайн). */
export async function exportBackup() {
  const data = { format: 'teacher-journal-backup', version: 1, exported_at: nowISO(), entities: {} };
  for (const entity of ENTITIES) data.entities[entity] = await allRecords(entity);
  return data;
}

/** Импорт бэкапа: записи кладутся локально и в очередь синхронизации. */
export async function importBackup(data) {
  if (!data || !data.entities) throw new Error('Некорректный файл бэкапа');
  let imported = 0;
  for (const [entity, rows] of Object.entries(data.entities)) {
    if (!ENTITIES.includes(entity)) continue;
    for (const row of rows) {
      await saveEntity(entity, row, { op: row.deleted ? 'delete' : 'upsert' });
      imported += 1;
    }
  }
  return imported;
}

/** Полная очистка локальных данных (используется при сбросе). */
export async function clearLocalData() {
  const { clearRecords, clearOutbox } = await import('./db.js');
  await clearRecords();
  await clearOutbox();
  await setMeta('lastSyncToken', 0);
}

export { getMeta, setMeta, getRecord, putRecord, allRecords };