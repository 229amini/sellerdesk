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
const SVG = 'http://www.w3.org/2000/svg';
// Currency offers carry no image of their own.
const COIN = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#16181d"/><circle cx="100" cy="100" r="66" fill="#f2b632"/><circle cx="100" cy="100" r="50" fill="none" stroke="#a8740f" stroke-width="7"/><rect x="92" y="68" width="16" height="64" fill="#a8740f"/></svg>');

let state = { theme: 'dark', sort: 'attention', offers: [], orders: [], notices: [], sales: { days: 30, ready: false }, best: [], back: [], order: null };
let tab = 'home';
let view = 'live';
let filter = '';
let selected = null;
let pickedOrder = null;
let ordersShown = 'open';
let orderFilter = '';
let marketShown = 'missing';
let bulk = null;      // { game, percent, promise, ask } while the bulk panel is open
let asking = null;    // the order action waiting for its second click: 'deliver' or 'extend'
let settingPrice = null; // the offer whose Home "Set" waits for its second click
let extendTime = 'Minute15';
let extendReason = 'WaitingForBuyer';
let editing = null;   // the field being typed in, which a redraw must leave alone
let updateNotes = false;   // the update's list of changes, opened from the strip
let drag = null;      // { id, price, held }: a price picked on the sales line, not sent until Save price
let fresh = null;     // a field just focused by the pointer, whose selection the click would clear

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

const icon = path => s('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, s('path', { d: path }));
const bell = () => icon('M12 2a7 7 0 0 0-7 7v5l-2 3h18l-2-3V9a7 7 0 0 0-7-7zm0 20a3 3 0 0 0 3-3H9a3 3 0 0 0 3 3z');
const logo = () => s('svg', { viewBox: '0 0 256 256', class: 'logo', 'aria-hidden': 'true' },
  s('path', { d: 'M150 80H102a25 25 0 0 0 0 50h52a25 25 0 0 1 0 50H76', class: 'glyph' }),
  s('circle', { cx: 200, cy: 66, r: 22, class: 'ping' }));
const plus = () => icon('M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z');
const minus = () => icon('M5 11h14v2H5z');
const moon = () => icon('M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z');
const sun = () => icon('M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM11 1h2v3h-2zM11 20h2v3h-2zM1 11h3v2H1zM20 11h3v2h-3zM4.2 2.8l2.1 2.1-1.4 1.4-2.1-2.1zM19.1 17.7l2.1 2.1-1.4 1.4-2.1-2.1zM2.8 19.8l2.1-2.1 1.4 1.4-2.1 2.1zM17.7 4.9l2.1-2.1 1.4 1.4-2.1 2.1z');
const okMark = () => icon('M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6L20.5 8 19 6.6z');
const warn = () => icon('M12 3 1.8 20.5h20.4zm-1 6h2v6h-2zm0 7.5h2v2h-2z');
const cross = () => icon('M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6 10.6 12 5 6.4z');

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

// A place that changes turns over like a departures board, the one flourish in the dashboard.
function flip(node) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  node.animate([{ transform: 'rotateX(-88deg)' }, { transform: 'rotateX(0)' }],
    { duration: 420, easing: 'cubic-bezier(.16,1,.3,1)' });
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
function sortHead(table, cols, col, label, attrs) {
  const s = tableSorts[table], on = !!s && s.col === col;
  return h('th', Object.assign({ scope: 'col', 'aria-sort': headSort(on, on && s.desc) }, attrs),
    h('button', { type: 'button', class: 'sort-head' + (on ? ' on' : ''), 'data-do': 'tableSort', 'data-table': table, 'data-col': col, 'data-text': cols[col][1] ? '1' : null },
      label, on ? triangle(!s.desc) : null));
}
// Offers' columns the host can't order by: the page sorts these on top of the host's default order.
const OFFER_PAGE_SORTS = {
  lowest: o => o.lowest,
  soldat: o => { const p = priceOf(o); return p && p.soldAt ? p.soldAt : null; },
  mine: o => { const m = mineOf(o); return m && m.orders ? m.last : null; },
};
function offerHead(col, label, tip) {
  const on = state.sort === col;
  return h('th', { scope: 'col', title: tip || null, 'aria-sort': headSort(on, state.descending) },
    h('button', { type: 'button', class: 'sort-head' + (on ? ' on' : ''), 'data-do': 'offerSort', 'data-col': col }, label, on ? triangle(!state.descending) : null));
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

// A problem can be a long sentence, so it goes in the strip under the tabs, never in the top bar it would squeeze.
function checked() {
  if (lastRunAt()) return null;   // the strip below says how old this tab is
  if (!state.checked) return h('span', { class: 'status' }, 'First check is running');
  return h('span', { class: 'status', 'data-ago': '1' }, agoText());
}

// Until a section's first read lands, the host shows what the last run held and says how old it is (state.stale).
// Those numbers are for reading: everything that sends a change from them stays off until the fresh ones are in.
const stale = part => !!(state.stale && state.stale[part]);
const TAB_PARTS = {
  home: ['offers', 'market', 'pricing', 'orders', 'sales', 'insights'], offers: ['offers', 'market', 'pricing', 'orders'], orders: ['orders', 'handover'],
  requests: ['requests'], rivals: ['rivals'], sales: ['sales'], customers: ['orders'], finance: ['finance', 'orders'],
  insights: ['insights', 'pricing', 'orders'], stock: ['stock', 'offers'],
};
const act = names => names.split(' ').map(n => `[data-do="${n}"]`).join(',');
const LEDGER_FIELDS = '[data-cost],[data-offer-each],[data-each-order],[data-buyer-note],[data-fee-field],[data-fin="units"],[data-fin="giveOther"]';
const HOLD = {
  offers: act('step toggle reopen retry retryAll match confirm undo cancelPrice discard useSuggested setAsk dragSave bulk bulkPriceYes bulkDeliveryYes stockDraft stockCreate lowOpen') + ',[data-edit],[data-bundle]',
  pricing: act('match useSuggested setAsk'),
  orders: act('quickAssign giveAll giveHalf giveRest shareStep saveShares clearShares settle addPayment saveFees personImage exportPerson exportAll') + ',[data-offer-each],[data-fin="units"],[data-fin="giveOther"]',
  finance: act('quickAssign giveAll giveHalf giveRest shareStep saveShares clearShares settle addPayment saveFees personImage exportPerson exportAll deletePayment addPerson newPerson editPerson savePerson archivePerson addFee removeFee') + ',' + LEDGER_FIELDS,
  handover: act('handoverDone'),
  requests: act('reqSend reqEdit reqAdjust reqHide reqSkip reqWithdraw reqBlock reqUnblock reqMode reqLive reqSetup reqSave reqAi reqTry reqTrySample'),
  rivals: act('oppAdd oppPrice oppRemove oppRemoveAsk oppRestore oppStar oppDraft oppCreate') + ',[data-opp="name"]',
  autoprice: act('autoToggle') + ',[data-auto]',
  stock: act('stockUnlink stockDraft stockCreate') + ',[data-stock-link]',
  team: act('teamToggle') + ',[data-team-member]',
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

// ---------- the frame ----------

function topBar() {
  const open = openOrders().length;
  const unassigned = state.finance && state.finance.ready ? finOpenOrders().length : null;
  const tabs = [['home', 'Home', null], ['offers', 'Offers', state.offers.filter(isLive).length], ['orders', 'Orders', open], ['requests', 'Requests', reqCount()], ['rivals', ['Opportunities', 'Ideas'], oppCount()], ['sales', 'Sales', null], ['customers', 'Customers', null], ['finance', 'Finance', unassigned], ['insights', 'Insights', null]].concat(stockOn() ? [['stock', 'Stock', stockOverCount()]] : []);
  // A long label carries a short one for narrow windows, so the last tabs stay in sight.
  const named = label => Array.isArray(label) ? [h('span', { class: 'long' }, label[0]), h('span', { class: 'short' }, label[1])] : label;
  return h('header', { class: 'top' },
    h('b', { class: 'name', title: state.version ? 'SellerDesk ' + state.version : 'SellerDesk' }, h('span', { class: 'mark' }, logo()), h('span', { class: 'label' }, 'SellerDesk')),
    h('nav', { role: 'tablist', 'aria-label': 'Sections' },
      tabs.map(([key, label, count]) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(tab === key), 'data-do': 'tab', 'data-value': key,
        'aria-label': Array.isArray(label) ? label[0] : null,
      }, named(label), count ? h('span', { class: key === 'orders' ? 'count hot' : 'count' }, count) : null))),
    h('div', { class: 'end' }, checked(),
      state.alarms ? h('button', {
        type: 'button', class: state.ring ? 'tool' : 'tool off', 'data-do': 'ring', 'aria-pressed': String(!!state.ring),
        title: state.ring ? 'New orders ring on this PC. Click to stay silent, for example when another app already rings for them.' : 'This PC stays silent for new orders. Click to ring again.',
      }, state.ring ? 'Alarm on' : 'Alarm off') : null,
      h('button', { type: 'button', class: 'tool', 'data-do': 'refresh' }, 'Check now'),
      h('button', { type: 'button', class: 'tool round', 'data-do': 'flipTheme', title: state.theme === 'light' ? 'Dark mode' : 'Light mode', 'aria-label': state.theme === 'light' ? 'Dark mode' : 'Light mode' }, state.theme === 'light' ? moon() : sun()),
      h('button', { type: 'button', class: 'tool', 'data-do': 'settings' }, 'Settings')));
}

// Only what needs a decision reaches this strip, and it disappears when nothing does.
function attention() {
  const items = [];
  const push = (key, text, attrs, hot) => items.push(h('button', Object.assign({ type: 'button', 'data-key': key, class: hot ? 'flag hot' : 'flag' }, attrs), text));
  const out = state.outbox;
  if (out) items.push(h('span', { class: 'flag' + (out.until ? ' hot' : ''), 'data-key': 'outbox' }, out.until
    ? `Eldorado asked for fewer requests. ${plural(out.count, 'change')} wait${out.count === 1 ? 's' : ''} and go at ${out.until}`
    : `Sending ${plural(out.count, 'change')}, one at a time`));
  if (state.unsaved) push('unsaved', state.unsaved === 1 ? '1 change is not on Eldorado. Send again' : `${state.unsaved} changes are not on Eldorado. Send all again`, { 'data-do': 'retryAll' }, true);
  if (state.offline) items.push(h('span', { class: 'flag hot', 'data-key': 'offline' }, "You're offline on Eldorado, so buyers can't see your offers"));
  const open = openOrders();
  const disputed = open.filter(o => o.state === 'Disputed').length;
  const paid = open.length - disputed;
  if (paid) push('paid', paid === 1 ? '1 order to deliver' : `${paid} orders to deliver`, { 'data-do': 'tab', 'data-value': 'orders' }, true);
  if (disputed) push('disputed', disputed === 1 ? '1 dispute' : `${disputed} disputes`, { 'data-do': 'tab', 'data-value': 'orders' }, true);
  const waiting = handoverOrders().filter(o => handoverLate(o.handover)).length;
  if (waiting) push('handover', waiting === 1 ? '1 order to hand over' : `${waiting} orders to hand over`, { 'data-do': 'handoverView' }, true);
  const slipped = state.offers.filter(o => o.move < 0).length;
  if (slipped) push('slipped', slipped === 1 ? '1 offer slipped' : `${slipped} offers slipped`, { 'data-do': 'view', 'data-value': 'slipped' });
  const empty = state.offers.filter(o => isLive(o) && Number(o.stockDraft) === 0).length;
  if (empty) push('empty', empty === 1 ? '1 out of stock' : `${empty} out of stock`, { 'data-do': 'view', 'data-value': 'empty' });
  for (const notice of state.notices.slice(0, 3)) {
    items.push(h('span', { class: 'flag notice', 'data-key': 'n' + notice.id },
      h('button', { type: 'button', 'data-do': 'notice', 'data-url': notice.link || '' }, h('b', {}, notice.title), notice.text ? ' ' + notice.text : ''),
      h('button', { type: 'button', class: 'x', 'data-do': 'dismiss', 'data-value': notice.id, 'aria-label': 'Dismiss' }, cross())));
  }
  const old = lastRunAt();
  if (old) items.unshift(h('span', { class: 'flag old', 'data-key': 'old', title: 'Buttons that change something switch on when the fresh numbers are in.' }, h('b', {}, `As of ${whenText(old)}.`), ' Reading fresh numbers.'));
  if (state.problem) items.unshift(h('span', { class: 'flag problem', 'data-key': 'problem' }, state.problem));
  if (state.closeNote) items.unshift(h('span', { class: 'flag problem', 'data-key': 'close' }, state.closeNote));
  const update = updateFlag();
  if (update) items.unshift(update);
  if (!items.length && state.checked && !state.stale) items.push(h('span', { class: 'flag calm', 'data-key': 'calm' }, "You're all caught up. Nothing needs you right now."));
  if (!items.length) return null;
  const u = state.update;
  const notes = u && updateNotes && u.notes && u.notes.length && u.percent == null && !u.starting
    ? h('ul', { class: 'update-notes', 'data-key': 'update-notes', 'aria-label': `What's new in ${u.version}` }, u.notes.map((n, i) => h('li', { 'data-key': 'un' + i }, n))) : null;
  return [h('div', { class: 'attention', role: 'status' }, items), notes];
}

// A newer SellerDesk on GitHub. One click downloads it, checks it against GitHub's checksum and installs it.
function updateFlag() {
  const u = state.update;
  if (!u) return null;
  if (u.starting) return h('span', { class: 'flag update', 'data-key': 'update' }, h('b', {}, `Installing ${u.version}.`), ' SellerDesk opens again in a moment.');
  if (u.percent != null) return h('span', { class: 'flag update', 'data-key': 'update' }, h('b', {}, `Downloading ${u.version}`), ` ${u.percent}%`);
  return h('span', { class: 'flag update', 'data-key': 'update' },
    h('b', {}, `SellerDesk ${u.version} is out.`),
    u.problem ? h('span', { class: 'why' }, ' ' + u.problem) : null,
    u.notes && u.notes.length ? h('button', { type: 'button', class: 'link', 'data-do': 'updateNotes', 'aria-expanded': String(updateNotes) }, updateNotes ? 'Hide changes' : "What's new") : null,
    h('button', { type: 'button', class: 'solid small', 'data-do': 'update' }, u.problem ? 'Try again' : 'Update now'),
    h('button', { type: 'button', class: 'x', 'data-do': 'updateLater', 'aria-label': 'Later', title: 'Later. It asks again next time SellerDesk starts.' }, cross()));
}

function band(order) {
  if (!order) return null;
  return [
    h('section', { class: 'band', 'aria-label': 'Open order' },
      h('span', { class: 'pic' }, bell()),
      h('div', { class: 'what' }, h('small', {}, ['New order', order.price, order.more].filter(Boolean).join(', ')), h('b', {}, order.title)),
      h('span', { class: 'time', 'data-clock': '1' }, clock(order)),
      order.link ? h('button', { type: 'button', class: 'line', 'data-do': 'openOrder' }, 'Open order') : null,
      h('button', { type: 'button', class: 'solid', 'data-do': 'ack' }, 'Got it')),
    fuse(order),
  ];
}

function fuse(order) {
  return s('svg', { class: 'fuse', viewBox: '0 0 1000 1', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    s('rect', { width: 1000, height: 1, class: 'spent' }),
    s('rect', { width: Math.round(fuseShare(order) * 1000), height: 1, class: 'left', 'data-fuse': '1' }));
}

// ---------- offers ----------

function offersBar() {
  const counts = { live: state.offers.filter(isLive).length, paused: state.offers.filter(o => o.stateText === 'Paused').length, closed: state.offers.filter(isClosed).length };
  const views = VIEWS.filter(([key]) => key === 'live' || counts[key]).map(([key, label]) => [key, `${label} ${counts[key]}`]);
  if (view === 'slipped') views.push(['slipped', 'Slipped']);
  if (view === 'empty') views.push(['empty', 'Out of stock']);
  return h('div', { class: 'bar' },
    segment('Show offers', views, view, 'view'),
    h('input', { class: 'filter', id: 'filter', 'data-filter': '1', value: filter, placeholder: 'Find an offer', title: 'Ctrl+F', 'aria-label': 'Find an offer', autocomplete: 'off', spellcheck: 'false' }),
    h('div', { class: 'end' },
      h('label', { class: 'sortby' }, 'Order by ', choice({ 'data-sort-pick': '1' }, SORTS, state.sort)),
      state.sort === 'attention' ? null : h('button', { type: 'button', class: 'tool', 'data-do': 'sortFlip' }, state.descending ? 'High to low' : 'Low to high'),
      h('button', { type: 'button', class: 'tool', 'data-do': 'bulk', 'aria-pressed': String(!!bulk) }, 'Change many')));
}

function offerTable(list, pick) {
  if (!list.length) {
    const text = state.offers.length ? 'Nothing here.' : state.checked ? 'This account has no offers yet.' : 'Reading your offers. This takes a minute.';
    return h('p', { class: 'empty' }, text);
  }
  return h('div', { class: 'scroll' }, h('table', { class: 'offers' },
    h('colgroup', {}, ['offer', 'place', 'rank', 'low', 'soldat', 'mine', 'price', 'stock', 'sold'].map(c => h('col', { class: 'c-' + c }))),
    h('thead', {}, h('tr', {}, [['name', 'Offer'], ['site', 'Place'], ['price', 'Price rank'], ['lowest', 'Lowest'], ['soldat', 'Others sold at', 'The typical price other sellers sold this item for this week. Green: your price is in the usual range. Red: it is outside it.'],
      ['mine', 'You sold at', 'Your own last sale in 30 days, and the highest price that still sold. Red: your price is above every price you have sold at.'], ['cost', 'Your price'], ['stock', 'Stock'], ['sold', 'Sold 30 d', 'Units sold in 30 days. Point at a number to see how many orders.']]
      .map(([col, t, tip]) => offerHead(col, t, tip)))),
    h('tbody', {}, list.flatMap(o => [h('tr', {
      'data-key': o.id, 'data-do': 'pick', 'data-id': o.id, tabindex: 0,
      class: [pick && o.id === pick.id ? 'on' : '', o.unsaved ? 'unsaved' : ''].join(' ').trim() || null,
      'aria-selected': String(!!pick && o.id === pick.id),
    },
      h('td', {}, h('div', { class: 'it' }, picture(o, 'thumb'), h('b', {}, o.title))),
      h('td', { class: 'place' }, gate(o), ' ', move(o), o.site !== null ? h('small', {}, siteNote(o)) : null),
      h('td', {}, o.listed ? o.rank : ''),
      h('td', {}, o.lowest === null ? '' : o.lowest === o.livePrice ? h('span', { class: 'you' }, 'You') : o.lowestText),
      h('td', {}, soldAtCell(o)),
      h('td', {}, mineCell(o)),
      h('td', {}, quick(o, 'price', 'Price', o.priceDraft, o.pendingPrice),
        o.checking ? h('small', { class: 'checking' }, 'Checking it stuck')
          : overBest(o, Number(o.priceDraft)) ? h('small', { class: 'over', title: `You have no sale above ${fit(mineOf(o).top)} in 30 days` }, `Above your ${fit(mineOf(o).top)}`) : null),
      h('td', {}, quick(o, 'stock', 'Stock', o.stockDraft, o.pendingStock)),
      h('td', { class: o.soldUnits ? null : 'quiet', title: o.sold ? plural(o.sold, 'order') : null }, (o.soldUnits || 0).toLocaleString('en-US'))),
      o.unsaved ? unsavedLine(o) : null].filter(Boolean)))));
}

const priceOf = o => (state.pricing || {})[o.id] || null;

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
const payOf = l => !l ? 0 : l.pay !== undefined ? l.pay : l.net;
// What lists show: the order's own amount, or units times the price per unit you set for it. Fees come off only
// in the person's balance and Settle by dates.
const baseOf = l => !l ? 0 : l.base !== undefined && feesOn() ? l.base : l.total;
const soldBy = id => Object.values((ledger() || { orders: {} }).orders).reduce((a, o) => a + baseOf(o) * o.shares.filter(s => s.person === id).reduce((x, s) => x + s.units, 0) / Math.max(1, o.quantity), 0);
const isEstimate = l => !!l && !feesOn() && !l.frozen && !l.netExact;
const feePct = rate => fmtPercent(rate * 100) + '%';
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
function priced(o) {
  const l = ledgerOrder(o.id);
  if (l && l.pay !== undefined) return { base: l.base, cuts: l.cuts || [], pay: l.pay, frozen: !!l.frozen, estimate: isEstimate(l) };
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
  if (!p.soldAt) return h('span', { class: 'quiet', title: 'No sales seen for this item this week' }, 'No sales');
  return h('span', { class: 'sold-at ' + (p.verdict || ''), title: p.advice || '' }, fit(p.soldAt), h('small', {}, `${plural(p.sales, 'sale')} this week`));
}

// Your own sales by price, from your orders. The highest price that sold is the line to price under.
const mineOf = o => (state.yourSales || {})[o.id] || null;
const bestOf = o => { const m = mineOf(o); return m && m.top != null ? m.top : null; };
const overBest = (o, price) => { const b = bestOf(o); return b !== null && Number.isFinite(price) && price > b + 1e-9; };

function mineCell(o) {
  const m = mineOf(o);
  if (!m || !m.orders) return h('span', { class: 'quiet', title: 'No sales of this offer in 30 days' }, state.yourSales ? 'No sales' : '');
  const more = m.top !== m.last ? `up to ${fit(m.top)}, ` : '';
  return h('span', { class: 'mine' + (overBest(o, o.livePrice) ? ' over' : ''), title: `Last sale ${fit(m.last)} on ${m.lastDay}. Highest price that sold: ${fit(m.top)}.` },
    fit(m.last), h('small', {}, `${more}${plural(m.orders, 'sale')}`));
}

// Each price this offer sold at or sat at, so a raise that sold nothing shows as plainly as one that did.
function ladder(o) {
  const m = mineOf(o);
  if (!m || !m.rungs.length) return null;
  const now = fit(o.livePrice);
  const quiet = m.top === null ? 0 : m.rungs.filter(r => r.price > m.top).reduce((sum, r) => sum + r.days, 0);
  return h('section', { class: 'ladder' },
    h('h3', {}, 'Your sales by price, 30 days'),
    h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Price'), h('th', { scope: 'col' }, 'Sales'), h('th', { scope: 'col', title: 'Days that ended with your offer at this price. Counted only while SellerDesk is open.' }, 'Days listed'))),
      h('tbody', {}, m.rungs.map(r => h('tr', { 'data-key': 'r' + r.price, class: [r.price === m.top ? 'best' : '', !r.orders ? 'unsold' : ''].join(' ').trim() || null },
        h('td', {}, fit(r.price), r.price === now ? h('small', {}, 'now') : null, r.price === m.top ? h('small', { class: 'tag' }, 'highest sold') : null),
        h('td', {}, r.orders ? (r.units !== r.orders ? `${r.orders} (${r.units} units)` : String(r.orders)) : 'none'),
        h('td', {}, r.days ? plural(r.days, 'day') : ''))))),
    h('p', { class: 'hint' }, m.top === null
      ? 'No sales in 30 days at any of these prices.'
      : `Nothing sold above ${fit(m.top)}${quiet ? `, in ${plural(quiet, 'day')} listed higher` : ''}. Pricing above it hasn't worked yet.`));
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

// Under the place: the range sales happen in, with your price marked on it. Dragging the line picks a new price.
function priceBand(o) {
  const p = priceOf(o);
  if (!p || !p.soldAt) return null;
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
    h('h3', {}, `What other sellers sold it for this week, ${plural(p.sales, 'sale')}`),
    h('p', { class: 'band-size' }, 'Prices for ',
      h('input', { class: 'size', 'data-bundle': o.id, 'data-key': 'size:' + o.id, value: String(p.size || 1), inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Items in one unit of your offer', title: 'How many items one unit of your offer holds. Other sellers\' prices are worked out per item and shown for this many.' }),
      (p.size || 1) === 1 ? ' item' : ' items',
      h('small', {}, p.sizeYours ? 'set by you' : 'from your title')),
    h('div', {
      class: 'band-line' + (canDrag(o) ? ' can-drag' : '') + (picked && picked.held ? ' held' : ''),
      'data-drag': canDrag(o) ? o.id : null, 'data-lo': lo, 'data-hi': hi,
      role: canDrag(o) ? 'slider' : 'img', tabindex: canDrag(o) ? 0 : null,
      'aria-label': canDrag(o) ? 'Your price. Drag, or use the left and right arrow keys' : `Most sales between ${fit(p.from)} and ${fit(p.to)}, you at ${fit(o.livePrice)}`,
      'aria-valuemin': canDrag(o) ? fit(lo) : null, 'aria-valuemax': canDrag(o) ? fit(hi) : null, 'aria-valuenow': canDrag(o) ? fit(you) : null,
    },
      h('i', { class: 'range', 'data-left': at(p.from), 'data-width': Math.max(2, at(p.to) - at(p.from)) }),
      low === null ? null : h('i', { class: 'mark low', 'data-left': mark(low), title: 'Cheapest listed ' + fit(low) }),
      h('i', { class: 'mark mid', 'data-left': mark(p.soldAt), title: 'Typical sale ' + fit(p.soldAt) }),
      best === null ? null : h('i', { class: 'mark best', 'data-left': mark(best), title: 'Your highest sale ' + fit(best) }),
      picked ? h('i', { class: 'mark was', 'data-left': mark(o.livePrice), title: 'Your live price ' + fit(o.livePrice) }) : null,
      h('i', { class: 'mark you', 'data-left': mark(you), title: 'You ' + fit(you) })),
    h('div', { class: 'band-key' },
      low === null ? null : h('span', {}, h('i', { class: 'low' }), 'Cheapest'), h('span', {}, h('i', { class: 'range' }), 'Most sales'),
      h('span', {}, h('i', { class: 'mid' }), 'Typical'), best === null ? null : h('span', {}, h('i', { class: 'best' }), 'Your highest sale'),
      h('span', {}, h('i', { class: 'you' }), canDrag(o) && !picked ? 'You, drag to change' : 'You')),
    picked ? h('div', { class: 'band-pick', role: 'status' },
      h('span', { class: 'quiet' }, 'New price'), h('b', {}, fit(you)),
      h('span', {}, `#${rank.place} of ${rank.of} listed`),
      h('span', { class: 'quiet' }, versus === 0 ? 'at the typical sale' : `${Math.abs(versus)}% ${versus > 0 ? 'above' : 'below'} the typical sale`),
      keepAt(o, you) === null ? null : h('span', { class: belowCost(o, you) ? 'loss' : 'gain' }, belowCost(o, you) ? `lose ${fit(-keepAt(o, you))}` : `keep ${fit(keepAt(o, you))}`),
      overBest(o, you) ? h('span', { class: 'loss' }, `above your highest sale, ${fit(best)}`) : null,
      h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'solid', 'data-do': 'dragSave', disabled: Math.abs(you - o.livePrice) < 0.00001 }, 'Save price'),
        h('button', { type: 'button', class: 'line', 'data-do': 'dragCancel' }, 'Cancel'))) : null,
    h('dl', { class: 'band-facts' },
      h('dt', {}, 'Cheapest listed now'), h('dd', {}, low === null ? 'Next check' : fit(low)),
      h('dt', {}, 'Most sales between'), h('dd', {}, `${fit(p.from)} to ${fit(p.to)}`),
      h('dt', {}, 'Typical sale price'), h('dd', {}, fit(p.soldAt)),
      h('dt', {}, 'Average sale price'), h('dd', {}, fit(p.average)),
      best === null ? null : [h('dt', {}, 'Your highest sale, 30 days'), h('dd', {}, fit(best))],
      h('dt', {}, 'Sold the most'), h('dd', {}, p.topLink ? h('button', { type: 'button', class: 'seller', 'data-do': 'openTop', 'data-url': p.topLink }, `${p.topSeller} at ${fit(p.topPrice)}, ${plural(p.topSales, 'sale')}`) : p.topSeller)),
    h('p', { class: 'insight ' + (p.verdict || '') }, p.advice),
    p.suggest && Math.abs(p.suggest - o.livePrice) > 0.00001 && o.listed
      ? belowCost(o, p.suggest)
        ? h('p', { class: 'keep loss' }, `${fit(p.suggest)} would be below your cost, so it isn't suggested.`)
        : [overBest(o, p.suggest) ? h('p', { class: 'keep loss' }, `${fit(p.suggest)} is above your highest sale, ${fit(best)}. Nothing of yours has sold that high yet.`) : null,
           h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'useSuggested', 'data-value': String(p.suggest) }, `Set price to ${fit(p.suggest)}`))]
      : null,
    null);
}

