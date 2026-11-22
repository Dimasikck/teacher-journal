/**
 * Календарь занятий: день / неделя / месяц, перетаскивание плиток,
 * изменение длительности, фильтры, легенда цветов.
 *
 * Все данные читаются из локальной базы (IndexedDB), поэтому календарь
 * одинаково работает онлайн и офлайн.
 */

import {
  allMembers, balancesMap, getSettings, listGroups, listLessons, listStudents,
  saveEntity, syncAttendance,
} from './store.js';
import {
  clear, contrastText, h, STATUS_ICONS, toast,
} from './ui.js';
import {
  dateKey, dayTitle, fmtTime, keyMinutesToUtc, keyToParts, minutesOfDay, monthShort,
  monthGridKeys, monthTitle, parseISO, shiftKey, toISO, WEEKDAYS_SHORT, weekStartKey,
  weekTitle,
} from './time.js';
import { openLessonForm } from './forms.js';

const HOUR_H = 56; // высота часа в сетке (синхронизировано с CSS --hour-h)
const MIN_TILE_H = 22;

let state = {
  view: 'week',
  anchorKey: dateKey(new Date()),
  filters: { student_id: '', group_id: '', status: '' },
};

let cache = { students: [], groups: [], balances: {} };

// Перетаскивание/растягивание плитки: на это время не перерисовываем календарь,
// иначе приходящая синхронизация прервала бы жест.
let dragging = false;
let renderQueued = false;

export async function initCalendar() {
  document.getElementById('cal-prev').addEventListener('click', () => navigate(-1));
  document.getElementById('cal-next').addEventListener('click', () => navigate(1));
  document.getElementById('cal-today').addEventListener('click', () => {
    state.anchorKey = dateKey(new Date());
    render();
  });
  for (const button of document.querySelectorAll('#cal-views button')) {
    button.addEventListener('click', () => {
      state.view = button.dataset.view;
      for (const node of document.querySelectorAll('#cal-views button')) {
        node.classList.toggle('active', node === button);
      }
      render();
    });
  }
  const filterStudent = document.getElementById('filter-student');
  const filterGroup = document.getElementById('filter-group');
  const filterStatus = document.getElementById('filter-status');
  filterStudent.addEventListener('change', () => { state.filters.student_id = filterStudent.value; render(); });
  filterGroup.addEventListener('change', () => { state.filters.group_id = filterGroup.value; render(); });
  filterStatus.addEventListener('change', () => { state.filters.status = filterStatus.value; render(); });

  window.addEventListener('data-changed', () => render());
  window.addEventListener('data-synced', () => render());
  await render();
}

