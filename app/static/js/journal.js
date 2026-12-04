/**
 * Журнал посещаемости: класс (группа) или ученик → таблица «ученики × занятия».
 *
 * Строки — ученики, столбцы — занятия из расписания за неделю или месяц.
 * Отметка в ячейке — та же запись attendance, что и в форме занятия
 * (был / не был / болел): журнал работает офлайн и синхронизируется как
 * обычные данные, а списания считаются по общим правилам.
 */

import {
  allMembers, allRecords, chargeRuleForAttendance, chargeRuleForStatus, getRecord,
  getSettings, groupStudents, listAttendance, listGroups, listLessons, listStudents,
  removeEntity, saveEntity, uuid,
} from './store.js';
import { clear, h, STATUS_ICONS, STATUS_LABELS, toast } from './ui.js';
import {
  dateKey, daysInMonth, fmtTime, keyToParts, keyToRu, monthStartKey, monthTitle, parseISO,
  shiftKey, weekStartKey, weekTitle, WEEKDAYS_SHORT, weekdayIndex,
} from './time.js';
import { openLessonForm } from './forms.js';

// Статусы занятия, по которым ставится отметка; у остальных («отменено», «перенесено») — прочерк.
const MARKABLE = new Set(['planned', 'conducted']);
// Отметка меняется по кругу одним нажатием на ячейку.
const NEXT_MARK = { present: 'absent', absent: 'sick', sick: 'present' };
const TARGET_PLACEHOLDER = '— Выберите класс или ученика —';

const state = {
  view: 'month',                                  // week | month
  anchorKey: '',                                  // любой день показанного периода
  target: { type: '', id: '' },                   // 'group' | 'student'
};

// Отметки, поставленные нажатием, но ещё не записанные в локальную базу:
// при перерисовке показываются поверх сохранённых данных.
const pending = new Map();        // "lessonId:studentId" -> status
// Пары «занятие–ученик», для которых строка посещаемости создана в журнале.
// При возврате к «был» такую строку убираем: отметка по умолчанию не должна
// лишней записью менять баланс.
const createdHere = new Set();
let saveQueue = Promise.resolve();
let renderSeq = 0;
let model = null;                 // данные последней отрисованной таблицы

const markKey = (lessonId, studentId) => `${lessonId}:${studentId}`;

export async function initJournal() {
  const root = document.getElementById('journal-root');
  if (!root) return;
  state.anchorKey = dateKey(new Date());

  // На журнал можно сослаться: /journal?group=<id> или /journal?student=<id>.
  const params = new URLSearchParams(location.search);
  if (params.get('group')) state.target = { type: 'group', id: params.get('group') };
  else if (params.get('student')) state.target = { type: 'student', id: params.get('student') };

  document.getElementById('journal-prev').addEventListener('click', () => navigate(-1));
  document.getElementById('journal-next').addEventListener('click', () => navigate(1));
  document.getElementById('journal-today').addEventListener('click', () => {
    state.anchorKey = dateKey(new Date());
    render();
  });
  for (const button of document.querySelectorAll('#journal-views button')) {
    button.addEventListener('click', () => {
      state.view = button.dataset.view;
      for (const node of document.querySelectorAll('#journal-views button')) {
        node.classList.toggle('active', node === button);
      }
      render();
    });
  }
  const select = document.getElementById('journal-target');
  select.addEventListener('change', () => {
    // Значение вида "group:<id>" или "student:<id>".
    const [type = '', id = ''] = (select.value || ':').split(':');
    setTarget(type, id);
  });

  window.addEventListener('data-changed', render);
  window.addEventListener('data-synced', render);
  await render();
}

