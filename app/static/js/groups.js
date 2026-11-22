/** Страница «Группы»: карточки групп с цветом и числом учеников. */

import { allMembers, listGroups, removeEntity } from './store.js';
import { confirmDialog, contrastText, h, toast } from './ui.js';
import { openGroupForm } from './forms.js';

export async function initGroups() {
  const root = document.getElementById('groups-list');
  if (!root) return;

  async function render() {
    const [groups, members] = await Promise.all([listGroups(), allMembers()]);
    root.textContent = '';
    if (!groups.length) {
      root.appendChild(h('p', { class: 'muted', text: 'Групп пока нет. Создайте первую группу.' }));
      return;
    }
    for (const group of groups) {
      const count = members.filter((m) => m.group_id === group.id).length;
      const card = h('div', { class: 'group-card' }, [
        h('div', { class: 'swatch', style: `background:${group.color || '#6EAC06'}` }),
        h('div', { class: 'grow' }, [
          h('a', { href: `/groups/${group.id}`, class: 'title', text: group.name }),
          h('div', { class: 'muted', text: group.subject || '' }),
          h('div', {}, [
            h('span', {
              class: 'badge',
              style: `background:${group.color || '#6EAC06'};color:${contrastText(group.color)}`,
              text: `${count} учеников`,
            }),
            group.is_active === false ? h('span', { class: 'badge warn', text: 'архив' }) : null,
          ]),
        ]),
        h('div', { class: 'row-actions' }, [
          h('button', {
            class: 'mini-btn', text: 'Изменить',
            onclick: () => openGroupForm({ group, onSaved: render }),
          }),
          h('button', {
            class: 'mini-btn', text: 'Удалить',
            onclick: async () => {
              const confirmed = await confirmDialog(`Удалить группу «${group.name}»?`);
              if (!confirmed) return;
              await removeEntity('group', group.id);
              toast('Группа удалена', 'ok');
              render();
            },
          }),
        ]),
      ]);
      root.appendChild(card);
    }
  }

  window.addEventListener('data-changed', render);
  window.addEventListener('data-synced', render);
  await render();
}