import { api } from './network.js';
import { button, el, paragraph, time } from './elements.js';

const labels = {
  open: '未办', draft: '拟订中', dispatched: '已发出', settled: '已结算',
};

export function mountDirectory({ select, active, alert }) {
  const form = document.querySelector('#filter');
  const results = document.querySelector('#results');
  const navigation = document.querySelector('#pagination');
  let page = 0;
  let settings = {};
  let pending;

  async function revise() {
    pending?.abort();
    const current = pending = new AbortController();
    try {
      const listing = await api('notices', { ...settings, offset: page, limit: 12 }, { signal: current.signal });
      if (pending !== current) return;
      const nodes = listing.rows.map(({ id, title, day, status, start, end }) => el('li', {},
        button([title, el('small', {}, day, ' · ', time(start), '—', time(end), ' · ', labels[status])],
          () => select(id), { 'data-notice': id, 'aria-current': String(active() === id) })));
      results.replaceChildren(paragraph('共 ' + listing.total + ' 项'), el('ul', {}, nodes));
      const go = offset => () => {
        page = offset;
        revise();
      };
      navigation.replaceChildren(
        button('上一页', go(Math.max(0, page - listing.limit)), { disabled: page === 0 ? '' : null }),
        button('下一页', go(page + listing.limit), { disabled: page + listing.limit >= listing.total ? '' : null }),
      );
    } catch (error) {
      if (error.name !== 'AbortError') alert(error.message);
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const chosen = new FormData(form);
    settings = { q: chosen.get('search'), status: chosen.get('status') };
    page = 0;
    revise();
  });

  return revise;
}