function navigate(direction) {
  const step = state.view === 'day' ? 1 : (state.view === 'week' ? 7 : 0);
  if (state.view === 'month') {
    const { year, month } = keyToParts(state.anchorKey);
    const next = new Date(Date.UTC(year, month - 1 + direction, 1));
    state.anchorKey = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`;
  } else {
    state.anchorKey = shiftKey(state.anchorKey, step * direction);
  }
  render();
}

async function render() {
  if (dragging) {
    renderQueued = true;
    return;
  }
  const [students, groups, balances, members] = await Promise.all([
    listStudents(), listGroups(), balancesMap(), allMembers(),
  ]);
  cache = { students, groups, balances, members };

  fillFilters(students, groups);
  renderLegend(students, groups);

  const settings = getSettings();
  const filters = state.filters;
  const range = visibleRange();
  let lessons = await listLessons({
    fromKey: range.from, toKey: range.to,
    studentId: filters.student_id, groupId: filters.group_id, status: filters.status,
  });

  const title = document.querySelector('.page-head h1');
  if (title) {
    const period = state.view === 'day' ? dayTitle(state.anchorKey)
      : state.view === 'week' ? weekTitle(weekStartKey(state.anchorKey))
        : monthTitle(state.anchorKey);
    title.textContent = `Расписание · ${period}`;
  }

  const root = clear(document.getElementById('calendar-root'));
  if (state.view === 'month') {
    root.appendChild(buildMonth(lessons, settings));
  } else {
    root.appendChild(buildGrid(lessons, settings));
  }
}

function visibleRange() {
  if (state.view === 'day') return { from: state.anchorKey, to: state.anchorKey };
  if (state.view === 'week') {
    const start = weekStartKey(state.anchorKey);
    return { from: start, to: shiftKey(start, 6) };
  }
  const first = monthGridKeys(state.anchorKey)[0];
  return { from: first, to: shiftKey(first, 41) };
}

function fillFilters(students, groups) {
  const studentSelect = document.getElementById('filter-student');
  const groupSelect = document.getElementById('filter-group');
  if (studentSelect.options.length <= 1) {
    for (const student of students) {
      studentSelect.appendChild(h('option', { value: student.id, text: student.full_name }));
    }
    for (const group of groups) {
      groupSelect.appendChild(h('option', { value: group.id, text: group.name }));
    }
  }
  studentSelect.value = state.filters.student_id;
  groupSelect.value = state.filters.group_id;
}

function renderLegend(students, groups) {
  const legend = clear(document.getElementById('cal-legend'));
  for (const group of groups) {
    legend.appendChild(h('span', {}, [
      h('span', { class: 'dot', style: `background:${group.color}` }), group.name,
    ]));
  }
  for (const student of students.slice(0, 8)) {
    legend.appendChild(h('span', {}, [
      h('span', { class: 'dot', style: `background:${student.color}` }), student.full_name,
    ]));
  }
}

/* ============================ ДЕНЬ / НЕДЕЛЯ ============================ */

function buildGrid(lessons, settings) {
  const days = state.view === 'day'
    ? [state.anchorKey]
    : Array.from({ length: 7 }, (_, i) => shiftKey(weekStartKey(state.anchorKey), i));

  // Рабочий диапазон; расширяем его, если занятия выходят за его пределы.
  const [workStartHour, workStartMin] = String(settings.work_start || '08:00').split(':').map(Number);
  const [workEndHour, workEndMin] = String(settings.work_end || '22:00').split(':').map(Number);
  let gridStart = workStartHour * 60 + workStartMin;
  let gridEnd = workEndHour * 60 + workEndMin;
  for (const lesson of lessons) {
    gridStart = Math.min(gridStart, minutesOfDay(parseISO(lesson.start_at)));
    gridEnd = Math.max(gridEnd, minutesOfDay(parseISO(lesson.end_at)));
  }
  gridStart = Math.floor(gridStart / 60) * 60;
  gridEnd = Math.ceil(gridEnd / 60) * 60;
  const slotStep = Number(settings.grid_step || 30);
  const px = (minutes) => (minutes * HOUR_H) / 60;

  const wrap = h('div');
  wrap.style.setProperty('--days', String(days.length));

  const head = h('div', { class: 'cal-head' });
  head.appendChild(h('div', { class: 'cal-gutter' }));
  for (const key of days) {
    const parts = keyToParts(key);
    const isToday = key === dateKey(new Date());
    const weekdayIndex = (new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay() + 6) % 7;
    head.appendChild(h('div', { class: `day-name ${isToday ? 'today' : ''}` }, [
      h('span', { class: 'num', text: String(parts.day) }),
      // День недели и подпись месяца: «Вс · ноя».
      h('span', { text: `${WEEKDAYS_SHORT[weekdayIndex]} · ${monthShort(key)}` }),
    ]));
  }

  const body = h('div', { class: 'cal-body' });
  const gutter = h('div', { class: 'cal-gutter' });
  for (let minutes = gridStart; minutes < gridEnd; minutes += 60) {
    gutter.appendChild(h('div', {
      class: 'hour-label',
      text: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:00`,
    }));
  }
  body.appendChild(gutter);

  const columns = [];
  days.forEach((key, dayIndex) => {
    const column = h('div', {
      class: `cal-col ${key === dateKey(new Date()) ? 'today' : ''}`,
      style: `height:${px(gridEnd - gridStart)}px`,
    });

    // Пустые слоты — клик создаёт занятие.
    for (let minutes = gridStart; minutes < gridEnd; minutes += slotStep) {
      const slot = h('div', {
        class: 'cal-slot',
        style: `position:absolute;left:0;right:0;top:${px(minutes - gridStart)}px;` +
          `height:${px(slotStep)}px`,
      });
      slot.addEventListener('click', () => {
        openLessonForm({
          defaults: { startAt: keyMinutesToUtc(key, minutes) },
          onSaved: render,
        });
      });
      column.appendChild(slot);
    }

    for (const lesson of lessons.filter((l) => dateKey(parseISO(l.start_at)) === key)) {
      column.appendChild(buildTile(lesson, key, dayIndex, days, gridStart, slotStep));
    }

    columns.push(column);
    body.appendChild(column);
  });

  wrap.appendChild(head);
  wrap.appendChild(body);
  return wrap;
}

function lessonColor(lesson) {
  if (lesson.type === 'group') {
    const group = cache.groups.find((g) => g.id === lesson.group_id);
    return (group && group.color) || '#6EAC06';
  }
  const student = cache.students.find((s) => s.id === lesson.student_id);
  return (student && student.color) || '#FF8700';
}

