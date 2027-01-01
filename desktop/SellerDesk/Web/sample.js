'use strict';
// Made-up offers for reviewing the dashboard in a plain browser: open index.html#dark or #light.
(function () {
  const art = (a, b) => 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/></svg>`);
  const cutout = c => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><path d="M24 74 62 22l42 30-14 50-46 6z" fill="${c}"/><path d="M62 22l4 44 38-14M66 66 44 108M66 66 24 74" stroke="#0006" stroke-width="5" fill="none"/></svg>`);
  const rivals = price => [
    { place: 1, seller: 'QuickLoot', price: (price * 1.2).toFixed(2), delivers: '3 min', score: '100%', ratings: '22,667', you: false },
    { place: 2, seller: 'NorthVault', price: (price * 0.9).toFixed(2), delivers: '5 min', score: '99.8%', ratings: '9,120', you: false },
    { place: 3, seller: 'ArcDepot', price: price.toFixed(2), delivers: '4 min', score: '99.5%', ratings: '4,312', you: false },
    { place: 31, seller: 'You', price: price.toFixed(2), delivers: '11 min', score: '100%', ratings: '312', you: true },
  ];
  const offer = (id, title, kind, site, move, place, total, lowest, price, stock, sold, a, b, stateText = 'Active', units = sold * 7) => {
    const prices = Array.from({ length: 50 }, (_, i) => +(lowest + (price * 1.4 - lowest) * i / 49).toFixed(4));
    const cheaper = prices.filter(p => p < price).length;
    const gap = site - 24;
    const listed = stateText === 'Active';
    return {
      id, title, kind, game: 'Arc Raiders', gameId: '319', category: 'CustomItem', delivery: 'Minute20', sold, soldUnits: units, stockLive: stock, askOpen: false, cheaperCount: cheaper,
      gaps: listed ? { deliveryYou: '11 min', deliveryTop: '4 min', deliveryBehind: gap > 0, ratingsYou: '312', ratingsTop: '9,120', ratingsBehind: gap > 0, priceTop: (price * 1.1).toFixed(2), priceBehind: false } : null,
      site: listed ? site : null, move: listed ? move : 0, rank: `${place} of ${total}`, lowest, lowestText: lowest.toFixed(2), livePrice: price,
      priceDraft: price.toFixed(2), stockDraft: String(stock), currency: 'USD', listed, stateText, canToggle: stateText !== 'Closed', toggleText: listed ? 'Pause offer' : 'Resume offer',
      cheaper: cheaper ? `${cheaper} cheaper` : 'Nobody cheaper', picture: art(a, b), largePicture: art(a, b), note: '', needsConfirm: false, showUndo: false,
      pendingPrice: false, pendingStock: false, rivals: listed ? rivals(price) : [],
      insight: !listed ? '' : gap > 0 ? `${gap} places from page 1, with ${cheaper} sellers cheaper than you.` : 'Buyers see this offer on page 1.',
    };
  };
  const now = Date.now();
  const order = (id, title, buyer, quantity, total, state, minutes, extra) => Object.assign({
    id, title, buyer, quantity, total, state, open: state === 'Paid' || state === 'Disputed', placed: now - 3600000, window: 1200,
    each: (v => v >= 0.01 ? v.toFixed(2) : String(+v.toFixed(5)))(parseFloat(total) / quantity),
    deadline: state === 'Paid' ? now / 1000 + minutes * 60 : null, took: '', review: '', dispute: '', note: '',
  }, extra);
  const daily = Array.from({ length: 30 }, (_, i) => {
    const count = [0, 1, 0, 2, 3, 1, 0, 0, 2, 1][i % 10];
    return { day: `Oct ${i + 1}`, amount: +(count * (3.5 + i % 4)).toFixed(2), count };
  });
  const theme = (location.hash || '#dark').slice(1);
  const quiet = location.search.includes('quiet');
  const state = {
    theme, alarms: true, ring: true, sort: 'attention', problem: null, offline: false,
    checked: now - 12000, siteChecked: now - 95000,
    order: quiet ? null : {
      id: 'demo', title: '13,500 V-Bucks top up', price: '64.90 USD', more: '', link: 'https://www.eldorado.gg/',
      deadline: now / 1000 + 480, window: 1200,
    },
    offers: [
      offer('1', 'Copper Coil', 'Recyclables, Copper Coil', 180, -14, 45, 271, 0.01, 0.09, 120, 6, '#7a4dff', '#ffb514'),
      offer('2', 'Rusted Gear', 'Materials, Rusted Gear', 67, -2, 1, 88, 0.05, 0.05, 40, 0, '#00b7c3', '#0b3d91'),
      offer('3', 'Scrap Plate', 'Materials, Scrap Plate', 31, -5, 6, 74, 0.05, 0.08, 210, 2, '#ff6a3d', '#5e1b0b'),
      offer('4', 'Arc Cell', 'Gear, Arc Cell', 44, 0, 13, 92, 0.12, 0.22, 0, 11, '#6d7bff', '#1a1f5e'),
      offer('5', 'Plasma Core', 'Materials, Plasma Core', 7, 3, 4, 96, 0.31, 0.42, 18, 4, '#e3008c', '#3a0b5e'),
      offer('6', 'Night Visor', 'Gear, Night Visor', 2, 0, 1, 41, 1.9, 1.9, 6, 9, '#a4c400', '#14532d'),
      offer('7', 'Heavy Fuze', 'Gear, Heavy Fuze', 12, 0, 9, 120, 0.07, 0.11, 64, 3, '#ffd166', '#7a4a00'),
      offer('8', 'Sun Shard', 'Materials, Sun Shard', 5, 0, 2, 33, 3.1, 3.2, 12, 1, '#ff9a3d', '#7a1b4a'),
      { ...offer('9', 'Arc Raiders Coins', 'Currency', 4, 0, 4, 147, 6, 6.93, 2, 14, '#000', '#000'), unit: '1M', picture: '', largePicture: '', category: 'Currency' },
      offer('10', 'Old Bundle', 'Gear, Old Bundle', 0, 0, 0, 0, 1, 1.4, 3, 0, '#555', '#222', 'Paused'),
      offer('11', 'Season Pass', 'Gear, Season Pass', 0, 0, 0, 0, 1, 2.2, 0, 5, '#444', '#111', 'Closed'),
      offer('12', 'Ember Blade', 'Weapons, Ember Blade', 0, 0, 0, 0, 1, 5.4, 0, 9, '#d64', '#411', 'Closed', 60),
    ],
    orders: [
      order('o1', 'Plasma Core', 'marko_77', 12, '5.04 USD', 'Paid', 9),
      order('o2', 'Arc Raiders Coins', 'lunatrade', 2000, '11.80 USD', 'Disputed', 0, { dispute: 'Item not received' }),
      order('o3', 'Heavy Fuze', 'sora', 3, '0.33 USD', 'Received', 0, { took: '4 min', review: 'Positive' }),
      order('o4', 'Night Visor', 'dex', 1, '1.90 USD', 'Canceled', 0),
      order('o5', 'Arc Cell', 'hana', 5, '1.10 USD', 'Completed', 0, { took: '12 min', review: 'Negative' }),
      order('o6', 'Custom Request | 40 herbals, any rarity, delivered in one trade | PC', 'rio_k', 1, '6.93 USD', 'Received', 0, { took: '9 min', review: 'Positive' }),
      order('o8', 'Copper Coil', 'marko_77', 4, '0.88 USD', 'Delivered', 0),
      order('o9', 'Ember Blade', 'kite', 1, '5.40 USD', 'Delivered', 0),
      order('o7', 'Power Leveling | 1 → 75 | 10 turbine | Xbox', 'pax', 1, '7.00 USD', 'Completed', 0, { asked: [['Current level', '1'], ['Desired level', '75'], ['Platform', 'Xbox'], ['Completion Method', 'Solo'], ['Provide any additional information', '10 turbine']] }),
    ],
    notices: quiet ? [] : [{ id: 'n1', title: 'A buyer messaged you', text: 'Copper Coil, marko_77', link: '/dashboard/orders/sold' }],
    sales: {
      days: 30, ready: true, count: 41, amount: 318.4, earlierAmount: 251.1, earlierCount: 33, clearing: 96.2, clearingCount: 12, cleared: 222.2, fees: 11.9, net: 210.3, daily,
      kinds: [{ name: 'Coins', count: 19, amount: 240.1 }, { name: 'Items', count: 22, amount: 78.3 }],
    },
    best: [
      { title: 'Coins', orders: 19, units: 38000, amount: '240.10', currency: 'USD', last: now - 864e5, offer: '9', why: '' },
      { title: 'Ember Blade', orders: 3, units: 3, amount: '16.40', currency: 'USD', last: now - 3 * 864e5, offer: '', why: 'Not listed' },
      { title: 'Arc Cell', orders: 2, units: 4, amount: '5.25', currency: 'USD', last: now - 5 * 864e5, offer: '4', why: 'Out of stock' },
    ],
    back: [
      { title: 'Ember Blade', orders: 3, units: 3, amount: '16.40', currency: 'USD', last: now - 3 * 864e5, offer: '', why: 'Not listed' },
      { title: 'Arc Cell', orders: 2, units: 4, amount: '5.25', currency: 'USD', last: now - 5 * 864e5, offer: '4', why: 'Out of stock' },
    ],
    insights: {
      days: 30, sold: 41, lostAmount: 18.6, lostCount: 4, typical: '17 min', promise: '30 min', over: 5, buyers: 36, again: 5, good: 27, bad: 1, unreviewed: 13,
      hours: Array.from({ length: 24 }, (_, hour) => ({ hour, sold: [1, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 2, 3, 4, 3, 2, 3, 4, 5, 3, 2, 1, 1, 1][hour], late: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0][hour] })),
      moves: [
        { key: 'late', kind: 'fix', title: 'Late orders cost you $18.60', text: 'Eldorado cancelled 4 orders because delivery missed the promise. 3 of 4 came in between 18:00 and 00:00. A longer promise, or pausing offers while you\u2019re away, stops this.', offer: '' },
        { key: 'raise9', kind: 'price', title: 'Arc Raiders Coins: room to raise', text: 'You\u2019re the only seller at 6.93 and the next is at 7.60. 7.59 still keeps you cheapest. At the last 30 days\u2019 sales that\u2019s about $22.80 more, if sales hold.', offer: '9' },
        { key: 'low4', kind: 'stock', title: 'Night Visor: running low', text: '6 left and 40 sold in 30 days, so about 5 days of stock at this pace.', offer: '6' },
        { key: 'idle', kind: 'note', title: '4 of 9 live offers sold nothing', text: 'Coins brought in 75% of your sales in 30 days. Ideas, Market shows what other sellers are moving, if you want to swap the quiet ones.', offer: '' },
      ],
      changes: [{ key: 'c1', offer: '7', title: 'Heavy Fuze', day: '2 Nov', from: '0.05', to: '0.04', up: false, placeBefore: 92, placeNow: 71, soldBefore: 1, soldAfter: 4, daysAfter: 4, early: false }, { key: 'c2', offer: '1', title: 'Copper Coil', day: '5 Nov', from: '0.08', to: '0.09', up: true, placeBefore: 170, placeNow: 180, soldBefore: 0, soldAfter: 0, daysAfter: 1, early: true }],
      market: {
        sweeps: 34, since: '6 Nov', early: true, seen: 1500, total: 55383,
        rows: [
          { key: 'a', name: 'Mechanical Components', kind: 'Materials', per: 500, picture: art('#7a4dff', '#1a1f5e'), drops: 9, movers: 6, low: '0.03', soldAt: '0.05', topSeller: 'marko_77', topPrice: '0.04', topSales: 4, topLink: '/arc-raiders-items/oi/a1', offer: '', yours: '', above: false },
          { key: 'b', name: 'Herbal Bandage', kind: 'Quick Use', picture: art('#00b7c3', '#0b3d91'), drops: 7, movers: 5, low: '0.05', soldAt: '0.09', topSeller: 'a_very_long_seller_name_here', topPrice: '0.08', topSales: 3, topLink: '/arc-raiders-items/oi/b1', offer: '', yours: '', above: false },
          { key: 'c', name: 'Heavy Fuze Grenade', kind: 'Quick Use', picture: art('#ffd166', '#7a4a00'), drops: 5, movers: 3, low: '0.04', soldAt: '0.06', topSeller: 'sora', topPrice: '0.05', topSales: 2, topLink: '/arc-raiders-items/oi/c1', offer: '7', yours: '0.11', above: true },
          { key: 'd', name: 'Shield Recharger', picture: '', drops: 3, movers: 2, low: '0.12', soldAt: '', topSeller: '', topPrice: '', topSales: 0, topLink: '', offer: '', yours: '', above: false },
        ],
      },
    },
    bulkNote: '', bulkBusy: false,
    hub: !location.search.includes('nohub'),
    version: '1.6.2',
    update: location.search.includes('update') ? { version: '1.6.3', percent: null, starting: false, problem: '', notes: ['Market prices now account for bundle sizes.', 'Offers: drag your mark on the sales line to try a price.'] } : null,
    yourSales: {
      1: { top: 0.06, last: 0.06, lastDay: '12 Nov', orders: 7, units: 9, rungs: [{ price: 0.12, orders: 0, units: 0, days: 3 }, { price: 0.09, orders: 0, units: 0, days: 2 }, { price: 0.06, orders: 5, units: 6, days: 4 }, { price: 0.05, orders: 2, units: 3, days: 1 }] },
      3: { top: 0.11, last: 0.08, lastDay: '11 Nov', orders: 4, units: 4, rungs: [{ price: 0.11, orders: 1, units: 1, days: 1 }, { price: 0.08, orders: 3, units: 3, days: 5 }] },
      5: { top: null, last: null, lastDay: '', orders: 0, units: 0, rungs: [{ price: 0.42, orders: 0, units: 0, days: 6 }] },
      7: { top: 0.11, last: 0.11, lastDay: '13 Nov', orders: 3, units: 3, rungs: [{ price: 0.11, orders: 3, units: 3, days: 7 }] },
    },
    pricing: {
      1: { low: 0.01, sales: 14, soldAt: 0.06, average: 0.064, from: 0.04, to: 0.09, topPrice: 0.05, topSeller: 'QuickLoot', topSales: 6, topLink: '/x/oi/1', units: 22000, size: 100, sizeYours: false, listed: [0.01, 0.03, 0.04, 0.05, 0.05, 0.06, 0.07, 0.08, 0.09, 0.12], verdict: 'fair', suggest: 0.06, advice: 'You’re inside the range most sales happened in, 0.04 to 0.09.' },
      3: { low: 0.05, sales: 9, soldAt: 0.22, average: 0.21, from: 0.15, to: 0.3, topPrice: 0.2, topSeller: 'ArcDepot', topSales: 4, topLink: '/x/oi/3', units: 60, size: 1, sizeYours: false, listed: [0.05, 0.12, 0.18, 0.2, 0.25], verdict: 'low', suggest: 0.22, advice: 'Most sales happened between 0.15 and 0.30, and you’re below all of that. 0.22 sits in the middle of them.' },
      7: { low: 0.07, sales: 2, soldAt: 0.06, average: 0.06, from: 0.05, to: 0.06, topPrice: 0.05, topSeller: 'sora', topSales: 2, topLink: '/x/oi/7', units: 5, size: 50, sizeYours: true, listed: [0.07], verdict: 'few', advice: 'Only 2 sales seen this week, too few to suggest a price.' },
      5: { low: 0.31, sales: 0 },
    },
    customers: {
      days: 90, buyers: 36, repeat: 5, repeatShare: 31, average: 7.76, gap: '4.5 days', newThisWeek: 6,
      grid: Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, hr) => Math.max(0, Math.round((hr < 5 ? 4 : hr > 18 ? 3 : 1) + Math.sin(d + hr) * 2)))),
      top: [
        { name: 'lunatrade', orders: 6, units: 12000, spent: 70.8, first: now - 60 * 864e5, last: now - 864e5, items: ['Arc Raiders Coins'], problems: ['1 dispute'], every: '9 days' },
        { name: 'marko_77', orders: 4, units: 40, spent: 18.2, first: now - 30 * 864e5, last: now - 2 * 864e5, items: ['Plasma Core', 'Copper Coil'], problems: [], every: '6 days' },
        { name: 'sora', orders: 1, units: 3, spent: 0.33, first: now - 5 * 864e5, last: now - 5 * 864e5, items: ['Heavy Fuze'], problems: [], every: '' },
      ],
      trouble: [{ name: 'hana', orders: 1, units: 5, spent: 1.1, first: now - 9 * 864e5, last: now - 9 * 864e5, items: ['Arc Cell'], problems: ['1 bad review'], every: '' }],
      pairs: [{ a: 'Copper Coil', b: 'Plasma Core', buyers: 3 }, { a: 'Arc Cell', b: 'Night Visor', buyers: 2 }],
    },
    stock: { ready: true, off: false, pictures: { 'Copper Coil': cutout('#c98d4f'), 'Motion Core': cutout('#7fb4d6'), 'Plasma Core': cutout('#b18be0'), 'Pulse Grenade': cutout('#d6c37f'), 'Workshop Blueprint': cutout('#dfe8f5'), Bandage: cutout('#d98f8f') }, note: '', noteFor: '', busy: false, reportNote: '', report: {
      from: Date.now() / 1000 - 8 * 3600, to: Date.now() / 1000, first: Date.now() / 1000 - 30 * 3600,
      all: { label: 'All', coins: 41200, changes: 9, gainedValue: 186400, lostValue: 52300, netValue: 175300, items: [
        { title: 'Pressure Regulator', gained: 12, lost: 0, net: 12, value: 5000, netValue: 60000 },
        { title: 'Motion Core', gained: 64, lost: 0, net: 64, value: 1000, netValue: 64000 },
        { title: 'Plasma Core', gained: 0, lost: 14, net: -14, value: 2500, netValue: -35000 },
        { title: 'Copper Coil', gained: 312, lost: 0, net: 312, value: 200, netValue: 62400 },
        { title: 'Bandage', gained: 0, lost: 46, net: -46, value: 250, netValue: -11500 } ] },
      accounts: [
        { label: 'Main', coins: 30000, changes: 5, gainedValue: 124000, lostValue: 35000, netValue: 119000, items: [
          { title: 'Motion Core', gained: 64, lost: 0, net: 64, value: 1000, netValue: 64000 },
          { title: 'Pressure Regulator', gained: 12, lost: 0, net: 12, value: 5000, netValue: 60000 },
          { title: 'Plasma Core', gained: 0, lost: 14, net: -14, value: 2500, netValue: -35000 } ] },
        { label: 'Alt', coins: 11200, changes: 3, gainedValue: 62400, lostValue: 17300, netValue: 56300, items: [
          { title: 'Copper Coil', gained: 330, lost: 18, net: 312, value: 200, netValue: 62400 },
          { title: 'Bandage', gained: 0, lost: 46, net: -46, value: 250, netValue: -11500 } ] },
        { label: 'Farm', coins: 0, changes: 1, gainedValue: 0, lostValue: 0, netValue: 0, items: [] } ] },
      data: {
      accounts: [{ label: 'Main', updated: Date.now() / 1000 - 12 * 60, items: 93 }, { label: 'Alt', updated: Date.now() / 1000 - 14 * 60, items: 133 }, { label: 'Farm', updated: Date.now() / 1000 - 9 * 3600, items: 92 }],
      offers: [
        { offerId: '5', title: 'Plasma Core x1 | Sample Materials | Fast Delivery', item: 'Plasma Core', state: 'Active', listed: 40, pack: 1, real: 26, free: { Main: 18, Alt: 8, Farm: 0 }, linked: false, matched: true, over: true, picture: '' },
        { offerId: '6', title: 'Copper Coil x10 | Sample Materials | Fast Delivery', item: 'Copper Coil', state: 'Active', listed: 12, pack: 10, real: 31, free: { Main: 120, Alt: 95, Farm: 101 }, linked: false, matched: true, over: false, picture: '' },
        { offerId: '7', title: 'Night Visor x1 | Sample Gear | Fast Delivery', item: 'Night Visor', state: 'Active', listed: 3, pack: 1, real: 4, free: { Main: 0, Alt: 1, Farm: 3 }, make: { Main: 0, Alt: 0, Farm: 0 }, from: { held: 4, buy: 0, craft: 0 }, linked: true, linkedTo: ['Night Visor II'], matched: true, over: false, picture: '' },
        { offerId: '9', title: 'Pulse Grenade x3 | Sample Gear | Fast Delivery', item: 'Pulse Grenade', state: 'Active', listed: 4, pack: 3, real: 5, free: { Main: 2, Alt: 0, Farm: 0 }, make: { Main: 9, Alt: 4, Farm: 0 }, from: { held: 2, buy: 0, craft: 13 }, linked: false, matched: true, over: false, picture: '' },
        { offerId: '10', title: 'Light Barrier x1 | Sample Gear | Fast Delivery', item: 'Light Barrier', state: 'Active', listed: 6, pack: 1, real: 7, free: { Main: 0, Alt: 0, Farm: 0 }, make: { Main: 3, Alt: 4, Farm: 0 }, from: { held: 0, buy: 0, craft: 7 }, linked: false, matched: true, over: false, picture: '' },
        { offerId: '11', title: 'Field Charger x5 | Sample Gear | Fast Delivery', item: 'Field Charger', state: 'Active', listed: 9500, pack: 5, real: 48, free: { Main: 3, Alt: 0, Farm: 0 }, make: { Main: 160, Alt: 80, Farm: 0 }, from: { held: 3, buy: 240, craft: 0 }, unlimited: true, linked: false, matched: true, over: false, picture: '' },
        { offerId: '8', title: 'Amplified Arc Rifle | Sample Weapons | Fast Delivery', item: 'Weapons', state: 'Active', listed: 2, pack: 1, real: null, free: {}, linked: false, matched: false, over: false, picture: '' },
      ],
      items: [
        ['Copper Coil', 200, { Main: 120, Alt: 95, Farm: 101 }, ['6']], ['Motion Core', 1000, { Main: 82, Alt: 7, Farm: 21 }, []], ['Plasma Core', 2500, { Main: 18, Alt: 8 }, ['5']],
        ['Pressure Regulator', 5000, { Main: 23 }, []], ['Arc Cell', 640, { Alt: 9, Farm: 6 }, ['12']], ['Night Visor II', 3000, { Alt: 1, Farm: 3 }, ['7']], ['Field Charger', 520, { Main: 3 }, ['11']],
        ['Pulse Grenade', 550, { Main: 2 }, ['9']], ['Workshop Blueprint With A Very Long Item Name Indeed', 5000, { Farm: 1 }, []], ['Light Barrier', 900, {}, ['10']], ['Workshop Blueprint', 5000, { Main: 1 }, []],
      ].map(([title, value, held, offers]) => { const total = Object.values(held).reduce((a, b) => a + b, 0); return { key: title.toLowerCase().replace(/[^a-z0-9]/g, ''), title, type: '', value, coins: false, held, total, free: total, offers }; }),
      spare: [],
      shared: [{ resource: 'Copper Coil', coins: false, need: 340, have: 316, offers: ['Copper Coil', 'Light Barrier', 'Pulse Grenade'] }],
      orders: [{ orderId: 'o1', item: 'Plasma Core', plan: [['Main', 12]], short: 0, text: 'From Main 12', closed: null }],
      names: ['coins', 'Arc Rifle IV', 'Copper Coil', 'Motion Core', 'Night Visor', 'Plasma Core', 'Pressure Regulator'],
    } },
    team: { ready: true, note: '', noteFor: '', busy: false, data: { offers: ['5'], given: { '5': ['7'], '1': ['7', '8'], '7': true, '12': ['8'] }, problem: '',
      members: [{ id: '1', name: 'Owner', owner: true, person: null }, { id: '7', name: 'Sam', person: 'p1' }, { id: '8', name: 'Kim', person: null }] } },
    autoprice: { ready: true, note: '', noteFor: '', busy: false, data: {
      minutes: 30, checked: new Date(Date.now() - 4 * 60000).toISOString(), problem: null,
      rules: { '5': { on: true, floor: 0.3, big: null, title: 'Plasma Core' }, '12': { on: true, floor: 1, big: null, title: 'Ember Blade' } },
      results: { '5': { at: new Date(Date.now() - 4 * 60000).toISOString(), name: 'Plasma Core', bar: 100, price: 0.42, target: 0.4, limit: null, changed: true,
        reference: { seller: 'ArcDepot', price: 0.41, each: 0.41, stock: 75074 } } },
      log: [{ at: new Date(Date.now() - 4 * 60000).toISOString(), offer: '5', title: 'Plasma Core', from: 0.36, to: 0.4, seller: 'ArcDepot', each: 0.41, stock: 75074, limit: null }],
    } },
    rivals: { ready: true, note: '', busy: false, drafts: [{ key: 'workshopblueprint', name: 'Workshop Blueprint', offer: '', added: Date.now() / 1000 - 5400, note: 'The market pays $0.03 for it, so it isn’t worth a slot yet.' }], data: {
      days: 7, passes: 30, starMinutes: 10, passMinutes: 60, checked: new Date(Date.now() - 12 * 60000).toISOString(), topChecked: null, running: false, problem: null, self: 'me',
      sellers: [
        { id: 's1', name: 'NorthVault', by: 'you', removed: false, starred: true, ratings: 3182, score: 100, offers: 393, seen: 1008, online: 60, busiest: [19, 20, 21, 22], units: 823, usd: 601.99,
          items: [
            { key: 't:pvp bundle 10 survivor 10 medium shield', kind: 'Bundles', name: 'PvP Bundle 10 Survivor 10 Medium Shield', picture: '', offers: 41, units: 410, usd: 122.59, each: 2.99, bundle: true },
            { key: '40-1', kind: 'Augments', name: 'Looting Mk. 3 (Survivor)', picture: '', offers: 512, units: 512, usd: 71.68, each: 0.14, bundle: false },
            { key: '40-2', kind: 'Shields', name: 'Medium Shield', picture: '', offers: 448, units: 448, usd: 58.24, each: 0.13, bundle: false },
            { key: '40-3', kind: 'Quick Use', name: 'Shield Recharger', picture: '', offers: 30, units: 1500, usd: 54, each: 1.8, bundle: false },
          ] },
        { id: 's2', name: 'LootLane', by: 'you', removed: false, starred: true, items: [], ratings: 557, score: 99.8, offers: 197, seen: 168, online: 55, busiest: [5, 6, 2, 3], units: 795, usd: 157.11 },
        { id: 's3', name: 'RaidSupply', by: 'top', removed: false, ratings: 4789, score: 100, offers: 286, seen: 168, online: 100, busiest: [], units: 120, usd: 98.4 },
        { id: 's4', name: 'NewShop', by: 'top', removed: false, ratings: 0, score: null, offers: 0, seen: 0, online: null, busiest: [], units: 0, usd: 0 },
        { id: 's5', name: 'MegaStore', by: 'you', removed: true, ratings: 192245, score: 99.6, offers: 434, seen: 0, online: null, busiest: [], units: 0, usd: 0 },
      ],
      items: [
        { key: '13-1', kind: 'Weapons', name: 'Amplified Canto', picture: art('#f7630c', '#6b1e00'), units: 335, usd: 169.65, soldEach: 0.506, shops: 4, low: 0.39, median: 0.4, mineUnits: 0, mineUsd: 0, ours: null, action: 'add', suggestEach: 0.455, suggest: 0.45 },
        { key: '13-2', kind: 'Weapons', name: 'Amplified Il Toro', picture: art('#c239b3', '#3a0b5e'), units: 40, usd: 161.42, soldEach: 4.04, shops: 7, low: 1.5, median: 1.75, mineUnits: 0, mineUsd: 0, ours: null, action: 'add', suggestEach: 3.63, suggest: 3.63 },
        { key: '20-7', kind: 'Materials', name: 'Motion Core', picture: '', units: 210, usd: 7.14, soldEach: 0.034, shops: 5, low: 0.03, median: 0.03, mineUnits: 0, mineUsd: 0, ours: null, action: 'add', suggestEach: 0.0306, suggest: 0.03 },
        { key: '20-8', kind: 'Materials', name: 'Pressure Regulator', picture: '', units: 200, usd: 24.0, soldEach: 0.12, shops: 6, low: 0.09, median: 0.09, mineUnits: 0, mineUsd: 0, ours: null, action: 'add', suggestEach: 0.108, suggest: 0.11 },
        { key: '50-1', kind: 'Blueprints', name: 'Workshop Blueprint', picture: '', units: 14, usd: 41.86, soldEach: 2.99, shops: 2, low: 0.28, median: 0.28, mineUnits: 0, mineUsd: 0, ours: null, action: 'add', suggestEach: 2.691, suggest: 2.69 },
        { key: '20-2', kind: 'Materials', name: 'Rusted Gear', picture: art('#00b7c3', '#0b3d91'), units: 30, usd: 8.4, soldEach: 0.28, shops: 6, low: 0.28, median: 0.49, mineUnits: 0, mineUsd: 0,
          ours: { offer: '2', title: 'Rusted Gear', price: 0.05, each: 0.05, size: 1, state: 'Active', quantity: 40, listed: true }, action: 'raise', suggestEach: 0.2716, suggest: 0.27 },
        { key: '20-5', kind: 'Materials', name: 'Plasma Core', picture: art('#e3008c', '#3a0b5e'), units: 12, usd: 3.0, soldEach: 0.25, shops: 3, low: 0.24, median: 0.3, mineUnits: 0, mineUsd: 0,
          ours: { offer: '5', title: 'Plasma Core', price: 0.42, each: 0.42, size: 1, state: 'Active', quantity: 18, listed: true }, action: 'lower', suggestEach: 0.2376, suggest: 0.23 },
        { key: '30-1', kind: 'Nature', name: 'Assorted Seeds', picture: '', units: 1250, usd: 2.25, soldEach: 0.0018, shops: 5, low: 0.005, median: 0.007, mineUnits: 1250, mineUsd: 2.25,
          ours: { offer: '1', title: '100x Assorted Seeds', price: 0.18, each: 0.0018, size: 100, state: 'Active', quantity: 50, listed: true }, action: 'raise', suggestEach: 0.00485, suggest: 0.48 },
        { key: '60-1', kind: 'Gear', name: 'Night Visor', picture: '', units: 20, usd: 50, soldEach: 2.5, shops: 3, low: 2.2, median: 2.2, mineUnits: 0, mineUsd: 0,
          ours: { offer: '6', title: 'Night Visor', price: 1.9, each: 1.9, size: 1, state: 'Active', quantity: 5, listed: true }, action: 'raise', suggestEach: 2.13, suggest: 2.13 },
        { key: '60-2', kind: 'Gear', name: 'Sun Shard', picture: '', units: 20, usd: 50, soldEach: 2.5, shops: 3, low: 2.5, median: 2.5, mineUnits: 0, mineUsd: 0,
          ours: { offer: '8', title: 'Sun Shard', price: 3.2, each: 3.2, size: 1, state: 'Active', quantity: 5, listed: true }, action: 'lower', suggestEach: 2.37, suggest: 2.37 },
        { key: '20-9', kind: 'Recyclables', name: 'Turbine Compressor', picture: '', units: 0, usd: 0, soldEach: null, shops: 2, low: 0.21, median: 0.47, mineUnits: 55, mineUsd: 14.55,
          ours: { offer: '3', title: 'Turbine Compressor', price: 0.21, each: 0.21, size: 1, state: 'Paused', quantity: 10, listed: false }, action: 'keep', suggestEach: null, suggest: null },
      ],
    } },
    requests: { ready: true, note: '', busy: false, data: (() => {
      const t = Date.now() / 1000;
      const cats = { 'Power Leveling': 'levels', 'Workshop Leveling': 'levels', 'Stash Upgrade': 'levels', 'Coins Farm': 'coins', 'Blueprint Farm': 'items', 'Custom Request': 'items', Quests: 'review', Trials: 'review', Expedition: 'review', Raids: 'review' };
      const categories = Object.fromEntries(Object.entries(cats).map(([n, kind]) => [n, { kind, auto: n === 'Power Leveling', bands: n === 'Power Leveling' ? [{ upTo: 40, each: 0.03 }, { upTo: 75, each: 0.035 }] : [], perMillion: n === 'Coins Farm' ? 2.5 : 0, flat: 0, markup: 0, delivery: '' }]));
      const req = (id, category, ago, fields, extra) => Object.assign({ id, game: 'Arc Raiders', gameId: '319', category, buyer: 'buyer_' + id, buyerOrders: 12, created: t - ago * 60, state: 'Active', sellers: 770, viewers: 14, fields, platform: (fields.find(f => f[0] === 'Platform') || [])[1] || '', text: '', spam: false, blocked: false, hidden: false, mine: { state: 'WaitingForOffer' }, quote: { price: null, why: 'Read it and send your own price.', basis: '', sure: false } }, extra);
      return {
        settings: { mode: 'simulate', delivery: 'Minute20', message: 'Hi {buyer}! I can do it for {price}, ready in {delivery}.', messages: ['Hi {buyer}! I can do it for {price}, ready in {delivery}.', 'Hey {buyer}, {from} → {to} for {price}. Starting right away.'], offerOnly: false, minPrice: 1, platforms: ['PC', 'PlayStation', 'Xbox'], blocked: ['lowballer99'], categories,
          rules: { skipWords: ['refund'], needWords: [], wholeWords: true, skipSellers: true, minAccountDays: 0, minReviews: 0, minPositive: 0, skipDisputed: false, maxPrice: 0, skipRepeat: false, skipMethods: [] } },
        report: (() => {
          const period = (offers, won, sold, extra) => Object.assign({ seen: offers * 4, noPrice: Math.round(offers / 3), review: 2, rule: 3, failed: 1, offers, auto: Math.round(offers * 0.7), byYou: Math.round(offers * 0.3), won, sold,
            byKind: [{ game: 'Arc Raiders', kind: 'Power Leveling', offers: Math.round(offers * 0.6), won: Math.round(won * 0.7), sold: Math.round(sold * 0.7 * 100) / 100 }, { game: 'Arc Raiders', kind: 'Custom Request', offers: Math.round(offers * 0.4), won: won - Math.round(won * 0.7), sold: Math.round(sold * 0.3 * 100) / 100 }],
            losing: { won, lost: offers - won - 2, winRate: Math.round(won / (offers - 2) * 100), priced: 9, above: 6, over: 8.4, rivals: [{ seller: 'NightOwlBoost', wins: 5 }, { seller: 'SwiftPromise', wins: 3 }] } }, extra || {});
          const lost = (id, kind, basis, price, wp, seller, delivery, hours) => ({ id, game: 'Arc Raiders', category: kind, basis, price, outcome: 'lost', closed: t - hours * 3600, winner: { price: wp, delivery, seller, reviews: 179 } });
          return {
            periods: { today: period(10, 2, 4.8), 7: period(34, 7, 18.4), 30: period(60, 12, 31.2), 90: period(90, 20, 52.7) },
            lost: [lost('l1', 'Power Leveling', 'levels 1 → 75', 2.6, 2.4, 'NightOwlBoost', 'Hour1', 3), lost('l2', 'Custom Request', '12 × Tempest IV 1.1', 13.2, 13.9, 'SwiftPromise', 'Minute20', 20), lost('l3', 'Power Leveling', 'levels 20 → 60', null, 1.2, 'RankRush', 'Hour3', 50)],
            failedOpen: 1, since: t - 40 * 86400,
          };
        })(),
        stats: { seen: 41, spam: 9, sent: 3, simulated: 6, won: 1, ruleSkipped: 2, seenAfter: 6.5, reaction: 8.2 },
        health: { passes: 342, passSeconds: 0.9, errors: 0, holding: false, pollSeconds: 10 },
        checked: new Date().toISOString(), problem: null,
        deliveryTimes: ['Minute20', 'Hour1', 'Hour2', 'Hour3', 'Hour5', 'Hour8', 'Hour12', 'Day1', 'Day2', 'Day3'],
        requests: [
          req('q1', 'Custom Request', 2, [['Platform', 'PC'], ['Request description', '12 Tempest IV']], { quote: { price: 13.2, basis: '12 × Tempest IV 1.1', sure: true, why: '', delivery: 'Minute20' } }),
          req('q2', 'Power Leveling', 4, [['Current level', '1'], ['Desired level', '75'], ['Platform', 'PC'], ['Completion Method', 'Solo'], ['Provide any additional information', '10 turbine']], { quote: { price: 2.42, basis: 'levels 1 → 75', sure: true, why: '', delivery: 'Hour1', steps: ['1 → 40: 39 × $0.03 = $1.17', '40 → 75: 35 × $0.035 = $1.23', 'Delivery 1 hour (3 jobs of your time)'] }, mine: { state: 'WaitingForOffer', by: 'simulate', price: 2.42, delivery: 'Minute20' } }),
          req('q3', 'Custom Request', 9, [['Platform', 'PC'], ['Request description', '10 SnapHook less than 3']], { quote: { price: 3.6, basis: '10 × Snap Hook 0.36', sure: false, why: 'The buyer asks for under $3.' } }),
          req('q4', 'Custom Request', 12, [['Platform', 'PlayStation'], ['Request description', '25 Anvils']], { quote: { price: null, basis: '', sure: false, why: 'Not one of your offers. Close: Anvil IV' } }),
          req('q5', 'Stash Upgrade', 15, [['Current level', '1'], ['Desired level', '10'], ['Platform', 'PC']], { quote: { price: null, basis: '', sure: false, why: 'No price for levels 1 to 10. Add them in Prices.' } }),
          req('q6', 'Power Leveling', 31, [['Current level', '20'], ['Desired level', '60'], ['Platform', 'Xbox']], { quote: { price: 1.35, basis: 'levels 20 → 60', sure: true, why: '' }, mine: { state: 'OfferPlaced', offerId: 'o6', price: 1.35, delivery: 'Hour2', by: 'auto' } }),
          req('q9', 'Coins Farm', 38, [['Platform', 'PC'], ['Request description', '1 mil coins']], { quote: { price: 2.5, basis: '1,000,000 coins', sure: true, why: '', delivery: 'Minute20' }, mine: { state: 'OfferWon', offerId: 'o9', price: 2.5, delivery: 'Minute20', by: 'auto' } }),
          req('q7', 'Custom Request', 44, [['Platform', 'PlayStation'], ['Request description', 'SnapBid automates your boosting requests 24/7, snapbid.net']], { spam: true }),
          req('q10', 'Power Leveling', 20, [['Current level', '5'], ['Desired level', '40'], ['Platform', 'PC']], { buyerSeller: true, buyerScore: 99.6, ruleSkip: 'The buyer is a verified seller.', quote: { price: 1.05, basis: 'levels 5 → 40', sure: true, why: '', delivery: 'Minute20' } }),
          req('q8', 'Trials', 50, [['Request description', 'Need all trials done this week'], ['Platform', 'PC']], { quote: { kind: 'review', price: null, why: 'Read it and send your own price.', basis: '', sure: false } }),
          req('q11', 'Power Leveling', 70, [['Current level', '1'], ['Desired level', '75'], ['Platform', 'PC'], ['Completion Method', 'Duo']], { state: 'Bought', quote: { price: 2.6, basis: 'levels 1 → 75', sure: true, why: '' }, mine: { state: 'OfferLost', offerId: 'o11', price: 2.6, delivery: 'Hour1', by: 'auto' }, winner: { seller: 'NightOwlBoost', price: 2.4, delivery: 'Hour1', reviews: 179 } }),
          req('q12', 'Coins Farm', 6, [['Platform', 'PC'], ['Request description', '2 million coins']], { quote: { price: 5, basis: '2,000,000 coins', sure: true, why: '', delivery: 'Hour1' }, mine: { state: 'WaitingForOffer', error: 'Eldorado said: price too low for this request.' } }),
        ],
      };
    })() },
    handover: quiet ? null : { note: '', sending: [], list: { minutes: 10, orders: [
      { id: 'o8', title: 'Copper Coil', buyer: 'marko_77', quantity: 4, delivered: now / 1000 - 14 * 60, due: now / 1000 - 4 * 60, ringing: true },
      { id: 'o9', title: 'Ember Blade', buyer: 'kite', quantity: 1, delivered: now / 1000 - 3 * 60, due: now / 1000 + 7 * 60, ringing: false },
    ] } },
    finance: {
      ready: true, note: '', busy: false,
      ledger: {
        revision: 4,
        people: [{ id: 'p1', name: 'Reza', note: 'Pays by card', archived: false }, { id: 'p2', name: 'Sara', note: '', archived: false }],
        orders: { o5: { title: 'Arc Cell', placed: new Date(now - 3600000).toISOString(), quantity: 5, total: 1.1, currency: 'USD', category: 'CustomItem', net: 0.93, netExact: true, shares: [{ person: 'p1', units: 3 }, { person: 'p2', units: 2 }] },
          o6: { title: 'Rusted Gear', placed: new Date(now - 12 * 864e5).toISOString(), quantity: 5, total: 2.4, currency: 'USD', category: 'CustomItem', net: 2.04, netExact: true, shares: [{ person: 'p1', units: 2 }, { person: 'p2', units: 3 }] },
          o7: { title: 'Copper Coil', placed: new Date(now - 20 * 864e5).toISOString(), quantity: 2, total: 4, currency: 'USD', category: 'CustomItem', net: 3.4, netExact: false, shares: [{ person: 'p1', units: 2 }] } },
        payments: [{ id: 'y1', person: 'p1', amount: 0.2, date: '2026-11-08', note: 'Card' }],
        feeRates: { Items: 0.15, Currency: 0.05 },
        costs: { 1: { cost: 0.04, title: 'Copper Coil' }, 2: { cost: 0.06, title: 'Rusted Gear' }, 4: { cost: 1.5, title: 'Arc Cell' }, 9: { cost: 0.004, title: 'Coins' } },
        buyers: { marko_77: { name: 'marko_77', note: 'Big orders, pays fast' } },
        summary: [{ person: 'p1', units: 3, earned: 0.56, paid: 0.2, balance: 0.36, orders: 1 }, { person: 'p2', units: 2, earned: 0.37, paid: 0, balance: 0.37, orders: 1 }],
      },
    },
  };
  for (const o of state.orders) Object.assign(o, { amount: parseFloat(o.total), currency: 'USD', sale: o.state !== 'Canceled', category: o.title.includes('Coins') ? 'Currency' : 'CustomItem', request: o.id === 'o6' || o.id === 'o7', offer: ((state.offers || []).find(x => x.title === o.title) || {}).id || '' });
  // Fees, worked out like the server does: every order pays every fee. ?fees starts with them on.
  Object.assign(state.finance.ledger, {
    feesOn: location.search.includes('fees'), orderEach: {}, offerEach: {}, offerEachLog: {}, orderSkip: {},
    fees: [{ id: 'eldorado', name: 'Eldorado', items: 0.15, currency: 0.1 }, { id: 'withdraw', name: 'Withdrawal', items: 0.02, currency: 0.02 }, { id: 'manage', name: 'Management', items: 0.05, currency: 0.05 }],
  });
  const reprice = book => {
    for (const [id, o] of Object.entries(book.orders)) {
      if (o.frozen) continue;
      if (!book.feesOn) { o.base = o.total; o.cuts = [{ fee: 'eldorado', name: 'Eldorado', amount: +(o.total - o.net).toFixed(4) }]; o.pay = o.net; continue; }
      const live = state.orders.find(x => x.id === id);
      const each = book.orderEach[id] != null ? book.orderEach[id] : live && live.offer != null ? (book.offerEachLog[live.offer] || []).reduce((v, e) => (!e.from || Date.parse(e.from) <= Date.parse(o.placed) ? e.each : v), null) : null;
      const base = each != null ? each * o.quantity : o.total;
      const after = amount => {
        const cuts = book.fees.map(f => ({ fee: f.id, name: f.name, rate: f.items, amount: +(amount * f.items).toFixed(4) }));
        return { base: amount, cuts, pay: +(amount - cuts.reduce((a, c) => a + c.amount, 0)).toFixed(4) };
      };
      delete o.sale;
      delete o.skip;
      Object.assign(o, after(base));
      if (Math.abs(base - o.total) > 1e-9) {
        o.sale = after(o.total);
        o.skip = o.shares.map(s => s.person).filter(who => {
          const own = (book.orderSkip[id] || {})[who], p = book.people.find(x => x.id === who);
          return own !== undefined ? own : ((p && p.saleLog) || []).reduce((on, e) => Date.parse(e.from) <= Date.parse(o.placed) ? e.on : on, false);
        });
      }
    }
  };
  reprice(state.finance.ledger);
  // ?crowd: many people, a long problem and a blocked close, to check the layout under load.
  if (location.search.includes('crowd')) {
    const book = state.finance.ledger;
    ['Mostafa', 'Jasem', 'Amir', 'Angel', 'Christopher Longname', 'Nima', 'Kian', 'Leila', 'Omid'].forEach((name, i) => {
      const id = 'p' + (i + 3);
      book.people.push({ id, name, note: '', archived: false });
      book.summary.push({ person: id, units: i === 0 ? 210074.3 : 100 * (i + 1) + 1784, earned: 93.28 + i, paid: i === 6 ? 96.28 : 0, balance: i === 6 ? 0 : 93.28 + i, orders: 3 });
    });
    // Earlier Plasma Core orders went to Mostafa, Heavy Fuze ones to Leila: those two come first on their rows.
    const old = (id, title, days, person) => { book.orders[id] = { title, placed: new Date(now - days * 864e5).toISOString(), quantity: 4, total: 1, currency: 'USD', category: 'CustomItem', net: 0.85, netExact: true, shares: [{ person, units: 4 }] }; };
    old('h1', 'Plasma Core', 2, 'p3'); old('h2', 'Plasma Core', 4, 'p3'); old('h3', 'Plasma Core', 6, 'p4');
    old('h4', 'Heavy Fuze', 3, 'p10'); old('h5', 'Heavy Fuze', 5, 'p10');
    state.orders.push(...['o8', 'o9', 'o10'].map((id, i) => Object.assign(order(id, ['Copper Coil', 'Scrap Plate', 'Plasma Core'][i], 'buyer' + i, 3 + i, '0.50 USD', 'Received', 0), { amount: 0.5, currency: 'USD', sale: true })));
    state.problem = 'Eldorado asked for fewer requests. The shared server answered 502 and the market waits until it can be reached again.';
    state.closeNote = "4 changes are still on their way to Eldorado. Close once they're sent, or press Esc on a row to drop its change.";
    state.outbox = { count: 4, until: '16:01:01' };
  }
  const find = id => state.offers.find(o => o.id === id);
  const fields = { Price: ['priceDraft', 'pendingPrice'], Stock: ['stockDraft', 'pendingStock'] };
  window.sampleLog = [];
  window.sampleSend = (type, data) => {
    window.sampleLog.push(Object.assign({ type }, data));
    const o = data && find(data.id);
    const match = /^(step|typed|enter)(Price|Stock)$/.exec(type);
    if (match && o) {
      const [draft, pending] = fields[match[2]];
      if (match[1] === 'step') o[draft] = (Number(o[draft]) + data.dir * (match[2] === 'Price' ? 0.01 : 1)).toFixed(match[2] === 'Price' ? 2 : 0);
      else o[draft] = data.text;
      o[pending] = match[1] !== 'enter';
      o.note = match[1] === 'enter' ? 'Saved' : 'Sending 6 seconds after your last change.';
    }
    if (type === 'cancel' && o) {
      o.pendingPrice = o.pendingStock = false;
      o.note = '';
      o.unsaved = null;
    }
    if (type === 'refresh') {
      state.refresh = { busy: true, done: null, failed: null };
      setTimeout(() => { state.checked = Date.now() - 95000; state.refresh = { busy: false, done: Date.now(), failed: null }; window.managerState(state); }, 1500);
    }
    if (type === 'retry' && o) o.unsaved = null;
    if (type === 'retryAll') state.offers.forEach(x => { x.unsaved = null; });
    state.unsaved = state.offers.filter(x => x.unsaved).length;
    const book = state.finance.ledger;
    if (type === 'addPerson') book.people.push({ id: 'p' + (book.people.length + 1), name: data.name, note: data.note, archived: false });
    if (type === 'assign') {
      // Like the app: busy while the server saves, then the fresh ledger. ?slow takes 2.5 s, ?fail refuses.
      const o = state.orders.find(x => x.id === data.order);
      state.finance.busy = true;
      state.finance.note = 'Saving';
      setTimeout(() => {
        if (location.search.includes('fail')) state.finance.note = 'Changed on another PC. Check it and save again.';
        else {
          if (data.shares.length) book.orders[o.id] = { title: o.title, placed: new Date(o.placed).toISOString(), quantity: o.quantity, total: o.amount, currency: 'USD', category: 'CustomItem', net: +(o.amount * 0.85).toFixed(2), netExact: false, shares: data.shares };
          else delete book.orders[o.id];
          reprice(book);
          state.finance.ledger = Object.assign({}, book, { revision: book.revision + 1 });
          state.finance.note = data.shares.length ? 'Order assigned' : 'Order unassigned';
        }
        state.finance.busy = false;
        window.managerState(state);
      }, location.search.includes('slow') ? 2500 : 300);
    }
    if (type === 'addPayment') book.payments.push({ id: 'y' + Date.now(), person: data.person, amount: +data.amount, date: data.date, note: data.note, ...(data.from ? { from: data.from, until: data.until } : {}) });
    if (type === 'setCost') { if (data.cost.trim()) book.costs[data.offer] = { cost: +data.cost, title: data.title }; else delete book.costs[data.offer]; }
    if (type === 'saveFees') Object.assign(book, { fees: data.fees, feesOn: true });
    if (type === 'orderEach') { if (data.each) book.orderEach[data.order] = +data.each; else delete book.orderEach[data.order]; }
    if (type === 'orderSkip') (book.orderSkip[data.order] = book.orderSkip[data.order] || {})[data.person] = data.skip;
    if (type === 'editPerson' && 'salePrice' in data) { const p = book.people.find(x => x.id === data.person); p.salePrice = data.salePrice; (p.saleLog = p.saleLog || []).push({ from: new Date().toISOString(), on: data.salePrice }); }
    if (type === 'offerEach') { (book.offerEachLog[data.offer] = book.offerEachLog[data.offer] || [{ from: '', each: null }]).push({ from: new Date().toISOString(), each: data.each ? +data.each : null }); if (data.each) book.offerEach[data.offer] = +data.each; else delete book.offerEach[data.offer]; }
    if (/^(saveFees|orderEach|offerEach|orderSkip|editPerson)$/.test(type)) { reprice(book); state.finance.ledger = Object.assign({}, book, { revision: book.revision + 1 }); state.finance.note = 'Saved'; }
    if (type === 'personImage') { window.lastPicture = data.png; state.finance.note = 'Picture copied: paste it in the chat with Ctrl+V; saved in Downloads.'; }
    if (type === 'buyerNote') { if (data.note.trim()) book.buyers[data.buyer.toLowerCase()] = { name: data.buyer, note: data.note.trim() }; else delete book.buyers[data.buyer.toLowerCase()]; }
    const watch = state.rivals.data;
    if (type === 'rivAdd') { const old = watch.sellers.find(x => x.name.toLowerCase() === data.name.toLowerCase()); if (old) old.removed = false; else watch.sellers.push({ id: 'n' + Date.now(), name: data.name, by: 'you', removed: false, starred: true, items: [], ratings: 0, score: null, offers: 0, seen: 0, online: null, busiest: [], units: 0, usd: 0 }); state.rivals.note = 'Added and starred. Its first read comes within a few minutes.'; }
    if (type === 'stockLink') {
      const r = state.stock.data.offers.find(x => x.offerId === data.offer);
      r.linked = data.items.length > 0; r.linkedTo = data.items; r.matched = r.linked || r.item !== 'Weapons';
      if (r.matched && r.real === null) { r.real = 2; r.free = { Main: 1, Alt: 1, Farm: 0 }; }
      state.stock.note = r.linked ? 'Saved. Orders for this offer now count these items.' : 'Back to matching by the item name.'; state.stock.noteFor = data.offer;
    }
    if (type === 'teamItems') {
      const t = state.team, given = t.data.given, crew = ['7', '8'], of = id => given[id] === true ? crew : given[id] || [];
      for (const id of data.add.split(',').filter(Boolean)) given[id] = [...new Set([...of(id), data.member])];
      for (const id of data.remove.split(',').filter(Boolean)) given[id] = of(id).filter(m => m !== data.member);
      t.note = 'Saved. New orders ring the right phones.'; t.noteFor = data.offer;
    }
    if (type === 'teamPerson') { state.team.data.members.find(m => m.id === data.member).person = data.person || null; state.team.note = 'Saved'; state.team.noteFor = ''; }
    if (type === 'autoSet') {
      const a = state.autoprice, rule = a.data.rules[data.offer] = a.data.rules[data.offer] || { on: false, title: data.title };
      if (data.field === 'on') rule.on = data.value === '1';
      else rule[data.field] = data.value === '' ? null : data.field === 'name' ? data.value : Number(data.value);
      a.note = 'Saved'; a.noteFor = data.offer;
    }
    if (type === 'sellers') {
      const mine = state.offers.find(x => x.id === data.offer), base = mine.livePrice, cheap = data.order === 'price';
      const old = state.sellers && state.sellers.offer === data.offer ? state.sellers.lists : {};
      const names = ['NightOwlBoost', 'SwiftPromise', 'ArcDepot', 'A very long shop name 24h', 'VaultRunner', 'CopperFox', 'NorthVault'];
      const all = Array.from({ length: 64 }, (_, i) => ({ place: i + 1, seller: names[i % 7] + (i > 6 ? i : ''), price: +(base * (cheap ? 0.94 + i * 0.02 : 1.35 - (i % 5) * 0.04)).toFixed(2), stock: [3, 9999999, 75074, 240, 1, 18250, 5047][i % 7], delivers: i % 9 === 4 ? '' : (1 + i % 12) + ' min', score: i % 11 === 5 ? '' : '99.' + i % 10 + '%', ratings: [13075, 50, 1, 125497, 755, 322, 9120][i % 7], you: false }));
      Object.assign(all[cheap ? 3 : 7], { seller: 'SampleShop', you: true, price: base, stock: 12, delivers: '11 min', score: '99.3%', ratings: 312 });
      const count = data.more ? 64 : 50;
      state.sellers = { offer: data.offer, lists: Object.assign({}, old, { [data.order]: { rows: all.slice(0, count), total: 64, more: count < 64, busy: false, note: '', at: Date.now() } }) };
    }
    if (type === 'rivStar') { const x = watch.sellers.find(y => y.id === data.id); x.starred = data.on === '1'; x.items = x.items || []; state.rivals.note = x.starred ? 'Starred. It is read every few minutes now, and its sales show after two reads.' : 'Unstarred. It goes back to the hourly read.'; }
    if (type === 'rivRemove') { watch.sellers.find(x => x.id === data.id).removed = true; state.rivals.note = 'Removed. It won’t be added back on its own.'; }
    if (type === 'rivDraft') { state.rivals.draft = { stamp: String(Date.now()), key: data.key, game: '319', name: data.name, kind: data.kind, title: `${data.name} x1 | Sample ${data.kind} | Fast Delivery`, description: `You get: 1 × ${data.name} (${data.kind}).\nDelivery: usually within 20 minutes while we're online.`, delivery: 'Minute20', price: data.price ? (+data.price).toFixed(2) : '', quantity: '', from: 'Medium Gun Parts x1 | Sample Materials | Fast Delivery', picture: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#090b1b"/><circle cx="48" cy="50" r="26" fill="#e8c547"/></svg>'), pictureNote: '' }; state.rivals.note = ''; }
    if (type === 'stockDraft') {
      // Like the window: the form opens first, the picture and the price land a moment later.
      const draft = state.rivals.draft = { stamp: String(Date.now()), tab: 'stock', held: data.name, heldKey: data.name.toLowerCase().replace(/[^a-z0-9]/g, ''), key: 'k1', game: '319', name: data.name, kind: 'Materials', title: `${data.name} x1 | Sample Materials | Fast Delivery`, description: `You get: 1 × ${data.name} (Materials).\nDelivery: usually within 20 minutes while we're online.`, delivery: 'Minute20', price: '', quantity: data.quantity, from: 'Medium Gun Parts x1 | Sample Materials | Fast Delivery', picture: '', pictureNote: 'Getting the item’s picture', market: 'Reading the cheapest sellers' };
      state.rivals.note = '';
      setTimeout(() => { Object.assign(draft, { price: '0.02', market: 'Cheapest seller with real stock: ArcDepot at $0.03, 75,074 in stock. 24 offers in all.', pictureNote: '', picture: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#090b1b"/><circle cx="48" cy="50" r="26" fill="#7fb2e8"/></svg>') }); window.managerState(state); }, 250);
    }
    if (type === 'stockCreate') { state.stock.made = [state.rivals.draft.held.toLowerCase().replace(/[^a-z0-9]/g, '')]; state.rivals.draft = null; state.rivals.noteTab = 'stock'; state.rivals.note = `${data.title.split(' x1')[0]} is listed at $${(+data.price).toFixed(2)} with ${data.quantity} in stock. It shows on Offers after the next read.`; }
    if (type === 'stockSave') {
      const d = state.rivals.draft;
      state.rivals.drafts = state.rivals.drafts.filter(x => x.key !== d.heldKey).concat({ key: d.heldKey, name: d.held, offer: '', added: Date.now() / 1000, note: '' });
      state.rivals.draft = null;
      Object.assign(state.stock, { note: 'Saved. It waits on Ideas, under To list.', noteFor: 'item:' + d.held });
    }
    if (type === 'draftAdd') state.rivals.drafts = state.rivals.drafts.concat({ key: data.key, name: data.name, offer: data.offer, added: Date.now() / 1000, note: '' });
    if (type === 'draftRemove') state.rivals.drafts = state.rivals.drafts.filter(x => x.key !== data.key);
    if (type === 'rivDraftClear') state.rivals.draft = null;
    if (type === 'rivCreate') { state.rivals.draft = null; state.rivals.note = `${data.title.split(' x1')[0]} is listed at $${(+data.price).toFixed(2)} with ${data.quantity} in stock. It shows on Offers after the next read.`; }
    const desk = state.requests.data;
    if (type === 'reqSettings') Object.assign(desk.settings, data.settings);
    if (type === 'reqOffer') { const r = desk.requests.find(x => x.id === data.id); r.mine = { state: 'OfferPlaced', offerId: 'o-' + r.id, price: +data.price, delivery: data.delivery || 'Minute20', by: 'you' }; state.requests.note = 'Offer sent: $' + (+data.price).toFixed(2); }
    if (type === 'reqWithdraw') { const r = desk.requests.find(x => x.id === data.id); r.mine = { state: 'WaitingForOffer' }; }
    if (type === 'reqHide') { const r = desk.requests.find(x => x.id === data.id); r.hidden = data.hidden === 'true'; }
    if (type === 'reqSkip') { const r = desk.requests.find(x => x.id === data.id); r.skipped = data.skipped === 'true'; }
    if (type === 'reqTryClear') state.requests.trial = null;
    if (type === 'reqTry') {
      const rows = desk.requests.filter(r => !r.spam).map(r => ({ id: r.id, category: r.category, game: r.game, buyer: r.buyer, text: r.fields.map(f => f[1]).join(' | '), price: r.quote.price, delivery: r.quote.delivery, basis: r.quote.basis, steps: r.quote.steps || [],
        outcome: r.ruleSkip ? 'rule' : r.quote.sure && r.quote.price != null && (desk.settings.categories[r.category] || {}).auto ? 'send' : 'you', why: r.ruleSkip || (r.quote.price == null ? r.quote.why : (desk.settings.categories[r.category] || {}).auto ? r.quote.why : `Auto is off for ${r.category}.`) }));
      const counts = { send: rows.filter(r => r.outcome === 'send').length, rule: rows.filter(r => r.outcome === 'rule').length, you: rows.filter(r => r.outcome === 'you').length };
      state.requests.trial = { rows, counts };
      if (data.sample) state.requests.trial.sample = { id: '', category: data.sample.category, price: 1.2, delivery: 'Hour1', basis: 'levels 10 → 50', outcome: 'send', why: '', steps: ['10 → 40: 30 × $0.03 = $0.90', '40 → 50: 10 × $0.035 = $0.35', 'Delivery 1 hour (2 jobs of your time)'] };
    }
    if (/^(step|typed|enter)Stock$/.test(type) || type === 'reopen') {
      const o = state.offers.find(x => x.id === data.id);
      if (o && type !== 'reopen') {
        o.stockDraft = type === 'stepStock' ? String(Math.max(0, Number(o.stockDraft) + data.dir)) : data.text;
        o.pendingStock = true;
        const auto = (state.autoprice.data.rules[o.id] || {}).on;
        o.askOpen = o.stateText === 'Closed' && !auto && Number(o.stockDraft) > 0;
        o.note = o.stateText !== 'Closed' ? 'Sending when you stop' : auto ? "Opens at today's price in a few seconds" : 'Auto price is off here. Check the price, then open it.';
      } else if (o) {
        Object.assign(o, { stateText: 'Active', listed: true, stockLive: Number(o.stockDraft), pendingStock: false, askOpen: false, note: "Reopened. The next check confirms it's listed." });
      }
    }
    if (type === 'theme') state.theme = data.value;
    if (type === 'updateLater') state.update = null;
    if (type === 'update' && state.update) { state.update.percent = 0; const step = () => { state.update.percent = Math.min(100, state.update.percent + 25); if (state.update.percent < 100) setTimeout(step, 150); else state.update.percent = null, state.update.starting = true; window.managerState(state); }; setTimeout(step, 150); }
    if (type === 'sort') state.sort = data.value;
    if (type === 'sortBy') {
      // A stand-in for the host's Resort: blanks last, the page sorts lowest, soldat and mine itself.
      state.sort = data.value;
      state.descending = !!data.descending;
      const pick = { name: o => o.title, site: o => o.site, price: o => o.listed ? o.rank : null, cost: o => o.livePrice, stock: o => Number(o.stockDraft), sold: o => o.soldUnits || 0 }[data.value];
      if (pick) {
        const dir = state.descending ? -1 : 1;
        const known = state.offers.filter(o => pick(o) !== null && pick(o) !== undefined);
        known.sort((a, b) => dir * (typeof pick(a) === 'string' ? pick(a).localeCompare(pick(b)) : pick(a) - pick(b)));
        state.offers = known.concat(state.offers.filter(o => !known.includes(o)));
      }
    }
    if (type === 'sortFlip') {
      state.descending = !state.descending;
      state.offers.reverse();
    }
    if (type === 'ack') state.order = null;
    if (type === 'dismissNotice') state.notices = state.notices.filter(n => n.id !== data.id);
    if (type === 'salesDays') state.sales.days = data.days;
    window.managerState(state);
  };
  // One refused price, so the red row can be reviewed.
  if (state.offers[1]) {
    Object.assign(state.offers[1], { priceDraft: '0.07', pendingPrice: true, unsaved: 'Eldorado asked for fewer requests. Wait a minute and try again. Trying again at 04:05.' });
    state.unsaved = 1;
  }
  window.managerState(state);
}());
