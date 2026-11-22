/** Страница «Оплаты»: таблица с фильтрами, итоги, должники. */

import {
  allMembers, listGroups, listPayments, listStudents, lowBalanceStudents, removeEntity,
} from './store.js';
import {
  METHOD_LABELS, balancePill, clear, confirmDialog, currency, h, money, toast,
} from './ui.js';
import { dateKey, parseISO } from './time.js';
import { openPaymentForm } from './forms.js';

export async function initPayments() {
  const table = document.getElementById('payments-table');
  if (!table) return;
  const tbody = table.querySelector('tbody');

  const filters = { student: '', group: '', method: '', from: '', to: '' };

  function readFilters() {
    filters.student = document.getElementById('pay-filter-student').value;
    filters.group = document.getElementById('pay-filter-group').value;
    filters.method = document.getElementById('pay-filter-method').value;
    filters.from = document.getElementById('pay-from').value;
    filters.to = document.getElementById('pay-to').value;
  }

  for (const id of ['pay-filter-student', 'pay-filter-group', 'pay-filter-method',
    'pay-from', 'pay-to']) {
    document.getElementById(id).addEventListener('change', render);
    document.getElementById(id).addEventListener('input', render);
  }
  document.getElementById('pay-reset').addEventListener('click', () => {
    for (const id of ['pay-filter-student', 'pay-filter-group', 'pay-filter-method',
      'pay-from', 'pay-to']) {
      document.getElementById(id).value = '';
    }
    render();
  });

  async function render() {
    readFilters();
    const [students, groups, members] = await Promise.all([
      listStudents(), listGroups(), allMembers(),
    ]);

    // Заполняем фильтры один раз.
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

    const payments = await listPayments({
      studentId: filters.student,
      groupId: filters.group,
      method: filters.method,
      dateFrom: filters.from,
      dateTo: filters.to,
    });

    const nameOf = (id) => {
      const student = students.find((s) => s.id === id);
      return student ? student.full_name : '—';
    };
    const groupsOf = (studentId) => members
      .filter((m) => m.student_id === studentId)
      .map((m) => groups.find((g) => g.id === m.group_id))
      .filter(Boolean).map((g) => g.name).join(', ');

    const totalAmount = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const totalLessons = payments.reduce((sum, p) => sum + Number(p.lessons_count || 0), 0);
    document.getElementById('pay-sum').textContent = money(totalAmount, currency());
    document.getElementById('pay-lessons').textContent = String(totalLessons);
    document.getElementById('pay-count').textContent = String(payments.length);

    clear(tbody);
    if (!payments.length) {
      tbody.appendChild(h('tr', {}, [h('td', { colspan: '7', class: 'muted', text: 'Платежей нет' })]));
    }
    for (const payment of payments) {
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

    // --- Должники и низкий баланс ---
    const low = await lowBalanceStudents();
    renderListDebtors(low);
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