// A span wider than the visible columns makes the table invent empty ones, which squeeze the offer names.
// These breakpoints mirror the ones in style.css that hide Price rank, Lowest, You sold at and Sold.
const shownColumns = () => 9 - (innerWidth <= 1440 ? 1 : 0) - (innerWidth <= 1240 ? 1 : 0) - (innerWidth <= 1100 ? 2 : 0);

// A refused edit gets its own line under the offer, so it can't be missed the way a side note was.
function unsavedLine(o) {
  return h('tr', { class: 'unsaved-why', 'data-key': o.id + '-why', 'data-id': o.id },
    h('td', { colspan: shownColumns() },
      h('div', { class: 'why', role: 'alert' },
        h('b', {}, 'Not on Eldorado'), h('span', {}, o.unsaved),
        h('button', { type: 'button', class: 'solid', 'data-do': 'retry' }, isClosed(o) ? 'Reopen again' : 'Send again'),
        h('button', { type: 'button', class: 'line', 'data-do': 'discard' }, 'Discard my change'))));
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
  return h('div', { class: 'acts' },
    h('button', { type: 'button', class: 'solid', 'data-do': 'match', disabled: o.lowest === null || o.lowest === o.livePrice }, 'Match lowest price'),
    o.showUndo ? h('button', { type: 'button', class: 'line', 'data-do': 'undo' }, 'Undo price') : null,
    o.canToggle ? h('button', { type: 'button', class: 'line', 'data-do': 'toggle' }, o.toggleText) : null);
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
    h('td', { class: 'who' }, h('span', { title: r.seller }, r.you ? 'You' : r.seller),
      h('small', {}, [r.score, r.ratings.toLocaleString('en-US') + (r.ratings === 1 ? ' review' : ' reviews')].filter(Boolean).join(' · ')),
      followed ? h('small', { class: 'follows' }, 'Auto price follows') : null),
    h('td', { class: few ? 'num few' : 'num', title: few ? `Under your real stock bar of ${auto.bar}, so Auto price skips this seller` : r.stock.toLocaleString('en-US') + ' in stock' }, shortCount(r.stock)),
    h('td', { class: 'num' }, r.delivers || '-'),
    h('td', { class: 'num price' }, o.currency === 'USD' || !r.you ? '$' + (r.price >= 0.01 ? r.price.toFixed(2) : fit(r.price)) : o.priceDraft));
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
  return h('section', { class: 'rivals' },
    h('h3', {}, list && list.total ? `All offers (${list.total.toLocaleString('en-US')})` : 'All offers'),
    h('div', { class: 'seg small', role: 'radiogroup', 'aria-label': 'Order of the sellers' },
      [['site', 'Recommended'], ['price', 'Cheapest first']].map(([key, label]) => h('button', {
        type: 'button', role: 'radio', 'data-do': 'sellersOrder', 'data-value': key, 'aria-checked': String(sellersOrder === key),
      }, label))),
    rows.length ? h('table', { 'aria-busy': list.busy ? 'true' : null },
      h('thead', {}, h('tr', {}, [['#'], ['Seller'], ['Stock', 'num'], ['Delivers', 'num'], ['Price', 'num']].map(([t, c]) => h('th', { scope: 'col', class: c }, t)))),
      h('tbody', {}, top.map(r => sellerRow(o, r, auto)))) : null,
    !rows.length && !(list && list.note) ? h('p', { class: 'hint', role: 'status' }, list && !list.busy && list.at ? 'No other sellers right now.' : 'Reading the sellers from Eldorado.') : null,
    list && list.note ? h('p', { class: 'note', role: 'status' }, list.note) : null,
    rows.length ? h('div', { class: 'sellers-foot' },
      more ? h('button', { type: 'button', class: 'line', 'data-do': 'sellersMore', 'data-id': o.id, disabled: list.busy }, list.busy ? 'Reading' : `Show ${SELLERS_STEP} more`) : null,
      h('small', {}, `Read ${ago(list.at)} ago`)) : null);
}

function where(o) {
  if (isClosed(o)) return h('p', { class: 'insight' }, 'Eldorado closed this offer, usually because its stock ran out. Set the price and stock on its row, then Reopen offer.');
  if (o.site === null) return h('p', { class: 'insight' }, o.insight || `This offer is ${o.stateText.toLowerCase()}, so buyers can't see it.`);
  const away = o.site - pageOf(o);
  return h('div', { class: 'where' },
    h('b', { 'data-flip': placeText(o) }, '#' + o.site),
    h('span', {}, siteNote(o), h('small', {}, away > 0 ? `${away} places from page 1` : 'Buyers see this first')),
    move(o));
}

function gapRow(label, you, top, behind) {
  if (!you || !top) return null;
  return h('tr', { class: behind ? 'behind' : 'ahead' },
    h('td', {}, behind ? warn() : okMark(), label), h('td', {}, you), h('td', {}, top));
}

function gaps(o) {
  const g = o.gaps;
  if (!g) return null;
  const biggest = g.deliveryBehind ? 'delivery time' : g.ratingsBehind ? 'ratings' : g.priceBehind ? 'price' : '';
  return [
    h('table', { class: 'gaps' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, ''), h('th', { scope: 'col' }, 'You'), h('th', { scope: 'col' }, 'Top 5'))),
      h('tbody', {},
        gapRow('Price', o.priceDraft, g.priceTop, g.priceBehind),
        gapRow('Delivery', g.deliveryYou, g.deliveryTop, g.deliveryBehind),
        gapRow('Ratings', g.ratingsYou, g.ratingsTop, g.ratingsBehind))),
    h('p', { class: biggest ? 'take' : 'take good' }, biggest ? `Your biggest gap is ${biggest}` : 'You keep up with the top sellers'),
  ];
}

function cheaperLine(o) {
  if (o.lowest === null || !o.listed) return null;
  if (!o.cheaperCount) return h('p', { class: 'hint' }, 'Nobody is cheaper than you.');
  return h('p', { class: 'hint' }, `${o.cheaperCount === 1 ? '1 seller is' : o.cheaperCount + ' sellers are'} cheaper, lowest ${o.lowestText}.`);
}

function panel(o) {
  const about = [o.game, promise(o.delivery) && 'promises ' + promise(o.delivery)].filter(Boolean).join(', ');
  return h('aside', { 'aria-label': 'Selected offer' },
    h('div', { class: 'head' },
      picture(o, 'thumb'),
      h('div', {}, h('h2', {}, o.title), about ? h('small', {}, about) : null)),
    where(o),
    rivals(o),
    gaps(o),
    cheaperLine(o),
    profitBox(o),
    autoBox(o),
    teamBox(o),
    priceBand(o),
    ladder(o),
    h('p', { class: 'note', role: 'status' }, o.note),
    actions(o));
}

// What one sale leaves you after Eldorado's fee and your own cost.
function profitBox(o) {
  if (!ledger()) return null;
  const cost = costOf(o), keep = keepAt(o, o.livePrice), fee = Math.round(feeOf(o) * 100);
  return h('section', { class: 'profit' },
    h('label', {}, h('span', {}, 'What one unit costs you'),
      h('input', { class: 'cost', 'data-cost': o.id, 'data-key': 'cost:' + o.id, 'data-title': o.title, value: cost === null ? '' : String(cost), placeholder: 'Not set',
        inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', title: 'What you pay for one unit of this offer. Press Enter to save, clear it to remove.' })),
    cost === null
      ? h('p', { class: 'hint' }, `Add it to see what you keep after the ${fee}% fee.`)
      : h('p', { class: 'keep' + (keep < 0 ? ' loss' : '') }, keep < 0 ? `You lose ${fit(-keep)} a sale` : `You keep ${fit(keep)} a sale`,
          h('small', {}, `at ${fit(o.livePrice)}, after the ${fee}% fee`)),
    offerEachBox(o));
}

// Auto price: the server keeps this offer one cent under the cheapest seller with real stock.
const autoData = () => (state.autoprice && state.autoprice.data) || null;
const autoAgo = stamp => ago(Date.parse(stamp));
const autoUsd = p => p >= 0.01 ? p.toFixed(2) : String(fit(p));
const AUTO_LIMITS = { floor: 'held at your lowest price', cost: 'held at your cost', minimum: "held at Eldorado's $0.05 smallest order" };

function autoBox(o) {
  const data = autoData();
  if (!data || o.currency !== 'USD' || o.category === 'Currency') return null;
  const rule = (data.rules || {})[o.id] || {}, result = (data.results || {})[o.id], on = !!rule.on;
  const busy = state.autoprice.busy;
  const field = (name, label, value, placeholder, title) => h('label', {}, h('span', {}, label),
    h('input', { class: 'cost', 'data-auto': name, 'data-auto-offer': o.id, 'data-title': o.title, 'data-key': 'auto' + name + ':' + o.id,
      value: value == null ? '' : String(value), placeholder, inputmode: name === 'name' ? 'text' : 'decimal', autocomplete: 'off', spellcheck: 'false', title }));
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
    h('label', {}, h('span', {}, 'Auto price'),
      h('button', { type: 'button', class: on ? 'solid' : 'line', 'data-do': 'autoToggle', 'data-id': o.id, 'data-title': o.title, 'data-on': on ? '0' : '1',
        'aria-pressed': on ? 'true' : 'false', disabled: busy }, on ? 'On' : 'Off')),
    on ? null : h('p', { class: 'hint' }, `Every ${data.minutes || 30} minutes your server prices this one cent under the cheapest seller with real stock, up or down, never under your lowest price.`),
    on ? field('floor', 'Lowest price', rule.floor, 'Not set', 'Auto price never goes under this. Press Enter to save, clear it to remove.') : null,
    on ? field('big', 'Real stock from', rule.big, result && result.bar ? String(result.bar) : 'Auto',
      'Sellers with less stock than this are ignored: they sell out fast. Blank = 100.') : null,
    on && !String(o.kind || '').includes(', ') ? field('name', 'Item name in titles', rule.name, (result && result.name) || 'From your title',
      'This kind holds many items, so rival offers are matched by this name in their title.') : null,
    status,
    last ? h('p', { class: 'hint' }, `Last move ${autoUsd(last.from)} to ${autoUsd(last.to)}, ${autoAgo(last.at)} ago.`) : null,
    note);
}

// Team orders: a ticked offer's orders also ring the team on your alert server. The first member to take one gets
// it in Finance. Nothing shows until that server has teams.
const teamData = () => (state.team && state.team.data) || null;
const teamNote = about => state.team.noteFor === about && state.team.note ? h('p', { class: 'note', role: 'status' }, state.team.note) : null;

function teamBox(o) {
  const data = teamData();
  if (!data || (!data.members.length && !data.offers.includes(o.id))) return null;
  const on = data.offers.includes(o.id);
  return h('section', { class: 'profit team' },
    h('label', {}, h('span', {}, 'Ring the team'),
      h('button', { type: 'button', class: on ? 'solid' : 'line', 'data-do': 'teamToggle', 'data-id': o.id, 'data-on': on ? '0' : '1',
        'aria-pressed': on ? 'true' : 'false', disabled: state.team.busy }, on ? 'On' : 'Off')),
    teamNote(o.id) || h('p', { class: 'hint' }, 'Members see this title and the quantity. Whoever takes an order first gets it in Finance.'));
}

function teamView() {
  const data = teamData();
  const options = [['', 'Nobody, leave to assign'], ...people(false).map(p => [p.id, p.name])];
  return h('div', { class: 'fees-view' },
    h('section', { class: 'card' },
      h('header', {}, h('h3', {}, 'Team'), h('span', {}, 'Who gets the orders each member takes')),
      data.members.length ? h('table', { class: 'mini team-list' },
        h('thead', {}, h('tr', {}, ['Member', 'Person in Finance'].map(t => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, data.members.map(m => {
          const hidden = m.person && !options.some(([id]) => id === m.person) ? [[m.person, personName(m.person)]] : [];
          return h('tr', { 'data-key': 'member' + m.id }, h('td', {}, m.name),
            h('td', {}, choice({ 'data-team-member': m.id, 'aria-label': `Person for ${m.name}`, disabled: state.team.busy }, options.concat(hidden), m.person || '')));
        }))) : h('p', { class: 'hint' }, 'No team yet. Make one on your alert server and its members show up here.'),
      data.members.length ? h('p', { class: 'hint' }, 'A change counts for orders taken from now on. An order you already gave to someone stays as it is.') : null,
      data.problem ? h('p', { class: 'note bad' }, data.problem) : null,
      teamNote('')));
}

// A price per unit for this offer's orders from now on, like 1.10 for guns that sell at 1.20. An order's own price
// (Finance, order panel) still wins. Saved on Enter; blank counts each order at what the buyer paid.
function offerEachBox(o) {
  if (!feesOn()) return null;
  const own = offerEach(o.id);
  return h('label', {}, h('span', {}, 'Price per unit for the fees'),
    h('input', { class: 'cost', 'data-offer-each': o.id, 'data-key': 'offerEach:' + o.id, value: own == null ? '' : String(own),
      placeholder: 'Sale price', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false',
      title: 'Orders placed from now on are counted at this price per unit when you settle. Earlier orders keep the price they had; change one of those on Finance. Press Enter to save, clear it to go back to the sale price.' }));
}

function bulkPanel() {
  const games = [...new Map(state.offers.filter(o => o.listed).map(o => [o.gameId, o.game])).entries()];
  if (!bulk.game || !games.some(([id]) => id === bulk.game)) bulk.game = games.length ? games[0][0] : '';
  const targets = state.offers.filter(o => o.listed && o.gameId === bulk.game);
  const percent = parseFloat(String(bulk.percent).replace(',', '.'));   // "-2,5" is -2.5, not -2
  const valid = Number.isFinite(percent) && percent !== 0 && Math.abs(percent) <= MAX_BULK;
  const example = targets[0];
  const offers = targets.length === 1 ? '1 offer' : `${targets.length} offers`;
  return h('aside', { 'aria-label': 'Change many offers' },
    h('div', { class: 'head' }, h('div', {}, h('h2', {}, 'Change many'), h('small', {}, `${offers} live in this game`))),
    games.length > 1 ? h('label', { class: 'field' }, 'Game', choice({ 'data-bulk': 'game' }, games, bulk.game)) : null,
    h('label', { class: 'field' }, 'Change every price by, in %',
      h('input', { 'data-bulk': 'percent', value: bulk.percent, inputmode: 'decimal', placeholder: '-5', autocomplete: 'off', spellcheck: 'false' })),
    valid && example ? h('p', { class: 'insight' }, `${example.title}: ${example.livePrice} to ${fit(example.livePrice * (1 + percent / 100))}`) : null,
    bulk.ask === 'price'
      ? h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'solid', 'data-do': 'bulkPriceYes' }, `Yes, change ${offers}`),
        h('button', { type: 'button', class: 'line', 'data-do': 'bulkNo' }, 'Cancel'))
      : h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'bulkPriceAsk', disabled: !valid || state.bulkBusy }, 'Review price change')),
    h('label', { class: 'field' }, 'Delivery time on every offer', choice({ 'data-bulk': 'promise' }, PROMISES, bulk.promise)),
    bulk.ask === 'delivery'
      ? h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'solid', 'data-do': 'bulkDeliveryYes' }, `Yes, change ${offers}`),
        h('button', { type: 'button', class: 'line', 'data-do': 'bulkNo' }, 'Cancel'))
      : h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'bulkDeliveryAsk', disabled: state.bulkBusy }, 'Review delivery change')),
    h('p', { class: 'note', role: 'status' }, state.bulkNote),
    h('button', { type: 'button', class: 'tool', 'data-do': 'bulk' }, 'Close'));
}

function offersPage() {
  // A reopened or resumed offer can empty its view, and an empty view has no button to leave it.
  if ((view === 'closed' || view === 'paused') && !state.offers.some(inView)) view = 'live';
  const list = shown();
  const pick = current(list);
  selected = pick ? pick.id : selected;
  return [offersBar(), h('div', { class: 'work' },
    h('div', { class: 'list' }, offerTable(list, pick)),
    bulk ? bulkPanel() : pick ? panel(pick) : null)];
}

// ---------- orders ----------

function dueCell(o) {
  if (o.handover) {
    const minutes = Math.max(0, Math.floor((Date.now() / 1000 - o.handover.delivered) / 60));
    return h('span', { class: handoverLate(o.handover) ? 'due late' : 'due', title: 'Since you marked it Delivered' }, minutes + ' min ago');
  }
  if (!o.open) return h('span', { class: 'quiet' }, o.took ? 'took ' + o.took : '');
  const late = o.deadline && o.deadline < Date.now() / 1000;
  return h('span', { class: late ? 'due late' : 'due', 'data-due': o.id }, clock(o));
}

