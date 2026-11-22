/**
 * Работа с датой/временем.
 *
 * Все данные хранятся в UTC (ISO-строки с Z), отображаются в часовом поясе учителя
 * (настройка `timezone`, по умолчанию Europe/Moscow). Неделя начинается с понедельника.
 */

export const WEEKDAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
export const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
export const WEEKDAYS_FULL = ['понедельник', 'вторник', 'среда', 'четверг',
  'пятница', 'суббота', 'воскресенье'];

let activeTz = (window.APP_SETTINGS && window.APP_SETTINGS.timezone) || 'Europe/Moscow';

export function setTimezone(tz) {
  if (tz) activeTz = tz;
}

export function tz() {
  return activeTz;
}

export function nowDate() {
  return new Date();
}

export function nowISO() {
  return new Date().toISOString();
}

/** ISO-строка (с Z) -> Date. Поддерживает и 'YYYY-MM-DD'. */
export function parseISO(value) {
  if (value instanceof Date) return value;
  if (!value) return new Date();
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [y, m, d] = text.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  }
  return new Date(text);
}

/** Date -> ISO-строка UTC с Z. */
export function toISO(date) {
  return (date instanceof Date ? date : new Date(date)).toISOString();
}

function partsMap(date, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const map = {};
  for (const part of dtf.formatToParts(date)) map[part.type] = part.value;
  return map;
}

/** Смещение таймзоны от UTC в минутах в конкретный момент. */
export function tzOffsetMinutes(date, timeZone = activeTz) {
  const map = partsMap(date, timeZone);
  const asUTC = Date.UTC(+map.year, +map.month - 1, +map.day,
    +map.hour, +map.minute, +map.second);
  return Math.round((asUTC - date.getTime()) / 60000);
}

/** Составные части даты в таймзоне учителя. weekday: 0 = понедельник. */
export function zonedParts(date, timeZone = activeTz) {
  const map = partsMap(date, timeZone);
  const jsWeekday = new Date(Date.UTC(+map.year, +map.month - 1, +map.day)).getUTCDay();
  return {
    year: +map.year,
    month: +map.month,
    day: +map.day,
    hour: +map.hour,
    minute: +map.minute,
    weekday: (jsWeekday + 6) % 7,
  };
}

/** Ключ дня 'YYYY-MM-DD' в таймзоне учителя. */
export function dateKey(date, timeZone = activeTz) {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function keyToParts(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return { year: y, month: m, day: d };
}

/** Минуты от начала дня в таймзоне учителя. */
export function minutesOfDay(date, timeZone = activeTz) {
  const p = zonedParts(date, timeZone);
  return p.hour * 60 + p.minute;
}

/**
 * Локальное «настенное» время в таймзоне -> момент UTC (Date).
 * Двукратная итерация корректно обрабатывает переходы на летнее время.
 */
export function zonedToUtc(year, month, day, hour, minute, timeZone = activeTz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let ts = guess;
  for (let i = 0; i < 2; i += 1) {
    const offset = tzOffsetMinutes(new Date(ts), timeZone);
    ts = guess - offset * 60000;
  }
  return new Date(ts);
}

/** День из ключа + минуты -> Date (UTC). */
export function keyMinutesToUtc(key, minutes, timeZone = activeTz) {
  const { year, month, day } = keyToParts(key);
  return zonedToUtc(year, month, day, Math.floor(minutes / 60), minutes % 60, timeZone);
}

export function addDays(date, days) {
  return new Date(date.getTime() + days * 86400000);
}

export function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60000);
}

/** Ключ дня, сдвинутый на N дней. */
export function shiftKey(key, days) {
  const { year, month, day } = keyToParts(key);
  const date = new Date(Date.UTC(year, month - 1, day + days, 12));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** Понедельник недели, содержащей указанный день. */
export function weekStartKey(key) {
  const { year, month, day } = keyToParts(key);
  const weekday = (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
  return shiftKey(key, -weekday);
}

export function weekdayIndex(key) {
  const { year, month, day } = keyToParts(key);
  return (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
}

export function monthStartKey(key) {
  const { year, month } = keyToParts(key);
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

export function daysInMonth(key) {
  const { year, month } = keyToParts(key);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Сетка месяца: 6 строк по 7 дней, начиная с понедельника. */
export function monthGridKeys(key) {
  const first = monthStartKey(key);
  const start = weekStartKey(first);
  const keys = [];
  for (let i = 0; i < 42; i += 1) keys.push(shiftKey(start, i));
  return keys;
}

export function keyToRu(key) {
  const { year, month, day } = keyToParts(key);
  return `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.${year}`;
}

export function fmtDate(date, timeZone = activeTz) {
  return keyToRu(dateKey(date, timeZone));
}

export function fmtTime(date, timeZone = activeTz) {
  const p = zonedParts(date, timeZone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function fmtDateTime(date, timeZone = activeTz) {
  return `${fmtDate(date, timeZone)} ${fmtTime(date, timeZone)}`;
}

/** Заголовок: «Пн, 12.05.2025» / «12–18 мая 2025» / «Май 2025». */
export function dayTitle(key) {
  return `${WEEKDAYS_SHORT[weekdayIndex(key)]}, ${keyToRu(key)}`;
}

const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

export function weekTitle(startKey) {
  const endKey = shiftKey(startKey, 6);
  const s = keyToParts(startKey);
  const e = keyToParts(endKey);
  if (s.month === e.month) {
    return `${s.day}–${e.day} ${MONTHS_GEN[e.month - 1]} ${e.year}`;
  }
  return `${s.day} ${MONTHS_GEN[s.month - 1]} – ${e.day} ${MONTHS_GEN[e.month - 1]} ${e.year}`;
}

export function monthTitle(key) {
  const { year, month } = keyToParts(key);
  return `${MONTHS_NOM[month - 1]} ${year}`;
}

/** Подпись месяца для ключа 'YYYY-MM' или 'YYYY-MM-DD': «Ноябрь 2026». */
export function monthLabel(monthKey) {
  const [year, month] = String(monthKey).split('-').map(Number);
  return `${MONTHS_NOM[month - 1]} ${year}`;
}

/** Короткое имя месяца по ключу дня: «ноя». */
export function monthShort(dayKey) {
  const { month } = keyToParts(dayKey);
  return MONTHS_SHORT[month - 1];
}

/** Периоды для отчётов. */
export function periodKeys(period, customFrom, customTo) {
  const today = dateKey(new Date());
  if (period === 'day') return [today, today];
  if (period === 'week') return [weekStartKey(today), shiftKey(weekStartKey(today), 6)];
  if (period === 'month') {
    return [monthStartKey(today),
      shiftKey(monthStartKey(today), daysInMonth(monthStartKey(today)) - 1)];
  }
  return [customFrom || today, customTo || today];
}