/**
 * UI-хелперы: создание DOM, модальные окна, уведомления, цвета, подписи статусов.
 */

/* ------------------------------- DOM -------------------------------- */

export function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'html') el.innerHTML = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function renderList(container, items, renderItem, emptyText = 'Нет данных') {
  clear(container);
  if (!items.length) {
    container.appendChild(h('p', { class: 'muted', text: emptyText }));
    return;
  }
  for (const item of items) container.appendChild(renderItem(item));
}

/* ----------------------------- Уведомления --------------------------- */

export function toast(message, type = '') {
  const root = document.getElementById('toast-root');
  const node = h('div', { class: `toast ${type}`, text: message });
  root.appendChild(node);
  setTimeout(() => node.remove(), 4200);
}

/* --------------------------- Модальные окна -------------------------- */

export function openModal({ title, body, actions = [], onClose }) {
  const root = document.getElementById('modal-root');
  root.hidden = false;
  clear(root);

  const modal = h('div', { class: 'modal' });
  const inner = h('div', { class: 'modal-inner' });
  inner.appendChild(h('button', {
    class: 'modal-close', type: 'button', text: '×',
    onclick: () => close(),
  }));
  if (title) inner.appendChild(h('h2', { text: title }));
  const bodyNode = typeof body === 'string' ? h('div', { html: body }) : body;
  inner.appendChild(bodyNode);
  if (actions.length) {
    const actionsNode = h('div', { class: 'modal-actions' });
    for (const action of actions) {
      actionsNode.appendChild(h('button', {
        class: `btn ${action.className || ''}`,
        type: 'button',
        text: action.label,
        onclick: () => action.onClick && action.onClick({ close }),
      }));
    }
    inner.appendChild(actionsNode);
  }
  modal.appendChild(inner);
  root.appendChild(modal);

  function close(result) {
    root.hidden = true;
    clear(root);
    document.removeEventListener('keydown', onKey);
    root.removeEventListener('click', onOverlayClick);
    if (onClose) onClose(result);
  }
  function onKey(event) {
    if (event.key === 'Escape') close();
  }
  function onOverlayClick(event) {
    if (event.target === root) close();
  }
  document.addEventListener('keydown', onKey);
  root.addEventListener('click', onOverlayClick);

  return { close, root: inner };
}

export function confirmDialog(message, { title = 'Подтверждение', confirmLabel = 'Удалить',
  danger = true } = {}) {
  return new Promise((resolve) => {
    const body = h('p', { text: message });
    openModal({
      title,
      body,
      actions: [
        // close(result) передаёт результат в onClose — иначе resolve(false)
        // из onClose сработал бы раньше и подтверждение всегда было бы «нет».
        { label: 'Отмена', onClick: ({ close }) => close(false) },
        {
          label: confirmLabel,
          className: danger ? 'danger' : 'primary',
          onClick: ({ close }) => close(true),
        },
      ],
      onClose: (result) => resolve(result === true),
    });
  });
}

/* ------------------------------ Формы -------------------------------- */

/** Универсальное поле формы. */
export function field({ name, label, type = 'text', value = '', options = null,
  required = false, placeholder = '', attrs = {} }) {
  let input;
  if (type === 'select') {
    input = h('select', { name, ...attrs });
    for (const option of options || []) {
      const opt = h('option', { value: option.value, text: option.label });
      if (String(option.value) === String(value)) opt.selected = true;
      input.appendChild(opt);
    }
  } else if (type === 'textarea') {
    input = h('textarea', { name, rows: '3', placeholder, ...attrs });
    input.value = value ?? '';
  } else {
    input = h('input', { name, type, placeholder, required, ...attrs });
    input.value = value ?? '';
  }
  return h('label', { class: 'field' }, [h('span', { text: label }), input]);
}

export function checkbox({ name, label, checked = false }) {
  const input = h('input', { type: 'checkbox', name });
  input.checked = !!checked;
  return h('label', { class: 'check' }, [input, h('span', { text: label })]);
}

export function readForm(form) {
  const data = {};
  for (const el of form.querySelectorAll('input, select, textarea')) {
    if (!el.name) continue;
    if (el.type === 'checkbox') data[el.name] = el.checked;
    else data[el.name] = el.value;
  }
  return data;
}

/* ------------------------------ Статусы ------------------------------ */

export const STATUS_LABELS = {
  planned: 'Запланировано',
  conducted: 'Проведено',
  cancelled_teacher: 'Отменено учителем',
  cancelled_student: 'Отменено учеником',
  rescheduled: 'Перенесено',
};