function ordersPage() {
  const list = shownOrders();
  const pick = list.find(o => o.id === pickedOrder) || list[0] || null;
  // A confirm armed for one order must never carry over to the next one the panel moves to.
  if ((pick ? pick.id : null) !== pickedOrder) asking = null;
  pickedOrder = pick ? pick.id : null;
  return [
    h('div', { class: 'bar' }, segment('Show orders', [['open', `To do ${openOrders().length}`]]
      .concat(handoverOn() ? [['handover', `Hand over ${handoverOrders().length}`]] : [], [['all', 'Last 30 days']]), ordersShown, 'ordersShown'),
      h('input', { class: 'filter', id: 'orderFilter', 'data-order-filter': '1', value: orderFilter, placeholder: 'Find an item', title: 'Ctrl+F', 'aria-label': 'Find orders by item', autocomplete: 'off', spellcheck: 'false' })),
    h('div', { class: 'work' },
      h('div', { class: 'list' }, list.length ? h('div', { class: 'scroll' }, h('table', { class: 'orders' },
        h('colgroup', {}, ['due', 'item', 'buyer', 'qty', 'each', 'total', 'state', 'review'].map(c => h('col', { class: 'c-' + c }))),
        h('thead', {}, h('tr', {}, [ordersShown === 'handover' ? ['due', 'Delivered', 'How long ago you marked it Delivered'] : ['due', 'Time left'], ['order', 'Order'], ['buyer', 'Buyer'], ['qty', 'Qty'], ['each', 'Each', 'What the buyer paid for one unit: the total divided by the quantity'], ['total', 'Total'], ordersShown === 'handover' ? ['state', 'Handed over?'] : ['state', 'State'], ['review', 'Review']]
          .map(([col, t, tip]) => ordersShown === 'handover' && col === 'state' ? h('th', { scope: 'col' }, t)   // only Done buttons there
            : sortHead('orders', ORDER_COLS, col, t, { title: tip || null })))),
        h('tbody', {}, list.map(o => h('tr', {
          'data-key': o.id, 'data-do': 'pickOrder', 'data-order': o.id, tabindex: 0,
          class: pick && o.id === pick.id ? 'on' : null, 'aria-selected': String(!!pick && o.id === pick.id),
        },
          h('td', {}, dueCell(o)), h('td', {}, h('div', { class: 'it' }, orderPicture(o), h('div', { class: 'ot' }, h('b', { title: o.title }, o.title), stockFrom(o.id) ? h('small', { class: /^Short/.test(stockFrom(o.id)) ? 'from bad' : 'from' }, stockFrom(o.id)) : null))), h('td', {}, o.buyer, buyerNote(o.buyer) ? h('small', { class: 'buyer-tag', title: buyerNote(o.buyer) }, buyerNote(o.buyer)) : null), h('td', {}, o.quantity), h('td', { class: 'each' }, o.each), h('td', {}, o.total),
          h('td', {}, o.handover ? h('button', { type: 'button', class: 'solid small', 'data-do': 'handoverDone', 'data-id': o.id, title: 'You gave it to the buyer in the game' }, 'Done')
            : o.state === 'Disputed' ? h('span', { class: 'pill warn' }, 'Disputed') : o.state), h('td', { class: o.review === 'Negative' ? 'bad' : null }, o.review))))))
        : h('p', { class: 'empty' }, orderFilter.trim() ? `No orders for “${orderFilter.trim()}” here.` : ordersShown === 'open' ? 'Nothing to deliver right now.'
          : ordersShown === 'handover' ? 'Nothing to hand over. An order you mark Delivered waits here until you press Done.' : 'Reading your orders.')),
      pick ? orderPanel(pick) : null)];
}

function orderPanel(o) {
  if (o.handover) return handoverPanel(o);
  const facts = [['Buyer', o.buyer], ['Quantity', o.quantity], ['Give', stockFrom(o.id)], ['Each', o.each], ['Total', o.total], ['Placed', o.placed ? dayOf(o.placed) : ''], ['State', o.state], ['Review', o.review], ['Dispute', o.dispute]];
  return h('aside', { 'aria-label': 'Selected order' },
    h('div', { class: 'head' }, orderPicture(o), h('div', {}, h('h2', {}, o.title))),
    h('dl', { class: 'facts' }, facts.concat(askedFacts(o)).filter(([, value]) => value).map(([label, value]) => [h('dt', {}, label), h('dd', {}, value)])),
    ledger() && o.buyer ? h('label', { class: 'buyer-note' }, h('span', {}, `Your note on ${o.buyer}`),
      // Keyed by buyer: a note being typed must not move to the next buyer when the panel changes order.
      h('textarea', { 'data-buyer-note': o.buyer, 'data-key': 'note:' + o.buyer.toLowerCase(), rows: 2, maxlength: 300, placeholder: 'Like: big orders, or slow to reply. Every PC sees it.', spellcheck: 'false' }, buyerNote(o.buyer))) : null,
    o.state === 'Paid' ? orderActions() : null,
    h('p', { class: 'note', role: 'status' }, o.note),
    h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'openOnSite' }, 'Open on Eldorado')));
}

function handoverPanel(o) {
  const w = o.handover;
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - w.delivered) / 60));
  const left = Math.ceil((w.due * 1000 - Date.now()) / 60000);
  const facts = [['Buyer', o.buyer], ['Quantity', o.quantity], ['Give', stockFrom(o.id)], ['Total', o.total], ['Delivered', minutes + ' min ago'],
    ['Alarm', handoverLate(w) ? 'Ringing until you press Done' : `In ${left} min if not done`]];
  return h('aside', { 'aria-label': 'Selected order' },
    h('div', { class: 'head' }, orderPicture(o), h('div', {}, h('h2', {}, o.title))),
    h('dl', { class: 'facts' }, facts.concat(askedFacts(o)).filter(([, value]) => value).map(([label, value]) => [h('dt', {}, label), h('dd', {}, value)])),
    h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'handoverDone', 'data-id': o.id }, 'Done, handed over')),
    h('p', { class: 'note', role: 'status' }, state.handover.note || ''),
    h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'openOnSite' }, 'Open on Eldorado')));
}

function orderActions() {
  if (asking === 'deliver') {
    return h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'solid', 'data-do': 'deliverYes' }, 'Yes, mark delivered'),
      h('button', { type: 'button', class: 'line', 'data-do': 'orderNo' }, 'Cancel'));
  }
  return [
    h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'deliverAsk' }, 'Mark delivered')),
    h('div', { class: 'extend' },
      h('label', { class: 'field' }, 'Need more time', choice({ 'data-extend': 'time' }, EXTEND_TIMES, extendTime)),
      h('label', { class: 'field' }, 'Reason', choice({ 'data-extend': 'reason' }, EXTEND_REASONS, extendReason))),
    asking === 'extend'
      ? h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'solid', 'data-do': 'extendYes' }, 'Yes, extend it'),
        h('button', { type: 'button', class: 'line', 'data-do': 'orderNo' }, 'Cancel'))
      : h('div', { class: 'acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'extendAsk' }, 'Extend delivery time')),
  ];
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

function stat(label, value, note, main) {
  return h('div', { class: main ? 'stat main' : 'stat' }, h('span', {}, label), h('b', {}, value), note);
}

// A round top for the scale, so its labels read as plain numbers.
function roundUp(top) {
  if (top <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(top));
  return Math.ceil(top / step * 2) / 2 * step;
}

function bars(daily) {
  const peak = roundUp(Math.max(...daily.map(d => d.amount)));
  const best = daily.reduce((a, b) => b.amount > a.amount ? b : a);
  const bestLine = `Best day: ${best.day}, ${dollars(best.amount)}`;
  const middle = daily[Math.floor(daily.length / 2)];
  return h('section', { class: 'card chart' },
    h('header', {}, h('h3', {}, 'Sold per day'), h('span', { id: 'tip', role: 'status', 'data-rest': bestLine }, bestLine)),
    h('div', { class: 'plot' },
      h('div', { class: 'scale', 'aria-hidden': 'true' }, [peak, peak / 2, 0].map(v => h('span', {}, '$' + +v.toFixed(2)))),
      h('div', { class: 'bars', role: 'img', 'aria-label': `Sold per day. ${bestLine}.` },
        daily.map(d => h('div', { class: 'col', 'data-tip': `${d.day}: ${dollars(d.amount)} from ${d.count === 1 ? '1 sale' : d.count + ' sales'}` },
          h('i', { 'data-height': Math.min(d.amount / peak * 100, 100) }))))),
    h('div', { class: 'axis' }, h('span', {}, daily[0].day), h('span', {}, middle.day), h('span', {}, daily[daily.length - 1].day)));
}

function kinds(sales) {
  const total = sales.amount || 1;
  return h('section', { class: 'card kinds' },
    h('header', {}, h('h3', {}, 'Where it came from')),
    sales.kinds.map(k => h('div', { class: 'kind', 'data-key': k.name },
      h('div', {}, h('b', {}, k.name), h('span', {}, dollars(k.amount))),
      h('div', { class: 'share' }, h('i', { 'data-width': k.amount / total * 100 })),
      h('small', {}, `${k.count === 1 ? '1 sale' : k.count + ' sales'}, ${Math.round(k.amount / total * 100)}% of sold`))));
}

// Sales minus Eldorado's fee minus your cost for every unit sold. Blank until the offer has a cost.
function profitCell(offer, item) {
  const cost = offer ? costOf(offer) : null;
  if (cost === null) return h('td', { class: 'n quiet i-profit', title: offer ? 'Add a cost in the offer’s panel' : 'Not in your shop now' }, '–');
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
  return h('section', { class: 'card items' },
    h('header', {}, h('h3', {}, title), note ? h('span', {}, note) : null),
    items.length ? h('table', {},
      h('colgroup', {}, ['item', 'orders', 'amount', 'profit', 'last', 'now'].map(c => h('col', { class: 'i-' + c }))),
      h('thead', {}, h('tr', {}, head('item', 'Item'), head('orders', 'Orders', { class: 'n' }), head('amount', 'Amount', { class: 'n' }),
        head('profit', 'Profit', { class: 'n i-profit', title: 'After Eldorado’s fee and your cost. Add a cost in the offer’s panel.' }),
        head('last', 'Last sold', { class: 'n' }), head('now', 'Now', { class: 'n' }))),
      h('tbody', {}, sortRows(table, items, ITEM_COLS).map(item => {
        const offer = state.offers.find(o => o.id === item.offer);
        return h('tr', { 'data-key': title + item.title, 'data-do': offer ? 'openOffer' : null, 'data-offer': offer ? offer.id : null, class: offer ? 'link' : null },
          h('td', {}, h('div', { class: 'it' }, offer ? picture(offer, 'thumb') : h('span', { class: 'thumb none' }), h('b', {}, item.title))),
          h('td', { class: 'n' }, item.orders),
          h('td', { class: 'n' }, inCurrency(item.amount, item.currency)),
          profitCell(offer, item),
          h('td', { class: 'n quiet' }, new Date(item.last).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })),
          h('td', { class: 'n' }, h('span', { class: item.why ? 'pill warn' : 'pill' }, item.why || 'Live')));
      }))) : h('p', { class: 'hint' }, blank));
}

function salesPage() {
  const sales = state.sales;
  const periods = PERIODS.map(days => [String(days), `${days} days`]);
  const bar = h('div', { class: 'bar' }, segment('Period', periods, String(sales.days), 'period'));
  if (!sales.ready) return [bar, h('p', { class: 'empty' }, 'Reading your sales.')];
  return [bar, h('div', { class: 'scroll sales' },
    h('div', { class: 'stats' },
      stat('Sold', dollars(sales.amount), trend(sales.amount, sales.earlierAmount, sales.days), true),
      stat('Sales', sales.count, trend(sales.count, sales.earlierCount, sales.days)),
      stat('Net income cleared', dollars(sales.net), h('small', {}, sales.clearingCount ? `${dollars(sales.clearing)} still clearing, ${sales.clearingCount === 1 ? '1 order' : sales.clearingCount + ' orders'}` : 'Nothing left to clear')),
      stat('Fees', dollars(sales.fees), h('small', {}, `On ${dollars(sales.cleared)} cleared`))),
    sales.count ? h('div', { class: 'duo wide' }, bars(sales.daily), kinds(sales)) : h('p', { class: 'empty' }, 'No sales in this period yet.'),
    h('div', { class: 'duo' },
      itemCard('Best sellers', `Last ${sales.days} days`, state.best, 'No orders in this period yet.'),
      itemCard('Worth bringing back', 'Sold in the last 90 days, but gone or nearly out', state.back, 'Everything that sold lately is still on sale.')))];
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
  return h('section', { class: 'card chart hours' },
    h('header', {}, h('h3', {}, 'When buyers buy'), h('span', { id: 'tip', role: 'status', 'data-rest': rest }, rest)),
    h('div', { class: 'plot' },
      h('div', { class: 'scale', 'aria-hidden': 'true' }, [top, top / 2, 0].map(v => h('span', {}, v))),
      h('div', { class: 'bars', role: 'img', 'aria-label': `Orders by hour, your local time. ${rest}.` },
        data.hours.map(x => h('div', { class: 'col', 'data-tip': `${String(x.hour).padStart(2, '0')}:00: ${plural(x.sold, 'sale')}${x.late ? `, ${x.late} cancelled late` : ''}` },
          x.late ? h('i', { class: 'late', 'data-height': x.late / top * 100 }) : null,
          x.sold ? h('i', { 'data-height': x.sold / top * 100 }) : null)))),
    h('div', { class: 'axis' }, ['00:00', '06:00', '12:00', '18:00', '23:00'].map(t => h('span', {}, t))),
    h('div', { class: 'legend' }, h('span', {}, h('i', {}), 'Sold'), h('span', {}, h('i', { class: 'late' }), 'Cancelled late'), h('span', { class: 'zone' }, 'Your local time, last ' + data.days + ' days')));
}

function moveList(moves) {
  const labels = { fix: 'Fix', price: 'Price', stock: 'Stock', note: 'Note' };
  return h('section', { class: 'card moves' },
    h('header', {}, h('h3', {}, 'Worth doing'), h('span', {}, 'Suggestions only. Nothing changes by itself.')),
    moves.length ? moves.map(m => {
      const offer = m.offer && state.offers.find(o => o.id === m.offer);
      return h('div', { class: 'move-row', 'data-key': m.key },
        h('span', { class: m.kind === 'fix' ? 'pill warn' : 'pill' }, labels[m.kind]),
        h('div', {}, h('b', {}, m.title), h('p', {}, m.text)),
        offer ? h('button', { type: 'button', class: 'tool', 'data-do': 'openOffer', 'data-offer': offer.id }, 'Open offer') : null);
    }) : h('p', { class: 'hint' }, 'Nothing stands out right now.'));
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
  const label = market.sweeps ? `Watching since ${market.since}, ${plural(market.sweeps, 'check')}, the top ${market.seen.toLocaleString('en-US')} of ${market.total.toLocaleString('en-US')} offers` : '';
  const blank = !market.sweeps ? 'The public listing is checked every 30 minutes. The first numbers need two checks.'
    : marketShown === 'missing' && all.length ? 'Everything moving right now is already in your shop.' : 'No stock has moved yet. Give it a few hours.';
  return h('section', { class: 'card items market' },
    h('header', {}, h('h3', {}, 'Selling on the market'), h('span', {}, market.early ? h('b', { class: 'pill' }, 'Early') : null, ' ', label)),
    h('div', { class: 'market-bar' },
      segment('Show items', [['missing', 'Not in your shop'], ['all', 'Everything']], marketShown, 'marketShown'),
      h('p', { class: 'hint' }, 'Estimate from rival stock falls, 7 days')),
    rows.length ? h('table', {},
      h('colgroup', {}, ['item', 'sellers', 'falls', 'low', 'sold', 'top', 'yours'].map(c => h('col', { class: 'm-' + c }))),
      h('thead', {}, h('tr', {}, sortHead('market', MARKET_COLS, 'item', 'Item'),
        [['sellers', 'Sellers moving'], ['falls', 'Stock falls'], ['low', 'Cheapest now', 'The lowest price listed right now'], ['sold', 'Typical sale', 'The middle price of the sales seen, one vote per sale'], ['top', 'Most sales', 'The offer with the most sales seen. Click to open it on Eldorado']]
          .map(([col, t, tip]) => sortHead('market', MARKET_COLS, col, t, { class: 'n', title: tip || null })),
        sortHead('market', MARKET_COLS, 'yours', 'You', { class: 'n' }))),
      h('tbody', {}, sortRows('market', rows, MARKET_COLS).map(r => h('tr', { 'data-key': r.key, 'data-do': r.offer ? 'openOffer' : null, 'data-offer': r.offer || null, class: r.offer ? 'link' : null },
        h('td', {}, h('div', { class: 'it' }, r.picture ? h('img', { class: 'thumb', src: r.picture, alt: '', draggable: 'false' }) : h('span', { class: 'thumb none' }), h('div', { class: 'named' }, h('b', {}, r.name), r.kind || r.per > 1 ? h('small', {}, [r.kind, r.per > 1 ? `prices for ${r.per}` : ''].filter(Boolean).join(', ')) : null))),
        h('td', { class: 'n' }, r.movers), h('td', { class: 'n' }, r.drops),
        h('td', { class: 'n' }, r.low ? '$' + r.low : h('span', { class: 'quiet' }, 'Next check')),
        h('td', { class: 'n' }, r.soldAt ? '$' + r.soldAt : h('span', { class: 'quiet' }, 'Not yet')),
        h('td', { class: 'n' }, r.topLink
          ? h('button', { type: 'button', class: 'seller', 'data-do': 'openTop', 'data-url': r.topLink, title: `${r.topSeller}: ${plural(r.topSales, 'sale')} seen at $${r.topPrice}` },
            h('span', {}, '$' + r.topPrice), h('small', {}, `${r.topSeller}, ${r.topSales}`))
          : h('span', { class: 'quiet' }, 'Not yet')),
        h('td', { class: 'n' }, r.offer ? h('span', { class: r.above ? 'above' : null, title: r.above ? 'Above the price these sales happened at' : null }, '$' + r.yours) : h('span', { class: 'pill' }, 'Not listed')))))) : h('p', { class: 'hint' }, blank));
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
  const verdict = c => c.early ? ['quiet', 'Too soon'] : c.soldAfter > c.soldBefore ? ['up', 'Helped'] : c.soldAfter < c.soldBefore ? ['warn', 'Fewer orders'] : ['', 'No change'];
  const days = c => Math.max(1, c.daysAfter);
  return h('section', { class: 'card items changes' },
    h('header', {}, h('h3', {}, 'Did your price changes help?'), h('span', {}, 'Orders before and after each change')),
    h('p', { class: 'hint' }, 'Each row counts an offer’s orders in the days before a price change and the same number of days after it, up to a week. Other things move sales too, so take it as a hint.'),
    changes.length ? h('table', {},
      h('colgroup', {}, ['item', 'price', 'orders', 'place', 'verdict'].map(c => h('col', { class: 'p-' + c }))),
      h('thead', {}, h('tr', {}, [['item', 'Item'], ['price', 'Price change'], ['orders', 'Orders'], ['place', 'Site place'], ['result', 'Result']].map(([col, t]) => sortHead('changes', CHANGE_COLS, col, t)))),
      h('tbody', {}, sortRows('changes', changes, CHANGE_COLS).map(c => {
        const [tone, word] = verdict(c);
        return h('tr', { 'data-key': c.key, 'data-do': 'openOffer', 'data-offer': c.offer, class: 'link' },
          h('td', {}, h('b', {}, c.title)),
          h('td', {}, h('span', { class: 'change' }, triangle(c.up), `${c.from} → ${c.to}`), h('small', { class: 'quiet' }, `on ${c.day}`)),
          h('td', {}, c.early ? h('span', { class: 'quiet' }, `Only ${plural(c.daysAfter, 'day')} since`)
            : h('span', {}, `${plural(c.soldBefore, 'order')} in the ${plural(days(c), 'day')} before, ${c.soldAfter} after`)),
          h('td', { class: 'quiet' }, c.placeBefore && c.placeNow ? `#${c.placeBefore} → #${c.placeNow}` : 'Not read yet'),
          h('td', {}, h('span', { class: ('pill ' + tone).trim() }, word)));
      }))) : h('p', { class: 'hint' }, 'A daily record of each offer is kept from now on. Change a price and its result shows up here after a few days.'));
}

function insightsPage() {
  const data = state.insights;
  if (!data) return h('p', { class: 'empty' }, 'Reading your orders.');
  const small = text => h('small', {}, text);
  return h('div', { class: 'scroll sales insights' },
    h('div', { class: 'stats' },
      stat('Lost to late delivery', dollars(data.lostAmount), small(data.lostCount ? `${plural(data.lostCount, 'order')} in ${data.days} days` : `None in ${data.days} days`), data.lostCount > 0),
      stat('Typical delivery', data.typical || 'None yet', small(data.promise ? `You promise ${data.promise}, ${plural(data.over, 'order')} ran over` : 'No deliveries yet')),
      stat('Repeat buyers', `${data.again} of ${data.buyers}`, small('Bought from you more than once')),
      stat('Reviews', `${data.good} good`, small(`${data.bad} bad, ${data.unreviewed} sales without one`))),
    h('div', { class: 'duo' }, moveList(data.moves), hourChart(data)),
    marketCard(data.market),
    changeCard(data.changes));
}

// ---------- home ----------

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

// One screen that answers "what needs me, how am I doing, where is money left on the table".
function homePage() {
  const now = Date.now();
  const sold = state.orders.filter(o => o.sale);
  const today = sold.filter(o => sameDay(o.placed, now));
  const yesterday = sold.filter(o => sameDay(o.placed, now - 864e5));
  const sum = list => list.reduce((a, o) => a + (o.amount || 0), 0);
  const live = state.offers.filter(isLive);
  const front = live.filter(onPageOne).length;
  const owed = ledger() ? (ledger().summary || []).reduce((a, s) => a + Math.max(0, s.balance), 0) : null;
  const open = openOrders();
  const change = yesterday.length ? Math.round((sum(today) - sum(yesterday)) / Math.max(sum(yesterday), 0.01) * 100) : null;
  const small = text => h('small', {}, text);
  return h('div', { class: 'scroll sales home' },
    h('div', { class: 'stats' },
      stat('Sold today', dollars(sum(today)), change === null ? small(`${plural(today.length, 'order')}, none yesterday`)
        : h('small', { class: change >= 0 ? 'rise' : 'fall' }, triangle(change >= 0), `${Math.abs(change)}% vs yesterday, ${plural(today.length, 'order')}`), true),
      stat('To deliver', open.length, small(open.length ? 'Waiting for you' : 'Nothing waiting')),
      stat('On page 1', `${front} of ${live.length}`, small('Live offers')),
      owed === null ? stat('Live offers', live.length, small(`${state.offers.filter(isClosed).length} closed, ${state.offers.filter(o => o.stateText === 'Paused').length} paused`))
        : stat('You owe', dollars(owed), small('Finance balance'))),
    h('div', { class: 'duo home-top' }, doNow(open), opportunities()),
    h('div', { class: 'duo' },
      state.sales.ready && state.sales.daily ? bars(state.sales.daily.slice(-14)) : h('section', { class: 'card' }, h('p', { class: 'hint' }, 'Reading your sales.')),
      moversCard()));
}

