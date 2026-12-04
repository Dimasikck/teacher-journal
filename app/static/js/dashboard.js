/** Дашборд: занятия сегодня и завтра, ближайшие, низкий баланс, доход за месяц. */

import {
  listGroups, listLessons, listPayments, listStudents, lowBalanceStudents,
} from './store.js';
import { balancePill, clear, currency, h, money, renderList, statusBadge } from './ui.js';
import { dateKey, fmtDateTime, fmtTime, parseISO, shiftKey } from './time.js';
import { openLessonForm, openPaymentForm } from './forms.js';

export async function initDashboard() {
  if (!document.getElementById('dashboard-cards')) return;

  async function render() {
    const todayKey = dateKey(new Date());
    const tomorrowKey = shiftKey(todayKey, 1);
    const monthStart = `${todayKey.slice(0, 8)}01`;
    const [todayLessons, tomorrowLessons, weekLessons, students, groups, low, payments] =
      await Promise.all([
        listLessons({ fromKey: todayKey, toKey: todayKey }),
        listLessons({ fromKey: tomorrowKey, toKey: tomorrowKey }),
        listLessons({ fromKey: todayKey, toKey: shiftKey(todayKey, 6) }),
        listStudents(),
        listGroups(),
        lowBalanceStudents(),
        listPayments({ dateFrom: monthStart }),
      ]);
    const title = (lesson) => lessonTitle(lesson, students, groups);

    // Один вид строки для списков «сегодня» и «завтра»: клик открывает занятие.
    const lessonItem = (lesson) => {
      const item = h('div', { class: 'list-item' }, [
        h('div', { class: 'grow' }, [
          h('div', {
            class: 'title',
            text: `${fmtTime(parseISO(lesson.start_at))}–${fmtTime(parseISO(lesson.end_at))} · ${title(lesson)}`,
          }),
          h('div', { class: 'muted', text: lesson.subject || '' }),
        ]),
        statusBadge(lesson.status),
      ]);
      item.style.cursor = 'pointer';
      item.addEventListener('click', () => openLessonForm({ lesson, onSaved: render }));
      return item;
    };

    document.getElementById('stat-today').textContent = String(todayLessons.length);
    document.getElementById('stat-upcoming').textContent = String(weekLessons.length);
    document.getElementById('stat-low').textContent = String(low.length);
    const income = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    document.getElementById('stat-income').textContent = money(income, currency());

    // --- Занятия на сегодня ---
    renderList(document.getElementById('today-list'), todayLessons, lessonItem,
      'Сегодня занятий нет');

    // --- Расписание на завтра ---
    let tomorrowBox = document.getElementById('tomorrow-box');
    if (!tomorrowBox) {
      tomorrowBox = h('section', { class: 'panel', id: 'tomorrow-box' });
      document.getElementById('today-list').closest('.panel').after(tomorrowBox);
    }
    // renderList очищает контейнер, поэтому список собираем отдельно
    // и затем показываем панель целиком вместе с заголовком.
    const tomorrowList = h('div', { class: 'list' });
    renderList(tomorrowList, tomorrowLessons, lessonItem, 'Завтра занятий нет');
    clear(tomorrowBox);
    tomorrowBox.appendChild(h('h2', { text: 'Расписание на завтра' }));
    tomorrowBox.appendChild(tomorrowList);

    // --- Ближайшие занятия ---
    const upcoming = weekLessons.filter((l) => parseISO(l.start_at) > new Date()).slice(0, 6);
    let upcomingBox = document.getElementById('upcoming-box');
    if (!upcomingBox) {
      upcomingBox = h('section', { class: 'panel', id: 'upcoming-box' });
      document.getElementById('tomorrow-box').after(upcomingBox);
    }
    const upcomingList = h('div', { class: 'list' });
    renderList(upcomingList, upcoming, (lesson) => h('div', { class: 'list-item' }, [
      h('div', { class: 'grow', text: `${fmtDateTime(parseISO(lesson.start_at))} · ${title(lesson)}` }),
      h('span', { class: 'badge', text: lesson.subject || '' }),
    ]), 'Ближайших занятий нет');
    clear(upcomingBox);
    upcomingBox.appendChild(h('h2', { text: 'Ближайшие занятия' }));
    upcomingBox.appendChild(upcomingList);

    // --- Низкий баланс и должники ---
    renderList(document.getElementById('low-balance-list'), low.slice(0, 12), (student) =>
      h('div', { class: 'list-item' }, [
        h('div', { class: 'grow' }, [
          h('a', { href: `/students/${student.id}`, class: 'title', text: student.full_name }),
          h('div', { class: 'muted', text: student.phone || '' }),
        ]),
        balancePill(student.balance),
        h('button', {
          class: 'mini-btn', type: 'button', text: '+ Платёж',
          onclick: () => openPaymentForm({ studentId: student.id, onSaved: render }),
        }),
      ]), 'Все балансы в порядке');
  }

  window.addEventListener('data-changed', render);
  window.addEventListener('data-synced', render);
  await render();
}

function lessonTitle(lesson, students, groups) {
  if (lesson.type === 'group') {
    const group = groups.find((g) => g.id === lesson.group_id);
    return group ? `Группа «${group.name}»` : 'Групповое занятие';
  }
  const student = students.find((s) => s.id === lesson.student_id);
  return student ? student.full_name : 'Индивидуальное занятие';
}