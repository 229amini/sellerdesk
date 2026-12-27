'use strict';
// The parcel: the one character in SellerDesk. It shows up on empty pages and beside a new order's countdown,
// where it gets more nervous as the deadline comes closer. Drawn here, moved by style.css (.pal), still for
// anyone who asks Windows for less motion: the face and the flaps alone tell the mood.

const PAL_FACES = {
  // [eyes, mouth, extras]
  calm: ['open', 'M42 65q6 5 12 0', ''],
  alert: ['wide', 'M43 66h10', 'drop1'],
  worried: ['wide', 'M42 68q6-5 12 0', 'drop1 drop2'],
  panic: ['wide', 'open', 'drop1 drop2 lines'],
  late: ['shut', 'M41 68q3.5-4 7 0t7 0', 'drop1 drop2'],
  sleep: ['closed', 'M45 66q3 2 6 0', 'zzz'],
  happy: ['smile', 'M41 63q7 8 14 0', ''],
  look: ['side', 'M44 66q4 2.5 8 0', ''],
  oops: ['open', 'M43 68q5-4 10 0', ''],
};

function pal(mood, size) {
  const [eyes, mouth, extras] = PAL_FACES[mood] || PAL_FACES.calm;
  const p = (d, cls) => s('path', { d, class: cls });
  const dot = (cx, cy, r, cls) => s('circle', { cx, cy, r, class: cls });
  const eye = x => eyes === 'open' ? [dot(x, 55, 3.4, 'ink')]
    : eyes === 'side' ? [dot(x + 2, 55, 3.4, 'ink')]
      : eyes === 'wide' ? [dot(x, 54, 5.6, 'white'), dot(x, 54.5, 2.8, 'ink')]
        : [p({ closed: `M${x - 4} 55q4 3 8 0`, smile: `M${x - 4} 56q4-5 8 0`, shut: x < 48 ? `M${x - 3} 52l6 3-6 3` : `M${x + 3} 52l-6 3 6 3` }[eyes], 'stroke')];
  const has = word => extras.split(' ').includes(word);
  return s('svg', { viewBox: '0 0 96 96', class: `pal ${mood}${size ? ' ' + size : ''}`, 'aria-hidden': 'true', 'data-key': 'pal-' + mood },
    s('ellipse', { cx: 48, cy: 88, rx: 25, ry: 3.5, class: 'shade' }),
    s('g', { class: 'body' },
      s('g', { class: 'feet' }, s('rect', { x: 33, y: 79, width: 11, height: 8, rx: 4 }), s('rect', { x: 52, y: 79, width: 11, height: 8, rx: 4 })),
      // The two flaps are hinged at the outer edges of the lid, so they lift like ears.
      s('g', { class: 'flap left' }, p('M22 37L46 37Q47 30 42 29L27 29Q22 30 22 37Z', 'lid')),
      s('g', { class: 'flap right' }, p('M74 37L50 37Q49 30 54 29L69 29Q74 30 74 37Z', 'lid')),
      s('rect', { x: 19, y: 35, width: 58, height: 47, rx: 13, class: 'box' }),
      p('M19 66v3a13 13 0 0 0 13 13h32a13 13 0 0 0 13-13v-3a13 13 0 0 1-13 9H32a13 13 0 0 1-13-9z', 'under'),
      p('M42 35h12v8.5l-3-2-3 2-3-2-3 2z', 'tape'),
      dot(28, 63, 3.6, 'blush'), dot(68, 63, 3.6, 'blush'),
      s('g', { class: 'eyes' }, ...eye(37), ...eye(59)),
      mouth === 'open' ? s('ellipse', { cx: 48, cy: 67, rx: 4.5, ry: 4, class: 'ink' }) : p(mouth, 'stroke')),
    ...(has('drop1') ? [p('M80 34q5 6 0 9.5q-5-3.5 0-9.5z', 'sweat one')] : []),
    ...(has('drop2') ? [p('M14 40q5 6 0 9.5q-5-3.5 0-9.5z', 'sweat two')] : []),
    ...(has('lines') ? [p('M12 24l-5-5M84 24l5-5M48 14V8', 'alarm')] : []),
    ...(has('zzz') ? [p('M70 24h7l-7 8h7', 'zed one'), p('M82 11h5l-5 6h5', 'zed two')] : []));
}

// How the parcel feels about an order: the share of its delivery time that is left.
function palMood(share, late) {
  return late ? 'late' : share > 0.6 ? 'calm' : share > 0.35 ? 'alert' : share > 0.12 ? 'worried' : 'panic';
}