export const STATUS_ICONS = {
  planned: '◷',
  conducted: '✓',
  cancelled_teacher: '✕',
  cancelled_student: '✕',
  rescheduled: '→',
};

export const METHOD_LABELS = { cash: 'Наличные', transfer: 'Перевод', card: 'Карта' };
export const ATT_LABELS = { present: 'Был', absent: 'Не был', sick: 'Болел' };

export function statusBadge(status) {
  const kind = status === 'conducted' ? 'ok'
    : (status === 'planned' ? '' : 'err');
  return h('span', {
    class: `badge ${kind}`,
    text: `${STATUS_ICONS[status] || ''} ${STATUS_LABELS[status] || status}`,
  });
}

/* ------------------------------- Цвета ------------------------------- */

export const PALETTE = [
  '#FF8700', '#6EAC06', '#FFB45C', '#B7E66A', '#1B140B',
  '#C0392B', '#2F6F4E', '#8A5A2B', '#A33E6B', '#4C6B8A',
  '#7A4DB3', '#0F8A8A', '#C98A00', '#6B7A1F', '#B3541E',
];

/** Контрастный цвет текста для плитки заданного HEX-фона. */
export function contrastText(hex) {
  const clean = String(hex || '#FF8700').replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  // Яркость по рекомендации WCAG.
  const brightness = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return brightness > 0.5 ? '#1B140B' : '#ffffff';
}

export function isValidHex(value) {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(String(value || '').trim());
}

/** Палитра + произвольный HEX. */
export function colorPicker(current, onChange) {
  const wrap = h('div', { class: 'color-picker' });
  const hidden = h('input', { type: 'hidden', name: 'color' });
  hidden.value = current || PALETTE[0];

  const swatches = h('div', {
    class: 'filters',
    style: 'gap:6px;margin-bottom:8px',
  });
  for (const color of PALETTE) {
    const btn = h('button', {
      type: 'button',
      class: 'mini-btn',
      title: color,
      style: `background:${color};width:30px;height:30px;border-radius:8px;` +
        `border:${color === hidden.value ? '3px solid #1B140B' : '1px solid #EADDC7'}`,
    });
    btn.addEventListener('click', () => {
      hidden.value = color;
      hexInput.value = color;
      for (const node of swatches.querySelectorAll('button')) {
        node.style.border = '1px solid #EADDC7';
      }
      btn.style.border = '3px solid #1B140B';
      if (onChange) onChange(color);
    });
    swatches.appendChild(btn);
  }

  const hexInput = h('input', {
    type: 'text', name: 'color_hex', placeholder: '#FF8700', maxlength: '7',
    style: 'max-width:150px',
  });
  hexInput.value = current || PALETTE[0];
  hexInput.addEventListener('change', () => {
    if (isValidHex(hexInput.value)) {
      hidden.value = hexInput.value.trim();
      if (onChange) onChange(hidden.value);
    } else {
      hexInput.value = hidden.value;
      toast('Цвет задаётся в формате HEX, например #FF8700', 'error');
    }
  });

  wrap.appendChild(swatches);
  wrap.appendChild(hidden);
  wrap.appendChild(h('div', { class: 'filters' }, [
    h('span', { class: 'muted', text: 'Или свой HEX:' }), hexInput,
  ]));
  return wrap;
}

/* ------------------------------ Прочее ------------------------------- */

export function money(value, currency = '₽') {
  const number = Number(value || 0);
  return `${number.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ${currency}`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function currency() {
  return (window.APP_SETTINGS && window.APP_SETTINGS.currency) || '₽';
}

/** Баланс-плашка: зелёная/красная в зависимости от остатка. */
export function balancePill(balance) {
  const remaining = balance.remaining ?? 0;
  const debt = balance.debt ?? 0;
  const cls = debt > 0 ? 'err' : (remaining > 0 ? 'ok' : 'err');
  const text = debt > 0 ? `Долг ${debt} зан.` : `${remaining} зан. оплачено`;
  return h('span', { class: `balance-pill ${cls}`, text });
}

export function downloadBlob(content, filename, mime = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: filename });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Универсальный экспорт таблицы в CSV (работает офлайн). */
export function exportCsv(headers, rows, filename) {
  const escape = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + [headers, ...rows]
    .map((row) => row.map(escape).join(';')).join('\r\n');
  downloadBlob(csv, filename, 'text/csv;charset=utf-8');
}