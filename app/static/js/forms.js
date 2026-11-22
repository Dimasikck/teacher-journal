/**
 * Формы создания и редактирования: занятие (с повторами и посещаемостью),
 * ученик, группа, платёж. Все записи уходят в локальную базу + очередь синхронизации.
 */

import {
  chargeRuleForStatus, createSeries, findOverlaps, groupStudents, listAttendance, listGroups,
  listStudents, removeEntity, saveAttendance, saveEntity, seriesLessons, studentBalance,
  syncAttendance, getRecord, uuid,
} from './store.js';
import {
  ATT_LABELS, METHOD_LABELS, checkbox, clear, colorPicker, confirmDialog, field, h,
  money, openModal, readForm, toast, currency,
} from './ui.js';
import {
  dateKey, fmtDateTime, fmtTime, keyMinutesToUtc, minutesOfDay, parseISO, toISO,
  WEEKDAYS_FULL,
} from './time.js';

const DURATIONS = [15, 30, 45, 60, 90, 120, 150, 180];

function studentSelect(students, value = '') {
  return field({
    name: 'student_id', label: 'Ученик', type: 'select', value,
    options: [{ value: '', label: '— выберите ученика —' },
      ...students.map((s) => ({ value: s.id, label: s.full_name }))],
  });
}

function groupSelect(groups, value = '') {
  return field({
    name: 'group_id', label: 'Группа', type: 'select', value,
    options: [{ value: '', label: '— выберите группу —' },
      ...groups.map((g) => ({ value: g.id, label: g.name }))],
  });
}

/* ============================ ФОРМА ЗАНЯТИЯ ============================ */

