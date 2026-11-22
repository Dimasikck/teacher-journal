/** Страница группы: состав, добавление/удаление учеников, занятия группы. */

import {
  allMembers, balancesMap, getRecord, groupStudents, listAttendance, listLessons,
  removeEntity, saveEntity, studentBalance,
} from './store.js';
import { balancePill, clear, confirmDialog, h, toast } from './ui.js';
import { dateKey, fmtTime, parseISO } from './time.js';
import {
  deleteLessonFlow, openGroupForm, openLessonForm, openStudentPicker,
} from './forms.js';
import { uuid } from './store.js';

const groupId = location.pathname.split('/').filter(Boolean).pop();

async function init() {
  const root = document.getElementById('group-students');
  if (!root) return;

  document.getElementById('group-edit').addEventListener('click', async () => {
    const group = await getRecord('group', groupId);
    openGroupForm({ group, onSaved: renderAll });
  });
  document.getElementById('group-delete').addEventListener('click', async () => {
    const group = await getRecord('group', groupId);
    const confirmed = await confirmDialog(`Удалить группу «${group ? group.name : ''}»?`);
    if (!confirmed) return;
    await removeEntity('group', groupId);
    toast('Группа удалена', 'ok');
    location.href = '/groups';
  });
  document.getElementById('group-add-students').addEventListener('click', async () => {
    const members = await allMembers();
    const current = members.filter((m) => m.group_id === groupId);
    await openStudentPicker({
      selectedIds: current.map((m) => m.student_id),
      onConfirm: async (selected) => {
        // Добавляем новых и убираем снятых отметку (мягкое удаление членства).
        for (const studentId of selected) {
          if (!current.some((m) => m.student_id === studentId)) {
            await saveEntity('group_member', {
              id: uuid(), group_id: groupId, student_id: studentId,
            });
          }
        }
        for (const member of current) {
          if (!selected.includes(member.student_id)) {
            await removeEntity('group_member', member.id);
          }
        }
        toast('Состав группы обновлён', 'ok');
        renderAll();
      },
    });
  });

  async function renderAll() {
    // Сначала собираем все данные, затем один раз атомарно перерисовываем
    // таблицы — список не «моргает» пустым во время фоновой синхронизации.
    const group = await getRecord('group', groupId);
    const students = await groupStudents(groupId);
    const balances = await balancesMap();
    const lessons = await listLessons({ groupId });
    const members = await allMembers();
    const memberCount = members.filter((m) => m.group_id === groupId).length;
    const attendanceByLesson = new Map();
    for (const lesson of lessons) {
      attendanceByLesson.set(lesson.id, await listAttendance(lesson.id));
    }

    if (group) document.getElementById('group-title').textContent = group.name;

    // --- Состав ---
    const tbody = clear(document.querySelector('#group-students tbody'));
    if (!students.length) {
      tbody.appendChild(h('tr', {}, [h('td', { colspan: '4', class: 'muted', text: 'В группе пока нет учеников' })]));
    }
    for (const student of students) {
      tbody.appendChild(h('tr', {}, [
        h('td', {}, [
          h('div', { style: 'display:flex;align-items:center;gap:8px' }, [
            h('span', {
              style: `width:12px;height:12px;border-radius:4px;background:${student.color || '#FF8700'}`,
            }),
            h('a', { href: `/students/${student.id}`, text: student.full_name }),
          ]),
        ]),
        h('td', {}, [
          h('div', { text: student.phone || '' }),
          h('div', { class: 'muted', text: student.email || '' }),
        ]),
        h('td', {}, [balancePill(balances[student.id] || { remaining: 0, debt: 0 })]),
        h('td', {}, [
          h('button', {
            class: 'mini-btn', text: 'Убрать из группы',
            onclick: async () => {
              const members = await allMembers();
              const member = members.find((m) =>
                m.group_id === groupId && m.student_id === student.id);
              if (!member) return;
              await removeEntity('group_member', member.id);
              toast('Ученик убран из группы', 'ok');
              renderAll();
            },
          }),
        ]),
      ]));
    }

    // --- Занятия группы ---
    const lessonBody = clear(document.querySelector('#group-lessons tbody'));
    if (!lessons.length) {
      lessonBody.appendChild(h('tr', {}, [
        h('td', { colspan: '5', class: 'muted', text: 'Занятий группы пока нет' }),
      ]));
    }
    for (const lesson of [...lessons].reverse()) {
      const attendance = attendanceByLesson.get(lesson.id) || [];
      const present = attendance.filter((a) => a.status === 'present').length;
      const row = h('tr', {}, [
        h('td', { text: dateKey(parseISO(lesson.start_at)).split('-').reverse().join('.') }),
        h('td', { text: `${fmtTime(parseISO(lesson.start_at))}–${fmtTime(parseISO(lesson.end_at))}` }),
        h('td', { text: lesson.subject || '—' }),
        h('td', { text: lesson.status }),
        h('td', { text: memberCount ? `${present}/${memberCount}` : '—' }),
      ]);
      row.style.cursor = 'pointer';
      row.addEventListener('click', () => openLessonForm({ lesson, onSaved: renderAll }));
      lessonBody.appendChild(row);
    }
  }

  window.addEventListener('data-changed', renderAll);
  window.addEventListener('data-synced', renderAll);
  await renderAll();
}

init();