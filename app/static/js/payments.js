/**
 * Страница «Оплаты»: таблица платежей с фильтрами, итоги за месяц,
 * разбивка оплаченных занятий по месяцам (сумма за каждый месяц),
 * подытоги по месяцам в таблице, список должников.
 */

import {
  allMembers, listGroups, listPayments, listStudents, lowBalanceStudents, removeEntity,
} from './store.js';
import {
  METHOD_LABELS, balancePill, clear, confirmDialog, currency, h, money, toast,
} from './ui.js';
import { dateKey, daysInMonth, monthLabel, parseISO } from './time.js';
import { openPaymentForm } from './forms.js';

export async function initPayments() {
  const table = document.getElementById('payments-table');
  if (!table) return;
  const tbody = table.querySelector('tbody');

  const filters = { student: '', group: '', method: '', month: '', from: '', to: '' };

  function readFilters() {
    filters.student = document.getElementById('pay-filter-student').value;
    filters.group = document.getElementById('pay-filter-group').value;
    filters.method = document.getElementById('pay-filter-method').value;
    filters.month = document.getElementById('pay-filter-month').value;
    filters.from = document.getElementById('pay-from').value;
    filters.to = document.getElementById('pay-to').value;
    if (filters.month) {
      // Выбранный месяц задаёт диапазон дат (перекрывает ручные даты).
      const lastDay = daysInMonth(`${filters.month}-01`);
      filters.from = `${filters.month}-01`;
      filters.to = `${filters.month}-${String(lastDay).padStart(2, '0')}`;
    }
  }

  for (const id of ['pay-filter-student', 'pay-filter-group', 'pay-filter-method',
    'pay-filter-month', 'pay-from', 'pay-to']) {
    document.getElementById(id).addEventListener('change', render);
    document.getElementById(id).addEventListener('input', render);
  }
  document.getElementById('pay-reset').addEventListener('click', () => {
    for (const id of ['pay-filter-student', 'pay-filter-group', 'pay-filter-method',
      'pay-filter-month', 'pay-from', 'pay-to']) {
      document.getElementById(id).value = '';
    }
    render();
  });

  /** Группировка платежей по месяцам: 'YYYY-MM' -> {count, lessons, amount}. */
  function groupByMonth(payments) {
    const map = new Map();
    for (const payment of payments) {
      const key = dateKey(parseISO(payment.paid_at)).slice(0, 7);
      const entry = map.get(key) || { count: 0, lessons: 0, amount: 0 };
      entry.count += 1;
      entry.lessons += Number(payment.lessons_count || 0);
      entry.amount += Number(payment.amount || 0);
      map.set(key, entry);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }

  async function render() {
    readFilters();
    const [students, groups, members] = await Promise.all([
      listStudents(), listGroups(), allMembers(),
    ]);

    // Заполняем фильтры учеников и групп один раз.
    const studentSelect = document.getElementById('pay-filter-student');
    const groupSelect = document.getElementById('pay-filter-group');
    if (studentSelect.options.length <= 1) {
      for (const student of students) {
        studentSelect.appendChild(h('option', { value: student.id, text: student.full_name }));
      }
      for (const group of groups) {
        groupSelect.appendChild(h('option', { value: group.id, text: group.name }));
      }
    }
    studentSelect.value = filters.student;
    groupSelect.value = filters.group;

    // Все платежи по фильтрам, кроме месяца (для разбивки по месяцам).
    const filtered = await listPayments({
      studentId: filters.student,
      groupId: filters.group,
      method: filters.method,
      dateFrom: filters.from,
      dateTo: filters.to,
    });

    // Список месяцев для фильтра (по всем платежам ученика/группы без ограничения дат).
    const monthSelect = document.getElementById('pay-filter-month');
    const monthOptions = groupByMonth(await listPayments({
      studentId: filters.student,
      groupId: filters.group,
      method: filters.method,
    }));
    clear(monthSelect);
    monthSelect.appendChild(h('option', { value: '', text: 'Все месяцы' }));
    for (const [key] of monthOptions) {
      monthSelect.appendChild(h('option', { value: key, text: monthLabel(key) }));
    }
    monthSelect.value = filters.month;

    const months = groupByMonth(filtered);
    const payments = filters.month
      ? filtered.filter((p) => dateKey(parseISO(p.paid_at)).slice(0, 7) === filters.month)
      : filtered;

    // --- Карточки: итоги за выбранный месяц (а не общая сумма за всё время) ---
    const scopeLabel = filters.month ? monthLabel(filters.month) : 'период';
    document.getElementById('pay-sum-title').textContent = `Сумма: ${scopeLabel}`;
    document.getElementById('pay-lessons-title').textContent = `Оплачено занятий: ${scopeLabel}`;
    document.getElementById('pay-count-title').textContent = `Платежей: ${scopeLabel}`;
    const totalAmount = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const totalLessons = payments.reduce((sum, p) => sum + Number(p.lessons_count || 0), 0);
    document.getElementById('pay-sum').textContent = money(totalAmount, currency());
    document.getElementById('pay-lessons').textContent = String(totalLessons);
    document.getElementById('pay-count').textContent = String(payments.length);

    // --- Разбивка по месяцам: сколько оплачено занятий и сумма за каждый месяц ---
    const monthsBody = clear(document.querySelector('#payments-months tbody'));
    if (!months.length) {
      monthsBody.appendChild(h('tr', {}, [
        h('td', { colspan: '4', class: 'muted', text: 'Платежей нет' }),
      ]));
    }
    for (const [key, entry] of months) {
      monthsBody.appendChild(h('tr', {
        class: key === filters.month ? 'subtotal' : '',
      }, [
        h('td', {}, [
          h('span', { class: 'title', text: monthLabel(key) }),
        ]),
        h('td', { text: String(entry.count) }),
        h('td', { text: String(entry.lessons) }),
        h('td', { class: 'right', text: money(entry.amount, currency()) }),
      ]));
    }
    if (months.length > 1) {
      const all = months.reduce((acc, [, entry]) => ({
        count: acc.count + entry.count,
        lessons: acc.lessons + entry.lessons,
        amount: acc.amount + entry.amount,
      }), { count: 0, lessons: 0, amount: 0 });
      monthsBody.appendChild(h('tr', { class: 'subtotal' }, [
        h('td', { text: 'Всего за выбранные месяцы' }),
        h('td', { text: String(all.count) }),
        h('td', { text: String(all.lessons) }),
        h('td', { class: 'right', text: money(all.amount, currency()) }),
      ]));
    }

    // --- Таблица платежей с подытогом по каждому месяцу ---
    const nameOf = (id) => {
      const student = students.find((s) => s.id === id);
      return student ? student.full_name : '—';
    };
    const groupsOf = (studentId) => members
      .filter((m) => m.student_id === studentId)
      .map((m) => groups.find((g) => g.id === m.group_id))
      .filter(Boolean).map((g) => g.name).join(', ');

    clear(tbody);
    if (!payments.length) {
      tbody.appendChild(h('tr', {}, [
        h('td', { colspan: '7', class: 'muted', text: 'Платежей нет' }),
      ]));
    } else {
      let currentMonth = null;
      let subtotal = { count: 0, lessons: 0, amount: 0 };
      const flushSubtotal = () => {
        if (!currentMonth) return;
        tbody.appendChild(h('tr', { class: 'subtotal' }, [
          h('td', { colspan: '2', text: `Итого за ${monthLabel(currentMonth)}` }),
          h('td', { text: money(subtotal.amount, currency()) }),
          h('td', { text: String(subtotal.lessons) }),
          h('td', { colspan: '3', text: `платежей: ${subtotal.count}` }),
        ]));
      };
      for (const payment of payments) {
        const key = dateKey(parseISO(payment.paid_at)).slice(0, 7);
        if (key !== currentMonth) {
          flushSubtotal();
          currentMonth = key;
          subtotal = { count: 0, lessons: 0, amount: 0 };
        }
        subtotal.count += 1;
        subtotal.lessons += Number(payment.lessons_count || 0);
        subtotal.amount += Number(payment.amount || 0);

        tbody.appendChild(h('tr', {}, [
          h('td', { text: dateKey(parseISO(payment.paid_at)).split('-').reverse().join('.') }),
          h('td', {}, [
            h('a', { href: `/students/${payment.student_id}`, text: nameOf(payment.student_id) }),
            h('div', { class: 'muted', text: groupsOf(payment.student_id) }),
          ]),
          h('td', { text: money(payment.amount, currency()) }),
          h('td', { text: String(payment.lessons_count) }),
          h('td', { text: METHOD_LABELS[payment.method] || payment.method }),
          h('td', { text: payment.comment || '—' }),
          h('td', {}, [
            h('div', { class: 'row-actions' }, [
              h('button', {
                class: 'mini-btn', text: 'Изменить',
                onclick: () => openPaymentForm({ payment, onSaved: render }),
              }),
              h('button', {
                class: 'mini-btn', text: 'Удалить',
                onclick: async () => {
                  const confirmed = await confirmDialog(
                    'Удалить платёж? Действие обратимо только повторным созданием платежа.');
                  if (!confirmed) return;
                  await removeEntity('payment', payment.id);
                  toast('Платёж удалён', 'ok');
                  render();
                },
              }),
            ]),
          ]),
        ]));
      }
      flushSubtotal();
    }

    // --- Должники и низкий баланс ---
    renderListDebtors(await lowBalanceStudents());
  }

  function renderListDebtors(low) {
    const box = clear(document.getElementById('payments-debtors'));
    if (!low.length) {
      box.appendChild(h('p', { class: 'muted', text: 'Должников нет, все балансы в норме.' }));
      return;
    }
    for (const student of low) {
      box.appendChild(h('div', { class: 'list-item' }, [
        h('div', { class: 'grow' }, [
          h('a', { href: `/students/${student.id}`, class: 'title', text: student.full_name }),
          h('div', { class: 'muted', text: student.phone || '' }),
        ]),
        balancePill(student.balance),
        h('button', {
          class: 'mini-btn', text: '+ Платёж',
          onclick: () => openPaymentForm({ studentId: student.id, onSaved: render }),
        }),
      ]));
    }
  }

  window.addEventListener('data-changed', render);
  window.addEventListener('data-synced', render);
  await render();
}