export async function openLessonForm({ lesson = null, defaults = {}, onSaved } = {}) {
  const [students, groups] = await Promise.all([listStudents(), listGroups()]);
  const settings = (window.APP_SETTINGS || {});
  const isNew = !lesson;
  const data = {
    type: (lesson && lesson.type) || defaults.type || 'individual',
    student_id: (lesson && lesson.student_id) || defaults.student_id || '',
    group_id: (lesson && lesson.group_id) || defaults.group_id || '',
    subject: (lesson && lesson.subject) || '',
    status: (lesson && lesson.status) || 'planned',
    cancel_reason: (lesson && lesson.cancel_reason) || '',
    note: (lesson && lesson.note) || '',
    location: (lesson && lesson.location) || '',
    location_url: (lesson && lesson.location_url) || '',
  };

  const startAt = lesson ? parseISO(lesson.start_at) : (defaults.startAt || new Date());
  const defaultDuration = Number(settings.default_lesson_duration || 60);
  const duration = lesson
    ? Math.max(15, Math.round((parseISO(lesson.end_at) - parseISO(lesson.start_at)) / 60000))
    : defaultDuration;

  const form = h('form', { class: 'lesson-form' });

  // --- Тип и участник ---
  form.appendChild(field({
    name: 'type', label: 'Тип занятия', type: 'select', value: data.type,
    options: [
      { value: 'individual', label: 'Индивидуальное' },
      { value: 'group', label: 'Групповое' },
    ],
  }));
  const studentWrap = h('div', {}, data.type === 'individual' ? [studentSelect(students, data.student_id)] : []);
  const groupWrap = h('div', {}, data.type === 'group' ? [groupSelect(groups, data.group_id)] : []);
  form.appendChild(studentWrap);
  form.appendChild(groupWrap);

  const balanceInfo = h('p', { class: 'muted', text: '' });
  form.appendChild(balanceInfo);

  async function refreshBalance() {
    const formValues = readForm(form);
    if (formValues.type === 'individual' && formValues.student_id) {
      const balance = await studentBalance(formValues.student_id);
      balanceInfo.textContent = `Баланс: оплачено ${balance.paid_lessons} зан., проведено ${balance.conducted}, ` +
        `осталось ${balance.remaining}${balance.debt ? `, долг ${balance.debt}` : ''}`;
    } else if (formValues.type === 'group' && formValues.group_id) {
      const members = await groupStudents(formValues.group_id);
      balanceInfo.textContent = `В группе ${members.length} учеников`;
    } else {
      balanceInfo.textContent = '';
    }
  }

  form.querySelector('[name=type]').addEventListener('change', (event) => {
    clear(studentWrap);
    clear(groupWrap);
    if (event.target.value === 'individual') studentWrap.appendChild(studentSelect(students, data.student_id));
    else groupWrap.appendChild(groupSelect(groups, data.group_id));
    refreshBalance();
  });
  form.addEventListener('change', refreshBalance);

  // --- Тема, дата, время ---
  form.appendChild(field({ name: 'subject', label: 'Предмет / тема', value: data.subject }));
  form.appendChild(field({
    name: 'date', label: 'Дата', type: 'date', value: dateKey(startAt), required: true,
  }));
  form.appendChild(field({
    name: 'start_time', label: 'Время начала', type: 'time', value: fmtTime(startAt),
    required: true,
  }));
  form.appendChild(field({
    name: 'duration', label: 'Длительность (минут)', type: 'select', value: String(duration),
    options: DURATIONS.map((d) => ({ value: String(d), label: `${d} мин` })),
  }));
  const endTimeField = field({
    name: 'end_time', label: 'Время окончания (пусто — от длительности)',
    type: 'time', value: '',
  });
  form.appendChild(endTimeField);

  // --- Место / формат ---
  form.appendChild(field({
    name: 'location', label: 'Место / формат', type: 'select', value: data.location,
    options: [
      { value: '', label: '—' },
      { value: 'очно', label: 'Очно' },
      { value: 'онлайн', label: 'Онлайн' },
      { value: 'другое', label: 'Другое' },
    ],
  }));
  form.appendChild(field({
    name: 'location_url', label: 'Ссылка (для онлайн-занятия)', type: 'url',
    value: data.location_url, placeholder: 'https://...',
  }));
  form.appendChild(field({
    name: 'note', label: 'Заметка', type: 'textarea', value: data.note,
  }));

  // --- Статус ---
  form.appendChild(field({
    name: 'status', label: 'Статус', type: 'select', value: data.status,
    options: [
      { value: 'planned', label: 'Запланировано' },
      { value: 'conducted', label: 'Проведено' },
      { value: 'cancelled_teacher', label: 'Отменено учителем' },
      { value: 'cancelled_student', label: 'Отменено учеником' },
      { value: 'rescheduled', label: 'Перенесено' },
    ],
  }));
  form.appendChild(field({
    name: 'cancel_reason', label: 'Причина отмены / переноса', value: data.cancel_reason,
  }));

  // --- Посещаемость группового занятия ---
  const attendanceBox = h('div');
  form.appendChild(attendanceBox);
  async function renderAttendance() {
    clear(attendanceBox);
    const values = readForm(form);
    if (values.type !== 'group' || !values.group_id) return;
    const members = await groupStudents(values.group_id);
    if (!members.length) return;
    attendanceBox.appendChild(h('h3', { text: 'Посещаемость' }));
    const existing = lesson ? await listAttendance(lesson.id) : [];
    const rows = existing;
    for (const member of members) {
      const current = rows.find((r) => r.student_id === member.id);
      const select = h('select', {
        name: `att_${member.id}`,
        style: 'max-width:170px',
      });
      for (const [value, label] of Object.entries(ATT_LABELS)) {
        const option = h('option', { value, text: label });
        if (value === (current ? current.status : 'present')) option.selected = true;
        select.appendChild(option);
      }
      attendanceBox.appendChild(h('div', { class: 'list-item' }, [
        h('div', { class: 'grow', text: member.full_name }), select,
      ]));
    }
    attendanceBox.appendChild(h('p', {
      class: 'muted',
      text: '«Был» и «Не был» списываются с баланса, «Болел» — по настройке в разделе Настройки.',
    }));
  }
  form.querySelector('[name=group_id]')?.addEventListener('change', renderAttendance);
  form.querySelector('[name=type]').addEventListener('change', renderAttendance);
  form.querySelector('[name=status]').addEventListener('change', renderAttendance);

  // --- Повторение ---
  const repeatBox = h('div');
  if (isNew) {
    const repeatToggle = checkbox({
      name: 'repeat', label: 'Повторять каждую неделю', checked: false,
    });
    repeatBox.appendChild(repeatToggle);
    const repeatOptions = h('div');
    const weekdaysRow = h('div', { class: 'filters', style: 'margin-bottom:8px' });
    const startWeekday = (parseISO(startAt).getUTCDay() + 6) % 7;
    WEEKDAYS_FULL.forEach((label, index) => {
      const box = h('label', { class: 'check', style: 'margin:0' });
      const input = h('input', { type: 'checkbox', name: `weekday_${index}` });
      if (index === startWeekday) input.checked = true;
      box.appendChild(input);
      box.appendChild(h('span', { text: label.slice(0, 2).toUpperCase() }));
      weekdaysRow.appendChild(box);
    });
    repeatOptions.appendChild(weekdaysRow);
    repeatOptions.appendChild(field({ name: 'repeat_until', label: 'Повторять до даты', type: 'date' }));
    repeatOptions.appendChild(field({
      name: 'repeat_count', label: 'Или количество повторов', type: 'number', min: '1', max: '200',
    }));
    repeatBox.appendChild(repeatOptions);
    repeatOptions.hidden = !repeatToggle.querySelector('input').checked;
    repeatToggle.querySelector('input').addEventListener('change', (event) => {
      repeatOptions.hidden = !event.target.checked;
    });
  } else if (lesson && lesson.series_id) {
    repeatBox.appendChild(h('p', {
      class: 'muted',
      text: 'Занятие входит в серию повторов. При сохранении и удалении можно выбрать: '
        + '«только это», «это и последующие», «вся серия».',
    }));
  }
  form.appendChild(repeatBox);

  // --- Сохранение ---
  let forceSave = false; // подтверждение пересечений внутри формы
  const saveButton = h('button', {
    class: 'btn primary', type: 'submit',
    text: isNew ? 'Создать занятие' : 'Сохранить изменения',
  });
  const actions = [];
  if (!isNew) {
    actions.push({
      label: 'Удалить', className: 'danger',
      onClick: async ({ close }) => {
        close();
        await deleteLessonFlow(lesson, onSaved);
      },
    });
  }
  actions.push({ label: 'Отмена', onClick: ({ close }) => close() });

  const modal = openModal({
    title: isNew ? 'Новое занятие' : 'Редактирование занятия',
    body: form,
    actions,
  });

  form.appendChild(h('div', { class: 'modal-actions' }, [saveButton]));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    saveButton.disabled = true;
    try {
      await saveLessonFlow({
        form, lesson, isNew, onSaved, close: modal.close, force: forceSave,
        onForce: () => { forceSave = true; form.requestSubmit(); },
      });
    } catch (error) {
      toast(error.message || 'Не удалось сохранить', 'error');
    } finally {
      saveButton.disabled = false;
    }
  });

  await refreshBalance();
  await renderAttendance();
  return modal;
}