// Everything that costs money if it waits, most urgent first.
function doNow(open) {
  const rows = [];
  const add = (key, kind, title, text, attrs, button) => rows.push(h('div', { class: 'move-row', 'data-key': key },
    h('span', { class: kind === 'fix' ? 'pill warn' : 'pill' }, { fix: 'Now', stock: 'Stock', price: 'Price' }[kind]),
    h('div', {}, h('b', {}, title), h('p', {}, text)),
    button ? h('button', Object.assign({ type: 'button', class: 'tool' }, attrs), button) : null));
  for (const o of open.slice(0, 4)) {
    add('o' + o.id, 'fix', o.title, `${o.buyer}, ${o.quantity} for ${o.total}${o.deadline ? ', ' + clock(o) + ' left' : ''}`, { 'data-do': 'tab', 'data-value': 'orders' }, 'Deliver');
  }
  for (const o of state.offers.filter(x => x.unsaved).slice(0, 3)) add('u' + o.id, 'fix', `${o.title}: not on Eldorado`, o.unsaved, { 'data-do': 'openOffer', 'data-offer': o.id }, 'Open');
  const empty = state.offers.filter(o => isLive(o) && Number(o.stockDraft) === 0).sort((a, b) => b.sold - a.sold);
  for (const o of empty.slice(0, 3)) add('e' + o.id, 'stock', `${o.title} is out of stock`, o.sold ? `${plural(o.sold, 'sale')} in 30 days` : 'No stock', { 'data-do': 'openOffer', 'data-offer': o.id }, 'Restock');
  // Days left at the 30-day pace. Currency stock counts another unit than its orders, so it stays out.
  const low = state.offers.filter(o => isLive(o) && o.kind !== 'Currency' && o.sold >= 2 && Number(o.stockDraft) > 0)
    .map(o => ({ o, days: Number(o.stockDraft) / (o.sold / 30) })).filter(x => x.days < 5).sort((a, b) => a.days - b.days);
  for (const { o, days } of low.slice(0, 3)) add('l' + o.id, 'stock', `${o.title}: ${o.stockDraft} left`, `About ${Math.max(1, Math.round(days))} ${Math.round(days) <= 1 ? 'day' : 'days'} at this pace`, { 'data-do': 'openOffer', 'data-offer': o.id }, 'Restock');
  return h('section', { class: 'card moves' },
    h('header', {}, h('h3', {}, 'Do now'), h('span', {}, rows.length ? plural(rows.length, 'thing') : '')),
    rows.length ? rows : h('p', { class: 'hint' }, 'Nothing waiting.'));
}

// Offers priced away from where sales happen. Below the range leaves money behind, above it loses buyers.
function opportunities() {
  const list = state.offers.filter(o => o.listed).map(o => ({ o, p: priceOf(o) }))
    .filter(x => x.p && (x.p.verdict === 'low' || x.p.verdict === 'high') && x.p.suggest)
    .map(x => Object.assign(x, { gain: (x.p.suggest - x.o.livePrice) * Math.max(x.o.sold, 1) }))
    .sort((a, b) => Math.abs(b.gain) - Math.abs(a.gain)).slice(0, 6);
  return h('section', { class: 'card moves' },
    h('header', {}, h('h3', {}, 'Price checks'), h('span', {}, 'vs this week’s sales')),
    list.length ? list.map(({ o, p }) => h('div', { class: 'move-row', 'data-key': 'p' + o.id, 'data-id': o.id },
      h('span', { class: p.verdict === 'low' ? 'pill up' : 'pill warn' }, p.verdict === 'low' ? 'Raise' : 'High'),
      h('div', {}, h('b', {}, o.title), h('p', {}, `You ${fit(o.livePrice)} · sales ${fit(p.from)}–${fit(p.to)}`,
        overBest(o, p.suggest) ? h('span', { class: 'over', title: `${fit(p.suggest)} is above every price you have sold this at in 30 days` }, ` · your highest sale ${fit(bestOf(o))}`) : null)),
      h('div', { class: 'acts' },
        // One click from Home would reprice a live offer, so Set asks once more before it sends.
        belowCost(o, p.suggest)
          ? [h('span', { class: 'quiet', title: `${fit(p.suggest)} is below what one unit costs you` }, 'Below your cost'),
             h('button', { type: 'button', class: 'tool', 'data-do': 'openOffer', 'data-offer': o.id }, 'Open')]
          : settingPrice === String(o.id)
          ? [h('button', { type: 'button', class: 'solid', 'data-do': 'useSuggested', 'data-value': String(p.suggest) }, 'Send ' + fit(p.suggest)),
             h('button', { type: 'button', class: 'tool', 'data-do': 'setNo' }, 'Cancel')]
          : [h('button', { type: 'button', class: 'tool', 'data-do': 'setAsk', 'data-value': o.id }, 'Set ' + fit(p.suggest)),
             h('button', { type: 'button', class: 'tool', 'data-do': 'openOffer', 'data-offer': o.id }, 'Open')])))
      : h('p', { class: 'hint' }, Object.keys(state.pricing || {}).length
        ? 'All prices are in range.'
        : 'Waiting for market data.'));
}

function moversCard() {
  const rows = ((state.insights && state.insights.market && state.insights.market.rows) || []).filter(r => !r.offer).slice(0, 6);
  return h('section', { class: 'card moves' },
    h('header', {}, h('h3', {}, 'Selling, not in your shop'), h('span', {}, '7 days')),
    rows.length ? rows.map(r => h('div', { class: 'move-row mover', 'data-key': 'm' + r.key },
      r.picture ? h('img', { class: 'thumb', src: r.picture, alt: '', draggable: 'false' }) : h('span', { class: 'thumb none' }),
      h('div', {}, h('b', {}, r.name), h('p', {}, `${plural(r.drops, 'sale')}${r.soldAt ? ' · ' + r.soldAt : ''}`)),
      r.topLink ? h('button', { type: 'button', class: 'tool', 'data-do': 'openTop', 'data-url': r.topLink }, 'See offer') : null))
      : h('p', { class: 'hint' }, 'Waiting for market data.'));
}

// ---------- customers ----------

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const shortDay = stamp => new Date(stamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// Seven rows of 24 cells. Darker means more orders in that hour, so quiet nights and busy evenings show at a glance.
function heatmap(grid) {
  const peak = Math.max(1, ...grid.flat());
  return h('section', { class: 'card heat' },
    h('header', {}, h('h3', {}, 'When orders come in'), h('span', { id: 'tip', role: 'status', 'data-rest': 'Local time' }, 'Local time')),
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
  return h('section', { class: 'card items buyers' },
    h('header', {}, h('h3', {}, title), note ? h('span', {}, note) : null),
    list.length ? h('table', {},
      h('thead', {}, h('tr', {}, sortHead(table, BUYER_COLS, 'buyer', 'Buyer'),
        [['orders', 'Orders'], ['spent', 'Spent'], ['every', 'Buys every'], ['last', 'Last']].map(([col, t]) => sortHead(table, BUYER_COLS, col, t, { class: 'n' })),
        sortHead(table, BUYER_COLS, 'buys', 'Buys'))),
      h('tbody', {}, sortRows(table, list, BUYER_COLS).map(b => h('tr', { 'data-key': title + b.name },
        h('td', {}, h('b', {}, b.name), buyerNote(b.name) ? h('small', { class: 'buyer-tag', title: buyerNote(b.name) }, buyerNote(b.name)) : null, b.problems.length ? h('div', { class: 'tags' }, b.problems.map(p => h('span', { class: 'pill warn' }, p))) : null),
        h('td', { class: 'n' }, b.orders), h('td', { class: 'n' }, dollars(b.spent)),
        h('td', { class: 'n quiet' }, b.every || 'Once'), h('td', { class: 'n quiet' }, shortDay(b.last)),
        h('td', { class: 'buys' }, b.items.join(', ')))))) : h('p', { class: 'hint' }, blank));
}

function customersPage() {
  const c = state.customers;
  if (!c) return h('p', { class: 'empty' }, 'Reading your orders.');
  const small = text => h('small', {}, text);
  return h('div', { class: 'scroll sales customers' },
    h('div', { class: 'stats' },
      stat('Buyers', c.buyers, small(`${c.newThisWeek} new this week, last ${c.days} days`), true),
      stat('Came back', `${c.repeat} of ${c.buyers}`, small(c.repeat ? `${c.repeatShare}% of what you sold came from them` : 'Nobody bought twice yet')),
      stat('Average order', dollars(c.average), small('What one order brings in')),
      stat('Time between orders', c.gap || 'None yet', small('Typical gap for buyers who come back'))),
    heatmap(c.grid),
    h('div', { class: 'duo' },
      buyerTable('Best buyers', 'By what they spent', c.top, 'No buyers yet.'),
      h('div', { class: 'stack' },
        buyerTable('Worth watching', 'Disputes, bad reviews or repeated cancels', c.trouble, 'None.'),
        h('section', { class: 'card pairs' },
          h('header', {}, h('h3', {}, 'Bought together'), h('span', {}, 'By the same buyer')),
          c.pairs.length ? c.pairs.map(p => h('div', { class: 'pair', 'data-key': p.a + p.b },
            h('b', {}, p.a), h('span', { class: 'plus' }, '+'), h('b', {}, p.b), h('small', {}, plural(p.buyers, 'buyer'))))
            : h('p', { class: 'hint' }, 'None yet.')))));
}

// ---------- finance ----------

let financeShown = 'open';     // open: still has unassigned units
let financePick = null;        // { kind: 'order' | 'person' | 'new', id }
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
let financeUndo = null;        // { text, order, shares, until }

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
  const ranked = list.map((p, i) => ({ p, i, s: (score[p.id] || 0) + (recent[p.id] || 0) / 1000 }))
    .sort((a, b) => b.s - a.s || a.i - b.i).map(r => r.p);
  let usual = null;
  if (same.length >= 2 && ranked.length && score[ranked[0].id]) {
    const got = same.filter(x => x.shares.some(s => s.person === ranked[0].id)).length;
    if (got / same.length >= 0.6) usual = { id: ranked[0].id, got, of: same.length };
  }
  return { ranked, usual };
}
// People shown as buttons on a To assign row (fewer on a narrow window); the rest sit in "more".
const chipCount = () => innerWidth <= 1240 ? 3 : 5;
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

function personCard(p) {
  const b = balanceOf(p.id);
  const on = financePick && financePick.kind === 'person' && financePick.id === p.id;
  return h('button', { type: 'button', class: on ? 'person on' : 'person', 'data-do': 'pickPerson', 'data-value': p.id, 'data-key': 'p' + p.id },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, p.name.slice(0, 1).toUpperCase()),
    h('span', { class: 'who' }, h('b', {}, p.name), h('small', {}, `${fmtCount(b.units)} ${Number(fmtUnits(b.units)) === 1 ? 'unit' : 'units'}, sold ${dollars(feesOn() ? soldBy(p.id) : b.earned)}`)),
    h('span', { class: b.balance > 0.004 ? 'owed' : b.balance < -0.004 ? 'owed ahead' : 'owed clear' }, h('small', {}, b.balance > 0.004 ? 'You owe' : b.balance < -0.004 ? 'Paid ahead' : 'Settled'), dollars(Math.abs(b.balance))));
}

function sharesCell(o) {
  const l = ledgerOrder(o.id);
  if (!l || !l.shares.length) return h('span', { class: 'pill warn' }, 'Not assigned');
  const left = leftOf(o);
  return h('div', { class: 'tags' }, l.shares.map(s => h('span', { class: 'pill' }, `${personName(s.person)} ${fmtUnits(s.units)}`)),
    left > UNIT_EPS ? h('span', { class: 'pill warn' }, `${fmtUnits(left)} left`) : null);
}

// One click gives every unit still unassigned to that person and saves; Split opens the panel for anything finer.
// The people who usually own this item come first, the usual one marked; everyone else is under "more".
// On the picked row, keys 1 to 5 press the buttons.
function assignCell(o, picked) {
  const l = ledgerOrder(o.id);
  const left = leftOf(o);
  const partial = !!(l && l.shares.length);
  const { ranked, usual } = rankedPeople(o);
  const shown = ranked.slice(0, ranked.length > chipCount() + 1 ? chipCount() : ranked.length), rest = ranked.slice(shown.length);
  const what = `${left === o.quantity ? 'all' : 'the other'} ${plural(Number(fmtUnits(left)), 'unit')}`;
  return h('div', { class: 'give' },
    partial ? l.shares.map(s => h('span', { class: 'pill' }, `${personName(s.person)} ${fmtUnits(s.units)}`)) : null,
    shown.map((p, i) => h('button', {
      type: 'button', class: usual && usual.id === p.id ? 'chip usual' : 'chip', 'data-do': 'quickAssign', 'data-order': o.id, 'data-person': p.id,
      title: `Give ${what} to ${p.name} and save` + (usual && usual.id === p.id ? `. They got ${usual.got} of the last ${usual.of} orders of this item.` : ''),
      'data-key': 'g' + p.id,
    }, picked ? h('kbd', { 'aria-hidden': 'true' }, String(i + 1)) : null, partial ? `Rest to ${p.name}` : p.name)),
    rest.length ? h('select', { class: 'chip more', 'data-fin': 'giveOther', 'data-order': o.id, 'data-do': 'stay', 'aria-label': `Give ${what} to someone else`, 'data-key': 'more' },
      h('option', { value: '' }, `+${rest.length}`), rest.map(p => h('option', { value: p.id }, p.name))) : null,
    h('button', { type: 'button', class: 'chip quiet', 'data-do': 'pickFinOrder', 'data-order': o.id, 'data-key': 'split' }, 'Split'));
}

// Per person: one column each, so a wrong assignment is visible at a glance and one click away from a fix.
function personColumn(p, pickOrder) {
  const rows = sales90().map(o => ({ o, units: unitsOf(o, p.id) })).filter(r => r.units > 0).sort((a, b) => b.o.placed - a.o.placed);
  const money = rows.reduce((a, r) => { const l = ledgerOrder(r.o.id); return a + (l ? (feesOn() ? baseOf(l) : payOf(l)) * r.units / Math.max(1, l.quantity) : 0); }, 0);
  return h('section', { class: 'card person-col', 'data-key': 'c' + p.id },
    h('div', { class: 'head' },
      h('span', { class: 'avatar', 'aria-hidden': 'true' }, p.name.slice(0, 1).toUpperCase()),
      h('span', { class: 'who' }, h('b', {}, p.name), h('small', {}, `${plural(rows.length, 'order')}, ${dollars(money)} in 90 days`))),
    rows.length
      ? h('div', { class: 'scroll' }, rows.map(({ o, units }) => h('div', {
        class: pickOrder && pickOrder.id === o.id ? 'job on' : 'job', 'data-do': 'pickFinOrder', 'data-order': o.id, tabindex: 0, 'data-key': o.id,
      },
        orderPicture(o),
        h('span', { class: 'named' }, h('b', {}, o.title), h('small', {}, `${shortDay(o.placed)}, ${o.buyer}`)),
        h('span', { class: 'units', title: `${fmtUnits(units)} of the order's ${o.quantity} units` }, units < o.quantity - UNIT_EPS ? `${fmtUnits(units)} of ${o.quantity}` : fmtUnits(units)),
        h('span', { class: 'fix' }, 'Fix'))))
      : h('p', { class: 'hint' }, 'Nothing assigned in the last 90 days.'));
}

function assignPanel(o) {
  const l = ledgerOrder(o.id);
  return h('aside', { 'aria-label': 'Assign order' },
    h('div', { class: 'head' }, orderPicture(o), h('div', {}, h('h2', {}, o.title), h('small', {}, `${o.buyer}, ${dayOf(o.placed)}`))),
    h('dl', { class: 'facts' },
      h('dt', {}, 'Units'), h('dd', {}, o.quantity),
      h('dt', {}, 'Order total'), h('dd', {}, o.total),
      priceFacts(o),
      askedFacts(o).map(([label, value]) => [h('dt', {}, label), h('dd', {}, value)])),
    eachBox(o),
    shareEditor(o),
    h('p', { class: 'note', role: 'status' }, state.finance.note));
}

// The way from the order total to what is shared: the price the fees were worked on, each fee, the rest.
function priceFacts(o) {
  const l = ledgerOrder(o.id);
  if (!feesOn()) return l ? [h('dt', {}, 'After Eldorado fee'), h('dd', {}, dollars(payOf(l)), ' ', h('small', { class: 'quiet' }, l.frozen ? 'settled' : l.netExact ? 'exact' : 'estimate until it clears'))] : null;
  const p = priced(o);
  if (Math.abs(p.base - (Number(o.amount) || 0)) <= 1e-6) return null;
  return [h('dt', {}, 'Counted at'), h('dd', {}, h('b', {}, dollars(p.base)), ' ', h('small', { class: 'quiet' }, `${o.quantity} at ${eachText(p.base / Math.max(1, o.quantity))}`))];
}

// A price per unit for this one order, like 1.10 for guns that sold at 1.20. Saved on Enter; blank uses the sale.
function eachBox(o) {
  if (!feesOn()) return null;
  const own = (ledger().orderEach || {})[o.id];
  const frozen = !!(ledgerOrder(o.id) || {}).frozen;
  const fromOffer = offerEachAt(o);
  return h('label', { class: 'field each' }, 'Price per unit for the fees',
    h('input', { 'data-each-order': o.id, 'data-key': 'each:' + o.id, value: own == null ? '' : String(own), disabled: frozen,
      placeholder: fromOffer != null ? `${eachText(fromOffer)}, set on the offer` : `${eachText((Number(o.amount) || 0) / Math.max(1, o.quantity))}, what the buyer paid`,
      inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false',
      title: frozen ? 'This order is settled, so its numbers stay as paid.' : 'The fees and the shares use this price for each unit of this order instead of the sale price. Press Enter to save, clear it to remove.' }));
}

// Whose units an order's are: a row per person with − + and All, Rest, Half, then Save. The Units / %
// switch types the same share as units (0.5) or as a percent of the order (50); a one-unit order opens in %.
let shareMode = null;   // 'units' | 'percent'; null follows the order
const modeFor = o => shareMode || (o.quantity === 1 ? 'percent' : 'units');
const shareShown = (o, units) => {
  if (units === undefined || units === '' || !(Number(units) > 0)) return '';
  return modeFor(o) === 'percent' ? fmtPercent(Number(units) / o.quantity * 100) : String(units);
};

function shareEditor(o, withAsked) {
  const draft = draftFor(o);
  const total = roundUnits(Object.values(draft).reduce((a, n) => a + (Number(n) || 0), 0));
  const over = total > o.quantity + UNIT_EPS;
  const l = ledgerOrder(o.id);
  const list = people(false);
  const percent = modeFor(o) === 'percent';
  const asked = withAsked ? askedFacts(o) : [];
  return list.length ? [
      asked.length ? h('dl', { class: 'facts asked' }, asked.map(([label, value]) => [h('dt', {}, label), h('dd', {}, value)])) : null,
      h('div', { class: 'share-top' },
        h('h3', { class: 'sub' }, 'Whose units are these?'),
        h('div', { class: 'seg small', role: 'radiogroup', 'aria-label': 'Split by' },
          [['units', 'Units'], ['percent', '%']].map(([mode, label]) => h('button', {
            type: 'button', role: 'radio', 'data-do': 'shareMode', 'data-value': mode,
            'aria-checked': String(modeFor(o) === mode), 'aria-selected': String(modeFor(o) === mode),
            title: mode === 'percent' ? 'Type each share as a percent of the order' : 'Type each share in units; 0.5 is half a unit',
          }, label)))),
      h('div', { class: 'shares' }, list.map(p => h('div', { class: 'share-row', 'data-key': 's' + p.id },
        h('div', { class: 'share-head' }, h('b', {}, p.name),
          l && l.quantity ? h('small', { class: 'quiet' }, dollars((feesOn() ? baseOf(l) : payOf(l)) * (Number(draft[p.id]) || 0) / l.quantity)) : null),
        h('div', { class: 'share-ctl' },
          h('div', { class: percent ? 'quick pct' : 'quick' },
            h('button', { type: 'button', tabindex: -1, 'data-do': 'shareStep', 'data-value': p.id, 'data-dir': -1, 'aria-label': p.name + ' fewer' }, minus()),
            h('input', { 'data-fin': 'units', 'data-person': p.id, 'data-key': 'u' + p.id + (percent ? '%' : ''), value: shareShown(o, draft[p.id]), placeholder: '0', inputmode: 'decimal', autocomplete: 'off', 'aria-label': p.name + (percent ? ' percent' : ' units') }),
            h('button', { type: 'button', tabindex: -1, 'data-do': 'shareStep', 'data-value': p.id, 'data-dir': 1, 'aria-label': p.name + ' more' }, plus())),
          h('button', { type: 'button', class: 'tool', 'data-do': 'giveAll', 'data-value': p.id, title: `All of the order to ${p.name}` }, 'All'),
          h('button', { type: 'button', class: 'tool', 'data-do': 'giveRest', 'data-value': p.id, title: `What nobody has yet, to ${p.name}` }, 'Rest'),
          h('button', { type: 'button', class: 'tool', 'data-do': 'giveHalf', 'data-value': p.id, title: `Half of the order, ${plural(o.quantity / 2, 'unit')}, to ${p.name}` }, 'Half'))))),
      // The total and Save stay in view at the bottom of the panel, however many people there are.
      h('div', { class: 'share-foot' },
        h('p', { class: over ? 'note bad' : total >= o.quantity - UNIT_EPS ? 'note good' : 'note' }, over
          ? (percent ? `That's ${fmtPercent(total / o.quantity * 100)}%, more than the whole order.` : `That's ${fmtUnits(total)} units, the order has ${o.quantity}.`)
          : (percent ? `${fmtPercent(total / o.quantity * 100)}% of the order assigned` : `${fmtUnits(total)} of ${o.quantity} units assigned`)),
        h('div', { class: 'acts' },
          h('button', { type: 'button', class: 'solid', 'data-do': 'saveShares', disabled: over || sameAsLedger(o.id, draft) }, 'Save'),
          l ? h('button', { type: 'button', class: 'line', 'data-do': 'clearShares' }, 'Unassign') : null)),
    ] : h('p', { class: 'insight' }, 'Add a person first.');
}

// A person's work, newest first, in the wide part of the page. Clicking a row opens the split under it,
// so a unit given to the wrong person moves without leaving the list.
// One person's orders: rows are { id, o: ledger order, units: theirs }.
const personOrderCols = p => ({
  placed: [r => Date.parse(r.o.placed)],
  order: [r => r.o.title, 'text'],
  buyer: [r => (orderById(r.id) || {}).buyer, 'text'],
  units: [r => r.units],
  part: [r => (feesOn() ? baseOf(r.o) : payOf(r.o)) * r.units / Math.max(1, r.o.quantity)],
  with: [r => r.o.shares.filter(s => s.person !== p.id).map(s => personName(s.person)).join(', '), 'text'],
});

