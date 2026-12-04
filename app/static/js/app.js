/**
 * Точка входа приложения: открытие локальной базы, синхронизация,
 * маршрутизация страниц, общие действия (создание занятия/ученика/группы/платежа).
 */

import { openDB, countOutbox, getMeta } from './db.js';
import { initSync, runSync, updateStatus } from './sync.js';
import { loadSettings, listStudents, listLessons } from './store.js';
import { openLessonForm, openStudentForm, openGroupForm, openPaymentForm } from './forms.js';
import { toast } from './ui.js';
import { setTimezone } from './time.js';

import { initDashboard } from './dashboard.js';
import { initCalendar } from './calendar.js';
import { initJournal } from './journal.js';
import { initStudents } from './students.js';
import { initGroups } from './groups.js';
import { initPayments } from './payments.js';
import { initReports } from './reports.js';
import { initSettings } from './settings.js';

async function main() {
  // Страница входа: локальная база и синхронизация не нужны.
  if (!window.APP_USER) return;

  await openDB();
  const settings = await loadSettings();
  setTimezone(settings.timezone);

  wireGlobalActions();
  await initSync();

  const page = document.body.dataset.page;
  const routes = {
    dashboard: initDashboard,
    calendar: initCalendar,
    journal: initJournal,
    students: initStudents,
    groups: initGroups,
    payments: initPayments,
    reports: initReports,
    settings: initSettings,
  };
  if (routes[page]) await routes[page]();

  await warnIfFirstLaunchOffline();
  handleInstallPrompt();

  // Любое локальное изменение отправляем на сервер с небольшой задержкой.
  let syncTimer = null;
  window.addEventListener('data-changed', () => {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => runSync(), 1500);
  });
}

/** Кнопки «+ Занятие / + Ученик / + Группа / + Платёж» на всех страницах. */
function wireGlobalActions() {
  document.body.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const studentId = target.dataset.student || '';
    const onSaved = () => window.dispatchEvent(new CustomEvent('data-changed'));
    if (action === 'new-lesson') {
      openLessonForm({
        defaults: studentId ? { student_id: studentId, type: 'individual' } : {},
        onSaved,
      });
    } else if (action === 'new-student') {
      openStudentForm({ onSaved });
    } else if (action === 'new-group') {
      openGroupForm({ onSaved });
    } else if (action === 'new-payment') {
      openPaymentForm({ studentId, onSaved });
    }
  });
}

/** Предупреждение, если приложение впервые открыто офлайн без данных. */
async function warnIfFirstLaunchOffline() {
  if (navigator.onLine) return;
  const token = await getMeta('lastSyncToken', 0);
  const students = await listStudents();
  if (!token && !students.length) {
    toast('Приложение открыто офлайн впервые: данных пока нет. ' +
      'Подключитесь к интернету для первой синхронизации.', 'error');
  }
}

/** Кнопка «Установить на экран» (PWA). */
function handleInstallPrompt() {
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    const nav = document.querySelector('.top-nav') || document.querySelector('.bottom-nav');
    if (!nav || document.getElementById('install-button')) return;
    const button = document.createElement('button');
    button.id = 'install-button';
    button.className = 'link-button';
    button.textContent = 'Установить';
    button.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      button.remove();
    });
    nav.appendChild(button);
  });
}

main().catch((error) => {
  console.error(error);
  toast('Ошибка запуска приложения: ' + error.message, 'error');
});