async function saveLessonFlow({ form, lesson, isNew, onSaved, close, force = false,
  onForce }) {
  const values = readForm(form);
  const date = values.date;
  const [hours, minutes] = (values.start_time || '00:00').split(':').map(Number);
  const start = keyMinutesToUtc(date, hours * 60 + minutes);
  let end;
  if (values.end_time) {
    // Явно указанное время окончания важнее длительности.
    const [endHours, endMinutes] = values.end_time.split(':').map(Number);
    end = keyMinutesToUtc(date, endHours * 60 + endMinutes);
    if (end <= start) {
      throw new Error('Время окончания должно быть позже времени начала');
    }
  } else {
    end = new Date(start.getTime() + Number(values.duration || 60) * 60000);
  }

  if (values.type === 'individual' && !values.student_id) {
    throw new Error('Выберите ученика');
  }
  if (values.type === 'group' && !values.group_id) {
    throw new Error('Выберите группу');
  }

  const payload = {
    id: lesson ? lesson.id : uuid(),
    type: values.type,
    student_id: values.type === 'individual' ? values.student_id : null,
    group_id: values.type === 'group' ? values.group_id : null,
    subject: values.subject || '',
    start_at: toISO(start),
    end_at: toISO(end),
    status: values.status || 'planned',
    cancel_reason: values.cancel_reason || '',
    note: values.note || '',
    location: values.location || '',
    location_url: values.location_url || '',
    series_id: (lesson && lesson.series_id) || null,
    created_at: lesson ? lesson.created_at : undefined,
  };

  // Проверка пересечений — предупреждаем прямо в форме, сохранить осознанно можно.
  const overlaps = await findOverlaps(payload.start_at, payload.end_at, payload.id);
  if (overlaps.length && !force) {
    showOverlapWarning(form, overlaps, onForce);
    return false;
  }
  const existingWarning = form.querySelector('#overlap-warning');
  if (existingWarning) existingWarning.remove();

  if (!isNew && lesson && lesson.series_id) {
    const scope = await seriesScopeDialog();
    if (!scope) return;
    await applySeriesEdit({ lesson, payload, scope });
  } else {
    const record = await saveEntity('lesson', payload);
    await syncAttendance(record);
  }

  // Посещаемость из формы.
  const attendanceItems = [];
  for (const [name, value] of Object.entries(values)) {
    if (name.startsWith('att_')) {
      attendanceItems.push({ student_id: name.slice(4), status: value });
    }
  }
  if (attendanceItems.length) {
    const saved = await getRecord('lesson', payload.id) || payload;
    await saveAttendance(saved.id, attendanceItems);
    await syncAttendance(saved);
  }

  toast('Занятие сохранено', 'ok');
  close();
  if (onSaved) onSaved();
  window.dispatchEvent(new CustomEvent('data-changed'));
  return true;
}

