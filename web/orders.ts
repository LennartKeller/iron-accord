import type { Point } from '../src/ui/building-orders.ts';
import { address, el, funds, icon } from '../src/ui/visuals.ts';

export interface MenuItem {
  label: string;
  detail?: string;
  disabled?: boolean;
  icon?: HTMLElement;
  action?: string;
  cost?: number;
  run?(): void;
}

interface Production {
  title: string;
  tile: Point;
  balance: number;
  cancel: () => void;
}

/** One set of order controls. The layout puts them below the map or in the sidebar. */
export function orderMenu(element: HTMLElement, click: () => void) {
  function close() {
    element.hidden = true;
    element.replaceChildren();
  }

  function button(item: MenuItem, production?: Production) {
    const node = el('button', 'chip order');
    const cancel = item.label === 'Cancel';
    const fire = item.action === 'ACTION_FIRE';
    const wait = item.action === 'ACTION_WAIT';
    node.classList.toggle('chip--flat', cancel);
    node.classList.toggle('cancel', cancel);
    node.classList.toggle('chip--primary', fire || item.label.startsWith('Confirm '));
    if (fire || wait) node.append(icon(fire ? 'aim' : 'wait'));
    else if (item.icon) node.append(item.icon);
    const label = el('span', 'label', item.label);
    node.append(label);
    if (production && item.cost !== undefined) {
      node.classList.add('purchase');
      const left = production.balance - item.cost;
      label.append(el('small', '', left < 0 ? funds(-left) + ' short' : funds(left) + ' left'));
      node.append(el('strong', 'cost', funds(item.cost)));
      if (!item.disabled) node.append(icon('next'));
    } else if (item.detail) node.append(el('span', 'cost', item.detail));
    node.disabled = !!item.disabled;
    node.onclick = () => { click(); close(); item.run?.(); };
    return node;
  }

  function open(items: MenuItem[], production?: Production) {
    if (!items.length) { close(); return; }
    element.removeAttribute('style');
    element.replaceChildren();
    element.classList.remove('unit-orders');
    element.classList.toggle('production', !!production);
    element.setAttribute('aria-label', production ? 'Production' : 'Choose an order');
    const actions = items.filter(item => item.label !== '-');
    const compact = !production && actions.length <= 3 && actions.every(item => !item.detail && item.label.length <= 9);
    element.classList.toggle('compact', compact);
    if (production) {
      const locked = actions.filter(item => item.disabled && item.cost !== undefined);
      const ready = actions.filter(item => !item.disabled && item.cost !== undefined);
      const head = el('div', 'production-head');
      const titles = el('div', '');
      titles.append(el('span', 'eyebrow', 'Deploy · ' + address(production.tile)), el('h2', '', production.title));
      const cancel = el('button', 'chip chip--flat');
      cancel.setAttribute('aria-label', 'Cancel production');
      cancel.append(icon('close'));
      cancel.onclick = production.cancel;
      head.append(titles, el('span', 'muted', ready.length + ' affordable'), cancel);
      element.append(head);
      const rows = el('div', 'purchases');
      for (const item of ready) rows.append(button(item, production));
      for (const item of actions) if (item.cost === undefined) rows.append(button(item));
      if (locked.length) {
        const more = el('details', 'unaffordable');
        const cheapest = Math.min(...locked.map(item => item.cost!));
        const title = el('summary', '', `Other units (${locked.length})`);
        title.append(el('span', 'muted', 'From ' + funds(cheapest)));
        more.open = !ready.length;
        more.append(title, ...locked.map(item => button(item, production)));
        rows.append(more);
      }
      element.append(rows);
    } else {
      if (compact) actions.reverse(); // Cancel by the thumb, primary action on the right.
      element.append(...actions.map(item => button(item)));
    }
    element.hidden = false;
    element.scrollTop = 0;
  }
  return { open, close };
}

/** On wide boards, keep the primary button close to the click, away from
 * the planned route. Only the visible board contributes to placement. */
export function positionOrders(
  controls: HTMLElement, anchor: Point, bounds: DOMRect, radius: number, route: Point[], units: Point[],
): DOMRect | undefined {
  if (getComputedStyle(controls).position !== 'fixed') {
    controls.removeAttribute('style');
    return;
  }
  const { width, height } = controls.getBoundingClientRect();
  const margin = 8;
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
  const primary = controls.querySelector<HTMLElement>('.chip--primary')
    ?? controls.querySelector<HTMLElement>('.order:not(.cancel)') ?? controls;
  const flip = anchor.x - bounds.left < width / 2;
  controls.style.flexDirection = flip ? 'row-reverse' : 'row';
  const offset = primary.offsetLeft + primary.offsetWidth / 2;
  const x = clamp(anchor.x - offset, bounds.left + margin, bounds.right - margin - width);
  const score = (top: number) => {
    const overlaps = (p: Point) => p.x + radius > x && p.x - radius < x + width
      && p.y + radius > top && p.y - radius < top + height;
    return (top < bounds.top + margin || top + height > bounds.bottom - margin ? 10000 : 0)
      + route.filter(overlaps).length * 12 + units.filter(overlaps).length;
  };
  const above = anchor.y - radius - height;
  const below = anchor.y + radius;
  const y = clamp(score(above) <= score(below) ? above : below, bounds.top + margin, bounds.bottom - margin - height);
  controls.style.left = x + 'px';
  controls.style.top = y + 'px';
  return new DOMRect(x - bounds.left, y - bounds.top, width, height);
}