/** Шаг назад/вперёд: неделя или месяц (как в календаре). */
function navigate(direction) {
  if (state.view === 'week') {
    state.anchorKey = shiftKey(state.anchorKey, 7 * direction);
  } else {
    const { year, month } = keyToParts(state.anchorKey);
    const next = new Date(Date.UTC(year, month - 1 + direction, 1));
    state.anchorKey = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`;
  }
  render();
}

function periodRange() {
  if (state.view === 'week') {
    const start = weekStartKey(state.anchorKey);
    return { fromKey: start, toKey: shiftKey(start, 6) };
  }
  const first = monthStartKey(state.anchorKey);
  return { fromKey: first, toKey: shiftKey(first, daysInMonth(first) - 1) };
}

function periodTitle() {
  return state.view === 'week'
    ? weekTitle(weekStartKey(state.anchorKey))
    : monthTitle(state.anchorKey);
}

function setTarget(type, id) {
  state.target = { type, id };
  syncUrl();
  render();
}

function syncUrl() {
  const params = new URLSearchParams(location.search);
  params.delete('group');
  params.delete('student');
  if (state.target.id) params.set(state.target.type, state.target.id);
  const query = params.toString();
  history.replaceState(null, '', query ? `${location.pathname}?${query}` : location.pathname);
}

async function render() {
  // Параллельные перерисовки (частые нажатия, синхронизация) не должны
  // перекрывать друг друга устаревшими данными.
  const seq = ++renderSeq;
  const [students, groups, members, attendance] = await Promise.all([
    listStudents(), listGroups(), allMembers(), allRecords('attendance'),
  ]);
  if (seq !== renderSeq) return;

  // Выбор не сбрасываем, даже если записи пока нет в локальной базе:
  // она может прийти с синхронизацией, и журнал появится сам.
  const source = state.target.type === 'group' ? groups : students;
  const record = source.find((item) => item.id === state.target.id);
  fillTargetSelect(groups, students);
  const nextModel = record
    ? await buildModel(state.target, students, groups, members, attendance) : null;
  if (seq !== renderSeq) return;
  model = nextModel;
  paint(record ? state.target : null, nextModel);
}

/** Один список выбора: классы и ученики (индивидуальные занятия). */
function fillTargetSelect(groups, students) {
  const select = document.getElementById('journal-target');
  clear(select);
  select.appendChild(h('option', { value: '', text: TARGET_PLACEHOLDER }));
  if (groups.length) {
    const groupOptions = h('optgroup', { label: 'Классы' });
    for (const group of groups) {
      groupOptions.appendChild(h('option', { value: `group:${group.id}`, text: group.name }));
    }
    select.appendChild(groupOptions);
  }
  if (students.length) {
    const studentOptions = h('optgroup', { label: 'Ученики (индивидуальные занятия)' });
    for (const student of students) {
      studentOptions.appendChild(h('option', {
        value: `student:${student.id}`, text: student.full_name,
      }));
    }
    select.appendChild(studentOptions);
  }
  select.value = state.target.id ? `${state.target.type}:${state.target.id}` : '';
}

/** Данные таблицы: занятия-столбцы, ученики-строки и отметки.
 * target — выбор журнала { type: 'group' | 'student', id }. */
async function buildModel(target, students, groups, members, attendance) {
  const byLesson = new Map();
  for (const row of attendance) {
    if (row.deleted) continue;
    if (!byLesson.has(row.lesson_id)) byLesson.set(row.lesson_id, []);
    byLesson.get(row.lesson_id).push(row);
  }

  let lessons;
  let rows;
  let record;
  let currentIds = null;
  if (target.type === 'group') {
    record = groups.find((g) => g.id === target.id);
    lessons = await listLessons({ ...periodRange(), groupId: target.id });
    const current = await groupStudents(target.id);
    currentIds = new Set(current.map((s) => s.id));
    // Состав фиксируется на момент занятия: ученики, выбывшие из группы,
    // но с отметками за период, тоже показываются.
    const former = new Set();
    for (const lesson of lessons) {
      for (const row of byLesson.get(lesson.id) || []) {
        if (!currentIds.has(row.student_id)) former.add(row.student_id);
      }
    }
    // Весь класс сразу: выбирать учеников по одному не нужно.
    rows = [...current, ...students.filter((s) => former.has(s.id))]
      .sort((a, b) => String(a.full_name).localeCompare(String(b.full_name), 'ru'));
  } else {
    record = students.find((s) => s.id === target.id);
    rows = record ? [record] : [];
    // Ученик: индивидуальные занятия + занятия его групп.
    const groupIds = new Set(members.filter((m) => m.student_id === target.id)
      .map((m) => m.group_id));
    lessons = (await listLessons(periodRange())).filter((lesson) => (
      (lesson.type === 'individual' && lesson.student_id === target.id)
      || (lesson.type === 'group' && (groupIds.has(lesson.group_id)
        || (byLesson.get(lesson.id) || []).some((row) => row.student_id === target.id)))
    ));
  }
  return { target, record, lessons, rows, groups, currentIds, byLesson };
}

/* ----------------------------- Отрисовка ------------------------------ */

function paint(target, data) {
  const root = document.getElementById('journal-root');
  const caption = document.getElementById('journal-caption');
  const hint = document.getElementById('journal-hint');
  // Прокрутку и фокус сохраняем: таблица перестраивается после каждого нажатия.
  const scrollLeft = root.scrollLeft;
  const focused = document.activeElement ? document.activeElement.dataset.key : '';

  let content;
  if (!target || !data) {
    caption.textContent = 'Посещаемость';
    hint.hidden = true;
    content = h('p', {
      class: 'muted',
      text: state.target.id
        ? 'Выбранный класс или ученик пока не найден в локальных данных. Выберите другого.'
        : 'Выберите класс или ученика в списке выше. Для класса сразу появятся все его '
          + 'ученики и занятия из расписания — можно отмечать посещаемость.',
    });
  } else if (!data.lessons.length) {
    caption.textContent = `${data.record.full_name || data.record.name} · ${periodTitle()}`;
    hint.hidden = true;
    content = h('p', {
      class: 'muted',
      text: 'В этом периоде занятий нет. Перейдите к другому периоду кнопками ‹ ›.',
    });
  } else if (!data.rows.length) {
    caption.textContent = `${data.record.full_name || data.record.name} · ${periodTitle()}`;
    hint.hidden = true;
    content = h('p', {
      class: 'muted',
      text: 'В этом классе пока нет учеников — добавьте их на странице группы.',
    });
  } else {
    caption.textContent = `${data.record.full_name || data.record.name} · ${periodTitle()}`;
    hint.hidden = false;
    content = buildTable(data);
  }

  clear(root);
  root.appendChild(content);
  root.scrollLeft = scrollLeft;
  if (focused) {
    const again = root.querySelector(`[data-key="${focused}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

function buildTable(data) {
  const today = dateKey(new Date());
  const { lessons, rows, byLesson, target } = data;
  const isStudent = target.type === 'student';
  const table = h('table', { class: 'data-table journal-table' });

  // --- Шапка: ученик, занятия, пропуски ---
  const head = h('tr', {}, [
    h('th', { class: 'sticky-col', scope: 'col', text: 'Ученик' }),
  ]);
  for (const lesson of lessons) {
    const dayKey = dateKey(parseISO(lesson.start_at));
    const held = MARKABLE.has(lesson.status);
    head.appendChild(h('th', {
      class: `j-col${held ? '' : ' cancelled'}${dayKey === today ? ' today' : ''}`,
      scope: 'col',
    }, [
      h('button', {
        type: 'button',
        class: 'j-day',
        // В журнале ученика цветом отмечаем, чем является занятие: группой или индивидуальным.
        style: isStudent ? `border-top-color:${lessonColor(lesson, data.record, data.groups)}` : null,
        title: `${STATUS_LABELS[lesson.status]} · ${lesson.subject || 'Занятие'} · `
          + 'клик — открыть занятие',
        onclick: () => openLessonForm({ lesson, onSaved: render }),
      }, [
        h('span', { class: 'j-wd', text: WEEKDAYS_SHORT[weekdayIndex(dayKey)] }),
        h('span', { class: 'j-date', text: keyToRu(dayKey).slice(0, 5) }),
        h('span', {
          class: 'j-time',
          text: `${fmtTime(parseISO(lesson.start_at))} ${STATUS_ICONS[lesson.status] || ''}`,
        }),
      ]),
    ]));
  }
  head.appendChild(h('th', { class: 'j-sum', scope: 'col', text: 'Пропуски' }));
  table.appendChild(h('thead', {}, [head]));

  // --- Строки: по одной на ученика ---
  const body = h('tbody');
  for (const student of rows) {
    const row = h('tr', {}, [
      h('th', { class: 'sticky-col', scope: 'row' }, [
        h('div', { class: 'j-name', title: student.full_name }, [
          h('span', { class: 'j-dot', style: `background:${student.color || '#FF8700'}` }),
          student.full_name,
        ]),
        student.is_active === false ? h('div', { class: 'muted j-sub', text: 'архив' }) : null,
        data.currentIds && !data.currentIds.has(student.id)
          ? h('div', { class: 'muted j-sub', text: 'не в группе' }) : null,
      ]),
    ]);
    for (const lesson of lessons) {
      row.appendChild(h('td', {
        class: `j-cell${dateKey(parseISO(lesson.start_at)) === today ? ' today' : ''}`,
      }, [markNode(data, lesson, student)]));
    }
    row.appendChild(h('td', { class: 'j-sum', dataset: { sum: student.id },
      text: summaryText(data, student.id) }));
    body.appendChild(row);
  }
  table.appendChild(body);
  return table;
}

/** Цвет занятия — как в календаре: цвет группы или ученика. */
function lessonColor(lesson, student, groups) {
  if (lesson.type === 'group') {
    const group = groups.find((g) => g.id === lesson.group_id);
    return (group && group.color) || '#6EAC06';
  }
  return student.color || '#FF8700';
}

function markNode(data, lesson, student) {
  if (!MARKABLE.has(lesson.status)) {
    return h('span', { class: 'j-mark skip', title: 'Занятие не проводилось', text: '—' });
  }
  const att = latestRow(data.byLesson.get(lesson.id) || [], student.id);
  const button = paintMark(h('button', {
    type: 'button',
    dataset: { key: markKey(lesson.id, student.id) },
  }), lesson, att, markStatus(data, lesson, student.id), student);
  button.addEventListener('click', () => tapMark(lesson, student));
  return button;
}

/** Подпись ячейки для экранного диктора: «Иванов, пн 01.12.2026 17:00». */
function cellLabel(student, lesson) {
  const dayKey = dateKey(parseISO(lesson.start_at));
  return `${student.full_name}, ${WEEKDAYS_SHORT[weekdayIndex(dayKey)]} ${keyToRu(dayKey)} `
    + `${fmtTime(parseISO(lesson.start_at))}`;
}

/** Содержимое кнопки-отметки по статусу (и при отрисовке, и при нажатии). */
function paintMark(button, lesson, att, status, student) {
  const mark = markInfo(lesson, att, status);
  button.className = `j-mark ${mark.kind}`;
  button.textContent = mark.text;
  button.title = `${mark.title} · нажмите, чтобы изменить`;
  button.setAttribute('aria-label', `${cellLabel(student, lesson)}: ${mark.title}`);
  return button;
}

/* --------------------------- Отметки ---------------------------------- */

/** Нажатие на ячейку: был → не был → болел → был. Отметка показывается сразу,
 * а в базу пишется в очередь (по одной), чтобы быстрые нажатия не создавали дублей. */
function tapMark(lesson, student) {
  const key = markKey(lesson.id, student.id);
  const current = markStatus(model, lesson, student.id);
  const next = NEXT_MARK[current] || 'absent';
  pending.set(key, next);

  const cell = document.querySelector(`#journal-root [data-key="${key}"]`);
  if (cell) {
    const att = latestRow(model.byLesson.get(lesson.id) || [], student.id);
    paintMark(cell, lesson, att, next, student);
  }
  updateSummary(student.id);

  saveQueue = saveQueue.then(async () => {
    try {
      await setMark(lesson.id, student.id, next);
    } catch (error) {
      toast(`Не удалось сохранить отметку: ${error.message}`, 'error');
    } finally {
      pending.delete(key);
    }
    // Как и формы: сообщаем приложению об изменении — уходит синхронизация.
    window.dispatchEvent(new CustomEvent('data-changed'));
  });
}

/** Записать отметку: строка посещаемости та же, что в форме занятия,
 * списание — по общим правилам (chargeRuleFor*). */
async function setMark(lessonId, studentId, status) {
  const key = markKey(lessonId, studentId);
  const lesson = await getRecord('lesson', lessonId);
  if (!lesson || lesson.deleted) return;
  // Читаем заново: предыдущие нажатия из очереди уже могли создать/изменить строку.
  const att = latestRow(await listAttendance(lessonId), studentId);
  if (status === 'present') {
    if (!att) return;
    if (createdHere.has(key)) {
      createdHere.delete(key);
      await removeEntity('attendance', att.id);
      return;
    }
  }
  const settings = getSettings();
  const charged = lesson.status === 'conducted'
    ? chargeRuleForAttendance(status, settings)
    : chargeRuleForStatus(lesson.status, settings);
  await saveEntity('attendance', att
    ? { ...att, status, charged }
    : { id: uuid(), lesson_id: lessonId, student_id: studentId, status, charged });
  if (!att) createdHere.add(key);
}

/** Самая свежая строка посещаемости ученика (дублей после синхронизации может быть несколько). */
function latestRow(rows, studentId) {
  let best = null;
  for (const row of rows) {
    if (row.student_id !== studentId || row.deleted) continue;
    if (!best || isNewer(row, best)) best = row;
  }
  return best;
}

function isNewer(a, b) {
  const va = Number(a.version || 0);
  const vb = Number(b.version || 0);
  return va !== vb ? va > vb : String(a.updated_at) > String(b.updated_at);
}

/** Действующая отметка: ещё не сохранённая — иначе запись из базы, иначе «был». */
function markStatus(data, lesson, studentId) {
  const key = markKey(lesson.id, studentId);
  if (pending.has(key)) return pending.get(key);
  const att = latestRow(data.byLesson.get(lesson.id) || [], studentId);
  return att ? att.status : 'present';
}

/** Как показать ячейку. У запланированного занятия «был» — ещё не отметка,
 * поэтому ячейка остаётся пустой; у проведённого — зелёная галочка. */
function markInfo(lesson, att, status) {
  if (status === 'absent') return { kind: 'absent', text: 'н', title: 'не был' };
  if (status === 'sick') return { kind: 'sick', text: 'б', title: 'болел' };
  if (lesson.status === 'conducted') {
    return att
      ? { kind: 'present', text: '✓', title: 'был' }
      : { kind: 'none', text: '·', title: 'нет отметки' };
  }
  return { kind: 'blank', text: '', title: 'не отмечено' };
}

/** Итог по строке: сколько пропусков за показанный период. */
function summaryText(data, studentId) {
  let absent = 0;
  let sick = 0;
  for (const lesson of data.lessons) {
    if (!MARKABLE.has(lesson.status)) continue;
    const status = markStatus(data, lesson, studentId);
    if (status === 'absent') absent += 1;
    else if (status === 'sick') sick += 1;
  }
  const parts = [];
  if (absent) parts.push(`н ${absent}`);
  if (sick) parts.push(`б ${sick}`);
  return parts.join(' · ') || '—';
}

function updateSummary(studentId) {
  const cell = document.querySelector(`#journal-root [data-sum="${studentId}"]`);
  if (cell) cell.textContent = summaryText(model, studentId);
}
