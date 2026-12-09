export function el(tag, attrs = {}, ...content) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) node.setAttribute(name, String(value));
  }
  node.append(...content.flat().filter(item => item !== null && item !== undefined));
  return node;
}

export function button(text, run, attrs = {}) {
  const control = el('button', { type: 'button', ...attrs }, text);
  if (run) control.addEventListener('click', run);
  return control;
}

export function paragraph(text, attrs) {
  return el('p', attrs, text);
}

export function time(slot) {
  return String(Math.floor(slot / 4)).padStart(2, '0') + ':' + String(slot % 4 * 15).padStart(2, '0');
}

export function number(value, unit = '') {
  return value === null || value === undefined ? '—' : value.toLocaleString('zh-CN') + unit;
}

export function cash(quarterCents) {
  return (quarterCents / 400).toFixed(2) + ' 元';
}

export function table(headers, rows, label) {
  const head = el('thead', {}, el('tr', {}, headers.map(text => el('th', { scope: 'col' }, text))));
  const body = el('tbody', {}, rows.map(row => el('tr', {}, row.map(text => el('td', {}, text)))));
  return el('div', { class: 'table-scroll', role: 'region', 'aria-label': label, tabindex: '0' },
    el('table', {}, head, body));
}

export function field(text, name, attrs = {}, type = 'input') {
  return el('label', {}, text, el(type, { name, required: '', ...attrs }));
}

export function choices(text, name, options) {
  return el('label', {}, text,
    el('select', { name }, options.map(option => el('option', { value: option[0] }, option[1]))));
}

export function tasks(text, controls, submit) {
  const submitter = button(text, null, { type: 'submit' });
  const form = el('form', { class: 'work' }, controls, submitter);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submitter.disabled = true;
    try {
      await submit(Object.fromEntries(new FormData(form)));
    } finally {
      submitter.disabled = false;
    }
  });
  return form;
}

export function series(input, span) {
  const values = input.trim().split(/[\s,，]+/u);
  if (values.length !== span || values.some(item => !/^\d{1,5}$/.test(item))) {
    throw new Error('请按时段顺序填写 ' + span + ' 个非负整数');
  }
  return values.map(Number);
}

export function disclosure(title, content) {
  return el('details', {}, el('summary', {}, title), content);
}