function personList(p) {
  const l = ledger();
  const rows = sortRows('personOrders', Object.entries(l.orders).map(([id, o]) => ({ id, o, units: roundUnits(o.shares.filter(s => s.person === p.id).reduce((a, s) => a + s.units, 0)) }))
    .filter(r => r.units > 0).sort((a, b) => Date.parse(b.o.placed) - Date.parse(a.o.placed)), personOrderCols(p));
  const units = roundUnits(rows.reduce((a, r) => a + r.units, 0));
  const money = rows.reduce((a, r) => a + (feesOn() ? baseOf(r.o) : payOf(r.o)) * r.units / Math.max(1, r.o.quantity), 0);
  return h('section', { class: 'card person-list', 'data-key': 'pl' + p.id },
    h('div', { class: 'head' },
      h('span', { class: 'avatar', 'aria-hidden': 'true' }, p.name.slice(0, 1).toUpperCase()),
      h('span', { class: 'who' }, h('b', {}, `${p.name}'s orders`), h('small', {}, `${plural(rows.length, 'order')}, ${plural(Number(fmtUnits(units)), 'unit')}, ${dollars(money)}${feesOn() ? ' in orders, before fees' : ' earned'}. Click an order to change whose units it is.`))),
    rows.length ? h('div', { class: 'scroll' }, h('table', { class: 'orders finance mine' },
      h('colgroup', {}, ['placed', 'item', 'buyer', 'qty', 'total', 'whose'].map(c => h('col', { class: 'f-' + c }))),
      h('thead', {}, h('tr', {}, [['placed', 'Placed'], ['order', 'Order'], ['buyer', 'Buyer'], ['units', 'Units'], ['part', feesOn() ? 'Their part' : 'Their share'], ['with', 'Shared with']]
        .map(([col, t]) => sortHead('personOrders', personOrderCols(p), col, t)))),
      h('tbody', {}, rows.flatMap(({ id, o, units: theirs }) => {
        const order = orderById(id);
        const open = financeFix === id;
        const others = o.shares.filter(s => s.person !== p.id);
        return [h('tr', { 'data-key': id, 'data-do': 'fixFinOrder', 'data-order': id, tabindex: 0, class: open ? 'on' : null, 'aria-expanded': String(open) },
          h('td', { class: 'quiet' }, dayOf(Date.parse(o.placed))),
          h('td', {}, h('div', { class: 'it' }, orderPicture(order), h('b', {}, o.title))),
          h('td', {}, order.buyer || h('span', { class: 'quiet' }, '')),
          h('td', {}, theirs < o.quantity - UNIT_EPS ? `${fmtUnits(theirs)} of ${o.quantity}` : fmtUnits(theirs)),
          h('td', {}, dollars((feesOn() ? baseOf(o) : payOf(o)) * theirs / Math.max(1, o.quantity)), isEstimate(o) ? h('small', { class: 'quiet', title: 'Estimate until Eldorado clears the order' }, ' est') : null),
          h('td', {}, others.length ? h('div', { class: 'tags' }, others.map(s => h('span', { class: 'pill' }, `${personName(s.person)} ${fmtUnits(s.units)}`))) : h('span', { class: 'quiet' }, 'Nobody'))),
        open ? h('tr', { class: 'fix-row', 'data-key': id + '-fix' }, h('td', { colspan: innerWidth <= 1240 ? 5 : 6 },   // style.css hides Buyer at 1240
          h('div', { class: 'fix-box' }, eachBox(order), shareEditor(order, true), h('p', { class: 'note', role: 'status' }, state.finance.note)))) : null].filter(Boolean);
      })))) : h('p', { class: 'hint' }, 'Nothing assigned to them yet.'));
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
    const share = units / Math.max(1, o.quantity);
    // Unrounded, like the server's balance, so settling everything leaves exactly zero.
    return { day: localDay(Date.parse(o.placed)), placed: o.placed, title: o.title, quantity: o.quantity, units, part: payOf(o) * share, exact: !isEstimate(o),
      base: (o.base !== undefined ? o.base : o.total) * share, cuts: (o.cuts || []).map(c => [c.name, c.amount * share]) };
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
  const warn = r.overlap.length
    ? `Already settled: ${r.overlap.map(x => `${x.from} to ${x.until} (${dollars(x.amount)}, paid ${x.date})`).join('; ')}.`
    : r.last ? `Last settled up to ${r.last.until}.` : '';
  return [
    h('h3', { class: 'sub' }, 'Settle by dates'),
    h('div', { class: 'payform' },
      h('label', {}, 'From', h('input', { 'data-fin': 'from', type: 'date', value: r.from, 'aria-label': 'Orders from' })),
      h('label', {}, 'To', h('input', { 'data-fin': 'until', type: 'date', value: r.until, 'aria-label': 'Orders to' }))),
    h('p', { class: backwards && !caughtUp ? 'note bad' : 'note' }, facts),
    !backwards && r.orders && r.fees.length ? h('table', { class: 'mini sums' }, h('tbody', {},
      h('tr', {}, h('td', {}, 'Sales'), h('td', { class: 'n' }, dollars(r.base))),
      r.fees.map(([name, amount]) => h('tr', {}, h('td', {}, name), h('td', { class: 'n' }, '-' + dollars(amount)))),
      h('tr', { class: 'total' }, h('td', {}, `${p.name}'s share`), h('td', { class: 'n' }, dollars(r.amount))))) : null,
    h('p', { class: r.overlap.length ? 'note bad' : 'note quiet' }, warn),
    h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'solid', 'data-do': 'settle', disabled: backwards || r.amount <= 0 || state.finance.busy }, `Settle ${dollars(r.amount)}`),
      h('button', { type: 'button', class: 'line', 'data-do': 'exportPerson' }, 'Export to Excel'),
      h('button', { type: 'button', class: 'line', 'data-do': 'personImage', disabled: backwards || !r.orders,
        title: 'Copies a picture of these orders, with what they earned and their share after fees, and saves it in Downloads' }, 'Copy as image')),
  ];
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
  const editing2 = finDraft.editName !== null;
  return h('aside', { 'aria-label': 'Person' },
    h('div', { class: 'head' },
      h('span', { class: 'avatar big', 'aria-hidden': 'true' }, p.name.slice(0, 1).toUpperCase()),
      h('div', {}, h('h2', {}, p.name), p.note ? h('small', {}, p.note) : null)),
    h('div', { class: 'balance' },
      h('div', {}, h('small', {}, feesOn() ? 'Earned after fees' : 'Earned'), h('b', {}, dollars(b.earned))),
      h('div', {}, h('small', {}, 'Paid'), h('b', {}, dollars(b.paid))),
      h('div', { class: b.balance > 0.004 ? 'due' : '' }, h('small', {}, b.balance > 0.004 ? 'You owe' : b.balance < -0.004 ? 'Paid ahead' : 'Settled'), h('b', {}, dollars(Math.abs(b.balance))))),
    settleSection(p),
    h('p', { class: 'note', role: 'status' }, state.finance.note),
    h('h3', { class: 'sub' }, 'Other payment'),
    h('div', { class: 'payform' },
      h('input', { 'data-fin': 'amount', value: finDraft.amount, placeholder: b.balance > 0 ? b.balance.toFixed(2) : 'Amount', inputmode: 'decimal', 'aria-label': 'Amount paid' }),
      h('input', { 'data-fin': 'date', type: 'date', value: finDraft.date || localDay(Date.now()), 'aria-label': 'Date' }),
      h('input', { 'data-fin': 'payNote', value: finDraft.payNote, placeholder: 'Note, like card or crypto', 'aria-label': 'Note' }),
      h('button', { type: 'button', class: 'line', 'data-do': 'addPayment', disabled: state.finance.busy }, 'Add')),
    pays.length ? [h('h3', { class: 'sub' }, 'Payments'), h('table', { class: 'mini pays' }, h('tbody', {}, pays.map(x => h('tr', { 'data-key': x.id },
      h('td', {}, x.from ? h('div', {}, 'Orders ', h('span', { class: 'day' }, x.from), ' to ', h('span', { class: 'day' }, x.until)) : null,
        x.note ? h('div', {}, x.note) : null,
        h('small', { class: 'quiet' }, 'Paid ', h('span', { class: 'day' }, x.date))),
      h('td', { class: 'n' }, x.amount < 0 ? '-' + dollars(-x.amount) : dollars(x.amount)),
      h('td', { class: 'n' }, h('button', { type: 'button', class: 'x', 'data-do': 'deletePayment', 'data-value': x.id, 'aria-label': 'Remove payment' }, cross()))))))] : null,
    editing2
      ? h('div', { class: 'payform' },
        h('input', { 'data-fin': 'editName', value: finDraft.editName, 'aria-label': 'Name' }),
        h('input', { 'data-fin': 'editNote', value: finDraft.editNote, placeholder: 'Note', 'aria-label': 'Note' }),
        h('button', { type: 'button', class: 'solid', 'data-do': 'savePerson' }, 'Save'))
      : h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'line', 'data-do': 'editPerson' }, 'Rename'),
        h('button', { type: 'button', class: 'line', 'data-do': 'archivePerson' }, p.archived ? 'Bring back' : 'Hide from lists')));
}

function newPersonPanel() {
  return h('aside', { 'aria-label': 'Add person' },
    h('div', { class: 'head' }, h('div', {}, h('h2', {}, 'Add person'), h('small', {}, 'Someone whose stock you sell'))),
    h('label', { class: 'field' }, 'Name', h('input', { 'data-fin': 'name', value: finDraft.name, autocomplete: 'off' })),
    h('label', { class: 'field' }, 'Note', h('input', { 'data-fin': 'note', value: finDraft.note, placeholder: 'Optional, like how you pay them', autocomplete: 'off' })),
    h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'addPerson', disabled: state.finance.busy }, 'Add')),
    h('p', { class: 'note', role: 'status' }, state.finance.note));
}

// The list shows the order's own amount, or the price per unit you set for it; fees show only when you settle.
function totalCell(o) {
  if (!feesOn()) return h('td', {}, o.total);
  const p = priced(o);
  if (Math.abs(p.base - (Number(o.amount) || 0)) <= 1e-6) return h('td', {}, o.total);
  return h('td', { title: `Sold for ${o.total}, counted at ${eachText(p.base / Math.max(1, o.quantity))} a unit` }, dollars(p.base));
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
    for (const c of o.cuts || []) took.set(c.name, (took.get(c.name) || 0) + c.amount);
  }
  return h('div', { class: 'fees-view' },
    h('section', { class: 'card' },
      h('header', {}, h('h3', {}, 'Fees'), h('span', {}, 'Taken from every order before it is shared')),
      h('p', { class: 'hint' }, 'Items and custom requests use the Items rate, coins the Currency rate. Set a fee to 0 to stop it. To count an order at another price per unit, open it in the order list. Orders you already settled keep what you paid.'),
      h('table', { class: 'mini fee-list' },
        h('thead', {}, h('tr', {}, ['Name', 'Items', 'Currency', ''].map(t => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, rows.map((f, i) => h('tr', { 'data-key': 'fee' + f.id },
          h('td', {}, h('input', { 'data-fee-field': 'name', 'data-index': i, value: f.name, 'aria-label': 'Fee name', autocomplete: 'off' })),
          h('td', {}, h('input', { 'data-fee-field': 'items', 'data-index': i, value: f.items, inputmode: 'decimal', 'aria-label': f.name + ' percent on items' }), h('small', { class: 'quiet' }, ' %')),
          h('td', {}, h('input', { 'data-fee-field': 'currency', 'data-index': i, value: f.currency, inputmode: 'decimal', 'aria-label': f.name + ' percent on currency' }), h('small', { class: 'quiet' }, ' %')),
          h('td', { class: 'n' }, h('button', { type: 'button', class: 'x', 'data-do': 'removeFee', 'data-value': String(i), 'aria-label': 'Remove ' + f.name }, cross())))))),
      h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'line', 'data-do': 'addFee', disabled: rows.length >= 12 }, plus(), 'Add fee'),
        h('button', { type: 'button', class: 'solid', 'data-do': 'saveFees', disabled: state.finance.busy || (l.feesOn && !feeDraftDirty()) }, l.feesOn ? 'Save' : 'Start using fees')),
      h('p', { class: 'note', role: 'status' }, state.finance.note)),
    took.size ? h('section', { class: 'card' },
      h('header', {}, h('h3', {}, 'What the fees took'), h('span', {}, 'Orders of the last 90 days that someone was given')),
      h('table', { class: 'mini' }, h('tbody', {}, [...took].map(([name, amount]) => h('tr', {}, h('td', {}, name), h('td', { class: 'n' }, dollars(amount))))))) : null);
}

function financePage() {
  if (!state.hub) {
    return h('div', { class: 'empty setup' },
      h('h2', {}, 'Finance needs your server'),
      h('p', {}, 'Settings, Eldorado key, Shared server.'),
      h('button', { type: 'button', class: 'solid', 'data-do': 'settings' }, 'Open Settings'));
  }
  if (!state.finance.ready) return h('p', { class: 'empty' }, state.finance.note || 'Reading the ledger from your server.');
  const list = financeOrders();
  const open = sales90().filter(o => leftOf(o) > UNIT_EPS).length;
  // An order that got fully assigned leaves "To assign"; the panel moves to the row that took its place
  // (the next one), or closes when none are left.
  if (financeShown === 'open' && financePick && financePick.kind === 'order') {
    const at = list.findIndex(o => o.id === financePick.id);
    if (at >= 0) financePick.at = at;
    else { const next = list[Math.min(financePick.at || 0, list.length - 1)]; financePick = next ? { kind: 'order', id: next.id, at: list.indexOf(next) } : null; }
  }
  if (!financePick || (financePick.kind === 'person' && !people(true).some(p => p.id === financePick.id))) financePick = list[0] ? { kind: 'order', id: list[0].id } : null;
  if (financeShown === 'team' && !teamData()) financeShown = 'open';
  const byPerson = financeShown === 'people';
  const feeView = financeShown === 'fees', teamShown = financeShown === 'team';
  if ((feeView || teamShown) && financePick && financePick.kind === 'order') financePick = null;
  const pickOrder = financePick && financePick.kind === 'order' ? state.orders.find(o => o.id === financePick.id) : null;
  const pickPerson = financePick && financePick.kind === 'person' ? people(true).find(p => p.id === financePick.id) : null;
  const owed = (ledger().summary || []).reduce((a, s) => a + Math.max(0, s.balance), 0);
  // Per person with nothing picked gives the columns the whole width instead of an empty panel.
  const side = pickPerson ? personPanel(pickPerson) : financePick && financePick.kind === 'new' ? newPersonPanel() : pickOrder ? assignPanel(pickOrder) : null;
  return [
    // The cards wrap in even rows however many people there are; the total and the buttons keep their own column.
    h('div', { class: 'people' },
      h('div', { class: 'cards' }, people(false).map(personCard)),
      h('div', { class: 'end' },
        h('span', { class: 'owed-all' }, h('small', {}, 'You owe in total'), dollars(owed)),
        h('div', { class: 'acts' },
          h('button', { type: 'button', class: financePick && financePick.kind === 'new' ? 'tool on' : 'tool', 'data-do': 'newPerson', 'data-key': 'add', 'aria-pressed': String(!!(financePick && financePick.kind === 'new')) }, plus(), 'Add person'),
          h('button', { type: 'button', class: 'tool', 'data-do': 'exportAll' }, 'Export everyone')))),
    h('div', { class: 'bar' }, segment('Show orders', [['open', `To assign ${open}`], ['people', 'Per person'], ['all', 'All, 90 days'], ['fees', 'Fees']].concat(teamData() ? [['team', 'Team']] : []), pickPerson ? null : financeShown, 'financeShown'),
      byPerson && !pickPerson && !pickOrder ? h('span', { class: 'quiet' }, 'Click an order to change whose units it is.') : null),
    h('div', { class: side ? 'work' : 'work solo' },
      h('div', { class: 'list' }, pickPerson ? personList(pickPerson) : feeView ? feesView() : teamShown ? teamView() : byPerson
        ? (people(false).length ? h('div', { class: 'person-cols' }, people(false).map(p => personColumn(p, pickOrder))) : h('p', { class: 'empty' }, 'Add a person first.'))
        : list.length ? h('div', { class: 'scroll' }, h('table', { class: financeShown === 'open' ? 'orders finance open' : 'orders finance' },
          h('colgroup', {}, ['placed', 'item', 'buyer', 'qty', 'total', 'whose'].map(c => h('col', { class: 'f-' + c }))),
          h('thead', {}, h('tr', {}, [['placed', 'Placed'], ['order', 'Order'], ['buyer', 'Buyer'], ['qty', 'Qty'], ['total', 'Total'], ['whose', financeShown === 'open' ? 'Give to' : 'Whose']]
            .map(([col, t]) => sortHead('finance', financeCols(), col, t, financeShown === 'open' && col === 'whose' ? { title: 'Sorts by units still to give' } : null)))),
          h('tbody', {}, list.map(o => h('tr', {
            'data-key': o.id, 'data-do': 'pickFinOrder', 'data-order': o.id, tabindex: 0,
            class: pickOrder && o.id === pickOrder.id ? 'on' : null,
          },
            h('td', { class: 'quiet' }, dayOf(o.placed)), h('td', {}, h('div', { class: 'it' }, orderPicture(o), h('b', {}, o.title))), h('td', {}, o.buyer),
            h('td', {}, o.quantity), totalCell(o), h('td', {}, financeShown === 'open' ? assignCell(o, pickOrder && o.id === pickOrder.id) : sharesCell(o)))))))
          : h('p', { class: 'empty' }, financeShown === 'open' ? 'All assigned.' : 'No orders here.')),
      side)];
}

// ---------- opportunities ----------
// The shops your server reads every hour, and what their stock falls say: items worth adding, prices worth
// moving. The server works it out; a price click goes through the same path as a price typed on Offers.

const OPP_ACTIONS = { add: ['Add', 'up'], raise: ['Raise', 'up'], lower: ['Lower', 'warn'], keep: ['Keep', 'quiet'] };
let oppShown = 'todo';      // todo | add | raise | lower | all | shops
let oppName = '';           // the username or link being typed on the Shops view
let oppRemoving = null;     // the shop whose Remove waits for its second click
let oppOpen = null;         // the starred shop whose sales list is open
let oppSending = null;      // the offer whose suggested price was just clicked, until its row settles
let oppForm = null;         // the new offer being filled in, copied once from the window's draft

const rivalsData = () => (state.rivals && state.rivals.data) || null;
const eachText = v => v === null || v === undefined ? '' : '$' + (v >= 0.1 ? v.toFixed(2) : String(+v.toPrecision(2)));
const offerPriceText = v => '$' + (v >= 0.01 ? v.toFixed(2) : String(+v.toFixed(5)));
const oppCount = () => { const d = rivalsData(); return d ? d.items.filter(i => i.action && i.action !== 'keep').length : null; };

function oppRows(data) {
  const all = data.items;
  if (oppShown === 'all') return all;
  if (oppShown === 'todo') return all.filter(i => i.action && i.action !== 'keep');
  return all.filter(i => i.action === oppShown);
}

function oppSuggest(item) {
  if (!item.suggest) return h('span', { class: 'quiet' }, item.action === 'keep' ? 'Fine as it is' : '');
  const per = item.ours && item.ours.size > 1 ? h('small', { class: 'per' }, `for ${item.ours.size}`) : null;
  return h('span', { title: `${eachText(item.suggestEach)} each` }, offerPriceText(item.suggest), per);
}

function oppButton(item) {
  if (item.action === 'add') {
    if (oppForm && oppForm.key === item.key) return h('span', { class: 'quiet' }, 'Filling in');
    return h('button', { type: 'button', class: 'tool', 'data-do': 'oppDraft', 'data-key': item.key, 'data-name': item.name || '', 'data-kind': item.kind || '', 'data-price': String(item.suggest || '') }, 'Add offer');
  }
  if (!item.suggest || !item.ours) return null;
  const offer = state.offers.find(o => o.id === item.ours.offer);
  if (!offer) return h('span', { class: 'quiet' }, 'Offer not loaded');
  if (offer.checking || offer.pendingPrice || (oppSending === offer.id && Math.abs(offer.livePrice - item.suggest) > 1e-6 && !offer.note))
    return h('span', { class: 'quiet' }, 'Sending');
  if (offer.unsaved) return h('button', { type: 'button', class: 'tool', 'data-do': 'openOffer', 'data-offer': offer.id, title: offer.unsaved }, 'Not saved, open');
  if (Math.abs(offer.livePrice - item.suggest) < 1e-6) return h('span', { class: 'pill up' }, 'Done');
  return h('button', { type: 'button', class: 'tool', 'data-do': 'oppPrice', 'data-offer': offer.id, 'data-price': String(item.suggest) }, `Set ${offerPriceText(item.suggest)}`);
}

function oppYours(item) {
  const o = item.ours;
  if (!o) return h('span', { class: 'quiet' }, 'None');
  const state_ = o.state === 'Active' ? '' : `, ${o.state.toLowerCase()}`;
  return h('button', { type: 'button', class: 'seller', 'data-do': 'openOffer', 'data-offer': o.offer, title: o.title },
    h('span', {}, eachText(o.each)), h('small', {}, (o.size > 1 ? `${offerPriceText(o.price)} for ${o.size}` : 'each') + state_));
}

// Each column sorts by the number it shows: Sold by units, You per item, Suggested by the offer's price.
const OPP_COLS = {
  item: [i => i.name || i.key, 'text'],
  sold: [i => i.units || null],
  at: [i => i.soldEach || null],
  low: [i => i.low],
  yours: [i => i.ours ? i.ours.each : null],
  suggest: [i => i.suggest || null],
};

