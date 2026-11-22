/**
 * Отчёты: предпросмотр и печать (офлайн), CSV (офлайн),
 * PDF/XLSX через сервер (нужна сеть), «отчёт для родителей».
 */

import {
  getSettings, listGroups, listLessons, listPayments, listStudents, studentBalance,
  studentCharges,
} from './store.js';
import {
  METHOD_LABELS, STATUS_LABELS, clear, currency, exportCsv, h, money, toast,
} from './ui.js';
import { downloadFile, isOnline } from './api.js';
import { dateKey, fmtTime, parseISO, periodKeys, keyToRu } from './time.js';

const $ = (id) => document.getElementById(id);

export async function initReports() {
  if (!$('rep-schedule-print')) return;
  const [students, groups] = await Promise.all([listStudents(), listGroups()]);

  // Заполняем списки учеников/групп.
  for (const select of [$('rep-schedule-target'), $('rep-pay-student'), $('rep-parent-student')]) {
    if (!select) continue;
    for (const student of students) {
      select.appendChild(h('option', { value: student.id, text: student.full_name }));
    }
  }

  /* ------------------------- Расписание ------------------------- */

  const schedulePeriod = $('rep-schedule-period');
  const scheduleFrom = $('rep-schedule-from');
  const scheduleTo = $('rep-schedule-to');
  const scheduleScope = $('rep-schedule-scope');
  const scheduleTarget = $('rep-schedule-target');

  function syncScheduleForm() {
    const custom = schedulePeriod.value === 'custom';
    scheduleFrom.hidden = !custom;
    scheduleTo.hidden = !custom;
    const scoped = scheduleScope.value !== '';
    scheduleTarget.hidden = !scoped;
    scheduleTarget.innerHTML = '';
    if (scheduleScope.value === 'group') {
      for (const group of groups) {
        scheduleTarget.appendChild(h('option', { value: group.id, text: group.name }));
      }
    } else if (scheduleScope.value === 'student') {
      for (const student of students) {
        scheduleTarget.appendChild(h('option', { value: student.id, text: student.full_name }));
      }
    }
  }
  for (const el of [schedulePeriod, scheduleScope]) {
    el.addEventListener('change', () => { syncScheduleForm(); renderSchedulePreview(); });
  }
  for (const el of [scheduleFrom, scheduleTo]) el.addEventListener('change', renderSchedulePreview);
  syncScheduleForm();

  function scheduleRange() {
    return periodKeys(schedulePeriod.value, scheduleFrom.value, scheduleTo.value);
  }

  async function scheduleLessons() {
    const [fromKey, toKey] = scheduleRange();
    return listLessons({
      fromKey,
      toKey,
      studentId: scheduleScope.value === 'student' ? scheduleTarget.value : '',
      groupId: scheduleScope.value === 'group' ? scheduleTarget.value : '',
    });
  }

  function scheduleQuery() {
    const [fromKey, toKey] = scheduleRange();
    const params = new URLSearchParams({ date_from: fromKey, date_to: toKey });
    if (scheduleScope.value === 'student') params.set('student_id', scheduleTarget.value);
    if (scheduleScope.value === 'group') params.set('group_id', scheduleTarget.value);
    params.set('orientation', $('rep-schedule-orientation').value);
    return params.toString();
  }

  async function renderSchedulePreview() {
    const box = clear($('rep-schedule-preview'));
    const lessons = await scheduleLessons();
    const [fromKey, toKey] = scheduleRange();
    box.appendChild(h('p', {
      text: `Период: ${keyToRu(fromKey)} — ${keyToRu(toKey)} · записей: ${lessons.length}`,
    }));
    box.appendChild(h('p', {
      class: 'muted',
      text: 'Нажмите «Печать», чтобы распечатать отчёт (формат A4). CSV можно скачать офлайн.',
    }));
  }

  $('rep-schedule-print').addEventListener('click', async () => {
    const lessons = await scheduleLessons();
    const [fromKey, toKey] = scheduleRange();
    const rows = [];
    for (const lesson of lessons) {
      rows.push([
        dateKey(parseISO(lesson.start_at)).split('-').reverse().join('.'),
        `${fmtTime(parseISO(lesson.start_at))}–${fmtTime(parseISO(lesson.end_at))}`,
        lesson.type === 'group' ? 'Групповое' : 'Индивидуальное',
        await lessonTitle(lesson),
        lesson.subject || '',
        STATUS_LABELS[lesson.status] || lesson.status,
        lesson.location || '',
      ]);
    }
    printReport('Расписание занятий',
      `Период: ${keyToRu(fromKey)} — ${keyToRu(toKey)}`,
      ['Дата', 'Время', 'Тип', 'Ученик / группа', 'Тема', 'Статус', 'Место'], rows);
  });

  $('rep-schedule-csv').addEventListener('click', async () => {
    const lessons = await scheduleLessons();
    const rows = [];
    for (const lesson of lessons) {
      rows.push([
        dateKey(parseISO(lesson.start_at)).split('-').reverse().join('.'),
        `${fmtTime(parseISO(lesson.start_at))}–${fmtTime(parseISO(lesson.end_at))}`,
        lesson.type === 'group' ? 'Групповое' : 'Индивидуальное',
        await lessonTitle(lesson),
        lesson.subject || '',
        STATUS_LABELS[lesson.status] || lesson.status,
        lesson.location || '',
      ]);
    }
    exportCsv(['Дата', 'Время', 'Тип', 'Ученик / группа', 'Тема', 'Статус', 'Место'],
      rows, 'schedule.csv');
    toast('CSV сохранён', 'ok');
  });

  $('rep-schedule-pdf').addEventListener('click', () =>
    serverDownload(`/api/reports/schedule.pdf?${scheduleQuery()}`, 'schedule.pdf'));
  $('rep-schedule-xlsx').addEventListener('click', () =>
    serverDownload(`/api/reports/schedule.xlsx?${scheduleQuery()}`, 'schedule.xlsx'));

  /* ----------------------- Статистика оплат ---------------------- */

  const payScope = $('rep-pay-scope');
  const payStudent = $('rep-pay-student');
  function syncPayForm() {
    payStudent.hidden = payScope.value !== 'student';
  }
  payScope.addEventListener('change', () => { syncPayForm(); renderPayPreview(); });
  for (const el of [$('rep-pay-from'), $('rep-pay-to'), payStudent]) {
    el.addEventListener('change', renderPayPreview);
  }
  syncPayForm();

  function payRange() {
    return [$('rep-pay-from').value, $('rep-pay-to').value];
  }

  async function paymentStats() {
    const [fromKey, toKey] = payRange();
    const students = await listStudents();
    const targets = payScope.value === 'student'
      ? students.filter((s) => s.id === payStudent.value) : students;
    const rows = [];
    for (const student of targets) {
      const payments = await listPayments({
        studentId: student.id, dateFrom: fromKey, dateTo: toKey,
      });
      const balance = await studentBalance(student.id);
      rows.push({
        student,
        paid_lessons: balance.paid_lessons,
        conducted: balance.conducted,
        remaining: balance.remaining,
        debt: balance.debt,
        amount: payments.reduce((sum, p) => sum + Number(p.amount || 0), 0),
      });
    }
    return rows;
  }

  async function renderPayPreview() {
    const box = clear($('rep-pay-preview'));
    const rows = await paymentStats();
    const [fromKey, toKey] = payRange();
    box.appendChild(h('p', {
      text: `Период: ${fromKey ? keyToRu(fromKey) : 'начало'} — ${toKey ? keyToRu(toKey) : 'сегодня'} · учеников: ${rows.length}`,
    }));
    const total = rows.reduce((sum, r) => sum + r.amount, 0);
    box.appendChild(h('p', { class: 'muted', text: `Сумма оплат за период: ${money(total, currency())}` }));
  }

  $('rep-pay-print').addEventListener('click', async () => {
    const rows = await paymentStats();
    printReport('Статистика оплат', '',
      ['Ученик', 'Оплачено занятий', 'Проведено', 'Остаток', 'Долг', 'Сумма оплат'],
      rows.map((r) => [r.student.full_name, r.paid_lessons, r.conducted, r.remaining,
        r.debt, money(r.amount, currency())]));
  });

  $('rep-pay-csv').addEventListener('click', async () => {
    const rows = await paymentStats();
    exportCsv(['Ученик', 'Оплачено занятий', 'Проведено', 'Остаток', 'Долг', 'Сумма оплат'],
      rows.map((r) => [r.student.full_name, r.paid_lessons, r.conducted, r.remaining,
        r.debt, r.amount]), 'payments.csv');
    toast('CSV сохранён', 'ok');
  });

  $('rep-pay-pdf').addEventListener('click', () => {
    const params = new URLSearchParams();
    const [fromKey, toKey] = payRange();
    if (fromKey) params.set('date_from', fromKey);
    if (toKey) params.set('date_to', toKey);
    if (payScope.value === 'student') params.set('student_id', payStudent.value);
    serverDownload(`/api/reports/payments.pdf?${params}`, 'payments.pdf');
  });
  $('rep-pay-xlsx').addEventListener('click', () => {
    const params = new URLSearchParams();
    const [fromKey, toKey] = payRange();
    if (fromKey) params.set('date_from', fromKey);
    if (toKey) params.set('date_to', toKey);
    if (payScope.value === 'student') params.set('student_id', payStudent.value);
    serverDownload(`/api/reports/payments.xlsx?${params}`, 'payments.xlsx');
  });

  /* --------------------- Отчёт для родителей -------------------- */

  $('rep-parent-pdf').addEventListener('click', () => {
    const params = new URLSearchParams();
    const fromKey = $('rep-parent-from').value;
    const toKey = $('rep-parent-to').value;
    if (fromKey) params.set('date_from', fromKey);
    if (toKey) params.set('date_to', toKey);
    serverDownload(
      `/api/reports/parent/${$('rep-parent-student').value}.pdf?${params}`,
      'parent-report.pdf');
  });

  $('rep-parent-copy').addEventListener('click', async () => {
    const text = await parentReportText();
    try {
      await navigator.clipboard.writeText(text);
      toast('Текст отчёта скопирован', 'ok');
    } catch (e) {
      // Фолбэк для старых браузеров.
      const area = h('textarea', { style: 'position:fixed;opacity:0' });
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      toast('Текст отчёта скопирован', 'ok');
    }
  });

  $('rep-parent-mail').addEventListener('click', async () => {
    const student = (await listStudents()).find((s) => s.id === $('rep-parent-student').value);
    const text = await parentReportText();
    const subject = encodeURIComponent(`Отчёт по занятиям: ${student ? student.full_name : ''}`);
    const body = encodeURIComponent(text);
    const address = encodeURIComponent(student && student.parent_email ? student.parent_email : '');
    window.location.href = `mailto:${address}?subject=${subject}&body=${body}`;
  });

  await renderSchedulePreview();
  await renderPayPreview();

  /* --------------------------- Хелперы --------------------------- */

  async function lessonTitle(lesson) {
    if (lesson.type === 'group') {
      const group = groups.find((g) => g.id === lesson.group_id);
      return group ? group.name : 'Группа';
    }
    const student = students.find((s) => s.id === lesson.student_id);
    return student ? student.full_name : 'Ученик';
  }

  async function parentReportText() {
    const settings = getSettings();
    const student = students.find((s) => s.id === $('rep-parent-student').value);
    const fromKey = $('rep-parent-from').value;
    const toKey = $('rep-parent-to').value;
    const payments = await listPayments({
      studentId: student.id, dateFrom: fromKey, dateTo: toKey,
    });
    const allLessons = await listLessons({
      studentId: student.id, fromKey, toKey,
    });
    const charges = await studentCharges(student.id);
    const chargedIds = new Set(charges.map((c) => c.lesson_id));
    const lessons = allLessons.filter((l) => l.status === 'conducted' && chargedIds.has(l.id));
    const balance = await studentBalance(student.id);

    const lines = [
      `Отчёт по ученику: ${student.full_name}`,
      `Период: ${fromKey ? keyToRu(fromKey) : '—'} — ${toKey ? keyToRu(toKey) : '—'}`,
      '',
      'Оплаты:',
    ];
    if (payments.length) {
      for (const p of payments) {
        lines.push(`  ${keyToRu(dateKey(parseISO(p.paid_at)))} — ${money(p.amount, currency())}, ` +
          `${p.lessons_count} зан. (${METHOD_LABELS[p.method] || p.method})`);
      }
    } else {
      lines.push('  нет оплат за период');
    }
    lines.push('', 'Проведённые занятия:');
    if (lessons.length) {
      for (const lesson of lessons) {
        lines.push(`  ${keyToRu(dateKey(parseISO(lesson.start_at)))} ${fmtTime(parseISO(lesson.start_at))}` +
          ` — ${lesson.subject || 'занятие'}`);
      }
    } else {
      lines.push('  нет занятий за период');
    }
    lines.push('',
      `Оплачено занятий: ${balance.paid_lessons}`,
      `Проведено: ${balance.conducted}`,
      `Осталось оплаченных: ${balance.remaining}`);
    if (balance.debt) lines.push(`Задолженность: ${balance.debt} зан.`);
    lines.push('', `${settings.teacher_name || ''}, ${settings.school_name || ''}`);
    return lines.join('\n');
  }
}