/** Предупреждение о пересечении прямо в форме (форма не закрывается). */
function showOverlapWarning(form, overlaps, onForce) {
  let warning = form.querySelector('#overlap-warning');
  if (!warning) {
    warning = h('div', { id: 'overlap-warning', class: 'alert error' });
    form.appendChild(warning);
  }
  const list = overlaps.map((o) =>
    `${fmtDateTime(parseISO(o.start_at))} — ${o.subject || 'занятие'}`).join('; ');
  warning.textContent = '';
  warning.appendChild(h('div', {
    text: `Занятие пересекается с другими: ${list}.`,
  }));
  warning.appendChild(h('button', {
    class: 'btn', type: 'button', text: 'Сохранить всё равно',
    style: 'margin-top:8px',
    onclick: () => { if (onForce) onForce(); },
  }));
  warning.scrollIntoView({ block: 'nearest' });
}

/** Выбор области применения изменений для серии. */
function seriesScopeDialog() {
  return new Promise((resolve) => {
    const body = h('div');
    body.appendChild(h('p', {
      text: 'Занятие входит в серию повторов. Что изменить?',
    }));
    openModal({
      title: 'Повторяющееся занятие',
      body,
      actions: [
        { label: 'Только это', onClick: ({ close }) => { close(); resolve('single'); } },
        { label: 'Это и последующие', onClick: ({ close }) => { close(); resolve('following'); } },
        { label: 'Вся серия', onClick: ({ close }) => { close(); resolve('series'); } },
        { label: 'Отмена', onClick: ({ close }) => { close(); resolve(null); } },
      ],
      onClose: () => resolve(null),
    });
  });
}

/** Применить изменения к одному занятию, последующим или всей серии. */
async function applySeriesEdit({ lesson, payload, scope }) {
  const all = await seriesLessons(lesson.series_id);
  let targets = [lesson];
  if (scope === 'following') {
    targets = all.filter((l) => l.start_at >= lesson.start_at);
  } else if (scope === 'series') {
    targets = all;
  }
  const delta = parseISO(payload.start_at) - parseISO(lesson.start_at);
  for (const target of targets) {
    const start = parseISO(target.start_at);
    const end = parseISO(target.end_at);
    const updated = await saveEntity('lesson', {
      ...target,
      ...payload,
      id: target.id,
      created_at: target.created_at,
      start_at: toISO(new Date(start.getTime() + delta)),
      end_at: toISO(new Date(end.getTime() + delta)),
    });
    await syncAttendance(updated);
  }
}

/** Удаление: «только это», «это и последующие», «вся серия». */
export async function deleteLessonFlow(lesson, onSaved) {
  let scope = 'single';
  if (lesson.series_id) {
    scope = await seriesScopeDialog();
    if (!scope) return;
  } else {
    const confirmed = await confirmDialog('Удалить занятие?');
    if (!confirmed) return;
  }
  let targets = [lesson];
  if (scope === 'following') {
    const all = await seriesLessons(lesson.series_id);
    targets = all.filter((l) => l.start_at >= lesson.start_at);
  } else if (scope === 'series') {
    targets = await seriesLessons(lesson.series_id);
  }
  for (const target of targets) {
    const attendances = await listAttendance(target.id);
    for (const att of attendances) await removeEntity('attendance', att.id);
    await removeEntity('lesson', target.id);
  }
  toast(scope === 'single' ? 'Занятие удалено' : `Удалено занятий: ${targets.length}`, 'ok');
  if (onSaved) onSaved();
  window.dispatchEvent(new CustomEvent('data-changed'));
}

/* ============================= ФОРМА УЧЕНИКА ============================ */

