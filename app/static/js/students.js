/** Страница «Ученики»: список с поиском, фильтрами, сортировкой и балансом. */

import {
  allMembers, balancesMap, listGroups, listStudents, removeEntity,
} from './store.js';
import { balancePill, clear, confirmDialog, h, toast } from './ui.js';
import { openStudentForm, openPaymentForm } from './forms.js';

export async function initStudents() {
  const table = document.getElementById('students-table');
  if (!table) return;
  const tbody = table.querySelector('tbody');

  const filters = { search: '', group: '', status: 'active', sort: 'name' };

  function readFilters() {
    filters.search = document.getElementById('student-search').value.trim().toLowerCase();
    filters.group = document.getElementById('student-filter-group').value;
    filters.status = document.getElementById('student-filter-status').value;
    filters.sort = document.getElementById('student-sort').value;
  }

  for (const id of ['student-search', 'student-filter-group', 'student-filter-status', 'student-sort']) {
    document.getElementById(id).addEventListener('input', () => { readFilters(); render(); });
    document.getElementById(id).addEventListener('change', () => { readFilters(); render(); });
  }

  async function render() {
    readFilters();
    const [students, groups, members, balances] = await Promise.all([
      listStudents(), listGroups(), allMembers(), balancesMap(),
    ]);

    // Фильтр по группе в выпадающем списке.
    const groupSelect = document.getElementById('student-filter-group');
    if (groupSelect.options.length <= 1) {
      for (const group of groups) {
        groupSelect.appendChild(h('option', { value: group.id, text: group.name }));
      }
    }

    const inGroup = (studentId) => !filters.group
      || members.some((m) => m.group_id === filters.group && m.student_id === studentId);

    let rows = students.filter((student) => {
      if (filters.status === 'active' && student.is_active === false) return false;
      if (filters.status === 'archived' && student.is_active !== false) return false;
      if (!inGroup(student.id)) return false;
      if (!filters.search) return true;
      const haystack = [student.full_name, student.phone, student.email,
        student.parent_name, student.parent_phone].join(' ').toLowerCase();
      return haystack.includes(filters.search);
    });

    if (filters.sort === 'balance') {
      rows.sort((a, b) => (balances[a.id]?.remaining ?? 0) - (balances[b.id]?.remaining ?? 0));
    } else if (filters.sort === 'recent') {
      rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    }

    clear(tbody);
    if (!rows.length) {
      tbody.appendChild(h('tr', {}, [h('td', { colspan: '5', class: 'muted', text: 'Ученики не найдены' })]));
      return;
    }

    for (const student of rows) {
      const groupNames = members
        .filter((m) => m.student_id === student.id)
        .map((m) => groups.find((g) => g.id === m.group_id))
        .filter(Boolean).map((g) => g.name).join(', ');
      const row = h('tr', {}, [
        h('td', {}, [
          h('div', { style: 'display:flex;align-items:center;gap:8px' }, [
            h('span', {
              style: `width:12px;height:12px;border-radius:4px;background:${student.color || '#FF8700'};flex:0 0 auto`,
            }),
            h('a', { href: `/students/${student.id}`, text: student.full_name }),
          ]),
          student.is_active === false ? h('div', { class: 'muted', text: 'архив' }) : null,
        ]),
        h('td', {}, [
          h('div', { text: student.phone || '' }),
          h('div', { class: 'muted', text: student.email || '' }),
        ]),
        h('td', { text: groupNames || '—' }),
        h('td', {}, [balancePill(balances[student.id] || { remaining: 0, debt: 0 })]),
        h('td', {}, [
          h('div', { class: 'row-actions' }, [
            h('button', {
              class: 'mini-btn', text: 'Изменить',
              onclick: () => openStudentForm({ student, onSaved: render }),
            }),
            h('button', {
              class: 'mini-btn', text: '+ Платёж',
              onclick: () => openPaymentForm({ studentId: student.id }),
            }),
            h('button', {
              class: 'mini-btn', text: 'Удалить',
              onclick: async () => {
                const confirmed = await confirmDialog(`Удалить ученика «${student.full_name}»?`);
                if (!confirmed) return;
                await removeEntity('student', student.id);
                toast('Ученик удалён', 'ok');
                render();
              },
            }),
          ]),
        ]),
      ]);
      tbody.appendChild(row);
    }
  }

  window.addEventListener('data-changed', render);
  window.addEventListener('data-synced', render);
  await render();
}