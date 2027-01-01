'use strict';
// The dashboard view. The C# host owns every offer and every edit; this file draws what it is told
// and sends back what the seller did. Opened in a plain browser it runs on sample.js instead.

const host = window.chrome && window.chrome.webview;
const SORTS = [['attention', 'Needs attention'], ['site', 'Site place'], ['price', 'Price rank'], ['lowest', 'Lowest'], ['soldat', 'Others sold at'], ['mine', 'You sold at'], ['cost', 'Your price'], ['stock', 'Stock'], ['sold', 'Sold'], ['name', 'Name']];
const VIEWS = [['live', 'Live'], ['paused', 'Paused'], ['closed', 'Closed']];
const PERIODS = [7, 30, 90];
const EXTEND_TIMES = [['Minute5', '5 min'], ['Minute15', '15 min'], ['Minute30', '30 min'], ['Hour1', '1 hour'], ['Hour3', '3 hours'], ['Hour6', '6 hours']];
const EXTEND_REASONS = [['WaitingForBuyer', 'Waiting for the buyer'], ['InGameCoordination', 'Meeting in game'], ['PreparationDelay', 'Still preparing'], ['TechnicalIssue', 'Technical issue']];
const PROMISES = [['Minute5', '5 min'], ['Minute20', '20 min'], ['Hour1', '1 hour'], ['Hour2', '2 hours'], ['Hour3', '3 hours'], ['Hour5', '5 hours'], ['Hour8', '8 hours'], ['Hour12', '12 hours'], ['Day1', '1 day'], ['Day2', '2 days'], ['Day3', '3 days'], ['Day7', '7 days']];
const MAX_BULK = 50;
// The five places in the rail and the pages inside each. The keys are the host's own names for the pages.
const GROUPS = [
  ['today', 'Today', ['home']],
  ['orders', 'Orders', ['orders', 'requests']],
  ['offers', 'Offers', ['offers', 'stock', 'rivals']],
  ['money', 'Money', ['sales', 'finance']],
  ['insights', 'Insights', ['insights', 'customers']],
];
const TAB_NAMES = { home: 'Today', orders: 'Orders', requests: 'Requests', customers: 'Customers', offers: 'Offers', stock: 'Stock', rivals: 'Ideas', sales: 'Sales', finance: 'Finance', insights: 'Your shop' };
const SVG = 'http://www.w3.org/2000/svg';
// Currency offers carry no image of their own.
const COIN = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#16181d"/><circle cx="100" cy="100" r="66" fill="#f2b632"/><circle cx="100" cy="100" r="50" fill="none" stroke="#a8740f" stroke-width="7"/><rect x="92" y="68" width="16" height="64" fill="#a8740f"/></svg>');

const DARK_STORE = 'darkTheme';
let state = { theme: 'dark', sort: 'attention', offers: [], orders: [], notices: [], sales: { days: 30, ready: false }, best: [], back: [], order: null };
let tab = 'home';
let view = 'live';
let filter = '';
let selected = null;
let pickedOrder = null;
let ordersShown = 'open';
let ordersAsked = false;  // false: the page picks what is waiting, or the last 30 days when nothing is
let orderFilter = '';
let personFind = '';           // the item search on Per person; it stays when you open someone else
let marketShown = 'missing';
let bulk = null;      // { game, percent, promise, ask } while the bulk panel is open
let asking = null;    // the order action waiting for its second click: 'deliver' or 'extend'
let extendTime = 'Minute15';
let extendReason = 'WaitingForBuyer';
let editing = null;   // the field being typed in, which a redraw must leave alone
let updateNotes = false;   // the update's list of changes, opened from the strip
let drag = null;      // { id, price, held }: a price picked on the sales line, not sent until Save price
let fresh = null;     // a field just focused by the pointer, whose selection the click would clear
let menu = null;      // the one small menu that is open: 'alerts', 'req:<id>' or 'give:<order id>'
const opened = new Set();   // the folds and "?" notes the seller has open
const lastIn = {};    // the page last used in each group, so going back to a group lands where you were
let offerTab = 'sellers';   // the offer panel's view: sellers | sales | rules

const send = (type, data) => host ? host.postMessage(Object.assign({ type }, data)) : window.sampleSend && window.sampleSend(type, data);

// The host locks the dashboard after a while without a touch, and clicks inside the page never reach its window.
let lastActive = 0;
for (const kind of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
  addEventListener(kind, () => {
    const now = Date.now();
    if (now - lastActive < 30000) return;
    lastActive = now;
    send('active');
  }, { capture: true, passive: true });
}

// ---------- elements ----------

function h(tag, attrs, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'value') node.value = value;
    node.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function s(tag, attrs, ...kids) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
  node.append(...kids);
  return node;
}

// One icon family: 24 px grid, 2 px round strokes, drawn here.
const icon = (...paths) => s('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, ...paths.map(d => s('path', { d })));
const ICONS = {
  today: ['M4 11 12 4l8 7', 'M6 9.5V20h12V9.5', 'M10 20v-5h4v5'],
  orders: ['M4 8.5 12 4l8 4.5v7L12 20l-8-4.5z', 'M4 8.5l8 4.5 8-4.5', 'M12 13v7'],
  offers: ['M4 4h8l8 8-8 8-8-8z', 'M8.5 8.5h.01'],
  money: ['M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', 'M4 7l11-3v3', 'M16 13.5h.01'],
  insights: ['M5 20v-6', 'M12 20V5', 'M19 20v-9'],
  bell: ['M6 16V10a6 6 0 0 1 12 0v6l1.5 2h-15z', 'M10 21h4'],
  mute: ['M6 16V10a6 6 0 0 1 9-5.2', 'M18 11v5l1.5 2h-15', 'M10 21h4', 'M20 4 4 20'],
  refresh: ['M20 11a8 8 0 0 0-14.5-3.5L4 9', 'M4 4v5h5', 'M4 13a8 8 0 0 0 14.5 3.5L20 15', 'M20 20v-5h-5'],
  moon: ['M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z'],
  sun: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5'],
  settings: ['M4 7h9M17 7h3M4 17h3M11 17h9', 'M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z', 'M9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'],
  search: ['M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z', 'M20 20l-4.5-4.5'],
  plus: ['M12 6v12M6 12h12'], minus: ['M6 12h12'], ok: ['M5 12.5 10 17l9-10'], cross: ['M7 7l10 10M17 7 7 17'],
  warn: ['M12 4 3 19.5h18z', 'M12 10v4', 'M12 16.8h.01'],
  dots: ['M6 12h.01M12 12h.01M18 12h.01'], pen: ['M5 19l1-4L16 5l3 3L9 18z'], right: ['M9 6l6 6-6 6'], down: ['M6 9l6 6 6-6'],
  columns: ['M4 5h16v14H4z', 'M10 5v14M15 5v14'], bolt: ['M13 3 5 13.5h6L10 21l9-11h-6.5z'], message: ['M4 5h16v11H10l-4 4v-4H4z'],
};
const ico = name => icon(...ICONS[name]);
const logo = () => s('svg', { viewBox: '0 0 256 256', class: 'logo', 'aria-hidden': 'true' },
  s('path', { d: 'M150 80H102a25 25 0 0 0 0 50h52a25 25 0 0 1 0 50H76', class: 'glyph' }),
  s('circle', { cx: 200, cy: 66, r: 22, class: 'ping' }));
const plus = () => ico('plus');
const minus = () => ico('minus');
const okMark = () => ico('ok');
const warn = () => ico('warn');
const cross = () => ico('cross');

const triangle = up => s('svg', { viewBox: '0 0 10 8', class: 'tri', 'aria-hidden': 'true' },
  s('path', { d: up ? 'M0 8 5 0l5 8z' : 'M0 0l5 8 5-8z' }));

// Keeps focus, scroll and loaded pictures across redraws, which plain replacement would lose.
function morph(old, next) {
  if (old.nodeType !== next.nodeType || old.nodeName !== next.nodeName) {
    old.replaceWith(next);
    return;
  }
  if (old.nodeType === 3) {
    if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue;
    return;
  }
  if (old.nodeType !== 1) return;
  const flipped = old.getAttribute('data-flip') !== next.getAttribute('data-flip') && old.hasAttribute('data-flip');
  for (const { name } of [...old.attributes]) if (!next.hasAttribute(name)) old.removeAttribute(name);
  for (const { name, value } of [...next.attributes]) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  if ((old.nodeName === 'INPUT' || old.nodeName === 'TEXTAREA') && old !== editing && old.value !== next.value) old.value = next.value;
  // A reused tick box takes the new item's tick, not the one the last item had.
  if (old.nodeName === 'INPUT' && (old.type === 'checkbox' || old.type === 'radio') && old.checked !== next.checked) old.checked = next.checked;
  if (flipped) flip(old);

  const keyed = new Map();
  for (const kid of old.childNodes) if (kid.nodeType === 1 && kid.dataset.key) keyed.set(kid.dataset.key, kid);
  let at = old.firstChild;
  for (const kid of [...next.childNodes]) {
    const key = kid.nodeType === 1 && kid.dataset.key;
    const match = key ? keyed.get(key) : at;
    if (!match) {
      old.insertBefore(kid, at);
      continue;
    }
    if (match !== at) old.insertBefore(match, at);
    at = match.nextSibling;
    morph(match, kid);
  }
  while (at) {
    const gone = at;
    at = at.nextSibling;
    gone.remove();
  }
  if (old.nodeName === 'SELECT' && old.dataset.value !== undefined) old.value = old.dataset.value;
}

// A place that changes turns over like a departures board, the one flourish in the tables.
function flip(node) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  node.animate([{ transform: 'rotateX(-88deg)' }, { transform: 'rotateX(0)' }],
    { duration: 280, easing: 'cubic-bezier(.23,1,.32,1)' });
}

// ---------- sortable tables ----------
// A click on a column heading sorts that table: numbers and dates most first, words A to Z. A second click turns
// it round, a third puts the table's own order back. Each table keeps its choice across restarts.
// Offers is sorted by the host (it holds rows still while an edit is open), so its headings drive the host's sort.

const SORT_STORE = 'sellerdesk.tableSorts';
const OFFER_SORT_STORE = 'sellerdesk.offerSort';
const stored = key => { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } };
const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage off: the choice lasts until restart */ } };
const tableSorts = stored(SORT_STORE) || {};
const noValue = v => v === null || v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v));
// '$1.23', '0.45', '1,200' -> number; '' or text with no digits -> null.
const num = v => { if (typeof v === 'number') return v; const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; };
// Rows with no value stay last either way, so turning the order round never puts blanks on top.
function orderBy(list, value, desc) {
  const known = [], blank = [];
  for (const item of list) { const v = value(item); (noValue(v) ? blank : known).push([v, item]); }
  const dir = desc ? -1 : 1;
  known.sort((a, b) => dir * (typeof a[0] === 'string' || typeof b[0] === 'string'
    ? String(a[0]).localeCompare(String(b[0]), undefined, { sensitivity: 'base', numeric: true })
    : a[0] - b[0]));
  return known.map(x => x[1]).concat(blank.map(x => x[1]));
}
// cols: { column: [value, 'text'?] }. A text column starts A to Z, the rest start at the most.
function sortRows(table, list, cols) {
  const s = tableSorts[table];
  const col = s && cols[s.col];
  return col ? orderBy(list, col[0], s.desc) : list;
}
const headSort = (on, desc) => on ? (desc ? 'descending' : 'ascending') : null;
// The arrow has its own room in every heading, so turning a sort on never widens or clips the column.
const sortMark = (on, desc) => h('span', { class: 'dir' }, on ? triangle(!desc) : null);
function sortHead(table, cols, col, label, attrs) {
  const s = tableSorts[table], on = !!s && s.col === col;
  return h('th', Object.assign({ scope: 'col', 'aria-sort': headSort(on, on && s.desc) }, attrs),
    h('button', { type: 'button', class: 'sort-head' + (on ? ' on' : ''), 'data-do': 'tableSort', 'data-table': table, 'data-col': col, 'data-text': cols[col][1] ? '1' : null },
      h('span', {}, label), sortMark(on, on && s.desc)));
}
// Offers' columns the host can't order by: the page sorts these on top of the host's default order.
const OFFER_PAGE_SORTS = {
  lowest: o => o.lowest,
  soldat: o => { const p = priceOf(o); return p && p.soldAt ? p.soldAt : null; },
  mine: o => { const m = mineOf(o); return m && m.orders ? m.last : null; },
};
function offerHead(col, label, tip) {
  const on = state.sort === col;
  return h('th', { scope: 'col', class: col === 'name' ? null : col === 'site' ? 'c-place' : col === 'cost' || col === 'stock' ? 'mid' : 'n', title: tip || null, 'aria-sort': headSort(on, state.descending) },
    h('button', { type: 'button', class: 'sort-head' + (on ? ' on' : ''), 'data-do': 'offerSort', 'data-col': col }, h('span', {}, label), sortMark(on, state.descending)));
}
const setOfferSort = next => { store(OFFER_SORT_STORE, next); send('sortBy', next); };

// ---------- derived values ----------

const isLive = o => o.listed || o.stateText === 'Offline';
const isClosed = o => o.stateText === 'Closed';
const inView = o => ({
  live: isLive(o),
  paused: o.stateText === 'Paused',
  closed: isClosed(o),
  slipped: o.move < 0,
  empty: isLive(o) && Number(o.stockDraft) === 0,
}[view]);

function shown() {
  const word = filter.toLowerCase();
  const list = state.offers.filter(o => inView(o) && (!word || o.title.toLowerCase().includes(word) || o.kind.toLowerCase().includes(word)));
  const pageSort = OFFER_PAGE_SORTS[state.sort];
  return pageSort ? orderBy(list, pageSort, !!state.descending) : list;
}

function current(list) {
  return list.find(o => o.id === selected) || list[0] || null;
}

const openOrders = () => state.orders.filter(o => o.open);
// Hand over: orders marked Delivered that wait for Done (you gave it in the game). The list is the server's.
const handoverOn = () => !!(state.handover && state.handover.list);
function handoverOrders() {
  if (!handoverOn()) return [];
  const sending = new Set(state.handover.sending || []);
  return (state.handover.list.orders || []).filter(w => !sending.has(w.id)).map(w => Object.assign({},
    state.orders.find(o => o.id === w.id) || { id: w.id, title: w.title, buyer: w.buyer, quantity: w.quantity, each: '', total: '', state: 'Delivered', review: '' },
    { handover: w }));
}
const handoverLate = w => w.due * 1000 <= Date.now();
const shownOrders = () => {
  const word = orderFilter.trim().toLowerCase();
  if (ordersShown === 'handover' && !handoverOn()) ordersShown = 'open';
  const list = ordersShown === 'open' ? openOrders() : ordersShown === 'handover' ? handoverOrders() : state.orders.filter(o => o.placed >= Date.now() - 30 * 864e5);
  return sortRows('orders', word ? list.filter(o => (o.title || '').toLowerCase().includes(word)) : list, ORDER_COLS);
};
// Time left: the deadline while open, how long ago it was marked Delivered on Hand over; closed orders go last.
const ORDER_COLS = {
  due: [o => o.handover ? -o.handover.delivered : o.open ? o.deadline : null],
  order: [o => o.title, 'text'],
  buyer: [o => o.buyer, 'text'],
  qty: [o => o.quantity],
  each: [o => num(o.each)],
  total: [o => o.amount],
  state: [o => o.handover ? null : o.state, 'text'],
  review: [o => o.review, 'text'],
};

function ago(stamp) {
  if (!stamp) return '';
  const seconds = Math.max(0, Math.round((Date.now() - stamp) / 1000));
  return seconds < 60 ? seconds + ' s' : Math.floor(seconds / 60) + ' min';
}

function clock(order) {
  if (!order.deadline) return '';
  const left = order.deadline - Date.now() / 1000;
  const total = Math.abs(Math.trunc(left));
  const pad = n => String(n).padStart(2, '0');
  const days = Math.floor(total / 86400), hours = Math.floor(total % 86400 / 3600), minutes = Math.floor(total % 3600 / 60), seconds = total % 60;
  const text = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
  return left < 0 ? '+' + text : text;
}

function fuseShare(order) {
  if (!order.window || !order.deadline) return 0;
  return Math.max(0, Math.min((order.deadline - Date.now() / 1000) / order.window, 1));
}

const dayOf = stamp => new Date(stamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const money = value => value.toFixed(2);
const fit = price => +price.toFixed(price >= 0.01 ? 2 : 5);   // Eldorado's limit on decimals
const promise = code => {
  const match = /^(Minute|Hour|Day)(\d+)$/.exec(code || '');
  if (!match) return code === 'Instant' ? 'Instant' : '';
  const unit = { Minute: 'min', Hour: match[2] === '1' ? 'hour' : 'hours', Day: match[2] === '1' ? 'day' : 'days' }[match[1]];
  return `${match[2]} ${unit}`;
};

const pageOf = o => o.sitePage || 24;   // sellers on one page of the site
const onPageOne = o => o.site !== null && o.site <= pageOf(o);
const siteNote = o => o.site === null ? (o.listed ? 'Checking' : '') : 'Page ' + (Math.floor((o.site - 1) / pageOf(o)) + 1);
const placeText = o => o.site !== null ? String(o.site) : o.listed ? '...' : o.stateText;
const rowOf = node => {
  const row = node.closest('[data-id]');
  return row ? row.dataset.id : selected;
};

// ---------- shared pieces ----------

// Sellers write titles for the site's search: "Bobcat IV x1 | 4 Attachments | ARC Raiders Weapons | Fast Delivery".
// A list shows the item's name, with the rest on one quiet line under it. Panels and Give keep the whole title.
const nameOf = title => { const t = String(title || ''); return t.split(' | ')[0].trim() || t; };
const detailOf = title => String(title || '').split(' | ').slice(1).join(' | ').trim();
const titled = title => { const rest = detailOf(title); return [h('b', { title: rest ? title : null }, nameOf(title)), rest ? h('small', { class: 'rest' }, rest) : null]; };
// The same inside a sentence the host wrote around a title.
function shortIn(text) {
  let t = String(text || '');
  if (!t.includes(' | ')) return t;
  for (const o of state.offers) if (o.title.includes(' | ')) t = t.split(o.title).join(nameOf(o.title));
  return t.replace(/ \| [^:]*(?=: )/, '');
}
function picture(o, cls) {
  const src = o.picture || (o.kind === 'Currency' ? COIN : '');
  return src ? h('img', { class: cls, src, alt: '', draggable: 'false' }) : h('span', { class: cls + ' none' });
}

function move(o) {
  if (!o.move) return null;
  return h('span', { class: o.move < 0 ? 'move down' : 'move up' }, triangle(o.move > 0), Math.abs(o.move));
}

function gate(o) {
  const look = o.site === null ? ' off' : onPageOne(o) ? ' ok' : '';
  return h('span', { class: 'gate' + look, 'data-flip': placeText(o), title: siteNote(o) }, placeText(o));
}

// The edit lives on the row, so changing a price never needs a second place to look.
function quick(o, field, label, value, waiting) {
  return h('div', { class: waiting ? 'quick wait' : 'quick' },
    h('button', { type: 'button', tabindex: -1, 'data-do': 'step', 'data-field': field, 'data-dir': -1, 'aria-label': label + ' down' }, minus()),
    h('input', { 'data-edit': field, value, inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', 'aria-label': `${label} for ${o.title}` }),
    h('button', { type: 'button', tabindex: -1, 'data-do': 'step', 'data-field': field, 'data-dir': 1, 'aria-label': label + ' up' }, plus()));
}

// ---------- small pieces every page uses ----------

// A "?" beside a heading and the note it opens. Nothing here is needed to work; it says how a thing works.
const ask = (key, about) => h('button', { type: 'button', class: 'ask', 'data-do': 'open', 'data-value': key, 'aria-expanded': String(opened.has(key)), 'aria-label': 'How it works: ' + about }, '?');
const askNote = (key, ...text) => opened.has(key) ? h('p', { class: 'ask-note', 'data-key': 'ask' + key }, text) : null;
// Details that stay folded until asked for.
const fold = (key, label, ...body) => h('div', { class: 'fold', 'data-key': 'fold' + key },
  h('button', { type: 'button', class: 'fold-head', 'data-do': 'open', 'data-value': key, 'aria-expanded': String(opened.has(key)) }, ico('right'), label),
  opened.has(key) ? body : null);
// An empty page says what will fill it, with the parcel for company.
const empty = (mood, title, text, action) => h('div', { class: 'empty' }, pal(mood), h('b', {}, title), text ? h('p', {}, text) : null, action || null);
const sheetHead = (title, ...rest) => h('header', {}, h('h2', {}, title), rest);
const searchBox = (attrs) => h('label', { class: 'find' }, ico('search'), h('input', Object.assign({ autocomplete: 'off', spellcheck: 'false' }, attrs)));
const fig = (label, value, note, cls) => h('div', { class: cls ? 'fig ' + cls : 'fig' }, h('span', {}, label), h('b', {}, value), note);

// The page's numbers said the way you'd tell a friend, with the figures in bold.
const brief = (...parts) => h('p', { class: 'brief' }, parts);

function checked() {
  if (lastRunAt()) return null;   // the note beside it says how old this page is
  if (!state.checked) return h('span', { class: 'status' }, 'First check is running');
  return h('span', { class: 'status', 'data-ago': '1' }, agoText());
}

// Until a section's first read lands, the host shows what the last run held and says how old it is (state.stale).
// Those numbers are for reading: everything that sends a change from them stays off until the fresh ones are in.
const stale = part => !!(state.stale && state.stale[part]);
const TAB_PARTS = {
  home: ['offers', 'market', 'pricing', 'orders', 'sales', 'insights'], offers: ['offers', 'market', 'pricing', 'orders', 'stock'], orders: ['orders', 'handover'],
  requests: ['requests'], rivals: ['rivals', 'stock', 'offers', 'insights'], sales: ['sales'], customers: ['orders'], finance: ['finance', 'orders'],
  insights: ['insights', 'pricing', 'orders'], stock: ['stock', 'offers'],
};
const act = names => names.split(' ').map(n => `[data-do="${n}"]`).join(',');
const LEDGER_FIELDS = '[data-cost],[data-offer-each],[data-each-order],[data-buyer-note],[data-fee-field],[data-fin="units"]';
const HOLD = {
  offers: act('step toggle reopen retry retryAll match confirm undo cancelPrice discard useSuggested priceTip dragSave bulk bulkPriceYes bulkDeliveryYes stockDraft stockCreate lowOpen') + ',[data-edit],[data-bundle]',
  pricing: act('match useSuggested priceTip'),
  orders: act('quickAssign giveTo giveAll giveHalf giveRest shareStep saveShares clearShares settle addPayment saveFees personImage exportPerson exportAll') + ',[data-offer-each],[data-fin="units"]',
  finance: act('quickAssign giveTo giveAll giveHalf giveRest shareStep saveShares clearShares settle addPayment saveFees personImage exportPerson exportAll deletePayment orderSkip personSale addPerson newPerson editPerson savePerson archivePerson addFee removeFee') + ',' + LEDGER_FIELDS,
  handover: act('handoverDone'),
  requests: act('reqSend reqAdjust reqHide reqSkip reqWithdraw reqBlock reqUnblock reqMode reqLive reqSetup reqSave reqAi reqTry reqTrySample'),
  rivals: act('oppAdd oppRemove oppRemoveAsk oppRestore oppStar oppDraft oppCreate') + ',[data-opp="name"]',
  autoprice: act('autoToggle') + ',[data-auto]',
  stock: act('stockUnlink stockDraft stockCreate') + ',[data-stock-link]',
  team: act('teamGive teamGiveMany') + ',[data-team-member]',
};
const HOLD_ORDER = act('deliverAsk deliverYes extendAsk extendYes');

// The oldest of what this tab still shows from the last run, or 0.
function lastRunAt() {
  const ages = TAB_PARTS[tab].filter(stale).map(part => state.stale[part]);
  return ages.length ? Math.min(...ages) : 0;
}

function whenText(stamp) {
  const at = new Date(stamp);
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? time : at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + time;
}

function holdOld(page) {
  if (!state.stale) return;
  const off = Object.keys(HOLD).filter(stale).map(part => HOLD[part]);
  const picked = state.orders.find(o => o.id === pickedOrder);
  if (picked && picked.old) off.push(HOLD_ORDER);
  if (off.length) for (const node of page.querySelectorAll(off.join(','))) node.setAttribute('disabled', '');
}

const agoText = () => `Prices ${ago(state.checked)} ago, site order ${ago(state.siteChecked)} ago`;

function segment(name, items, active, attr) {
  return h('div', { class: 'seg', role: 'tablist', 'aria-label': name },
    items.map(([key, label]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(active === key), 'data-do': attr, 'data-value': key,
    }, label)));
}

function choice(attrs, items, value) {
  return h('select', Object.assign({ 'data-value': value }, attrs),
    items.map(([key, label]) => h('option', { value: key, selected: value === key }, label)));
}

// Goes to the server's page: what a page that needs one says when there is none.
const needsServer = (what, text) => empty('look', `${what} needs your shared server`, text,
  h('div', {}, h('p', {}, 'Add its address under Settings, Connections.'), h('button', { type: 'button', class: 'solid', 'data-do': 'settings' }, 'Open Settings')));

// ---------- the frame ----------

// Counts beside a page's name. Orders waiting for you are the only ones that ring red.
function tabCount(key) {
  if (key === 'orders') return openOrders().length;
  if (key === 'offers') return state.offers.filter(isLive).length;
  if (key === 'requests') return reqCount();
  if (key === 'rivals') return oppCount();
  if (key === 'stock') return stockOverCount();
  if (key === 'finance') return state.finance && state.finance.ready ? finOpenOrders().length : null;
  return null;
}
const groupOf = key => GROUPS.find(g => g[2].includes(key)) || GROUPS[0];

function rail() {
  const open = openOrders().length;
  const here = groupOf(tab)[0];
  const light = state.theme === 'light';
  const tool = (name, label, attrs) => h('button', Object.assign({ type: 'button', class: 'rail-tool' }, attrs), ico(name), h('span', {}, label));
  return [
    h('nav', { class: 'rail', 'aria-label': 'Sections' },
      h('b', { class: 'name' }, h('span', { class: 'mark' }, logo()), h('span', { class: 'label' }, 'SellerDesk')),
      GROUPS.map(([key, label, tabs]) => {
        const count = key === 'orders' ? open : 0, wrong = key === 'offers' ? state.unsaved : 0;
        return h('button', {
          type: 'button', class: 'group', 'data-key': 'g' + key, 'data-do': 'tab', 'aria-current': key === here ? 'page' : null,
          'data-value': key === here ? tabs[0] : lastIn[key] || tabs[0],
        }, ico(key), h('span', { class: 'label' }, label),
          count ? h('span', { class: 'ping' }, count, h('span', { class: 'sr' }, ' waiting')) : null,
          wrong ? h('span', { class: 'bad-mark' }, warn(), h('span', { class: 'sr' }, `${plural(wrong, 'change')} not on Eldorado`)) : null);
      })),
    h('div', { class: 'foot' },
      state.alarms ? tool(state.ring ? 'bell' : 'mute', state.ring ? 'Alarm on' : 'Alarm off', { class: state.ring ? 'rail-tool' : 'rail-tool off', 'data-do': 'ring', 'aria-pressed': String(!!state.ring),
        title: state.ring ? 'New orders ring on this PC. Click to stay silent, for example when another app already rings for them.' : 'This PC stays silent for new orders. Click to ring again.' }) : null,
      tool('refresh', checking() ? 'Checking' : 'Check now', { 'data-do': 'refresh', class: checking() ? 'rail-tool busy' : 'rail-tool', 'aria-busy': checking() ? 'true' : null,
        title: 'Reads your offers, orders and prices again now' }),
      tool(light ? 'moon' : 'sun', light ? 'Dark' : 'Light', { 'data-do': 'flipTheme', 'aria-label': light ? 'Dark mode' : 'Light mode' }),
      tool('settings', 'Settings', { 'data-do': 'settings' }),
      state.version ? h('small', { class: 'version' }, state.version) : null),
  ];
}

// The line over every page: where you are, and at its end the one place for alerts.
function pageHead() {
  const [, label, tabs] = groupOf(tab);
  // Offers and Stock are one page: the stock lists are views of the same table, under the Offers tab.
  const pages = tabs.filter(key => key !== 'stock'), at = tab === 'stock' ? 'offers' : tab;
  return h('header', { class: 'head' },
    pages.length > 1
      ? h('div', { class: 'pages', role: 'tablist', 'aria-label': label }, pages.map(key => {
        const count = tabCount(key);
        return h('button', { type: 'button', role: 'tab', class: 'page-tab', 'aria-selected': String(at === key), 'data-do': 'tab', 'data-value': key, 'data-key': 't' + key },
          TAB_NAMES[key], count ? h('span', { class: key === 'orders' ? 'ping' : 'count' }, count) : null);
      }))
      : h('h1', {}, label),
    h('div', { class: 'head-end' }, headNote(), checked(), alertBox()));
}

// Everything that wants the seller, once. It lives behind the bell; Today shows the same things as a list of jobs.
function alerts() {
  const items = [];
  const push = (key, tone, text, label, attrs) => items.push({ key, tone, text, label, attrs });
  if (state.unsaved) push('unsaved', 'wrong', state.unsaved === 1 ? '1 change is not on Eldorado' : `${state.unsaved} changes are not on Eldorado`, state.unsaved === 1 ? 'Send again' : 'Send all again', { 'data-do': 'retryAll' });
  if (state.parked) push('parked', 'wait', state.parked === 1 ? "1 change goes out when you're online" : `${state.parked} changes go out when you're online`, 'Send now', { 'data-do': 'retryAll' });
  if (state.offline) push('offline', 'wrong', "You're offline on Eldorado, so buyers can't see your offers");
  const open = openOrders();
  const disputed = open.filter(o => o.state === 'Disputed').length;
  const paid = open.length - disputed;
  if (paid) push('paid', 'wait', paid === 1 ? '1 order to deliver' : `${paid} orders to deliver`, 'Open', { 'data-do': 'tab', 'data-value': 'orders' });
  if (disputed) push('disputed', 'wait', disputed === 1 ? '1 dispute' : `${disputed} disputes`, 'Open', { 'data-do': 'tab', 'data-value': 'orders' });
  const waiting = handoverOrders().filter(o => handoverLate(o.handover)).length;
  if (waiting) push('handover', 'wait', waiting === 1 ? '1 order to hand over' : `${waiting} orders to hand over`, 'Open', { 'data-do': 'handoverView' });
  const slipped = state.offers.filter(o => o.move < 0).length;
  if (slipped) push('slipped', 'note', slipped === 1 ? '1 offer slipped' : `${slipped} offers slipped`, 'Show', { 'data-do': 'view', 'data-value': 'slipped' });
  const none = state.offers.filter(o => isLive(o) && Number(o.stockDraft) === 0).length;
  if (none) push('empty', 'note', none === 1 ? '1 out of stock' : `${none} out of stock`, 'Show', { 'data-do': 'view', 'data-value': 'empty' });
  return items;
}

const TONE_ICON = { wrong: 'warn', wait: 'bell', note: 'offers' };

function alertBox() {
  const items = alerts(), notices = state.notices.slice(0, 3), count = items.length + notices.length;
  const open = menu === 'alerts';
  const waits = items.filter(i => i.tone === 'wait').length;
  return h('div', { class: 'menu-wrap', 'data-menu': 'alerts', 'data-key': 'alerts' },
    h('button', { type: 'button', class: 'line alert-button', 'data-do': 'menu', 'data-value': 'alerts', 'aria-expanded': String(open), 'aria-haspopup': 'true' },
      ico('bell'), count ? [waits ? h('b', { class: 'ping' }, waits, h('span', { class: 'sr' }, ' waiting on you, of ')) : null, `${count} ${count === 1 ? 'alert' : 'alerts'}`] : 'All clear'),
    open ? h('div', { class: 'pop alerts', role: 'region', 'aria-label': 'Alerts' },
      items.map(i => h(i.attrs ? 'button' : 'div', Object.assign({ type: i.attrs ? 'button' : null, class: 'nag ' + i.tone, 'data-key': i.key }, i.attrs),
        ico(TONE_ICON[i.tone]), h('span', {}, i.text), i.label ? h('span', { class: 'go-text' }, i.label) : null)),
      notices.map(n => h('div', { class: 'nag note', 'data-key': 'n' + n.id },
        ico('message'),
        h('button', { type: 'button', class: 'plain', 'data-do': 'notice', 'data-url': n.link || '' }, h('b', {}, n.title), n.text ? ' ' + n.text : ''),
        h('button', { type: 'button', class: 'x', 'data-do': 'dismiss', 'data-value': n.id, 'aria-label': 'Dismiss' }, cross()))),
      count ? null : h('div', { class: 'nag note', 'data-key': 'calm' }, ico('ok'), h('span', {}, "You're all caught up. Nothing needs you right now.")),
      h('p', { class: 'pop-foot', 'data-key': 'foot' }, lastRunAt() ? 'Buttons that change something switch on when the fresh numbers are in.' : state.checked ? h('span', { 'data-ago': '1' }, agoText()) : 'First check is running')) : null);
}

// What can't wait behind the bell: old numbers, a held line to Eldorado, a refused change, being offline. One at a time.
function headNote() {
  const old = lastRunAt();
  if (old) return h('span', { class: 'flag old', 'data-key': 'old', role: 'status' }, h('b', {}, `As of ${whenText(old)}.`), ' Reading fresh numbers.');
  const out = state.outbox;
  if (out && out.until) return h('span', { class: 'flag wrong', 'data-key': 'outbox', role: 'status' }, `Eldorado asked for fewer requests. ${plural(out.count, 'change')} wait${out.count === 1 ? 's' : ''} and go at ${out.until}`);
  if (state.parked) return h('button', { type: 'button', class: 'flag wrong', 'data-key': 'parked', 'data-do': 'retryAll', title: 'They go out by themselves once Eldorado shows you online' }, warn(),
    `${state.offline ? 'Offline on Eldorado. ' : ''}${plural(state.parked, 'change')} wait${state.parked === 1 ? 's' : ''} for you to be online`, h('b', {}, 'Send now'));
  if (state.offline) return h('span', { class: 'flag wrong', 'data-key': 'offline', role: 'status' }, warn(), 'Offline on Eldorado');
  // Today lists a refused change as a job and Offers marks its row, so only the other pages need telling here.
  if (state.unsaved && tab !== 'offers' && tab !== 'home') return h('button', { type: 'button', class: 'flag wrong', 'data-key': 'unsaved', 'data-do': 'retryAll' }, warn(), state.unsaved === 1 ? '1 change not on Eldorado' : `${state.unsaved} changes not on Eldorado`, h('b', {}, 'Send again'));
  if (out) return h('span', { class: 'flag', 'data-key': 'outbox', role: 'status' }, `Sending ${plural(out.count, 'change')}, one at a time`);
  return null;
}

// Long sentences get a line of their own under the head: a problem, a close that waits, a new version.
function strips() {
  const u = state.update;
  const notes = u && updateNotes && u.notes && u.notes.length && u.percent == null && !u.starting
    ? h('ul', { class: 'update-notes', 'data-key': 'update-notes', 'aria-label': `What's new in ${u.version}` }, u.notes.map((n, i) => h('li', { 'data-key': 'un' + i }, n))) : null;
  const wrong = (key, text) => h('div', { class: 'strip wrong', 'data-key': key, role: 'alert' }, warn(), h('span', {}, text));
  return [state.closeNote ? wrong('close', state.closeNote) : null, state.problem ? wrong('problem', state.problem) : null, updateFlag(), notes];
}

// A newer SellerDesk on GitHub. One click downloads it, checks it against GitHub's checksum and installs it.
function updateFlag() {
  const u = state.update;
  if (!u) return null;
  if (u.starting) return h('div', { class: 'strip update', 'data-key': 'update', role: 'status' }, h('span', {}, h('b', {}, `Installing ${u.version}.`), ' SellerDesk opens again in a moment.'));
  if (u.percent != null) return h('div', { class: 'strip update', 'data-key': 'update', role: 'status' }, h('span', {}, h('b', {}, `Downloading ${u.version}`), ` ${u.percent}%`), h('div', { class: 'track' }, h('i', { 'data-width': u.percent })));
  return h('div', { class: 'strip update', 'data-key': 'update' },
    h('span', {}, h('b', {}, `SellerDesk ${u.version} is out.`), u.problem ? h('span', { class: 'why' }, ' ' + u.problem) : null),
    u.notes && u.notes.length ? h('button', { type: 'button', class: 'link', 'data-do': 'updateNotes', 'aria-expanded': String(updateNotes) }, updateNotes ? 'Hide changes' : "What's new") : null,
    h('button', { type: 'button', class: 'line small', 'data-do': 'update' }, u.problem ? 'Try again' : 'Update now'),
    h('button', { type: 'button', class: 'x', 'data-do': 'updateLater', 'aria-label': 'Later. It asks again next time SellerDesk starts' }, cross()));
}

// The newest unanswered order, as a ticket on the rail (over the page when the window is small). It never pushes
// the rows of a wide window down, so a click aimed at a price can't land one row off.
const orderMood = order => palMood(fuseShare(order), !!order.deadline && order.deadline < Date.now() / 1000);
function ticket(order) {
  if (!order) return null;
  const mood = orderMood(order), late = mood === 'late';
  return h('section', { class: 'ticket ' + mood, 'data-mood': mood, 'aria-label': 'New order' },
    h('div', { class: 'ticket-top' }, pal(mood),
      order.deadline ? h('div', { class: 'left' }, h('b', { class: 'time', 'data-clock': '1' }, clock(order)), h('small', {}, late ? 'past the deadline' : 'left to deliver')) : h('div', { class: 'left' }, h('b', { class: 'time word' }, 'New order'))),
    h('div', { class: 'what' }, h('b', {}, order.title), h('small', {}, [order.price, order.more].filter(Boolean).join(', '))),
    order.deadline ? fuse(order) : null,
    h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'go', 'data-do': 'ack' }, 'Got it'),
      order.link ? h('button', { type: 'button', class: 'line', 'data-do': 'openOrder' }, 'Open order') : null));
}

function fuse(order) {
  return s('svg', { class: 'fuse', viewBox: '0 0 1000 1', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    s('rect', { width: 1000, height: 1, class: 'spent' }),
    s('rect', { width: Math.round(fuseShare(order) * 1000), height: 1, class: 'left', 'data-fuse': '1' }));
}

// ---------- offers ----------

// The four market columns stay out of the way until asked for. Their numbers are always in the offer's panel.
const COLUMN_STORE = 'sellerdesk.offerColumns';
let moreColumns = stored(COLUMN_STORE) === true;
const MARKET_SORTS = ['price', 'lowest', 'soldat', 'mine'];
const SORT_WAY = { name: ['A to Z', 'Z to A'] };

// One row of views for everything you sell or could sell. The first five are what you use daily; the rest of the
// inventory sits behind one button, which says when something in there needs you.
function shopBar(tail) {
  const inStock = tab === 'stock', d = stockOn() ? stockData() : null;
  const count = test => state.offers.filter(test).length;
  const live = count(isLive), paused = count(o => o.stateText === 'Paused'), closed = count(isClosed);
  const items = d ? stockJoined(d) : [];
  const views = [['view', 'live', `Live ${live}`]];
  if (d) views.push(['stockShown', 'low', `Running low ${stockLow(d, items).filter(x => x.short).length}`], ['stockShown', 'unlisted', `Not listed ${items.filter(notListed).length}`]);
  if (paused) views.push(['view', 'paused', `Paused ${paused}`]);
  if (closed) views.push(['view', 'closed', `Closed ${closed}`]);
  if (view === 'slipped') views.push(['view', 'slipped', 'Slipped']);
  if (view === 'empty') views.push(['view', 'empty', 'Out of stock']);
  const deep = [['items', 'Everything you hold'], ['fix', 'Needs fixing'], ['report', 'Gained and lost']];
  const at = inStock && deep.find(x => x[0] === stockShown), fixes = d ? stockOverCount() : 0, open = menu === 'inventory';
  return h('div', { class: 'bar shop-bar' },
    h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Show offers' }, views.map(([act, key, label]) => h('button', {
      type: 'button', role: 'tab', 'data-key': key, 'data-do': act, 'data-value': key, 'aria-selected': String(inStock ? act === 'stockShown' && stockShown === key : act === 'view' && view === key),
    }, label))),
    d ? h('div', { class: 'menu-wrap', 'data-menu': 'inventory', 'data-key': 'inventory' },
      h('button', { type: 'button', class: at ? 'line on' : 'line', 'data-do': 'menu', 'data-value': 'inventory', 'aria-haspopup': 'menu', 'aria-expanded': String(open) }, at ? at[1] : 'Inventory',
        fixes ? h('span', { class: 'pill note', title: `${fixes} to fix` }, fixes, h('span', { class: 'sr' }, ' to fix')) : null, ico('down')),
      open ? h('div', { class: 'pop menu', role: 'menu' }, deep.map(([key, label]) => h('button', { type: 'button', role: 'menuitem', class: 'menu-item', 'data-key': key, 'data-do': 'stockShown', 'data-value': key },
        label, key === 'fix' && fixes ? h('span', { class: 'count' }, fixes) : null))) : null) : null,
    tail);
}

function offersBar() {
  const [up, down] = SORT_WAY[state.sort] || ['Low to high', 'High to low'];
  return shopBar([
    searchBox({ id: 'filter', 'data-filter': '1', value: filter, placeholder: 'Find an offer', title: 'Ctrl+F', 'aria-label': 'Find an offer' }),
    h('div', { class: 'end' },
      h('div', { class: 'joined' },
        h('label', { class: 'sortby' }, h('span', { class: 'sr' }, 'Order by'), choice({ 'data-sort-pick': '1', title: 'Order by' }, SORTS, state.sort)),
        state.sort === 'attention' ? null : h('button', { type: 'button', class: 'line flip' + (state.descending ? ' down' : ''), 'data-do': 'sortFlip', 'aria-label': state.descending ? down : up, title: state.descending ? down : up }, triangle(!state.descending))),
      moreColumns ? ask('cols', 'the extra columns') : null,
      h('button', { type: 'button', class: 'line', 'data-do': 'moreColumns', 'aria-pressed': String(moreColumns), title: 'Price rank, Lowest, Others sold at, You sold at' }, ico('columns'), h('span', {}, 'Columns')),
      h('button', { type: 'button', class: 'line', 'data-do': 'bulk', 'aria-pressed': String(!!bulk) }, 'Bulk edit')),
    moreColumns ? askNote('cols', 'Price rank is your place when the list goes cheapest first. Others sold at is the typical price other sellers got this week: green means your price is in the usual range, amber means outside it. You sold at is your own last sale in 30 days and the highest price that still sold: amber means you ask more than you ever got.') : null]);
}

// What your game accounts hold for an offer, next to what it lists. Null until the inventories are read.
let heldFor = null, heldBook = null;
function heldOf(o) {
  const d = stockOn() ? stockData() : null;
  if (!d) return null;
  if (heldFor !== state) { heldFor = state; heldBook = Object.fromEntries(stockRead(d, stockJoined(d)).map(x => [x.o.id, x])); }
  return heldBook[o.id] || null;
}
function heldCell(o) {
  const x = heldOf(o), n = v => v.toLocaleString('en-US');
  if (!x || x.held === null || x.held === undefined) return h('td', { class: 'n quiet h-held', title: 'No inventory item is tied to this offer. See Inventory, Needs fixing' }, '-');
  const over = x.r && x.r.over && isLive(o), each = Object.entries(x.each || {}).map(([a, v]) => `${a} ${n(v)}`).join(', ');
  return h('td', { class: 'n h-held' }, h('span', { class: over ? 'held-n over' : 'held-n', 'data-held': o.id, 'aria-label': [n(x.held), each, over ? 'you list more' : ''].filter(Boolean).join(', ') }, n(x.held)));
}

// Point at the number: who has how many, and how old each count is. It lives outside the page, so a redraw or the
// list's own scrolling never cuts it. The panel shows the same for the picked offer, for the keyboard.
let heldTip = null, heldTipFor = '', heldTipTimer = 0;
function closeHeldTip() {
  clearTimeout(heldTipTimer);
  heldTipFor = '';
  if (heldTip) { heldTip.remove(); heldTip = null; }
}
function openHeldTip(id) {
  const at = document.querySelector(`[data-held="${CSS.escape(id)}"]`), o = state.offers.find(v => v.id === id), x = o && heldOf(o), d = x && stockData();
  if (!at || !x || !d) return closeHeldTip();
  const n = v => v.toLocaleString('en-US'), from = x.r && x.r.from, make = from ? [from.craft ? `${n(from.craft)} to craft` : '', from.buy ? `${n(from.buy)} to buy` : ''].filter(Boolean).join(', ') : '';
  if (heldTip) heldTip.remove();
  heldTip = h('div', { class: 'held-tip', role: 'tooltip' },
    h('table', {}, h('tbody', {}, d.accounts.map(a => { const v = (x.each || {})[a.label] || 0; return h('tr', { class: v ? null : 'none' }, h('th', { scope: 'row' }, a.label), h('td', { class: 'n' }, n(v)), h('td', { class: stockStale(a) ? 'fall' : null }, stockAgo(a.updated))); }))),
    make ? h('p', {}, '+ ' + make) : null,
    x.r && x.r.over && isLive(o) ? h('p', { class: 'over' }, 'You list more than you hold') : null);
  document.body.append(heldTip);
  const r = at.getBoundingClientRect(), box = heldTip.getBoundingClientRect(), below = r.bottom + 8 + box.height <= innerHeight - 8;
  heldTip.style.left = Math.max(8, Math.min(r.right + 14 - box.width, innerWidth - box.width - 8)) + 'px';
  heldTip.style.top = (below ? r.bottom + 8 : r.top - 8 - box.height) + 'px';
}
document.addEventListener('pointerover', e => {
  const cell = e.target.closest && e.target.closest('td.h-held'), at = cell && cell.querySelector('[data-held]'), id = at ? at.dataset.held : '';
  if (id === heldTipFor) return;
  const open = !!heldTip;
  closeHeldTip();
  heldTipFor = id;
  if (id) heldTipTimer = setTimeout(openHeldTip, open ? 0 : 120, id);
});
document.addEventListener('pointerleave', closeHeldTip);
for (const type of ['scroll', 'keydown', 'pointerdown']) document.addEventListener(type, closeHeldTip, true);
window.addEventListener('blur', closeHeldTip);

// In the panel: each account with its count and how old that count is.
function heldBox(o) {
  const x = heldOf(o), d = x && stockData();
  if (!x || !x.each) return null;
  return h('section', { class: 'held' }, h('h3', {}, 'In your accounts'), h('div', { class: 'held-row' }, d.accounts.map(a => h('div', { 'data-key': a.label },
    h('small', {}, a.label), h('b', {}, (x.each[a.label] || 0).toLocaleString('en-US')), h('small', { class: stockStale(a) ? 'fall' : null }, stockAgo(a.updated))))));
}

const rankText = o => o.listed ? o.rank : '';
const lowestCell = o => o.lowest === null ? '' : o.lowest === o.livePrice ? h('span', { class: 'you' }, 'You') : o.lowestText;
// Ordered by a column that isn't on screen: each row says its value under the name, so the order explains itself.
function sortedBy(o) {
  if (moreColumns || !MARKET_SORTS.includes(state.sort)) return null;
  const m = mineOf(o), p = priceOf(o);
  const text = { price: () => o.listed && o.rank ? `Price rank ${o.rank}` : 'No price rank', lowest: () => o.lowest === null ? 'No lowest price' : o.lowest === o.livePrice ? 'You are the lowest' : `Lowest ${o.lowestText}`,
    soldat: () => p && p.soldAt ? `Others sold at ${fit(p.soldAt)}` : 'No sales by others', mine: () => m && m.orders ? `You sold at ${fit(m.last)}` : 'No sale of yours' }[state.sort]();
  return h('small', {}, text);
}

const sendingNote = () => h('small', { class: 'sending', title: 'It goes out 6 seconds after your last change. Enter sends it now, Esc cancels.' }, 'Enter sends');
const parkedNote = () => h('small', { class: 'sending', title: 'Eldorado takes no changes while you are offline. It goes out by itself once you are back. Esc drops it.' }, 'When online');

function offerTable(list, pick) {
  if (!list.length) {
    if (filter) return empty('look', 'No offer matches that', `Nothing here has “${filter}” in its name.`);
    return state.offers.length ? empty('sleep', 'Nothing here right now') : state.checked ? empty('look', 'This account has no offers yet', 'Offers you make on Eldorado show up here by themselves.') : empty('look', 'Reading your offers', 'The first read takes about a minute.');
  }
  // The market columns come after the usual ones, so turning them on moves nothing you were about to click.
  const cols = ['offer', 'place', 'price', 'stock', ...(stockOn() && stockData() ? ['held'] : []), 'sold', ...(moreColumns ? ['rank', 'low', 'soldat', 'mine'] : [])];
  const has = c => cols.includes(c);
  return h('div', { class: 'scroll' }, h('table', { class: moreColumns ? 'offers lined full' : 'offers lined' },
    h('colgroup', {}, cols.map(c => h('col', { class: 'c-' + c }))),
    h('thead', {}, h('tr', {}, offerHead('name', 'Offer'), offerHead('site', 'Place', 'Where buyers find it in the site’s own order'),
      offerHead('cost', 'Price'), offerHead('stock', 'Stock'), has('held') ? h('th', { scope: 'col', class: 'n h-held' }, 'You hold') : null, offerHead('sold', 'Sold 30\u00a0d'),
      has('rank') ? [offerHead('price', 'Price rank'), offerHead('lowest', 'Lowest'),
        offerHead('soldat', 'Others sold at', 'The typical price other sellers sold this item for this week. Green: your price is in the usual range. Amber: it is outside it.'),
        offerHead('mine', 'You sold at', 'Your own last sale in 30 days, and the highest price that still sold. Amber: your price is above every price you have sold at.')] : null)),
    h('tbody', {}, list.flatMap(o => {
      const on = !!pick && o.id === pick.id, rule = ((autoData() || {}).rules || {})[o.id];
      return [h('tr', {
        'data-key': o.id, 'data-do': 'pick', 'data-id': o.id, tabindex: 0,
        class: [on ? 'on' : '', o.unsaved ? 'unsaved' : ''].join(' ').trim() || null, 'aria-selected': String(on),
      },
        h('td', {}, h('div', { class: 'it' }, picture(o, 'thumb'), h('div', { class: 'named' }, titled(o.title), sortedBy(o)))),
        h('td', { class: 'place' }, h('div', {}, gate(o), move(o)), o.site !== null ? h('small', {}, siteNote(o)) : null),
        h('td', { class: 'mid' }, quick(o, 'price', 'Price', o.priceDraft, o.pendingPrice),
          o.parked && o.pendingPrice ? parkedNote() : o.pendingPrice && !o.checking && !o.unsaved ? sendingNote()
            : o.checking ? h('small', { class: 'checking' }, 'Checking it stuck')
              : priceTip(o) ? tipButton(o, priceTip(o))
              : overBest(o, Number(o.priceDraft)) ? h('small', { class: 'over', title: `Above your ${fit(mineOf(o).top)}, the most it sold for in 30 days` }, `${moreColumns ? 'Over' : 'Above'} your ${fit(mineOf(o).top)}`)
                : rule && rule.on ? h('small', {}, 'Auto price') : null),
        h('td', { class: 'mid' }, quick(o, 'stock', 'Stock', o.stockDraft, o.pendingStock),
          o.parked && o.pendingStock ? parkedNote() : o.pendingStock && !o.unsaved ? sendingNote() : isLive(o) && Number(o.stockDraft) === 0 ? h('small', { class: 'over' }, 'Out of stock') : null),
        has('held') ? heldCell(o) : null,
        h('td', { class: o.soldUnits ? 'n' : 'n quiet' }, (o.soldUnits || 0).toLocaleString('en-US'), o.sold ? h('small', {}, plural(o.sold, 'order')) : null),
        has('rank') ? [h('td', { class: 'n' }, rankText(o)), h('td', { class: 'n' }, lowestCell(o)), h('td', { class: 'n' }, soldAtCell(o)), h('td', { class: 'n' }, mineCell(o))] : null),
      o.unsaved ? unsavedLine(o, cols.length) : null].filter(Boolean);
    }))));
}

const priceOf = o => (state.pricing || {})[o.id] || null;

// One suggested price per offer, shown under its price box: what recent sales support, or else what the shops you
// watch ask. Auto price already moves its offers, so those get none. A price under your cost, or one that would
// halve or double yours, rests on too little to be a one-click button.
function priceTip(o) {
  const rule = ((autoData() || {}).rules || {})[o.id];
  if ((rule && rule.on) || o.currency !== 'USD' || !(o.livePrice > 0)) return null;
  const read = priceOf(o), p = read && ['low', 'high', 'fair'].includes(read.verdict) ? read : null;   // too few sales say nothing
  const watched = rivalsData() && rivalsData().items.find(i => i.ours && i.ours.offer === o.id && (i.action === 'raise' || i.action === 'lower'));
  const price = p ? (p.verdict === 'fair' ? null : p.suggest) : watched ? watched.suggest : null;
  if (!price || fit(price) === fit(o.livePrice) || price > o.livePrice * 2 || price < o.livePrice / 2 || belowCost(o, price)) return null;
  const up = price > o.livePrice;
  if (up && overBest(o, price)) return null;
  return { price: fit(price), up, why: p ? `This week’s sales were at ${fit(p.from)} to ${fit(p.to)}` : `From the shops you watch: ${watched.low !== null ? `cheapest ${eachText(watched.low)}` : `sold at ${eachText(watched.soldEach)}`} for one` };
}
const tipButton = (o, tip) => h('button', { type: 'button', class: 'sub tip ' + (tip.up ? 'up' : 'down'), 'data-do': 'priceTip', 'data-value': String(tip.price), title: `${tip.why}. Click to use it, Esc cancels.`,
  'aria-label': `${tip.up ? 'Raise' : 'Lower'} ${nameOf(o.title)} to ${tip.price}` }, `${tip.up ? 'Raise' : 'Lower'} ${moreColumns ? '' : 'to '}${offerPriceText(tip.price).slice(1)}`);

// Profit needs the shared ledger: your cost per unit is kept there, beside Eldorado's fee rates from your sales export.
const costOf = o => { const c = ledger() && (ledger().costs || {})[o.id]; return c ? c.cost : null; };
const feeOf = o => { const r = (ledger() && ledger().feeRates) || {}; return o.kind === 'Currency' ? (r.Currency ?? 0.05) : (r.Items ?? 0.15); };
const keepAt = (o, price) => { const c = costOf(o); return c === null ? null : price * (1 - feeOf(o)) - c; };

// Fees for the people you share with. Until fees are saved once (feesOn), shares follow the old rule: the order's
// net after Eldorado's fee. After that every order pays every fee, worked out on its total or on units times the
// price per unit set for that order. The server works out each ledger order's base, cuts and pay; priced mirrors
// it for orders nobody has been given yet.
const feesOn = () => !!(ledger() && ledger().feesOn);
const feeList = () => (ledger() && ledger().fees) || [];
// Someone can be left out of a price per unit you set: their part comes from what the buyer paid (sale) instead.
const numbersOf = (l, person) => l && l.sale && (l.skip || []).includes(person) ? l.sale : l;
const payOf = (l, person) => { const n = numbersOf(l, person); return !n ? 0 : n.pay !== undefined ? n.pay : n.net; };
// What lists show: the order's own amount, or units times the price per unit you set for it. Fees come off only
// in the person's balance and Settle by dates.
const baseOf = (l, person) => { const n = numbersOf(l, person); return !l ? 0 : n.base !== undefined && feesOn() ? n.base : l.total; };
const skippedUnits = l => l && l.sale ? l.shares.filter(s => (l.skip || []).includes(s.person)).reduce((a, s) => a + s.units, 0) : 0;
// The whole order as it is really counted: the left out units at the sale, the rest at your price.
function countedOf(l) {
  const part = skippedUnits(l) / Math.max(1, l.quantity);
  if (!part) return { base: l.base, cuts: l.cuts || [], pay: l.pay };
  const mix = (a, b) => a * (1 - part) + b * part;
  const names = [...new Map([...(l.cuts || []), ...(l.sale.cuts || [])].map(c => [c.name, c])).values()];
  const took = (from, name) => (from.cuts || []).filter(c => c.name === name).reduce((a, c) => a + c.amount, 0);
  return { base: mix(l.base, l.sale.base), pay: mix(l.pay, l.sale.pay), cuts: names.map(c => Object.assign({}, c, { amount: mix(took(l, c.name), took(l.sale, c.name)) })) };
}
const soldBy = id => Object.values((ledger() || { orders: {} }).orders).reduce((a, o) => a + baseOf(o, id) * o.shares.filter(s => s.person === id).reduce((x, s) => x + s.units, 0) / Math.max(1, o.quantity), 0);
const isEstimate = l => !!l && !feesOn() && !l.frozen && !l.netExact;
// The price per unit an offer has now. Orders count at the one it had when they were placed (offerEachAt), and an
// order's own price (orderEach) comes first.
const offerEach = offerId => { const all = ledger() && ledger().offerEach; return all && offerId && all[offerId] != null ? all[offerId] : null; };
const offerEachLog = offerId => (offerId && ledger() && (ledger().offerEachLog || {})[offerId]) || [];
const offerEachAt = o => {
  const log = offerEachLog(o.offer), placed = new Date(o.placed).getTime();
  if (!log.length || isNaN(placed)) return offerEach(o.offer);
  return log.reduce((each, e) => (!e.from || Date.parse(e.from) <= placed ? e.each : each), null);
};
const eachFor = o => { const own = (ledger().orderEach || {})[o.id]; return own != null ? own : offerEachAt(o); };
// Your price for the order differs from what the buyer paid, so leaving someone out of it means something.
function hasOwnPrice(o) {
  if (!feesOn()) return false;
  const l = ledgerOrder(o.id), each = eachFor(o);
  return l && l.frozen ? !!l.sale : each != null && Math.abs(each * o.quantity - (Number(o.amount) || 0)) > 1e-6;
}
// Whether a person is counted at what the buyer paid on an order: said on the order, else their own switch, which
// counts for orders placed after it was turned on. The server works out the same.
function leftOut(o, id) {
  const l = ledgerOrder(o.id);
  if (l && l.frozen && l.shares.some(s => s.person === id)) return (l.skip || []).includes(id);
  const own = ((ledger().orderSkip || {})[o.id] || {})[id], p = people(true).find(x => x.id === id);
  if (own !== undefined) return own;
  return ((p && p.saleLog) || []).reduce((on, e) => Date.parse(e.from) <= o.placed ? e.on : on, false);
}
function priced(o) {
  const l = ledgerOrder(o.id);
  if (l && l.pay !== undefined) return Object.assign(countedOf(l), { frozen: !!l.frozen, estimate: isEstimate(l) });
  const total = Number(o.amount) || 0, currency = o.category === 'Currency';
  if (!feesOn()) {
    const rate = feeOf({ kind: currency ? 'Currency' : '' }), cut = total * rate;
    return { base: total, cuts: cut > 0 ? [{ fee: 'eldorado', name: 'Eldorado', rate, amount: cut }] : [], pay: total - cut, frozen: false, estimate: true };
  }
  const each = eachFor(o);
  const base = each != null && o.quantity > 0 ? each * o.quantity : total;
  const cuts = feeList().map(f => ({ fee: f.id, name: f.name, rate: currency ? f.currency : f.items }))
    .map(c => Object.assign(c, { amount: Math.round(base * c.rate * 1e4) / 1e4 })).filter(c => c.amount > 0);
  return { base, cuts, pay: base - cuts.reduce((a, c) => a + c.amount, 0), frozen: false, estimate: false };
}

const buyerNote = name => { const b = ledger() && name && (ledger().buyers || {})[name.toLowerCase()]; return b ? b.note : ''; };
const belowCost = (o, price) => { const k = keepAt(o, price); return k !== null && k < 0; };

// The price sales actually happened at, which is the number to price against, not the cheapest listing.
function soldAtCell(o) {
  const p = priceOf(o);
  if (!p) return h('span', { class: 'quiet' }, o.kind === 'Currency' ? '' : 'No data');
  if (!p.soldAt) return h('span', { class: 'quiet' }, 'No sales');
  return h('span', { class: 'sold-at ' + (p.verdict || '') }, fit(p.soldAt), h('small', { title: 'This week' }, plural(p.sales, 'sale')));
}

// Your own sales by price, from your orders. The highest price that sold is the line to price under.
const mineOf = o => (state.yourSales || {})[o.id] || null;
const bestOf = o => { const m = mineOf(o); return m && m.top != null ? m.top : null; };
const overBest = (o, price) => { const b = bestOf(o); return b !== null && Number.isFinite(price) && price > b + 1e-9; };

function mineCell(o) {
  const m = mineOf(o);
  if (!m || !m.orders) return h('span', { class: 'quiet' }, state.yourSales ? 'No sales' : '');
  const sales = plural(m.orders, 'sale'), more = m.top !== m.last ? `up to ${fit(m.top)}` : '';
  return h('span', { class: 'mine' + (overBest(o, o.livePrice) ? ' over' : '') }, fit(m.last), h('small', { title: [more, sales].filter(Boolean).join(', ') + ' in 30 days' }, more || sales));
}

// Each price this offer sold at or sat at, so a raise that sold nothing shows as plainly as one that did.
function ladder(o) {
  const m = mineOf(o);
  if (!m || !m.rungs.length) return null;
  const now = fit(o.livePrice);
  const quiet = m.top === null ? 0 : m.rungs.filter(r => r.price > m.top).reduce((sum, r) => sum + r.days, 0);
  return h('section', { class: 'ladder' },
    h('h3', {}, 'Your sales by price, 30 days', ask('ladder', 'your sales by price')),
    askNote('ladder', 'Days listed counts the days that ended with your offer at that price, and only while SellerDesk was open. A price with days and no sales is a raise that sold nothing.'),
    h('table', { class: 'tiny' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Price'), h('th', { scope: 'col', class: 'n' }, 'Sales'), h('th', { scope: 'col', class: 'n' }, 'Days listed'))),
      h('tbody', {}, m.rungs.map(r => h('tr', { 'data-key': 'r' + r.price, class: [r.price === m.top ? 'best' : '', !r.orders ? 'unsold' : ''].join(' ').trim() || null },
        h('td', {}, fit(r.price), r.price === now ? h('small', {}, 'now') : null, r.price === m.top ? h('small', { class: 'tag' }, 'highest sold') : null),
        h('td', { class: 'n' }, r.orders ? (r.units !== r.orders ? `${r.orders} (${r.units} units)` : String(r.orders)) : 'none'),
        h('td', { class: 'n' }, r.days ? plural(r.days, 'day') : ''))))),
    h('p', { class: 'hint' }, m.top === null
      ? 'No sales in 30 days at any of these prices.'
      : `Nothing sold above ${fit(m.top)}${quiet ? `, in ${plural(quiet, 'day')} listed higher` : ''}.`));
}

// The sales line's ends, padded so a price can be dragged a little past the cheapest and dearest sale.
function bandScale(o, p) {
  const best = bestOf(o) ?? o.livePrice;
  const lo = Math.min(p.low ?? p.from, p.from, o.livePrice, best), hi = Math.max(p.to, p.topPrice, o.livePrice, best) || 1;
  const pad = (hi - lo || hi) * 0.1;
  return { lo: Math.max(0, lo - pad), hi: hi + pad };
}

// Where a new price would sit among the listings seen, leaving out the one nearest your own live price.
function rankAt(o, p, price) {
  const others = (p.listed || []).slice();
  const own = others.findIndex(v => Math.abs(v - o.livePrice) <= o.livePrice * 0.005);
  if (own >= 0) others.splice(own, 1);
  return { place: others.filter(v => v < price - 1e-9).length + 1, of: others.length + 1 };
}

const canDrag = o => o.listed && o.kind !== 'Currency';

// The range sales happen in, with your price marked on it. Dragging the line picks a new price.
function priceBand(o) {
  const p = priceOf(o);
  if (!p || !p.soldAt) return h('section', { class: 'band-card' }, h('h3', {}, 'What others sold it for'), h('p', { class: 'hint' }, p ? 'No sales of this item were seen this week, so there is no line to price against yet.' : 'There is no market data for this offer yet.'));
  const { lo, hi } = bandScale(o, p);
  const at = v => Math.max(0, Math.min(100, (v - lo) / ((hi - lo) || 1) * 100));
  const mark = v => Math.max(1, Math.min(99, at(v)));   // a mark at either end stays inside the line
  const picked = drag && drag.id === o.id ? drag : null;
  const you = picked ? picked.price : o.livePrice;
  const low = p.low ?? null;
  const rank = picked ? rankAt(o, p, you) : null;
  const versus = picked ? Math.round((you / p.soldAt - 1) * 100) : 0;
  const best = bestOf(o);
  return h('section', { class: 'band-card' },
    h('h3', {}, `What others sold it for this week`, h('small', {}, plural(p.sales, 'sale'))),
    h('p', { class: 'insight ' + (p.verdict || '') }, p.advice),
    h('div', {
      class: 'band-line' + (canDrag(o) ? ' can-drag' : '') + (picked && picked.held ? ' held' : ''),
      'data-drag': canDrag(o) ? o.id : null, 'data-lo': lo, 'data-hi': hi,
      role: canDrag(o) ? 'slider' : 'img', tabindex: canDrag(o) ? 0 : null,
      'aria-label': canDrag(o) ? 'Your price. Drag, or use the left and right arrow keys' : `Most sales between ${fit(p.from)} and ${fit(p.to)}, you at ${fit(o.livePrice)}`,
      'aria-valuemin': canDrag(o) ? fit(lo) : null, 'aria-valuemax': canDrag(o) ? fit(hi) : null, 'aria-valuenow': canDrag(o) ? fit(you) : null,
    },
      h('i', { class: 'range', 'data-left': at(p.from), 'data-width': Math.max(2, at(p.to) - at(p.from)) }),
      low === null ? null : h('i', { class: 'mark low', 'data-left': mark(low) }),
      h('i', { class: 'mark mid', 'data-left': mark(p.soldAt) }),
      best === null ? null : h('i', { class: 'mark best', 'data-left': mark(best) }),
      picked ? h('i', { class: 'mark was', 'data-left': mark(o.livePrice) }) : null,
      h('i', { class: 'mark you', 'data-left': mark(you) })),
    h('div', { class: 'band-key' },
      h('span', {}, h('i', { class: 'you' }), canDrag(o) && !picked ? `You ${fit(o.livePrice)}, drag to change` : 'You'),
      h('span', {}, h('i', { class: 'mid' }), `Typical ${fit(p.soldAt)}`), h('span', {}, h('i', { class: 'range' }), `Most sales ${fit(p.from)} to ${fit(p.to)}`),
      low === null ? null : h('span', {}, h('i', { class: 'low' }), `Cheapest listed ${fit(low)}`), best === null ? null : h('span', {}, h('i', { class: 'best' }), `Your highest sale ${fit(best)}`)),
    picked ? h('div', { class: 'band-pick', role: 'status' },
      h('span', { class: 'quiet' }, 'New price'), h('b', {}, fit(you)),
      h('span', {}, `#${rank.place} of ${rank.of} listed`),
      h('span', { class: 'quiet' }, versus === 0 ? 'at the typical sale' : `${Math.abs(versus)}% ${versus > 0 ? 'above' : 'below'} the typical sale`),
      keepAt(o, you) === null ? null : h('span', { class: belowCost(o, you) ? 'loss' : 'gain' }, belowCost(o, you) ? `lose ${fit(-keepAt(o, you))}` : `keep ${fit(keepAt(o, you))}`),
      overBest(o, you) ? h('span', { class: 'loss' }, `above your highest sale, ${fit(best)}`) : null,
      h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'go', 'data-do': 'dragSave', disabled: Math.abs(you - o.livePrice) < 0.00001 }, 'Save price'),
        h('button', { type: 'button', class: 'line', 'data-do': 'dragCancel' }, 'Cancel'))) : null,
    !picked && p.suggest && Math.abs(p.suggest - o.livePrice) > 0.00001 && o.listed
      ? belowCost(o, p.suggest)
        ? h('p', { class: 'keep loss' }, `${fit(p.suggest)} would be below your cost, so it isn't suggested.`)
        : [overBest(o, p.suggest) ? h('p', { class: 'keep loss' }, `${fit(p.suggest)} is above your highest sale, ${fit(best)}. Nothing of yours has sold that high yet.`) : null,
           null]
      : null,
    fold('band', 'Average, best seller and bundle size',
      h('dl', { class: 'facts' },
        h('dt', {}, 'Average sale'), h('dd', {}, fit(p.average)),
        h('dt', {}, 'Sold the most'), h('dd', {}, p.topLink ? h('button', { type: 'button', class: 'seller', 'data-do': 'openTop', 'data-url': p.topLink }, `${p.topSeller} at ${fit(p.topPrice)}, ${plural(p.topSales, 'sale')}`) : p.topSeller)),
      h('p', { class: 'band-size' }, 'Prices here are for ',
        h('input', { class: 'size', 'data-bundle': o.id, 'data-key': 'size:' + o.id, value: String(p.size || 1), inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Items in one unit of your offer' }),
        (p.size || 1) === 1 ? ' item' : ' items', h('small', {}, p.sizeYours ? 'set by you' : 'read from your title')),
      h('p', { class: 'hint' }, 'How many items one unit of your offer holds. Other sellers’ prices are worked out per item, then shown for this many.')));
}

// A refused edit gets its own line under the offer, so it can't be missed the way a side note was.
const stillShows = o => !isClosed(o) && Number(o.priceDraft) !== o.livePrice && !/still shows/.test(o.unsaved) ? `Buyers still see ${fit(o.livePrice)}. ` : '';
function unsavedLine(o, columns) {
  return h('tr', { class: 'unsaved-why', 'data-key': o.id + '-why', 'data-id': o.id },
    h('td', { colspan: columns },
      h('div', { class: 'why', role: 'alert' }, warn(),
        h('span', {}, h('b', {}, 'Not on Eldorado. '), stillShows(o), o.unsaved),
        h('button', { type: 'button', class: 'go', 'data-do': 'retry' }, isClosed(o) ? 'Reopen again' : 'Send again'),
        h('button', { type: 'button', class: 'line', 'data-do': 'discard' }, 'Discard'))));
}

function actions(o) {
  if (o.needsConfirm) {
    return h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'solid', 'data-do': 'confirm' }, 'Send this price'),
      h('button', { type: 'button', class: 'line', 'data-do': 'cancelPrice' }, 'Keep my price'));
  }
  if (isClosed(o)) {
    return h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'solid', 'data-do': 'reopen', disabled: !(Number(o.stockDraft) > 0) }, 'Reopen offer'));
  }
  // The highlighted price is the one this week's sales support. Matching the cheapest listing stays one click away,
  // with its number on it, and says so when it would sell below your cost.
  const p = priceOf(o), suggest = p && p.suggest && o.listed && Math.abs(p.suggest - o.livePrice) > 0.00001 && !belowCost(o, p.suggest) ? p.suggest : null;
  const canMatch = o.lowest !== null && o.lowest !== o.livePrice;
  return [canMatch && belowCost(o, o.lowest) ? h('p', { class: 'note fall' }, `${fit(o.lowest)}, the lowest, is below your cost.`) : null, h('div', { class: 'acts' },
    suggest ? h('button', { type: 'button', class: 'solid', 'data-do': 'useSuggested', 'data-value': String(suggest), title: `Set the price to ${fit(suggest)}, what this week’s sales support` }, `Set to ${fit(suggest)}`) : null,
    h('button', { type: 'button', class: suggest || belowCost(o, o.lowest) ? 'line' : 'solid', 'data-do': 'match', disabled: !canMatch, title: canMatch ? `Match the lowest price, ${fit(o.lowest)}` : null }, canMatch ? `Match ${fit(o.lowest)}` : 'Match lowest'),
    o.showUndo ? h('button', { type: 'button', class: 'line', 'data-do': 'undo', title: 'Put the last price back' }, 'Undo') : null,
    o.canToggle ? h('button', { type: 'button', class: 'line', 'data-do': 'toggle', title: o.toggleText }, o.toggleText.replace(' offer', '')) : null)];
}

// The seller list a buyer sees on the item's page, in the site's own two orders. It is read when you open an offer,
// switch the order or change the price; never on a timer.
const SELLERS_FIRST = 5, SELLERS_STEP = 10;   // a short list first, so the price boxes under it stay in reach
let sellersOrder = 'site';
let sellersShown = SELLERS_FIRST;
let sellersAsked = '';
let sellersTimer = 0;

function askSellers(o) {
  const key = [o.id, sellersOrder, o.livePrice].join('|');
  if (key === sellersAsked || stale('offers')) return;
  if (!sellersAsked.startsWith(o.id + '|')) sellersShown = SELLERS_FIRST;
  sellersAsked = key;
  clearTimeout(sellersTimer);   // arrowing down the list asks only for the offer you stop on
  sellersTimer = setTimeout(() => send('sellers', { offer: o.id, order: sellersOrder }), 350);
}

const shortCount = n => n < 10000 ? n.toLocaleString('en-US') : n < 1e6 ? Math.floor(n / 1000) + 'K' : +(Math.floor(n / 1e5) / 10).toFixed(1) + 'M';

function sellerRow(o, r, auto) {
  const followed = auto.ref && !r.you && r.seller === auto.ref.seller && Math.abs(r.price - auto.ref.price) < 1e-9;
  const few = auto.bar && !r.you && r.stock < auto.bar;
  return h('tr', { class: r.you ? 'me' : null, 'data-key': 's' + r.place },
    h('td', { class: 'place' }, r.place),
    h('td', { class: 'who' }, h('b', {}, r.you ? 'You' : r.seller),
      h('small', {}, [r.score, shortCount(r.ratings) + (r.ratings === 1 ? ' review' : ' reviews')].filter(Boolean).join(', ')),
      followed ? h('small', { class: 'follows' }, 'Auto price follows') : null),
    h('td', { class: 'n price' }, o.currency === 'USD' || !r.you ? '$' + (r.price >= 0.01 ? r.price.toFixed(2) : fit(r.price)) : o.priceDraft,
      h('small', { class: few ? 'few' : null }, `${shortCount(r.stock)} in stock`)),
    h('td', { class: 'n quiet' }, r.delivers || '-'));
}

function rivals(o) {   // closed and paused offers too: that is when you pick the price to come back at
  askSellers(o);
  const lists = state.sellers && state.sellers.offer === o.id ? state.sellers.lists : {};
  const list = lists[sellersOrder];
  const rows = list ? list.rows : [];
  const rule = ((autoData() || {}).rules || {})[o.id], result = rule && rule.on ? ((autoData() || {}).results || {})[o.id] : null;
  const auto = { ref: result && result.reference, bar: (result && result.bar) || (rule && rule.on && rule.big) };
  const top = rows.slice(0, sellersShown), mine = rows.find(r => r.you);
  if (mine && !top.includes(mine)) top.push(mine);   // your own line stays in sight, with its place
  const more = list && (rows.length > sellersShown || list.more);
  const skips = auto.bar && top.some(r => !r.you && r.stock < auto.bar);
  return h('section', { class: 'rivals' },
    h('div', { class: 'row-head' }, h('h3', {}, list && list.total ? plural(list.total, 'seller') : 'Sellers'),
      h('div', { class: 'seg small', role: 'radiogroup', 'aria-label': 'Order of the sellers' },
        [['site', 'Recommended'], ['price', 'Cheapest']].map(([key, label]) => h('button', {
          type: 'button', role: 'radio', 'data-do': 'sellersOrder', 'data-value': key, 'aria-checked': String(sellersOrder === key),
        }, label)))),
    rows.length ? h('table', { class: 'tiny', 'aria-busy': list.busy ? 'true' : null },
      h('colgroup', {}, ['no', 'who', 'cost', 'time'].map(c => h('col', { class: 'r-' + c }))),
      h('thead', {}, h('tr', {}, [['#'], ['Seller'], ['Price', 'n'], ['Delivers', 'n']].map(([t, c]) => h('th', { scope: 'col', class: c }, t)))),
      h('tbody', {}, top.map(r => sellerRow(o, r, auto)))) : null,
    !rows.length && !(list && list.note) ? h('p', { class: 'hint', role: 'status' }, list && !list.busy && list.at ? 'No other sellers right now.' : 'Reading the sellers from Eldorado.') : null,
    list && list.note ? h('p', { class: 'note', role: 'status' }, list.note) : null,
    skips ? h('p', { class: 'hint' }, `Greyed stock is under your real stock bar of ${auto.bar}, so Auto price skips those sellers.`) : null,
    rows.length ? h('div', { class: 'sellers-foot' },
      more ? h('button', { type: 'button', class: 'line small', 'data-do': 'sellersMore', 'data-id': o.id, disabled: list.busy }, list.busy ? 'Reading' : `Show ${SELLERS_STEP} more`) : null,
      h('small', {}, `Read ${ago(list.at)} ago`)) : null);
}

function where(o) {
  if (isClosed(o)) return h('p', { class: 'insight' }, 'Eldorado closed this offer, usually because its stock ran out. Set the price and stock on its row, then press Reopen offer.');
  if (o.site === null) return h('p', { class: 'insight' }, o.insight || `This offer is ${o.stateText.toLowerCase()}, so buyers can't see it.`);
  const away = o.site - pageOf(o);
  return h('div', { class: 'where' },
    h('b', { 'data-flip': placeText(o) }, '#' + o.site), move(o),
    h('span', {}, siteNote(o), h('small', {}, away > 0 ? `${away} places from page 1` : 'Buyers see this first')));
}

// The four market numbers the table leaves out, always here.
function marketFacts(o) {
  const p = priceOf(o), m = mineOf(o);
  const cell = (label, value, note, tone) => h('div', { class: tone || null }, h('dt', {}, label), h('dd', {}, value || h('span', { class: 'quiet' }, 'None yet'), note ? h('small', {}, note) : null));
  return h('dl', { class: 'glance' },
    cell('Price rank', o.listed ? o.rank : '', o.listed && o.lowest !== null ? (o.cheaperCount ? `${o.cheaperCount} cheaper than you` : 'Nobody is cheaper') : ''),
    cell('Lowest', o.lowest === null ? '' : o.lowest === o.livePrice ? 'You' : o.lowestText, o.lowest !== null && o.lowest === o.livePrice ? `at ${o.lowestText}` : ''),
    cell('Others sold at', p && p.soldAt ? fit(p.soldAt) : '', p && p.soldAt ? `${plural(p.sales, 'sale')} this week` : '', p && p.soldAt ? p.verdict : ''),
    cell('You sold at', m && m.orders ? fit(m.last) : '', m && m.orders ? (m.top !== m.last ? `up to ${fit(m.top)}` : `${plural(m.orders, 'sale')}, 30 days`) : '', m && m.orders && overBest(o, o.livePrice) ? 'high' : ''));
}

function gapRow(label, you, top, behind) {
  if (!you || !top) return null;
  return h('tr', { class: behind ? 'behind' : 'ahead' },
    h('td', {}, behind ? warn() : okMark(), label), h('td', { class: 'n' }, you), h('td', { class: 'n' }, top));
}

function gaps(o) {
  const g = o.gaps;
  if (!g) return null;
  const biggest = g.deliveryBehind ? 'delivery time' : g.ratingsBehind ? 'ratings' : g.priceBehind ? 'price' : '';
  return h('section', { class: 'gap-box' },
    h('h3', {}, biggest ? `Your biggest gap is ${biggest}` : 'You keep up with the top sellers'),
    h('table', { class: 'tiny gaps' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'What')), h('th', { scope: 'col', class: 'n' }, 'You'), h('th', { scope: 'col', class: 'n' }, 'Top 5'))),
      h('tbody', {},
        gapRow('Price', o.priceDraft, g.priceTop, g.priceBehind),
        gapRow('Delivery', g.deliveryYou, g.deliveryTop, g.deliveryBehind),
        gapRow('Ratings', g.ratingsYou, g.ratingsTop, g.ratingsBehind))));
}

// One offer. What you compare, what it sells for, and what runs by itself each have their own view, so none of
// them is ever eight sections down. The buttons that change the offer stay in sight at the foot.
let tabRoom = { id: null, px: 0 };   // height kept under a short tab, so switching to it doesn't pull the panel up
const OFFER_TABS = [['sellers', 'Sellers'], ['sales', 'Sales'], ['rules', 'Cost and auto']];

function panel(o) {
  const about = [o.game, promise(o.delivery) && 'promises ' + promise(o.delivery)].filter(Boolean).join(', ');
  return h('aside', { 'aria-label': 'Selected offer' },
    h('div', { class: 'aside-body', 'data-key': 'body' + o.id },
      h('div', { class: 'aside-head' }, picture(o, 'thumb big'), h('div', {}, h('h2', {}, o.title), about ? h('small', {}, about) : null)),
      where(o),
      marketFacts(o),
      heldBox(o),
      segment('About this offer', OFFER_TABS, offerTab, 'offerTab'),
      h('div', { class: 'tab-body', 'data-min': tabRoom.id === o.id ? tabRoom.px : null },
        h('div', { class: 'tab-body', 'data-key': 'tab-' + offerTab }, offerTab === 'sellers' ? [rivals(o), gaps(o)] : offerTab === 'sales' ? [priceBand(o), ladder(o)] : [profitBox(o), autoBox(o), teamBox(o)]))),
    h('div', { class: 'aside-foot' }, o.note ? h('p', { class: 'note', role: 'status' }, o.note) : h('p', { class: 'note', role: 'status', hidden: true }), actions(o)));
}

// What one sale leaves you after Eldorado's fee and your own cost.
function profitBox(o) {
  if (!ledger()) return null;
  const cost = costOf(o), keep = keepAt(o, o.livePrice), fee = Math.round(feeOf(o) * 100);
  return h('section', { class: 'profit' },
    h('h3', {}, 'Your cost'),
    h('label', { class: 'pair' }, h('span', {}, 'One unit costs you'),
      h('input', { class: 'cost', 'data-cost': o.id, 'data-key': 'cost:' + o.id, 'data-title': o.title, value: cost === null ? '' : String(cost), placeholder: 'Not set',
        inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false' })),
    cost === null
      ? h('p', { class: 'hint' }, `Type it and press Enter to see what you keep after the ${fee}% fee.`)
      : h('p', { class: 'keep' + (keep < 0 ? ' loss' : '') }, keep < 0 ? `You lose ${fit(-keep)} a sale` : `You keep ${fit(keep)} a sale`,
          h('small', {}, `at ${fit(o.livePrice)}, after the ${fee}% fee`)),
    offerEachBox(o));
}

// Auto price: the server keeps this offer one cent under the cheapest seller with real stock.
const autoData = () => (state.autoprice && state.autoprice.data) || null;
const autoAgo = stamp => ago(Date.parse(stamp));
const autoUsd = p => p >= 0.01 ? p.toFixed(2) : String(fit(p));
const AUTO_LIMITS = { floor: 'held at your lowest price', cost: 'held at your cost', minimum: "held at Eldorado's $0.05 smallest order" };

// On and Off as one switch, with the word beside the knob.
const toggle = (on, attrs) => h('button', Object.assign({ type: 'button', class: on ? 'switch on' : 'switch', 'aria-pressed': on ? 'true' : 'false' }, attrs), h('i', { 'aria-hidden': 'true' }), on ? 'On' : 'Off');

function autoBox(o) {
  const data = autoData();
  if (!data || o.currency !== 'USD' || o.category === 'Currency') return null;
  const rule = (data.rules || {})[o.id] || {}, result = (data.results || {})[o.id], on = !!rule.on;
  const busy = state.autoprice.busy;
  const field = (name, label, value, placeholder) => h('label', { class: 'pair' }, h('span', {}, label),
    h('input', { class: 'cost', 'data-auto': name, 'data-auto-offer': o.id, 'data-title': o.title, 'data-key': 'auto' + name + ':' + o.id,
      value: value == null ? '' : String(value), placeholder, inputmode: name === 'name' ? 'text' : 'decimal', autocomplete: 'off', spellcheck: 'false' }));
  let status = null;
  if (on && result) {
    const ref = result.reference;
    const when = result.at ? ` Checked ${autoAgo(result.at)} ago.` : '';
    status = ref
      ? h('p', { class: 'hint' }, `${ref.seller || 'A seller'} has ${ref.stock} at ${autoUsd(ref.each)} each, so yours goes to ${autoUsd(result.target)}`
          + (result.limit ? ` (${AUTO_LIMITS[result.limit] || result.limit})` : '') + '.' + when)
      : h('p', { class: 'hint' }, (result.note || '') + when);
  } else if (on) status = h('p', { class: 'hint' }, 'Waiting for the first check.');
  const last = on ? (data.log || []).find(e => e.offer === o.id) : null;
  const note = state.autoprice.noteFor === o.id && state.autoprice.note ? h('p', { class: 'note', role: 'status' }, state.autoprice.note) : null;
  return h('section', { class: 'profit auto' },
    h('div', { class: 'row-head' }, h('h3', {}, 'Auto price', ask('auto', 'Auto price')),
      toggle(on, { 'data-do': 'autoToggle', 'data-id': o.id, 'data-title': o.title, 'data-on': on ? '0' : '1', disabled: busy, 'aria-label': `Auto price ${on ? 'on' : 'off'}` })),
    h('p', { class: 'hint' }, 'Stays one cent under the cheapest seller with real stock, up or down. At a cent or less it moves in fractions of a cent.'),
    askNote('auto', 'Your server keeps checking, even with this PC off. It never goes under your lowest price, your cost or Eldorado’s $0.05 smallest order, and with no real seller around the price stays. ',
      'Real stock from says who counts: sellers with less are ignored, because small piles sell out fast. Blank means 100. Press Enter in a box to save it, clear it to remove it.'),
    on ? field('floor', 'Lowest price', rule.floor, 'Not set') : null,
    on ? field('big', 'Real stock from', rule.big, result && result.bar ? String(result.bar) : 'Auto') : null,
    on && !String(o.kind || '').includes(', ') ? [field('name', 'Item name in titles', rule.name, (result && result.name) || 'From your title'),
      h('p', { class: 'hint' }, 'This kind holds many items, so other offers are matched by this name in their title.')] : null,
    status,
    last ? h('p', { class: 'hint' }, `Last move ${autoUsd(last.from)} to ${autoUsd(last.to)}, ${autoAgo(last.at)} ago.`) : null,
    note);
}

// Team orders: every offer has the members who deliver it. Its orders ring their phones and yours, and the first of
// them to take one gets it in Finance. Nothing shows until your alert server has a team.
const teamData = () => (state.team && state.team.data) || null;
const teamNote = about => state.team.noteFor === about && state.team.note ? h('p', { class: 'note', role: 'status' }, state.team.note) : null;
const crew = () => teamData() ? teamData().members.filter(m => !m.owner) : [];
// A member goes by the name you gave them in Finance. The alert server often knows only the end of their phone number,
// which still shows in the Members panel, where the two are linked.
const memberName = m => (m.person && (people(true).find(p => p.id === m.person) || {}).name) || m.name;
const canGive = () => !!(teamData() && teamData().given);   // a server older than 2.1 knows no items per member
// The members who deliver an offer. Before 2.1 an offer rang the whole team, and it still does until you change it.
function deliverers(id) {
  const to = canGive() ? teamData().given[id] : null;
  return crew().filter(m => {
    const want = teamWant[id + ' ' + m.id], has = to === true || (to || []).includes(m.id);
    if (want && (want.on === has || (!state.team.busy && Date.now() - want.at > 4000))) delete teamWant[id + ' ' + m.id];
    else if (want) return want.on;
    return has;
  });
}
// A tick shows at once, before the server has it, and falls back if the save fails.
const teamWant = {};   // 'offer member' -> { on, at }
function teamSet(ids, member, on) {
  if (stale('team') || !ids.length) return;
  for (const id of ids) teamWant[id + ' ' + member] = { on, at: Date.now() };
  send('teamItems', { member, add: on ? ids.join(',') : '', remove: on ? '' : ids.join(','), offer: tab === 'offers' ? ids[0] : '' });
  draw();
}
const bySold = (a, b) => (b.soldUnits || 0) - (a.soldUnits || 0) || a.title.localeCompare(b.title);
const soldText = o => o.soldUnits ? `${o.soldUnits.toLocaleString('en-US')} sold in 30 days` : isClosed(o) ? 'Closed' : 'No sales in 30 days';

function teamBox(o) {
  if (!canGive() || !crew().length) return null;
  const mine = deliverers(o.id);
  return h('section', { class: 'profit team' },
    h('h3', {}, 'Who delivers it'),
    h('div', { class: 'tags' }, crew().map(m => {
      const on = mine.includes(m);
      return h('button', { type: 'button', class: on ? 'chip usual' : 'chip', 'data-do': 'teamGive', 'data-id': o.id, 'data-member': m.id, 'data-on': on ? '0' : '1', 'data-key': 'd' + m.id,
        'aria-pressed': String(on) }, memberName(m));
    })),
    teamNote(o.id) || h('p', { class: 'hint' }, mine.length ? 'Its orders ring their phones and yours. Whoever takes one first gets it in Finance.' : 'Nobody yet, so its orders ring only you.'));
}

let teamShow = 'all';          // 'all', 'free' (nobody delivers it) or a member's id
let teamFind = '';
let teamOrder = null;          // the ids in the table: worked out when the view opens or changes, so a tick moves no row
let teamMembers = false;       // the Members panel is open
const teamMarks = new Set();   // items ticked, to give together
function teamReset(show) {
  teamShow = show;
  teamOrder = null;
  teamMarks.clear();
}

const personOptions = m => {
  const options = [['', 'Nobody, leave to assign'], ...people(false).map(p => [p.id, p.name])];
  return choice({ 'data-team-member': m.id, 'aria-label': `Person in Finance for ${m.name}`, disabled: state.team.busy },
    m.person && !options.some(([id]) => id === m.person) ? options.concat([[m.person, personName(m.person)]]) : options, m.person || '');
};

// One row an item, one column a member, a tick where they meet. What nobody delivers comes first.
function teamView() {
  const data = teamData(), team = crew();
  if (!team.length) return empty('look', 'No team yet', 'Make one on your alert server and its members show up here.');
  if (!canGive()) return empty('look', 'Update your SellerDesk server to 2.1', 'Then you can give items to members here.');
  // Every offer is here, paused and closed too, so it has its members before it opens again. Closed ones come last.
  const free = o => !deliverers(o.id).length, all = state.offers;
  const off = o => isClosed(o) ? 'Closed' : o.stateText === 'Paused' ? 'Paused' : '';
  const about = o => !off(o) ? (free(o) ? h('small', { class: 'free' }, 'Only you hear its orders') : h('small', {}, soldText(o)))
    : h('small', {}, `${off(o)}, ${free(o) ? 'nobody delivers it yet' : o.soldUnits ? soldText(o) : 'no sales in 30 days'}`);
  if (teamShow !== 'all' && teamShow !== 'free' && !team.some(m => String(m.id) === teamShow)) teamReset('all');
  if (!teamOrder) teamOrder = all.filter(o => teamShow === 'all' || (teamShow === 'free' ? free(o) : deliverers(o.id).some(m => String(m.id) === teamShow)))
    .sort((a, b) => isClosed(a) - isClosed(b) || free(b) - free(a) || bySold(a, b)).map(o => o.id);
  const word = teamFind.trim().toLowerCase();
  const list = teamOrder.map(id => state.offers.find(o => o.id === id)).concat(teamShow === 'all' ? all.filter(o => !teamOrder.includes(o.id)) : [])
    .filter(o => o && (!word || o.title.toLowerCase().includes(word)));
  for (const id of teamMarks) if (!list.some(o => o.id === id)) teamMarks.delete(id);
  const marked = list.filter(o => teamMarks.has(o.id)), has = (o, m) => deliverers(o.id).includes(m);
  return h('div', { class: 'team-page' },
    data.problem ? h('p', { class: 'note bad' }, data.problem) : null,
    h('div', { class: 'team-bar' }, marked.length
      ? [h('b', {}, `${plural(marked.length, 'item')} picked. Give to`), team.map(m => {
        const every = marked.every(o => has(o, m));
        return h('button', { type: 'button', class: every ? 'chip usual' : 'chip', 'data-do': 'teamGiveMany', 'data-member': m.id, 'data-on': every ? '0' : '1', 'data-key': 'many' + m.id, 'aria-pressed': String(every),
          title: every ? `Take them off ${memberName(m)}` : `Give them to ${memberName(m)}` }, memberName(m));
      }), h('button', { type: 'button', class: 'line small', 'data-do': 'teamClear', 'data-key': 'clear' }, 'Clear')]
      : [segment('Show items', [['all', `All ${all.length}`], ['free', `Nobody yet ${all.filter(free).length}`]], teamShow, 'teamShow'),
        searchBox({ 'data-team-find': '1', type: 'search', value: teamFind, placeholder: 'Find an item', 'aria-label': 'Find an item' }), teamNote(''),
        h('button', { type: 'button', class: teamMembers ? 'line small on' : 'line small', 'data-do': 'teamMembers', 'data-key': 'members', 'aria-pressed': String(teamMembers) }, 'Members')]),
    list.length ? h('div', { class: 'scroll' }, h('table', { class: 'team-table' },
      h('colgroup', {}, h('col', { class: 't-item' }), team.map(() => h('col', { class: 't-member' }))),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Item'), team.map(m => h('th', { scope: 'col', class: 'mid', 'data-key': 'h' + m.id },
        h('button', { type: 'button', class: 'team-name', 'data-do': 'teamShow', 'data-value': teamShow === String(m.id) ? 'all' : m.id, 'aria-pressed': String(teamShow === String(m.id)),
          title: teamShow === String(m.id) ? 'Show every item' : `Show only what ${memberName(m)} delivers` }, h('span', { class: 'clip' }, memberName(m)), h('small', {}, plural(all.filter(o => has(o, m)).length, 'item'))))))),
      h('tbody', {}, list.map(o => h('tr', { 'data-key': o.id, class: teamMarks.has(o.id) ? 'on' : null },
        h('td', {}, h('label', { class: 'it' }, h('input', { type: 'checkbox', 'data-team-mark': o.id, checked: teamMarks.has(o.id), 'aria-label': `Pick ${nameOf(o.title)}` }), picture(o, 'thumb'),
          h('span', { class: 'named' }, h('b', { title: o.title }, nameOf(o.title)), about(o)))),
        team.map(m => {
          const on = has(o, m);
          return h('td', { class: 'mid', 'data-key': 'c' + m.id }, h('button', { type: 'button', class: on ? 'team-tick on' : 'team-tick', role: 'checkbox', 'aria-checked': String(on), 'data-do': 'teamGive', 'data-id': o.id, 'data-member': m.id, 'data-on': on ? '0' : '1',
            title: on ? `${memberName(m)} delivers it. Click to take it off them` : `Give it to ${memberName(m)}`, 'aria-label': `${memberName(m)} delivers ${nameOf(o.title)}` }, on ? ico('ok') : null));
        }))))))
      : word ? empty('look', `No item matches “${teamFind.trim()}”`) : teamShow === 'free' ? empty('happy', 'Every item has someone') : empty('look', 'Nothing here yet'));
}

// Who each member is in Finance. Set once, so it stays out of the table.
function membersPanel() {
  const owner = teamData().members.find(m => m.owner);
  const row = (m, name) => h('label', { class: 'field', 'data-key': 'mp' + m.id }, name, personOptions(m));
  return h('aside', { 'aria-label': 'Members' }, h('div', { class: 'aside-body' },
    h('div', { class: 'aside-head' }, h('div', {}, h('h2', {}, 'Members'), h('small', {}, 'Who gets the orders each one takes, in Finance')), sideClose()),
    crew().map(m => row(m, m.phone && m.name !== `Member ${m.phone}` ? `${m.name}, phone ending in ${m.phone}` : m.name)), owner ? row(owner, 'Orders you take yourself') : null,
    h('p', { class: 'hint' }, 'It counts for orders taken from now on. An item someone has delivered is ticked for them on its own. Untick it and it stays off.')));
}

function offerEachBox(o) {
  if (!feesOn()) return null;
  const own = offerEach(o.id);
  return [h('label', { class: 'pair' }, h('span', {}, 'Price per unit for the fees', ask('each', 'price per unit for the fees')),
    h('input', { class: 'cost', 'data-offer-each': o.id, 'data-key': 'offerEach:' + o.id, value: own == null ? '' : String(own),
      placeholder: 'Sale price', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false' })),
    askNote('each', 'Orders placed from now on count at this price per unit when you settle. Earlier orders keep the price they had; change one of those on Finance. Press Enter to save, clear it to go back to the sale price.')];
}

function bulkPanel() {
  const games = [...new Map(state.offers.filter(o => o.listed).map(o => [o.gameId, o.game])).entries()];
  if (!bulk.game || !games.some(([id]) => id === bulk.game)) bulk.game = games.length ? games[0][0] : '';
  const targets = state.offers.filter(o => o.listed && o.gameId === bulk.game);
  const percent = parseFloat(String(bulk.percent).replace(',', '.'));   // "-2,5" is -2.5, not -2
  const valid = Number.isFinite(percent) && percent !== 0 && Math.abs(percent) <= MAX_BULK;
  const example = targets[0];
  const offers = targets.length === 1 ? '1 offer' : `${targets.length} offers`;
  return h('aside', { 'aria-label': 'Bulk edit' },
    h('div', { class: 'aside-body' },
      h('div', { class: 'aside-head' }, h('div', {}, h('h2', {}, 'Bulk edit'), h('small', {}, `${offers} live in this game`)),
        h('button', { type: 'button', class: 'x', 'data-do': 'bulk', 'aria-label': 'Close' }, cross())),
      games.length > 1 ? h('label', { class: 'field' }, 'Game', choice({ 'data-bulk': 'game' }, games, bulk.game)) : null,
      h('section', {},
        h('label', { class: 'field' }, 'Change every price by, in %',
          h('input', { 'data-bulk': 'percent', value: bulk.percent, inputmode: 'decimal', placeholder: '-5', autocomplete: 'off', spellcheck: 'false' })),
        h('p', { class: 'hint' }, valid && example ? `${example.title}: ${example.livePrice} to ${fit(example.livePrice * (1 + percent / 100))}` : `A minus lowers, a plus raises, up to ${MAX_BULK}%.`),
        bulk.ask === 'price'
          ? h('div', { class: 'acts' },
            h('button', { type: 'button', class: 'solid', 'data-do': 'bulkPriceYes' }, `Yes, change ${offers}`),
            h('button', { type: 'button', class: 'line', 'data-do': 'bulkNo' }, 'Cancel'))
          : h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'bulkPriceAsk', disabled: !valid || state.bulkBusy }, 'Review price change'))),
      h('section', {},
        h('label', { class: 'field' }, 'Delivery time on every offer', choice({ 'data-bulk': 'promise' }, PROMISES, bulk.promise)),
        bulk.ask === 'delivery'
          ? h('div', { class: 'acts' },
            h('button', { type: 'button', class: 'solid', 'data-do': 'bulkDeliveryYes' }, `Yes, change ${offers}`),
            h('button', { type: 'button', class: 'line', 'data-do': 'bulkNo' }, 'Cancel'))
          : h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'bulkDeliveryAsk', disabled: state.bulkBusy }, 'Review delivery change'))),
      h('p', { class: 'note', role: 'status' }, state.bulkNote)));
}

function offersPage() {
  // A reopened or resumed offer can empty its view, and an empty view has no button to leave it.
  if ((view === 'closed' || view === 'paused') && !state.offers.some(inView)) view = 'live';
  const list = shown();
  const pick = current(list);
  selected = pick ? pick.id : selected;
  return [offersBar(), h('div', { class: bulk || pick ? 'work' : 'work solo' },
    h('div', { class: 'list' }, offerTable(list, pick)),
    bulk ? bulkPanel() : pick ? panel(pick) : null)];
}

// ---------- orders ----------

// Berry from ten minutes before the deadline on, the same on every page.
const DUE_SOON = 600;
const dueClass = o => o.deadline && o.deadline - Date.now() / 1000 < DUE_SOON ? 'due late' : 'due';
function dueCell(o) {
  if (o.handover) {
    const minutes = Math.max(0, Math.floor((Date.now() / 1000 - o.handover.delivered) / 60));
    return h('span', { class: handoverLate(o.handover) ? 'due late' : 'due' }, minutes + ' min ago');
  }
  if (!o.open) return h('span', { class: 'quiet' }, o.took ? 'took ' + o.took : '');
  return h('span', { class: dueClass(o), 'data-due': o.id }, clock(o));
}

// To do and Hand over leave out Review, which no open order has; the sort of a column that isn't there is left out too.
const orderColumns = () => ordersShown === 'all' ? ['due', 'order', 'buyer', 'qty', 'each', 'total', 'state', 'review'] : ['due', 'order', 'buyer', 'qty', 'each', 'total', 'state'];
const ORDER_HEADS = { due: 'Time left', order: 'Order', buyer: 'Buyer', qty: 'Qty', each: 'Each', total: 'Total', state: 'State', review: 'Review' };

function orderRow(o, pick, cols) {
  const from = stockFrom(o), note = buyerNote(o.buyer), on = !!pick && o.id === pick.id;
  const cells = {
    due: () => h('td', {}, dueCell(o)),
    order: () => h('td', {}, h('div', { class: 'it' }, orderPicture(o), h('div', { class: 'named' }, titled(o.title), takenBy(o) ? h('small', {}, `Taken by ${takenBy(o)}`) : from ? h('small', { class: /^Short/.test(from) ? 'fall' : null }, from) : null))),
    buyer: () => h('td', {}, h('div', { class: 'clip' }, o.buyer), note ? h('small', { class: 'clip' }, note) : null),
    qty: () => h('td', { class: 'n' }, o.quantity), each: () => h('td', { class: 'n quiet' }, o.each), total: () => h('td', { class: 'n' }, h('b', {}, o.total)),
    state: () => h('td', {}, o.handover ? h('button', { type: 'button', class: 'go small', 'data-do': 'handoverDone', 'data-id': o.id }, 'Done')
      : o.state === 'Disputed' ? h('span', { class: 'pill wait' }, 'Disputed') : o.state),
    review: () => h('td', { class: o.review === 'Negative' ? 'fall' : null }, o.review),
  };
  return h('tr', { 'data-key': o.id, 'data-do': 'pickOrder', 'data-order': o.id, tabindex: 0, class: on ? 'on' : null, 'aria-selected': String(on) }, cols.map(c => cells[c]()));
}

function ordersPage() {
  if (!ordersAsked) ordersShown = openOrders().length ? 'open' : handoverOn() && handoverOrders().length ? 'handover' : 'all';
  const list = shownOrders();
  const pick = list.find(o => o.id === pickedOrder) || list[0] || null;
  // A confirm armed for one order must never carry over to the next one the panel moves to.
  if ((pick ? pick.id : null) !== pickedOrder) asking = null;
  pickedOrder = pick ? pick.id : null;
  const cols = orderColumns(), handing = ordersShown === 'handover', word = orderFilter.trim();
  const blank = word ? empty('look', `No order for “${word}” here`, 'Try Last 30 days, or a shorter word.')
    : ordersShown === 'open' ? empty('happy', 'Nothing to deliver', 'New orders ring, and land here with their time left.')
      : handing ? empty('happy', 'Nothing to hand over', 'An order you mark delivered waits here until you press Done.') : empty('look', 'Reading your orders');
  return [
    h('div', { class: 'bar' }, segment('Show orders', [['open', `To do ${openOrders().length}`]]
      .concat(handoverOn() ? [['handover', `Hand over ${handoverOrders().length}`]] : [], [['all', 'Last 30 days']]), ordersShown, 'ordersShown'),
      searchBox({ id: 'orderFilter', 'data-order-filter': '1', value: orderFilter, placeholder: 'Find an item', title: 'Ctrl+F', 'aria-label': 'Find orders by item' })),
    h('div', { class: pick ? 'work' : 'work solo' },
      h('div', { class: 'list' }, list.length ? h('div', { class: 'scroll' }, h('table', { class: 'orders' + (cols.includes('review') ? ' full' : '') },
        h('colgroup', {}, cols.map(c => h('col', { class: 'd-' + c }))),
        h('thead', {}, h('tr', {}, cols.map(col => handing && col === 'state' ? h('th', { scope: 'col' }, 'Handed over?')   // only Done buttons there
          : sortHead('orders', ORDER_COLS, col, col === 'due' && ordersShown !== 'open' ? handing ? 'Delivered' : 'Time' : ORDER_HEADS[col], ['qty', 'each', 'total'].includes(col) ? { class: 'n' } : null)))),
        h('tbody', {}, list.map(o => orderRow(o, pick, cols))))) : blank),
      pick ? orderPanel(pick) : null)];
}

const factList = rows => h('dl', { class: 'facts' }, rows.filter(([, value]) => value).map(([label, value]) => [h('dt', {}, label), h('dd', {}, value)]));

// Top to bottom in the order you work: how long you have, what to hand over, to whom.
function orderPanel(o) {
  if (o.handover) return handoverPanel(o);
  const late = o.deadline && o.deadline < Date.now() / 1000, short = /^Short/.test(stockFrom(o));
  return h('aside', { 'aria-label': 'Selected order' },
    h('div', { class: 'aside-body', 'data-key': 'o' + o.id },
      h('div', { class: 'aside-head' }, orderPicture(o), h('div', {}, h('h2', {}, o.title), h('small', {}, o.placed ? 'Placed ' + dayOf(o.placed) : ''))),
      o.open && o.deadline ? h('div', { class: dueClass(o) === 'due late' ? 'left-box late' : 'left-box' }, h('b', { 'data-due': o.id }, clock(o)), h('span', {}, late ? 'past the deadline' : 'left to deliver')) : null,
      h('div', { class: 'give-box' }, h('span', {}, 'Give'), h('b', {}, `${o.quantity} × ${o.title}`), stockFrom(o) ? h('small', { class: short ? 'fall' : null }, stockFrom(o)) : null),
      factList([['Buyer', o.buyer]].concat(askedFacts(o), [['Total', o.total ? h('span', {}, h('b', {}, o.total), o.each ? h('small', {}, ` ${o.each} each`) : null) : ''], ['State', o.state], ['Review', o.review], ['Dispute', o.dispute]])),
      ledger() && o.buyer ? h('label', { class: 'field' }, `Your note on ${o.buyer}`,
        // Keyed by buyer: a note being typed must not move to the next buyer when the panel changes order.
        h('textarea', { 'data-buyer-note': o.buyer, 'data-key': 'note:' + o.buyer.toLowerCase(), rows: 2, maxlength: 300, placeholder: 'Like: big orders, or slow to reply. Every PC sees it.', spellcheck: 'false' }, buyerNote(o.buyer))) : null,
      o.state === 'Paid' ? h('div', { class: 'fold', 'data-key': 'extend' },
        h('button', { type: 'button', class: 'fold-head', 'data-do': 'open', 'data-value': 'extend', 'aria-expanded': String(opened.has('extend')) }, ico('right'), 'Need more time?'),
        opened.has('extend') ? extendForm() : null) : null),
    h('div', { class: 'aside-foot' }, h('p', { class: 'note', role: 'status', hidden: !o.note }, o.note), orderActions(o)));
}

function handoverPanel(o) {
  const w = o.handover;
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - w.delivered) / 60));
  const left = Math.ceil((w.due * 1000 - Date.now()) / 60000);
  return h('aside', { 'aria-label': 'Selected order' },
    h('div', { class: 'aside-body', 'data-key': 'h' + o.id },
      h('div', { class: 'aside-head' }, orderPicture(o), h('div', {}, h('h2', {}, o.title), h('small', {}, `Marked delivered ${minutes} min ago`))),
      h('p', { class: handoverLate(w) ? 'insight wait' : 'insight' }, handoverLate(w) ? 'The alarm rings until you press Done.' : `If it isn't done in ${left} min, the alarm rings.`),
      h('div', { class: 'give-box' }, h('span', {}, takenBy(o) ? `${takenBy(o)} gives` : 'Give'), h('b', {}, `${o.quantity} × ${o.title}`), stockFrom(o) ? h('small', {}, stockFrom(o)) : null),
      factList([['Buyer', o.buyer]].concat(askedFacts(o), [['Total', o.total]]))),
    h('div', { class: 'aside-foot' }, h('p', { class: 'note', role: 'status', hidden: !state.handover.note }, state.handover.note || ''),
      h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'handoverDone', 'data-id': o.id }, 'Done, handed over'),
        h('button', { type: 'button', class: 'line', 'data-do': 'openOnSite' }, 'Open on Eldorado'))));
}

function orderActions(o) {
  const site = h('button', { type: 'button', class: 'line', 'data-do': 'openOnSite' }, 'Open on Eldorado');
  if (o.state !== 'Paid') return h('div', { class: 'acts' }, site);
  if (asking === 'deliver') {
    return h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'solid', 'data-do': 'deliverYes' }, 'Yes, mark delivered'),
      h('button', { type: 'button', class: 'line', 'data-do': 'orderNo' }, 'Cancel'));
  }
  return h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'deliverAsk' }, 'Mark delivered'), site);
}

function extendForm() {
  return [h('div', { class: 'two' },
    h('label', { class: 'field' }, 'Add', choice({ 'data-extend': 'time' }, EXTEND_TIMES, extendTime)),
    h('label', { class: 'field' }, 'Reason', choice({ 'data-extend': 'reason' }, EXTEND_REASONS, extendReason))),
  asking === 'extend'
    ? h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'go', 'data-do': 'extendYes' }, 'Yes, extend it'),
      h('button', { type: 'button', class: 'line', 'data-do': 'orderNo' }, 'Cancel'))
    : h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'extendAsk' }, 'Extend delivery time'))];
}

// ---------- sales ----------

const dollars = value => '$' + value.toFixed(2);
const inCurrency = (amount, currency) => currency === 'USD' || !currency ? '$' + amount : `${amount} ${currency}`;

function trend(now, before, days) {
  if (!before) return h('small', {}, `Last ${days} days`);
  const change = Math.round((now - before) / before * 100);
  if (!change) return h('small', {}, `Same as the ${days} days before`);
  return h('small', { class: change > 0 ? 'rise' : 'fall' }, triangle(change > 0), `${Math.abs(change)}% vs the ${days} days before`);
}

// A round top for the scale, so its labels read as plain numbers.
function roundUp(top) {
  if (top <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(top));
  return Math.ceil(top / step * 2) / 2 * step;
}

// Bars for money per day, drawn to a round top. The best day is the resting line of the chart.
const bestDay = daily => { const best = daily.reduce((a, b) => b.amount > a.amount ? b : a); return `Best day: ${best.day}, ${dollars(best.amount)}`; };
const tipLine = rest => h('span', { id: 'tip', class: 'tip', role: 'status', 'data-rest': rest }, rest);

function dayPlot(daily) {
  const peak = roundUp(Math.max(...daily.map(d => d.amount)));
  const middle = daily[Math.floor(daily.length / 2)];
  return [h('div', { class: 'plot' },
    h('div', { class: 'scale', 'aria-hidden': 'true' }, [peak, peak / 2, 0].map(v => h('span', {}, '$' + +v.toFixed(2)))),
    h('div', { class: 'bars', role: 'img', 'aria-label': `Sold per day. ${bestDay(daily)}.` },
      daily.map(d => h('div', { class: 'col', 'data-tip': `${d.day}: ${dollars(d.amount)} from ${d.count === 1 ? '1 sale' : d.count + ' sales'}` },
        h('i', { 'data-height': Math.min(d.amount / peak * 100, 100) }))))),
  h('div', { class: 'axis' }, h('span', {}, daily[0].day), h('span', {}, middle.day), h('span', {}, daily[daily.length - 1].day))];
}

// The total sits on the chart it sums up, and what you keep of it is said under it.
function salesChart(sales) {
  return h('section', { class: 'sheet chart sold' },
    h('header', {}, fig('Sold', dollars(sales.amount), trend(sales.amount, sales.earlierAmount, sales.days), 'main'), fig('Sales', sales.count, trend(sales.count, sales.earlierCount, sales.days)), tipLine(bestDay(sales.daily))),
    dayPlot(sales.daily),
    h('p', { class: 'chart-foot' }, h('b', {}, dollars(sales.net)), ' cleared after ', h('b', {}, dollars(sales.fees)), ' in fees. ',
      sales.clearingCount ? `${dollars(sales.clearing)} from ${plural(sales.clearingCount, 'order')} is still clearing.` : 'Nothing left to clear.'));
}

function kinds(sales) {
  const total = sales.amount || 1;
  return h('section', { class: 'sheet kinds' }, sheetHead('Where it came from'),
    sales.kinds.map(k => h('div', { class: 'kind', 'data-key': k.name },
      h('div', {}, h('b', {}, k.name), h('b', {}, dollars(k.amount))),
      h('div', { class: 'share' }, h('i', { 'data-width': k.amount / total * 100 })),
      h('small', {}, `${k.count === 1 ? '1 sale' : k.count + ' sales'}, ${Math.round(k.amount / total * 100)}% of sold`))));
}

function profitCell(offer, item) {
  const cost = offer ? costOf(offer) : null;
  if (cost === null) return h('td', { class: 'n quiet i-profit' }, offer ? 'No cost set' : '-');
  const profit = Number(item.amount) * (1 - feeOf(offer)) - cost * item.units;
  return h('td', { class: 'n i-profit ' + (profit < 0 ? 'loss' : 'gain') }, (profit < 0 ? '−' : '') + inCurrency(Math.abs(profit).toFixed(2), item.currency));
}

const itemOffer = item => state.offers.find(o => o.id === item.offer);
const ITEM_COLS = {
  item: [i => i.title, 'text'],
  orders: [i => i.orders],
  amount: [i => num(i.amount)],
  profit: [i => { const offer = itemOffer(i), cost = offer ? costOf(offer) : null; return cost === null ? null : Number(i.amount) * (1 - feeOf(offer)) - cost * i.units; }],
  last: [i => +new Date(i.last)],
  now: [i => i.why || 'Live', 'text'],
};

function itemCard(title, note, items, blank) {
  const table = 'items:' + title;
  const head = (col, label, attrs) => sortHead(table, ITEM_COLS, col, label, attrs);
  return h('section', { class: 'sheet items' }, sheetHead(title, note ? h('span', {}, note) : null),
    items.length ? h('table', {},
      h('colgroup', {}, ['item', 'orders', 'amount', 'profit', 'last', 'now'].map(c => h('col', { class: 'i-' + c }))),
      h('thead', {}, h('tr', {}, head('item', 'Item'), head('orders', 'Orders', { class: 'n' }), head('amount', 'Amount', { class: 'n' }),
        head('profit', 'Profit', { class: 'n i-profit', title: 'After Eldorado’s fee and your cost' }),
        head('last', 'Last sold', { class: 'n' }), head('now', 'Now', { class: 'n' }))),
      h('tbody', {}, sortRows(table, items, ITEM_COLS).map(item => {
        const offer = state.offers.find(o => o.id === item.offer);
        return h('tr', { 'data-key': title + item.title, 'data-do': offer ? 'openOffer' : null, 'data-offer': offer ? offer.id : null, tabindex: offer ? 0 : null, class: offer ? 'link' : null },
          h('td', {}, h('div', { class: 'it' }, offer ? picture(offer, 'thumb') : h('span', { class: 'thumb none' }), h('div', { class: 'named' }, titled(item.title)))),
          h('td', { class: 'n' }, item.orders),
          h('td', { class: 'n' }, inCurrency(item.amount, item.currency)),
          profitCell(offer, item),
          h('td', { class: 'n quiet' }, new Date(item.last).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })),
          h('td', { class: 'n' }, h('span', { class: item.why ? 'pill note' : 'pill up' }, item.why || 'Live')));
      }))) : h('p', { class: 'hint' }, blank));
}

function salesPage() {
  const sales = state.sales;
  const periods = PERIODS.map(days => [String(days), `${days} days`]);
  const bar = h('div', { class: 'bar' }, segment('Period', periods, String(sales.days), 'period'));
  if (!sales.ready) return [bar, empty('look', 'Reading your sales')];
  return [bar, h('div', { class: 'scroll page-body' },
    sales.count ? h('div', { class: 'duo wide' }, salesChart(sales), kinds(sales)) : h('section', { class: 'sheet' }, empty('sleep', 'No sales in this period yet', 'Pick a longer period above.')),
    itemCard('Best sellers', `Last ${sales.days} days`, state.best, 'No orders in this period yet.'),
    itemCard('Worth bringing back', 'Sold in the last 90 days, but gone or nearly out', state.back, 'Everything that sold lately is still on sale.'))];
}

// ---------- insights ----------

const plural = (count, word) => count === 1 ? `1 ${word}` : `${count} ${word}s`;

// The four hours in a row with the most sales, which can run past midnight.
function busiest(hours) {
  let best = 0, top = -1;
  for (let start = 0; start < 24; start++) {
    const sum = [0, 1, 2, 3].reduce((all, i) => all + hours[(start + i) % 24].sold, 0);
    if (sum > top) [best, top] = [start, sum];
  }
  const pad = hour => String(hour % 24).padStart(2, '0') + ':00';
  return { text: `${pad(best)} to ${pad(best + 4)}`, count: top };
}

function hourChart(data) {
  const peak = Math.max(...data.hours.map(x => x.sold + x.late), 1);
  const top = Math.max(peak + peak % 2, 2);
  const busy = busiest(data.hours);
  const rest = data.sold ? `Busiest: ${busy.text}, ${plural(busy.count, 'sale')}` : 'No sales yet';
  return h('section', { class: 'sheet chart hours' }, sheetHead('When buyers buy', tipLine(rest)),
    h('div', { class: 'plot' },
      h('div', { class: 'scale', 'aria-hidden': 'true' }, [top, top / 2, 0].map(v => h('span', {}, v))),
      h('div', { class: 'bars', role: 'img', 'aria-label': `Orders by hour, your local time. ${rest}.` },
        data.hours.map(x => h('div', { class: 'col', 'data-tip': `${String(x.hour).padStart(2, '0')}:00: ${plural(x.sold, 'sale')}${x.late ? `, ${x.late} cancelled late` : ''}` },
          x.late ? h('i', { class: 'late', 'data-height': x.late / top * 100 }) : null,
          x.sold ? h('i', { 'data-height': x.sold / top * 100 }) : null)))),
    h('div', { class: 'axis' }, ['00:00', '06:00', '12:00', '18:00', '23:00'].map(t => h('span', {}, t))),
    h('div', { class: 'legend' }, h('span', {}, h('i', {}), 'Sold'), h('span', {}, h('i', { class: 'late' }), 'Cancelled late'), h('span', { class: 'zone' }, 'Your local time, last ' + data.days + ' days')));
}

function moveList(all) {
  const moves = all.filter(m => m.kind === 'fix' || m.kind === 'note');   // prices are on Ideas and stock on Running low
  const labels = { fix: 'Fix', price: 'Price', stock: 'Stock', note: 'Note' };
  return h('section', { class: 'sheet jobs' }, sheetHead('Worth doing', h('span', {}, 'Suggestions only')),
    moves.length ? moves.map(m => {
      const offer = m.offer && state.offers.find(o => o.id === m.offer);
      return h('div', { class: 'job', 'data-key': m.key },
        h('span', { class: m.kind === 'fix' ? 'pill wrong' : 'pill' }, labels[m.kind]),
        h('div', { class: 'named' }, h('b', {}, shortIn(m.title)), h('small', {}, shortIn(m.text))),
        offer ? h('button', { type: 'button', class: 'line small', 'data-do': 'openOffer', 'data-offer': offer.id }, 'Open offer') : null);
    }) : empty('happy', 'Nothing stands out right now'));
}

// Most sales sorts by how many sales the top offer had, the number that names the column.
const MARKET_COLS = {
  item: [r => r.name, 'text'],
  sellers: [r => r.movers],
  falls: [r => r.drops],
  low: [r => num(r.low)],
  sold: [r => num(r.soldAt)],
  top: [r => r.topLink ? r.topSales : null],
  yours: [r => r.offer ? num(r.yours) : null],
};

function marketCard(market) {
  const all = market.rows || [];
  const rows = marketShown === 'missing' ? all.filter(r => !r.offer) : all;
  const label = market.sweeps ? `Watching since ${market.since}, ${plural(market.sweeps, 'check')}, the top ${market.seen.toLocaleString('en-US')} of ${market.total.toLocaleString('en-US')} offers.` : '';
  const blank = !market.sweeps ? 'The public listing is checked every 30 minutes. The first numbers need two checks.'
    : marketShown === 'missing' && all.length ? 'Everything moving right now is already in your shop.' : 'No stock has moved yet. Give it a few hours.';
  return h('section', { class: 'sheet items market' },
    sheetHead('Selling on the market', ask('market', 'selling on the market'), market.early ? h('span', { class: 'pill note' }, 'Early numbers') : null,
      h('div', { class: 'end' }, segment('Show items', [['missing', 'Not in your shop'], ['all', 'Everything']], marketShown, 'marketShown'))),
    askNote('market', 'An estimate for the last 7 days: when a rival’s stock falls, that counts as a sale. Typical sale is the middle price of the sales seen, one vote per sale. Most sales is the offer that sold the most, and a click opens it on Eldorado. ', label),
    rows.length ? h('table', {},
      h('colgroup', {}, ['item', 'sellers', 'falls', 'low', 'sold', 'top', 'yours'].map(c => h('col', { class: 'm-' + c }))),
      h('thead', {}, h('tr', {}, sortHead('market', MARKET_COLS, 'item', 'Item'),
        [['sellers', 'Sellers moving'], ['falls', 'Stock falls'], ['low', 'Cheapest now'], ['sold', 'Typical sale'], ['top', 'Most sales']]
          .map(([col, t]) => sortHead('market', MARKET_COLS, col, t, { class: 'n' })),
        sortHead('market', MARKET_COLS, 'yours', 'You', { class: 'n' }))),
      h('tbody', {}, sortRows('market', rows, MARKET_COLS).map(r => h('tr', { 'data-key': r.key, 'data-do': r.offer ? 'openOffer' : null, 'data-offer': r.offer || null, tabindex: r.offer ? 0 : null, class: r.offer ? 'link' : null },
        h('td', {}, h('div', { class: 'it' }, webPicture(r.picture), h('div', { class: 'named' }, h('b', {}, r.name), r.kind || r.per > 1 ? h('small', {}, [r.kind, r.per > 1 ? `prices for ${r.per}` : ''].filter(Boolean).join(', ')) : null))),
        h('td', { class: 'n' }, r.movers), h('td', { class: 'n' }, r.drops),
        h('td', { class: 'n' }, r.low ? '$' + r.low : h('span', { class: 'quiet' }, 'Next check')),
        h('td', { class: 'n' }, r.soldAt ? '$' + r.soldAt : h('span', { class: 'quiet' }, 'Not yet')),
        h('td', { class: 'n' }, r.topLink
          ? h('button', { type: 'button', class: 'seller', 'data-do': 'openTop', 'data-url': r.topLink, 'aria-label': `Open the best seller's offer: ${r.topSeller}, ${plural(r.topSales, 'sale')} seen at $${r.topPrice}` },
            h('span', {}, '$' + r.topPrice), h('small', {}, `${r.topSeller}, ${r.topSales}`))
          : h('span', { class: 'quiet' }, 'Not yet')),
        h('td', { class: 'n' }, r.offer ? h('span', {}, '$' + r.yours, r.above ? h('small', { class: 'fall' }, 'above the sales') : null) : h('span', { class: 'quiet' }, 'Not listed')))))) : h('p', { class: 'hint' }, blank));
}

// Price change sorts by the percent moved, Orders by the orders after it, Result by after minus before.
const CHANGE_COLS = {
  item: [c => c.title, 'text'],
  price: [c => { const a = num(c.from), b = num(c.to); return a ? (b - a) / a : null; }],
  orders: [c => c.early ? null : c.soldAfter],
  place: [c => c.placeNow || null],
  result: [c => c.early ? null : c.soldAfter - c.soldBefore],
};

// Each price change against the orders before and after it, said as a plain result.
function changeCard(changes) {
  const verdict = c => c.early ? ['', 'Too soon'] : c.soldAfter > c.soldBefore ? ['up', 'Helped'] : c.soldAfter < c.soldBefore ? ['wrong', 'Fewer orders'] : ['', 'No change'];
  const days = c => Math.max(1, c.daysAfter);
  return h('section', { class: 'sheet items changes' },
    sheetHead('Did your price changes help?', ask('changes', 'price changes')),
    askNote('changes', 'Each row counts an offer’s orders in the days before a price change and the same number of days after it, up to a week. Other things move sales too, so take it as a hint.'),
    changes.length ? h('table', {},
      h('colgroup', {}, ['item', 'price', 'orders', 'place', 'verdict'].map(c => h('col', { class: 'p-' + c }))),
      h('thead', {}, h('tr', {}, [['item', 'Item'], ['price', 'Price change'], ['orders', 'Orders'], ['place', 'Site place'], ['result', 'Result']].map(([col, t]) => sortHead('changes', CHANGE_COLS, col, t)))),
      h('tbody', {}, sortRows('changes', changes, CHANGE_COLS).map(c => {
        const [tone, word] = verdict(c);
        return h('tr', { 'data-key': c.key, 'data-do': 'openOffer', 'data-offer': c.offer, tabindex: 0, class: 'link' },
          h('td', {}, h('div', { class: 'named' }, titled(c.title))),
          h('td', {}, h('span', { class: 'change' }, triangle(c.up), `${c.from} → ${c.to}`), h('small', {}, `on ${c.day}`)),
          h('td', {}, c.early ? h('span', { class: 'quiet' }, `Only ${plural(c.daysAfter, 'day')} since`)
            : h('span', {}, `${c.soldBefore} before, ${c.soldAfter} after`, h('small', {}, `${plural(days(c), 'day')} each side`))),
          h('td', { class: 'quiet' }, c.placeBefore && c.placeNow ? `#${c.placeBefore} → #${c.placeNow}` : 'Not read yet'),
          h('td', {}, h('span', { class: ('pill ' + tone).trim() }, word)));
      }))) : h('p', { class: 'hint' }, 'A daily record of each offer is kept from now on. Change a price and its result shows up here after a few days.'));
}

function insightsPage() {
  const data = state.insights;
  if (!data) return empty('look', 'Reading your orders');
  return h('div', { class: 'scroll page-body' },
    brief(
      data.lostCount ? ['Late delivery cost you ', h('b', { class: 'fall' }, dollars(data.lostAmount)), ` on ${plural(data.lostCount, 'order')} in ${data.days} days. `] : [`No order was lost to late delivery in ${data.days} days. `],
      data.typical ? ['You usually deliver in ', h('b', {}, data.typical), data.promise ? ` and promise ${data.promise}; ${plural(data.over, 'order')} ran over. ` : '. '] : null,
      [h('b', {}, `${data.again} of ${data.buyers}`), ' buyers came back. '],
      [h('b', {}, `${data.good} good`), ` and ${data.bad} bad reviews, ${plural(data.unreviewed, 'sale')} without one.`]),
    h('div', { class: 'duo' }, moveList(data.moves), hourChart(data)),
    changeCard(data.changes));
}

// ---------- home ----------

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

const webPicture = src => src ? h('img', { class: 'thumb', src, alt: '', draggable: 'false' }) : h('span', { class: 'thumb none' });

// Two questions: what do I do now, and what changed. The first is a list of jobs, the second the shelf, with money
// under them. A job only points at the page that does the work, so nothing here is worked on in two places.
function homePage() {
  return h('div', { class: 'scroll page-body today' }, doNow(openOrders()), shelf(), till());
}

// The offers as they stand on the site: each picture in the bay of the page buyers find it on, in its real order.
const BAYS = [[1, 'Page 1'], [2, 'Page 2'], [5, 'Pages 3 to 5'], [Infinity, 'Page 6 and on']];
const BAY_ROOM = 9;
const sitePageOf = o => Math.floor((o.site - 1) / pageOf(o)) + 1;

function shelf() {
  const placed = state.offers.filter(o => isLive(o) && o.site !== null).sort((a, b) => a.site - b.site);
  const moved = placed.filter(o => o.move).sort((a, b) => (a.move < 0 ? 0 : 1) - (b.move < 0 ? 0 : 1) || Math.abs(b.move) - Math.abs(a.move));
  const down = moved.filter(o => o.move < 0).length, up = moved.length - down;
  const said = !placed.length ? '' : !moved.length ? 'Nothing moved since the last check.'
    : [down ? `${down} slipped` : '', up ? `${up} climbed` : ''].filter(Boolean).join(', ') + ' since the last check.';
  const words = o => `${o.title}, place ${o.site}${o.move ? `, ${o.move < 0 ? 'slipped' : 'climbed'} ${Math.abs(o.move)}` : ''}`;
  let from = 0;
  return h('section', { class: 'sheet shelf' }, sheetHead('Your shelf', said ? h('span', {}, said) : null),
    placed.length ? h('div', { class: 'bays' }, BAYS.map(([last, name]) => {
      const here = placed.filter(o => sitePageOf(o) > from && sitePageOf(o) <= last);
      from = last;
      const seen = here.length > BAY_ROOM ? here.slice(0, BAY_ROOM - 1) : here;
      return h('div', { class: 'bay', 'data-key': name },
        h('h3', {}, name, h('small', {}, here.length || 'empty')),
        h('div', { class: 'stand' }, seen.map(o => h('button', {
          type: 'button', class: 'standing' + (o.move < 0 ? ' down' : o.move > 0 ? ' up' : ''), 'data-key': o.id, 'data-do': 'openOffer', 'data-offer': o.id, 'aria-label': words(o), title: words(o),
        }, picture(o, 'thumb'), h('span', { 'data-flip': String(o.site) }, o.move ? triangle(o.move > 0) : null, o.site))),
        here.length > seen.length ? h('button', { type: 'button', class: 'standing more', 'data-key': 'more', 'data-do': 'tab', 'data-value': 'offers' }, `+${here.length - seen.length}`) : null));
    })) : state.offline ? empty('sleep', 'The shelf is empty while you are offline', 'Go online on Eldorado and your offers stand here at their real places.')
      : state.checked ? empty('sleep', 'No live offers on the shelf', 'Put an offer on sale and it stands here at its real place.') : empty('look', 'Finding your offers on the site'),
    moved.length ? h('div', { class: 'moved' }, moved.slice(0, 4).map(o => h('button', { type: 'button', class: 'plain', 'data-key': 'mv' + o.id, 'data-do': 'openOffer', 'data-offer': o.id },
      h('b', { title: o.title }, nameOf(o.title)), h('span', { class: o.move < 0 ? 'over' : 'rise' }, triangle(o.move > 0), `${o.move < 0 ? 'down' : 'up'} ${Math.abs(o.move)}, now #${o.site}`)))) : null);
}

// Money in one strip: today against yesterday, what you owe, and two weeks of days.
function till() {
  const now = Date.now();
  const sold = state.orders.filter(o => o.sale);
  const today = sold.filter(o => sameDay(o.placed, now)), yesterday = sold.filter(o => sameDay(o.placed, now - 864e5));
  const sum = list => list.reduce((a, o) => a + (o.amount || 0), 0);
  const live = state.offers.filter(isLive);
  const owed = ledger() ? (ledger().summary || []).reduce((a, s) => a + Math.max(0, s.balance), 0) : null;
  const change = yesterday.length ? Math.round((sum(today) - sum(yesterday)) / Math.max(sum(yesterday), 0.01) * 100) : null;
  const small = text => h('small', {}, text);
  const daily = state.sales.ready && state.sales.daily && state.sales.daily.length ? state.sales.daily.slice(-14) : null;
  return h('section', { class: 'sheet till' },
    h('div', { class: 'figs' },
      fig('Sold today', dollars(sum(today)), change === null ? small(`${plural(today.length, 'order')}, none yesterday`)
        : h('small', { class: change >= 0 ? 'rise' : 'fall' }, triangle(change >= 0), `${Math.abs(change)}% vs yesterday, ${plural(today.length, 'order')}`), 'main'),
      fig('On page 1', `${live.filter(onPageOne).length} of ${live.length}`, small('live offers')),
      owed === null ? fig('Live offers', live.length, small(`${state.offers.filter(isClosed).length} closed, ${state.offers.filter(o => o.stateText === 'Paused').length} paused`))
        : fig('You owe', dollars(owed), h('button', { type: 'button', class: 'link', 'data-do': 'tab', 'data-value': 'finance' }, 'Open Finance'))),
    h('div', { class: 'chart' }, daily ? [sheetHead('Last 14 days', tipLine(bestDay(daily))), dayPlot(daily)] : h('p', { class: 'hint' }, 'Reading your sales.')));
}

// Everything that costs money if it waits, most urgent first. The first job has the one yellow button.
const JOBS_SHOWN = 7;
function doNow(open) {
  const jobs = [];
  const add = (key, tone, pic, title, text, attrs, button) => jobs.push({ key, tone, pic, title, text, attrs, button });
  for (const o of open) {
    // A dispute is settled on the site first, so nothing here says to hand the goods over.
    const dispute = o.state === 'Disputed';
    add('o' + o.id, 'wait', orderPicture(o), dispute ? `Dispute on ${nameOf(o.title)}` : nameOf(o.title), [`${o.quantity} for ${o.total}, ${o.buyer}`, o.deadline && !dispute ? h('b', { class: dueClass(o), 'data-due': o.id }, clock(o)) : null], { 'data-do': 'openOrderHere', 'data-order': o.id }, dispute ? 'Open' : 'Deliver');
  }
  for (const o of handoverOrders().filter(x => handoverLate(x.handover))) add('h' + o.id, 'wait', orderPicture(o), `Hand over ${nameOf(o.title)}`, takenBy(o) ? `Taken by ${takenBy(o)}, for ${o.buyer}` : `To ${o.buyer}, then press Done`, { 'data-do': 'handoverView' }, 'Open');
  for (const o of state.offers.filter(x => x.unsaved)) add('u' + o.id, 'wrong', picture(o, 'thumb'), `${nameOf(o.title)}: not on Eldorado`, o.unsaved, { 'data-do': 'openOffer', 'data-offer': o.id }, 'Open');
  const none = state.offers.filter(o => isLive(o) && Number(o.stockDraft) === 0).sort((a, b) => b.sold - a.sold);
  for (const o of none) add('e' + o.id, '', picture(o, 'thumb'), `${nameOf(o.title)} is out of stock`, o.sold ? `${plural(o.sold, 'sale')} in 30 days` : 'No sales in 30 days', { 'data-do': 'openOffer', 'data-offer': o.id }, 'Restock');
  // Days left at the 30-day pace. Currency stock counts another unit than its orders, so it stays out.
  const low = state.offers.filter(o => isLive(o) && o.kind !== 'Currency' && o.sold >= 2 && Number(o.stockDraft) > 0)
    .map(o => ({ o, days: Number(o.stockDraft) / (o.sold / 30) })).filter(x => x.days < 5).sort((a, b) => a.days - b.days);
  for (const { o, days } of low) add('l' + o.id, '', picture(o, 'thumb'), `${nameOf(o.title)}: ${o.stockDraft} left`, `Lasts about ${Math.max(1, Math.round(days))} ${Math.round(days) <= 1 ? 'day' : 'days'} at this pace`, { 'data-do': 'openOffer', 'data-offer': o.id }, 'Restock');
  const d = stockOn() ? stockData() : null;
  if (d) {
    // The whole list has a view of its own; here it is one job with the best sellers' names.
    for (let i = jobs.length - 1; i >= 0; i--) if (/^[el]/.test(jobs[i].key)) jobs.splice(i, 1);
    const out = stockLow(d, stockJoined(d)).filter(x => x.short);
    if (out.length) add('low', '', picture(out[0].o, 'thumb'), `${plural(out.length, 'best seller')} running low`, out.slice(0, 3).map(x => nameOf(x.o.title)).join(', '), { 'data-do': 'stockShown', 'data-value': 'low' }, 'Restock');
  }
  const asked = reqData() ? reqData().requests.filter(r => reqToAnswer(r) && (r.quote || {}).price != null) : [];
  if (asked.length) add('req', '', h('span', { class: 'thumb badge' }, ico('message')), `${plural(asked.length, 'request')} you can price`, `From ${[...new Set(asked.map(r => r.buyer))].slice(0, 3).join(', ')}`, { 'data-do': 'tab', 'data-value': 'requests' }, 'Answer');
  const ideas = stockData() ? oppCount() : null;
  const loose = ledger() ? finOpenOrders() : [];
  if (loose.length) add('fin', '', h('span', { class: 'thumb badge' }, ico('money')), `${plural(loose.length, 'order')} to assign`, 'Say whose stock was sold', { 'data-do': 'tab', 'data-value': 'finance' }, 'Assign');
  if (d && stockOverCount()) add('fix', '', h('span', { class: 'thumb badge' }, ico('orders')), `${plural(stockOverCount(), 'stock count')} to fix`, 'Listed more than you hold, or not matched to an item', { 'data-do': 'stockShown', 'data-value': 'fix' }, 'Fix');
  if (ideas) add('idea', '', h('span', { class: 'thumb badge' }, ico('bolt')), `${plural(ideas, 'item')} you hold could be selling`, 'Other shops sell them and you don’t list them', { 'data-do': 'tab', 'data-value': 'rivals' }, 'Look');
  const first = !!(jobs[0] && jobs[0].tone);
  return h('section', { class: 'sheet jobs now' }, sheetHead('Do now', jobs.length ? h('span', { class: 'count' }, jobs.length) : null),
    jobs.length ? jobs.slice(0, JOBS_SHOWN).map((j, i) => h('div', { class: ('job ' + j.tone).trim(), 'data-key': j.key }, j.pic,
      h('div', { class: 'named' }, h('b', {}, j.title), h('small', {}, j.text)),
      h('button', Object.assign({ type: 'button', class: i === 0 && first ? 'solid' : 'line small', 'aria-label': `${j.button}: ${j.title}` }, j.attrs), j.button))) : empty('happy', 'All done', 'Orders to deliver, empty offers and changes that failed show up here.'),
    jobs.length > JOBS_SHOWN ? h('p', { class: 'hint' }, `And ${jobs.length - JOBS_SHOWN} more, on Orders and Offers.`) : null);
}

// ---------- customers ----------

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const shortDay = stamp => new Date(stamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// Seven rows of 24 cells. Stronger means more orders in that hour, so quiet nights and busy evenings show at a glance.
function heatmap(grid) {
  const peak = Math.max(1, ...grid.flat());
  return h('section', { class: 'sheet heat' }, sheetHead('When orders come in', tipLine('Your local time')),
    h('div', { class: 'heat-grid', role: 'img', 'aria-label': 'Orders by weekday and hour' },
      h('span', {}), [0, 3, 6, 9, 12, 15, 18, 21].map(hour => h('span', { class: 'heat-hour' }, String(hour).padStart(2, '0'))),
      grid.map((row, d) => [
        h('span', { class: 'heat-day' }, DAYS[d]),
        h('div', { class: 'heat-row' }, row.map((count, hour) => h('i', {
          'data-level': count ? Math.ceil(count / peak * 4) : 0,
          'data-tip': `${DAYS[d]} ${String(hour).padStart(2, '0')}:00, ${plural(count, 'order')}`,
        }))),
      ])));
}

// "5 h", "3.5 days", "2 weeks" (Customers.cs Span) as days; '' means they bought once, which goes last.
const spanDays = text => { const n = num(text); return n === null ? null : /h$/.test(text) ? n / 24 : /week/.test(text) ? n * 7 : n; };
const BUYER_COLS = {
  buyer: [b => b.name, 'text'],
  orders: [b => b.orders],
  spent: [b => b.spent],
  every: [b => b.every ? spanDays(b.every) : null],
  last: [b => +new Date(b.last)],
  buys: [b => b.items.join(', '), 'text'],
};

function buyerTable(title, note, list, blank) {
  const table = 'buyers:' + title;
  return h('section', { class: 'sheet items buyers' }, sheetHead(title, note ? h('span', {}, note) : null),
    list.length ? h('table', {},
      h('colgroup', {}, ['buyer', 'orders', 'spent', 'every', 'last', 'buys'].map(c => h('col', { class: 'b-' + c }))),
      h('thead', {}, h('tr', {}, sortHead(table, BUYER_COLS, 'buyer', 'Buyer'),
        [['orders', 'Orders'], ['spent', 'Spent'], ['every', 'Buys every'], ['last', 'Last']].map(([col, t]) => sortHead(table, BUYER_COLS, col, t, { class: 'n' })),
        sortHead(table, BUYER_COLS, 'buys', 'Buys'))),
      h('tbody', {}, sortRows(table, list, BUYER_COLS).map(b => h('tr', { 'data-key': title + b.name },
        h('td', {}, h('b', {}, b.name), buyerNote(b.name) ? h('small', {}, buyerNote(b.name)) : null, b.problems.length ? h('div', { class: 'tags' }, b.problems.map(p => h('span', { class: 'pill note' }, p))) : null),
        h('td', { class: 'n' }, b.orders), h('td', { class: 'n' }, dollars(b.spent)),
        h('td', { class: 'n quiet' }, b.every || 'Once'), h('td', { class: 'n quiet' }, shortDay(b.last)),
        h('td', { class: 'buys quiet', title: b.items.join(', ') }, [...new Set(b.items.map(nameOf))].join(', ')))))) : h('p', { class: 'hint' }, blank));
}

function customersPage() {
  const c = state.customers;
  if (!c) return empty('look', 'Reading your orders');
  return h('div', { class: 'scroll page-body customers' },
    brief(
      [h('b', {}, plural(c.buyers, 'buyer')), ` in ${c.days} days, ${c.newThisWeek} new this week. `],
      c.repeat ? [h('b', {}, `${c.repeat} came back`), `${c.gap ? `, about every ${c.gap}` : ''}, and brought ${c.repeatShare}% of what you sold. `] : ['Nobody bought twice yet. '],
      ['An average order is ', h('b', {}, dollars(c.average)), '.']),
    buyerTable('Best buyers', 'by what they spent', c.top, 'No buyers yet.'),
    h('div', { class: 'duo' }, heatmap(c.grid),
      h('section', { class: 'sheet together' }, sheetHead('Bought together', h('span', {}, 'by the same buyer')),
        c.pairs.length ? c.pairs.map(p => h('div', { class: 'both', 'data-key': p.a + p.b },
          h('b', { title: p.a }, nameOf(p.a)), plus(), h('b', { title: p.b }, nameOf(p.b)), h('small', {}, plural(p.buyers, 'buyer'))))
          : h('p', { class: 'hint' }, 'None yet.'))),
    buyerTable('Worth watching', 'disputes, bad reviews or repeated cancels', c.trouble, 'Nobody. Every buyer has been fine.'));
}

// ---------- finance ----------

let financeShown = 'open';     // open: still has unassigned units
let financeSettled = false;    // false until there was something to assign or a view was picked: then an empty To assign opens All
let financePick = null;        // { kind: 'order' | 'person' | 'new', id }
let financeSplit = null;       // the order whose split is open beside To assign
const financeMarks = new Set();   // orders ticked on To assign, to give together
const shareAdded = {};         // orderId -> people put on its split by hand
let financeWho = '';           // the person Per person showed last
let financeFix = null;         // with a person picked: the order of theirs opened under its row to change
const assignDraft = {};        // orderId -> { personId: units }
const finDraft = { name: '', note: '', amount: '', date: '', payNote: '', from: '', until: '', editName: null, editNote: null, editSeen: 0 };

const ledger = () => (state.finance && state.finance.ledger) || null;
const people = (all) => (ledger() ? ledger().people : []).filter(p => all || !p.archived);
const personName = id => (people(true).find(p => p.id === id) || {}).name || 'Removed';
const ledgerOrder = id => (ledger() && ledger().orders[id]) || null;
const assignedUnits = o => { const l = ledgerOrder(o.id); return l ? roundUnits(l.shares.reduce((a, s) => a + s.units, 0)) : 0; };
// Shares may be a part of a unit (half of a one-unit custom order), kept to six places like the ledger.
const UNIT_EPS = 1e-6;
const roundUnits = n => Math.round((Number(n) || 0) * 1e6) / 1e6;
const leftOf = o => roundUnits(o.quantity - assignedUnits(o));
const fmtUnits = n => String(Math.round((Number(n) || 0) * 1e4) / 1e4);
// Big unit counts read better grouped: 210,074.3 rather than 210074.3.
const fmtCount = n => (Math.round((Number(n) || 0) * 1e4) / 1e4).toLocaleString('en-US', { maximumFractionDigits: 4 });

// An order given away with one click leaves "To assign" at once, before the server answers, so the next one
// can be done straight away. It comes back if the save fails: the mark goes when the app's write queue is idle.
const assignPending = {};      // orderId -> when it was sent
function settlePending() {
  for (const [id, at] of Object.entries(assignPending)) if (!state.finance.busy && Date.now() - at > 1500) delete assignPending[id];
}
const finOpenOrders = () => sales90().filter(o => leftOf(o) > UNIT_EPS && !assignPending[o.id]);

// The last thing given away, for the Undo toast.
let financeUndo = null;        // { text, items: [{ order, shares }], until }

// Whose an item usually is: the people who got the last orders of the same item, newest counting most,
// then whoever got orders in the last 30 days. The ranking is worked out once per ledger.
let rankMemo = { book: null, byTitle: null, recent: null };
const titleKey = t => String(t || '').trim().toLowerCase();
function rankBook() {
  const book = ledger();
  if (rankMemo.book === book) return rankMemo;
  const byTitle = {}, recent = {};
  const since = Date.now() - 30 * 864e5;
  for (const [id, x] of Object.entries(book ? book.orders : {})) {
    if (!x.shares || !x.shares.length) continue;
    (byTitle[titleKey(x.title)] = byTitle[titleKey(x.title)] || []).push({ id, placed: Date.parse(x.placed) || 0, shares: x.shares });
    if ((Date.parse(x.placed) || 0) >= since) for (const s of x.shares) recent[s.person] = (recent[s.person] || 0) + 1;
  }
  for (const list of Object.values(byTitle)) list.sort((a, b) => b.placed - a.placed);
  rankMemo = { book, byTitle, recent };
  return rankMemo;
}
function rankedPeople(o) {
  const list = people(false);
  const { byTitle, recent } = rankBook();
  const same = (byTitle[titleKey(o.title)] || []).filter(x => x.id !== o.id).slice(0, 8);
  const score = {};
  same.forEach((x, i) => {
    const total = x.shares.reduce((a, s) => a + s.units, 0) || 1;
    for (const s of x.shares) score[s.person] = (score[s.person] || 0) + 100 * s.units / total / (1 + i / 4);
  });
  const hands = o.offer ? [...new Set(deliverers(o.offer).map(m => m.person).filter(Boolean))] : [];
  for (const id of hands) score[id] = (score[id] || 0) + 1000;   // the item's own members come before its history
  const ranked = list.map((p, i) => ({ p, i, s: (score[p.id] || 0) + (recent[p.id] || 0) / 1000 }))
    .sort((a, b) => b.s - a.s || a.i - b.i).map(r => r.p);
  let usual = null;
  if (hands.length === 1 && ranked.length && ranked[0].id === hands[0]) usual = { id: hands[0], why: 'They deliver this item.' };
  else if (same.length >= 2 && ranked.length && score[ranked[0].id]) {
    const got = same.filter(x => x.shares.some(s => s.person === ranked[0].id)).length;
    if (got / same.length >= 0.6) usual = { id: ranked[0].id, why: `They got ${got} of the last ${same.length} orders of this item.` };
  }
  return { ranked, usual };
}
// On To assign people stand in one order with a number each, and keep it: a key or a click always means the same
// person, and nobody moves under the pointer when a give changes what they are owed. Whoever sold most comes first
// the first time; new people join at the end.
let peopleOrder = null;
function fixedPeople() {
  const list = people(false);
  if (!peopleOrder) peopleOrder = [].concat(stored('peopleOrder') || []);
  const fresh = list.filter(p => !peopleOrder.includes(p.id)).sort((a, b) => (balanceOf(b.id).orders || 0) - (balanceOf(a.id).orders || 0)).map(p => p.id);
  if (fresh.length) {
    peopleOrder = peopleOrder.concat(fresh);
    store('peopleOrder', peopleOrder);
  }
  return peopleOrder.map(id => list.find(p => p.id === id)).filter(Boolean);
}
// What a click on a person gives: the ticked orders, else the picked one.
function giveTargets() {
  if (financeShown !== 'open' || !financePick || financePick.kind !== 'order') return [];
  const open = finOpenOrders();
  for (const id of financeMarks) if (!open.some(o => o.id === id)) financeMarks.delete(id);
  return open.filter(o => financeMarks.size ? financeMarks.has(o.id) : o.id === financePick.id);
}
const fmtPercent = n => String(Math.round((Number(n) || 0) * 100) / 100);
// What the buyer filled in on a request order, label by label, as the order page on Eldorado shows it.
const askedFacts = o => (o && o.asked ? o.asked : []).filter(r => r && r[1]);
const balanceOf = id => (ledger() ? ledger().summary : []).find(s => s.person === id) || { earned: 0, paid: 0, balance: 0, units: 0, orders: 0 };
const sales90 = () => state.orders.filter(o => o.sale && o.placed >= Date.now() - 90 * 864e5);

function financeOrders() {
  const list = sales90();
  if (financeShown === 'open') return sortRows('finance', finOpenOrders(), financeCols());
  if (['people', 'fees', 'team'].includes(financeShown)) return [];
  return sortRows('finance', list, financeCols());
}
// The last column is Give to on To assign (sorts by units still to give) and Whose on All (by names).
const financeCols = () => ({
  placed: [o => o.placed],
  order: [o => o.title, 'text'],
  buyer: [o => o.buyer, 'text'],
  qty: [o => o.quantity],
  each: [o => { const each = eachFor(o); return each != null ? each : (Number(o.amount) || 0) / Math.max(1, o.quantity); }],
  total: [o => feesOn() ? priced(o).base : o.amount],
  whose: financeShown === 'open' ? [o => leftOf(o)]
    : [o => ((ledgerOrder(o.id) || {}).shares || []).map(s => personName(s.person)).join(', '), 'text'],
});

// Orders carry their offer id; older ones fall back to the title, so the finance rows can show the item's picture.
const offerFor = o => state.offers.find(x => x.id === o.offer) || state.offers.find(x => x.title === o.title) || null;
const orderPicture = o => { const offer = offerFor(o); return offer ? picture(offer, 'thumb') : h('span', { class: 'thumb none' }); };
// A ledger order that has left the 90-day order list still opens, from what the ledger kept of it.
function orderById(id) {
  const o = state.orders.find(x => x.id === id);
  if (o) return o;
  const l = ledgerOrder(id);
  return l ? { id, title: l.title, quantity: l.quantity, placed: Date.parse(l.placed), buyer: l.buyer || '', total: dollars(l.total), amount: l.total, offer: l.offer || '', request: !!l.request, category: l.category } : null;
}
const fixOrderId = () => financePick && financePick.kind === 'person' ? financeFix : financePick && financePick.kind === 'order' ? financePick.id : null;
const fixOrder = () => { const id = fixOrderId(); return id ? orderById(id) : null; };
const unitsOf = (o, person) => ((ledgerOrder(o.id) || {}).shares || []).filter(s => s.person === person).reduce((a, s) => a + s.units, 0);

// The ledger's "changed" stamp each draft started from; the server refuses a save if another PC saved since.
const draftSeen = {};
const changedOf = record => (record && record.changed) || 0;

function sameAsLedger(id, draft) {
  const held = {};
  for (const s of (ledgerOrder(id) || { shares: [] }).shares) held[s.person] = roundUnits((held[s.person] || 0) + s.units);
  const typed = {};
  for (const [person, n] of Object.entries(draft)) if (Number(n) > 0) typed[person] = roundUnits(n);
  const keys = new Set([...Object.keys(held), ...Object.keys(typed)]);
  return [...keys].every(k => Math.abs((held[k] || 0) - (typed[k] || 0)) < UNIT_EPS);
}

function draftFor(o) {
  if (!assignDraft[o.id]) {
    const l = ledgerOrder(o.id);
    assignDraft[o.id] = {};
    draftSeen[o.id] = changedOf(l);
    if (l) for (const s of l.shares) assignDraft[o.id][s.person] = s.units;
  }
  return assignDraft[o.id];
}

const avatar = (name, cls) => h('span', { class: cls ? 'avatar ' + cls : 'avatar', 'aria-hidden': 'true' }, (name || '?').slice(0, 1).toUpperCase());
function personCard(p, at, giving) {
  const b = balanceOf(p.id);
  const on = financePick && financePick.kind === 'person' && financePick.id === p.id;
  const body = [avatar(giving && at < 9 ? String(at + 1) : p.name),
    h('span', { class: 'named' }, h('b', { class: 'clip' }, p.name), h('small', {}, `Sold ${dollars(feesOn() ? soldBy(p.id) : b.earned)}`)),
    b.balance > 0.004 ? h('span', { class: 'owed' }, h('span', { class: 'sr' }, 'You owe '), h('b', {}, dollars(b.balance)))
      : b.balance < -0.004 ? h('span', { class: 'owed ahead' }, h('b', {}, dollars(-b.balance)), h('small', {}, 'Paid ahead'))
        : h('span', { class: 'owed clear' }, h('small', {}, 'Settled'))];
  if (!giving) return h('button', { type: 'button', class: on ? 'person on' : 'person', 'data-do': 'pickPerson', 'data-value': p.id, 'data-key': 'p' + p.id, 'aria-pressed': String(!!on) }, body);
  return h('div', { class: 'giving', 'data-key': 'g' + p.id },
    h('button', { type: 'button', class: 'person', 'data-do': 'giveTo', 'data-person': p.id, title: `Give ${giving} to ${p.name} and save`, 'aria-label': `Give ${giving} to ${p.name}` }, body),
    h('button', { type: 'button', class: 'x', 'data-do': 'pickPerson', 'data-value': p.id, 'aria-label': `Open ${p.name}`, title: `${p.name}: orders and payments` }, ico('right')));
}

function sharesCell(o) {
  const l = ledgerOrder(o.id);
  if (!l || !l.shares.length) return h('span', { class: 'pill note' }, 'Not assigned');
  const left = leftOf(o);
  return h('div', { class: 'tags' }, l.shares.map(s => h('span', { class: 'pill' }, `${personName(s.person)} ${fmtUnits(s.units)}`)),
    left > UNIT_EPS ? h('span', { class: 'pill note' }, `${fmtUnits(left)} left`) : null);
}

// The three likeliest people for the item are one click away on the row, and More lists everyone with the numbers
// they have on the left. Each gives every unit still unassigned and saves. Split opens the panel for anything finer.
function assignCell(o) {
  const left = leftOf(o), { ranked, usual } = rankedPeople(o), key = 'give:' + o.id, open = menu === key;
  const what = `${left === o.quantity ? 'all' : 'the other'} ${plural(Number(fmtUnits(left)), 'unit')}`;
  const give = (p, attrs, ...body) => h('button', Object.assign({ type: 'button', 'data-do': 'quickAssign', 'data-order': o.id, 'data-person': p.id, 'data-key': 'give' + p.id,
    title: `Give ${what} to ${p.name} and save` + (usual && usual.id === p.id ? '. ' + usual.why : '') }, attrs), body);
  return h('div', { class: 'give' },
    ranked.slice(0, 3).map(p => give(p, { class: usual && usual.id === p.id ? 'chip usual' : 'chip' }, h('span', { class: 'clip' }, p.name))),
    ranked.length > 1 ? h('div', { class: 'menu-wrap', 'data-menu': key, 'data-key': 'more' },
      h('button', { type: 'button', class: 'chip more', 'data-do': 'menu', 'data-value': key, 'aria-haspopup': 'menu', 'aria-expanded': String(open), 'aria-label': `Everyone for ${nameOf(o.title)}`, title: 'Pick from everyone' }, h('span', {}, 'More'), ico('down')),
      open ? h('div', { class: 'pop menu give-menu', role: 'menu', popover: 'manual', 'aria-label': `Give ${nameOf(o.title)} to` },
        fixedPeople().map((p, i) => give(p, { class: 'menu-item', role: 'menuitem' }, avatar(i < 9 ? String(i + 1) : p.name), h('span', { class: 'clip' }, p.name)))) : null) : null,
    h('button', { type: 'button', class: 'chip quiet', 'data-do': 'splitOrder', 'data-order': o.id, 'data-key': 'split', 'aria-pressed': String(financeSplit === o.id) }, 'Split'));
}

// The list of everyone lies over the table instead of inside it, where the table's edge would cut it off. It opens
// below its button, or above when there is more room there.
function placeGiveMenu() {
  const pop = document.querySelector('.give-menu');
  if (!pop) return;
  if (!pop.matches(':popover-open')) pop.showPopover();
  const r = pop.parentNode.querySelector('[data-do=menu]').getBoundingClientRect();
  const below = innerHeight - r.bottom - 14, above = r.top - 14, up = below < pop.scrollHeight && above > below;
  pop.style.maxHeight = Math.max(80, up ? above : below) + 'px';
  pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
  pop.style.top = (up ? r.top - 6 - pop.offsetHeight : r.bottom + 6) + 'px';
}
addEventListener('resize', () => { fitFixRows(); fitTeam(); placeGiveMenu(); });
// Scrolling the table takes the button away from under the list, so the list closes.
document.addEventListener('scroll', event => {
  const pop = document.querySelector('.give-menu');
  if (!pop || pop.contains(event.target) || !event.target.contains(pop)) return;
  menu = null;
  draw();
}, true);

// The panel beside Finance closes with its x, Esc, or a second click on the same row.
const sideClose = () => h('button', { type: 'button', class: 'x', 'data-do': 'closeSide', 'aria-label': 'Close', title: 'Close (Esc)' }, cross());

function closeSide() {
  if (tab === 'finance' && financeShown === 'team' && !financePick && (teamMembers || teamMarks.size)) {
    if (teamMembers) teamMembers = false;
    else teamMarks.clear();
    draw();
    return true;
  }
  if (tab !== 'finance' || !financePick) return false;
  if (financeShown === 'open' && financePick.kind === 'order') {
    if (!financeSplit && !financeMarks.size) return false;
    if (financeSplit) financeSplit = null;
    else financeMarks.clear();
  } else if (financePick.kind === 'person' && financeFix) financeFix = null;
  else if (financePick.kind === 'person' && financeShown === 'people') return false;   // that view always shows someone
  else financePick = null;
  draw();
  return true;
}

const DONE_NOTE = /^(Order assigned|Order unassigned|Saved)/;

function assignPanel(o) {
  return h('aside', { 'aria-label': 'Assign order' },
    h('div', { class: 'aside-body', 'data-key': 'a' + o.id },
      h('div', { class: 'aside-head' }, orderPicture(o), h('div', {}, h('h2', { title: o.title }, nameOf(o.title)), h('small', {}, `${o.buyer}, ${dayOf(o.placed)}`)), sideClose()),
      h('dl', { class: 'facts' },
        h('dt', {}, 'Units'), h('dd', {}, o.quantity),
        h('dt', {}, 'Order total'), h('dd', {}, o.total),
        priceFacts(o),
        askedFacts(o).map(([label, value]) => [h('dt', {}, label), h('dd', {}, value)])),
      shareEditor(o),
      eachBox(o)),
    // "Order assigned" is about the order before this one, and the toast says it already.
    h('div', { class: 'aside-foot' }, h('p', { class: 'note', role: 'status', hidden: !state.finance.note || DONE_NOTE.test(state.finance.note) }, state.finance.note), people(false).length ? shareFoot(o) : null));
}

// The way from the order total to what is shared: the price the fees were worked on, each fee, the rest.
function priceFacts(o) {
  const l = ledgerOrder(o.id);
  if (!feesOn()) return l ? [h('dt', {}, 'After Eldorado fee'), h('dd', {}, dollars(payOf(l)), ' ', h('small', { class: 'quiet' }, l.frozen ? 'settled' : l.netExact ? 'exact' : 'estimate until it clears'))] : null;
  const p = priced(o), out = skippedUnits(l), q = Math.max(1, o.quantity);
  if (Math.abs(p.base - (Number(o.amount) || 0)) <= 1e-6) return null;
  return [h('dt', {}, 'Counted at'), h('dd', {}, h('b', {}, dollars(p.base)), ' ', h('small', { class: 'quiet' }, out
    ? `${fmtUnits(q - out)} at ${eachText(l.base / q)}, ${fmtUnits(out)} at ${eachText(l.sale.base / q)}` : `${o.quantity} at ${eachText(p.base / q)}`))];
}

// A price per unit for this one order, like 1.10 for guns that sold at 1.20. Saved on Enter; blank uses the sale.
function eachBox(o) {
  if (!feesOn()) return null;
  const frozen = !!(ledgerOrder(o.id) || {}).frozen;
  const fromOffer = offerEachAt(o);
  return h('div', { class: 'each' }, h('label', { class: 'field' }, 'Price per unit for the fees',
    eachInput(o, { placeholder: fromOffer != null ? `${eachText(fromOffer)}, set on the offer` : `${soldEach(o)}, what the buyer paid` })),
  h('small', { class: 'hint' }, frozen ? 'This order is settled, so its numbers stay as paid.' : 'For this order only. Enter saves it, an empty box removes it.',
    !frozen && hasOwnPrice(o) ? ' Turn on Buyer’s price beside a name to leave them out of it.' : null));
}
const soldEach = o => eachText((Number(o.amount) || 0) / Math.max(1, o.quantity));
const eachInput = (o, attrs) => {
  const own = (ledger().orderEach || {})[o.id];
  return h('input', Object.assign({ 'data-each-order': o.id, 'data-key': 'each:' + o.id, value: own == null ? '' : String(own), disabled: !!(ledgerOrder(o.id) || {}).frozen,
    inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false' }, attrs));
};
// The same box on the row of To assign. Empty, it shows the price that counts now.
function eachCell(o) {
  const each = eachFor(o);
  return h('td', { class: 'n' }, eachInput(o, { class: 'cost', placeholder: each != null ? eachText(each) : soldEach(o), 'aria-label': `Price per unit for ${nameOf(o.title)}`,
    title: `${each != null ? 'Your price' : 'What the buyer paid'} for one. Type another and press Enter, for this order only.` }));
}

// Whose units an order's are: a row per person with − + and All, Rest, Half, then Save. The Units / %
// switch types the same share as units (0.5) or as a percent of the order (50); a one-unit order opens in %.
let shareMode = null;   // 'units' | 'percent'; null follows the order
const modeFor = o => shareMode || (o.quantity === 1 ? 'percent' : 'units');
const shareShown = (o, units) => {
  if (units === undefined || units === '' || !(Number(units) > 0)) return '';
  return modeFor(o) === 'percent' ? fmtPercent(Number(units) / o.quantity * 100) : String(units);
};

// The split lists who has a part of the order, or the likeliest person on a fresh one; the rest are added by name.
function sharePeople(o, draft) {
  if (!shareAdded[o.id]) {
    const held = Object.keys(draft).length > 0, first = rankedPeople(o).ranked[0];
    shareAdded[o.id] = new Set(held || !first ? [] : [first.id]);
  }
  return people(false).filter(p => p.id in draft || shareAdded[o.id].has(p.id));
}

function shareEditor(o, withAsked) {
  const draft = draftFor(o);
  const l = ledgerOrder(o.id);
  const everyone = people(false), list = sharePeople(o, draft), others = everyone.filter(p => !list.includes(p));
  const percent = modeFor(o) === 'percent';
  const asked = withAsked ? askedFacts(o) : [];
  const own = hasOwnPrice(o);
  // What their units come to, at your price or at the sale for someone left out of it.
  const comes = p => !l || !l.quantity ? null : !feesOn() ? payOf(l) : own && leftOut(o, p.id) ? (l.sale ? l.sale.base : l.total) : baseOf(l);
  const buyers = p => { const on = leftOut(o, p.id); return h('button', { type: 'button', class: on ? 'chip usual' : 'chip', 'data-do': 'orderSkip', 'data-order': o.id, 'data-person': p.id, 'aria-pressed': String(on), disabled: !!(l && l.frozen),
    title: on ? `${p.name} counts at what the buyer paid, ${soldEach(o)} each. Click to use your price.` : `Leave ${p.name} out of your price: count their units at what the buyer paid, ${soldEach(o)} each.` }, 'Buyer’s price'); };
  const small = (action, p, label, title) => h('button', { type: 'button', class: 'chip', 'data-do': action, 'data-value': p.id, title, 'aria-label': `${label}: ${title}` }, label);
  return everyone.length ? [
      asked.length ? h('dl', { class: 'facts asked' }, asked.map(([label, value]) => [h('dt', {}, label), h('dd', {}, value)])) : null,
      h('div', { class: 'row-head' },
        h('h3', {}, 'Whose units are these?'),
        h('div', { class: 'seg small', role: 'radiogroup', 'aria-label': 'Split by' },
          [['units', 'Units'], ['percent', '%']].map(([mode, label]) => h('button', {
            type: 'button', role: 'radio', 'data-do': 'shareMode', 'data-value': mode, 'aria-checked': String(modeFor(o) === mode),
          }, label)))),
      h('div', { class: 'shares' }, list.map(p => h('div', { class: 'share-row', 'data-key': 's' + p.id },
        h('div', { class: 'share-head' }, h('b', {}, p.name),
          own ? buyers(p) : null,
          comes(p) === null ? null : h('small', {}, dollars(comes(p) * (Number(draft[p.id]) || 0) / l.quantity))),
        h('div', { class: 'share-ctl' },
          h('div', { class: percent ? 'quick pct' : 'quick' },
            h('button', { type: 'button', tabindex: -1, 'data-do': 'shareStep', 'data-value': p.id, 'data-dir': -1, 'aria-label': p.name + ' fewer' }, minus()),
            h('input', { 'data-fin': 'units', 'data-person': p.id, 'data-key': 'u' + p.id + (percent ? '%' : ''), value: shareShown(o, draft[p.id]), placeholder: '0', inputmode: 'decimal', autocomplete: 'off', 'aria-label': p.name + (percent ? ' percent' : ' units') }),
            h('button', { type: 'button', tabindex: -1, 'data-do': 'shareStep', 'data-value': p.id, 'data-dir': 1, 'aria-label': p.name + ' more' }, plus())),
          small('giveAll', p, 'All', `all of the order to ${p.name}`),
          small('giveRest', p, 'Rest', `what nobody has yet, to ${p.name}`),
          small('giveHalf', p, 'Half', `half of the order, ${plural(o.quantity / 2, 'unit')}, to ${p.name}`)))),
        others.length ? h('select', { class: 'share-add', 'data-fin': 'shareAdd', 'data-order': o.id, 'data-key': 'add', 'aria-label': 'Add someone to this order' },
          h('option', { value: '' }, 'Add someone'), others.map(p => h('option', { value: p.id }, p.name))) : null),
    ] : h('p', { class: 'insight' }, 'Add a person first.');
}

// The total and Save stay in view at the foot of the panel, however many people there are.
function shareFoot(o) {
  const draft = draftFor(o), l = ledgerOrder(o.id), percent = modeFor(o) === 'percent';
  const total = roundUnits(Object.values(draft).reduce((a, n) => a + (Number(n) || 0), 0));
  const over = total > o.quantity + UNIT_EPS;
  return h('div', { class: 'share-foot' },
    h('p', { class: over ? 'note bad' : total >= o.quantity - UNIT_EPS ? 'note good' : 'note' }, over
      ? (percent ? `That's ${fmtPercent(total / o.quantity * 100)}%, more than the whole order.` : `That's ${fmtUnits(total)} units, the order has ${o.quantity}.`)
      : (percent ? `${fmtPercent(total / o.quantity * 100)}% of the order assigned` : `${fmtUnits(total)} of ${o.quantity} units assigned`)),
    h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'solid', 'data-do': 'saveShares', disabled: over || sameAsLedger(o.id, draft) }, 'Save'),
      l ? h('button', { type: 'button', class: 'line', 'data-do': 'clearShares' }, 'Unassign') : null));
}

// A person's work, newest first, in the wide part of the page. Clicking a row opens the split under it,
// so a unit given to the wrong person moves without leaving the list.
// One person's orders: rows are { id, o: ledger order, units: theirs }.
const personOrderCols = p => ({
  placed: [r => Date.parse(r.o.placed)],
  order: [r => r.o.title, 'text'],
  buyer: [r => (orderById(r.id) || {}).buyer, 'text'],
  units: [r => r.units],
  part: [r => (feesOn() ? baseOf(r.o, p.id) : payOf(r.o)) * r.units / Math.max(1, r.o.quantity)],
  with: [r => r.o.shares.filter(s => s.person !== p.id).map(s => personName(s.person)).join(', '), 'text'],
});

function personList(p) {
  const l = ledger(), word = personFind.trim();
  const rows = sortRows('personOrders', Object.entries(l.orders).map(([id, o]) => ({ id, o, units: roundUnits(o.shares.filter(s => s.person === p.id).reduce((a, s) => a + s.units, 0)) }))
    .filter(r => r.units > 0 && (!word || (r.o.title || '').toLowerCase().includes(word.toLowerCase()))).sort((a, b) => Date.parse(b.o.placed) - Date.parse(a.o.placed)), personOrderCols(p));
  const units = roundUnits(rows.reduce((a, r) => a + r.units, 0));
  const money = rows.reduce((a, r) => a + (feesOn() ? baseOf(r.o, p.id) : payOf(r.o)) * r.units / Math.max(1, r.o.quantity), 0);
  return h('section', { class: 'person-list', 'data-key': 'pl' + p.id },
    h('p', { class: 'list-line' }, h('b', {}, `${p.name}'s orders`), `${word ? ` with “${word}”:` : ''} ${plural(rows.length, 'order')}, ${plural(Number(fmtUnits(units)), 'unit')}, ${dollars(money)}${feesOn() ? ' before fees' : ' earned'}. Click one to change whose units it is.`),
    rows.length ? h('div', { class: 'scroll' }, h('table', { class: 'orders finance mine' },
      h('colgroup', {}, ['placed', 'item', 'buyer', 'qty', 'total', 'whose'].map(c => h('col', { class: 'f-' + c }))),
      h('thead', {}, h('tr', {}, [['placed', 'Placed'], ['order', 'Order'], ['buyer', 'Buyer'], ['units', 'Units'], ['part', feesOn() ? 'Their part' : 'Their share'], ['with', 'Shared with']]
        .map(([col, t]) => sortHead('personOrders', personOrderCols(p), col, t, col === 'units' || col === 'part' ? { class: 'n' } : null)))),
      h('tbody', {}, rows.flatMap(({ id, o, units: theirs }) => {
        const order = orderById(id);
        const open = financeFix === id;
        const others = o.shares.filter(s => s.person !== p.id);
        return [h('tr', { 'data-key': id, 'data-do': 'fixFinOrder', 'data-order': id, tabindex: 0, class: open ? 'on' : null, 'aria-expanded': String(open) },
          h('td', { class: 'quiet' }, dayOf(Date.parse(o.placed))),
          h('td', {}, h('div', { class: 'it' }, orderPicture(order), h('div', { class: 'named' }, titled(o.title), h('small', { class: 'when' }, [order.buyer, dayOf(Date.parse(o.placed))].filter(Boolean).join(', '))))),
          h('td', {}, h('div', { class: 'clip' }, order.buyer)),
          h('td', { class: 'n' }, theirs < o.quantity - UNIT_EPS ? `${fmtUnits(theirs)} of ${o.quantity}` : fmtUnits(theirs)),
          h('td', { class: 'n' }, dollars((feesOn() ? baseOf(o, p.id) : payOf(o)) * theirs / Math.max(1, o.quantity)), isEstimate(o) ? h('small', {}, 'estimate') : numbersOf(o, p.id) !== o ? h('small', {}, 'buyer’s price') : null),
          h('td', {}, others.length ? h('div', { class: 'tags' }, others.map(s => h('span', { class: 'pill' }, `${personName(s.person)} ${fmtUnits(s.units)}`))) : h('span', { class: 'quiet' }, 'Nobody'))),
        open ? h('tr', { class: 'fix-row', 'data-key': id + '-fix' }, h('td', { colspan: 6 },
          h('div', { class: 'fix-box' }, shareEditor(order, true), eachBox(order), h('p', { class: 'note', role: 'status', hidden: !state.finance.note }, state.finance.note), shareFoot(order)))) : null].filter(Boolean);
      })))) : word ? empty('look', `No order of ${p.name}'s matches “${word}”`, 'Try a shorter word.') : empty('look', 'Nothing assigned to them yet', 'Give them an order under To assign.'));
}

// A narrow table hides its date and buyer columns. The opened order's row must span only the columns still shown:
// spanning more adds empty ones, which squeeze every name in the table.
// The item keeps room for its name whatever the size of the team: members get narrower columns first, and past that the
// table scrolls sideways under the item column.
function fitTeam() {
  const table = document.querySelector('.team-table');
  if (!table) return;
  const members = table.querySelectorAll('col.t-member').length, tight = 250 + members * 84 > table.parentNode.clientWidth;
  table.classList.toggle('tight', tight);
  table.style.minWidth = (tight ? 230 + members * 66 : 250 + members * 84) + 'px';
}

function fitFixRows() {
  for (const cell of document.querySelectorAll('.fix-row > td')) {
    cell.colSpan = [...cell.closest('table').querySelectorAll('thead th')].filter(th => th.getClientRects().length).length || 1;
  }
}

// Settling goes by this PC's calendar days (yyyy-MM-dd), the same days the Excel export uses.
const localDay = stamp => {
  const d = new Date(stamp);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const nextDay = day => { const [y, m, d] = day.split('-').map(Number); return localDay(new Date(y, m - 1, d + 1)); };

// What a person earned on the picked days, and which earlier settlements already cover any of them. With no
// days typed, the range starts the day after their last settlement (or at their first order) and ends today.
function settleRange(p) {
  const l = ledger();
  const settled = l.payments.filter(x => x.person === p.id && x.from && x.until);
  const last = settled.reduce((a, x) => (!a || x.until > a.until ? x : a), null);
  const rows = Object.values(l.orders).map(o => {
    const units = roundUnits(o.shares.filter(s => s.person === p.id).reduce((a, s) => a + s.units, 0));
    const share = units / Math.max(1, o.quantity), n = numbersOf(o, p.id);
    // Unrounded, like the server's balance, so settling everything leaves exactly zero.
    return { day: localDay(Date.parse(o.placed)), placed: o.placed, title: o.title, quantity: o.quantity, units, part: payOf(o, p.id) * share, exact: !isEstimate(o),
      base: (n.base !== undefined ? n.base : o.total) * share, cuts: (n.cuts || []).map(c => [c.name, c.amount * share]) };
  }).filter(r => r.units > 0);
  const today = localDay(Date.now());
  const first = rows.reduce((a, r) => (r.day < a ? r.day : a), today);
  const from = finDraft.from || (last ? nextDay(last.until) : first);
  const until = finDraft.until || today;
  const inside = rows.filter(r => r.day >= from && r.day <= until);
  // Each fee over the picked days, their part of it: what Eldorado, the withdrawal and your management cut took.
  const fees = new Map(feeList().map(f => [f.name, 0]));
  for (const r of inside) for (const [name, amount] of r.cuts) fees.set(name, (fees.get(name) || 0) + amount);
  return {
    from, until, last, rows: inside,
    base: inside.reduce((a, r) => a + r.base, 0),
    fees: [...fees].filter(([, amount]) => amount > 0.00005),
    orders: inside.length,
    units: roundUnits(inside.reduce((a, r) => a + r.units, 0)),
    amount: Math.round(inside.reduce((a, r) => a + r.part, 0) * 100) / 100,
    estimates: inside.filter(r => !r.exact).length,
    overlap: settled.filter(x => x.from <= until && x.until >= from).sort((a, b) => (a.from > b.from ? 1 : -1)),
  };
}

function settleSection(p) {
  const r = settleRange(p);
  const backwards = r.from > r.until;
  // Settled through today and no days typed: the next range starts tomorrow, which isn't a mistake.
  const caughtUp = backwards && !finDraft.from && !finDraft.until;
  const facts = caughtUp ? 'Nothing new since the last settlement.' : backwards ? 'From is after To.'
    : r.orders ? `${plural(r.orders, 'order')}, ${plural(Number(fmtUnits(r.units)), 'unit')}: ${dollars(r.amount)}${r.estimates ? `. ${plural(r.estimates, 'order')} still estimated until Eldorado clears ${r.estimates === 1 ? 'it' : 'them'}` : ''}.`
      : 'No orders of theirs on these days.';
  const warnText = r.overlap.length
    ? `Already settled: ${r.overlap.map(x => `${x.from} to ${x.until} (${dollars(x.amount)}, paid ${x.date})`).join('; ')}.`
    : r.last ? `Last settled up to ${r.last.until}.` : '';
  return h('section', { class: 'settle' },
    h('h3', {}, 'Settle by dates'),
    h('div', { class: 'two' },
      h('label', { class: 'field' }, 'From', h('input', { 'data-fin': 'from', type: 'date', value: r.from, 'aria-label': 'Orders from' })),
      h('label', { class: 'field' }, 'To', h('input', { 'data-fin': 'until', type: 'date', value: r.until, 'aria-label': 'Orders to' }))),
    h('p', { class: backwards && !caughtUp ? 'note bad' : 'note' }, facts),
    !backwards && r.orders && r.fees.length ? h('table', { class: 'mini sums' }, h('tbody', {},
      h('tr', {}, h('td', {}, 'Sales'), h('td', { class: 'n' }, dollars(r.base))),
      r.fees.map(([name, amount]) => h('tr', {}, h('td', {}, name), h('td', { class: 'n' }, '-' + dollars(amount)))),
      h('tr', { class: 'total' }, h('td', {}, `${p.name}'s share`), h('td', { class: 'n' }, dollars(r.amount))))) : null,
    warnText ? h('p', { class: r.overlap.length ? 'note bad' : 'note quiet' }, warnText) : null,
    h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'solid', 'data-do': 'settle', disabled: backwards || r.amount <= 0 || state.finance.busy }, `Settle ${dollars(r.amount)}`),
      h('button', { type: 'button', class: 'line', 'data-do': 'personImage', disabled: backwards || !r.orders,
        title: 'Copies a picture of these orders, with what they earned and their share after fees, and saves it in Downloads' }, 'Copy as image'),
      h('button', { type: 'button', class: 'line', 'data-do': 'exportPerson' }, 'Excel')));
}

// A picture of a person's orders on the settle days, to send them: each order, then what they earned and
// their share after fees. White and opaque, so it reads the same in any chat app.
function personImage(p, r) {
  const font = getComputedStyle(document.body).fontFamily || 'Segoe UI, sans-serif';
  const W = 760, pad = 32, rowH = 34, headH = 96, tableHead = 34, footH = 120;
  const rows = r.rows.slice().sort((a, b) => Date.parse(a.placed) - Date.parse(b.placed));
  const H = headH + tableHead + rows.length * rowH + footH;
  const scale = H * 2 > 30000 ? 1 : 2;   // browsers refuse very tall canvases
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  const ink = '#111827', muted = '#6b7280', line = '#e5e7eb', stripe = '#f6f7fb', accent = '#4338ca';
  const text = (s, x, y, { size = 14, weight = 400, color = ink, align = 'left', max = 0 } = {}) => {
    g.font = `${weight} ${size}px ${font}`;
    g.fillStyle = color;
    g.textAlign = align;
    let t = String(s);
    if (max && g.measureText(t).width > max) {
      while (t.length > 1 && g.measureText(t + '…').width > max) t = t.slice(0, -1);
      t += '…';
    }
    g.fillText(t, x, y);
  };
  const longDay = day => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);

  text(p.name, pad, 46, { size: 24, weight: 700 });
  text(`${r.overlap.length ? 'Orders' : 'Not settled yet'}, ${longDay(r.from)} to ${longDay(r.until)}`, pad, 72, { color: muted });
  text(`${plural(r.orders, 'order')}, ${plural(Number(fmtUnits(r.units)), 'unit')}`, W - pad, 72, { color: muted, align: 'right' });

  const cols = { date: pad, item: pad + 120, units: W - pad - 140, money: W - pad };
  let y = headH;
  g.fillStyle = line;
  g.fillRect(pad, y + tableHead - 1, W - pad * 2, 1);
  text('Date', cols.date, y + 22, { size: 12, weight: 600, color: muted });
  text('Order', cols.item, y + 22, { size: 12, weight: 600, color: muted });
  text('Units', cols.units, y + 22, { size: 12, weight: 600, color: muted, align: 'right' });
  text('Amount', cols.money, y + 22, { size: 12, weight: 600, color: muted, align: 'right' });
  y += tableHead;
  rows.forEach((row, i) => {
    if (i % 2) { g.fillStyle = stripe; g.fillRect(pad - 8, y, W - pad * 2 + 16, rowH); }
    text(dayOf(Date.parse(row.placed)), cols.date, y + 22, { size: 13, color: muted });
    text(row.title, cols.item, y + 22, { size: 14, max: cols.units - cols.item - 70 });
    text(row.units < row.quantity - UNIT_EPS ? `${fmtUnits(row.units)} of ${row.quantity}` : fmtUnits(row.units), cols.units, y + 22, { size: 14, align: 'right' });
    text(dollars(row.base), cols.money, y + 22, { size: 14, align: 'right' });
    y += rowH;
  });

  g.fillStyle = line;
  g.fillRect(pad, y + 12, W - pad * 2, 1);
  text('Earned', pad, y + 48, { size: 16, color: muted });
  text(dollars(r.base), W - pad, y + 48, { size: 16, weight: 600, align: 'right' });
  text('Yours after fees', pad, y + 88, { size: 20, weight: 700 });
  text(dollars(r.amount), W - pad, y + 88, { size: 24, weight: 700, color: accent, align: 'right' });
  return canvas.toDataURL('image/png');
}

function personPanel(p) {
  const b = balanceOf(p.id);
  const l = ledger();
  const pays = l.payments.filter(x => x.person === p.id).sort((a, b2) => (b2.date > a.date ? 1 : -1));
  const renaming = finDraft.editName !== null;
  const cell = (label, value, cls) => h('div', { class: cls || null }, h('small', {}, label), h('b', {}, value));
  return h('aside', { 'aria-label': 'Person' }, h('div', { class: 'aside-body', 'data-key': 'pp' + p.id },
    h('div', { class: 'aside-head' }, avatar(p.name, 'big'), h('div', {}, h('h2', {}, p.name), p.note ? h('small', {}, p.note) : null), financeShown === 'people' ? null : sideClose()),
    h('div', { class: 'balance' }, cell(feesOn() ? 'Earned after fees' : 'Earned', dollars(b.earned)), cell('Paid', dollars(b.paid)),
      cell(b.balance > 0.004 ? 'You owe' : b.balance < -0.004 ? 'Paid ahead' : 'Settled', dollars(Math.abs(b.balance)), b.balance > 0.004 ? 'due' : '')),
    settleSection(p),
    feesOn() ? h('section', { class: 'sale-switch' },
      h('div', { class: 'pair' }, h('span', {}, 'Always the buyer’s price', ask('sale', 'always the buyer’s price')), toggle(!!p.salePrice, { 'data-do': 'personSale', 'data-value': p.id, 'aria-label': `Always count ${p.name} at what the buyer paid` })),
      askNote('sale', `A price per unit you set, on an order or on an offer, won’t count for ${p.name}. Their units count at what the buyer paid, and the fees come off that. It starts with orders placed from now on; to change one order, open its split.`)) : null,
    h('p', { class: 'note', role: 'status', hidden: !state.finance.note }, state.finance.note),
    pays.length ? h('section', {}, h('h3', {}, 'Payments'), h('table', { class: 'mini pays' }, h('tbody', {}, pays.map(x => h('tr', { 'data-key': x.id },
      h('td', {}, x.from ? h('div', {}, 'Orders ', h('span', { class: 'day' }, x.from), ' to ', h('span', { class: 'day' }, x.until)) : null,
        x.note ? h('div', {}, x.note) : null,
        h('small', {}, 'Paid ', h('span', { class: 'day' }, x.date))),
      h('td', { class: 'n' }, x.amount < 0 ? '-' + dollars(-x.amount) : dollars(x.amount)),
      h('td', { class: 'n' }, h('button', { type: 'button', class: 'x', 'data-do': 'deletePayment', 'data-value': x.id, 'aria-label': 'Remove payment' }, cross()))))))) : null,
    fold('pay', 'Add another payment', h('div', { class: 'payform' },
      h('div', { class: 'two' },
        h('label', { class: 'field' }, 'Amount', h('input', { 'data-fin': 'amount', value: finDraft.amount, placeholder: b.balance > 0 ? b.balance.toFixed(2) : '0.00', inputmode: 'decimal' })),
        h('label', { class: 'field' }, 'Date', h('input', { 'data-fin': 'date', type: 'date', value: finDraft.date || localDay(Date.now()) }))),
      h('label', { class: 'field' }, 'Note', h('input', { 'data-fin': 'payNote', value: finDraft.payNote, placeholder: 'Like card or crypto' })),
      h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'addPayment', disabled: state.finance.busy }, 'Add payment')))),
    renaming
      ? h('div', { class: 'payform' },
        h('label', { class: 'field' }, 'Name', h('input', { 'data-fin': 'editName', value: finDraft.editName })),
        h('label', { class: 'field' }, 'Note', h('input', { 'data-fin': 'editNote', value: finDraft.editNote, placeholder: 'Optional' })),
        h('div', { class: 'acts' }, h('button', { type: 'button', class: 'go', 'data-do': 'savePerson' }, 'Save name')))
      : h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'line small', 'data-do': 'editPerson' }, 'Rename'),
        h('button', { type: 'button', class: 'line small', 'data-do': 'archivePerson' }, p.archived ? 'Bring back' : 'Hide from lists'))));
}

function newPersonPanel() {
  return h('aside', { 'aria-label': 'Add person' }, h('div', { class: 'aside-body' },
    h('div', { class: 'aside-head' }, h('div', {}, h('h2', {}, 'Add person'), h('small', {}, 'Someone whose stock you sell')), sideClose()),
    h('label', { class: 'field' }, 'Name', h('input', { 'data-fin': 'name', value: finDraft.name, autocomplete: 'off' })),
    h('label', { class: 'field' }, 'Note', h('input', { 'data-fin': 'note', value: finDraft.note, placeholder: 'Optional, like how you pay them', autocomplete: 'off' })),
    h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'addPerson', disabled: state.finance.busy }, 'Add person')),
    h('p', { class: 'note', role: 'status', hidden: !state.finance.note }, state.finance.note)));
}

function totalCell(o) {
  if (!feesOn()) return h('td', { class: 'n' }, o.total);
  const p = priced(o);
  if (Math.abs(p.base - (Number(o.amount) || 0)) <= 1e-6) return h('td', { class: 'n' }, o.total);
  return h('td', { class: 'n' }, dollars(p.base), h('small', {}, `sold ${o.total}`));
}

// The fee list (every order pays every fee) and what each fee took in 90 days.
let feeDraft = null;   // [{ id, name, items, currency }] with rates typed as percents, while Fees is being edited
const draftFees = () => feeDraft || (feeDraft = feeList().map(f => ({ id: f.id, name: f.name, items: fmtPercent(f.items * 100), currency: fmtPercent(f.currency * 100) })));
const feeDraftDirty = () => feeDraft !== null && JSON.stringify(feeDraft) !== JSON.stringify(feeList().map(f => ({ id: f.id, name: f.name, items: fmtPercent(f.items * 100), currency: fmtPercent(f.currency * 100) })));

function feesView() {
  const l = ledger();
  const rows = draftFees();
  const since = Date.now() - 90 * 864e5;
  const took = new Map();
  for (const o of Object.values(l.orders)) {
    if ((Date.parse(o.placed) || 0) < since) continue;
    for (const c of countedOf(o).cuts) took.set(c.name, (took.get(c.name) || 0) + c.amount);
  }
  return h('div', { class: 'fees-view' },
    h('section', { class: 'sheet' }, sheetHead('Fees', ask('fees', 'fees'), h('span', {}, 'Taken from every order before it is shared')),
      askNote('fees', 'Items and custom requests use the Items rate, coins the Currency rate. Set a fee to 0 to stop it. To count one order at another price per unit, open it in the order list. Orders you already settled keep what you paid.'),
      h('table', { class: 'mini fee-list' },
        h('thead', {}, h('tr', {}, ['Name', 'Items', 'Currency', ''].map(t => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, rows.map((f, i) => h('tr', { 'data-key': 'fee' + f.id },
          h('td', {}, h('input', { 'data-fee-field': 'name', 'data-index': i, value: f.name, 'aria-label': 'Fee name', autocomplete: 'off' })),
          h('td', {}, h('span', { class: 'unit' }, h('input', { 'data-fee-field': 'items', 'data-index': i, value: f.items, inputmode: 'decimal', 'aria-label': f.name + ' percent on items' }), '%')),
          h('td', {}, h('span', { class: 'unit' }, h('input', { 'data-fee-field': 'currency', 'data-index': i, value: f.currency, inputmode: 'decimal', 'aria-label': f.name + ' percent on currency' }), '%')),
          h('td', { class: 'n' }, h('button', { type: 'button', class: 'x', 'data-do': 'removeFee', 'data-value': String(i), 'aria-label': 'Remove ' + f.name }, cross())))))),
      h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'solid', 'data-do': 'saveFees', disabled: state.finance.busy || (l.feesOn && !feeDraftDirty()) }, l.feesOn ? 'Save fees' : 'Start using fees'),
        h('button', { type: 'button', class: 'line', 'data-do': 'addFee', disabled: rows.length >= 12 }, plus(), 'Add fee')),
      h('p', { class: 'note', role: 'status', hidden: !state.finance.note }, state.finance.note)),
    took.size ? h('section', { class: 'sheet' }, sheetHead('What the fees took', h('span', {}, 'given orders, last 90 days')),
      h('table', { class: 'mini' }, h('tbody', {}, [...took].map(([name, amount]) => h('tr', {}, h('td', {}, name), h('td', { class: 'n' }, dollars(amount))))))) : null);
}

function financePage() {
  if (!state.hub) return needsServer('Finance', 'It keeps whose stock was sold and what you owe each person, the same on every PC.');
  if (!state.finance.ready) return empty('look', 'Reading the ledger', state.finance.note);
  const open = sales90().filter(o => leftOf(o) > UNIT_EPS).length;
  if (!financeSettled) { financeShown = open ? 'open' : 'all'; financeSettled = open > 0; }
  const list = financeOrders();
  // An order that got fully assigned leaves "To assign"; the panel moves to the row that took its place
  // (the next one), or closes when none are left.
  if (financeShown === 'open' && financePick && financePick.kind === 'order') {
    const at = list.findIndex(o => o.id === financePick.id);
    if (at >= 0) financePick.at = at;
    else { const next = list[Math.min(financePick.at || 0, list.length - 1)]; financePick = next ? { kind: 'order', id: next.id, at: list.indexOf(next) } : null; }
  }
  if (!financePick || (financePick.kind === 'person' && !people(true).some(p => p.id === financePick.id))) financePick = list[0] && financeShown === 'open' ? { kind: 'order', id: list[0].id } : null;
  if (financeShown === 'team' && !teamData()) financeShown = 'open';
  const byPerson = financeShown === 'people';
  const byDebt = people(false).map((p, i) => [p, balanceOf(p.id).balance, i]).sort((x, y) => y[1] - x[1] || x[2] - y[2]).map(([p]) => p);
  // Per person always has someone open: the one you looked at last, else whoever you owe most.
  if (byPerson && !financePick && byDebt.length) financePick = { kind: 'person', id: (byDebt.find(p => p.id === financeWho) || byDebt[0]).id };
  const feeView = financeShown === 'fees', teamShown = financeShown === 'team';
  if ((feeView || teamShown) && financePick && financePick.kind === 'order') financePick = null;
  const pickOrder = financePick && financePick.kind === 'order' ? state.orders.find(o => o.id === financePick.id) : null;
  const pickPerson = financePick && financePick.kind === 'person' ? people(true).find(p => p.id === financePick.id) : null;
  const adding = !!(financePick && financePick.kind === 'new');
  const owed = (ledger().summary || []).reduce((a, s) => a + Math.max(0, s.balance), 0);
  // Per person with nothing picked gives the columns the whole width instead of an empty panel.
  const targets = giveTargets(), marked = targets.length > 0 && financeMarks.size > 0;
  if (financeSplit && !(financeShown === 'open' && pickOrder && pickOrder.id === financeSplit)) financeSplit = null;
  const giving = targets.length > 1 ? `${targets.length} orders` : targets.length ? nameOf(targets[0].title) : '';
  const shown = giving ? fixedPeople() : byDebt;
  if (pickPerson) financeWho = pickPerson.id;
  const reading = pickPerson || (byPerson ? byDebt.find(p => p.id === financeWho) : null);   // stays while you add someone
  const rowPrice = feesOn() && financeShown === 'open' && !financeSplit;    // the split has its own box
  const side = pickPerson ? personPanel(pickPerson) : adding ? newPersonPanel() : pickOrder && (financeShown !== 'open' || financeSplit) ? assignPanel(pickOrder) : teamShown && teamMembers && teamData() && crew().length ? membersPanel() : null;
  return [
    h('div', { class: 'fin' },
    // Whom you owe stays in sight on the left, the biggest debt first; the orders have the whole height beside it.
    h('section', { class: 'people', 'aria-label': 'People you share with' },
      h('div', { class: 'owed-all' }, h('small', {}, 'You owe'), h('b', {}, dollars(owed))),
      h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'line small', 'data-do': 'newPerson', 'data-key': 'add', 'aria-pressed': String(adding) }, plus(), 'Add person'),
        h('button', { type: 'button', class: 'line small', 'data-do': 'exportAll', 'aria-label': 'Export everyone' }, 'Export')),
      giving && shown.length ? h('p', { class: 'give-head', title: giving }, 'Give ', h('b', {}, giving), ' to') : null,
      h('div', { class: 'scroll cards' }, shown.map((p, i) => personCard(p, i, giving)))),
    h('div', { class: 'fin-main' },
    h('div', { class: 'bar' }, segment('Show orders', [['open', `To assign ${open}`], ['people', 'Per person'], ['all', 'All, 90 days'], ['fees', 'Fees']].concat(teamData() ? [['team', 'Team']] : []), pickPerson ? 'people' : financeShown, 'financeShown'),
      reading ? searchBox({ 'data-person-find': '1', type: 'search', value: personFind, placeholder: 'Find an item', title: 'Ctrl+F', 'aria-label': `Find an item in ${reading.name}'s orders` }) : null,
      financeShown === 'open' && !pickPerson && list.length ? h('span', { class: 'give-bar' }, h('button', { type: 'button', class: 'line small', 'data-do': 'markAll' }, marked ? 'Clear' : 'Select all'),
          h('span', { class: 'quiet' }, marked ? `${targets.length} picked. Click a person or press their number.` : 'Click a person on the left or press their number.')) : null),
    h('div', { class: side ? 'work' : 'work solo' },
      h('div', { class: 'list' }, reading ? personList(reading) : feeView ? feesView() : teamShown ? teamView() : byPerson
        ? empty('look', 'Nobody here yet', 'Add the people whose stock you sell.')
        : list.length ? h('div', { class: 'scroll' }, h('table', { class: financeShown === 'open' ? 'orders finance open' + (rowPrice ? ' priced' : '') : 'orders finance' },
          h('colgroup', {}, ['placed', 'item', 'buyer', 'qty'].concat(rowPrice ? ['each'] : [], ['total'], financeSplit ? [] : ['whose']).map(c => h('col', { class: 'f-' + c }))),
          h('thead', {}, h('tr', {}, [['placed', 'Placed'], ['order', 'Order'], ['buyer', 'Buyer'], ['qty', 'Qty']].concat(rowPrice ? [['each', 'Each']] : [], [['total', 'Total']], financeSplit ? [] : [['whose', financeShown === 'open' ? 'Give to' : 'Whose']])
            .map(([col, t]) => sortHead('finance', financeCols(), col, t, col === 'qty' || col === 'total' || col === 'each' ? { class: 'n' } : financeShown === 'open' && col === 'whose' ? { title: 'Sorts by units still to give' } : null)))),
          h('tbody', {}, list.map(o => h('tr', {
            'data-key': o.id, 'data-do': 'pickFinOrder', 'data-order': o.id, tabindex: 0,
            class: (financeShown === 'open' ? targets.includes(o) : pickOrder && o.id === pickOrder.id) ? 'on' : null,
          },
            h('td', { class: 'quiet' }, dayOf(o.placed)), h('td', {}, h('div', { class: 'it' },
              financeShown === 'open' ? h('input', { type: 'checkbox', 'data-do': 'markOrder', 'data-order': o.id, checked: financeMarks.has(o.id), 'aria-label': `Pick ${nameOf(o.title)} for ${o.buyer}` }) : null, orderPicture(o), h('div', { class: 'named' }, titled(o.title), h('small', { class: 'when' }, `${o.buyer}, ${dayOf(o.placed)}`)))), h('td', {}, h('div', { class: 'clip' }, o.buyer)),
            h('td', { class: 'n' }, o.quantity, financeShown === 'open' && leftOf(o) < o.quantity - UNIT_EPS ? h('small', { title: ledgerOrder(o.id).shares.map(s => `${personName(s.person)} ${fmtUnits(s.units)}`).join(', ') }, `${fmtUnits(leftOf(o))} left`) : null), rowPrice ? eachCell(o) : null, totalCell(o), financeSplit ? null : h('td', {}, financeShown === 'open' ? assignCell(o) : sharesCell(o)))))))
          : financeShown === 'open' ? empty('happy', 'All assigned', 'Every order of the last 90 days has its people.') : empty('look', 'No orders here')),
      side)))];
}

// ---------- opportunities ----------
// The shops your server reads every hour, and what their stock falls say, joined with what your accounts hold.
// Sell now: you hold it and nobody can buy it from you. Worth farming: it sells well and you hold none.

let oppShown = 'sell';      // sell | farm | drafts | market | shops
let oppAll = false;         // the list past its first rows
let oppName = '';           // the username or link being typed on the Shops view
let oppRemoving = null;     // the shop whose Remove waits for its second click
let oppOpen = null;         // the starred shop whose sales list is open
let oppForm = null;         // the new offer being filled in, copied once from the window's draft
const OPP_ROWS = 40;

const rivalsData = () => (state.rivals && state.rivals.data) || null;
const eachText = v => v === null || v === undefined ? '' : '$' + (v >= 0.1 ? v.toFixed(2) : String(+v.toPrecision(2)));
const offerPriceText = v => '$' + (v >= 0.01 ? v.toFixed(2) : String(+v.toFixed(5)));
const plainName = name => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// What one would go for: a little under what it sold at, and never over the cheapest watched shop. One odd sale
// can sit at ten times the going price.
const goesFor = i => Math.min(i.soldEach * 0.9, i.low === null ? Infinity : i.low);

function oppSell() {
  const d = stockData(), data = rivalsData();
  if (!d || !data) return [];
  const sold = {}, week = 7 / Math.max(1, data.days);
  for (const i of data.items) if (i.units && i.soldEach) sold[plainName(i.name)] = i;
  return stockJoined(d).filter(i => notListed(i) && !i.coins && sold[plainName(i.title)]).map(i => {
    const idea = sold[plainName(i.title)], units = Math.round(idea.units * week), each = goesFor(idea);
    return { i, idea, key: i.key, name: i.title, held: i.total, units, each, week: Math.min(units, i.total) * each };
  }).sort((a, b) => b.week - a.week);
}

function oppFarm() {
  const data = rivalsData(), d = stockData();
  if (!data) return [];
  const week = 7 / Math.max(1, data.days);
  const held = new Set(d ? stockItems(d).filter(i => i.total > 0).map(i => plainName(i.title)) : []);
  // A key without a dash is a whole category ("Bundles", "Other"), not something to go and find.
  return data.items.filter(i => i.action === 'add' && /^\d+-/.test(i.key) && i.soldEach && !held.has(plainName(i.name)))
    .map(i => ({ idea: i, key: i.key, name: i.name, units: Math.round(i.units * week), each: goesFor(i), low: i.low, shops: i.shops }))
    .filter(x => x.units > 1).sort((a, b) => b.units * b.each - a.units * a.each);
}
// The number on the tab: with inventories, what you could list today; without them, what the shops sell and you don't.
const oppCount = () => !rivalsData() ? null : stockData() ? oppSell().length : oppFarm().length;

const SELL_COLS = { item: [x => x.name, 'text'], held: [x => x.held], sold: [x => x.units], price: [x => x.each], week: [x => x.week] };
const FARM_COLS = { item: [x => x.name, 'text'], sold: [x => x.units], price: [x => x.each], shops: [x => x.shops || null] };

// One list of ideas. `cells` draws a row's numbers; the new-offer form opens right under the row it belongs to.
function oppTable(table, cols, heads, rows, cells, formOf, line, blank) {
  const all = sortRows(table, rows, cols), list = oppAll ? all : all.slice(0, OPP_ROWS);
  const at = oppForm ? all.find(x => formOf(x)) : null;
  if (at && !list.includes(at)) list.push(at);
  return h('section', { class: 'sheet items opp' },
    h('p', { class: 'list-line' }, line),
    list.length ? h('table', { class: 'lined' },
      h('colgroup', {}, ['item', ...heads.map(x => x[0]), 'go'].map(c => h('col', { class: 'o-' + c }))),
      h('thead', {}, h('tr', {}, sortHead(table, cols, 'item', 'Item'), heads.map(([col, t]) => sortHead(table, cols, col, t, { class: 'n' })),
        h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Action')))),
      h('tbody', {}, list.flatMap(x => [h('tr', { 'data-key': x.key }, cells(x)),
        x === at ? h('tr', { class: 'inner-row', 'data-key': 'new:' + x.key }, h('td', { colspan: heads.length + 2 }, oppNew(oppForm, true))) : null].filter(Boolean)))) : blank,
    all.length > list.length ? h('button', { type: 'button', class: 'line more', 'data-do': 'oppAll' }, `Show ${all.length - list.length} more`) : null);
}

const oppDrafts = () => (state.rivals && state.rivals.drafts) || [];
const drafted = key => oppDrafts().some(x => x.key === key);
const closedOffer = i => i.closed.find(o => state.offers.some(x => x.id === o.offerId));

// Sell now's two ways out: onto the list for later, or the form right away.
function sellAction(x, filling) {
  if (filling || ((state.stock || {}).made || []).includes(x.key)) return stockAction(x.i, state.stock || {}, filling);
  const closed = closedOffer(x.i), on = drafted(x.key);
  return h('div', { class: 'opp-acts' },
    h('button', on ? { type: 'button', class: 'link', 'data-do': 'draftRemove', 'data-key': x.key, title: 'Click to take it off the list', 'aria-label': `Take ${x.name} off the list` }
      : { type: 'button', class: 'line small', 'data-do': 'draftAdd', 'data-key': x.key, 'data-name': x.name, 'data-offer': closed ? closed.offerId : '', 'aria-label': `Add ${x.name} to the list` }, on ? 'On the list' : 'Add to list'),
    on ? null : closed ? h('button', { type: 'button', class: 'link', 'data-do': 'openOffer', 'data-offer': closed.offerId }, 'Reopen')
      : h('button', { type: 'button', class: 'link', 'data-do': 'stockDraft', 'data-name': x.name, 'data-quantity': String(x.i.free || x.held), 'aria-label': `Fill in an offer for ${x.name}` }, 'Fill in'));
}

const DRAFT_COLS = { item: [x => x.name, 'text'], held: [x => x.held], price: [x => x.each], added: [x => x.d.added] };
function oppDraftRows() {
  const d = stockData(), byKey = {};
  if (d) for (const i of stockJoined(d)) byKey[i.key] = i;
  const sells = Object.fromEntries(oppSell().map(x => [x.key, x]));
  return oppDrafts().map(x => ({ d: x, key: x.key, name: x.name, i: byKey[x.key] || null, idea: (sells[x.key] || {}).idea || null, held: byKey[x.key] ? byKey[x.key].total : null, each: (sells[x.key] || {}).each || null }));
}

function oppDraftTable() {
  const st = state.stock || {}, rows = oppDraftRows(), mine = x => oppForm.tab === 'stock' && oppForm.held === x.name;
  return oppTable('oppDrafts', DRAFT_COLS, [['held', 'You hold'], ['price', 'Goes for'], ['added', 'Added']], rows, x => {
    const live = x.i && x.i.live.length > 0, filling = !!oppForm && mine(x), said = st.noteFor === 'item:' + x.name && st.note;
    return [h('td', {}, h('div', { class: 'it' }, x.idea && x.idea.picture ? webPicture(x.idea.picture) : itemPicture(x.name), h('div', { class: 'named' }, h('b', { title: x.name }, x.name),
        x.d.note ? h('small', { class: 'over', title: x.d.note }, x.d.note) : h('small', {}, live ? 'Already on sale' : x.i && x.i.closed.length ? 'Reopens your closed offer' : 'New offer')))),
      h('td', { class: 'n' }, x.held === null ? '-' : x.held.toLocaleString('en-US')),
      h('td', { class: 'n' }, x.each ? eachText(x.each) : '-'),
      h('td', { class: 'n quiet' }, stockAgo(x.d.added)),
      h('td', { class: 'n' }, h('div', { class: 'opp-acts' }, live || !x.i ? null : stockAction(x.i, st, filling),
        filling ? null : h('button', { type: 'button', class: 'link', 'data-do': 'draftRemove', 'data-key': x.key, 'aria-label': `Remove ${x.name} from the list` }, 'Remove')),
        said ? h('div', { class: 'stock-note', role: 'status' }, said) : null)];
  }, mine, 'Saved to list later. Prices, stock and pictures are read again when an offer goes up.',
  empty('sleep', 'Nothing saved yet', 'Press Add to list on Sell now, and the items wait here until they are checked and listed.'));
}

const oppItem = (pic, name, note) => h('td', {}, h('div', { class: 'it' }, pic, h('div', { class: 'named' }, h('b', { title: name }, name), note ? h('small', { title: note }, note) : null)));

function oppSellTable() {
  const st = state.stock || {}, rows = oppSell(), sum = rows.reduce((n, x) => n + x.week, 0);
  const mine = x => oppForm.tab === 'stock' ? oppForm.held === x.name : oppForm.key === x.idea.key;
  return oppTable('oppSell', SELL_COLS, [['held', 'You hold'], ['sold', 'Others sell a\u00a0week'], ['price', 'Goes for'], ['week', 'You\u2019d make a\u00a0week']], rows, x => {
    const note = st.noteFor === 'item:' + x.name && st.note, filling = !!oppForm && mine(x);
    return [oppItem(x.idea.picture ? webPicture(x.idea.picture) : itemPicture(x.name), x.name, x.i.closed.length ? 'Your offer is closed' : x.idea.kind),
      h('td', { class: 'n' }, x.held.toLocaleString('en-US')),
      h('td', { class: 'n' }, x.units.toLocaleString('en-US')),
      h('td', { class: 'n' }, eachText(x.each)),
      h('td', { class: 'n' }, h('b', {}, dollars(x.week))),
      h('td', { class: 'n' }, sellAction(x, filling), note ? h('div', { class: 'stock-note', role: 'status' }, note) : null)];
  }, mine,
  ['You hold these and buyers can’t get them from you. All of it together: ', h('b', {}, `about ${dollars(sum)} a week`), ' before Eldorado’s fee.'],
  empty('happy', 'Everything that sells is listed', 'Items you hold that other shops sell show up here.'));
}

function oppFarmTable(data) {
  const inventories = !!stockData();
  const blank = data.passes ? empty('sleep', 'Nothing to go after right now') : empty('look', 'The first hourly read is running', 'Sales show after two reads of the same shop.');
  return oppTable('oppFarm', FARM_COLS, [['sold', 'Others sell a\u00a0week'], ['price', 'Goes for'], ['shops', 'Shops with it']], oppFarm(), x => [
    oppItem(webPicture(x.idea.picture), x.name, x.idea.kind),
    h('td', { class: 'n' }, x.units.toLocaleString('en-US')),
    h('td', { class: 'n' }, eachText(x.each)),
    h('td', { class: 'n' }, x.shops || h('span', { class: 'quiet' }, 'None now')),
    h('td', { class: 'n' }, oppForm && oppForm.key === x.key ? h('span', { class: 'quiet' }, 'Filling in')
      : h('button', { type: 'button', class: 'link', 'data-do': 'oppDraft', 'data-key': x.key, 'data-name': x.name || '', 'data-kind': x.idea.kind || '', 'data-price': String(fit(x.each)), 'aria-label': `Add an offer for ${x.name}` }, 'Add offer'))],
  x => oppForm.tab !== 'stock' && oppForm.key === x.key,
  inventories ? 'These sell well in the shops you watch and none of your accounts hold one. Best earners first.' : 'These sell in the shops you watch and you don’t list them. Best earners first.', blank);
}

const SHOP_SOLD_COLS = {
  item: [i => i.name, 'text'],
  sold: [i => i.offers],
  earned: [i => i.usd],
  each: [i => i.each],
};
// Shops you watch. Busiest hours stays unsorted: it lists hours, not an amount.
const SHOP_COLS = {
  shop: [s => s.name, 'text'],
  by: [s => s.by === 'top' ? 'Top shop' : 'You', 'text'],
  ratings: [s => s.seen ? (s.ratings || 0) : null],
  online: [s => s.online],
  offers: [s => s.offers || 0],
  sold: [s => s.usd || (s.seen > 1 ? 0 : null)],
};

// What one starred shop sold, best earner first. A bundle is its own row, under its title.
function oppShopSales(s, starMinutes) {
  const items = s.items || [];
  return h('tr', { class: 'inner-row', 'data-key': 'sold:' + s.id }, h('td', { colspan: 8 },
    h('div', { class: 'inner' },
      items.length ? h('table', {},
        h('thead', {}, h('tr', {}, sortHead('shopSold', SHOP_SOLD_COLS, 'item', 'What it sold, 7 days'),
          [['sold', 'Sold'], ['earned', 'Earned'], ['each', 'Each']].map(([col, t]) => sortHead('shopSold', SHOP_SOLD_COLS, col, t, { class: 'n' })))),
        h('tbody', {}, sortRows('shopSold', items, SHOP_SOLD_COLS).map(i => h('tr', {},
          h('td', {}, h('div', { class: 'it' }, webPicture(i.picture), h('div', { class: 'named' }, h('b', {}, i.name), h('small', {}, i.bundle ? 'Bundle' : (i.kind || ''))))),
          h('td', { class: 'n' }, i.offers.toLocaleString('en-US')),
          h('td', { class: 'n' }, dollars(i.usd)),
          h('td', { class: 'n' }, i.each !== null ? offerPriceText(i.each) : ''))))
      ) : h('p', { class: 'hint' }, s.seen > 1 ? 'No sales seen yet.' : `Sales show after two reads, about ${starMinutes * 2} minutes.`),
      h('button', { type: 'button', class: 'link', 'data-do': 'oppOpenShop', 'data-name': s.name }, 'Open the shop on Eldorado'))));
}

function oppShops(data) {
  const list = sortRows('shops', data.sellers.filter(s => !s.removed), SHOP_COLS);
  const gone = data.sellers.filter(s => s.removed);
  const by = s => s.by === 'top' ? 'Top shop' : 'You';
  const hours = s => s.busiest && s.busiest.length ? s.busiest.map(x => String(x).padStart(2, '0')).join(', ') : s.online === 100 ? 'Always' : '';
  const starMinutes = data.starMinutes || 10;
  const star = s => h('button', { type: 'button', class: 'star' + (s.starred ? ' on' : ''), 'data-do': 'oppStar', 'data-id': s.id, 'data-on': s.starred ? '0' : '1',
    'aria-pressed': s.starred ? 'true' : 'false', 'aria-label': `Star ${s.name}`, disabled: state.rivals.busy,
    title: s.starred ? `Starred: read every ${starMinutes} minutes. Click to unstar.` : `Star it: read every ${starMinutes} minutes and see what it sells most.` }, s.starred ? '\u2605' : '\u2606');
  const rows = [];
  for (const s of list) {
    const open = s.starred && oppOpen === s.id;
    rows.push(h('tr', { 'data-key': s.id, class: 'link' + (open ? ' open' : ''), 'data-do': s.starred ? 'oppShopSales' : 'oppOpenShop', 'data-id': s.id, 'data-name': s.name },
      h('td', {}, h('div', { class: 'it' }, star(s), h('div', { class: 'named' }, h('button', { type: 'button', class: 'plain', 'data-do': s.starred ? 'oppShopSales' : 'oppOpenShop', 'data-id': s.id, 'data-name': s.name, 'aria-expanded': s.starred ? String(open) : null }, h('b', {}, s.name)),
        h('small', {}, s.starred ? (open ? 'Hide what it sells' : 'See what it sells') : `Opens on Eldorado`)))),
      h('td', { class: 'n quiet' }, by(s)),
      h('td', { class: 'n' }, s.ratings ? s.ratings.toLocaleString('en-US') : h('span', { class: 'quiet' }, s.seen ? '0' : 'Not read'), s.score !== null && s.score !== undefined ? h('small', {}, `${s.score}%`) : null),
      h('td', { class: 'n' }, s.online === null || s.online === undefined ? h('span', { class: 'quiet' }, 'Not read') : s.online + '%'),
      h('td', { class: 'n quiet' }, hours(s)),
      h('td', { class: 'n' }, s.offers || h('span', { class: 'quiet' }, '0')),
      h('td', { class: 'n' }, s.usd ? dollars(s.usd) : h('span', { class: 'quiet' }, s.seen > 1 ? 'None seen' : '')),
      h('td', { class: 'n' }, oppRemoving === s.id
        ? h('button', { type: 'button', class: 'line small danger', 'data-do': 'oppRemove', 'data-id': s.id }, 'Remove?')
        : h('button', { type: 'button', class: 'line small', 'data-do': 'oppRemoveAsk', 'data-id': s.id, 'aria-label': `Remove ${s.name}` }, 'Remove'))));
    if (open) rows.push(oppShopSales(s, starMinutes));
  }
  return h('section', { class: 'sheet items opp-shops' },
    sheetHead('Shops you watch', ask('shops', 'shops you watch'),
      h('div', { class: 'end' },
        h('input', { class: 'shop-name', 'data-opp': 'name', value: oppName, placeholder: 'Username or profile link', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Shop to watch' }),
        h('button', { type: 'button', class: 'solid', 'data-do': 'oppAdd', disabled: state.rivals.busy || !oppName.trim() }, 'Watch shop'))),
    askNote('shops', `Every shop is read once an hour, a starred one every ${starMinutes} minutes, and a starred shop also shows what it sells most. Online is the share of hourly reads the shop was listed. Sold is estimated over the last 7 days. Busiest hours are Tehran time.`),
    h('table', {},
      h('colgroup', {}, ['shop', 'by', 'ratings', 'online', 'hours', 'offers', 'sold', 'go'].map(c => h('col', { class: 's-' + c }))),
      h('thead', {}, h('tr', {}, sortHead('shops', SHOP_COLS, 'shop', 'Shop'),
        [['by', 'Added by'], ['ratings', 'Ratings'], ['online', 'Online'], [null, 'Busiest hours'], ['offers', 'Offers'], ['sold', 'Sold']]
          .map(([col, t]) => col ? sortHead('shops', SHOP_COLS, col, t, { class: 'n' }) : h('th', { scope: 'col', class: 'n' }, t)),
        h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Action')))),
      h('tbody', {}, rows)),
    gone.length ? h('p', { class: 'hint gone' }, 'Removed, click to watch again: ', gone.map((s, n) => [n ? ', ' : '',
      h('button', { type: 'button', class: 'link', 'data-do': 'oppRestore', 'data-name': s.name }, s.name)])) : null);
}

// Why Create can't go yet, or '' when it can. The button stays clickable so a click always gets an answer.
const oppFormWaits = f =>
  !f.title.trim() ? 'The offer needs a title.'
    : !(Number(f.price) > 0) ? 'Type a price above zero, like 0.45.'
      : !(/^\d+$/.test(String(f.quantity).trim()) && Number(f.quantity) > 0) ? 'Type how many you have in Stock, a whole number above zero.'
        : !f.picture ? (f.pictureNote || 'The picture isn’t ready yet.')
          : '';
let oppWaitNote = '';

// Takes the window's draft once per form. What the window reads later (picture, price) still lands, unless you typed over it.
function syncOppForm() {
  const draft = state.rivals && state.rivals.draft;
  if (!draft) oppForm = null;
  else if (!oppForm || oppForm.stamp !== draft.stamp) {
    oppForm = Object.assign({}, draft);
    oppWaitNote = '';
  } else {
    Object.assign(oppForm, { picture: draft.picture, pictureNote: draft.pictureNote, market: draft.market });
    if (!oppForm.priced && !oppForm.price) oppForm.price = draft.price;
  }
  return oppForm;
}

const SMALLEST_ORDER = 0.05;   // Eldorado refuses an offer whose price x minimum quantity is under this
const leastOrder = f => Number(f.price) > 0 ? Math.max(1, Math.ceil(SMALLEST_ORDER / Number(f.price) - 1e-9)) : 1;

// One new offer, filled in from your own offer of the same kind. The Create click is the confirmation.
// On Stock it opens under the item's row, so it isn't a card of its own there.
function oppNew(f, inRow) {
  const busy = state.rivals.busy;
  const field = (label, node, cls) => h('label', { class: cls ? 'field ' + cls : 'field' }, label, node);
  const waits = oppFormWaits(f);
  if (!waits) oppWaitNote = '';
  const least = leastOrder(f);
  const said = oppWaitNote || (inRow && state.rivals.note) || '';
  return h('section', { class: inRow ? 'opp-new in-row' : 'sheet opp-new' }, sheetHead(`New offer: ${f.name}`, h('span', {}, f.kind || '')),
    h('div', { class: 'opp-form' },
      h('div', { class: 'opp-pic' },
        f.picture ? h('img', { src: f.picture, alt: `${f.name} picture`, width: 96, height: 96 }) : h('span', { class: 'opp-pic-wait' }),
        h('small', {}, f.picture ? 'Icon from the game’s wiki. It goes up with the offer.' : (f.pictureNote || 'Getting the item’s picture'))),
      h('div', { class: 'opp-fields' },
        field('Title', h('input', { 'data-opp': 'title', value: f.title, maxlength: 150, spellcheck: 'false' })),
        h('div', { class: 'two' },
          field('Price for one, $', h('input', { 'data-opp': 'price', value: f.price, inputmode: 'decimal', autocomplete: 'off' })),
          field('Stock', h('input', { 'data-opp': 'quantity', value: f.quantity, inputmode: 'numeric', autocomplete: 'off', placeholder: 'How many you have' }))),
        f.market ? h('p', { class: 'hint', role: 'status' }, f.market) : null,
        least > 1 ? h('p', { class: 'hint' }, `At this price a buyer takes at least ${least}: Eldorado’s smallest order is $0.05.`) : null),
      field('Description', h('textarea', { 'data-opp': 'description', rows: 7, maxlength: 2000, spellcheck: 'false' }, f.description), 'opp-text')),
    h('p', { class: 'hint' }, f.from ? `Copied from your offer “${f.from}”, with the item changed. ` : '',
      `Delivery ${DELIVERY_LABELS[f.delivery] || f.delivery}, as on your other offers.`),
    h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'solid', 'data-do': f.tab === 'stock' ? 'stockCreate' : 'oppCreate', disabled: busy, 'aria-disabled': waits ? 'true' : null }, busy ? 'Creating' : 'Create offer on Eldorado'),
      f.tab === 'stock' ? h('button', { type: 'button', class: 'line', 'data-do': 'stockSave', disabled: busy }, drafted(f.heldKey) ? 'Save to list' : 'Add to list') : null,
      h('button', { type: 'button', class: 'line', 'data-do': 'oppCancel', disabled: busy }, 'Cancel'),
      said ? h('span', { class: busy ? 'opp-wait quiet' : 'opp-wait', role: 'status' }, said) : null));
}

function createOffer(type) {
  if (!oppForm) return;
  oppWaitNote = oppFormWaits(oppForm);
  if (oppWaitNote) {
    draw();
    return;
  }
  editing = null;
  send(type, { key: oppForm.key, title: oppForm.title.trim(), description: oppForm.description, price: String(oppForm.price).trim(), quantity: String(oppForm.quantity).trim(), stamp: oppForm.stamp });
}

function rivalsPage() {
  const r = state.rivals;
  const market = state.insights && state.insights.market;
  // The public market needs no server; the shops you watch do.
  const open = market ? marketCard(market) : empty('look', 'Reading the market');
  if (!state.hub) return h('div', { class: 'scroll page-body' }, open, h('section', { class: 'sheet' }, needsServer('More ideas', 'It reads the shops you watch every hour and says which items sell there.')));
  syncOppForm();
  const data = rivalsData();
  if (!data) return h('div', { class: 'scroll page-body' }, h('section', { class: 'sheet' }, empty('look', 'Reading the shops you watch', r && r.note)), open);
  const shops = data.sellers.filter(s => !s.removed);
  const inventories = !!stockData(), waiting = !inventories && stockOn();
  const shown = (oppShown === 'sell' || oppShown === 'drafts') && !inventories && !waiting ? 'farm' : oppShown;
  const note = !oppForm && r.note || data.problem;
  const aside = shown === 'shops' || shown === 'market';
  return [
    h('div', { class: 'bar' },
      aside ? h('button', { type: 'button', class: 'line', 'data-do': 'oppView', 'data-value': 'sell' }, 'Back to ideas')
        : inventories || waiting ? segment('Show', [['sell', inventories ? `Sell now ${oppSell().length}` : 'Sell now'], ['farm', `Worth farming ${oppFarm().length}`], ['drafts', `To list ${oppDrafts().length}`]], shown, 'oppView') : null,
      h('div', { class: 'end' }, h('span', { class: 'quiet' }, data.checked ? `Read ${ago(Date.parse(data.checked))} ago${data.running ? ', reading now' : ''}` : 'First read running'),
        shown === 'market' ? null : h('button', { type: 'button', class: 'line', 'data-do': 'oppView', 'data-value': 'market' }, 'Whole market'),
        shown === 'shops' ? null : h('button', { type: 'button', class: 'line', 'data-do': 'oppView', 'data-value': 'shops' }, `Shops you watch, ${shops.length}`))),
    h('div', { class: 'scroll page-body' },
      note ? h('p', { class: 'insight', role: 'status' }, note) : null,
      shown === 'shops' ? oppShops(data) : shown === 'market' ? open : shown === 'farm' ? oppFarmTable(data) : shown === 'drafts' ? oppDraftTable()
        : waiting ? h('section', { class: 'sheet' }, empty('look', 'Reading your inventories')) : oppSellTable())];
}

// ---------- drawing ----------

// ---------- stock ----------

// Your server reads the game-account inventories. One table shows what you hold, most first, who holds it and what
// is listed; what needs a fix and the gained and lost report have views of their own.
let stockShown = 'items';      // items | low | unlisted | fix | report
let lowKept = new Set();       // offers you changed on Running low: they stay in sight until you leave the list
let stockAcct = 'All';         // the account the item table is narrowed to
let stockFind = '';            // the item search
let stockOpen = null;          // the item whose offers are open under its row
let stockRange = { preset: 'today', from: '', to: '' };   // the report's range; from/to as datetime-local text
let stockWho = 'All';          // the report block shown: All or one account
const stockData = () => (state.stock && state.stock.data) || null;
const stockOn = () => !!(state.stock && (state.stock.ready || state.stock.off === false && state.stock.data));
// Which account to hand an order over from. Only while there is something to hand over: on a closed order it is noise.
// An order a team member took comes from their own stock, so it names nobody's account.
const takenBy = o => (o.handover && o.handover.taken) || '';
const stockFrom = o => {
  if ((!o.open && !o.handover) || takenBy(o)) return '';
  const d = stockData();
  const r = d && (d.orders || []).find(x => x.orderId === o.id);
  return r ? r.text : '';
};
const stockAgo = seconds => {
  if (!seconds) return 'never';
  const minutes = Math.max(0, Math.round(Date.now() / 60000 - seconds / 60));
  return minutes < 60 ? `${minutes} min ago` : minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
};
const stockLive = d => d.offers.filter(r => r.state !== 'Closed');
// What needs you: offers listed past what you hold, offers tied to no item, and materials several offers run short of.
const stockNeeds = d => stockLive(d).filter(r => r.over || !r.matched);
function stockOverCount() {
  const d = stockData();
  return d ? stockNeeds(d).length + (d.shared || []).length : null;
}

// Servers before 1.35 send no item list: build it from the offers' counts and the short list of items without one.
function stockItems(d) {
  if (d.items) return d.items;
  const rows = {};
  for (const r of d.offers.filter(x => x.matched)) {
    const held = r.held || r.free || {};
    (rows[r.item] = rows[r.item] || { key: r.item, title: r.item, value: 0, held, offers: [] }).offers.push(r.offerId);
  }
  for (const r of d.spare || []) rows[r.title] = { key: r.title, title: r.title, value: r.value, held: r.held, offers: [] };
  return Object.values(rows).map(r => {
    const total = Object.values(r.held).reduce((a, b) => a + b, 0);
    return Object.assign(r, { total, free: total });
  }).sort((a, b) => b.total - a.total);
}

// Each item with its offers split into the ones on sale and the closed ones, which can be reopened.
function stockJoined(d) {
  const byId = {};
  for (const r of d.offers) byId[r.offerId] = r;
  return stockItems(d).map(i => {
    const offers = i.offers.map(id => byId[id]).filter(Boolean);
    return Object.assign({}, i, { live: offers.filter(o => o.state !== 'Closed'), closed: offers.filter(o => o.state === 'Closed') });
  });
}
const notListed = i => !i.live.length && i.total > 0;

function stockPage() {
  const st = state.stock || {};
  if (st.off) return [shopBar(null), empty('look', 'Stock needs inventory files on your server', 'docs/stock.md in the project says how to set them up.')];
  const d = stockData();
  if (!d) return [shopBar(null), empty('look', 'Reading your inventories')];
  const accounts = d.accounts.map(a => a.label);
  if (stockAcct !== 'All' && !accounts.includes(stockAcct)) stockAcct = 'All';
  const items = stockJoined(d);
  const unlisted = items.filter(notListed);
  const shown = stockShown === 'unlisted' ? unlisted : items.filter(i => i.live.length || i.total > 0);
  const low = stockLow(d, items);
  const inHead = accounts.length <= STOCK_ACCT_COLS && ['items', 'unlisted', 'low'].includes(stockShown);
  const lists = ['items', 'unlisted', 'low'].includes(stockShown);
  return [
    shopBar([
      lists ? searchBox({ 'data-stock-find': '1', type: 'search', value: stockFind, placeholder: 'Find an item', title: 'Ctrl+F', 'aria-label': 'Find an item' }) : null,
      lists && stockShown !== 'low' && accounts.length > 1 ? choice({ 'data-stock-acct': '1', 'aria-label': 'Account' }, [['All', 'All accounts'], ...accounts.map(a => [a, `Held by ${a}`])], stockAcct) : null,
      h('div', { class: 'end' },
        // The item table says each inventory's age over its own column.
        inHead ? null : h('span', { class: 'quiet' }, 'Read ', d.accounts.map((a, i) => [i ? ', ' : '', h('span', { class: stockStale(a) ? 'fall' : null }, `${a.label} ${stockAgo(a.updated)}`)])),
        h('button', { type: 'button', class: 'line', 'data-do': 'stockRead', title: 'Ask your server for the newest inventory now' }, 'Read again'))]),
    h('div', { class: 'scroll page-body stock' },
      stockShown === 'report' ? stockReport(st) : stockShown === 'low' ? stockLowTable(low, d.accounts) : stockShown === 'fix' ? stockFix(d, accounts) : stockTable(d, shown, accounts))];
}

// ---------- stock: what you hold, item by item ----------

const stockListed = i => i.live.reduce((n, o) => n + o.listed * Math.max(1, o.pack), 0);
const stockHere = i => stockAcct === 'All' ? i.total : i.held[stockAcct] || 0;
const STOCK_ACCT_COLS = 4;      // more accounts than this don't get a column each: one "Who has it" cell lists them
const stockCols = accounts => Object.assign({
  item: [i => i.title, 'text'],
  held: [i => i.total],
  value: [i => i.value ? i.value * stockHere(i) : null],
  listed: [i => i.live.length ? stockListed(i) : null],
}, ...accounts.map(a => ({ ['acct:' + a]: [i => i.held[a] || null] })));

const stockStale = a => !!a.updated && Date.now() / 1000 - a.updated > 6 * 3600;
const stockReadTip = a => stockStale(a) ? 'This inventory is old, so its numbers may be wrong' : `${a.items} different items`;

// An item's own picture. A blueprint shows the item it makes on blueprint blue. Without one: its first letter.
function itemPicture(title, coins) {
  const src = coins ? COIN : ((state.stock || {}).pictures || {})[title];
  if (!src) return h('span', { class: 'thumb letter', 'aria-hidden': 'true' }, (/[a-z0-9]/i.exec(title || '') || ['?'])[0].toUpperCase());
  return h('img', { class: 'thumb item' + (/ blueprint$/i.test(title) ? ' plan' : ''), src, alt: '', draggable: 'false' });
}

function stockTable(d, items, accounts) {
  const st = state.stock;
  const word = stockFind.trim().toLowerCase();
  const sorts = stockCols(accounts);
  const list = sortRows('stockItems', items.filter(i => (stockAcct === 'All' || i.held[stockAcct]) && (!word || i.title.toLowerCase().includes(word)))
    .sort((a, b) => stockHere(b) - stockHere(a)), sorts);
  const form = syncOppForm();
  const mine = form && form.tab === 'stock' ? form : null;
  const formKey = mine && (items.find(i => i.title === mine.held) || {}).key;
  const said = state.rivals && !mine && state.rivals.noteTab === 'stock' ? state.rivals.note : '';
  // What an item is worth in the game helps choose what to list; elsewhere it's one column too many.
  const worth = stockShown === 'unlisted';
  // One column per account, always in the same order, so a pile reads straight down.
  const apart = accounts.length <= STOCK_ACCT_COLS;
  const cols = ['item', 'held', ...(apart ? accounts.map(() => 'acct') : ['who']), ...(worth ? ['value'] : []), 'listed'];
  const rows = [];
  for (const i of list) {
    const open = stockOpen === i.key && i.live.length > 0;
    rows.push(stockItemRow(i, st, open, formKey === i.key, worth, apart ? accounts : null));
    if (open) rows.push(h('tr', { class: 'inner-row', 'data-key': 'in:' + i.key }, h('td', { colspan: cols.length }, h('div', { class: 'inner' }, stockOffers(d, i.live, accounts)))));
    if (formKey === i.key) rows.push(h('tr', { class: 'inner-row', 'data-key': 'new:' + i.key }, h('td', { colspan: cols.length }, oppNew(mine, true))));
  }
  return h('section', { class: 'sheet items stock-items' },
    said ? h('p', { class: 'insight', role: 'status' }, said) : null,
    mine && !list.some(i => i.key === formKey) ? oppNew(mine, true) : null,
    list.length ? h('table', {},
      h('colgroup', {}, cols.map(c => h('col', { class: 't-' + c }))),
      h('thead', {}, h('tr', {}, sortHead('stockItems', sorts, 'item', plural(list.length, 'item')),
        sortHead('stockItems', sorts, 'held', 'You hold', { class: 'n' }),
        apart ? d.accounts.map(a => stockAcctHead('stockItems', sorts, a)) : h('th', { scope: 'col', class: 'who' }, 'Who has it'),
        worth ? sortHead('stockItems', sorts, 'value', 'Game value', { class: 'n', title: 'What the game pays for all of them, not dollars' }) : null,
        sortHead('stockItems', sorts, 'listed', 'Listed', { class: 'n listed' }))),
      h('tbody', {}, rows))
      : word ? empty('look', `No item matches “${stockFind.trim()}”`) : stockShown === 'unlisted' ? empty('happy', 'Everything you hold has an offer') : empty('sleep', 'These accounts hold nothing yet'));
}

// ---------- stock: best sellers about to run out ----------

const LOW_DAYS = 5;        // a pile that lasts less than this, at the last 30 days' pace, is running low
const LOW_ORDERS = 2;      // one order in 30 days is no pace
const lowCols = accounts => Object.assign({
  item: [x => x.o.title, 'text'],
  sold: [x => x.o.soldUnits],
  held: [x => x.held],
  listed: [x => x.o.stockLive],
  price: [x => x.o.livePrice],
}, ...accounts.map(a => ({ ['acct:' + a.label]: [x => (x.each && x.each[a.label]) || null] })));

// Your offers that sell, with what is left on the offer and in your accounts. `short` = one of the two runs out soon.
const stockLow = (d, items) => stockRead(d, items).filter(x => x.o.sold >= LOW_ORDERS && x.o.soldUnits > 0 && (x.short || lowKept.has(x.o.id))).sort((a, b) => b.o.soldUnits - a.o.soldUnits);
function stockRead(d, items) {
  const read = {}, itemOf = {};
  for (const r of d.offers) read[r.offerId] = r;
  for (const i of items) for (const id of i.offers) itemOf[id] = i;
  return state.offers.map(o => {
    const r = read[o.id], i = itemOf[o.id], perDay = o.soldUnits / 30;
    const fill = r && r.matched && r.real !== null ? r.real : null;   // packs of this offer you could hand over
    const offerDays = (o.stockLive || 0) / perDay, heldDays = fill === null || r.unlimited ? null : fill / perDay;
    const offerLow = isClosed(o) || offerDays < LOW_DAYS, heldLow = heldDays !== null && heldDays < LOW_DAYS;
    // Per account in the same unit as You hold: items, or this offer's packs for coins.
    const each = !i ? null : !i.coins ? i.held : Object.fromEntries(Object.entries(i.held).map(([a, n]) => [a, Math.floor(n / Math.max(1, r ? r.pack : 1))]));
    return { o, r, each, fill, held: i && !i.coins ? i.total : fill, offerDays, heldDays, offerLow, heldLow, short: offerLow || heldLow };
  });
}

const lowDays = n => n < 1 ? 'less than a day' : plural(Math.round(n), 'day');
const lowShort = n => n < 1 ? '<1 day' : plural(Math.round(n), 'day');

// An account's column: its name to sort by, and how old its inventory is.
function stockAcctHead(table, sorts, a) {
  const head = sortHead(table, sorts, 'acct:' + a.label, a.label, { class: 'n' + (table === 'stockItems' && a.label === stockAcct ? ' on' : ''), title: stockReadTip(a) });
  head.append(h('small', { class: stockStale(a) ? 'fall' : null }, stockAgo(a.updated)));
  return head;
}

function stockLowTable(low, accounts) {
  const cols = lowCols(accounts), apart = accounts.length <= STOCK_ACCT_COLS;
  const word = stockFind.trim().toLowerCase();
  const list = sortRows('stockLow', low.filter(x => !word || x.o.title.toLowerCase().includes(word)), cols);
  const head = (col, label) => sortHead('stockLow', cols, col, label, { class: col === 'item' ? null : col === 'listed' || col === 'price' ? 'mid' : 'n' });
  return h('section', { class: 'sheet items stock-items stock-low' },
    h('p', { class: 'list-line' }, `What sells and lasts less than ${LOW_DAYS} days at the pace of the last 30. Change Listed right here.`),
    list.length ? h('table', { class: 'lined' },
      h('colgroup', {}, ['item', 'sold', 'held', ...(apart ? accounts.map(() => 'acct') : ['who']), 'listed', 'price'].map(c => h('col', { class: 'l-' + c }))),
      h('thead', {}, h('tr', {}, head('item', 'Item'), head('sold', 'Sold 30\u00a0d'),
        head('held', 'You hold'), apart ? accounts.map(a => stockAcctHead('stockLow', cols, a)) : h('th', { scope: 'col', class: 'who' }, 'Who has it'), head('listed', 'Listed'), head('price', 'Price'))),
      h('tbody', {}, list.flatMap(x => stockLowRow(x, apart ? accounts : null))))
      : word ? empty('look', `No item matches “${stockFind.trim()}”`) : empty('happy', 'Nothing that sells is running low'));
}

function stockLowRow(x, columns) {
  const { o, r } = x, n = v => v.toLocaleString('en-US'), closed = isClosed(o);
  const rule = ((autoData() || {}).rules || {})[o.id], auto = !!(rule && rule.on) && o.currency === 'USD' && o.category !== 'Currency';
  const draft = Number(o.stockDraft), drafted = o.pendingStock && draft > 0;
  const pickPrice = closed && (!auto || o.askOpen);
  const make = r && r.from && r.from.craft + r.from.buy > 0 ? r.from : null;
  const why = [x.offerLow ? closed ? 'Closed' : o.stockLive ? `Offer lasts ${lowDays(x.offerDays)}` : 'Offer is empty' : null,
    o.stateText === 'Paused' ? 'Paused' : null,
    x.heldLow ? x.fill ? `You hold ${lowDays(x.heldDays)} of sales` : 'You hold none' : null].filter(Boolean);
  // The same on one line: what is listed, then what you hold.
  const brief = [o.stateText === 'Paused' ? 'Paused' : x.offerLow ? closed ? 'Closed' : o.stockLive ? `Listed ${lowShort(x.offerDays)}` : 'Offer is empty' : null,
    x.heldLow ? x.fill ? `held ${lowShort(x.heldDays)}` : 'none held' : null].filter(Boolean).map((t, i) => i ? t : t[0].toUpperCase() + t.slice(1));
  // What a change of yours is doing stands in the line under the name, so the row keeps its height. A refusal and a
  // question of price get a full line below, like on Offers.
  const mine = o.parked ? "Sends when you're online" : lowKept.has(o.id) && !o.unsaved && !o.askOpen ? o.note : '';
  const agree = pickPrice && drafted && !o.parked && !o.unsaved && !mine;
  const width = 5 + (columns ? columns.length : 1);
  return [h('tr', { 'data-key': 'low:' + o.id, 'data-id': o.id, class: o.unsaved ? 'unsaved' : null },
    h('td', {}, h('div', { class: 'low-item' }, h('button', { type: 'button', class: 'it stock-name', 'data-do': 'openOffer', 'data-offer': o.id, title: o.title }, picture(o, 'thumb'),
      h('span', { class: 'low-name' }, h('b', { title: o.title }, nameOf(o.title)), h('small', { class: mine ? 'doing' : null, title: mine || why.join('. ') || null, role: mine ? 'status' : null }, mine || brief.join(', ') || 'Enough for now'))),
      mine && o.pendingStock ? h('button', { type: 'button', class: 'line small', 'data-do': 'discard' }, o.parked ? 'Discard' : 'Stop') : null)),
    h('td', { class: 'n' }, h('b', {}, n(o.soldUnits)), h('span', { class: 'sub' }, plural(o.sold, 'order'))),
    h('td', { class: 'n' + (x.heldLow ? ' bad' : '') }, x.held === null || x.held === undefined ? h('span', { class: 'quiet', title: 'No inventory item is tied to this offer. See Needs fixing' }, '-') : n(x.held),
      make ? h('span', { class: 'sub', title: [make.craft ? `${n(make.craft)} to craft` : '', make.buy ? `${n(make.buy)} to buy` : ''].filter(Boolean).join(', ') }, make.craft && make.buy ? `+ ${n(make.craft + make.buy)} to make` : make.craft ? `+ ${n(make.craft)} to craft` : `+ ${n(make.buy)} to buy`) : null),
    columns ? columns.map(a => { const v = x.each && x.each[a.label]; return h('td', { class: 'n acct' + (v ? '' : ' nil') }, v ? n(v) : '-'); })
      : h('td', { class: 'who' }, stockOwners(x.each || {})),
    h('td', { class: 'mid low-stock' }, quick(o, 'stock', 'Stock', o.stockDraft, o.pendingStock),
      x.fill !== null && r && !r.unlimited && draft > x.fill ? h('span', { class: 'sub fall' }, x.fill ? `You can fill ${n(x.fill)}` : 'You hold none') : null),
    h('td', { class: 'mid low-price' }, pickPrice ? quick(o, 'price', 'Price', o.priceDraft, o.pendingPrice) : '$' + (o.livePrice >= 0.01 ? o.livePrice.toFixed(2) : fit(o.livePrice)),
      auto && !pickPrice ? h('span', { class: 'sub' }, closed ? 'Set when it opens' : 'Auto price') : null)),
  o.unsaved ? unsavedLine(o, width)
    : agree ? h('tr', { class: 'low-say', 'data-key': 'say:' + o.id, 'data-id': o.id }, h('td', { colspan: width }, h('div', { class: 'why', role: 'status' },
      h('span', {}, o.askOpen && o.note || 'Check the price, then open it.'),
      h('button', { type: 'button', class: 'solid small', 'data-do': 'lowOpen' }, `Open at $${o.priceDraft}`), h('button', { type: 'button', class: 'line small', 'data-do': 'discard' }, 'Discard')))) : null].filter(Boolean);
}

function stockOwners(held) {
  const own = Object.entries(held).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
  return own.length ? own.map(([label, units]) => h('span', { class: 'own' + (label === stockAcct ? ' on' : '') }, h('span', {}, label), ' ', h('b', {}, units.toLocaleString('en-US')))) : h('span', { class: 'quiet' }, 'Nobody');
}

function stockItemRow(i, st, open, filling, worth, columns) {
  const n = v => v.toLocaleString('en-US');
  const make = i.live.map(o => o.from).find(f => f && (f.buy || f.craft));
  const over = i.live.some(o => o.over);
  const shop = i.live.some(o => o.unlimited);
  const paused = i.live.length > 0 && i.live.every(o => o.state === 'Paused');
  const note = st.noteFor === 'item:' + i.title && st.note;
  const name = [itemPicture(i.title, i.coins), h('b', { title: i.title }, i.title)];
  return h('tr', Object.assign({ 'data-key': i.key }, i.live.length ? { class: 'link' + (open ? ' open' : ''), 'data-do': 'stockOpen', 'data-id': i.key, title: open ? null : 'Show its offers' } : filling ? { class: 'open' } : {}),
    h('td', {}, i.live.length ? h('button', { type: 'button', class: 'it stock-name', 'data-do': 'stockOpen', 'data-id': i.key, 'aria-expanded': String(open) }, name) : h('div', { class: 'it' }, name)),
    h('td', { class: 'n' }, h('b', { class: 'tot' }, n(i.total)),
      make ? h('span', { class: 'sub' }, '+ ' + [make.craft ? `${n(make.craft)} to craft` : '', make.buy ? `${n(make.buy)} to buy` : ''].filter(Boolean).join(', ')) : null),
    columns ? columns.map(a => h('td', { class: 'n acct' + (i.held[a] ? '' : ' nil') + (a === stockAcct ? ' on' : '') }, i.held[a] ? n(i.held[a]) : '-'))
      : h('td', { class: 'who' }, stockOwners(i.held)),
    worth ? h('td', { class: 'n quiet' }, i.value ? n(i.value * stockHere(i)) : '-') : null,
    h('td', { class: 'n listed' + (over ? ' bad' : '') }, i.live.length ? h('span', { class: 'on-sale' },
      shop ? h('span', { class: 'pill quiet shop', title: 'Bought in the game shop when an order comes, so a high stock is fine' }, 'shop') : null,
      paused ? h('span', { class: 'pill' }, 'paused') : null, over ? h('span', { class: 'pill warn', title: 'You list more than you hold' }, 'too many') : null,
      h('b', {}, n(stockListed(i))), ico('right')) : stockAction(i, st, filling),
      note ? h('div', { class: 'stock-note', role: 'status' }, note) : null));
}

function stockAction(i, st, filling) {
  if (i.live.length) return null;
  if (filling) return h('span', { class: 'quiet' }, 'Filling in');
  if ((st.made || []).includes(i.key)) return h('span', { class: 'pill up', title: 'It shows as listed after the server’s next read' }, 'Just listed');
  const closed = i.closed.find(o => state.offers.some(x => x.id === o.offerId));
  if (closed) return h('button', { type: 'button', class: 'line small', 'data-do': 'openOffer', 'data-offer': closed.offerId, title: 'You have a closed offer for it: set its price and stock to list it again' }, 'Reopen');
  if (i.coins) return null;
  return h('button', { type: 'button', class: 'line small', 'data-do': 'stockDraft', 'data-name': i.title, 'data-quantity': String(i.free || i.total), 'aria-label': `Add an offer for ${i.title}` }, 'Add offer');
}

// ---------- stock: what needs a fix ----------

function stockFix(d, accounts) {
  const st = state.stock;
  const over = stockLive(d).filter(r => r.over), loose = stockLive(d).filter(r => !r.matched);
  if (!stockOverCount()) return h('section', { class: 'sheet' }, empty('happy', 'Nothing to fix', 'You hold everything you list, and every offer knows its item.'));
  const block = (title, tip, list) => list.length ? h('section', { class: 'sheet items stock-offers' },
    sheetHead(title, h('span', { class: 'count' }, list.length)), h('p', { class: 'hint' }, tip), stockOffers(d, list, accounts)) : null;
  return [
    h('datalist', { id: 'stockNames' }, (d.names || []).map(n => h('option', { value: n }))),
    st.note && !st.noteFor ? h('p', { class: 'insight', role: 'status' }, st.note) : null,
    block('Listed more than you hold', 'Lower the stock on the offer, or refill the account. Click an offer to open it.', over),
    stockShared(d),
    block('Not matched', 'SellerDesk can’t tell which item these offers sell. Pick it once and it keeps the link.', loose)];
}

// ---------- stock: gained and lost over a range ----------

const localInput = ms => {
  const t = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
  return t.toISOString().slice(0, 16);
};

function stockRangeTimes() {
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const midnight = day.getTime(), now = Date.now();
  switch (stockRange.preset) {
    case 'today': return [midnight, now];
    case 'yesterday': return [midnight - 86400000, midnight];
    case 'week': return [now - 7 * 86400000, now];
    case 'month': return [now - 30 * 86400000, now];
    default: return [new Date(stockRange.from).getTime(), new Date(stockRange.to).getTime()];
  }
}

function askStockReport() {
  const [from, to] = stockRangeTimes();
  if (!(to > from)) return;
  send('stockReport', { from: Math.floor(from / 1000), to: Math.floor(to / 1000) });
}

const gameValue = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(Math.round(n)).toLocaleString('en-US');

function stockReport(st) {
  const rep = st.report;
  const [from, to] = stockRangeTimes();
  const bad = !(to > from);
  const range = h('div', { class: 'range' },
    segment('Range', [['today', 'Today'], ['yesterday', 'Yesterday'], ['week', '7 days'], ['month', '30 days'], ['custom', 'Pick dates']], stockRange.preset, 'stockPreset'),
    stockRange.preset === 'custom' ? [
      h('label', { class: 'inline' }, 'From', h('input', { type: 'datetime-local', 'data-stock-range': 'from', 'data-key': 'stockfrom', value: stockRange.from })),
      h('label', { class: 'inline' }, 'To', h('input', { type: 'datetime-local', 'data-stock-range': 'to', 'data-key': 'stockto', value: stockRange.to })),
      h('button', { type: 'button', class: 'go', 'data-do': 'stockReportGo' }, 'Show')] : null);
  if (bad && stockRange.preset === 'custom') return [range, h('p', { class: 'note bad' }, 'From must be before To.')];
  if (st.reportNote) return [range, h('p', { class: 'note bad', role: 'status' }, st.reportNote)];
  if (!rep) return [range, empty('look', 'Reading the report')];
  const blocks = [rep.all, ...rep.accounts];
  const shown = blocks.find(b => b.label === stockWho) || rep.all;
  const since = rep.first ? `History starts ${new Date(rep.first * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}.` : 'No history yet: it starts with the next inventory change.';
  const note = rep.first && rep.first > rep.from ? h('p', { class: 'insight' }, since + ' Changes before that are not counted.') : null;
  return [range, note,
    // Each block is both the figure and the way to its list.
    h('div', { class: 'whos', role: 'tablist', 'aria-label': 'Account' }, blocks.map(b => h('button', { type: 'button', role: 'tab', class: 'who-block', 'data-key': 'w' + b.label, 'data-do': 'stockWho', 'data-value': b.label, 'aria-selected': String(b.label === shown.label) },
      h('span', {}, b.label === 'All' ? 'All accounts' : b.label), h('b', { class: b.netValue < 0 ? 'fall' : null }, gameValue(b.netValue)),
      h('small', {}, `Items ${gameValue(b.gainedValue - b.lostValue)}, coins ${gameValue(b.coins)}`)))),
    h('p', { class: 'hint' }, shown.label === 'All'
      ? 'Items you moved between your own accounts cancel out. Values are what the game pays, not dollars.'
      : `${plural(shown.changes, 'inventory change')} in this range. Values are what the game pays, not dollars.`),
    shown.items.length ? h('section', { class: 'sheet items stock-report' },
      h('table', {},
        h('colgroup', {}, ['item', 'num', 'num', 'num', 'val', 'val'].map(c => h('col', { class: 'g-' + c }))),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Item'), ['Gained', 'Lost', 'Net', 'Value each', 'Net value'].map(t => h('th', { scope: 'col', class: 'n' }, t)))),
        h('tbody', {}, shown.items.map(r => h('tr', { 'data-key': 'rep:' + r.title },
          h('td', {}, h('div', { class: 'it' }, itemPicture(r.title), h('b', {}, r.title))),
          h('td', { class: 'n' }, r.gained || '-'), h('td', { class: 'n' }, r.lost || '-'),
          h('td', { class: 'n' + (r.net < 0 ? ' fall' : '') }, gameValue(r.net)),
          h('td', { class: 'n quiet' }, (r.value || 0).toLocaleString('en-US')),
          h('td', { class: 'n' + (r.netValue < 0 ? ' fall' : '') }, gameValue(r.netValue)))))))
      : h('section', { class: 'sheet' }, empty('sleep', shown.coins ? 'Only coins changed in this range' : 'Nothing changed in this range'))];
}

// Offers next to what you hold: the inside of an open item, and the lists under Needs fixing.
function stockOffers(d, list, accounts) {
  const st = state.stock;
  // Which shared materials each item runs short of together with other offers.
  const shares = {};
  for (const g of d.shared || []) for (const name of g.offers) (shares[name] = shares[name] || []).push(g.resource);
  const packs = (r, n) => Math.floor(Math.max(0, n || 0) / Math.max(1, r.pack));
  return h('table', {},
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Offer'),
      h('th', { scope: 'col', class: 'n s-listed', title: 'Stock on Eldorado' }, 'Listed'),
      h('th', { scope: 'col', class: 'n s-hold', title: 'What all accounts hold, less open orders, plus what they can craft or buy, in this offer\'s packs' }, 'You can fill'),
      accounts.map(a => h('th', { scope: 'col', class: 'n s-acct', title: 'Packs free on this account, then + the packs it can craft or buy' }, a)),
      h('th', { scope: 'col', class: 's-item' }, 'Item'))),
    h('tbody', {}, list.map(r => h('tr', { 'data-key': r.offerId },
      h('td', {}, h('button', { type: 'button', class: 'it stock-name', 'data-do': 'openOffer', 'data-offer': r.offerId, title: r.title }, r.picture ? picture(r, 'thumb') : itemPicture(r.item || r.title), h('b', {}, r.title.split(' | ')[0]))),
      h('td', { class: 'n' }, r.unlimited ? h('span', { class: 'pill quiet shop', title: 'Bought in the game shop when an order comes, with no daily limit, so a high stock here is fine and never counts as over' }, 'shop') : null,
        Number(r.listed).toLocaleString('en-US')),
      h('td', { class: 'n' + (r.over ? ' bad' : '') }, r.real === null ? '' : r.real.toLocaleString('en-US'),
        r.pack > 1 && r.real !== null ? h('small', { class: 'quiet' }, ` ×${r.pack}`) : null, stockMadeLine(r)),
      accounts.map(a => {
        const more = packs(r, (r.make || {})[a]);
        return h('td', { class: 'n quiet' }, r.matched ? [String(packs(r, (r.free || {})[a])), more ? h('small', { title: 'Packs this account can craft or buy' }, ` +${more}`) : null] : '');
      }),
      h('td', { class: 'stock-item' }, stockLinkCell(r, st, shares[r.item] || shares[r.title] || []))))));
}

// Under You hold, when part of it is made on demand: "items: 2 held + 13 to craft".
function stockMadeLine(r) {
  const f = r.from;
  if (!f || !(f.buy || f.craft)) return null;
  const parts = [`${f.held} held`, f.craft ? `${f.craft} to craft` : '', f.buy ? `${f.buy} to buy` : ''].filter(Boolean).join(' + ');
  return h('span', { class: 'sub' }, (r.pack > 1 ? 'items: ' : '') + parts);
}

const SHARED_SHOWN = 5;      // groups in the card before the rest fold into one line
const SHARED_OFFERS = 4;     // offer names per group before "+N more"

// Materials or coins that several offers lean on, when all of them together can't be filled.
function stockShared(d) {
  const groups = d.shared || [];
  if (!groups.length) return null;
  const amount = (g, n) => g.coins ? n.toLocaleString('en-US') : n;
  const offers = g => g.offers.length > SHARED_OFFERS
    ? h('span', { title: g.offers.join(', ') }, `${g.offers.slice(0, SHARED_OFFERS).join(', ')} +${g.offers.length - SHARED_OFFERS} more`)
    : g.offers.join(', ');
  const rest = groups.slice(SHARED_SHOWN);
  return h('section', { class: 'sheet stock-shared' },
    h('header', {}, h('h3', {}, 'Shared materials'), h('span', {}, `${plural(groups.length, 'material')} short`)),
    h('p', { class: 'hint' }, 'These offers craft or buy from the same pile. Each one alone is covered, but not all of them at once.'),
    h('ul', {}, groups.slice(0, SHARED_SHOWN).map(g => h('li', { 'data-key': 'shared:' + g.resource },
      itemPicture(g.resource, g.coins),
      h('div', {}, h('b', {}, g.resource), h('span', { class: 'quiet' }, `: ${amount(g, g.need)} needed, ${amount(g, g.have)} held`),
        ' ', h('span', { class: 'pill warn' }, `short ${amount(g, g.need - g.have)}`)),
      h('small', {}, offers(g))))),
    rest.length ? h('p', { class: 'hint' }, `Also short: ${rest.map(g => g.resource).join(', ')}.`) : null);
}

function stockLinkCell(r, st, shares) {
  const note = st.noteFor === r.offerId && st.note ? h('div', { class: 'quiet stock-note', role: 'status' }, st.note) : null;
  // The material's own offer reads "needed for crafts"; an offer made from it reads "shares Copper Coil".
  const own = (shares || []).filter(s => s.toLowerCase() === (r.item || '').toLowerCase());
  const others = (shares || []).filter(s => !own.includes(s));
  const shared = (shares || []).length ? [
    own.length ? h('span', { class: 'pill warn', title: 'Other offers craft from this item, and with this offer they need more than you hold. See Needs fixing.' }, 'needed for crafts') : null,
    others.length ? h('span', { class: 'pill warn', title: 'This offer and others craft or buy from the same pile, and together they need more than you hold. See Needs fixing.' }, `shares ${others.join(', ')}`) : null,
  ] : null;
  if (shared && !r.linked) return h('span', { class: 'shared-item' }, h('span', { class: 'quiet' }, r.item), ' ', shared, note);
  if (r.linked) return h('span', {}, h('span', { class: 'pill', title: 'You linked it by hand' }, (r.linkedTo || []).join(' + ') || 'Linked by you'), ' ',
    h('button', { type: 'button', class: 'line small', 'data-do': 'stockUnlink', 'data-id': r.offerId, disabled: st.busy, title: 'Go back to matching by the item name' }, 'Unlink'),
    shared ? [' ', shared] : null, note);
  if (r.matched) return h('span', { class: 'quiet' }, r.item, note);
  return h('span', {}, h('input', { class: 'cost', list: 'stockNames', 'data-stock-link': r.offerId, 'data-key': 'stocklink:' + r.offerId,
    placeholder: 'Pick the inventory item', autocomplete: 'off', spellcheck: 'false', disabled: st.busy,
    title: 'The item in your game accounts this offer sells. Coins for coin offers.' }), note);
}

const PAGES = { home: homePage, offers: offersPage, orders: ordersPage, requests: requestsPage, rivals: rivalsPage, sales: salesPage, customers: customersPage, finance: financePage, insights: insightsPage, stock: stockPage };

let sentTab = null;

function draw() {
  document.body.dataset.theme = state.theme;
  if (state.theme !== 'light') store(DARK_STORE, state.theme);
  if (state.finance) settlePending();
  lastIn[groupOf(tab)[0]] = tab;
  // The app reads requests faster while that tab is open, so it hears of every way the tab changes.
  if (tab !== sentTab) {
    sentTab = tab;
    send('tab', { value: tab });
  }
  const [nav, foot] = rail();
  const next = h('div', { id: 'app' }, h('div', { class: 'shell' }, nav, h('div', { class: 'ticket-slot' }, ticket(state.order)), foot,
    h('main', { class: 'main' }, pageHead(), h('div', { class: 'strips' }, strips()), h('div', { class: 'page p-' + tab, 'data-key': 'page-' + tab }, PAGES[tab]()))), undoToast() || checkToast());
  holdOld(next);
  morph(document.getElementById('app'), next);
  // The page's security policy refuses style attributes, but not styles set from script.
  for (const node of document.querySelectorAll('[data-height]')) node.style.height = node.dataset.height + '%';
  for (const node of document.querySelectorAll('[data-width]')) node.style.width = node.dataset.width + '%';
  for (const node of document.querySelectorAll('[data-min]')) node.style.minHeight = node.dataset.min + 'px';
  for (const node of document.querySelectorAll('[data-left]')) node.style.left = node.dataset.left + '%';
  fitFixRows();
  fitTeam();
  placeGiveMenu();
  tick();
}

// Check now: the click shows at once, then the host says when a read that began after it has ended.
const CHECK_SHOWN = 6000;
let checkAsked = 0;          // the click the host hasn't answered yet
let checkHidden = 0;         // the finished read whose line was closed
const checkState = () => state.refresh || {};
const checking = () => !!checkState().busy || checkAsked > 0;
const checkOver = () => !checking() && checkState().done > checkHidden && Date.now() - checkState().done < CHECK_SHOWN;

function checkToast() {
  if (checking()) {
    return h('div', { class: 'toast', role: 'status', 'data-key': 'check' }, h('span', { class: 'turning', 'aria-hidden': 'true' }, ico('refresh')), h('span', {}, 'Reading your offers, orders and prices'));
  }
  if (!checkOver()) return null;
  const failed = checkState().failed;
  return h('div', { class: failed ? 'toast bad' : 'toast', role: 'status', 'data-key': 'check' },
    failed ? warn() : ico('ok'),
    h('span', {}, failed ? `Couldn't check. ${failed}` : state.checked ? `Offers and orders are up to date. Prices are from ${ago(state.checked)} ago.` : 'Offers and orders are up to date.'),
    h('button', { type: 'button', class: 'x', 'data-do': 'checkClose', 'aria-label': 'Close' }, cross()));
}

// After a one-click give: what went where, with Undo, for ten seconds. A failed save shows its reason instead.
function undoToast() {
  const u = financeUndo;
  if (!u || Date.now() > u.until) return null;
  const f = state.finance || {};
  if (f.busy) u.sawBusy = true;
  // Done once the app's write queue was seen busy and is idle again (or never got busy: refused at once).
  const done = !f.busy && (u.sawBusy || Date.now() - (u.until - 10000) > 3000);
  const failed = done && !!f.note && !DONE_NOTE.test(f.note);
  return h('div', { class: failed ? 'toast bad' : 'toast', role: 'status', 'data-key': 'toast' },
    h('span', {}, failed ? f.note : (done ? 'Saved: ' : 'Saving: ') + u.text),
    failed ? null : h('button', { type: 'button', class: 'line', 'data-do': 'financeUndo' }, 'Undo'),
    h('button', { type: 'button', class: 'x', 'data-do': 'financeUndoClose', 'aria-label': 'Close' }, cross()));
}

// Only the clocks and ages change each second, so they skip the redraw.
function tick() {
  // The pending gives and the Undo toast both run out on the clock, which needs a redraw.
  const pending = Object.keys(assignPending).length;
  if (state.finance && pending) settlePending();
  // A tick on Team whose save failed goes back when its time is up.
  if (Object.values(teamWant).some(w => Date.now() - w.at > 4000) && state.team && !state.team.busy) return draw();
  const checkLine = document.querySelector('.toast[data-key=check]');
  if (checkLine && !checking() && !checkOver()) return draw();
  if ((pending && Object.keys(assignPending).length !== pending) || (financeUndo && Date.now() > financeUndo.until)) {
    if (financeUndo && Date.now() > financeUndo.until) financeUndo = null;
    draw();
    return;
  }
  for (const node of document.querySelectorAll('[data-ago]')) node.textContent = agoText();
  for (const node of document.querySelectorAll('[data-due]')) {
    const order = state.orders.find(o => o.id === node.dataset.due);
    if (order) node.textContent = clock(order);
  }
  if (!state.order) return;
  const slip = document.querySelector('.ticket');
  if (slip && slip.dataset.mood !== orderMood(state.order)) return draw();   // the parcel's face follows the clock
  for (const node of document.querySelectorAll('[data-clock]')) node.textContent = clock(state.order);
  for (const node of document.querySelectorAll('[data-fuse]')) node.setAttribute('width', Math.round(fuseShare(state.order) * 1000));
}

// ---------- input ----------

function editMessage(node, kind) {
  const price = node.dataset.edit === 'price';
  return [(kind === 'typed' ? (price ? 'typedPrice' : 'typedStock') : price ? 'enterPrice' : 'enterStock'), { id: rowOf(node), text: node.value, ...lowEdit(node, price) }];
}

// A stock edit on Running low also puts a closed offer back on sale; the app needs to know it came from there.
function lowEdit(node, price) {
  if (!node.closest('.stock-low')) return {};
  lowKept.add(rowOf(node));
  return price ? {} : { low: '1' };
}

// Gives every unit still unassigned on these orders to one person and saves, with one Undo for all of them.
function giveOrders(list, person) {
  if (stale('finance') || stale('orders')) return;   // the number keys come here past the switched-off buttons
  const items = [];
  let text = '';
  for (const o of list) {
    const l = ledgerOrder(o.id), before = l ? l.shares.map(s => ({ person: s.person, units: s.units })) : [], shares = {};
    for (const s of before) shares[s.person] = (shares[s.person] || 0) + s.units;
    const left = roundUnits(o.quantity - Object.values(shares).reduce((a, n) => a + n, 0));
    if (left <= UNIT_EPS || assignPending[o.id]) continue;
    shares[person] = roundUnits((shares[person] || 0) + left);
    send('assign', { order: o.id, changed: changedOf(l), shares: Object.entries(shares).map(([id, units]) => ({ person: id, units })) });
    delete assignDraft[o.id];
    delete draftSeen[o.id];
    delete shareAdded[o.id];
    financeMarks.delete(o.id);
    assignPending[o.id] = Date.now();
    items.push({ order: o.id, shares: before });
    text = `${fmtUnits(left)} × ${nameOf(o.title)}`;
  }
  if (!items.length) return;
  financeUndo = { text: `${items.length > 1 ? `${items.length} orders` : text} to ${personName(person)}`, items, until: Date.now() + 10000 };
  draw();
}

const CLICKS = {
  refresh() {
    if (checking()) return;
    checkAsked = Date.now();
    send('refresh', {});
    draw();
  },
  checkClose() {
    checkHidden = checkState().done;
    draw();
  },
  closeSide() {
    closeSide();
  },
  tab(target) {
    tab = target.dataset.value;
    ordersAsked = false;
    bulk = null;
    draw();
  },
  open(target) {
    const key = target.dataset.value;
    if (opened.has(key)) opened.delete(key); else opened.add(key);
    if (key === 'extend' && !opened.has(key)) asking = null;
    draw();
  },
  menu(target) {
    menu = menu === target.dataset.value ? null : target.dataset.value;
    draw();
  },
  offerTab(target) {
    const body = target.closest('.aside-body'), top = body.scrollTop;
    offerTab = target.dataset.value;
    tabRoom = { id: null, px: 0 };
    draw();
    const room = body.querySelector('.tab-body'), above = room.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    const px = Math.ceil(top + body.clientHeight - above - parseFloat(getComputedStyle(body).paddingBottom));
    if (top > 0 && px > room.offsetHeight) {
      tabRoom = { id: selected, px };
      draw();
    }
    body.scrollTop = top;
  },
  moreColumns() {
    moreColumns = !moreColumns;
    store(COLUMN_STORE, moreColumns);
    draw();
  },
  openOrderHere(target) {
    tab = 'orders';
    ordersShown = 'open';
    ordersAsked = true;
    orderFilter = '';
    pickedOrder = target.dataset.order;
    asking = null;
    draw();
  },
  view(target) {
    tab = 'offers';
    view = target.dataset.value;
    draw();
  },
  oppView(target) {
    oppShown = target.dataset.value;
    oppAll = false;
    oppRemoving = null;
    draw();
  },
  draftAdd: target => send('draftAdd', { key: target.dataset.key, name: target.dataset.name, offer: target.dataset.offer }),
  draftRemove: target => send('draftRemove', { key: target.dataset.key }),
  oppAll() {
    oppAll = true;
    draw();
  },
  oppAdd() {
    if (!oppName.trim()) return;
    send('rivAdd', { name: oppName.trim() });
    oppName = '';
    draw();
  },
  oppRestore: target => send('rivAdd', { name: target.dataset.name }),
  oppDraft: target => send('rivDraft', { key: target.dataset.key, name: target.dataset.name, kind: target.dataset.kind, price: target.dataset.price }),
  oppCancel() {
    oppForm = null;
    if (state.rivals) state.rivals.draft = null;   // until the window's own state says the same
    send('rivDraftClear', {});
    draw();
  },
  oppCreate: () => createOffer('rivCreate'),
  stockCreate: () => createOffer('stockCreate'),
  stockSave() {
    if (!oppForm) return;
    editing = null;
    send('stockSave', { title: oppForm.title, description: oppForm.description, price: String(oppForm.price), quantity: String(oppForm.quantity), stamp: oppForm.stamp });
  },
  stockDraft: target => {
    stockOpen = null;
    send('stockDraft', { name: target.dataset.name, quantity: target.dataset.quantity });
  },
  stockOpen(target) {
    stockOpen = stockOpen === target.dataset.id ? null : target.dataset.id;
    draw();
  },
  oppRemoveAsk(target) {
    oppRemoving = target.dataset.id;
    draw();
  },
  oppRemove(target) {
    oppRemoving = null;
    send('rivRemove', { id: target.dataset.id });
  },
  oppStar: target => send('rivStar', { id: target.dataset.id, on: target.dataset.on }),
  stockShown(target) {
    tab = 'stock';
    bulk = null;
    menu = null;
    stockShown = target.dataset.value;
    lowKept = new Set();
    if (stockShown === 'report') askStockReport();
    draw();
  },
  stockPreset(target) {
    const [from, to] = stockRangeTimes();
    stockRange.preset = target.dataset.value;
    if (stockRange.preset === 'custom' && !(new Date(stockRange.to) > new Date(stockRange.from))) {
      stockRange.from = localInput(from);
      stockRange.to = localInput(to);
    }
    if (stockRange.preset !== 'custom') askStockReport();
    draw();
  },
  stockReportGo() {
    askStockReport();
    draw();
  },
  stockWho(target) {
    stockWho = target.dataset.value;
    draw();
  },
  stockRead: () => send('stockRead', {}),
  stockUnlink: target => send('stockLink', { offer: target.dataset.id, items: [] }),
  sellersOrder(target) {
    sellersOrder = target.dataset.value;
    sellersShown = SELLERS_FIRST;
    draw();
  },
  sellersMore(target) {
    sellersShown += SELLERS_STEP;
    const list = state.sellers && state.sellers.lists[sellersOrder];
    if (list && list.more && list.rows.length < sellersShown) send('sellers', { offer: target.dataset.id, order: sellersOrder, more: '1' });
    draw();
  },
  autoToggle: target => send('autoSet', { offer: target.dataset.id, title: target.dataset.title, field: 'on', value: target.dataset.on }),
  teamGive: target => teamSet([target.dataset.id], target.dataset.member, target.dataset.on === '1'),
  teamGiveMany(target) {
    const on = target.dataset.on === '1', m = crew().find(x => String(x.id) === target.dataset.member);
    if (m) teamSet([...teamMarks].filter(id => deliverers(id).includes(m) !== on), target.dataset.member, on);
  },
  teamClear() {
    teamMarks.clear();
    draw();
  },
  teamShow(target) {
    teamReset(target.dataset.value);
    draw();
  },
  teamMembers() {
    teamMembers = !teamMembers;
    if (teamMembers) financePick = null;
    draw();
  },
  oppShopSales(target) {
    oppOpen = oppOpen === target.dataset.id ? null : target.dataset.id;
    draw();
  },
  oppOpenShop: target => send('openUrl', { url: 'https://www.eldorado.gg/users/' + encodeURIComponent(target.dataset.name) + '/shop' }),
  marketShown(target) {
    marketShown = target.dataset.value;
    draw();
  },
  handoverView() {
    tab = 'orders';
    ordersShown = 'handover';
    ordersAsked = true;
    asking = null;
    draw();
  },
  handoverDone(target) {
    send('handoverDone', { id: target.dataset.id });
  },
  ordersShown(target) {
    ordersAsked = true;
    ordersShown = target.dataset.value;
    asking = null;
    draw();
  },
  pick(target) {
    if (target.dataset.id !== selected) drag = null;
    selected = target.dataset.id;
    sellersAsked = '';   // a click asks again; the app reads only when its copy is over a minute old
    draw();
  },
  pickOrder(target) {
    pickedOrder = target.dataset.order;
    asking = null;
    draw();
  },
  step(target) {
    editing = null;
    send(target.dataset.field === 'price' ? 'stepPrice' : 'stepStock', { id: rowOf(target), dir: +target.dataset.dir, ...lowEdit(target, target.dataset.field === 'price') });
  },
  flipTheme: () => send('theme', { value: state.theme === 'light' ? stored(DARK_STORE) || 'dark' : 'light' }),   // back to the dark colour you had
  sortFlip: () => setOfferSort({ value: state.sort, descending: !state.descending }),
  // Heading clicks: first click most first (A to Z for words), second turns it round, third clears it.
  tableSort(target) {
    const { table, col } = target.dataset;
    const first = !target.dataset.text;
    const s = tableSorts[table];
    if (!s || s.col !== col) tableSorts[table] = { col, desc: first };
    else if (s.desc === first) s.desc = !first;
    else delete tableSorts[table];
    store(SORT_STORE, tableSorts);
    draw();
  },
  offerSort(target) {
    const col = target.dataset.col;
    const first = col !== 'name';
    if (state.sort !== col) setOfferSort({ value: col, descending: first });
    else if (!!state.descending === first) setOfferSort({ value: col, descending: !first });
    else setOfferSort({ value: 'attention', descending: false });
  },
  lowOpen: target => send('reopen', { id: rowOf(target) }),
  retry: target => send('retry', { id: rowOf(target) }),
  discard: target => send('cancel', { id: rowOf(target) }),
  retryAll: () => send('retryAll', {}),
  useSuggested(target) {
    send('enterPrice', { id: rowOf(target), text: target.dataset.value });
  },
  // Types the suggested price into the row's own box: it goes out like a typed one, so Esc still cancels it.
  priceTip(target) {
    const id = rowOf(target), box = target.closest('tr').querySelector('[data-edit=price]');
    if (box) {
      box.focus();
      box.value = target.dataset.value;
    }
    send('typedPrice', { id, text: target.dataset.value });
  },
  dragSave() {
    if (drag) send('enterPrice', { id: drag.id, text: String(drag.price) });
    drag = null;
    draw();
  },
  updateNotes() {
    updateNotes = !updateNotes;
    draw();
  },
  dragCancel() {
    drag = null;
    draw();
  },
  financeShown(target) {
    financeSettled = true;
    financeShown = target.dataset.value;
    teamReset('all');
    teamFind = '';
    teamMembers = false;
    financePick = financeSplit = null;
    financeMarks.clear();
    feeDraft = null;
    draw();
  },
  addFee() {
    draftFees().push({ id: 'f' + Date.now().toString(36), name: '', items: '0', currency: '0' });
    draw();
  },
  removeFee(target) {
    draftFees().splice(Number(target.dataset.value), 1);
    draw();
  },
  saveFees() {
    const rows = draftFees();
    const rate = text => Number(String(text).replace(',', '.').replace('%', '').trim() || 0) / 100;
    if (rows.some(f => !f.name.trim())) { state.finance.note = 'Give every fee a name.'; draw(); return; }
    if (rows.some(f => !(rate(f.items) >= 0 && rate(f.items) < 1 && rate(f.currency) >= 0 && rate(f.currency) < 1))) {
      state.finance.note = 'A fee is from 0 to 99.99%.'; draw(); return;
    }
    send('saveFees', { fees: rows.map(f => ({ id: f.id, name: f.name.trim(), items: rate(f.items), currency: rate(f.currency) })) });
    feeDraft = null;
  },
  pickFinOrder(target) {
    if (financeShown !== 'open' && financePick && financePick.kind === 'order' && financePick.id === target.dataset.order) return void closeSide();
    if (financeSplit && financeSplit !== target.dataset.order) financeSplit = financeShown === 'open' ? target.dataset.order : null;
    financePick = { kind: 'order', id: target.dataset.order };
    draw();
  },
  fixFinOrder(target) {
    financeFix = financeFix === target.dataset.order ? null : target.dataset.order;
    draw();
  },
  pickPerson(target) {
    if (!(financePick && financePick.kind === 'person' && financePick.id === target.dataset.value)) financeFix = null;
    financePick = { kind: 'person', id: target.dataset.value };
    finDraft.editName = finDraft.editNote = null;
    finDraft.amount = finDraft.payNote = finDraft.from = finDraft.until = '';
    draw();
  },
  newPerson() {
    financePick = { kind: 'new' };
    draw();
  },
  addPerson() {
    send('addPerson', { name: finDraft.name, note: finDraft.note });
    finDraft.name = finDraft.note = '';
  },
  giveAll(target) {
    const o = fixOrder();
    if (!o) return;
    if (!(o.id in draftSeen)) draftSeen[o.id] = changedOf(ledgerOrder(o.id));
    assignDraft[o.id] = { [target.dataset.value]: o.quantity };
    draw();
  },
  giveRest(target) {
    const o = fixOrder();
    if (!o) return;
    const draft = draftFor(o);
    const left = roundUnits(o.quantity - Object.values(draft).reduce((a, n) => a + (Number(n) || 0), 0));
    if (left > UNIT_EPS) draft[target.dataset.value] = roundUnits((Number(draft[target.dataset.value]) || 0) + left);
    draw();
  },
  giveHalf(target) {
    const o = fixOrder();
    if (!o) return;
    draftFor(o)[target.dataset.value] = o.quantity / 2;
    draw();
  },
  quickAssign(target) {
    giveOrders(state.orders.filter(o => o.id === target.dataset.order), target.dataset.person);
  },
  giveTo(target) {
    giveOrders(giveTargets(), target.dataset.person);
  },
  splitOrder(target) {
    financeSplit = financeSplit === target.dataset.order ? null : target.dataset.order;
    financePick = { kind: 'order', id: target.dataset.order };
    draw();
  },
  markOrder(target) {
    const id = target.dataset.order;
    if (!financeMarks.delete(id)) financeMarks.add(id);
    financePick = { kind: 'order', id };
    draw();
  },
  markAll() {
    if (financeMarks.size) financeMarks.clear();
    else for (const o of finOpenOrders()) financeMarks.add(o.id);
    draw();
  },
  // Puts back the shares the orders had before the last one-click give or Save. The app works out the
  // order's revision when the undo's turn comes, after the give itself has landed.
  financeUndo() {
    const u = financeUndo;
    if (!u) return;
    for (const { order, shares } of u.items) {
      send('assign', { order, changed: '', shares });
      delete assignPending[order];
    }
    financeUndo = null;
    if (financeShown === 'open') financePick = { kind: 'order', id: u.items[0].order };
    draw();
  },
  financeUndoClose() {
    financeUndo = null;
    draw();
  },
  stay() {},   // a control inside a clickable row that must not pick the row
  shareStep(target) {
    const o = fixOrder();
    if (!o) return;
    const draft = draftFor(o);
    // A step is one unit, or 10% of the order in % mode.
    const step = modeFor(o) === 'percent' ? o.quantity / 10 : 1;
    draft[target.dataset.value] = Math.max(0, roundUnits((Number(draft[target.dataset.value]) || 0) + step * Number(target.dataset.dir)));
    draw();
  },
  shareMode(target) {
    shareMode = target.dataset.value;
    editing = null;
    draw();
  },
  saveShares() {
    const id = fixOrderId();
    // Nothing to send when the split equals what the ledger holds: a double click lands its second click on
    // the next order's panel, which must not save an empty split there.
    if (!id || !assignDraft[id] || sameAsLedger(id, assignDraft[id])) return;
    const draft = assignDraft[id];
    const o = orderById(id);
    const l = ledgerOrder(id);
    const changed = id in draftSeen ? draftSeen[id] : changedOf(l);
    const shares = Object.entries(draft).filter(([, n]) => Number(n) > 0).map(([person, units]) => ({ person, units: roundUnits(units) }));
    send('assign', { order: id, changed, shares });
    delete assignDraft[id];
    delete draftSeen[id];
    const total = shares.reduce((a, s) => a + s.units, 0);
    if (o && financeShown === 'open' && financePick && financePick.kind === 'order' && total >= o.quantity - UNIT_EPS) assignPending[id] = Date.now();
    if (o) financeUndo = { text: shares.length ? `${o.title}: ${shares.map(s => `${personName(s.person)} ${fmtUnits(s.units)}`).join(', ')}` : `${o.title} unassigned`, items: [{ order: id, shares: l ? l.shares.map(s => ({ person: s.person, units: s.units })) : [] }], until: Date.now() + 10000 };
    draw();
  },
  clearShares() {
    const id = fixOrderId();
    if (!id) return;
    send('assign', { order: id, changed: changedOf(ledgerOrder(id)), shares: [] });
    delete assignDraft[id];
    delete draftSeen[id];
  },
  addPayment() {
    const b = balanceOf(financePick.id);
    send('addPayment', { person: financePick.id, amount: finDraft.amount.trim().replace(',', '.') || (b.balance > 0 ? b.balance.toFixed(2) : ''), date: finDraft.date || localDay(Date.now()), note: finDraft.payNote });
    finDraft.amount = finDraft.payNote = '';
  },
  // Pays what the picked days earned and records those days, so the next range starts after them.
  settle() {
    const p = people(true).find(x => x.id === financePick.id);
    if (!p) return;
    const r = settleRange(p);
    if (r.from > r.until || r.amount <= 0) return;
    finDraft.from = finDraft.until = '';   // before send: the page may redraw inside it
    send('addPayment', { person: p.id, amount: r.amount.toFixed(2), date: localDay(Date.now()), note: '', from: r.from, until: r.until });
  },
  deletePayment: target => send('deletePayment', { payment: target.dataset.value }),
  exportPerson() {
    const p = people(true).find(x => x.id === financePick.id);
    if (!p) return;
    const r = settleRange(p);
    send('exportFinance', { person: p.id, from: r.from, until: r.until });
  },
  personImage() {
    const p = people(true).find(x => x.id === financePick.id);
    if (!p) return;
    const r = settleRange(p);
    if (r.from > r.until || !r.orders) return;
    send('personImage', { name: p.name, from: r.from, until: r.until, png: personImage(p, r) });
  },
  exportAll: () => send('exportFinance', { person: '', from: finDraft.from, until: finDraft.until }),
  editPerson() {
    const p = people(true).find(x => x.id === financePick.id);
    finDraft.editName = p.name;
    finDraft.editNote = p.note || '';
    finDraft.editSeen = changedOf(p);
    draw();
  },
  savePerson() {
    send('editPerson', { person: financePick.id, changed: finDraft.editSeen, name: finDraft.editName, note: finDraft.editNote });
    finDraft.editName = finDraft.editNote = null;
  },
  personSale(target) {
    const p = people(true).find(x => x.id === target.dataset.value);
    if (p) send('editPerson', { person: p.id, changed: changedOf(p), salePrice: !p.salePrice });
  },
  orderSkip(target) {
    const o = orderById(target.dataset.order), id = target.dataset.person;
    if (o) send('orderSkip', { order: o.id, person: id, skip: !leftOut(o, id) });
  },
  archivePerson() {
    const p = people(true).find(x => x.id === financePick.id);
    send('editPerson', { person: p.id, changed: changedOf(p), archived: !p.archived });
  },
  period: target => send('salesDays', { days: +target.dataset.value }),
  openOffer(target) {
    const offer = state.offers.find(o => o.id === target.dataset.offer);
    if (!offer) return;
    tab = 'offers';
    view = isClosed(offer) ? 'closed' : offer.stateText === 'Paused' ? 'paused' : 'live';
    selected = offer.id;
    if (!shown().some(o => o.id === offer.id)) filter = '';   // a search typed earlier must not hide the offer asked for
    draw();
    // Bring the row into sight and give it focus, so the arrow keys and Enter carry on from there.
    const row = document.querySelector(`.offers [data-id="${CSS.escape(offer.id)}"]`);
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'center' });
  },
  notice: target => send('openUrl', { url: target.dataset.url }),
  openTop: target => send('openUrl', { url: target.dataset.url }),
  dismiss: target => send('dismissNotice', { id: target.dataset.value }),
  ack: () => send('ack', { id: state.order && state.order.id }),
  openOrder: () => send('openOrder', { id: state.order && state.order.id }),
  openOnSite: () => send('openUrl', { url: '/order/' + pickedOrder }),
  bulk() {
    bulk = bulk ? null : { game: '', percent: '', promise: 'Minute20', ask: null };
    draw();
  },
  bulkPriceAsk() {
    bulk.ask = 'price';
    draw();
  },
  bulkDeliveryAsk() {
    bulk.ask = 'delivery';
    draw();
  },
  bulkNo() {
    bulk.ask = null;
    draw();
  },
  bulkPriceYes() {
    send('bulkPrice', { game: bulk.game, percent: parseFloat(String(bulk.percent).replace(',', '.')) });
    bulk.ask = null;
    draw();
  },
  bulkDeliveryYes() {
    send('bulkDelivery', { game: bulk.game, value: bulk.promise });
    bulk.ask = null;
    draw();
  },
  deliverAsk() {
    asking = 'deliver';
    draw();
  },
  extendAsk() {
    asking = 'extend';
    draw();
  },
  orderNo() {
    asking = null;
    draw();
  },
  deliverYes() {
    send('deliver', { id: pickedOrder });
    asking = null;
    draw();
  },
  extendYes() {
    send('extend', { id: pickedOrder, time: extendTime, reason: extendReason });
    asking = null;
    draw();
  },
};

// ---------- requests ----------

// The boosting and custom requests buyers send. Your server reads and prices them, and sends offers by itself
// in Live mode; this tab shows what came in, what each would cost, and lets you answer any one by hand.
// Layout and setup follow Voltstrike's request bot: a state column, a feed of cards whose offer is changed in
// place, and a Prices and rules page of plain questions that starts from a price sheet instead of empty boxes.
let reqShown = 'open';      // a key of REQ_SHOWS
let reqView = 'feed';       // feed | stats | losing
let reqLosingDays = '30';   // 7 | 30 | 90
let reqPairs = null;        // { cat, from } while a kind's full price table is open in Prices and rules
let reqAi = null;           // { text, copied, error, changes, next } while "Change many prices with AI" is open
let reqMsgAt = 0;           // the message version a token button adds to
let reqSetup = null;        // a working copy of the server's settings while Prices and rules is open
let reqStandard = {};       // per kind, the "Standard" sheet the presets scale: your sold prices, else your current ones
let reqSetupError = '';
let reqAskLive = false;     // Live waits for a second click
let reqPicked = '', reqAt = 0;   // the request in the panel, and its place in the list
const reqDraft = {};        // request id -> { price, delivery }

const reqData = () => (state.requests && state.requests.data) || null;
// The auto offers mode on the switch: the one just clicked while the server saves it, else the server's.
const reqMode = () => state.requests.modeWant || reqData().settings.mode;
const reqNow = () => Date.now() / 1000;
const reqOpen = r => r.state === 'Active' && !r.spam && !r.hidden && !r.skipped && !r.ruleSkip && !r.blocked;   // blocked ones live under Blocked only
const reqSkipped = r => !!(r.skipped || r.ruleSkip) && !r.spam && !r.hidden;   // by you, or by your rules
const reqLost = r => !!(r.mine && r.mine.state === 'OfferLost');
const reqSent = r => !!(r.mine && r.mine.offerId) && !reqLost(r);
const reqWon = r => !!(r.mine && r.mine.state === 'OfferWon');
const reqToAnswer = r => reqOpen(r) && !reqSent(r) && !reqWon(r);
const reqNeedsPrice = r => reqToAnswer(r) && (r.quote || {}).price == null && (r.quote || {}).kind !== 'review';
const reqFailed = r => !!(r.mine && r.mine.error) && !reqSent(r) && !reqWon(r) && !r.spam;
const reqSimulated = r => !!(r.mine && r.mine.by === 'simulate') && !reqSent(r) && !reqWon(r) && !reqLost(r);
// What each filter holds, said once above the cards, so a status never needs guessing.
const REQ_SHOWS = [
  ['open', 'To answer', reqToAnswer, 'New requests you haven’t answered. Send your price, or let Live send it.'],
  ['setup', 'Needs a price', reqNeedsPrice, 'No price of yours covers these. Add one in Edit prices, or type a price in the panel.'],
  ['sent', 'Sent', r => !r.spam && ((reqSent(r) && !reqWon(r)) || reqSimulated(r)), 'Your offer is out and the buyer hasn’t picked yet. In Simulate, what would have gone out.'],
  ['won', 'Won', reqWon, 'The buyer bought your offer.'],
  ['lost', 'Lost', reqLost, 'The buyer picked another seller. The panel shows the offer that won.'],
  ['failed', 'Failed', reqFailed, 'Eldorado turned the offer down. It is never sent again by itself: send it from the panel.'],
  ['skipped', 'Skipped', r => reqSkipped(r) && !r.blocked, 'You skipped these, or one of your rules did. The panel says which. You can still answer by hand.'],
  ['blocked', 'Blocked', r => !!r.blocked && !r.spam && !r.hidden, 'Buyers you blocked. Nothing goes to them by itself. Unblock them in Edit prices, step 4.'],
  ['spam', 'Spam and hidden', r => r.spam || r.hidden, 'Ads from other bots, and requests you hid.'],
  ['all', 'All', r => !r.spam && !r.hidden, 'Every request from the past week, open and closed.'],
];
const reqCount = () => { const d = reqData(); return d ? d.requests.filter(reqToAnswer).length : null; };
const DELIVERY_LABELS = { Minute20: '20 min', Hour1: '1 hour', Hour2: '2 hours', Hour3: '3 hours', Hour5: '5 hours', Hour8: '8 hours', Hour12: '12 hours', Day1: '1 day', Day2: '2 days', Day3: '3 days', Day5: '5 days', Day7: '7 days', Day10: '10 days', Day14: '14 days' };
const deliveryLabel = code => DELIVERY_LABELS[code] || code || '';
const deliveryCodes = () => (reqData() || {}).deliveryTimes || Object.keys(DELIVERY_LABELS);
const deliveryChoices = (extra) => (extra ? [['', extra]] : []).concat(deliveryCodes().map(k => [k, deliveryLabel(k)]));
const deliveryMinutes = code => { const m = /^(Minute|Hour|Day)(\d+)$/.exec(code || ''); return m ? Number(m[2]) * { Minute: 1, Hour: 60, Day: 1440 }[m[1]] : 0; };
const cents = v => String(Math.round(v * 100) / 100);
const typedNumber = v => (typeof v === 'number' ? v : Number(String(v).replace(',', '.')));
const typed = v => String(v == null ? '' : v).trim() !== '' && Number.isFinite(typedNumber(v));
const pricedKinds = settings => Object.entries(settings.categories).filter(([name, rule]) => name !== 'Raids' && rule.kind !== 'review');
const yourKinds = settings => Object.entries(settings.categories).filter(([name, rule]) => name !== 'Raids' && rule.kind === 'review').map(([name]) => name);

function reqAge(r) {
  const minutes = Math.max(0, Math.round((reqNow() - r.created) / 60));
  return minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} d ago`;
}

function reqList() {
  const d = reqData();
  if (!d) return [];
  const show = REQ_SHOWS.find(s => s[0] === reqShown) || REQ_SHOWS[0];
  return d.requests.filter(show[2]);
}

const fieldOf = (r, label) => { const f = (r.fields || []).find(([k]) => k.toLowerCase() === label); return f ? f[1] : ''; };

function reqLevels(r) {
  const from = parseInt(fieldOf(r, 'current level'), 10);
  const to = parseInt(fieldOf(r, 'desired level'), 10);
  return Number.isFinite(from) && Number.isFinite(to) ? `${from} → ${to}` : '';
}

// ---------- the request card ----------

function reqChips(r) {
  const mine = r.mine || {};
  const q = r.quote || {};
  const pill = (tone, text) => h('span', { class: ('pill ' + tone).trim() }, text);
  if (reqWon(r)) return pill('up', 'Won');
  if (reqLost(r)) return pill('', 'Lost');
  if (reqSent(r)) return pill('up', mine.by === 'auto' ? 'Sent by itself' : 'Offer sent');
  if (reqFailed(r)) return pill('wrong', 'Failed');
  if (r.spam) return pill('', 'Spam');
  if (r.state && r.state !== 'Active') return pill('', r.state === 'Gone' ? 'Gone' : r.state === 'Bought' ? 'Bought' : 'Closed');
  if (r.skipped) return pill('', 'Skipped');
  if (r.ruleSkip) return pill('', 'Your rule skips it');
  if (q.price == null) return pill('note', q.kind === 'review' ? 'Read it' : 'No price');
  return q.sure ? null : pill('note', 'Check it');
}

// The one price of a request: your offer, or the price waiting to go. [what it is, the price, the delivery time]
function reqPrice(r) {
  const mine = r.mine || {}, q = r.quote || {};
  if ((reqSent(r) || reqWon(r) || reqLost(r)) && mine.price != null) return ['Your offer', dollars(Number(mine.price)), mine.delivery];
  if (reqLost(r)) return null;
  if (mine.by === 'simulate') return ['Would send', dollars(Number(mine.price)), mine.delivery];
  return q.price != null ? ['Your price', dollars(q.price), q.delivery] : null;
}

const reqSaid = r => r.fields.filter(([label]) => ['request description', 'provide any additional information'].includes(label.toLowerCase())).map(([, v]) => v).join(' ');
const reqName = r => `${r.category || 'Request'}${reqLevels(r) ? ' ' + reqLevels(r) : ''}`;

function reqFacts(r) {
  const skip = new Set(['platform', 'completion method', 'request description', 'provide any additional information', 'current level', 'desired level']);
  const facts = r.fields.filter(([label]) => !skip.has(label.toLowerCase()));
  const said = reqSaid(r);
  return [
    said ? h('blockquote', { class: 'req-said' }, said) : null,
    facts.length ? h('div', { class: 'req-facts' }, facts.map(([label, value]) => h('span', {}, h('small', {}, label), ' ', value))) : null,
  ];
}

function reqDefaults(r) {
  const mine = r.mine || {};
  const q = r.quote || {};
  const price = mine.offerId && mine.price != null ? String(mine.price) : q.price != null ? String(q.price) : '';
  const delivery = mine.offerId && mine.delivery ? mine.delivery : q.delivery || (reqData().settings || {}).delivery || 'Minute20';
  return { price, delivery };
}

function reqEditRow(r) {
  const draft = reqDraft[r.id] || (reqDraft[r.id] = {});
  const base = reqDefaults(r);
  const price = draft.price !== undefined ? draft.price : base.price;
  const delivery = draft.delivery !== undefined ? draft.delivery : base.delivery;
  return h('div', { class: 'req-edit two', 'data-key': 'e' + r.id },
    h('label', { class: 'field' }, 'Price, $', h('input', { 'data-req': 'price', 'data-id': r.id, value: price, inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off', 'aria-label': 'Your price in USD' })),
    h('label', { class: 'field' }, 'Ready in', choice({ 'data-req': 'delivery', 'data-id': r.id, 'aria-label': 'Delivery time' }, deliveryChoices(), delivery)));
}

// A request in the list: what they want, who asks, and your price. Everything else is in the panel beside it.
function reqRow(r, pick) {
  const q = r.quote || {}, price = reqPrice(r), said = reqSaid(r), on = pick && pick.id === r.id;
  const close = /Close: (.+)$/.exec(q.why || ''), ready = reqToAnswer(r) && q.price != null;
  const title = said && /^custom/i.test(r.category || '') ? said : reqName(r);
  return h('tr', { 'data-key': 'r' + r.id, 'data-do': 'reqPick', 'data-request': r.id, tabindex: 0, class: on ? 'on' : null, 'aria-selected': String(!!on) },
    h('td', {}, h('div', { class: 'named' }, h('b', { class: 'clip', title }, title),
      h('small', { class: said && title !== said || close ? 'clip' : 'clip where' }, [title === said ? '' : said, close ? `Close to ${close[1]}` : '', r.platform].filter(Boolean).join(', ')), h('small', { class: 'clip who-when' }, `${r.buyer}, ${reqAge(r)}`))),
    h('td', { class: 'r-buyer' }, h('div', { class: 'named' }, h('span', { class: 'clip' }, r.buyer), h('small', { class: r.buyerSeller || r.blocked ? 'warn-text' : null }, r.blocked ? 'Blocked by you' : r.buyerSeller ? 'Also a seller' : r.buyerOrders ? plural(r.buyerOrders, 'review') : 'No reviews yet'))),
    h('td', { class: 'n quiet r-age' }, reqAge(r).replace(' ago', '')),
    h('td', { class: 'n' }, ready
      ? h('button', { type: 'button', class: 'go small', 'data-do': 'reqSend', 'data-id': r.id, 'data-quick': '1', disabled: state.requests.busy, title: q.sure ? null : 'Read it first: the price is a guess', 'aria-label': `Send offer ${dollars(q.price)} to ${r.buyer}` }, `Send ${dollars(q.price)}`)
      : price ? [h('b', {}, price[1]), h('small', {}, price[0])] : reqToAnswer(r) ? h('span', { class: 'quiet' }, 'No price') : reqChips(r)));
}

// The picked request in full. Price and time are always there to type in; what is rare (block, hide, withdraw)
// sits behind the dots.
function reqPanel(r) {
  const q = r.quote || {}, mine = r.mine || {}, price = reqPrice(r);
  const open = r.state === 'Active' && !r.spam;
  const basis = q.kind === 'levels' || /^levels /.test(q.basis || '') ? '' : q.basis;   // the title already says 1 → 75
  const waiting = open && !reqSent(r) && !reqWon(r), canEdit = open && !reqWon(r);
  const why = r.ruleSkip && !reqSent(r) && !r.skipped ? `Skipped: ${r.ruleSkip}` : '';
  const steps = q.steps || [], menuKey = 'req:' + r.id;
  const draft = reqDraft[r.id] || {}, asks = draft.price !== undefined ? draft.price : reqDefaults(r).price;
  const item = (action, attrs, text, danger) => h('button', Object.assign({ type: 'button', role: 'menuitem', class: danger ? 'menu-item danger' : 'menu-item', 'data-do': action, 'data-key': action, 'data-id': r.id }, attrs), text);
  return h('aside', { class: 'req', 'aria-label': 'Selected request' },
    h('div', { class: 'aside-body', 'data-key': 'rp' + r.id },
      h('div', { class: 'aside-head' }, h('div', {}, h('h2', {}, reqName(r)), h('small', {}, [r.game, r.platform, reqAge(r)].filter(Boolean).join(', '))),
        h('div', { class: 'menu-wrap', 'data-menu': menuKey },
          h('button', { type: 'button', class: 'x', 'data-do': 'menu', 'data-value': menuKey, 'aria-haspopup': 'menu', 'aria-expanded': String(menu === menuKey), 'aria-label': `More for ${r.buyer}'s request` }, ico('dots')),
          menu === menuKey ? h('div', { class: 'pop menu', role: 'menu' },
            item('reqOpenSite', { 'data-url': `/boosting-request/${r.id}` }, 'Open on Eldorado'),
            reqSent(r) && open ? item('reqWithdraw', {}, 'Withdraw offer', true) : null,
            item('reqHide', { 'data-hidden': String(!r.hidden) }, r.hidden ? 'Show again' : 'Hide as spam'),
            r.blocked ? null : item('reqBlock', { 'data-buyer': r.buyer }, `Block ${r.buyer}`, true)) : null)),
      h('div', { class: 'tags' }, reqChips(r)),
      reqFacts(r),
      h('p', { class: 'req-buyer' }, h('b', {}, r.buyer),
        h('span', {}, r.buyerOrders ? `${plural(r.buyerOrders, 'review')}${r.buyerScore != null ? `, ${Math.round(r.buyerScore)}% positive` : ''}` : 'no reviews yet'),
        r.buyerSeller ? h('span', { class: 'warn-text' }, 'also a seller') : null,
        r.blocked ? h('span', { class: 'warn-text' }, 'blocked by you') : null,
        buyerNote(r.buyer) ? h('span', { class: 'buyer-tag' }, buyerNote(r.buyer)) : null),
      why || q.why ? h('p', { class: q.why && q.price != null ? 'note warn-text' : 'note' }, [why, q.why].filter(Boolean).join('. ')) : null,
      mine.error ? h('p', { class: 'note bad' }, mine.error) : null,
      reqLost(r) && r.winner ? reqWinnerLine(r) : null,
      steps.length || basis || r.sellers || r.viewers ? h('div', { class: 'req-more', 'data-key': 'h' + r.id }, basis ? h('p', {}, `Priced by: ${basis}`) : null, steps.length ? howList(steps, 'steps') : null,
        r.sellers || r.viewers ? h('p', {}, [r.sellers ? `${r.sellers} sellers can see this` : '', r.viewers ? `${r.viewers} looking now` : ''].filter(Boolean).join(', ')) : null) : null),
    h('div', { class: 'aside-foot' },
      price && !waiting ? h('p', { class: 'req-price' }, h('small', {}, price[0], price[2] ? `, ${deliveryLabel(price[2])}` : ''), h('b', {}, price[1])) : null,
      canEdit ? reqEditRow(r) : null,
      h('div', { class: 'acts' },
        canEdit ? h('button', { type: 'button', class: 'solid', 'data-do': 'reqSend', 'data-id': r.id, disabled: state.requests.busy || !typed(asks) }, reqSent(r) ? 'Update offer' : typed(asks) ? `Send offer, ${dollars(typedNumber(asks))}` : 'Send offer') : null,
        waiting || r.skipped ? h('button', { type: 'button', class: 'line', 'data-do': 'reqSkip', 'data-id': r.id, 'data-skipped': String(!r.skipped) }, r.skipped ? 'Undo skip' : 'Skip') : null)));
}

// To answer comes in three piles: what your rules price, what you have to read, and what you don't sell.
const REQ_PILES = [
  ['priced', 'You can price these', r => (r.quote || {}).price != null],
  ['close', 'Close to something you sell', r => (r.quote || {}).kind === 'review' || /Close: /.test((r.quote || {}).why || '')],
  ['other', 'Not one of your offers', () => true],
];
function reqPiles(list) {
  const left = new Set(list);
  return REQ_PILES.map(([key, label, test]) => {
    const rows = [...left].filter(test);
    for (const r of rows) left.delete(r);
    return { key, label, rows };
  }).filter(p => p.rows.length);
}

function reqInbox(d) {
  const all = reqList(), piles = reqShown === 'open' ? reqPiles(all) : null;
  // What you don't sell stays folded while there is something you do; one click opens it.
  const folded = p => p.key === 'other' && piles.length > 1 && !opened.has('req-other');
  const list = piles ? piles.filter(p => !folded(p)).flatMap(p => p.rows) : all;
  let pick = list.find(r => r.id === reqPicked);
  if (pick) reqAt = list.indexOf(pick);
  else pick = list[Math.min(reqAt, list.length - 1)] || null;   // answered or skipped: the next one takes its place
  reqPicked = pick ? pick.id : '';
  const show = REQ_SHOWS.find(s => s[0] === reqShown) || REQ_SHOWS[0];
  const rows = p => p.rows.map(r => reqRow(r, pick));
  return h('div', { class: pick ? 'work' : 'work solo' },
    h('div', { class: 'list' }, all.length ? h('div', { class: 'scroll', 'data-key': 'ri' + reqShown }, h('table', { class: 'requests' },
      h('caption', {}, show[3], d.checked ? ` Checked ${ago(Date.parse(d.checked))} ago.` : ' First check is running.'),
      h('colgroup', {}, ['what', 'buyer', 'age', 'price'].map(c => h('col', { class: 'q-' + c }))),
      h('tbody', {}, piles ? piles.flatMap(p => [h('tr', { class: 'pile', 'data-key': 'pile' + p.key }, h('th', { colspan: 2, scope: 'colgroup' },
        p.key === 'other' && piles.length > 1 ? h('button', { type: 'button', 'data-do': 'open', 'data-value': 'req-other', 'aria-expanded': String(!folded(p)) }, ico('right'), p.label, h('span', { class: 'count' }, p.rows.length))
          : [p.label, h('span', { class: 'count' }, p.rows.length)]))].concat(folded(p) ? [] : rows(p))) : rows({ rows: all }))))
      : reqShown === 'open' ? empty('sleep', 'Nothing waiting', 'New requests show up here within seconds.') : empty('look', 'Nothing here')),
    pick ? reqPanel(pick) : null);
}

// "+10%" red when you were dearer than the winner, green when cheaper.
function overText(yours, theirs) {
  if (!(yours > 0) || !(theirs > 0)) return null;
  const pct = Math.round((yours - theirs) / theirs * 100);
  return h('span', { class: pct > 0 ? 'down-text' : 'up-text' }, `${pct > 0 ? '+' : pct < 0 ? '−' : '±'}${Math.abs(pct)}%`);
}

// "Won by NightOwl at $2.50, 1 hour": the offer the buyer picked over yours.
function reqWinnerLine(r) {
  const w = r.winner;
  const mine = Number((r.mine || {}).price);
  return h('p', { class: 'note' }, 'Won by ', h('b', {}, w.seller || 'another seller'), w.reviews != null ? ` (${plural(w.reviews, 'review')})` : '',
    ' at ', h('b', {}, w.price != null ? dollars(Number(w.price)) : '-'), w.delivery ? `, ${deliveryLabel(w.delivery)}` : '',
    mine > 0 && w.price > 0 ? ['. Yours was ', overText(mine, Number(w.price))] : null);
}

// "20 → 75: 55 × $0.04 = $2.20", one line per part of the price, as the server worked it out.
function howList(steps, key) {
  return h('ol', { class: 'how-list', 'data-key': key }, steps.map(line => h('li', {}, line)));
}

const secs = v => v == null ? '-' : v < 60 ? `${Math.round(v)} s` : `${Math.round(v / 60)} min`;

// How the server's desk is doing, so a quiet feed reads as "no requests" and not as "it stopped".
function reqHealth(d) {
  const hl = d.health || {};
  const st = d.stats || {};
  return [`Reads every ${hl.pollSeconds || 10} s, ${hl.passes || 0} reads in the last hour${hl.passSeconds != null ? `, ${hl.passSeconds} s each` : ''}`,
    st.seenAfter != null ? `New requests seen ${secs(st.seenAfter)} after the buyer posts` : '',
    st.reaction != null ? `Auto offers out ${secs(st.reaction)} after the buyer posts` : '',
    st.ruleSkipped ? `${plural(st.ruleSkipped, 'request')} skipped by your rules today` : ''].filter(Boolean).map(t => h('li', {}, t));
}

// ---------- the state column ----------

function rulePriced(rule) {
  if (rule.kind === 'levels') return (rule.bands || []).length > 0 || Object.keys(rule.pairs || {}).length > 0;
  if (rule.kind === 'coins') return rule.perMillion > 0;
  if (rule.kind === 'flat') return rule.flat > 0;
  return rule.kind === 'items';
}

const MODE_TEXT = {
  off: ['Off', 'Nothing goes out by itself. You answer each one.'],
  simulate: ['Simulate', 'Prices every request and sends nothing. See it under Sent.'],
  live: ['Live', 'Real offers go out the moment a request you priced comes in.'],
};

// The auto sender in one block: the switch is also what says which mode it is in.
function reqStatus(d) {
  const mode = reqMode(), saving = mode !== d.settings.mode;
  const kinds = pricedKinds(d.settings);
  const priced = kinds.filter(([, rule]) => rulePriced(rule)).length;
  const auto = kinds.filter(([, rule]) => rule.auto && rulePriced(rule)).map(([name]) => name);
  const hl = d.health || {};
  const st = d.stats;
  return h('section', { class: 'sheet auto-desk ' + (saving ? 'saving' : mode) },
    h('h2', {}, 'Auto offers', ask('desk', 'auto offers')),
    h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Auto offers' }, Object.entries(MODE_TEXT).map(([value, [label]]) => h('button', {
      type: 'button', role: 'radio', 'data-do': 'reqMode', 'data-value': value, 'aria-checked': String(mode === value), class: reqAskLive && value === 'live' ? 'asked' : null,
    }, label))),
    h('p', { role: 'status' }, saving ? `Switching to ${MODE_TEXT[mode][0]}. Still ${(MODE_TEXT[d.settings.mode] || MODE_TEXT.off)[0]} until your server confirms.`
      : reqAskLive ? `Live is not on yet. Still ${(MODE_TEXT[mode] || MODE_TEXT.off)[0]}.` : (MODE_TEXT[mode] || MODE_TEXT.off)[1]),
    reqAskLive ? h('div', { class: 'confirm' },
      h('p', {}, auto.length ? `Offers will go out by themselves for ${auto.join(', ')}, at your prices.` : 'No kind of request has Auto on yet, so nothing goes out. Turn it on in Prices and rules, step 5.'),
      h('div', { class: 'acts' }, h('button', { type: 'button', class: 'go small', 'data-do': 'reqLive' }, 'Turn Live on'), h('button', { type: 'button', class: 'line small', 'data-do': 'reqLiveCancel' }, 'Cancel'))) : null,
    hl.errors > 0 || hl.holding ? h('p', { class: 'note warn-text' }, hl.holding ? 'Eldorado asked for fewer requests. Reads wait, then go on.' : `${plural(hl.errors, 'failed read')} in the last hour.`) : null,
    d.problem ? h('p', { class: 'note bad' }, d.problem) : null,
    h('p', { class: 'today-line' }, h('b', {}, st.seen - st.spam), ' today, ', h('b', {}, d.settings.mode === 'simulate' ? st.simulated : st.sent), d.settings.mode === 'simulate' ? ' would send, ' : ' sent, ', h('b', {}, st.won), ' won'),
    h('button', { type: 'button', class: priced ? 'line' : 'solid', 'data-do': 'reqSetup' }, priced ? 'Prices and rules' : 'Set your prices'),
    h('small', {}, `${priced} of ${kinds.length} kinds priced, ${auto.length} on Auto`),
    h('p', { class: 'note', role: 'status', hidden: !state.requests.note }, state.requests.note),
    opened.has('desk') ? h('div', { class: 'ask-note', 'data-key': 'askdesk' },
      h('p', {}, 'Eldorado shows every seller the requests buyers post. Your server reads them and prices them from your rules; in Live it sends the offer too. ', `${yourKinds(d.settings).join(', ')} always wait for you.`),
      h('ul', {}, reqHealth(d))) : null);
}

// The lists of requests, like the folders of an inbox. Empty ones stay out of the way.
function reqNav(d) {
  const row = (view, key, label, n, wrong) => h('button', { type: 'button', class: 'folder' + (wrong ? ' wrong' : ''), 'data-key': view + key, 'data-do': view, 'data-value': key,
    'aria-current': (view === 'reqShown' ? reqView === 'feed' && reqShown === key : reqView === key) ? 'true' : null }, h('span', {}, label), n === null ? null : h('span', { class: 'count' }, n));
  const always = ['open', 'sent', 'won', 'lost', 'all'];
  return h('nav', { class: 'folders', 'aria-label': 'Requests' },
    REQ_SHOWS.map(([key, label, test]) => {
      const n = d.requests.filter(test).length;
      return !n && key !== reqShown && !always.includes(key) ? null : row('reqShown', key, label, key === 'all' ? null : n, key === 'failed' && n > 0);
    }),
    h('hr', {}), row('reqView', 'stats', 'Stats', null), row('reqView', 'losing', 'Why am I losing?', null));
}

// ---------- prices and rules ----------

// Orders you already sold for this kind of request, newest first: the prices a buyer said yes to.
function reqPastSales(name) {
  const word = name.toLowerCase();
  return state.orders.filter(o => o.sale && (o.title || '').toLowerCase().startsWith(word))
    .sort((a, b) => b.placed - a.placed).slice(0, 6).map(o => {
      const asked = Object.fromEntries((o.asked || []).map(([k, v]) => [k.toLowerCase(), v]));
      const from = parseInt(asked['current level'], 10);
      const to = parseInt(asked['desired level'], 10);
      const total = parseFloat(o.total);
      const levels = Number.isFinite(from) && Number.isFinite(to) && to > from;
      const what = levels ? `${from} → ${to}` : (o.title.split('|')[1] || '').trim();
      return { from: levels ? from : 0, to: levels ? to : 0, total, text: `${what ? what + ' ' : ''}${dollars(total)}` };
    });
}

const LEVEL_DEFAULTS = { 'Power Leveling': [25, 50, 75] };
const MARKUP_CHOICES = [['-10', '10% cheaper than my offers'], ['0', 'Same price as my offers'], ['10', '10% more than my offers']];
const PRESETS = [
  ['value', 'Value', 'Undercut. You win more of the requests you bid on.', 0.85, -10],
  ['standard', 'Standard', 'What buyers already paid you. The safest place to start.', 1, 0],
  ['premium', 'Premium', 'Fewer jobs, better pay. For when your reviews carry you.', 1.15, 10],
];

// The server keeps a price per level ("up to level 75, $0.03 each"); people think in a price per range
// ("1 to 75: $2.40"). Setup edits ranges and turns them back into per-level prices on Save.
function rangesOf(name, bands) {
  if (bands && bands.length) {
    let from = 1;
    return bands.map(b => {
      const row = { to: String(b.upTo), total: cents(b.each * Math.max(0, b.upTo - from)) };
      from = b.upTo;
      return row;
    });
  }
  const top = Math.max(0, ...reqPastSales(name).map(x => x.to));
  return (LEVEL_DEFAULTS[name] || [top || '']).map(to => ({ to: String(to), total: '' }));
}

function rangeStarts(ranges) {
  let from = 1;
  return ranges.map(r => { const start = from; if (typed(r.to)) from = Math.round(typedNumber(r.to)); return start; });
}

// What a request from level a to b costs with these ranges, or null when a level has no price.
function rangePrice(ranges, a, b) {
  const starts = rangeStarts(ranges);
  let total = 0;
  for (let level = a + 1; level <= b; level++) {
    const i = ranges.findIndex((r, k) => typed(r.to) && typed(r.total) && level > starts[k] && level <= typedNumber(r.to));
    if (i < 0) return null;
    total += typedNumber(ranges[i].total) / (typedNumber(ranges[i].to) - starts[i]);
  }
  return total;
}

function ruleReady(rule) {
  if (rule.kind === 'levels') return rule.ranges.some(r => typed(r.to) && typed(r.total) && typedNumber(r.total) > 0)
    || Object.values(rule.pairs || {}).some(p => typed(p.price) && typedNumber(p.price) > 0);
  if (rule.kind === 'coins') return typedNumber(rule.perMillion) > 0;
  if (rule.kind === 'flat') return typedNumber(rule.flat) > 0;
  return rule.kind === 'items';
}

// The Standard sheet: for levels, the per-level price buyers paid you spread over your ranges; anything you
// never sold keeps the price it has now.
function standardSheet(settings) {
  const out = {};
  for (const [name, rule] of pricedKinds(settings)) {
    if (rule.kind === 'levels') {
      const sold = reqPastSales(name).filter(x => x.to > x.from && x.total > 0);
      const perLevel = sold.length ? sold.reduce((sum, x) => sum + x.total / (x.to - x.from), 0) / sold.length : 0;
      let from = 1;
      out[name] = { ranges: rule.ranges.map(r => {
        const to = typed(r.to) ? Math.round(typedNumber(r.to)) : 0;
        const total = perLevel && to > from ? cents(perLevel * (to - from)) : r.total;
        if (to) from = to;
        return { to: r.to, total };
      }) };
    } else out[name] = { perMillion: rule.perMillion, flat: rule.flat };
  }
  return out;
}

function applyPreset(key) {
  const [, , , factor, markup] = PRESETS.find(p => p[0] === key);
  for (const [name, rule] of pricedKinds(reqSetup)) {
    const base = reqStandard[name] || {};
    if (rule.kind === 'levels') rule.ranges = base.ranges.map(r => ({ to: r.to, total: typed(r.total) ? cents(typedNumber(r.total) * factor) : r.total }));
    else if (rule.kind === 'coins') rule.perMillion = typedNumber(base.perMillion) > 0 ? cents(typedNumber(base.perMillion) * factor) : rule.perMillion;
    else if (rule.kind === 'flat') rule.flat = typedNumber(base.flat) > 0 ? cents(typedNumber(base.flat) * factor) : rule.flat;
    else if (rule.kind === 'items') rule.markup = String(markup);
  }
  reqSetup.preset = key;
}

function adjustAll(factor) {
  for (const [, rule] of pricedKinds(reqSetup)) {
    if (rule.kind === 'levels') rule.ranges = rule.ranges.map(r => ({ to: r.to, total: typed(r.total) ? cents(typedNumber(r.total) * factor) : r.total }));
    else if (rule.kind === 'coins' && typedNumber(rule.perMillion) > 0) rule.perMillion = cents(typedNumber(rule.perMillion) * factor);
    else if (rule.kind === 'flat' && typedNumber(rule.flat) > 0) rule.flat = cents(typedNumber(rule.flat) * factor);
    else if (rule.kind === 'items') rule.markup = String(Math.max(-90, Math.min(500, (typedNumber(rule.markup) || 0) + (factor > 1 ? 10 : -10))));
  }
  reqSetup.preset = '';
}

// "Power Leveling 1 → 75 would go out at $2.40, ready in 3 hours": the sheet as a buyer meets it.
function setupExample() {
  for (const [name, rule] of pricedKinds(reqSetup)) {
    if (rule.kind !== 'levels') continue;
    const sold = reqPastSales(name).find(x => x.to > x.from);
    const tops = rule.ranges.filter(r => typed(r.to)).map(r => Math.round(typedNumber(r.to)));
    const [a, b] = sold ? [sold.from, sold.to] : tops.length ? [1, Math.max(...tops)] : [0, 0];
    if (!b) continue;
    const price = rangePrice(rule.ranges, a, b);
    if (price == null) continue;
    return { name, levels: `${a} → ${b}`, price: Math.max(price, typedNumber(reqSetup.minPrice) || 0), delivery: deliveryFor(rule, Math.max(1, Math.ceil((b - a) / 25))), sold };
  }
  return null;
}

// Same rule as the server: a kind's own time, else yours; "auto" gives a bigger job the time of `size` jobs.
function deliveryFor(rule, size) {
  if (rule.delivery) return rule.delivery;
  if (reqSetup.deliveryMode !== 'auto' || size <= 1) return reqSetup.delivery;
  const want = deliveryMinutes(reqSetup.delivery) * size;
  return deliveryCodes().find(code => deliveryMinutes(code) >= want) || deliveryCodes().slice(-1)[0];
}

function ruleEditor(name, rule) {
  if (rule.kind === 'levels') {
    const starts = rangeStarts(rule.ranges);
    return h('div', { class: 'ranges' },
      rule.ranges.map((r, i) => h('div', { class: 'range-row', 'data-key': `c${name}r${i}` },
        h('span', { class: 'from' }, `${starts[i]} →`),
        h('input', { 'data-rule': 'to', 'data-cat': name, 'data-i': i, value: r.to, inputmode: 'numeric', 'aria-label': `${name}, range ${i + 1}: up to level` }),
        h('span', { class: 'from' }, '$'),
        h('input', { 'data-rule': 'total', 'data-cat': name, 'data-i': i, value: r.total, inputmode: 'decimal', placeholder: '0.00', 'aria-label': `${name}, range ${i + 1}: price in USD` }),
        rule.ranges.length > 1 ? h('button', { type: 'button', class: 'link', 'data-do': 'reqRangeDrop', 'data-cat': name, 'data-i': i, 'aria-label': `Remove range ${i + 1}` }, '×') : h('span', {}))),
      h('button', { type: 'button', class: 'link', 'data-do': 'reqRangeAdd', 'data-cat': name }, '+ Add a range'));
  }
  if (rule.kind === 'coins') {
    return h('label', { class: 'one' }, '$ for 1 million coins', h('input', { 'data-rule': 'perMillion', 'data-cat': name, value: rule.perMillion || '', inputmode: 'decimal', placeholder: '0.00' }));
  }
  if (rule.kind === 'items') {
    const m = String(typedNumber(rule.markup) || 0);
    const items = MARKUP_CHOICES.some(([k]) => k === m) ? MARKUP_CHOICES : MARKUP_CHOICES.concat([[m, `${Number(m) > 0 ? '+' : ''}${m}% from my offers`]]);
    return h('label', { class: 'one' }, 'Your offers × the count asked', choice({ 'data-rule': 'markup', 'data-cat': name }, items, m));
  }
  return h('label', { class: 'one' }, 'Price, $', h('input', { 'data-rule': 'flat', 'data-cat': name, value: rule.flat || '', inputmode: 'decimal' }));
}

const KIND_NOTE = { levels: 'Whole price for each range of levels', coins: 'Read from what the buyer typed', items: 'Matched to your own offers', flat: 'One price for every request' };

function priceTile(name, rule) {
  const past = reqPastSales(name);
  const ready = ruleReady(rule);
  const own = rule.kind === 'levels' ? Object.keys(rule.pairs || {}).length : 0;
  return h('div', { class: ready ? 'tile' : 'tile unpriced', 'data-key': 't' + name },
    h('div', { class: 'tile-head' }, h('b', {}, name), ready || own ? null : h('small', { class: 'warn-text' }, 'No price yet')),
    h('small', { class: 'quiet' }, KIND_NOTE[rule.kind] || ''),
    ruleEditor(name, rule),
    rule.kind === 'levels' ? h('button', { type: 'button', class: 'link', 'data-do': 'reqPairs', 'data-cat': name, 'aria-expanded': String(!!reqPairs && reqPairs.cat === name) },
      reqPairs && reqPairs.cat === name ? 'Close the full table' : own ? `Full table, ${plural(own, 'own price')}` : 'Full table: every from → to') : null,
    past.length ? h('small', { class: 'quiet sold' }, 'You sold: ' + past.slice(0, 3).map(x => x.text).join(', ')) : null,
    h('label', { class: 'one small' }, 'Delivery', choice({ 'data-rule': 'delivery', 'data-cat': name }, deliveryChoices('Your time, step 2'), rule.delivery || '')));
}

function step(n, title, help, ...body) {
  return h('section', { class: 'step', 'aria-labelledby': `step${n}` },
    h('div', { class: 'step-num', 'aria-hidden': 'true' }, String(n)),
    h('div', { class: 'step-body' }, h('h3', { id: `step${n}` }, title), help ? h('p', { class: 'quiet' }, help) : null, body));
}

function reqSetupPanel() {
  const s = reqSetup;
  const kinds = pricedKinds(s);
  const ready = kinds.filter(([, rule]) => ruleReady(rule));
  const autoOn = kinds.filter(([, rule]) => rule.auto && ruleReady(rule));
  const example = setupExample();
  const mode = s.deliveryMode === 'auto' ? 'auto' : 'fixed';
  return h('div', { class: 'req-setup qs' },
    h('div', { class: 'aside-head' },
      h('div', {}, h('h2', {}, 'Prices and rules'), h('p', { class: 'quiet' }, 'Five short questions. Nothing here is final: change any price later, or on a single request card.')),
      h('button', { type: 'button', class: 'link', 'data-do': 'reqSetup' }, 'Close')),

    step(1, 'How much do you charge?', 'Pick a starting point and every price fills in. Then fine-tune any of them.',
      h('div', { class: 'presets', role: 'radiogroup', 'aria-label': 'Starting prices' }, PRESETS.map(([key, label, text]) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(s.preset === key), class: s.preset === key ? 'preset on' : 'preset', 'data-do': 'reqPreset', 'data-value': key,
      }, key === 'standard' ? h('small', { class: 'tag' }, 'Recommended') : null, h('b', {}, label), h('span', {}, text), h('span', { class: 'use' }, 'Use this →')))),
      example ? h('p', { class: 'example' }, `Example: ${example.name} ${example.levels} would go out at `, h('b', {}, dollars(example.price)),
        example.sold ? h('span', { class: 'quiet' }, ` (you sold it for ${dollars(example.sold.total)})`) : null) : null,
      h('div', { class: 'tiles-head' }, h('b', {}, 'Your prices'),
        h('span', { class: 'adjust' }, h('small', { class: 'quiet' }, 'Adjust all'),
          h('button', { type: 'button', class: 'line', 'data-do': 'reqAdjust', 'data-value': '0.9' }, '−10%'),
          h('button', { type: 'button', class: 'line', 'data-do': 'reqAdjust', 'data-value': '1.1' }, '+10%'))),
      h('div', { class: 'tiles' }, kinds.map(([name, rule]) => priceTile(name, rule))),
      reqPairs && s.categories[reqPairs.cat] ? pairsPanel() : null,
      aiPanel()),

    step(2, 'How fast do you deliver?', 'Eldorado asks every offer for a delivery promise.',
      h('div', { class: 'radios' },
        h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'reqDeliveryMode', 'data-rule': 'deliveryMode', 'data-cat': '', value: 'auto', checked: mode === 'auto' }),
          h('span', {}, h('b', {}, 'Automatic, by the size of the job'), h('small', { class: 'quiet' }, ' (recommended)'), h('br', {}),
            h('small', { class: 'quiet' }, 'A small job gets your time below. Every 25 levels or 1 million coins counts as one more.'))),
        h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'reqDeliveryMode', 'data-rule': 'deliveryMode', 'data-cat': '', value: 'fixed', checked: mode === 'fixed' }),
          h('span', {}, h('b', {}, 'Always the same time'), h('br', {}), h('small', { class: 'quiet' }, 'Careful with big jobs.')))),
      h('label', { class: 'one' }, mode === 'auto' ? 'Your time for a small job' : 'Always promise', choice({ 'data-rule': 'delivery', 'data-cat': '' }, deliveryChoices(), s.delivery)),
      example ? h('p', { class: 'example' }, `${example.name} ${example.levels} would promise `, h('b', {}, deliveryLabel(example.delivery)), '.') : null,
      h('small', { class: 'quiet' }, 'One kind needs its own time? Set it on its price in step 1. You can also change the time on any single card.')),

    step(3, 'What should it say to the buyer?', 'Sent with your offer. Write a few versions and they take turns, so buyers don’t all get the same words and a buyer who asks again gets another one.',
      h('label', { class: 'tick' }, h('input', { type: 'checkbox', 'data-rule': 'offerOnly', 'data-cat': '', checked: !!s.offerOnly }), 'Send the offer only, with no message'),
      s.offerOnly ? h('small', { class: 'quiet' }, 'Your versions are kept. Untick to send them again.') : [
        s.messages.map((m, i) => h('div', { class: 'msg-version', 'data-key': 'mv' + i },
          h('div', { class: 'msg-head' }, h('small', { class: 'quiet' }, `Version ${i + 1}`),
            s.messages.length > 1 ? h('button', { type: 'button', class: 'link', 'data-do': 'reqMsgDrop', 'data-i': i }, 'Remove') : null),
          h('textarea', { 'data-msg': i, rows: 2, maxlength: 500, 'aria-label': `Message version ${i + 1}`, placeholder: 'Hi {buyer}! I can do {request} for {price}, ready in {delivery}.' }, m),
          m.trim() ? h('div', { class: 'buyer-sees' }, h('small', {}, 'Buyer sees'), h('p', {}, sampleMessage(m, example))) : null)),
        s.messages.length < 5 ? h('button', { type: 'button', class: 'link add-version', 'data-do': 'reqMsgAdd' }, '+ Add a version') : null,
        h('div', { class: 'tokens' }, ['{buyer}', '{request}', '{from}', '{to}', '{price}', '{delivery}', '{game}'].map(t => h('button', { type: 'button', class: 'chip', 'data-do': 'reqToken', 'data-value': t, title: `Add to version ${reqMsgAt + 1}` }, t))),
        fold('tokens', 'What the words in brackets do', h('p', { class: 'hint' }, '{buyer} is the buyer’s name, {request} what they asked, {from} and {to} their levels. A click puts one into the version you last typed in. Leave every version empty to send no message.'))]),

    step(4, 'Which requests do you answer?', 'Requests outside these never get an offer by themselves.',
      h('div', { class: 'chips' }, h('small', { class: 'quiet' }, 'Platforms'),
        ['PC', 'PlayStation', 'Xbox'].map(p => h('label', { class: 'chip' }, h('input', { type: 'checkbox', 'data-rule': 'platform', 'data-cat': '', 'data-value': p, checked: s.platforms.includes(p) }), p))),
      h('label', { class: 'one' }, 'Never offer under, $', h('input', { 'data-rule': 'minPrice', 'data-cat': '', value: s.minPrice, inputmode: 'decimal' })),
      h('label', { class: 'one' }, 'Never offer over, $', h('input', { 'data-rules': 'maxPrice', value: num0(s.rules.maxPrice), inputmode: 'decimal', placeholder: 'No limit' })),
      s.blocked.length ? h('div', { class: 'chips' }, h('small', { class: 'quiet' }, 'Blocked buyers'),
        s.blocked.map(b => h('button', { type: 'button', class: 'chip', 'data-do': 'reqUnblock', 'data-buyer': b, title: 'Unblock' }, b, ' ×'))) : null,
      methodsEditor(s.rules),
      rulesEditor(s.rules)),

    step(5, 'Which ones go out by themselves?', 'Only while Auto offers is Live, and only when the price is sure. A kind needs a price first.',
      h('div', { class: 'autos' }, kinds.map(([name, rule]) => {
        const ok = ruleReady(rule);
        return h('label', { class: ok ? 'tick' : 'tick off', title: ok ? '' : 'Set a price in step 1 first' },
          h('input', { type: 'checkbox', 'data-rule': 'auto', 'data-cat': name, checked: !!rule.auto && ok, disabled: !ok }), name);
      })),
      h('small', { class: 'quiet' }, `${yourKinds(s).join(', ')}: every request is different, so they wait for you on their card.`)),

    step(6, 'Try it before you save', 'Runs what is on this page over your last requests, as if Live were on. Nothing is sent or saved.',
      h('div', { class: 'try-acts' }, h('button', { type: 'button', class: 'go', 'data-do': 'reqTry', disabled: !!state.requests.trying }, state.requests.trying ? 'Trying' : 'Try on recent requests')),
      trySample(s),
      state.requests.trialNote ? h('p', { class: 'note bad', role: 'alert' }, state.requests.trialNote) : null,
      trialView(state.requests.trial)),

    h('div', { class: 'setup-bar' },
      h('div', {}, h('b', {}, `Auto on for ${autoOn.length} of ${kinds.length} kinds`), h('small', { class: 'quiet' }, `${ready.length} of ${kinds.length} have a price`)),
      reqSetupError ? h('p', { class: 'note bad', role: 'alert' }, reqSetupError) : null,
      h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'reqSetup' }, 'Cancel'),
        h('button', { type: 'button', class: 'solid', 'data-do': 'reqSave', disabled: state.requests.busy }, 'Save'))));
}

const num0 = v => (typed(v) && typedNumber(v) !== 0 ? String(v) : '');
const wordsOf = text => String(text || '').split(',').map(w => w.trim()).filter(Boolean);

// The rules that keep the auto sender off a request. Every one starts off; a skipped request still waits under
// Skipped, where you can answer it by hand.
function rulesEditor(r) {
  const box = (key, label) => h('label', { class: 'tick' }, h('input', { type: 'checkbox', 'data-rules': key, checked: !!r[key] }), label);
  const field = (key, label, placeholder, mode = 'numeric') => h('label', {}, label, h('input', { 'data-rules': key, value: num0(r[key]), inputmode: mode, placeholder }));
  return h('div', { class: 'rules' },
    h('b', {}, 'Skip a request when'),
    h('div', { class: 'rule-grid' },
      h('label', {}, 'The buyer wrote any of', h('input', { 'data-rules': 'skipWords', value: r.skipWords, placeholder: 'refund, cheap, discord' })),
      h('label', {}, 'The buyer wrote none of', h('input', { 'data-rules': 'needWords', value: r.needWords, placeholder: 'Empty: no check' })),
      field('minAccountDays', 'Buyer account younger than, days', 'Off'),
      field('minReviews', 'Buyer has fewer reviews than', 'Off'),
      field('minPositive', 'Buyer less positive than, %', 'Off', 'decimal')),
    h('div', { class: 'autos' },
      box('skipSellers', 'The buyer is a verified seller'),
      box('skipDisputed', 'The buyer has disputed orders'),
      box('skipRepeat', 'Same buyer, same request within a day'),
      box('wholeWords', 'Whole words only')),
    fold('words', 'How these checks work', h('p', { class: 'hint' }, 'Split words with commas. With whole words, “elo” finds “my elo is 900” but not “elometer”. A buyer fact Eldorado does not give is never held against the buyer. Skipped requests wait under Skipped, and you can still answer them by hand.')));
}

// A message version as a buyer reads it, on the example request of step 1.
function sampleMessage(text, example) {
  const levels = example ? example.levels.split(' → ') : ['1', '75'];
  const values = {
    buyer: 'amy', nick: 'amy', price: example ? dollars(example.price) : '$2.40', delivery: deliveryLabel(example ? example.delivery : reqSetup.delivery),
    game: 'Arc Raiders', request: example ? example.levels : '1 → 75', from: levels[0], to: levels[1], kind: example ? example.name : 'Power Leveling',
  };
  return text.replace(/\{(\w+)\}/g, (all, key) => (key in values ? values[key] : all));
}

// The completion methods buyers ask for ("Solo", "Duo"), seen on your requests. Unticking one skips its requests.
function methodsEditor(rules) {
  const skip = new Set((rules.skipMethods || []).map(m => m.toLowerCase()));
  const seen = new Map();
  for (const r of (reqData() || { requests: [] }).requests) {
    const m = fieldOf(r, 'completion method').trim();
    if (m && /^(solo|duo|trio|squad|party|self[- ]?play|piloted|account ?sharing|with booster|play with booster)$/i.test(m)) seen.set(m.toLowerCase(), m);
  }
  for (const m of rules.skipMethods || []) seen.set(m.toLowerCase(), m);
  if (!seen.size) return null;
  return h('div', { class: 'methods' },
    h('div', { class: 'chips' }, h('small', { class: 'quiet' }, 'Completion methods you serve'),
      [...seen.values()].sort().map(m => h('label', { class: 'chip' }, h('input', { type: 'checkbox', 'data-method': m, checked: !skip.has(m.toLowerCase()) }), m))),
    h('small', { class: 'quiet' }, 'Untick one and its requests are skipped: no offer and no message. Your prices stay as they are.'));
}

// ---------- the full table ----------

// The highest level each Arc Raiders form offers; another kind ends at its last range.
const LEVEL_TOPS = { 'Power Leveling': 75, 'Stash Upgrade': 10, 'Workshop Leveling': 5 };
const levelTop = (name, rule) => LEVEL_TOPS[name] || Math.max(0, ...rule.ranges.filter(r => typed(r.to)).map(r => Math.round(typedNumber(r.to))));

// Every request from one level to every higher one, priced from the ranges. A price or time typed on a row wins
// over the ranges for exactly that request.
function pairsPanel() {
  const { cat, from } = reqPairs;
  const rule = reqSetup.categories[cat];
  const top = levelTop(cat, rule);
  const pairs = rule.pairs || (rule.pairs = {});
  const rows = [];
  for (let to = from + 1; to <= top; to++) rows.push(to);
  const own = Object.keys(pairs).length;
  return h('section', { class: 'pairs', 'data-key': 'pairs' + cat },
    h('div', { class: 'pairs-head' },
      h('div', {}, h('b', {}, `${cat}: full table`),
        h('small', { class: 'quiet' }, own ? `, ${plural(own, 'own price')}` : '')),
      h('label', { class: 'inline' }, 'From level', choice({ 'data-pairs': 'from', 'aria-label': 'From level' }, Array.from({ length: Math.max(1, top - 1) }, (_, i) => [String(i + 1), String(i + 1)]), String(from))),
      h('button', { type: 'button', class: 'link', 'data-do': 'reqPairs', 'data-cat': cat }, 'Close')),
    h('p', { class: 'quiet' }, 'Each row is one request a buyer can send. Empty boxes follow your ranges; type a price or a time and it wins for that exact request only.'),
    h('div', { class: 'pair-grid', role: 'table', 'aria-label': `${cat} from level ${from}` },
      h('div', { class: 'pair-row head', role: 'row' }, h('span', {}, 'Request'), h('span', {}, 'From your ranges'), h('span', {}, 'Your price, $'), h('span', {}, 'Delivery'), h('span', {})),
      rows.map(to => {
        const key = `${from}-${to}`;
        const mine = pairs[key] || {};
        const base = rangePrice(rule.ranges, from, to);
        const auto = deliveryFor(rule, Math.max(1, Math.ceil((to - from) / 25)));
        const set = typed(mine.price) || mine.delivery;
        return h('div', { class: set ? 'pair-row own' : 'pair-row', role: 'row', 'data-key': 'p' + key },
          h('span', {}, `${from} → ${to}`),
          h('span', { class: 'quiet' }, base == null ? 'no price' : `${dollars(Math.max(base, typedNumber(reqSetup.minPrice) || 0))}, ${deliveryLabel(auto)}`),
          h('input', { 'data-pair': key, 'data-field': 'price', value: mine.price || '', inputmode: 'decimal', placeholder: base == null ? '' : cents(Math.max(base, typedNumber(reqSetup.minPrice) || 0)), 'aria-label': `Your price for ${from} to ${to}` }),
          choice({ 'data-pair': key, 'data-field': 'delivery', 'aria-label': `Delivery for ${from} to ${to}` }, deliveryChoices('Automatic'), mine.delivery || ''),
          set ? h('button', { type: 'button', class: 'link', 'data-do': 'reqPairClear', 'data-pair': key, 'aria-label': `Use the ranges for ${from} to ${to}` }, 'Reset') : h('span', {}));
      })));
}

// ---------- change many prices with AI ----------

const AI_HELP = `I sell game services on Eldorado. Below are my prices for buyer requests, as JSON. Change them the way I ask at the end, then reply with ONLY the whole JSON in the same shape: no comments and no other text.
- "ranges" are whole prices in US dollars for going from level "from" to level "to". Keep them in order; each range starts where the one before ends.
- "perMillion" is the price for 1,000,000 coins. "price" is one price for every request of that kind.
- "markup" is a percent added to (or taken off, if negative) my own item offers, from -90 to 500.
- "delivery" is "" (my usual time) or one of: DELIVERIES.
- Use at most 2 decimals. Leave out nothing.`;

function aiExport() {
  const kinds = {};
  for (const [name, rule] of pricedKinds(reqSetup)) {
    const k = { kind: rule.kind };
    if (rule.kind === 'levels') {
      const starts = rangeStarts(rule.ranges);
      k.ranges = rule.ranges.map((r, i) => ({ from: starts[i], to: typed(r.to) ? Math.round(typedNumber(r.to)) : null, price: typed(r.total) ? Number(cents(typedNumber(r.total))) : null })).filter(r => r.to);
    } else if (rule.kind === 'coins') k.perMillion = typedNumber(rule.perMillion) || 0;
    else if (rule.kind === 'flat') k.price = typedNumber(rule.flat) || 0;
    else if (rule.kind === 'items') k.markup = typedNumber(rule.markup) || 0;
    k.delivery = rule.delivery || '';
    kinds[name] = k;
  }
  return { lowestPrice: typedNumber(reqSetup.minPrice) || 0, kinds };
}

// The answer pasted back: checked against what each kind takes, and the changes listed before anything is used.
function aiCheck(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return { error: 'No prices found. Paste the whole answer, starting at the first {.' };
  let data;
  try { data = JSON.parse(text.slice(start, end + 1)); } catch (e) { return { error: 'The answer isn’t complete JSON. Ask the AI to send only the JSON, then paste it again.' }; }
  if (!data || typeof data.kinds !== 'object') return { error: 'The answer has no "kinds". Ask the AI to keep the same shape.' };
  const before = aiExport();
  const changes = [];
  const next = {};
  const num = (v, what) => { const n = typedNumber(v); if (!Number.isFinite(n) || n < 0 || n > 10000) throw new Error(`${what} is not a price.`); return Math.round(n * 100) / 100; };
  try {
    for (const [name, k] of Object.entries(data.kinds)) {
      const old = before.kinds[name];
      if (!old || !k || typeof k !== 'object') continue;
      const patch = {};
      if (old.kind === 'levels' && Array.isArray(k.ranges)) {
        const ranges = k.ranges.map(r => ({ to: Math.round(typedNumber(r.to)), price: num(r.price, `${name} ${r.from} → ${r.to}`) })).sort((a, b) => a.to - b.to);
        let from = 1;
        for (const r of ranges) {
          if (!(r.to > from)) throw new Error(`${name}: a range has to end above level ${from}.`);
          const was = old.ranges.find(o => o.to === r.to && o.from === from);
          if (!was || was.price !== r.price) changes.push(`${name} ${from} → ${r.to}: ${was && was.price != null ? dollars(was.price) : 'new'} → ${dollars(r.price)}`);
          from = r.to;
        }
        if (old.ranges.length !== ranges.length && !changes.some(c => c.startsWith(name))) changes.push(`${name}: ${plural(ranges.length, 'range')}`);
        patch.ranges = ranges.map(r => ({ to: String(r.to), total: cents(r.price) }));
      }
      for (const [key, label] of [['perMillion', 'per million coins'], ['price', 'price']]) {
        if (k[key] != null && old[key] != null) {
          const v = num(k[key], `${name} ${label}`);
          if (v !== old[key]) changes.push(`${name} ${label}: ${dollars(old[key])} → ${dollars(v)}`);
          patch[key === 'price' ? 'flat' : key] = cents(v);
        }
      }
      if (k.markup != null && old.markup != null) {
        const v = Math.round(typedNumber(k.markup));
        if (!(v >= -90 && v <= 500)) throw new Error(`${name}: the markup has to be between -90 and 500.`);
        if (v !== old.markup) changes.push(`${name} markup: ${old.markup}% → ${v}%`);
        patch.markup = String(v);
      }
      if (typeof k.delivery === 'string' && k.delivery !== old.delivery) {
        if (k.delivery && !deliveryCodes().includes(k.delivery)) throw new Error(`${name}: “${k.delivery}” is not a delivery time Eldorado takes.`);
        changes.push(`${name} delivery: ${old.delivery ? deliveryLabel(old.delivery) : 'your usual time'} → ${k.delivery ? deliveryLabel(k.delivery) : 'your usual time'}`);
        patch.delivery = k.delivery;
      }
      next[name] = patch;
    }
    if (data.lowestPrice != null) {
      const v = num(data.lowestPrice, 'The lowest price');
      if (v !== before.lowestPrice) changes.push(`Lowest price: ${dollars(before.lowestPrice)} → ${dollars(v)}`);
      next[''] = { minPrice: cents(v) };
    }
  } catch (e) {
    return { error: e.message };
  }
  return { changes, next };
}

function aiPanel() {
  if (!reqAi) return h('button', { type: 'button', class: 'line ai-open', 'data-do': 'reqAi' }, 'Change many prices at once with AI');
  const n = (k, title, text, ...body) => h('div', { class: 'ai-step' }, h('span', { class: 'step-num', 'aria-hidden': 'true' }, String(k)),
    h('div', {}, h('b', {}, title), h('p', { class: 'quiet' }, text), body));
  return h('section', { class: 'ai-box', 'data-key': 'ai' },
    h('div', { class: 'pairs-head' }, h('div', {}, h('b', {}, 'Change many prices at once with AI'),
      h('small', { class: 'quiet' }, ' with ChatGPT or any AI. Nothing is saved until you click Save.')),
    h('button', { type: 'button', class: 'link', 'data-do': 'reqAi' }, 'Close')),
    n(1, 'Copy your prices', 'This copies your prices with the instructions the AI needs.',
      h('button', { type: 'button', class: 'solid', 'data-do': 'reqAiCopy' }, reqAi.copied ? 'Copied ✓' : 'Copy my prices')),
    n(2, 'Ask the AI', 'Paste it into the chat and add what you want under it, like “raise every level price 10%” or “make Power Leveling 1 → 75 cost $2.50”.'),
    n(3, 'Paste the answer here', 'Then check it: you see every change before it is used.',
      h('textarea', { 'data-ai': 'text', rows: 5, 'aria-label': 'The AI’s answer', placeholder: '{ "lowestPrice": 1, "kinds": { … } }' }, reqAi.text || ''),
      h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'reqAiCheck', disabled: !(reqAi.text || '').trim() }, 'Check it'))),
    reqAi.error ? h('p', { class: 'note bad', role: 'alert' }, reqAi.error) : null,
    reqAi.changes ? h('div', { class: 'ai-changes' },
      reqAi.changes.length ? [h('b', {}, `${plural(reqAi.changes.length, 'change')}`), h('ul', {}, reqAi.changes.map(c => h('li', {}, c))),
        h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'reqAiUse' }, 'Use these prices'),
          h('small', { class: 'quiet' }, 'They fill in above. Save at the bottom keeps them.'))]
        : h('p', { class: 'quiet' }, 'The answer changes nothing.')) : null);
}

// One request typed in by hand: what it would cost and why.
function trySample(s) {
  const names = Object.keys(s.categories).filter(n => n !== 'Raids');
  const smp = s.sample;
  const levels = (s.categories[smp.category] || {}).kind === 'levels';
  return h('div', { class: 'try-sample' },
    choice({ 'data-sample': 'category', 'aria-label': 'Kind of request' }, names.map(n => [n, n]), smp.category),
    levels ? [
      h('input', { class: 'lvl', 'data-sample': 'current', value: smp.current, inputmode: 'numeric', placeholder: 'From level', 'aria-label': 'Current level' }),
      h('input', { class: 'lvl', 'data-sample': 'desired', value: smp.desired, inputmode: 'numeric', placeholder: 'To level', 'aria-label': 'Desired level' }),
    ] : null,
    h('input', { class: 'grow', 'data-sample': 'text', value: smp.text, placeholder: levels ? 'What the buyer wrote (optional)' : 'What the buyer wrote, like 12 Tempest IV', 'aria-label': 'What the buyer wrote' }),
    h('button', { type: 'button', class: 'line', 'data-do': 'reqTrySample', disabled: !!state.requests.trying }, 'Price it'));
}

const OUTCOME = { send: ['pill up', 'Would send'], rule: ['pill quiet', 'Rule skips'], you: ['pill warn', 'Waits for you'] };

function trialRow(r, sample) {
  const [cls, label] = OUTCOME[r.outcome] || OUTCOME.you;
  return h('div', { class: sample ? 'try-item sample' : 'try-item', 'data-key': 't' + (sample ? 'sample' : r.id) },
    h('div', { class: 'try-head' },
      h('b', {}, r.category, r.basis ? h('span', { class: 'quiet' }, `, ${r.basis}`) : null),
      h('span', { class: 'grow' }),
      r.price != null ? h('b', {}, dollars(r.price)) : null,
      r.delivery ? h('small', { class: 'quiet' }, deliveryLabel(r.delivery)) : null,
      h('span', { class: cls }, label)),
    r.text && !sample ? h('small', { class: 'quiet clip' }, `“${r.text}”`) : null,
    r.why ? h('small', { class: r.outcome === 'rule' ? 'quiet' : 'warn-text' }, r.why) : null,
    sample && (r.steps || []).length ? howList(r.steps, 'tsteps') : null,
    sample && r.message ? h('div', { class: 'buyer-sees' }, h('small', {}, 'Buyer123 would read'), h('p', {}, r.message)) : null);
}

function trialView(t) {
  if (!t) return null;
  const c = t.counts || {};
  const rows = t.rows || [];
  return h('div', { class: 'try-out' },
    t.sample ? trialRow(t.sample, true) : null,
    rows.length ? h('p', { class: 'example' }, `Last ${rows.length} requests: `, h('b', {}, `${c.send || 0} would go out by themselves`),
      `, ${c.rule || 0} skipped by your rules, ${c.you || 0} wait for you.`) : h('p', { class: 'quiet' }, 'No recent requests to try on yet.'),
    rows.length ? h('div', { class: 'try-list' }, rows.map(r => trialRow(r))) : null);
}

// Prices and rules as the server takes it, or null with reqSetupError set.
function setupSettings() {
  const s = reqSetup;
  const num = v => typedNumber(v);
  const categories = {};
  for (const [name, rule] of Object.entries(s.categories)) {
    let bands = rule.bands || [];
    if (rule.ranges) {
      const rows = rule.ranges.filter(r => String(r.to).trim() !== '' || String(r.total).trim() !== '');
      bands = [];
      let from = 1;
      for (const r of rows) {
        const to = Math.round(num(r.to));
        const fail = text => { reqSetupError = `${name}: ${text}`; draw(); return null; };
        if (!typed(r.to) || to <= from) return fail(`each range has to end above level ${from}.`);
        if (!typed(r.total) || num(r.total) < 0) return fail(`put a price on levels ${from} → ${to}.`);
        bands.push({ upTo: to, each: Math.round(num(r.total) / (to - from) * 1e4) / 1e4 });
        from = to;
      }
    }
    const pairs = {};
    for (const [key, p] of Object.entries(rule.pairs || {})) {
      if (!typed(p.price) && !p.delivery) continue;
      if (!typed(p.price) || num(p.price) <= 0) {
        reqSetupError = `${name}: put a price on ${key.replace('-', ' → ')} in the full table, or reset it.`;
        draw();
        return null;
      }
      pairs[key] = { price: Math.round(num(p.price) * 100) / 100, delivery: p.delivery || '' };
    }
    const ok = rule.kind !== 'review' && (ruleReady(rule) || Object.keys(pairs).length > 0);
    categories[name] = {
      auto: !!rule.auto && ok, delivery: rule.delivery || '', perMillion: num(rule.perMillion) || 0, flat: num(rule.flat) || 0,
      markup: num(rule.markup) || 0, bands,
    };
    if (rule.kind === 'levels') categories[name].pairs = pairs;
  }
  const r = s.rules;
  const whole = v => (typed(v) ? Math.max(0, Math.round(num(v))) : 0);
  const rules = {
    skipWords: wordsOf(r.skipWords), needWords: wordsOf(r.needWords), wholeWords: !!r.wholeWords,
    skipSellers: !!r.skipSellers, skipDisputed: !!r.skipDisputed, skipRepeat: !!r.skipRepeat,
    minAccountDays: Math.min(3650, whole(r.minAccountDays)), minReviews: whole(r.minReviews),
    minPositive: typed(r.minPositive) ? Math.min(100, Math.max(0, num(r.minPositive))) : 0,
    maxPrice: typed(r.maxPrice) ? Math.max(0, num(r.maxPrice)) : 0,
    skipMethods: r.skipMethods || [],
  };
  reqSetupError = '';
  return {
    delivery: s.delivery, deliveryMode: s.deliveryMode === 'auto' ? 'auto' : 'fixed', messages: s.messages.map(m => m.trim()).filter(Boolean),
    offerOnly: !!s.offerOnly, minPrice: num(s.minPrice) || 0, platforms: s.platforms, categories, rules,
  };
}

function requestsPage() {
  if (!state.hub) return needsServer('Requests', 'It reads what buyers ask for, prices it from your rules, and can answer by itself.');
  const d = reqData();
  if (!d) return empty('look', 'Reading requests', (state.requests && state.requests.note) || 'Your server looks for new ones every few seconds.');
  if (reqSetup) return h('div', { class: 'scroll page-body setup-page' }, reqSetupPanel());
  return h('div', { class: 'desk' },
    h('div', { class: 'desk-side scroll' }, reqStatus(d), reqNav(d)),
    reqView === 'feed' ? reqInbox(d)
      : h('div', { class: 'desk-main scroll', 'data-key': 'dm' + reqView }, reqView === 'stats' ? reqStatsView(d) : reqLosingView(d)));
}

// ---------- stats ----------

const pctText = v => (v == null ? '-' : `${v}%`);

function untilMidnight() {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const minutes = Math.max(0, Math.round((end - now) / 60000));
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const REQ_KIND_COLS = {
  kind: [k => k.kind, 'text'],
  game: [k => k.game, 'text'],
  offers: [k => k.offers],
  won: [k => k.won],
  rate: [k => k.offers ? k.won / k.offers : null],
  sold: [k => k.sold],
};
const REQ_LOST_COLS = {
  request: [e => `${e.game}, ${e.category}`, 'text'],
  yours: [e => e.price != null ? Number(e.price) : null],
  winner: [e => e.winner && e.winner.price != null ? Number(e.winner.price) : null],
  seller: [e => (e.winner || {}).seller, 'text'],
};

// Every number once, side by side for the three periods, so today reads against the week.
function reqStatsView(d) {
  const rp = d.report;
  if (!rp) return empty('look', 'Stats need SellerDesk 1.15 on your server too');
  const waiting = d.requests.filter(r => reqToAnswer(r) && (r.quote || {}).price != null).length;
  const kinds = rp.periods['90'].byKind || [];
  const since = rp.since && rp.since > reqNow() - 89 * 86400 ? new Date(rp.since * 1000) : null;
  const periods = [rp.periods.today, rp.periods['7'], rp.periods['90']];
  const line = (label, value, tone) => h('tr', {}, h('th', { scope: 'row' }, label), periods.map(p => { const v = value(p); return h('td', { class: ('n ' + (tone && v && v !== '$0.00' && v !== '-' ? tone : '')).trim() }, v); }));
  return [
    h('section', { class: 'sheet' }, sheetHead('How your requests went', waiting ? h('div', { class: 'end' }, h('button', { type: 'button', class: 'line small', 'data-do': 'reqShowOpen' }, `${plural(waiting, 'request')} waiting for a click`)) : null),
      h('table', { class: 'periods' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'What')), h('th', { scope: 'col', class: 'n' }, 'Today', h('small', {}, `${untilMidnight()} left`)), h('th', { scope: 'col', class: 'n' }, 'Last 7 days'),
          h('th', { scope: 'col', class: 'n' }, 'Last 90 days', since ? h('small', {}, `since ${shortDay(since)}`) : null))),
        h('tbody', {}, line('Requests seen', p => p.seen), line('Offers sent', p => p.offers), line('Sent by itself', p => p.auto), line('Sent by you', p => p.byYou),
          line('Won', p => p.won, 'rise'), line('Win rate', p => pctText(p.losing.winRate)), line('Sold', p => dollars(p.sold), 'rise'),
          line('Needed a price', p => p.noPrice, 'warn-text'), line('Skipped by your rules', p => p.rule), line('Send failures', p => p.failed, 'fall'))),
      h('p', { class: 'hint' }, 'Offers you sent on the site count too.')),
    kinds.length ? h('section', { class: 'sheet items' }, sheetHead('By kind of request', h('span', {}, 'last 90 days')),
      h('table', {},
        h('colgroup', {}, ['kind', 'game', 'num', 'num', 'num', 'num'].map(c => h('col', { class: 'k-' + c }))),
        h('thead', {}, h('tr', {}, [['kind', 'Kind'], ['game', 'Game'], ['offers', 'Offers'], ['won', 'Won'], ['rate', 'Win rate'], ['sold', 'Sold']]
          .map(([col, t]) => sortHead('reqKinds', REQ_KIND_COLS, col, t, REQ_KIND_COLS[col][1] ? null : { class: 'n' })))),
        h('tbody', {}, sortRows('reqKinds', kinds, REQ_KIND_COLS).map(k => h('tr', {},
          h('td', {}, h('b', {}, k.kind)), h('td', { class: 'quiet' }, k.game), h('td', { class: 'n' }, String(k.offers)), h('td', { class: 'n' }, String(k.won)),
          h('td', { class: 'n' }, k.offers ? `${Math.round(k.won / k.offers * 100)}%` : '-'), h('td', { class: 'n' }, dollars(k.sold))))))) : null,
  ];
}

// ---------- why am I losing? ----------

// When a buyer picks someone else, Eldorado shows you the offer that won. Your server keeps those for 90 days
// and puts the winner's price next to yours.
function reqLosingView(d) {
  const rp = d.report;
  if (!rp) return empty('look', 'This needs SellerDesk 1.15 on your server too');
  const L = rp.periods[reqLosingDays].losing;
  const start = reqNow() - Number(reqLosingDays) * 86400;
  const rows = (rp.lost || []).filter(e => (e.closed || 0) >= start);
  let said;
  if (!L.lost) said = L.won ? 'You haven’t lost one in this time. Nothing to fix here.' : 'No offer of yours has closed in this time yet.';
  else if (!L.priced) said = 'Your own price shows on offers your server saw go out. The ones lost so far had none, so only the winners are listed.';
  else if (L.above) said = `When you lose, you’re usually ${Math.round(L.over)}% more expensive than the winner (${L.above} of ${L.priced} lost offers were above the winning price).`;
  else said = `When you lose, it isn’t the price: you were at or under the winner on all ${L.priced} lost offers with a known price. Reviews and delivery time decide those.`;
  return [
    h('section', { class: 'sheet' }, sheetHead('Why am I losing?', ask('losing', 'why am I losing'), h('div', { class: 'end' }, segment('Period', [['7', '7 days'], ['30', '30 days'], ['90', '90 days']], reqLosingDays, 'reqLosingDays'))),
      askNote('losing', 'When a buyer picks another seller, Eldorado shows you the offer that won. Your server reads it after the request closes and puts the winning price next to yours. Only your own offers are used.'),
      h('p', { class: 'big-say' }, said),
      h('div', { class: 'figs' }, fig('Win rate', pctText(L.winRate)), fig('Sold', L.won), fig('Lost to another seller', L.lost)),
      L.rivals && L.rivals.length ? h('p', { class: 'hint' }, 'Beaten most by ', L.rivals.map((r, i) => [i ? ', ' : '', h('b', {}, r.seller), ` (${r.wins})`]), '.') : null,
      L.above ? h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'reqSetup' }, 'Prices and rules')) : null),
    rows.length ? h('section', { class: 'sheet items' }, sheetHead('Offers that lost'),
      h('table', {},
        h('colgroup', {}, ['req', 'num', 'num', 'sell'].map(c => h('col', { class: 'k-' + c }))),
        h('thead', {}, h('tr', {}, [['request', 'Request'], ['yours', 'Your offer'], ['winner', 'Winning offer'], ['seller', 'Seller']]
          .map(([col, t]) => sortHead('reqLost', REQ_LOST_COLS, col, t, REQ_LOST_COLS[col][1] ? null : { class: 'n' })))),
        h('tbody', {}, sortRows('reqLost', rows, REQ_LOST_COLS).map(e => {
          const w = e.winner || {};
          return h('tr', { 'data-key': 'l' + e.id },
            h('td', {}, h('b', {}, e.category), h('small', {}, [e.game, e.basis ? e.basis.replace(/^levels /, '') : ''].filter(Boolean).join(', '))),
            h('td', { class: 'n' }, e.price != null ? [dollars(Number(e.price)), h('small', {}, overText(Number(e.price), Number(w.price)))] : h('span', { class: 'quiet' }, '-')),
            h('td', { class: 'n' }, w.price != null ? h('b', {}, dollars(Number(w.price))) : '-', w.delivery ? h('small', {}, deliveryLabel(w.delivery)) : null),
            h('td', {}, w.seller || h('span', { class: 'quiet' }, 'not known'), w.reviews != null ? h('small', {}, plural(w.reviews, 'review')) : null));
        })))) : null,
  ];
}

function reqRuleOf(cat) { return cat ? reqSetup.categories[cat] : reqSetup; }

Object.assign(CLICKS, {
  reqShown(target) {
    reqView = 'feed';
    reqShown = target.dataset.value;
    draw();
  },
  reqMode(target) {
    const mode = target.dataset.value;
    if (mode === reqMode()) {
      reqAskLive = false;
      draw();
      return;
    }
    if (mode === 'live') {
      reqAskLive = true;
      draw();
      return;
    }
    reqAskLive = false;
    send('reqSettings', { settings: { mode } });
    draw();
  },
  reqLive() {
    reqAskLive = false;
    send('reqSettings', { settings: { mode: 'live' } });
    draw();
  },
  reqLiveCancel() {
    reqAskLive = false;
    draw();
  },
  reqSetup() {
    reqSetupError = '';
    if (reqSetup) reqSetup = null;
    else {
      reqSetup = JSON.parse(JSON.stringify(reqData().settings));
      reqSetup.deliveryMode = reqSetup.deliveryMode || 'fixed';
      reqSetup.messages = (reqSetup.messages && reqSetup.messages.length ? reqSetup.messages : [reqSetup.message || '']).slice(0, 5);
      reqSetup.offerOnly = !!reqSetup.offerOnly;
      reqMsgAt = 0;
      reqPairs = null;
      reqAi = null;
      for (const [name, rule] of Object.entries(reqSetup.categories)) {
        if (rule.kind !== 'levels') continue;
        rule.ranges = rangesOf(name, rule.bands);
        rule.pairs = Object.fromEntries(Object.entries(rule.pairs || {}).map(([k, p]) => [k, { price: String(p.price), delivery: p.delivery || '' }]));
      }
      reqStandard = standardSheet(reqSetup);
      reqSetup.preset = '';
      const rules = Object.assign({ wholeWords: true }, reqSetup.rules || {});
      rules.skipWords = (rules.skipWords || []).join(', ');
      rules.needWords = (rules.needWords || []).join(', ');
      rules.skipMethods = (rules.skipMethods || []).slice();
      reqSetup.rules = rules;
      const first = pricedKinds(reqSetup)[0];
      reqSetup.sample = { category: first ? first[0] : Object.keys(reqSetup.categories)[0], text: '', current: '', desired: '' };
      send('reqTryClear', {});
    }
    draw();
  },
  reqPreset(target) {
    applyPreset(target.dataset.value);
    draw();
  },
  reqAdjust(target) {
    adjustAll(Number(target.dataset.value));
    draw();
  },
  reqToken(target) {
    const i = Math.min(reqMsgAt, reqSetup.messages.length - 1);
    const text = reqSetup.messages[i] || '';
    reqSetup.messages[i] = (text && !/\s$/.test(text) ? text + ' ' : text) + target.dataset.value;
    draw();
  },
  reqMsgAdd() {
    reqSetup.messages.push('');
    reqMsgAt = reqSetup.messages.length - 1;
    draw();
  },
  reqMsgDrop(target) {
    reqSetup.messages.splice(Number(target.dataset.i), 1);
    reqMsgAt = 0;
    draw();
  },
  reqView(target) {
    reqView = target.dataset.value;
    draw();
  },
  reqLosingDays(target) {
    reqLosingDays = target.dataset.value;
    draw();
  },
  reqShowOpen() {
    reqView = 'feed';
    reqShown = 'open';
    draw();
  },
  reqPairs(target) {
    const cat = target.dataset.cat;
    reqPairs = reqPairs && reqPairs.cat === cat ? null : { cat, from: 1 };
    draw();
  },
  reqPairClear(target) {
    delete reqSetup.categories[reqPairs.cat].pairs[target.dataset.pair];
    draw();
  },
  reqAi() {
    reqAi = reqAi ? null : { text: '' };
    draw();
  },
  reqAiCopy() {
    const text = AI_HELP.replace('DELIVERIES', deliveryCodes().join(', ')) + '\n\nWhat I want: (write it here)\n\n' + JSON.stringify(aiExport(), null, 2);
    if (host) send('reqCopy', { text });
    else if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
    reqAi.copied = true;
    draw();
  },
  reqAiCheck() {
    const out = aiCheck(reqAi.text || '');
    reqAi.error = out.error || '';
    reqAi.changes = out.error ? null : out.changes;
    reqAi.next = out.next || null;
    draw();
  },
  reqAiUse() {
    for (const [name, patch] of Object.entries(reqAi.next || {})) {
      if (name === '') Object.assign(reqSetup, patch);
      else if (reqSetup.categories[name]) Object.assign(reqSetup.categories[name], patch);
    }
    reqSetup.preset = '';
    reqAi = null;
    draw();
  },
  reqSave() {
    const settings = setupSettings();
    if (!settings) return;
    send('reqSettings', { settings });
    reqSetup = null;
    draw();
  },
  reqTry() {
    const settings = setupSettings();
    if (settings) send('reqTry', { settings });
  },
  reqTrySample() {
    const settings = setupSettings();
    if (!settings) return;
    const smp = reqSetup.sample;
    const levels = (reqSetup.categories[smp.category] || {}).kind === 'levels';
    send('reqTry', { settings, sample: { category: smp.category, text: smp.text, current: levels ? smp.current : '', desired: levels ? smp.desired : '' } });
  },
  reqRangeAdd(target) {
    const rule = reqSetup.categories[target.dataset.cat];
    const last = rule.ranges.length ? Number(rule.ranges[rule.ranges.length - 1].to) || 0 : 0;
    rule.ranges.push({ to: last ? String(last + 25) : '', total: '' });
    reqSetup.preset = '';
    draw();
  },
  reqRangeDrop(target) {
    reqSetup.categories[target.dataset.cat].ranges.splice(Number(target.dataset.i), 1);
    draw();
  },
  reqUnblock(target) {
    reqSetup.blocked = reqSetup.blocked.filter(b => b !== target.dataset.buyer);
    send('reqSettings', { settings: { blocked: reqSetup.blocked } });
    draw();
  },
  reqBlock(target) {
    const blocked = reqData().settings.blocked.concat([target.dataset.buyer]);
    send('reqSettings', { settings: { blocked } });
  },
  reqPick(target) {
    reqPicked = target.dataset.request;
    draw();
  },
  reqSend(target) {
    const r = reqData().requests.find(x => x.id === target.dataset.id);
    if (!r) return;
    const base = reqDefaults(r);
    const draft = target.dataset.quick ? {} : reqDraft[r.id] || {};
    send('reqOffer', { id: r.id, price: draft.price !== undefined ? draft.price : base.price, delivery: draft.delivery !== undefined ? draft.delivery : base.delivery });
    delete reqDraft[r.id];
  },
  reqOpenSite(target) {
    send('openUrl', { url: target.dataset.url });
  },
  reqWithdraw(target) {
    send('reqWithdraw', { id: target.dataset.id });
  },
  reqHide(target) {
    send('reqHide', { id: target.dataset.id, hidden: target.dataset.hidden });
  },
  reqSkip(target) {
    send('reqSkip', { id: target.dataset.id, skipped: target.dataset.skipped });
  },
});

// Typing in a request card or in Prices and rules only changes the local draft; Save or Send sends it.
function reqInput(node) {
  if (node.dataset.req) {
    editing = node;
    const draft = reqDraft[node.dataset.id] || (reqDraft[node.dataset.id] = {});
    draft[node.dataset.req] = node.dataset.req === 'price' ? node.value.replace(',', '.').replace(/[^\d.]/g, '') : node.value;
    if (node.dataset.req === 'price' && draft.price !== node.value) node.value = draft.price;
    if (node.dataset.req === 'price') {
      const button = node.closest('.req-edit').querySelector('[data-do=reqSend]');
      if (button) button.disabled = state.requests.busy || !typed(draft.price);
    }
    return true;
  }
  if (node.dataset.msg !== undefined && reqSetup) {
    editing = node;
    reqMsgAt = Number(node.dataset.msg);
    reqSetup.messages[reqMsgAt] = node.value;
    draw();
    return true;
  }
  if (node.dataset.method && reqSetup) {
    const m = node.dataset.method;
    const rest = (reqSetup.rules.skipMethods || []).filter(x => x.toLowerCase() !== m.toLowerCase());
    reqSetup.rules.skipMethods = node.checked ? rest : rest.concat([m]);
    draw();
    return true;
  }
  if (node.dataset.pairs === 'from' && reqSetup && reqPairs) {
    reqPairs.from = Number(node.value) || 1;
    draw();
    return true;
  }
  if (node.dataset.pair && reqSetup && reqPairs) {
    const pairs = reqSetup.categories[reqPairs.cat].pairs;
    const p = pairs[node.dataset.pair] || (pairs[node.dataset.pair] = { price: '', delivery: '' });
    if (node.dataset.field === 'price') {
      editing = node;
      p.price = node.value.replace(',', '.').replace(/[^\d.]/g, '');
      if (p.price !== node.value) node.value = p.price;
    } else p.delivery = node.value;
    if (!typed(p.price) && !p.delivery) delete pairs[node.dataset.pair];
    draw();
    return true;
  }
  if (node.dataset.ai && reqAi) {
    editing = node;
    reqAi.text = node.value;
    reqAi.changes = null;
    reqAi.error = '';
    draw();
    return true;
  }
  if ((node.dataset.rules || node.dataset.sample) && reqSetup) {
    const into = node.dataset.rules ? reqSetup.rules : reqSetup.sample;
    const key = node.dataset.rules || node.dataset.sample;
    into[key] = node.type === 'checkbox' ? node.checked : node.value;
    if (node.type !== 'checkbox' && node.tagName !== 'SELECT') editing = node;
    draw();
    return true;
  }
  if (node.dataset.rule && reqSetup) {
    const rule = reqRuleOf(node.dataset.cat);
    const key = node.dataset.rule;
    if (key === 'to' || key === 'total') rule.ranges[Number(node.dataset.i)][key] = node.value;
    else if (key === 'auto') rule.auto = node.checked;
    else if (key === 'offerOnly') reqSetup.offerOnly = node.checked;
    else if (key === 'platform') reqSetup.platforms = node.checked ? reqSetup.platforms.concat([node.dataset.value]) : reqSetup.platforms.filter(p => p !== node.dataset.value);
    else rule[key] = node.value;
    if (['to', 'total', 'perMillion', 'flat', 'markup'].includes(key)) reqSetup.preset = '';
    if (node.type !== 'checkbox' && node.type !== 'radio' && node.tagName !== 'SELECT') editing = node;
    draw();
    return true;
  }
  return false;
}

document.addEventListener('click', event => {
  const target = event.target.closest('[data-do]');
  const action = target && target.dataset.do;
  // A click outside the open menu closes it, and so does picking something in it.
  if (menu && action !== 'menu' && action !== 'dismiss' && (action || !event.target.closest('[data-menu]'))) {
    menu = null;
    if (!CLICKS[action]) draw();
  }
  if (!target) return;
  if (CLICKS[action]) CLICKS[action](target);
  else send(action, { id: selected });
  if (menu === null && document.querySelector('.pop')) draw();   // an action that only sends leaves the redraw to us
});

document.addEventListener('input', event => {
  const node = event.target;
  if (reqInput(node)) return;
  if (node.dataset.opp === 'name') {
    editing = node;
    oppName = node.value;
    draw();
  } else if (node.dataset.opp && oppForm) {
    editing = node;
    oppForm[node.dataset.opp] = node.value;
    if (node.dataset.opp === 'price') oppForm.priced = true;
    draw();
  } else if (node.dataset.filter) {
    filter = node.value;
    draw();
  } else if (node.dataset.orderFilter) {
    orderFilter = node.value;
    draw();
  } else if (node.dataset.edit) {
    editing = node;
    const [type, data] = editMessage(node, 'typed');
    send(type, data);
  } else if (node.dataset.fin === 'shareAdd') {
    if (node.value) (shareAdded[node.dataset.order] = shareAdded[node.dataset.order] || new Set()).add(node.value);
    node.value = '';
    draw();
  } else if (node.dataset.fin) {
    editing = node;
    if (node.dataset.fin === 'units') {
      // Units or percent, with a decimal point or comma: "0.5", "33,3".
      const o = fixOrder();
      let text = node.value.replace(',', '.').replace(/[^\d.]/g, '');
      const dot = text.indexOf('.');
      if (dot >= 0) text = text.slice(0, dot + 1) + text.slice(dot + 1).replace(/\./g, '');
      if (text !== node.value) node.value = text;
      draftFor(o)[node.dataset.person] = modeFor(o) === 'percent'
        ? (text === '' ? '' : roundUnits(Number(text) / 100 * o.quantity))
        : text;
      draw();
    } else {
      finDraft[node.dataset.fin] = node.value;
      if (node.dataset.fin === 'from' || node.dataset.fin === 'until') draw();   // the amount to settle follows the days
    }
  } else if (node.dataset.personFind) {
    personFind = node.value;
    draw();
  } else if (node.dataset.teamFind) {
    teamFind = node.value;
    draw();
  } else if (node.dataset.stockFind) {
    stockFind = node.value;
    draw();
  } else if (node.dataset.stockRange) {
    stockRange[node.dataset.stockRange] = node.value;
  } else if (node.dataset.feeField) {
    editing = node;
    const row = draftFees()[Number(node.dataset.index)];
    if (row) row[node.dataset.feeField] = node.value;
  } else if (node.dataset.bundle || node.dataset.cost || node.dataset.buyerNote !== undefined || node.dataset.eachOrder || node.dataset.auto) {
    editing = node;
  } else if (node.dataset.bulk === 'percent') {
    bulk.percent = node.value;
    bulk.ask = null;
    draw();
  }
});

document.addEventListener('change', event => {
  const node = event.target;
  if (node.dataset.sortPick) setOfferSort({ value: node.value, descending: !!state.descending });
  else if (node.dataset.bundle) {
    editing = null;
    send('bundle', { id: node.dataset.bundle, text: node.value });
  }
  else if (node.dataset.stockAcct) {
    stockAcct = node.value;
    draw();
  }
  else if (node.dataset.stockLink) {
    editing = null;
    if (node.value.trim()) send('stockLink', { offer: node.dataset.stockLink, items: [node.value.trim()] });
  }
  else if (node.dataset.teamMember) send('teamPerson', { member: node.dataset.teamMember, person: node.value });
  else if (node.dataset.teamMark) {
    if (node.checked) teamMarks.add(node.dataset.teamMark); else teamMarks.delete(node.dataset.teamMark);
    draw();
  }
  else if (node.dataset.auto) {
    editing = null;
    const rule = ((autoData() || {}).rules || {})[node.dataset.autoOffer] || {};
    const before = rule[node.dataset.auto];
    if (node.value.trim() !== (before == null ? '' : String(before)))
      send('autoSet', { offer: node.dataset.autoOffer, title: node.dataset.title, field: node.dataset.auto, value: node.value.trim() });
  }
  else if (node.dataset.cost) {
    editing = null;
    const offer = state.offers.find(o => o.id === node.dataset.cost);
    const before = offer ? costOf(offer) : null;
    if (node.value.trim() !== (before === null ? '' : String(before))) send('setCost', { offer: node.dataset.cost, title: node.dataset.title, cost: node.value.trim().replace(',', '.') });
  }
  else if (node.dataset.eachOrder) {
    editing = null;
    const own = ((ledger() && ledger().orderEach) || {})[node.dataset.eachOrder];
    if (node.value.trim() !== (own == null ? '' : String(own))) send('orderEach', { order: node.dataset.eachOrder, each: node.value.trim().replace(',', '.') });
  }
  else if (node.dataset.offerEach) {
    editing = null;
    const own = offerEach(node.dataset.offerEach);
    if (node.value.trim() !== (own == null ? '' : String(own))) send('offerEach', { offer: node.dataset.offerEach, each: node.value.trim().replace(',', '.') });
  }
  else if (node.dataset.feeField) editing = null;
  else if (node.dataset.buyerNote !== undefined) {
    editing = null;
    if (node.value.trim() !== buyerNote(node.dataset.buyerNote)) send('buyerNote', { buyer: node.dataset.buyerNote, note: node.value });
  }
  else if (node.dataset.extend === 'time') extendTime = node.value;
  else if (node.dataset.extend === 'reason') extendReason = node.value;
  else if (node.dataset.bulk) {
    bulk[node.dataset.bulk] = node.value;
    bulk.ask = null;
    draw();
  }
});

document.addEventListener('focusin', event => {
  const node = event.target;
  if (node.tagName === 'TR' && node.dataset.id && node.dataset.id !== selected) {
    selected = node.dataset.id;
    draw();
  }
  if (!node.dataset.edit) return;
  const id = rowOf(node);
  if (id !== selected) {
    selected = id;
    draw();
  }
  node.select();
  fresh = node;
});

document.addEventListener('mouseup', event => {
  if (event.target === fresh) event.preventDefault();
  fresh = null;
});

document.addEventListener('focusout', event => {
  if (event.target === editing) editing = null;
});

document.addEventListener('mouseover', event => {
  const column = event.target.closest('[data-tip]');
  const tip = document.getElementById('tip');
  if (tip) tip.textContent = column ? column.dataset.tip : tip.dataset.rest;
});

// ---------- dragging a price on the sales line ----------

let dragFrame = 0;

function priceFrom(line, clientX) {
  const box = line.getBoundingClientRect();
  const lo = Number(line.dataset.lo), hi = Number(line.dataset.hi);
  const share = Math.max(0, Math.min(1, (clientX - box.left) / (box.width || 1)));
  let price = lo + share * (hi - lo);
  // Within a few pixels of Typical, Cheapest or either end of Most sales, the price sticks to it.
  const o = state.offers.find(x => x.id === line.dataset.drag), p = o && priceOf(o);
  const near = 8 / (box.width || 1) * (hi - lo);
  for (const v of p ? [p.soldAt, p.low, p.from, p.to] : []) if (v != null && Math.abs(price - v) <= near) return fit(v);
  return Math.max(price >= 0.01 ? 0.01 : 0.00001, fit(price));
}

function dragTo(line, clientX) {
  drag = { id: line.dataset.drag, price: priceFrom(line, clientX), held: true };
  if (!dragFrame) dragFrame = requestAnimationFrame(() => { dragFrame = 0; draw(); });
}

document.addEventListener('pointerdown', event => {
  const line = event.target.closest('[data-drag]');
  if (!line || event.button !== 0) return;
  event.preventDefault();
  line.focus({ preventScroll: true });
  dragTo(line, event.clientX);
});

document.addEventListener('pointermove', event => {
  if (!drag || !drag.held) return;
  const line = document.querySelector(`[data-drag="${CSS.escape(drag.id)}"]`);
  if (line) dragTo(line, event.clientX);
});

document.addEventListener('pointerup', () => {
  if (!drag || !drag.held) return;
  drag.held = false;
  draw();
});

function nudge(line, direction) {
  const o = state.offers.find(x => x.id === line.dataset.drag);
  if (!o) return;
  const from = drag && drag.id === o.id ? drag.price : o.livePrice;
  const step = from < 0.01 ? 0.0001 : from < 1 ? 0.01 : 0.1;
  drag = { id: o.id, price: Math.max(step, fit(from + step * direction)), held: false };
  draw();
}

function moveSelection(key) {
  const list = shown();
  const at = list.findIndex(o => o.id === selected);
  const next = list[Math.max(0, Math.min(at + (key === 'ArrowDown' ? 1 : -1), list.length - 1))];
  if (!next) return;
  selected = next.id;
  draw();
  const row = document.querySelector(`[data-id="${CSS.escape(next.id)}"]`);
  if (!row) return;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// To assign by keyboard: up and down move between orders, Space ticks one, 1 to 9 give to the person with that number.
// With the list of everyone open, the arrows move in it and a number gives the order it belongs to.
function financeKey(key) {
  const list = financeOrders();
  const pop = document.querySelector('.give-menu');
  if (pop) {
    const all = [...pop.querySelectorAll('button:not(:disabled)')], on = all.indexOf(document.activeElement);
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const next = key === 'ArrowDown' ? on + 1 : on < 0 ? all.length - 1 : on - 1;
      if (all.length) all[(next + all.length) % all.length].focus();
    } else if (all[Number(key) - 1]) all[Number(key) - 1].click();
    return;
  }
  const at = list.findIndex(o => o.id === financePick.id);
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const next = list[Math.max(0, Math.min(at + (key === 'ArrowDown' ? 1 : -1), list.length - 1))];
    if (!next) return;
    financePick = { kind: 'order', id: next.id };
    draw();
    const row = document.querySelector(`.finance tr[data-key="${CSS.escape(next.id)}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (key === ' ') {
    if (list[at]) CLICKS.markOrder({ dataset: { order: list[at].id } });
    return;
  }
  const p = fixedPeople()[Number(key) - 1];
  if (p) giveOrders(giveTargets(), p.id);
}

document.addEventListener('keydown', event => {
  const node = event.target;
  const typing = node.tagName === 'INPUT' || node.tagName === 'SELECT';
  const field = node.dataset.edit;
  if (event.ctrlKey && ['=', '+', '-', '0'].includes(event.key)) {
    event.preventDefault();
    send('zoom', { step: event.key === '0' ? 0 : event.key === '-' ? -1 : 1 });
  } else if (event.ctrlKey && event.key.toLowerCase() === 'z' && !typing && financeUndo) {
    event.preventDefault();
    CLICKS.financeUndo();
  } else if (tab === 'finance' && financeShown === 'open' && (!typing || node.type === 'checkbox') && !event.ctrlKey && !event.altKey
    && financePick && financePick.kind === 'order' && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (event.key === ' ' && !node.matches('button, input')) || /^[1-9]$/.test(event.key))) {
    event.preventDefault();
    financeKey(event.key);
  } else if (event.ctrlKey && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    if (!document.querySelector('.find input')) {
      tab = 'offers';
      draw();
    }
    const box = document.querySelector('.find input');
    box.focus();
    box.select();
  } else if (field && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();
    editing = null;
    send(field === 'price' ? 'stepPrice' : 'stepStock', { id: rowOf(node), dir: event.key === 'ArrowUp' ? 1 : -1, ...lowEdit(node, field === 'price') });
  } else if (field && event.key === 'Enter') {
    editing = null;
    const [type, data] = editMessage(node, 'enter');
    send(type, data);
  } else if (node.dataset.opp === 'name' && event.key === 'Enter') {
    editing = null;
    CLICKS.oppAdd();
  } else if (node.dataset.drag && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault();
    nudge(node, event.key === 'ArrowRight' ? 1 : -1);
  } else if (node.dataset.drag && event.key === 'Enter' && drag) {
    CLICKS.dragSave();
  } else if (event.key === 'Escape' && menu) {
    const key = menu;
    menu = null;
    draw();
    const button = document.querySelector(`[data-menu="${CSS.escape(key)}"] [data-do=menu]`);
    if (button) button.focus();
  } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && node.closest('[role=tablist],[role=radiogroup]') && node.tagName === 'BUTTON') {
    const all = [...node.parentNode.querySelectorAll('button:not(:disabled)')];
    event.preventDefault();
    all[(all.indexOf(node) + (event.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length].focus();
  } else if (event.key === 'Escape' && drag) {
    drag = null;
    draw();
  } else if (event.key === 'Escape') {
    editing = null;
    // Esc drops an offer's unsent change only on Offers, from its row or its price and stock boxes.
    // Elsewhere it just leaves the box: Esc in a Finance note once threw away a refused price change.
    if (field || (tab === 'offers' && node.tagName === 'TR' && node.dataset.id)) send('cancel', { id: field ? rowOf(node) : selected });
    if (typing || node.tagName === 'TEXTAREA') node.blur();
    else closeSide();
  } else if (event.key === 'Enter' && node.tagName === 'TR' && node.dataset.id) {
    selected = node.dataset.id;
    draw();
    const box = node.querySelector('[data-edit=price]');
    if (box) box.focus();
  } else if ((event.key === 'Enter' || event.key === ' ') && node.matches('tr[data-do], .job[data-do]')) {
    event.preventDefault();
    node.click();
  } else if (tab === 'offers' && !typing && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    moveSelection(event.key);
  }
});

window.managerState = next => {
  state = next;
  if (checkState().busy || checkState().done >= checkAsked) checkAsked = 0;
  draw();
};

setInterval(tick, 1000);
addEventListener('resize', () => draw());
// A drawing error leaves the page stale with no sign, so it goes to the app's log instead.
addEventListener('error', event => send('pageError', { text: `${event.message} at ${event.lineno}:${event.colno}` }));

if (host) {
  host.addEventListener('message', event => window.managerState(event.data));
  draw();
  send('ready');
  // The host starts on its default order each run; the order picked last time comes back from here.
  const offerSort = stored(OFFER_SORT_STORE);
  if (offerSort && typeof offerSort.value === 'string') send('sortBy', offerSort);
} else {
  draw();
  const sample = document.createElement('script');
  sample.src = 'sample.js';
  document.body.append(sample);
}
