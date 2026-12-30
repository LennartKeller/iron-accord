/** Screen chrome is drawn at the same scale on every map. No font or icon downloads. */
const paths = {
  menu: 'M2 4H18M2 10H18M2 16H18',
  check: 'M2 10L7 15L18 4',
  close: 'M4 4L16 16M4 16L16 4',
  back: 'M9 4L3 10L9 16M3 10H17',
  arrow: 'M3 10H17M11 4L17 10L11 16',
  next: 'M7 4L13 10L7 16',
  eye: 'M1 10Q10 -3 19 10Q10 23 1 10ZM8 10A2 2 0 1 1 12 10A2 2 0 1 1 8 10Z',
  aim: 'M2 10H6M14 10H18M10 2V6M10 14V18M7 4H4V7M13 4H16V7M4 13V16H7M13 16H16V13',
  fit: 'M3 8V3H8M12 3H17V8M3 12V17H8M12 17H17V12',
  move: 'M2 15H11V6H17M14 3L17 6L14 9',
  wait: 'M6 4V16M14 4V16',
  coin: 'M4 5L8 2H12L16 5V15L12 18H8L4 15ZM10 7V13',
  flag: 'M4 17V3H10V5H17V12H10V10H4',
  panel: 'M2 3H18V17H2ZM12 3V17',
  map: 'M2 5L7 2L13 5L18 2V15L13 18L7 15L2 18ZM7 2V15M13 5V18',
  save: 'M3 3H14L17 6V17H3ZM7 3V8H13V3M7 17V12H13V17',
  settings: 'M2 5H8M12 5H18M2 15H5M9 15H18M8 3H12V7H8ZM5 13H9V17H5Z',
  plus: 'M3 10H17M10 3V17',
  minus: 'M3 10H17',
  play: 'M5 3L17 10L5 17Z',
  star: 'M10 1L13 7L19 8L14 12L15 18L10 15L5 18L6 12L1 8L7 7Z',
};

export type Icon = keyof typeof paths;

export function icon(name: Icon): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'glyph');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Give seats distinct shapes as well as their actual map palette and player number. */
export function insignia(index: number, colour: string) {
  const mark = el('span', 'insignia');
  mark.setAttribute('aria-hidden', 'true');
  mark.dataset.variant = String(index % 6);
  mark.style.setProperty('--seat', colour);
  return mark;
}

/** Spreadsheet-style columns keep long maps unambiguous (Z, AA, AB…). */
export function column(index: number): string {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + (n - 1) % 26) + label;
  }
  return label;
}

export const address = ({ x, y }: { x: number; y: number }) => column(x) + (y + 1);
export const funds = (amount: number) => Math.round(amount).toLocaleString('en-US') + ' G';