/** Скачивание серверного отчёта с понятной офлайн-ошибкой. */
function serverDownload(path, filename) {
  if (!isOnline()) {
    toast('Скачивание PDF и XLSX доступно только онлайн. Печать и CSV работают офлайн.', 'error');
    return;
  }
  downloadFile(path, filename).catch((error) => toast(error.message, 'error'));
}

/** Печать отчёта через браузер (доступно офлайн). */
function printReport(title, subtitle, headers, rows) {
  const existing = document.getElementById('print-area');
  if (existing) existing.remove();

  const area = h('div', { id: 'print-area', class: 'print-report' });
  const settings = getSettings();
  area.appendChild(h('h2', { text: title }));
  if (subtitle) area.appendChild(h('p', { text: subtitle }));
  area.appendChild(h('p', {
    text: `${settings.school_name || ''} · ${settings.teacher_name || ''}`,
  }));

  const table = h('table');
  const thead = h('thead');
  thead.appendChild(h('tr', {}, headers.map((header) => h('th', { text: header }))));
  const tbody = h('tbody');
  for (const row of rows) {
    tbody.appendChild(h('tr', {}, row.map((cell) => h('td', { text: String(cell ?? '') }))));
  }
  table.appendChild(thead);
  table.appendChild(tbody);
  area.appendChild(table);
  document.body.appendChild(area);
  document.body.classList.add('printing');
  window.addEventListener('afterprint', () => {
    document.body.classList.remove('printing');
    area.remove();
  }, { once: true });
  window.print();
}