function oppTable(data) {
  const rows = oppRows(data);
  const blank = !data.passes ? 'The first hourly read is running. Sales show after two reads of the same shop.'
    : oppShown === 'todo' ? 'Nothing to change right now.' : 'No items here.';
  return h('section', { class: 'card items opp' },
    h('header', {}, h('h3', {}, 'What to add and what to reprice'),
      h('span', {}, `Last ${plural(Math.max(1, data.days), 'day')}, from ${plural(data.sellers.filter(s => !s.removed).length, 'shop')} you watch`)),
    h('div', { class: 'market-bar' },
      segment('Show', [['todo', 'To do'], ['add', 'Add'], ['raise', 'Raise'], ['lower', 'Lower'], ['all', 'Everything']], oppShown, 'oppShown'),
      h('p', { class: 'hint' }, 'Sales are estimated from the shops’ stock falls. Prices are for one item.')),
    rows.length ? h('table', {},
      h('colgroup', {}, ['act', 'item', 'sold', 'at', 'low', 'yours', 'suggest', 'go'].map(c => h('col', { class: 'o-' + c }))),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, ''), sortHead('opp', OPP_COLS, 'item', 'Item'),
        [['sold', 'Sold', 'Items the watched shops sold, and what they took for them'], ['at', 'Sold at', 'What one item really sold for, on average'],
          ['low', 'Cheapest', 'The cheapest of the watched shops right now, and how many list it'], ['yours', 'You', 'Your offer, per item'], ['suggest', 'Suggested', 'The new price for your offer']]
          .map(([col, t, tip]) => sortHead('opp', OPP_COLS, col, t, { class: 'n', title: tip })),
        h('th', { scope: 'col' }, ''))),
      h('tbody', {}, sortRows('opp', rows, OPP_COLS).map(i => {
        const [word, tone] = OPP_ACTIONS[i.action] || ['', ''];
        return h('tr', { 'data-key': i.key },
          h('td', {}, word ? h('span', { class: ('pill ' + tone).trim() }, word) : null),
          h('td', {}, h('div', { class: 'it' }, i.picture ? h('img', { class: 'thumb', src: i.picture, alt: '', draggable: 'false' }) : h('span', { class: 'thumb none' }),
            h('div', { class: 'named' }, h('b', {}, i.name || i.key), i.kind ? h('small', {}, i.kind) : null))),
          h('td', { class: 'n' }, i.units ? h('span', {}, h('span', {}, i.units.toLocaleString('en-US')), h('small', { class: 'quiet' }, ' ' + dollars(i.usd))) : h('span', { class: 'quiet' }, 'None seen'),
            i.mineUnits ? h('small', { class: 'quiet', title: 'Your own sales in the same days' }, h('br'), `you ${i.mineUnits.toLocaleString('en-US')}`) : null),
          h('td', { class: 'n' }, i.soldEach ? eachText(i.soldEach) : h('span', { class: 'quiet' }, '')),
          h('td', { class: 'n' }, i.low !== null ? h('span', {}, eachText(i.low), h('small', { class: 'quiet' }, ` ${i.shops}`)) : h('span', { class: 'quiet' }, 'Nobody')),
          h('td', { class: 'n' }, oppYours(i)),
          h('td', { class: 'n' }, oppSuggest(i)),
          h('td', { class: 'go' }, oppButton(i)));
      }))) : h('p', { class: 'hint' }, blank));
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
  return h('tr', { class: 'opp-sold-row', 'data-key': 'sold:' + s.id }, h('td', { colspan: 8 },
    h('div', { class: 'opp-sold' },
      items.length ? h('table', {},
        h('thead', {}, h('tr', {}, sortHead('shopSold', SHOP_SOLD_COLS, 'item', 'What it sold'),
          [['sold', 'Sold', 'Offer units sold, last 7 days'], ['earned', 'Earned', 'What those sales took, last 7 days'], ['each', 'Each', 'Average price of one offer unit']]
            .map(([col, t, tip]) => sortHead('shopSold', SHOP_SOLD_COLS, col, t, { class: 'n', title: tip })))),
        h('tbody', {}, sortRows('shopSold', items, SHOP_SOLD_COLS).map(i => h('tr', {},
          h('td', {}, h('div', { class: 'it' }, i.picture ? h('img', { class: 'thumb', src: i.picture, alt: '', draggable: 'false' }) : h('span', { class: 'thumb none' }),
            h('div', { class: 'named' }, h('b', {}, i.name), h('small', {}, i.bundle ? 'Bundle' : (i.kind || ''))))),
          h('td', { class: 'n' }, i.offers.toLocaleString('en-US')),
          h('td', { class: 'n' }, dollars(i.usd)),
          h('td', { class: 'n' }, i.each !== null ? offerPriceText(i.each) : ''))))
      ) : h('p', { class: 'hint' }, s.seen > 1 ? 'No sales seen yet.' : `Sales show after two reads, about ${starMinutes * 2} minutes.`),
      h('button', { type: 'button', class: 'plain', 'data-do': 'oppOpenShop', 'data-name': s.name }, 'Open the shop on Eldorado'))));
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
    rows.push(h('tr', { 'data-key': s.id, class: 'link' + (open ? ' open' : ''), 'data-do': s.starred ? 'oppShopSales' : 'oppOpenShop', 'data-id': s.id, 'data-name': s.name,
      title: s.starred ? 'What it sells most' : 'Open the shop on Eldorado' },
      h('td', {}, h('div', { class: 'opp-shop' }, star(s), h('b', {}, s.name))),
      h('td', { class: 'n quiet' }, by(s)),
      h('td', { class: 'n' }, s.ratings ? s.ratings.toLocaleString('en-US') : h('span', { class: 'quiet' }, s.seen ? '0' : 'Not read'), s.score !== null && s.score !== undefined ? h('small', { class: 'quiet' }, ` ${s.score}%`) : null),
      h('td', { class: 'n' }, s.online === null || s.online === undefined ? h('span', { class: 'quiet' }, 'Not read') : s.online + '%'),
      h('td', { class: 'n quiet' }, hours(s)),
      h('td', { class: 'n' }, s.offers || h('span', { class: 'quiet' }, '0')),
      h('td', { class: 'n' }, s.usd ? dollars(s.usd) : h('span', { class: 'quiet' }, s.seen > 1 ? 'None seen' : '')),
      h('td', { class: 'go' }, oppRemoving === s.id
        ? h('button', { type: 'button', class: 'tool danger', 'data-do': 'oppRemove', 'data-id': s.id }, 'Remove?')
        : h('button', { type: 'button', class: 'tool', 'data-do': 'oppRemoveAsk', 'data-id': s.id, 'aria-label': `Remove ${s.name}` }, 'Remove'))));
    if (open) rows.push(oppShopSales(s, starMinutes));
  }
  return h('section', { class: 'card items opp-shops' },
    h('header', {}, h('h3', {}, 'Shops you watch'),
      h('span', {}, `Read every hour, starred shops every ${starMinutes} minutes. Click a starred shop to see what it sells most.`)),
    h('div', { class: 'opp-add' },
      h('input', { class: 'filter', 'data-opp': 'name', value: oppName, placeholder: 'Username or profile link', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Shop to watch' }),
      h('button', { type: 'button', class: 'solid', 'data-do': 'oppAdd', disabled: state.rivals.busy || !oppName.trim() }, 'Watch shop')),
    h('table', {},
      h('colgroup', {}, ['shop', 'by', 'ratings', 'online', 'hours', 'offers', 'sold', 'go'].map(c => h('col', { class: 's-' + c }))),
      h('thead', {}, h('tr', {}, sortHead('shops', SHOP_COLS, 'shop', 'Shop'),
        [['by', 'Added by'], ['ratings', 'Ratings'], ['online', 'Online', 'Share of hourly reads the shop was listed, last 7 days'], [null, 'Busiest hours', 'Tehran time'], ['offers', 'Offers'], ['sold', 'Sold', 'Estimated, last 7 days']]
          .map(([col, t, tip]) => col ? sortHead('shops', SHOP_COLS, col, t, { class: 'n', title: tip || null }) : h('th', { scope: 'col', class: 'n', title: tip || null }, t)),
        h('th', { scope: 'col' }, ''))),
      h('tbody', {}, rows)),
    gone.length ? h('p', { class: 'hint opp-gone' }, 'Removed: ', gone.map((s, n) => [n ? ', ' : '',
      h('button', { type: 'button', class: 'plain', 'data-do': 'oppRestore', 'data-name': s.name, title: 'Watch it again' }, s.name)])) : null);
}

// Why Create can't go yet, or '' when it can. The button stays clickable so a click always gets an answer.
const oppFormWaits = f =>
  !f.title.trim() ? 'The offer needs a title.'
    : !(Number(f.price) > 0) ? 'Type a price above zero, like 0.45.'
      : !(/^\d+$/.test(String(f.quantity).trim()) && Number(f.quantity) > 0) ? 'Type how many you have in Stock, a whole number above zero.'
        : !f.picture ? (f.pictureNote || 'The picture isn’t ready yet.')
          : '';
const oppFormReady = f => !oppFormWaits(f);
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
  const field = (label, node) => h('label', { class: 'field' }, h('span', {}, label), node);
  const waits = oppFormWaits(f);
  if (!waits) oppWaitNote = '';
  const least = leastOrder(f);
  return h('section', { class: inRow ? 'opp-new in-row' : 'card opp-new' },
    h('header', {}, h('h3', {}, `New offer: ${f.name}`), h('span', {}, f.kind || '')),
    h('div', { class: 'opp-pic' },
      f.picture ? h('img', { src: f.picture, alt: `${f.name} picture`, width: 96, height: 96 }) : h('span', { class: 'opp-pic-wait' }),
      h('p', { class: 'hint' }, f.picture ? 'The item’s icon from the ARC Raiders wiki. It goes up with the offer.' : (f.pictureNote || 'Getting the item’s picture'))),
    h('div', { class: 'opp-form' },
      field('Title', h('input', { 'data-opp': 'title', value: f.title, maxlength: 150, spellcheck: 'false' })),
      h('div', { class: 'opp-two' },
        field('Price for one, $', h('input', { 'data-opp': 'price', value: f.price, inputmode: 'decimal', autocomplete: 'off' })),
        field('Stock', h('input', { 'data-opp': 'quantity', value: f.quantity, inputmode: 'numeric', autocomplete: 'off', placeholder: 'How many you have' }))),
      f.market ? h('p', { class: 'hint', role: 'status' }, f.market) : null,
      least > 1 ? h('p', { class: 'hint' }, `At this price a buyer takes at least ${least}: Eldorado’s smallest order is $0.05.`) : null,
      field('Description', h('textarea', { 'data-opp': 'description', rows: 7, maxlength: 2000, spellcheck: 'false' }, f.description))),
    h('p', { class: 'hint' }, f.from ? `Copied from your offer “${f.from}”, with the item changed. ` : '',
      `Delivery ${DELIVERY_LABELS[f.delivery] || f.delivery}, as on your other offers.`),
    h('div', { class: 'opp-actions' },
      h('button', { type: 'button', class: 'solid', 'data-do': inRow ? 'stockCreate' : 'oppCreate', disabled: busy, 'aria-disabled': waits ? 'true' : null }, busy ? 'Creating' : 'Create offer on Eldorado'),
      h('button', { type: 'button', class: 'tool', 'data-do': 'oppCancel', disabled: busy }, 'Cancel'),
      oppWaitNote || inRow && state.rivals.note ? h('span', { class: 'opp-wait' + (busy ? ' quiet' : ''), role: 'status' }, oppWaitNote || state.rivals.note) : null));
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
  if (!state.hub) return h('p', { class: 'empty' }, 'Opportunities need your shared server. Add it in Settings, Eldorado key.');
  syncOppForm();
  const data = rivalsData();
  if (!data) return h('p', { class: 'empty' }, r && r.note ? r.note : 'Reading the shops you watch.');
  const small = text => h('small', {}, text);
  const shops = data.sellers.filter(s => !s.removed);
  const count = a => data.items.filter(i => i.action === a).length;
  return h('div', { class: 'scroll sales opportunities' },
    h('div', { class: 'stats' },
      stat('To add', count('add'), small('Selling, and not in your shop'), count('add') > 0),
      stat('To raise', count('raise'), small('You are far under the cheapest shop')),
      stat('To lower', count('lower'), small('They sell, you don’t, and you cost more')),
      stat('Shops watched', shops.length, small(data.checked ? `Read ${ago(Date.parse(data.checked))} ago${data.running ? ', reading now' : ''}` : 'First read running'))),
    r.note && r.noteTab !== 'stock' || data.problem ? h('p', { class: 'hint opp-note' }, r.noteTab !== 'stock' && r.note || data.problem) : null,
    h('div', { class: 'market-bar' }, segment('View', [['todo', 'Opportunities'], ['shops', 'Shops']], oppShown === 'shops' ? 'shops' : 'todo', 'oppView')),
    oppForm && oppForm.tab !== 'stock' && oppShown !== 'shops' ? oppNew(oppForm) : null,
    oppShown === 'shops' ? oppShops(data) : oppTable(data));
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
const stockFrom = id => {
  const d = stockData();
  const r = d && (d.orders || []).find(x => x.orderId === id);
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

function stockPage() {
  const st = state.stock || {};
  if (st.off) return h('p', { class: 'empty' }, 'Stock needs inventory files on your server. See docs/stock.md.');
  const d = stockData();
  if (!d) return h('p', { class: 'empty' }, 'Reading your inventories.');
  const accounts = d.accounts.map(a => a.label);
  if (stockAcct !== 'All' && !accounts.includes(stockAcct)) stockAcct = 'All';
  const byId = {};
  for (const r of d.offers) byId[r.offerId] = r;
  // Each item with its offers split into the ones on sale and the closed ones, which can be reopened.
  const items = stockItems(d).map(i => {
    const offers = i.offers.map(id => byId[id]).filter(Boolean);
    return Object.assign({}, i, { live: offers.filter(o => o.state !== 'Closed'), closed: offers.filter(o => o.state === 'Closed') });
  });
  const unlisted = items.filter(i => !i.live.length && i.total > 0);
  const shown = stockShown === 'unlisted' ? unlisted : items.filter(i => i.live.length || i.total > 0);
  const low = stockLow(d, items);
  const inHead = accounts.length <= STOCK_ACCT_COLS && ['items', 'unlisted', 'low'].includes(stockShown);
  return h('div', { class: 'scroll sales stock' },
    h('div', { class: 'bar' },
      segment('Show', [['items', 'All items'], ['low', `Running low ${low.filter(x => x.short).length}`], ['unlisted', `Not listed ${unlisted.length}`], ['fix', `Needs fixing ${stockOverCount()}`], ['report', 'Gained and lost']], stockShown, 'stockShown'),
      // The item table says each inventory's age over its own column.
      inHead ? h('span', { class: 'stock-read' }) : h('p', { class: 'stock-read' }, 'Read ', d.accounts.map((a, i) => [i ? ', ' : '',
        h('span', { class: stockStale(a) ? 'fall' : null, title: stockReadTip(a) }, `${a.label} ${stockAgo(a.updated)}`)])),
      h('button', { type: 'button', class: 'tool', 'data-do': 'stockRead', title: 'Ask your server for the newest inventory now' }, 'Read again')),
    stockShown === 'report' ? stockReport(st) : stockShown === 'low' ? stockLowTable(low, d.accounts) : stockShown === 'fix' ? stockFix(d, accounts) : stockTable(d, shown, accounts));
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
    if (open) rows.push(h('tr', { class: 'opp-sold-row', 'data-key': 'in:' + i.key }, h('td', { colspan: cols.length }, h('div', { class: 'opp-sold' }, stockOffers(d, i.live, accounts)))));
    if (formKey === i.key) rows.push(h('tr', { class: 'opp-sold-row', 'data-key': 'new:' + i.key }, h('td', { colspan: cols.length }, oppNew(mine, true))));
  }
  return h('section', { class: 'card items stock-items' },
    h('div', { class: 'stock-find' },
      h('input', { class: 'filter', 'data-stock-find': '1', type: 'search', value: stockFind, placeholder: 'Find an item', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Find an item' }),
      accounts.length > 1 ? choice({ class: 'filter', 'data-stock-acct': '1', 'aria-label': 'Account' }, [['All', 'All accounts'], ...accounts.map(a => [a, `Held by ${a}`])], stockAcct) : null,
      h('span', { class: 'quiet' }, plural(list.length, 'item'))),
    said ? h('p', { class: 'note', role: 'status' }, said) : null,
    mine && !list.some(i => i.key === formKey) ? oppNew(mine, true) : null,
    list.length ? h('table', {},
      h('colgroup', {}, cols.map(c => h('col', { class: 't-' + c }))),
      h('thead', {}, h('tr', {}, sortHead('stockItems', sorts, 'item', 'Item'),
        sortHead('stockItems', sorts, 'held', 'You hold', { class: 'n' }),
        apart ? d.accounts.map(a => stockAcctHead('stockItems', sorts, a)) : h('th', { scope: 'col', class: 'who' }, 'Who has it'),
        worth ? sortHead('stockItems', sorts, 'value', 'Game value', { class: 'n', title: 'What the game pays for all of them, not dollars' }) : null,
        sortHead('stockItems', sorts, 'listed', 'Listed', { class: 'n listed', title: 'Items on sale on Eldorado, all offers together' }))),
      h('tbody', {}, rows))
      : h('p', { class: 'empty' }, word ? `No item matches “${stockFind.trim()}”.` : stockShown === 'unlisted' ? 'Everything you hold has an offer.' : 'These accounts hold nothing yet.'));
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
function stockLow(d, items) {
  const read = {}, itemOf = {};
  for (const r of d.offers) read[r.offerId] = r;
  for (const i of items) for (const id of i.offers) itemOf[id] = i;
  return state.offers.filter(o => o.sold >= LOW_ORDERS && o.soldUnits > 0).map(o => {
    const r = read[o.id], i = itemOf[o.id], perDay = o.soldUnits / 30;
    const fill = r && r.matched && r.real !== null ? r.real : null;   // packs of this offer you could hand over
    const offerDays = (o.stockLive || 0) / perDay, heldDays = fill === null || r.unlimited ? null : fill / perDay;
    const offerLow = isClosed(o) || offerDays < LOW_DAYS, heldLow = heldDays !== null && heldDays < LOW_DAYS;
    // Per account in the same unit as You hold: items, or this offer's packs for coins.
    const each = !i ? null : !i.coins ? i.held : Object.fromEntries(Object.entries(i.held).map(([a, n]) => [a, Math.floor(n / Math.max(1, r ? r.pack : 1))]));
    return { o, r, each, fill, held: i && !i.coins ? i.total : fill, offerDays, heldDays, offerLow, heldLow, short: offerLow || heldLow };
  }).filter(x => x.short || lowKept.has(x.o.id)).sort((a, b) => b.o.soldUnits - a.o.soldUnits);
}

const lowDays = n => n < 1 ? 'less than a day' : plural(Math.round(n), 'day');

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
  const head = (col, label, title) => sortHead('stockLow', cols, col, label, { class: col === 'item' ? null : 'n', title });
  return h('section', { class: 'card items stock-items stock-low' },
    h('div', { class: 'stock-find' },
      h('input', { class: 'filter', 'data-stock-find': '1', type: 'search', value: stockFind, placeholder: 'Find an item', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Find an item' }),
      h('span', { class: 'quiet' }, `What sells and lasts less than ${LOW_DAYS} days at the pace of the last 30`)),
    list.length ? h('table', {},
      h('colgroup', {}, ['item', 'sold', 'held', ...(apart ? accounts.map(() => 'acct') : ['who']), 'listed', 'price'].map(c => h('col', { class: 'l-' + c }))),
      h('thead', {}, h('tr', {}, head('item', 'Item'), head('sold', 'Sold 30 d', 'Units sold in 30 days'),
        head('held', 'You hold', 'In all your game accounts'), apart ? accounts.map(a => stockAcctHead('stockLow', cols, a)) : h('th', { scope: 'col', class: 'who' }, 'Who has it'), head('listed', 'Listed', 'Stock on Eldorado. Change it here'), head('price', 'Price'))),
      h('tbody', {}, list.map(x => stockLowRow(x, apart ? accounts : null))))
      : h('p', { class: 'empty' }, word ? `No item matches “${stockFind.trim()}”.` : 'Nothing that sells is running low.'));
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
  return h('tr', { 'data-key': 'low:' + o.id, 'data-id': o.id, class: o.unsaved ? 'unsaved' : null },
    h('td', {}, h('button', { type: 'button', class: 'it stock-name', 'data-do': 'openOffer', 'data-offer': o.id, title: o.title }, picture(o, 'thumb'),
      h('span', { class: 'low-name' }, h('b', {}, o.title.split(' | ')[0]), h('small', {}, why.join(' · ') || 'Enough for now')))),
    h('td', { class: 'n' }, h('b', {}, n(o.soldUnits)), h('span', { class: 'sub' }, plural(o.sold, 'order'))),
    h('td', { class: 'n' + (x.heldLow ? ' bad' : '') }, x.held === null || x.held === undefined ? h('span', { class: 'quiet', title: 'No inventory item is tied to this offer. See Needs fixing' }, '-') : n(x.held),
      make ? h('span', { class: 'sub' }, '+ ' + [make.craft ? `${n(make.craft)} to craft` : '', make.buy ? `${n(make.buy)} to buy` : ''].filter(Boolean).join(', ')) : null),
    columns ? columns.map(a => { const v = x.each && x.each[a.label]; return h('td', { class: 'n acct' + (v ? '' : ' nil') }, v ? n(v) : '-'); })
      : h('td', { class: 'who' }, stockOwners(x.each || {})),
    h('td', { class: 'n low-stock' }, quick(o, 'stock', 'Stock', o.stockDraft, o.pendingStock),
      x.fill !== null && r && !r.unlimited && draft > x.fill ? h('span', { class: 'sub fall' }, x.fill ? `More than the ${n(x.fill)} you can fill` : 'You hold none') : null,
      o.unsaved ? h('div', { class: 'low-note', role: 'alert' }, h('b', {}, 'Not on Eldorado. '), o.unsaved, ' ',
        h('button', { type: 'button', class: 'line small', 'data-do': 'retry' }, 'Send again'), ' ', h('button', { type: 'button', class: 'line small', 'data-do': 'discard' }, 'Discard'))
        : lowKept.has(o.id) && o.note ? h('div', { class: 'low-note', role: 'status' }, o.note) : null),
    h('td', { class: 'n low-price' }, pickPrice ? quick(o, 'price', 'Price', o.priceDraft, o.pendingPrice) : '$' + (o.livePrice >= 0.01 ? o.livePrice.toFixed(2) : fit(o.livePrice)),
      auto && !pickPrice ? h('span', { class: 'sub' }, closed ? 'Opens at today’s price' : 'Auto price') : null,
      pickPrice && drafted && !o.unsaved ? h('button', { type: 'button', class: 'solid small', 'data-do': 'lowOpen' }, `Open at $${o.priceDraft}`) : null));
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
      h('b', {}, n(stockListed(i))), icon('M8.6 7.4 10 6l6 6-6 6-1.4-1.4 4.6-4.6z')) : stockAction(i, st, filling),
      note ? h('div', { class: 'stock-note', role: 'status' }, note) : null));
}

function stockAction(i, st, filling) {
  if (i.live.length) return null;
  if (filling) return h('span', { class: 'quiet' }, 'Filling in');
  if ((st.made || []).includes(i.key)) return h('span', { class: 'pill up', title: 'It shows as listed after the server’s next read' }, 'Just listed');
  const closed = i.closed.find(o => state.offers.some(x => x.id === o.offerId));
  if (closed) return h('button', { type: 'button', class: 'tool soft', 'data-do': 'openOffer', 'data-offer': closed.offerId, title: 'You have a closed offer for it: set its price and stock to list it again' }, 'Reopen');
  if (i.coins) return null;
  return h('button', { type: 'button', class: 'tool soft', 'data-do': 'stockDraft', 'data-name': i.title, 'data-quantity': String(i.free || i.total), 'aria-label': `Add an offer for ${i.title}` }, 'Add offer');
}

// ---------- stock: what needs a fix ----------

function stockFix(d, accounts) {
  const st = state.stock;
  const over = stockLive(d).filter(r => r.over), loose = stockLive(d).filter(r => !r.matched);
  if (!stockOverCount()) return h('p', { class: 'empty' }, 'Nothing to fix. You hold everything you list, and every offer knows its item.');
  const block = (title, tip, list) => list.length ? h('section', { class: 'card items stock-offers' },
    h('header', {}, h('h3', {}, title), h('span', {}, plural(list.length, 'offer'))), h('p', { class: 'hint' }, tip), stockOffers(d, list, accounts)) : null;
  return [
    h('datalist', { id: 'stockNames' }, (d.names || []).map(n => h('option', { value: n }))),
    st.note && !st.noteFor ? h('p', { class: 'note', role: 'status' }, st.note) : null,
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
  const range = h('div', { class: 'bar' },
    segment('Range', [['today', 'Today'], ['yesterday', 'Yesterday'], ['week', '7 days'], ['month', '30 days'], ['custom', 'Pick dates']], stockRange.preset, 'stockPreset'),
    stockRange.preset === 'custom' ? h('span', { class: 'payform' },
      h('label', {}, 'From', h('input', { type: 'datetime-local', 'data-stock-range': 'from', 'data-key': 'stockfrom', value: stockRange.from })),
      h('label', {}, 'To', h('input', { type: 'datetime-local', 'data-stock-range': 'to', 'data-key': 'stockto', value: stockRange.to })),
      h('button', { type: 'button', class: 'tool', 'data-do': 'stockReportGo' }, 'Show')) : null);
  if (bad && stockRange.preset === 'custom') return [range, h('p', { class: 'note bad' }, 'From must be before To.')];
  if (st.reportNote) return [range, h('p', { class: 'note bad', role: 'status' }, st.reportNote)];
  if (!rep) return [range, h('p', { class: 'empty' }, 'Reading the report.')];
  const blocks = [rep.all, ...rep.accounts];
  const shown = blocks.find(b => b.label === stockWho) || rep.all;
  const since = rep.first ? `History starts ${new Date(rep.first * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}.` : 'No history yet: it starts with the next inventory change.';
  const note = rep.first && rep.first > rep.from ? h('p', { class: 'hint' }, since + ' Changes before that are not counted.') : null;
  return [range, note,
    h('div', { class: 'stats' }, blocks.slice(0, 4).map(b => stat(b.label, gameValue(b.netValue),
      h('small', { class: b.netValue < 0 ? 'fall' : null }, `Items ${gameValue(b.gainedValue - b.lostValue)}, coins ${gameValue(b.coins)}`), b.label === 'All'))),
    h('div', { class: 'bar' }, segment('Account', blocks.map(b => [b.label, b.label]), shown.label, 'stockWho')),
    h('p', { class: 'hint' }, shown.label === 'All'
      ? 'All accounts together. Items you moved between your own accounts cancel out. Values are game values.'
      : `${plural(shown.changes, 'inventory change')} in this range. Values are game values, the price the game pays per item.`),
    shown.items.length ? h('section', { class: 'card items stock-report' },
      h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Item'), h('th', { scope: 'col', class: 'n' }, 'Gained'), h('th', { scope: 'col', class: 'n' }, 'Lost'),
          h('th', { scope: 'col', class: 'n' }, 'Net'), h('th', { scope: 'col', class: 'n' }, 'Game value each'), h('th', { scope: 'col', class: 'n' }, 'Net value'))),
        h('tbody', {}, shown.items.map(r => h('tr', { 'data-key': 'rep:' + r.title },
          h('td', {}, h('div', { class: 'it' }, itemPicture(r.title), h('b', {}, r.title))),
          h('td', { class: 'n' }, r.gained || ''), h('td', { class: 'n' }, r.lost || ''),
          h('td', { class: 'n' + (r.net < 0 ? ' bad' : '') }, gameValue(r.net)),
          h('td', { class: 'n quiet' }, (r.value || 0).toLocaleString('en-US')),
          h('td', { class: 'n' + (r.netValue < 0 ? ' bad' : '') }, gameValue(r.netValue)))))))
      : h('p', { class: 'empty' }, shown.coins ? 'Only coins changed in this range.' : 'Nothing changed in this range.')];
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
  return h('section', { class: 'card stock-shared' },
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
  document.body.dataset.theme = state.theme === 'light' ? 'light' : 'dark';
  if (state.finance) settlePending();
  // The app reads requests faster while that tab is open, so it hears of every way the tab changes.
  if (tab !== sentTab) {
    sentTab = tab;
    send('tab', { value: tab });
  }
  const next = h('div', { id: 'app' }, h('div', { class: 'shell' }, band(state.order), topBar(), attention(), PAGES[tab]()), undoToast());
  holdOld(next);
  morph(document.getElementById('app'), next);
  // The page's security policy refuses style attributes, but not styles set from script.
  for (const node of document.querySelectorAll('[data-height]')) node.style.height = node.dataset.height + '%';
  for (const node of document.querySelectorAll('[data-width]')) node.style.width = node.dataset.width + '%';
  for (const node of document.querySelectorAll('[data-left]')) node.style.left = node.dataset.left + '%';
  tick();
}

// After a one-click give: what went where, with Undo, for ten seconds. A failed save shows its reason instead.
function undoToast() {
  const u = financeUndo;
  if (!u || Date.now() > u.until) return null;
  const f = state.finance || {};
  if (f.busy) u.sawBusy = true;
  // Done once the app's write queue was seen busy and is idle again (or never got busy: refused at once).
  const done = !f.busy && (u.sawBusy || Date.now() - (u.until - 10000) > 3000);
  const failed = done && !!f.note && !/^(Order assigned|Order unassigned|Saved)/.test(f.note);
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

const CLICKS = {
  tab(target) {
    tab = target.dataset.value;
    bulk = null;
    draw();
  },
  view(target) {
    tab = 'offers';
    view = target.dataset.value;
    draw();
  },
  oppView(target) {
    oppShown = target.dataset.value;
    oppRemoving = null;
    draw();
  },
  oppShown(target) {
    oppShown = target.dataset.value;
    draw();
  },
  oppPrice(target) {
    oppSending = target.dataset.offer;
    send('rivPrice', { id: target.dataset.offer, price: target.dataset.price });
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
  teamToggle: target => send('teamOffer', { offer: target.dataset.id, on: target.dataset.on }),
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
    asking = null;
    draw();
  },
  handoverDone(target) {
    send('handoverDone', { id: target.dataset.id });
  },
  ordersShown(target) {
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
  flipTheme: () => send('theme', { value: state.theme === 'light' ? 'dark' : 'light' }),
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
    settingPrice = null;
    send('enterPrice', { id: rowOf(target), text: target.dataset.value });
  },
  setAsk(target) {
    settingPrice = target.dataset.value;
    draw();
  },
  setNo() {
    settingPrice = null;
    draw();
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
    financeShown = target.dataset.value;
    financePick = null;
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
    if (stale('finance') || stale('orders')) return;   // the number keys come here past the switched-off buttons
    const o = state.orders.find(x => x.id === target.dataset.order);
    if (!o) return;
    const l = ledgerOrder(o.id);
    const shares = {};
    for (const s of l ? l.shares : []) shares[s.person] = (shares[s.person] || 0) + s.units;
    const left = roundUnits(o.quantity - Object.values(shares).reduce((a, n) => a + n, 0));
    if (left <= UNIT_EPS || assignPending[o.id]) return;
    const before = l ? l.shares.map(s => ({ person: s.person, units: s.units })) : [];
    shares[target.dataset.person] = roundUnits((shares[target.dataset.person] || 0) + left);
    send('assign', { order: o.id, changed: changedOf(l), shares: Object.entries(shares).map(([person, units]) => ({ person, units })) });
    delete assignDraft[o.id];
    delete draftSeen[o.id];
    assignPending[o.id] = Date.now();
    financeUndo = { text: `${fmtUnits(left)} × ${o.title} to ${personName(target.dataset.person)}`, order: o.id, shares: before, until: Date.now() + 10000 };
    draw();
  },
  // Puts back the shares the order had before the last one-click give or Save. The app works out the
  // order's revision when the undo's turn comes, after the give itself has landed.
  financeUndo() {
    const u = financeUndo;
    if (!u) return;
    send('assign', { order: u.order, changed: '', shares: u.shares });
    delete assignPending[u.order];
    financeUndo = null;
    if (financeShown === 'open') financePick = { kind: 'order', id: u.order };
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
    if (o) financeUndo = { text: shares.length ? `${o.title}: ${shares.map(s => `${personName(s.person)} ${fmtUnits(s.units)}`).join(', ')}` : `${o.title} unassigned`, order: id, shares: l ? l.shares.map(s => ({ person: s.person, units: s.units })) : [], until: Date.now() + 10000 };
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
// place, and a quick setup of plain questions that starts from a price sheet instead of empty boxes.
let reqShown = 'open';      // a key of REQ_SHOWS
let reqView = 'feed';       // feed | stats | losing
let reqLosingDays = '30';   // 7 | 30 | 90
let reqPairs = null;        // { cat, from } while a kind's full price table is open in Quick setup
let reqAi = null;           // { text, copied, error, changes, next } while "Change many prices with AI" is open
let reqMsgAt = 0;           // the message version a token button adds to
let reqSetup = null;        // a working copy of the server's settings while Quick setup is open
let reqStandard = {};       // per kind, the "Standard" sheet the presets scale: your sold prices, else your current ones
let reqSetupError = '';
let reqAskLive = false;     // Live waits for a second click
let reqEditing = '';        // the card whose offer row is open
const reqDraft = {};        // request id -> { price, delivery }

const reqData = () => (state.requests && state.requests.data) || null;
const reqNow = () => Date.now() / 1000;
const reqOpen = r => r.state === 'Active' && !r.spam && !r.hidden && !r.skipped && !r.ruleSkip && !r.blocked;   // blocked ones live under Blocked only
const reqSkipped = r => !!(r.skipped || r.ruleSkip) && !r.spam && !r.hidden;   // by you, or by your rules
const reqHow = new Set();   // cards showing how their price was worked out
const reqLost = r => !!(r.mine && r.mine.state === 'OfferLost');
const reqSent = r => !!(r.mine && r.mine.offerId) && !reqLost(r);
const reqWon = r => !!(r.mine && r.mine.state === 'OfferWon');
const reqToAnswer = r => reqOpen(r) && !reqSent(r) && !reqWon(r);
const reqNeedsPrice = r => reqToAnswer(r) && (r.quote || {}).price == null && (r.quote || {}).kind !== 'review';
const reqFailed = r => !!(r.mine && r.mine.error) && !reqSent(r) && !reqWon(r) && !r.spam;
const reqSimulated = r => !!(r.mine && r.mine.by === 'simulate') && !reqSent(r) && !reqWon(r) && !reqLost(r);
// What each filter holds, said once above the cards, so a status never needs guessing.
const REQ_SHOWS = [
  ['open', 'To answer', reqToAnswer, 'New requests you haven’t answered. Send your price from the card, or let Live send it.'],
  ['setup', 'Needs a price', reqNeedsPrice, 'No price of yours covers these. Add one in Edit prices, or type a price on the card.'],
  ['sent', 'Sent', r => !r.spam && ((reqSent(r) && !reqWon(r)) || reqSimulated(r)), 'Your offer is out and the buyer hasn’t picked yet. In Simulate, what would have gone out.'],
  ['won', 'Won', reqWon, 'The buyer bought your offer.'],
  ['lost', 'Lost', reqLost, 'The buyer picked another seller. Each card shows the offer that won.'],
  ['failed', 'Failed', reqFailed, 'Eldorado turned the offer down. It is never sent again by itself: send it from the card.'],
  ['skipped', 'Skipped', r => reqSkipped(r) && !r.blocked, 'You skipped these, or one of your rules did. The card says which. You can still answer by hand.'],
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
  if (reqWon(r)) return h('span', { class: 'pill up' }, 'Won');
  if (reqLost(r)) return h('span', { class: 'pill warn' }, 'Lost');
  if (reqSent(r)) return h('span', { class: 'pill up' }, mine.by === 'auto' ? '✓ Sent by itself' : '✓ Offer sent');
  if (reqFailed(r)) return h('span', { class: 'pill warn' }, 'Failed');
  if (r.spam) return h('span', { class: 'pill warn' }, 'Spam');
  if (r.state && r.state !== 'Active') return h('span', { class: 'pill quiet' }, r.state === 'Gone' ? 'Gone' : r.state === 'Bought' ? 'Bought' : 'Closed');
  if (r.skipped) return h('span', { class: 'pill quiet' }, 'Skipped');
  if (r.ruleSkip) return h('span', { class: 'pill quiet', title: r.ruleSkip }, 'Your rule skips it');
  if (q.price == null) return h('span', { class: 'pill warn' }, q.kind === 'review' ? 'Read it' : 'No price');
  return q.sure ? null : h('span', { class: 'pill warn' }, 'Check it');
}

// "Your offer $2.40 · 20 min ✎": the offer, or the price waiting to go, and a click opens the row to change it.
function reqOfferChip(r) {
  const mine = r.mine || {};
  const q = r.quote || {};
  const open = r.state === 'Active' && !r.spam;
  let label;
  if ((reqSent(r) || reqWon(r) || reqLost(r)) && mine.price != null) label = [h('small', {}, 'Your offer'), h('b', {}, dollars(Number(mine.price))), mine.delivery ? ' · ' + deliveryLabel(mine.delivery) : ''];
  else if (reqLost(r)) label = [h('small', {}, 'Your offer'), h('b', {}, '–')];
  else if (mine.by === 'simulate') label = [h('small', {}, 'Would send'), h('b', {}, dollars(Number(mine.price))), mine.delivery ? ' · ' + deliveryLabel(mine.delivery) : ''];
  else if (q.price != null) label = [h('small', {}, 'Your price'), h('b', {}, dollars(q.price)), q.delivery ? ' · ' + deliveryLabel(q.delivery) : ''];
  else label = [h('small', {}, 'Set a price')];
  if (!open || reqWon(r)) return h('span', { class: 'offer-chip still' }, label);
  return h('button', { type: 'button', class: reqEditing === r.id ? 'offer-chip on' : 'offer-chip', 'data-do': 'reqEdit', 'data-id': r.id, 'aria-expanded': String(reqEditing === r.id), title: 'Change price and delivery time' },
    label, h('span', { class: 'pen', 'aria-hidden': 'true' }, '✎'));
}

function reqFacts(r) {
  const skip = new Set(['platform', 'completion method', 'request description', 'provide any additional information', 'current level', 'desired level']);
  const facts = r.fields.filter(([label]) => !skip.has(label.toLowerCase()));
  const said = r.fields.filter(([label]) => ['request description', 'provide any additional information'].includes(label.toLowerCase())).map(([, v]) => v);
  return [
    facts.length || r.platform ? h('div', { class: 'req-facts' },
      facts.map(([label, value]) => h('span', {}, h('small', {}, label), ' ', h('b', {}, value))),
      r.platform ? h('span', {}, h('small', {}, 'Platform'), ' ', h('b', {}, r.platform)) : null) : null,
    said.length ? h('blockquote', { class: 'req-said' }, `“${said.join(' · ')}”`) : null,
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
  return h('div', { class: 'req-edit', 'data-key': 'e' + r.id },
    h('span', { class: 'quiet' }, reqSent(r) ? 'Change your offer' : 'Send your own offer'),
    h('label', { class: 'req-price' }, '$', h('input', { 'data-req': 'price', 'data-id': r.id, value: price, inputmode: 'decimal', placeholder: 'price', autocomplete: 'off', 'aria-label': 'Your price in USD' })),
    choice({ 'data-req': 'delivery', 'data-id': r.id, 'aria-label': 'Delivery time' }, deliveryChoices(), delivery),
    h('span', { class: 'grow' }),
    h('button', { type: 'button', class: 'solid', 'data-do': 'reqSend', 'data-id': r.id, disabled: state.requests.busy || !typed(price) }, reqSent(r) ? 'Update offer' : 'Send offer'),
    h('button', { type: 'button', class: 'line', 'data-do': 'reqEditCancel' }, 'Cancel'));
}

function reqCard(r) {
  const q = r.quote || {};
  const mine = r.mine || {};
  const open = r.state === 'Active' && !r.spam;
  const basis = q.kind === 'levels' || /^levels /.test(q.basis || '') ? '' : q.basis;   // the title already says 1 → 75
  const quick = open && !reqSent(r) && !reqWon(r) && q.price != null && reqEditing !== r.id;
  const cls = ['req', reqWon(r) ? 'won' : reqSent(r) ? 'sent' : '', r.state !== 'Active' ? 'closed' : ''].filter(Boolean).join(' ');
  const why = r.ruleSkip && !reqSent(r) && !r.skipped ? `Skipped: ${r.ruleSkip}` : '';
  return h('article', { class: cls, 'data-key': 'r' + r.id },
    h('div', { class: 'req-head' },
      h('div', { class: 'req-title' }, h('b', {}, r.category || 'Request', reqLevels(r) ? ` ${reqLevels(r)}` : ''),
        h('small', { class: 'quiet' }, `${r.game} · ${reqAge(r)}`)),
      h('div', { class: 'req-right' }, reqChips(r), reqOfferChip(r))),
    reqFacts(r),
    basis || q.why || why || (q.steps || []).length ? h('p', { class: 'req-quote' },
      basis ? h('span', { class: 'quiet' }, basis) : null,
      why ? h('span', { class: 'quiet' }, (basis ? ' · ' : '') + why) : null,
      q.why ? h('span', { class: q.price != null ? 'warn-text' : 'quiet' }, (basis || why ? ' · ' : '') + q.why) : null,
      (q.steps || []).length ? h('button', { type: 'button', class: 'link how-link', 'data-do': 'reqHow', 'data-id': r.id, 'aria-expanded': String(reqHow.has(r.id)) },
        reqHow.has(r.id) ? 'Hide the math' : 'How?') : null) : null,
    reqHow.has(r.id) && (q.steps || []).length ? howList(q.steps, 'h' + r.id) : null,
    reqLost(r) && r.winner ? reqWinnerLine(r) : null,
    h('div', { class: 'req-buyer quiet' },
      h('span', { class: 'avatar', 'aria-hidden': 'true' }, (r.buyer || '?').slice(0, 1).toUpperCase()),
      h('b', {}, r.buyer), buyerNote(r.buyer) ? h('small', { class: 'buyer-tag' }, buyerNote(r.buyer)) : null,
      h('span', {}, plural(r.buyerOrders || 0, 'review')),
      r.buyerOrders && r.buyerScore != null ? h('span', {}, `${Math.round(r.buyerScore)}% positive`) : null,
      r.buyerSeller ? h('span', { class: 'warn-text' }, 'also a seller') : null,
      r.sellers ? h('span', {}, `${r.sellers} sellers can see this`) : null,
      r.viewers ? h('span', {}, `${r.viewers} looking`) : null,
      reqSent(r) ? h('span', { class: 'up-text' }, 'offer sent ✓') : null),
    mine.error ? h('p', { class: 'note bad' }, mine.error) : null,
    reqEditing === r.id && open ? reqEditRow(r) : null,
    h('div', { class: 'req-act' },
      quick ? h('button', { type: 'button', class: 'solid', 'data-do': 'reqSend', 'data-id': r.id, 'data-quick': '1', disabled: state.requests.busy },
        `Send offer ${dollars(q.price)}`) : null,
      open && !reqSent(r) && !reqWon(r) && q.price == null && reqEditing !== r.id
        ? h('button', { type: 'button', class: 'solid', 'data-do': 'reqEdit', 'data-id': r.id }, 'Type a price') : null,
      h('button', { type: 'button', class: 'line', 'data-do': 'reqOpenSite', 'data-url': `/boosting-request/${r.id}` }, 'Open on Eldorado'),
      reqSent(r) && open ? h('button', { type: 'button', class: 'line', 'data-do': 'reqWithdraw', 'data-id': r.id }, 'Withdraw offer') : null,
      open && !reqSent(r) && !reqWon(r) || r.skipped
        ? h('button', { type: 'button', class: 'line', 'data-do': 'reqSkip', 'data-id': r.id, 'data-skipped': String(!r.skipped) }, r.skipped ? 'Undo skip' : 'Skip') : null,
      r.blocked ? h('span', { class: 'quiet' }, 'Blocked') : h('button', { type: 'button', class: 'line danger', 'data-do': 'reqBlock', 'data-buyer': r.buyer }, 'Block buyer'),
      h('button', { type: 'button', class: 'line', 'data-do': 'reqHide', 'data-id': r.id, 'data-hidden': String(!r.hidden) }, r.hidden ? 'Show again' : 'Hide (spam)')));
}

// "+10%" red when you were dearer than the winner, green when cheaper.
function overText(yours, theirs) {
  if (!(yours > 0) || !(theirs > 0)) return null;
  const pct = Math.round((yours - theirs) / theirs * 100);
  return h('span', { class: pct > 0 ? 'down-text' : 'up-text' }, `${pct > 0 ? '+' : pct < 0 ? '−' : '±'}${Math.abs(pct)}%`);
}

// "Won by NightOwl at $2.50 · 1 hour, 179 reviews": the offer the buyer picked over yours.
function reqWinnerLine(r) {
  const w = r.winner;
  const mine = Number((r.mine || {}).price);
  return h('p', { class: 'req-winner' },
    h('span', { class: 'quiet' }, 'Won by '), h('b', {}, w.seller || 'another seller'),
    w.reviews != null ? h('span', { class: 'quiet' }, ` (${plural(w.reviews, 'review')})`) : null,
    h('span', { class: 'quiet' }, ' at '), h('b', {}, w.price != null ? dollars(Number(w.price)) : '–'),
    w.delivery ? h('span', { class: 'quiet' }, ` · ${deliveryLabel(w.delivery)}`) : null,
    mine > 0 && w.price > 0 ? [h('span', { class: 'quiet' }, '. Yours was '), overText(mine, Number(w.price))] : null);
}

// "20 → 75: 55 × $0.04 = $2.20", one line per part of the price, as the server worked it out.
function howList(steps, key) {
  return h('ol', { class: 'how-list', 'data-key': key }, steps.map(line => h('li', {}, line)));
}

const secs = v => v == null ? '–' : v < 60 ? `${Math.round(v)} s` : `${Math.round(v / 60)} min`;

// How the server's desk is doing, so a quiet feed reads as "no requests" and not as "it stopped".
function reqHealth(d) {
  const hl = d.health || {};
  const st = d.stats || {};
  const bad = hl.errors > 0 || hl.holding;
  return h('div', { class: bad ? 'health warn' : 'health' },
    h('b', {}, bad ? 'Server: having trouble' : 'Server: working'),
    h('small', {}, `Reads every ${hl.pollSeconds || 10} s · ${hl.passes || 0} reads in the last hour`
      + (hl.passSeconds != null ? ` · ${hl.passSeconds} s each` : '')),
    hl.errors ? h('small', { class: 'warn-text' }, `${plural(hl.errors, 'failed read')} in the last hour`) : null,
    hl.holding ? h('small', { class: 'warn-text' }, 'Eldorado asked for fewer requests. Reads wait, then go on.') : null,
    st.seenAfter != null ? h('small', {}, `New requests seen ${secs(st.seenAfter)} after the buyer posts`) : null,
    st.reaction != null ? h('small', {}, `Auto offers out ${secs(st.reaction)} after the buyer posts`) : null,
    st.ruleSkipped ? h('small', {}, `${plural(st.ruleSkipped, 'request')} skipped by your rules today`) : null);
}

// ---------- the state column ----------

function rulePriced(rule) {
  if (rule.kind === 'levels') return (rule.bands || []).length > 0 || Object.keys(rule.pairs || {}).length > 0;
  if (rule.kind === 'coins') return rule.perMillion > 0;
  if (rule.kind === 'flat') return rule.flat > 0;
  return rule.kind === 'items';
}

const MODE_TEXT = {
  off: ['Off', 'Nothing goes out by itself. You answer each request from its card.'],
  simulate: ['Simulating', 'Your server prices every new request and sends nothing. What it would have sent shows under Sent.'],
  live: ['Live', 'Real offers go out to buyers the moment a request you priced comes in.'],
};

function reqStatus(d) {
  const mode = d.settings.mode;
  const kinds = pricedKinds(d.settings);
  const priced = kinds.filter(([, rule]) => rulePriced(rule)).length;
  const auto = kinds.filter(([, rule]) => rule.auto && rulePriced(rule)).map(([name]) => name);
  const [title, text] = MODE_TEXT[mode] || MODE_TEXT.off;
  const button = (cls, value, label) => h('button', { type: 'button', class: cls, 'data-do': 'reqMode', 'data-value': value }, label);
  const big = (value, label) => h('div', {}, h('b', {}, value), h('small', {}, label));
  return h('section', { class: 'req-status' },
    h('div', { class: `state-card ${mode}` },
      h('div', { class: 'state-title' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('b', {}, title)),
      h('p', {}, text),
      h('div', { class: 'acts' },
        mode === 'off' ? [button('solid', 'simulate', 'Try it in Simulate'), button('line', 'live', 'Go Live')]
          : mode === 'simulate' ? [button('solid', 'live', 'Go Live'), button('line', 'off', 'Turn off')]
            : [button('line', 'simulate', 'Back to simulation'), button('line', 'off', 'Pause')])),
    reqAskLive ? h('div', { class: 'confirm' },
      h('p', {}, auto.length ? `Offers go out by themselves for ${auto.join(', ')}, at your prices.` : 'No kind of request has Auto on yet, so nothing goes out. Turn it on in Quick setup, step 5.'),
      h('div', { class: 'acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'reqLive' }, 'Turn Live on'), h('button', { type: 'button', class: 'line', 'data-do': 'reqLiveCancel' }, 'Cancel'))) : null,
    h('div', { class: 'big-numbers' },
      big(d.stats.seen - d.stats.spam, 'requests today'),
      big(mode === 'simulate' ? d.stats.simulated : d.stats.sent, mode === 'simulate' ? 'would send' : 'offers sent'),
      big(d.stats.won, 'won')),
    h('div', { class: 'setup-card' },
      h('b', {}, 'Your prices'),
      h('p', { class: priced ? 'quiet' : 'warn-text' }, `${priced} of ${kinds.length} kinds have a price · Auto on for ${auto.length}`),
      h('button', { type: 'button', class: priced ? 'line' : 'solid', 'data-do': 'reqSetup' }, priced ? 'Edit prices and rules' : 'Set your prices')),
    d.problem ? h('p', { class: 'note bad' }, d.problem) : null,
    reqHealth(d),
    h('p', { class: 'note', role: 'status' }, state.requests.note),
    h('p', { class: 'quiet how' }, h('b', {}, 'How it works: '),
      'Eldorado shows every seller the requests buyers post. Your server reads them every 10 seconds and prices them from your rules; in Live it sends the offer too. ',
      `${yourKinds(d.settings).join(', ')} always wait for you.`));
}

// ---------- quick setup ----------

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
  return h('div', { class: ready ? 'tile' : 'tile empty', 'data-key': 't' + name },
    h('div', { class: 'tile-head' }, h('b', {}, name), ready || own ? null : h('small', { class: 'warn-text' }, 'No price yet')),
    h('small', { class: 'quiet' }, KIND_NOTE[rule.kind] || ''),
    ruleEditor(name, rule),
    rule.kind === 'levels' ? h('button', { type: 'button', class: 'link', 'data-do': 'reqPairs', 'data-cat': name, 'aria-expanded': String(!!reqPairs && reqPairs.cat === name) },
      reqPairs && reqPairs.cat === name ? 'Close the full table' : own ? `Full table · ${plural(own, 'own price')}` : 'Full table: every from → to') : null,
    past.length ? h('small', { class: 'quiet sold' }, 'You sold: ' + past.slice(0, 3).map(x => x.text).join(' · ')) : null,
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
    h('div', { class: 'head' },
      h('div', {}, h('h2', {}, 'Quick setup'), h('p', { class: 'quiet' }, 'Five short questions. Nothing here is final: change any price later, or on a single request card.')),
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
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', 'data-rule': 'offerOnly', 'data-cat': '', checked: !!s.offerOnly }), 'Send the offer only, with no message'),
      s.offerOnly ? h('small', { class: 'quiet' }, 'Your versions are kept. Untick to send them again.') : [
        s.messages.map((m, i) => h('div', { class: 'msg-version', 'data-key': 'mv' + i },
          h('div', { class: 'msg-head' }, h('small', { class: 'quiet' }, `Version ${i + 1}`),
            s.messages.length > 1 ? h('button', { type: 'button', class: 'link', 'data-do': 'reqMsgDrop', 'data-i': i }, 'Remove') : null),
          h('textarea', { 'data-msg': i, rows: 2, maxlength: 500, 'aria-label': `Message version ${i + 1}`, placeholder: 'Hi {buyer}! I can do {request} for {price}, ready in {delivery}.' }, m),
          m.trim() ? h('div', { class: 'buyer-sees' }, h('small', {}, 'Buyer sees'), h('p', {}, sampleMessage(m, example))) : null)),
        s.messages.length < 5 ? h('button', { type: 'button', class: 'link add-version', 'data-do': 'reqMsgAdd' }, '+ Add a version') : null,
        h('div', { class: 'tokens' }, ['{buyer}', '{request}', '{from}', '{to}', '{price}', '{delivery}', '{game}'].map(t => h('button', { type: 'button', class: 'pill', 'data-do': 'reqToken', 'data-value': t, title: `Add to version ${reqMsgAt + 1}` }, t))),
        h('small', { class: 'quiet' }, '{buyer} is the buyer’s name, {request} what they asked, {from} and {to} their levels. A token goes into the version you last typed in. Leave every version empty to send no message.')]),

    step(4, 'Which requests do you answer?', 'Requests outside these never get an offer by themselves.',
      h('div', { class: 'chips' }, h('small', { class: 'quiet' }, 'Platforms'),
        ['PC', 'PlayStation', 'Xbox'].map(p => h('label', { class: 'chip' }, h('input', { type: 'checkbox', 'data-rule': 'platform', 'data-cat': '', 'data-value': p, checked: s.platforms.includes(p) }), p))),
      h('label', { class: 'one' }, 'Never offer under, $', h('input', { 'data-rule': 'minPrice', 'data-cat': '', value: s.minPrice, inputmode: 'decimal' })),
      h('label', { class: 'one' }, 'Never offer over, $', h('input', { 'data-rules': 'maxPrice', value: num0(s.rules.maxPrice), inputmode: 'decimal', placeholder: 'No limit' })),
      s.blocked.length ? h('div', { class: 'chips' }, h('small', { class: 'quiet' }, 'Blocked buyers'),
        s.blocked.map(b => h('button', { type: 'button', class: 'pill', 'data-do': 'reqUnblock', 'data-buyer': b, title: 'Unblock' }, b, ' ×'))) : null,
      methodsEditor(s.rules),
      rulesEditor(s.rules)),

    step(5, 'Which ones go out by themselves?', 'Only while Auto offers is Live, and only when the price is sure. A kind needs a price first.',
      h('div', { class: 'autos' }, kinds.map(([name, rule]) => {
        const ok = ruleReady(rule);
        return h('label', { class: ok ? 'switch' : 'switch off', title: ok ? '' : 'Set a price in step 1 first' },
          h('input', { type: 'checkbox', 'data-rule': 'auto', 'data-cat': name, checked: !!rule.auto && ok, disabled: !ok }), name);
      })),
      h('small', { class: 'quiet' }, `${yourKinds(s).join(', ')}: every request is different, so they wait for you on their card.`)),

    step(6, 'Try it before you save', 'Runs what is on this page over your last requests, as if Live were on. Nothing is sent or saved.',
      h('div', { class: 'try-acts' }, h('button', { type: 'button', class: 'solid', 'data-do': 'reqTry', disabled: !!state.requests.trying }, state.requests.trying ? 'Trying…' : 'Try on recent requests')),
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
  const box = (key, label) => h('label', { class: 'switch' }, h('input', { type: 'checkbox', 'data-rules': key, checked: !!r[key] }), label);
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
    h('small', { class: 'quiet' }, 'Split words with commas. With whole words, “elo” finds “my elo is 900” but not “elometer”. A buyer fact Eldorado does not give is never held against the buyer. Skipped requests wait under Skipped, and you can still answer them by hand.'));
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
        h('small', { class: 'quiet' }, own ? ` · ${plural(own, 'own price')}` : '')),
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
          h('span', { class: 'quiet' }, base == null ? 'no price' : `${dollars(Math.max(base, typedNumber(reqSetup.minPrice) || 0))} · ${deliveryLabel(auto)}`),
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
      h('small', { class: 'quiet' }, ' · ChatGPT or any AI. Nothing is saved until you click Save.')),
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
      h('b', {}, r.category, r.basis ? h('span', { class: 'quiet' }, ` · ${r.basis}`) : null),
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

// Quick setup as the server takes it, or null with reqSetupError set.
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
  if (!state.hub) {
    return h('div', { class: 'empty setup' },
      h('h2', {}, 'Requests need your server'),
      h('p', {}, 'Settings, Eldorado key, Shared server.'),
      h('button', { type: 'button', class: 'solid', 'data-do': 'settings' }, 'Open Settings'));
  }
  const d = reqData();
  if (!d) return h('p', { class: 'empty' }, (state.requests && state.requests.note) || 'Reading requests from your server.');
  if (reqSetup) return h('div', { class: 'req-setup-page scroll' }, reqSetupPanel());
  const all = d.requests;
  const list = reqList();
  const show = REQ_SHOWS.find(s => s[0] === reqShown) || REQ_SHOWS[0];
  const body = reqView === 'stats' ? h('div', { class: 'scroll req-report' }, reqStatsView(d))
    : reqView === 'losing' ? h('div', { class: 'scroll req-report' }, reqLosingView(d))
      : [
        h('div', { class: 'req-filters', role: 'tablist', 'aria-label': 'Show requests' }, REQ_SHOWS.map(([key, label, test]) => {
          const n = all.filter(test).length;
          if (!n && key !== reqShown && !['open', 'all'].includes(key)) return null;   // an empty status stays out of the way
          return h('button', { type: 'button', role: 'tab', class: key === reqShown ? 'fchip on' : key === 'failed' || key === 'setup' ? 'fchip warn' : 'fchip', 'aria-selected': String(key === reqShown), 'data-do': 'reqShown', 'data-value': key },
            label, key === 'all' ? null : h('span', { class: 'n' }, String(n)));
        })),
        h('p', { class: 'req-explain quiet' }, show[3]),
        list.length ? h('div', { class: 'scroll reqs' }, list.map(reqCard))
          : h('p', { class: 'empty' }, reqShown === 'open' ? 'Nothing waiting. New requests show up here within seconds.' : 'Nothing here.'),
      ];
  return h('div', { class: 'work req-work' },
    h('aside', { class: 'req-side scroll', 'aria-label': 'Auto offers' }, reqStatus(d)),
    h('div', { class: 'list req-main' },
      h('div', { class: 'bar' },
        segment('Requests view', [['feed', 'Requests'], ['stats', 'Stats'], ['losing', 'Why am I losing?']], reqView, 'reqView'),
        reqStrip(d)),
      body));
}

// The desk at a glance, in the bar over the feed: mode, how many kinds go out by themselves, the server, and
// anything waiting on you.
function reqStrip(d) {
  const mode = d.settings.mode;
  const auto = pricedKinds(d.settings).filter(([, rule]) => rule.auto && rulePriced(rule)).length;
  const hl = d.health || {};
  const bad = hl.errors > 0 || hl.holding;
  const needs = d.requests.filter(reqNeedsPrice).length;
  const failed = d.requests.filter(r => reqFailed(r) && r.state === 'Active').length;
  const chip = (cls, text, title) => h('span', { class: 'schip ' + cls, title: title || '' }, text);
  return h('div', { class: 'req-strip' },
    chip(mode, (MODE_TEXT[mode] || MODE_TEXT.off)[0], (MODE_TEXT[mode] || MODE_TEXT.off)[1]),
    chip(auto ? 'on' : '', `Auto: ${plural(auto, 'kind')}`, 'Kinds of request that go out by themselves in Live'),
    chip(bad ? 'warn' : 'on', bad ? 'Server: trouble' : 'Server: working'),
    needs ? chip('warn', `Needs a price: ${needs}`) : null,
    failed ? chip('warn', `Failed: ${failed}`) : null,
    h('span', { class: 'quiet checked' }, d.checked ? `Checked ${ago(Date.parse(d.checked))} ago` : 'First check is running'));
}

// ---------- stats ----------

const pctText = v => (v == null ? '–' : `${v}%`);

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
  request: [e => `${e.game} · ${e.category}`, 'text'],
  yours: [e => e.price != null ? Number(e.price) : null],
  winner: [e => e.winner && e.winner.price != null ? Number(e.winner.price) : null],
  seller: [e => (e.winner || {}).seller, 'text'],
};

function reqStatsView(d) {
  const rp = d.report;
  if (!rp) return h('p', { class: 'empty' }, 'Stats need SellerDesk 1.15 on your server too.');
  const waiting = d.requests.filter(r => reqToAnswer(r) && (r.quote || {}).price != null).length;
  const line = (label, value, cls) => h('div', { class: 'srow' }, h('span', {}, label), h('b', { class: cls || '' }, value));
  const card = (title, sub, p) => h('section', { class: 'stat-card' },
    h('small', { class: 'k' }, title), h('small', { class: 'quiet' }, sub || ' '),   // keeps the big numbers in line
    h('b', { class: 'big' }, String(p.offers)), h('small', { class: 'k' }, 'offers sent'),
    h('div', { class: 'srows' },
      line('Requests seen', String(p.seen)),
      line('Sent by itself', String(p.auto)),
      line('Sent by you', String(p.byYou)),
      line('Needed a price', String(p.noPrice), p.noPrice ? 'warn-text' : ''),
      line('Skipped by your rules', String(p.rule)),
      line('Send failures', String(p.failed), p.failed ? 'warn-text' : ''),
      line('Won', String(p.won), 'up-text'),
      line('Win rate', pctText(p.losing.winRate)),
      line('Sold', dollars(p.sold), 'up-text')));
  const kinds = rp.periods['90'].byKind || [];
  const since = rp.since && rp.since > reqNow() - 89 * 86400 ? new Date(rp.since * 1000) : null;
  return [
    h('div', { class: 'report-head' }, h('div', {},
      h('h2', {}, 'Stats'),
      h('p', { class: 'quiet' }, 'How your requests went: what came in, what went out, and what sold. Offers you sent on the site count too.')),
      waiting ? h('button', { type: 'button', class: 'line', 'data-do': 'reqShowOpen' }, `${plural(waiting, 'request')} waiting for a click`) : null),
    h('div', { class: 'stat-cards' },
      card('Today', `Starts again at midnight, in ${untilMidnight()}`, rp.periods.today),
      card('Last 7 days', '', rp.periods['7']),
      card('Last 90 days', since ? `Counting since ${since.toLocaleDateString()}` : '', rp.periods['90'])),
    kinds.length ? h('section', { class: 'report-table' },
      h('h3', {}, 'By kind of request, last 90 days'),
      h('table', { class: 'plain' },
        h('thead', {}, h('tr', {}, [['kind', 'Kind'], ['game', 'Game'], ['offers', 'Offers'], ['won', 'Won'], ['rate', 'Win rate'], ['sold', 'Sold']]
          .map(([col, t]) => sortHead('reqKinds', REQ_KIND_COLS, col, t, REQ_KIND_COLS[col][1] ? null : { class: 'num' })))),
        h('tbody', {}, sortRows('reqKinds', kinds, REQ_KIND_COLS).map(k => h('tr', {},
          h('td', {}, k.kind), h('td', { class: 'quiet' }, k.game), h('td', { class: 'num' }, String(k.offers)), h('td', { class: 'num' }, String(k.won)),
          h('td', { class: 'num' }, k.offers ? `${Math.round(k.won / k.offers * 100)}%` : '–'), h('td', { class: 'num up-text' }, dollars(k.sold))))))) : null,
  ];
}

// ---------- why am I losing? ----------

// When a buyer picks someone else, Eldorado shows you the offer that won. Your server keeps those for 90 days
// and puts the winner's price next to yours.
function reqLosingView(d) {
  const rp = d.report;
  if (!rp) return h('p', { class: 'empty' }, '“Why am I losing?” needs SellerDesk 1.15 on your server too.');
  const L = rp.periods[reqLosingDays].losing;
  const start = reqNow() - Number(reqLosingDays) * 86400;
  const rows = (rp.lost || []).filter(e => (e.closed || 0) >= start);
  const big = (value, label) => h('div', {}, h('b', {}, value), h('small', {}, label));
  let said;
  if (!L.lost) said = L.won ? 'You haven’t lost one in this time. Nothing to fix here.' : 'No offer of yours has closed in this time yet.';
  else if (!L.priced) said = 'Your own price shows on offers your server saw go out. The ones lost so far had none, so only the winners are listed.';
  else if (L.above) said = `When you lose, you’re usually ${Math.round(L.over)}% more expensive than the winner (${L.above} of ${L.priced} lost offers were above the winning price).`;
  else said = `When you lose, it isn’t the price: you were at or under the winner on all ${L.priced} lost offers with a known price. Reviews and delivery time decide those.`;
  return [
    h('div', { class: 'report-head' }, h('div', {},
      h('h2', {}, 'Why am I losing?'),
      h('p', { class: 'quiet' }, 'When a buyer picks another seller, Eldorado shows you the offer that won. Your server reads it after the request closes and puts the winning price next to yours. Only your own offers are used.')),
      segment('Period', [['7', '7 days'], ['30', '30 days'], ['90', '90 days']], reqLosingDays, 'reqLosingDays')),
    h('div', { class: 'big-numbers lose-numbers' },
      big(pctText(L.winRate), 'win rate'), big(String(L.won), 'sold'), big(String(L.lost), 'lost to another seller')),
    h('p', { class: 'insight' }, said),
    L.rivals && L.rivals.length ? h('p', { class: 'quiet rivals' }, 'Beaten most by ', L.rivals.map((r, i) => [i ? ', ' : '', h('b', {}, r.seller), ` (${r.wins})`]), '.') : null,
    rows.length ? h('section', { class: 'report-table' },
      h('table', { class: 'plain lose' },
        h('thead', {}, h('tr', {}, [['request', 'Request'], ['yours', 'Your offer'], ['winner', 'Winning offer'], ['seller', 'Seller']]
          .map(([col, t]) => sortHead('reqLost', REQ_LOST_COLS, col, t, REQ_LOST_COLS[col][1] ? null : { class: 'num' })))),
        h('tbody', {}, sortRows('reqLost', rows, REQ_LOST_COLS).map(e => {
          const w = e.winner || {};
          return h('tr', { 'data-key': 'l' + e.id },
            h('td', {}, h('span', {}, `${e.game} · ${e.category}`), e.basis ? h('small', { class: 'quiet' }, ` · ${e.basis.replace(/^levels /, '')}`) : null),
            h('td', { class: 'num' }, e.price != null ? [dollars(Number(e.price)), ' ', overText(Number(e.price), Number(w.price))] : h('span', { class: 'quiet' }, '–')),
            h('td', { class: 'num' }, w.price != null ? h('b', {}, dollars(Number(w.price))) : '–', w.delivery ? h('small', { class: 'quiet' }, ` · ${deliveryLabel(w.delivery)}`) : null),
            h('td', {}, w.seller || h('span', { class: 'quiet' }, 'not known'), w.reviews != null ? h('small', { class: 'quiet' }, ` · ${plural(w.reviews, 'review')}`) : null));
        })))) : null,
    L.above ? h('div', { class: 'report-acts' }, h('button', { type: 'button', class: 'line', 'data-do': 'reqSetup' }, 'Edit prices and rules')) : null,
  ];
}

function reqRuleOf(cat) { return cat ? reqSetup.categories[cat] : reqSetup; }

Object.assign(CLICKS, {
  reqShown(target) {
    reqShown = target.dataset.value;
    draw();
  },
  reqMode(target) {
    const mode = target.dataset.value;
    if (mode === 'live' && reqData().settings.mode !== 'live') {
      reqAskLive = true;
      draw();
      return;
    }
    reqAskLive = false;
    send('reqSettings', { settings: { mode } });
  },
  reqLive() {
    reqAskLive = false;
    send('reqSettings', { settings: { mode: 'live' } });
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
  reqHow(target) {
    const id = target.dataset.id;
    if (reqHow.has(id)) reqHow.delete(id); else reqHow.add(id);
    draw();
  },
  reqEdit(target) {
    reqEditing = reqEditing === target.dataset.id ? '' : target.dataset.id;
    draw();
  },
  reqEditCancel() {
    if (reqEditing) delete reqDraft[reqEditing];
    reqEditing = '';
    draw();
  },
  reqSend(target) {
    const r = reqData().requests.find(x => x.id === target.dataset.id);
    if (!r) return;
    const base = reqDefaults(r);
    const draft = target.dataset.quick ? {} : reqDraft[r.id] || {};
    send('reqOffer', { id: r.id, price: draft.price !== undefined ? draft.price : base.price, delivery: draft.delivery !== undefined ? draft.delivery : base.delivery });
    delete reqDraft[r.id];
    reqEditing = '';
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
    if (reqEditing === target.dataset.id) reqEditing = '';
    send('reqSkip', { id: target.dataset.id, skipped: target.dataset.skipped });
  },
});

// Typing in a request card or in Quick setup only changes the local draft; Save or Send sends it.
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
  if (!target) return;
  const action = target.dataset.do;
  if (CLICKS[action]) CLICKS[action](target);
  else send(action, { id: selected });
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
  } else if (node.dataset.fin === 'giveOther') {
    if (node.value) CLICKS.quickAssign({ dataset: { order: node.dataset.order, person: node.value } });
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

// To assign by keyboard: up and down move between orders, 1 to 5 give the picked one to that button's person.
function financeKey(key) {
  const list = financeOrders();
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
  const o = list[at];
  if (!o) return;
  const ranked = rankedPeople(o).ranked;
  const shown = ranked.length > chipCount() + 1 ? chipCount() : ranked.length;
  const n = Number(key);
  if (n <= shown) CLICKS.quickAssign({ dataset: { order: o.id, person: ranked[n - 1].id } });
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
  } else if (tab === 'finance' && financeShown === 'open' && !typing && !event.ctrlKey && !event.altKey
    && financePick && financePick.kind === 'order' && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || /^[1-9]$/.test(event.key))) {
    event.preventDefault();
    financeKey(event.key);
  } else if (event.ctrlKey && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    if (tab !== 'offers' && tab !== 'orders') {
      tab = 'offers';
      draw();
    }
    const box = document.getElementById(tab === 'orders' ? 'orderFilter' : 'filter');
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
  } else if (event.key === 'Escape' && drag) {
    drag = null;
    draw();
  } else if (event.key === 'Escape') {
    editing = null;
    // Esc drops an offer's unsent change only on Offers, from its row or its price and stock boxes.
    // Elsewhere it just leaves the box: Esc in a Finance note once threw away a refused price change.
    if (field || (tab === 'offers' && node.tagName === 'TR' && node.dataset.id)) send('cancel', { id: field ? rowOf(node) : selected });
    if (typing) node.blur();
  } else if (event.key === 'Enter' && node.tagName === 'TR' && node.dataset.id) {
    selected = node.dataset.id;
    draw();
    const box = node.querySelector('[data-edit=price]');
    if (box) box.focus();
  } else if (tab === 'offers' && !typing && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    moveSelection(event.key);
  }
});

window.managerState = next => {
  state = next;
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
