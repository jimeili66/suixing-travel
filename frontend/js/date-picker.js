/* Interactive iOS 26 Liquid Glass calendar popover for <input type="date"> fields. */

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const CALENDAR_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="4"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';

export function parseISODate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

export function formatISODate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function shanghaiTodayISO(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function buildCalendarMonth(year, month, { selected = '', min = '', max = '', today = '' } = {}) {
  const firstDayOfWeek = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const startDate = new Date(Date.UTC(year, month - 1, 1 - firstDayOfWeek));
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const current = new Date(startDate.getTime() + i * 86400000);
    const y = current.getUTCFullYear();
    const m = current.getUTCMonth() + 1;
    const d = current.getUTCDate();
    const iso = formatISODate(y, m, d);
    const disabled = Boolean((min && iso < min) || (max && iso > max));
    cells.push({
      iso,
      day: d,
      inMonth: y === year && m === month,
      isSelected: Boolean(selected && iso === selected),
      isToday: Boolean(today && iso === today),
      disabled,
    });
  }
  return {
    year,
    month,
    label: `${year}年 ${month}月`,
    cells,
  };
}

function shiftMonth(year, month, delta) {
  const next = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 };
}

export function mountDatePickers(root) {
  if (!root) return () => {};
  const doc = root.ownerDocument;
  const inputs = [...root.querySelectorAll('input[type="date"]')];
  if (!inputs.length) return () => {};

  const controllers = [];

  const closeAll = (except = null) => {
    for (const ctrl of controllers) {
      if (ctrl !== except) ctrl.close();
    }
  };

  for (const input of inputs) {
    if (input.closest('.date-input-wrap')) continue;

    const wrap = doc.createElement('div');
    wrap.className = 'date-input-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.append(input);

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'date-picker-trigger';
    trigger.setAttribute('aria-label', '打开日期表');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.tabIndex = -1;
    trigger.innerHTML = CALENDAR_ICON;
    wrap.append(trigger);

    const host = input.closest('label') || wrap;
    const popover = doc.createElement('div');
    popover.className = 'ios-calendar-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', '选择日期');
    popover.hidden = true;
    host.insertAdjacentElement('afterend', popover);

    let viewYear = 2026;
    let viewMonth = 1;

    const syncViewFromInput = () => {
      const parsed = parseISODate(input.value) || parseISODate(input.min) || parseISODate(shanghaiTodayISO());
      viewYear = parsed.year;
      viewMonth = parsed.month;
    };

    const render = () => {
      const today = shanghaiTodayISO();
      const min = input.min || '';
      const max = input.max || '';
      const model = buildCalendarMonth(viewYear, viewMonth, {
        selected: input.value || '',
        min,
        max,
        today,
      });
      const todayDisabled = Boolean((min && today < min) || (max && today > max));
      popover.innerHTML = `
        <div class="ios-cal-head">
          <div class="ios-cal-nav">
            <button type="button" class="ios-cal-nav-btn" data-cal-prev aria-label="上个月">‹</button>
            <strong class="ios-cal-title" data-cal-title>${model.label}</strong>
            <button type="button" class="ios-cal-nav-btn" data-cal-next aria-label="下个月">›</button>
          </div>
          <button type="button" class="ios-cal-today-btn" data-cal-today ${todayDisabled ? 'disabled' : ''}>今天</button>
        </div>
        <div class="ios-cal-weekdays" aria-hidden="true">${WEEKDAYS.map(day => `<span>${day}</span>`).join('')}</div>
        <div class="ios-cal-grid" role="grid">
          ${model.cells.map(cell => {
            const classes = ['ios-cal-day'];
            if (!cell.inMonth) classes.push('is-outside');
            if (cell.isToday) classes.push('is-today');
            if (cell.isSelected) classes.push('is-selected');
            return `<button type="button" class="${classes.join(' ')}" data-cal-date="${cell.iso}" aria-label="${cell.iso}" aria-pressed="${cell.isSelected ? 'true' : 'false'}" ${cell.disabled ? 'disabled' : ''}>${cell.day}</button>`;
          }).join('')}
        </div>
      `;
    };

    const ctrl = {
      wrap,
      host,
      popover,
      isOpen: () => !popover.hidden,
      open() {
        if (input.disabled) return;
        closeAll(ctrl);
        syncViewFromInput();
        render();
        popover.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        popover.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      },
      close() {
        if (popover.hidden) return;
        popover.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      },
    };
    controllers.push(ctrl);

    const openFromInput = () => {
      if (!ctrl.isOpen()) ctrl.open();
    };

    input.addEventListener('click', openFromInput);
    input.addEventListener('input', () => {
      if (ctrl.isOpen()) {
        const parsed = parseISODate(input.value);
        if (parsed) {
          viewYear = parsed.year;
          viewMonth = parsed.month;
        }
        render();
      }
    });

    trigger.addEventListener('mousedown', event => {
      event.preventDefault();
    });
    trigger.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (ctrl.isOpen()) ctrl.close();
      else ctrl.open();
    });

    popover.addEventListener('click', event => {
      event.stopPropagation();
      const target = event.target.closest('button');
      if (!target || target.disabled) return;
      if (target.hasAttribute('data-cal-prev')) {
        const next = shiftMonth(viewYear, viewMonth, -1);
        viewYear = next.year;
        viewMonth = next.month;
        render();
        return;
      }
      if (target.hasAttribute('data-cal-next')) {
        const next = shiftMonth(viewYear, viewMonth, 1);
        viewYear = next.year;
        viewMonth = next.month;
        render();
        return;
      }
      if (target.hasAttribute('data-cal-today')) {
        const today = shanghaiTodayISO();
        input.value = today;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        ctrl.close();
        return;
      }
      const picked = target.getAttribute('data-cal-date');
      if (picked) {
        input.value = picked;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        ctrl.close();
      }
    });

    const form = input.closest('form');
    if (form) {
      form.addEventListener('submit', () => ctrl.close());
    }
  }

  const onRootClick = event => {
    const inside = controllers.some(ctrl => ctrl.host.contains(event.target) || ctrl.popover.contains(event.target));
    if (!inside) closeAll();
  };

  const onRootKeydown = event => {
    if (event.key === 'Escape' && controllers.some(ctrl => ctrl.isOpen())) {
      event.preventDefault();
      event.stopPropagation();
      closeAll();
    }
  };

  root.addEventListener('click', onRootClick);
  root.addEventListener('keydown', onRootKeydown, true);

  return () => {
    closeAll();
    root.removeEventListener('click', onRootClick);
    root.removeEventListener('keydown', onRootKeydown, true);
  };
}