function lessonTitle(lesson) {
  if (lesson.type === 'group') {
    const group = cache.groups.find((g) => g.id === lesson.group_id);
    return group ? group.name : 'Группа';
  }
  const student = cache.students.find((s) => s.id === lesson.student_id);
  return student ? student.full_name : 'Ученик';
}

/** Индикатор оплаты: оплачено / не оплачено по состоянию баланса. */
function paidIndicator(lesson) {
  if (lesson.type === 'individual') {
    const balance = cache.balances[lesson.student_id];
    return { paid: !!balance && balance.remaining > 0, label: '' };
  }
  const ids = (cache.members || [])
    .filter((m) => m.group_id === lesson.group_id).map((m) => m.student_id);
  const paidCount = ids.filter((id) => cache.balances[id] && cache.balances[id].remaining > 0).length;
  return { paid: paidCount > 0, label: ids.length ? `${paidCount}/${ids.length}` : '' };
}

function buildTile(lesson, key, dayIndex, days, gridStart, slotStep) {
  const startMin = minutesOfDay(parseISO(lesson.start_at));
  const endMin = minutesOfDay(parseISO(lesson.end_at));
  const duration = Math.max(15, endMin - startMin);
  const color = lessonColor(lesson);
  const textColor = contrastText(color);
  const paid = paidIndicator(lesson);

  const tile = h('div', {
    class: `lesson-tile ${['cancelled_teacher', 'cancelled_student'].includes(lesson.status) ? 'cancelled' : ''}`,
    style: `top:${((startMin - gridStart) * HOUR_H) / 60}px;` +
      `height:${Math.max(MIN_TILE_H, (duration * HOUR_H) / 60 - 2)}px;` +
      `background:${color};color:${textColor};`,
    title: `${lessonTitle(lesson)} ${fmtTime(parseISO(lesson.start_at))}–${fmtTime(parseISO(lesson.end_at))} · клик — редактирование`,
  });

  tile.appendChild(h('div', { class: 't-time', text: `${fmtTime(parseISO(lesson.start_at))} ${STATUS_ICONS[lesson.status] || ''}` }));
  tile.appendChild(h('div', { class: 't-title', text: lessonTitle(lesson) }));
  if (lesson.subject) tile.appendChild(h('div', { class: 't-sub', text: lesson.subject }));
  tile.appendChild(h('div', { class: 't-sub' }, [
    h('span', {
      class: `paid-dot ${paid.paid ? '' : 'no'}`,
      title: paid.paid ? 'Оплачено' : 'Не оплачено',
    }),
    paid.label ? ` ${paid.label}` : '',
  ]));

  const handle = h('div', { class: 'resize-handle', title: 'Потяните, чтобы изменить длительность' });
  tile.appendChild(handle);

  // Клик по плитке — открыть окно редактирования занятия
  // (не срабатывает только после реального перетаскивания/растягивания).
  let dragged = false;
  tile.addEventListener('click', () => {
    if (!dragged) openLessonForm({ lesson, onSaved: render });
    dragged = false;
  });

  enableMove(tile, lesson, days, gridStart, slotStep, () => { dragged = true; });
  enableResize(tile, handle, lesson, slotStep, () => { dragged = true; });
  return tile;
}

/**
 * Перетаскивание плитки (мышью и пальцем): смена дня и времени начала.
 * Позиция защёлкивается к шагу сетки (grid_step).
 */
function enableMove(tile, lesson, days, gridStart, slotStep, onDrag) {
  tile.addEventListener('pointerdown', (event) => {
    if (event.target.classList.contains('resize-handle')) return;
    event.preventDefault();
    dragging = true;
    renderQueued = false;
    const startY = event.clientY;
    const startX = event.clientX;
    const startAt = parseISO(lesson.start_at);
    const endAt = parseISO(lesson.end_at);
    const duration = (endAt - startAt) / 60000;
    const originMinutes = minutesOfDay(startAt);
    const originKey = dateKey(startAt);

    const columns = [...document.querySelectorAll('.cal-col')].map((node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    });

    let deltaMinutes = 0;
    let targetKey = originKey;
    tile.classList.add('dragging');
    tile.setPointerCapture(event.pointerId);

    const move = (moveEvent) => {
      const rawMinutes = ((moveEvent.clientY - startY) / HOUR_H) * 60;
      deltaMinutes = Math.round(rawMinutes / slotStep) * slotStep;
      const columnIndex = columns.findIndex((c) => moveEvent.clientX >= c.left && moveEvent.clientX <= c.right);
      if (columnIndex >= 0) targetKey = days[columnIndex] || targetKey;
      // Плитку действительно перенесли — подавляем последующий клик.
      if (deltaMinutes !== 0 || targetKey !== originKey) onDrag();
      tile.style.top = `${((originMinutes + deltaMinutes - gridStart) * HOUR_H) / 60}px`;
    };

    const up = async () => {
      tile.releasePointerCapture(event.pointerId);
      tile.removeEventListener('pointermove', move);
      tile.removeEventListener('pointerup', up);
      tile.removeEventListener('pointercancel', up);
      tile.classList.remove('dragging');
      dragging = false;
      const newStart = keyMinutesToUtc(targetKey, originMinutes + deltaMinutes);
      const newEnd = new Date(newStart.getTime() + duration * 60000);
      if (targetKey !== originKey || deltaMinutes !== 0) {
        const updated = await saveEntity('lesson', {
          ...lesson,
          start_at: toISO(newStart),
          end_at: toISO(newEnd),
        });
        await syncAttendance(updated);
        toast('Занятие перенесено', 'ok');
        // Сообщаем приложению об изменении — уходит синхронизация.
        window.dispatchEvent(new CustomEvent('data-changed'));
      } else {
        render();
      }
    };

    tile.addEventListener('pointermove', move);
    tile.addEventListener('pointerup', up);
    tile.addEventListener('pointercancel', up);
  });
}

