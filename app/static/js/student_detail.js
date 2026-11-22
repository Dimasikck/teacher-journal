/**
 * Карточка ученика: вкладки Информация / Занятия / Оплаты / Статистика.
 * Страница загружает собственный модуль (см. student_detail.html).
 */

import {
  getRecord, listAttendance, listGroups, listLessons, listPayments, removeEntity,
  saveEntity, studentBalance, studentCharges, studentGroups,
} from './store.js';
import {
  METHOD_LABELS, STATUS_LABELS, balancePill, clear, confirmDialog, currency, h, money,
  statusBadge, toast,
} from './ui.js';
import { dateKey, fmtDateTime, fmtTime, parseISO } from './time.js';
import { openLessonForm, openPaymentForm, openStudentForm, deleteLessonFlow } from './forms.js';

const studentId = location.pathname.split('/').filter(Boolean).pop();

async function init() {
  const root = document.getElementById('student-tabs');
  if (!root) return;
  const student = await getRecord('student', studentId);
  if (!student) return;

  // --- Вкладки ---
  for (const button of document.querySelectorAll('#student-tabs button')) {
    button.addEventListener('click', () => {
      for (const node of document.querySelectorAll('#student-tabs button')) {
        node.classList.toggle('active', node === button);
      }
      for (const panel of document.querySelectorAll('.tab-panel')) {
        panel.hidden = panel.dataset.panel !== button.dataset.tab;
      }
    });
  }

  document.getElementById('student-edit').addEventListener('click', () =>
    openStudentForm({ student, onSaved: renderAll }));
  document.getElementById('student-delete').addEventListener('click', async () => {
    const confirmed = await confirmDialog(`Удалить ученика «${student.full_name}»?`);
    if (!confirmed) return;
    await removeEntity('student', student.id);
    toast('Ученик удалён', 'ok');
    location.href = '/students';
  });

  async function renderAll() {
    const fresh = (await getRecord('student', studentId)) || student;
    document.getElementById('student-title').textContent = fresh.full_name;
    await renderInfo(fresh);
    await renderLessons(fresh);
    await renderPayments(fresh);
    await renderStats(fresh);
  }

  async function renderInfo(current) {
    // Данные сначала, очистка и заполнение — атомарно (без «моргания»).
    const groups = await studentGroups(current.id);
    const balance = await studentBalance(current.id);
    const box = clear(document.getElementById('student-info'));
    const rows = [
      ['Телефон', current.phone || '—'],
      ['E-mail', current.email || '—'],
      ['Родитель', current.parent_name || '—'],
      ['Телефон родителя', current.parent_phone || '—'],
      ['E-mail родителя', current.parent_email || '—'],
      ['Класс / возраст', current.grade || '—'],
      ['Цена за занятие', money(current.price, currency())],
      ['Группы', groups.map((g) => g.name).join(', ') || '—'],
      ['Статус', current.is_active === false ? 'архив' : 'активный'],
      ['Заметки', current.notes || '—'],
    ];
    for (const [label, value] of rows) {
      box.appendChild(h('div', { class: 'info-row' }, [
        h('div', { class: 'label', text: label }),
        h('div', { text: String(value) }),
      ]));
    }
    box.appendChild(h('div', { class: 'info-row' }, [
      h('div', { class: 'label', text: 'Баланс' }),
      h('div', {}, [
        balancePill(balance),
        h('div', {
          class: 'muted',
          text: `оплачено ${balance.paid_lessons} зан. · проведено ${balance.conducted} · ` +
            `осталось ${balance.remaining}${balance.debt ? ` · долг ${balance.debt}` : ''}`,
        }),
      ]),
    ]));
  }

  async function renderLessons() {
    const lessons = await listLessons({ studentId: student.id });
    const tbody = clear(document.querySelector('#student-lessons tbody'));
    if (!lessons.length) {
      tbody.appendChild(h('tr', {}, [h('td', { colspan: '6', class: 'muted', text: 'Занятий пока нет' })]));
      return;
    }
    for (const lesson of [...lessons].reverse()) {
      const attendance = await listAttendance(lesson.id);
      const charged = attendance.some((a) => a.student_id === student.id && a.charged);
      tbody.appendChild(h('tr', {}, [
        h('td', { text: dateKey(parseISO(lesson.start_at)).split('-').reverse().join('.') }),
        h('td', { text: `${fmtTime(parseISO(lesson.start_at))}–${fmtTime(parseISO(lesson.end_at))}` }),
        h('td', { text: lesson.subject || '—' }),
        h('td', {}, [statusBadge(lesson.status)]),
        h('td', { text: charged ? 'да' : 'нет' }),
        h('td', {}, [
          h('div', { class: 'row-actions' }, [
            h('button', {
              class: 'mini-btn', text: 'Открыть',
              onclick: () => openLessonForm({ lesson, onSaved: renderAll }),
            }),
            h('button', {
              class: 'mini-btn', text: 'Удалить',
              onclick: async () => {
                await deleteLessonFlow(lesson, renderAll);
              },
            }),
          ]),
        ]),
      ]));
    }
  }

  async function renderPayments() {
    const payments = await listPayments({ studentId: student.id });
    const tbody = clear(document.querySelector('#student-payments tbody'));
    if (!payments.length) {
      tbody.appendChild(h('tr', {}, [h('td', { colspan: '6', class: 'muted', text: 'Оплат пока нет' })]));
      return;
    }
    for (const payment of payments) {
      tbody.appendChild(h('tr', {}, [
        h('td', { text: dateKey(parseISO(payment.paid_at)).split('-').reverse().join('.') }),
        h('td', { text: money(payment.amount, currency()) }),
        h('td', { text: String(payment.lessons_count) }),
        h('td', { text: METHOD_LABELS[payment.method] || payment.method }),
        h('td', { text: payment.comment || '—' }),
        h('td', {}, [
          h('div', { class: 'row-actions' }, [
            h('button', {
              class: 'mini-btn', text: 'Изменить',
              onclick: () => openPaymentForm({ payment, onSaved: renderAll }),
            }),
            h('button', {
              class: 'mini-btn', text: 'Удалить',
              onclick: async () => {
                const confirmed = await confirmDialog(
                  'Удалить платёж? Он будет помечен как удалённый и не будет учитываться в балансе.');
                if (!confirmed) return;
                await removeEntity('payment', payment.id);
                toast('Платёж удалён', 'ok');
                renderAll();
              },
            }),
          ]),
        ]),
      ]));
    }
  }

  async function renderStats() {
    const [balance, payments, charges] = await Promise.all([
      studentBalance(student.id),
      listPayments({ studentId: student.id }),
      studentCharges(student.id),
    ]);
    const monthKey = dateKey(new Date()).slice(0, 7);
    const monthPayments = payments.filter((p) => dateKey(parseISO(p.paid_at)).startsWith(monthKey));
    const monthIncome = monthPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const box = clear(document.getElementById('student-stats'));

    for (const [label, value] of [
      ['Оплачено занятий всего', balance.paid_lessons],
      ['Проведено (списано) занятий', balance.conducted],
      ['Осталось оплаченных', balance.remaining],
      ['Задолженность (зан.)', balance.debt],
      ['Сумма оплат всего', money(balance.paid_amount, currency())],
      ['Доход за текущий месяц', money(monthIncome, currency())],
    ]) {
      box.appendChild(h('div', { class: 'info-row' }, [
        h('div', { class: 'label', text: label }),
        h('div', { text: String(value) }),
      ]));
    }
    const actions = h('div', { class: 'actions', style: 'margin-top:12px' }, [
      h('a', {
        class: 'btn', href: `/api/reports/parent/${student.id}.pdf`, text: 'Отчёт для родителей (PDF)',
      }),
      h('a', {
        class: 'btn', href: `/api/reports/student/${student.id}.pdf`, text: 'Детальный отчёт (PDF)',
      }),
    ]);
    box.appendChild(actions);
    box.appendChild(h('p', {
      class: 'muted',
      text: 'PDF-отчёты формирует сервер — для их скачивания нужно соединение. ' +
        'Печать страницы и CSV доступны офлайн.',
    }));
  }

  window.addEventListener('data-changed', renderAll);
  window.addEventListener('data-synced', renderAll);
  await renderAll();
}

init();