/**
 * Настройки, резервное копирование и загрузка демо-данных.
 */

import {
  createSeries, exportBackup, getSettings, importBackup, saveEntity, saveSettings, uuid,
} from './store.js';
import { clear, downloadBlob, h, readForm, toast, openModal, field, PALETTE } from './ui.js';
import { keyMinutesToUtc, shiftKey, dateKey, toISO } from './time.js';
import { setTimezone } from './time.js';

export async function initSettings() {
  const form = document.getElementById('settings-form');
  if (!form) return;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = readForm(form);
    const parsed = {
      work_start: values.work_start || '08:00',
      work_end: values.work_end || '22:00',
      grid_step: Number(values.grid_step || 30),
      default_lesson_duration: Number(values.default_lesson_duration || 60),
      charge_for_cancelled_by_student: !!values.charge_for_cancelled_by_student,
      charge_for_sick: !!values.charge_for_sick,
      low_balance_threshold: Number(values.low_balance_threshold || 2),
      currency: values.currency || '₽',
      teacher_name: values.teacher_name || '',
      school_name: values.school_name || '',
      timezone: values.timezone || 'Europe/Moscow',
    };
    await saveSettings(parsed);
    setTimezone(parsed.timezone);
    toast('Настройки сохранены', 'ok');
    window.dispatchEvent(new CustomEvent('data-changed'));
  });

  // --- Резервная копия ---
  document.getElementById('backup-export').addEventListener('click', async () => {
    const data = await exportBackup();
    downloadBlob(JSON.stringify(data, null, 2),
      `teacher-journal-backup-${dateKey(new Date())}.json`, 'application/json');
    toast('Бэкап сохранён', 'ok');
  });

  document.getElementById('backup-import').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      const imported = await importBackup(data);
      toast(`Импортировано записей: ${imported}. Нажмите «Синхронизировать», чтобы отправить на сервер.`, 'ok');
      window.dispatchEvent(new CustomEvent('data-changed'));
    } catch (error) {
      toast(`Ошибка импорта: ${error.message}`, 'error');
    }
    event.target.value = '';
  });

  document.getElementById('backup-demo').addEventListener('click', async () => {
    const confirmed = window.confirm('Создать демо-данные (3 группы, 8 учеников, занятия и оплаты)?');
    if (!confirmed) return;
    await seedDemoData();
    toast('Демо-данные добавлены', 'ok');
    window.dispatchEvent(new CustomEvent('data-changed'));
  });
}

/** Демо-данные прямо в браузере (для проверки офлайн-режима). */
async function seedDemoData() {
  const colors = PALETTE;
  const groups = [];
  for (let i = 0; i < 3; i += 1) {
    groups.push(await saveEntity('group', {
      id: uuid(),
      name: ['Математика 9 класс', 'Английский B2', 'Подготовка к ОГЭ'][i],
      subject: ['Математика', 'Английский язык', 'Математика'][i],
      color: colors[i],
      price: 800 + i * 100,
      description: '',
      is_active: true,
    }));
  }

  const students = [];
  for (let i = 0; i < 8; i += 1) {
    students.push(await saveEntity('student', {
      id: uuid(),
      full_name: ['Анна Смирнова', 'Иван Петров', 'Мария Иванова', 'Алексей Козлов',
        'Ольга Новикова', 'Дмитрий Соколова', 'Елена Морозова', 'Павел Волков'][i],
      phone: `+7 900 000-00-${String(10 + i)}`,
      email: `student${i + 1}@example.com`,
      parent_name: i % 2 === 0 ? 'Родитель Родителей' : '',
      parent_phone: i % 2 === 0 ? '+7 901 000-00-00' : '',
      grade: `${7 + (i % 4)} класс`,
      color: colors[(i + 3) % colors.length],
      price: 900 + (i % 3) * 150,
      notes: '',
      is_active: true,
    }));
    // Каждый ученик — в одной или двух группах.
    await saveEntity('group_member', {
      id: uuid(), group_id: groups[i % 3].id, student_id: students[i].id,
    });
    if (i % 2 === 0) {
      await saveEntity('group_member', {
        id: uuid(), group_id: groups[(i + 1) % 3].id, student_id: students[i].id,
      });
    }
  }

  // Занятия на две недели (назад и вперёд от сегодня).
  const todayKey = dateKey(new Date());
  for (let day = -7; day <= 7; day += 1) {
    const key = shiftKey(todayKey, day);
    const weekday = (new Date(`${key}T12:00:00Z`).getUTCDay() + 6) % 7;
    if (weekday >= 5) continue; // выходные
    // Индивидуальные занятия.
    for (let i = 0; i < 2; i += 1) {
      const student = students[(Math.abs(day) + i) % students.length];
      const startMinutes = 10 * 60 + i * 120;
      const record = await saveEntity('lesson', {
        id: uuid(),
        type: 'individual',
        student_id: student.id,
        group_id: null,
        subject: 'Индивидуальное занятие',
        start_at: toISO(keyMinutesToUtc(key, startMinutes)),
        end_at: toISO(keyMinutesToUtc(key, startMinutes + 60)),
        status: day < 0 ? 'conducted' : 'planned',
        note: '',
        location: i % 2 ? 'онлайн' : 'очно',
        location_url: '',
        series_id: null,
      });
      const { syncAttendance } = await import('./store.js');
      await syncAttendance(record);
    }
    // Групповое занятие.
    const group = groups[Math.abs(day) % groups.length];
    const record = await saveEntity('lesson', {
      id: uuid(),
      type: 'group',
      student_id: null,
      group_id: group.id,
      subject: group.subject,
      start_at: toISO(keyMinutesToUtc(key, 17 * 60)),
      end_at: toISO(keyMinutesToUtc(key, 18 * 60 + 30)),
      status: day < 0 ? 'conducted' : 'planned',
      note: '',
      location: 'очно',
      location_url: '',
      series_id: null,
    });
    const { syncAttendance } = await import('./store.js');
    await syncAttendance(record);
  }

  // Оплаты: по одному-два пакета на каждого ученика.
  for (let i = 0; i < students.length; i += 1) {
    await saveEntity('payment', {
      id: uuid(),
      student_id: students[i].id,
      paid_at: toISO(keyMinutesToUtc(shiftKey(todayKey, -14), 12 * 60)),
      amount: students[i].price * 8,
      lessons_count: 8,
      method: ['cash', 'transfer', 'card'][i % 3],
      comment: 'Пакет занятий',
    });
    if (i % 3 === 0) {
      await saveEntity('payment', {
        id: uuid(),
        student_id: students[i].id,
        paid_at: toISO(keyMinutesToUtc(shiftKey(todayKey, -3), 12 * 60)),
        amount: students[i].price * 4,
        lessons_count: 4,
        method: 'cash',
        comment: 'Доплата',
      });
    }
  }
}