/** Растягивание плитки снизу — изменение длительности. */
function enableResize(tile, handle, lesson, slotStep, onDrag) {
  handle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    dragging = true;
    renderQueued = false;
    const startY = event.clientY;
    const startAt = parseISO(lesson.start_at);
    const endAt = parseISO(lesson.end_at);
    const originDuration = (endAt - startAt) / 60000;
    let newDuration = originDuration;

    handle.setPointerCapture(event.pointerId);
    const move = (moveEvent) => {
      const delta = ((moveEvent.clientY - startY) / HOUR_H) * 60;
      newDuration = Math.max(slotStep,
        Math.round((originDuration + delta) / slotStep) * slotStep);
      // Длительность действительно изменилась — подавляем последующий клик.
      if (newDuration !== originDuration) onDrag();
      tile.style.height = `${Math.max(MIN_TILE_H, (newDuration * HOUR_H) / 60 - 2)}px`;
    };
    const up = async () => {
      handle.releasePointerCapture(event.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      dragging = false;
      if (newDuration !== originDuration) {
        const updated = await saveEntity('lesson', {
          ...lesson,
          end_at: toISO(new Date(startAt.getTime() + newDuration * 60000)),
        });
        await syncAttendance(updated);
        toast('Длительность изменена', 'ok');
        window.dispatchEvent(new CustomEvent('data-changed'));
      }
      render();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}

/* ============================== МЕСЯЦ ================================= */

function buildMonth(lessons, settings) {
  const keys = monthGridKeys(state.anchorKey);
  const currentMonth = keyToParts(state.anchorKey).month;
  const grid = h('div', { class: 'month-grid' });

  for (const label of WEEKDAYS_SHORT) {
    grid.appendChild(h('div', { class: 'm-head', text: label }));
  }

  const [workStartHour, workStartMin] = String(settings.work_start || '08:00').split(':').map(Number);
  for (const key of keys) {
    const parts = keyToParts(key);
    const cell = h('div', {
      class: `month-cell ${parts.month !== currentMonth ? 'other' : ''} ` +
        `${key === dateKey(new Date()) ? 'today' : ''}`,
    });
    cell.appendChild(h('div', { class: 'm-num' }, [
      h('span', { text: String(parts.day) }),
      // Подпись месяца в каждой ячейке: «22 ноя» — видно и для соседних месяцев.
      h('span', { class: 'm-month', text: monthShort(key) }),
    ]));

    const dayLessons = lessons.filter((l) => dateKey(parseISO(l.start_at)) === key);
    for (const lesson of dayLessons.slice(0, 3)) {
      const chip = h('div', {
        class: 'm-chip',
        style: `background:${lessonColor(lesson)};color:${contrastText(lessonColor(lesson))}`,
        text: `${fmtTime(parseISO(lesson.start_at))} ${lessonTitle(lesson)}`,
      });
      chip.addEventListener('click', (event) => {
        event.stopPropagation();
        openLessonForm({ lesson, onSaved: render });
      });
      cell.appendChild(chip);
    }
    if (dayLessons.length > 3) {
      cell.appendChild(h('div', { class: 'muted', text: `ещё ${dayLessons.length - 3}` }));
    }

    cell.addEventListener('click', () => {
      openLessonForm({
        defaults: { startAt: keyMinutesToUtc(key, workStartHour * 60 + workStartMin) },
        onSaved: render,
      });
    });
    grid.appendChild(cell);
  }
  return grid;
}