export async function openStudentForm({ student = null, onSaved } = {}) {
  const form = h('form');
  form.appendChild(field({
    name: 'full_name', label: 'ФИО ученика', value: student ? student.full_name : '',
    required: true,
  }));
  form.appendChild(field({ name: 'phone', label: 'Телефон', type: 'tel', value: student?.phone }));
  form.appendChild(field({ name: 'email', label: 'E-mail', type: 'email', value: student?.email }));
  form.appendChild(h('h3', { text: 'Контакты родителя' }));
  form.appendChild(field({ name: 'parent_name', label: 'ФИО родителя', value: student?.parent_name }));
  form.appendChild(field({ name: 'parent_phone', label: 'Телефон родителя', type: 'tel', value: student?.parent_phone }));
  form.appendChild(field({ name: 'parent_email', label: 'E-mail родителя', type: 'email', value: student?.parent_email }));
  form.appendChild(field({ name: 'grade', label: 'Класс / возраст', value: student?.grade }));
  form.appendChild(field({
    name: 'price', label: 'Цена за занятие', type: 'number', min: '0', step: '0.01',
    value: String(student?.price ?? 0),
  }));
  form.appendChild(colorPicker(student?.color || '#FF8700'));
  form.appendChild(field({ name: 'notes', label: 'Заметки', type: 'textarea', value: student?.notes }));
  form.appendChild(checkbox({
    name: 'is_active', label: 'Активный ученик',
    checked: student ? student.is_active !== false : true,
  }));

  const modal = openModal({
    title: student ? 'Ученик' : 'Новый ученик',
    body: form,
    actions: [
      {
        label: student ? 'Сохранить' : 'Создать',
        className: 'primary',
        onClick: async ({ close }) => {
          const values = readForm(form);
          if (!String(values.full_name || '').trim()) {
            toast('Укажите ФИО ученика', 'error');
            return;
          }
          await saveEntity('student', {
            id: student ? student.id : uuid(),
            full_name: values.full_name.trim(),
            phone: values.phone || '',
            email: values.email || '',
            parent_name: values.parent_name || '',
            parent_phone: values.parent_phone || '',
            parent_email: values.parent_email || '',
            grade: values.grade || '',
            color: values.color || '#FF8700',
            price: Number(values.price || 0),
            notes: values.notes || '',
            is_active: !!values.is_active,
            created_at: student ? student.created_at : undefined,
          });
          toast('Ученик сохранён', 'ok');
          close();
          if (onSaved) onSaved();
          window.dispatchEvent(new CustomEvent('data-changed'));
        },
      },
      { label: 'Отмена', onClick: ({ close }) => close() },
    ],
  });
  return modal;
}

/* ============================= ФОРМА ГРУППЫ ============================ */

export async function openGroupForm({ group = null, onSaved } = {}) {
  const form = h('form');
  form.appendChild(field({ name: 'name', label: 'Название группы', value: group?.name, required: true }));
  form.appendChild(field({ name: 'subject', label: 'Предмет', value: group?.subject }));
  form.appendChild(field({
    name: 'price', label: 'Цена за занятие (по умолчанию)', type: 'number', min: '0',
    step: '0.01', value: String(group?.price ?? 0),
  }));
  form.appendChild(colorPicker(group?.color || '#6EAC06'));
  form.appendChild(field({ name: 'description', label: 'Описание', type: 'textarea', value: group?.description }));
  form.appendChild(checkbox({
    name: 'is_active', label: 'Группа активна', checked: group ? group.is_active !== false : true,
  }));

  return openModal({
    title: group ? 'Группа' : 'Новая группа',
    body: form,
    actions: [
      {
        label: group ? 'Сохранить' : 'Создать',
        className: 'primary',
        onClick: async ({ close }) => {
          const values = readForm(form);
          if (!String(values.name || '').trim()) {
            toast('Укажите название группы', 'error');
            return;
          }
          await saveEntity('group', {
            id: group ? group.id : uuid(),
            name: values.name.trim(),
            subject: values.subject || '',
            color: values.color || '#6EAC06',
            description: values.description || '',
            price: Number(values.price || 0),
            is_active: !!values.is_active,
            created_at: group ? group.created_at : undefined,
          });
          toast('Группа сохранена', 'ok');
          close();
          if (onSaved) onSaved();
          window.dispatchEvent(new CustomEvent('data-changed'));
        },
      },
      { label: 'Отмена', onClick: ({ close }) => close() },
    ],
  });
}

/** Множественный выбор учеников для добавления в группу. */
export async function openStudentPicker({ selectedIds = [], onConfirm } = {}) {
  const students = await listStudents();
  const form = h('form');
  const search = field({ name: 'search', label: 'Поиск', placeholder: 'ФИО ученика' });
  form.appendChild(search);
  const list = h('div', { class: 'list' });
  const chosen = new Set(selectedIds);

  function renderList(filter = '') {
    clear(list);
    const filtered = students.filter((s) =>
      s.full_name.toLowerCase().includes(filter.toLowerCase()));
    for (const student of filtered) {
      const input = h('input', { type: 'checkbox' });
      input.checked = chosen.has(student.id);
      input.addEventListener('change', () => {
        if (input.checked) chosen.add(student.id);
        else chosen.delete(student.id);
      });
      list.appendChild(h('label', { class: 'list-item' }, [
        input, h('div', { class: 'grow', text: student.full_name }),
      ]));
    }
  }
  renderList();
  search.querySelector('input').addEventListener('input', (event) => renderList(event.target.value));
  form.appendChild(list);

  return openModal({
    title: 'Выбор учеников',
    body: form,
    actions: [
      {
        label: 'Добавить выбранных', className: 'primary',
        onClick: ({ close }) => {
          if (onConfirm) onConfirm([...chosen]);
          close();
        },
      },
      { label: 'Отмена', onClick: ({ close }) => close() },
    ],
  });
}

/* ============================= ФОРМА ПЛАТЕЖА =========================== */

export async function openPaymentForm({ payment = null, studentId = '', onSaved } = {}) {
  const students = await listStudents();
  const form = h('form');
  form.appendChild(studentSelect(students, payment ? payment.student_id : studentId));
  form.appendChild(field({
    name: 'paid_at', label: 'Дата оплаты', type: 'date',
    value: payment ? dateKey(parseISO(payment.paid_at)) : dateKey(new Date()), required: true,
  }));
  form.appendChild(field({
    name: 'lessons_count', label: 'Оплачено занятий', type: 'number', min: '1', step: '1',
    value: String(payment?.lessons_count ?? 1), required: true,
  }));
  form.appendChild(field({
    name: 'amount', label: 'Сумма', type: 'number', min: '0', step: '0.01',
    value: String(payment?.amount ?? 0), required: true,
  }));
  form.appendChild(field({
    name: 'method', label: 'Способ оплаты', type: 'select', value: payment?.method || 'cash',
    options: Object.entries(METHOD_LABELS).map(([value, label]) => ({ value, label })),
  }));
  form.appendChild(field({
    name: 'comment', label: 'Комментарий', type: 'textarea', value: payment?.comment,
  }));

  // Подсказка: цена за занятие подставляется по умолчанию.
  const hint = h('p', { class: 'muted', text: '' });
  form.appendChild(hint);
  async function refreshHint() {
    const values = readForm(form);
    const student = students.find((s) => s.id === values.student_id);
    if (!student) { hint.textContent = ''; return; }
    const total = Number(student.price || 0) * Number(values.lessons_count || 0);
    hint.textContent = `Цена за занятие: ${money(student.price, currency())} · ` +
      `расчётная сумма пакета: ${money(total, currency())}`;
    if (!payment && !Number(form.querySelector('[name=amount]').value)) {
      form.querySelector('[name=amount]').value = String(total);
    }
  }
  form.addEventListener('change', refreshHint);

  return openModal({
    title: payment ? 'Платёж' : 'Новый платёж',
    body: form,
    actions: [
      {
        label: payment ? 'Сохранить' : 'Записать оплату',
        className: 'primary',
        onClick: async ({ close }) => {
          const values = readForm(form);
          if (!values.student_id) { toast('Выберите ученика', 'error'); return; }
          await saveEntity('payment', {
            id: payment ? payment.id : uuid(),
            student_id: values.student_id,
            paid_at: toISO(keyMinutesToUtc(values.paid_at, 12 * 60)),
            amount: Number(values.amount || 0),
            lessons_count: Number(values.lessons_count || 0),
            method: values.method || 'cash',
            comment: values.comment || '',
            created_at: payment ? payment.created_at : undefined,
          });
          toast('Платёж записан', 'ok');
          close();
          if (onSaved) onSaved();
          window.dispatchEvent(new CustomEvent('data-changed'));
        },
      },
      { label: 'Отмена', onClick: ({ close }) => close() },
    ],
  });
}

export { deleteLessonFlow as deleteLesson };