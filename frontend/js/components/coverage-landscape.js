// The foreground extends below the illustration. Start the progress marker
// farther up the path so the glow is visible even on the narrowest card.
const bends = [
  [[124, 286], [146, 248], [207, 232], [245, 213]],
  [[245, 213], [273, 199], [252, 192], [282, 177]],
  [[282, 177], [321, 158], [375, 148], [399, 122]],
  [[399, 122], [427, 92], [488, 81]],
];
const summitPoint = bends.at(-1).at(-1);
const startDistance = 75;

function interpolate(a, b, t) {
  return a.map((value, axis) => value + (b[axis] - value) * t);
}

function curvePoint(points, t) {
  while (points.length > 1) {
    points = points.slice(1).map((next, i) => interpolate(points[i], next, t));
  }
  return points[0];
}

function coordinates(point) {
  return point.map(value => Number(value.toFixed(2))).join(',');
}

// Sample once, including during the static Pages build. The same centerline
// determines the taper, the distance travelled, and the position of the light.
function buildTrail() {
  const points = [bends[0][0]];
  const distances = [0];
  const samples = 20;
  for (const bend of bends) {
    for (let step = 1; step <= samples; step++) {
      const [x, y] = curvePoint(bend, step / samples);
      const [prevX, prevY] = points.at(-1);
      distances.push(distances.at(-1) + Math.hypot(x - prevX, y - prevY));
      points.push([x, y]);
    }
  }

  const length = distances.at(-1);
  const left = [], right = [];
  for (const [i, [x, y]] of points.entries()) {
    const [ax, ay] = points[Math.max(0, i - 1)];
    const [bx, by] = points[Math.min(points.length - 1, i + 1)];
    const distance = distances[i];
    const width = 1.35 + 2.5 * (1 - distance / length) + 9 * Math.exp(-distance / 53);
    const scale = width / Math.hypot(bx - ax, by - ay);
    const nx = (ay - by) * scale;
    const ny = (bx - ax) * scale;
    left.push(coordinates([x - nx * .87, y - ny * .87]));
    right.push(coordinates([x + nx * .83, y + ny * .83]));
  }
  const center = points.map(coordinates);
  return {
    points, distances, length, center,
    path: `M${center.join(' ')}`,
    outline: `M${left.join(' ')} ${right.reverse().join(' ')}Z`,
    edge: `M${left.join(' ')}`,
  };
}

const trail = buildTrail();

export function coveragePosition(coverage) {
  const value = Number.isFinite(coverage) ? Math.max(0, Math.min(coverage, 100)) : 0;
  const distance = startDistance + (trail.length - startDistance) * (value / 100);
  const end = trail.distances.findIndex(d => d >= distance);
  const from = trail.distances[end - 1];
  const t = (distance - from) / (trail.distances[end] - from);
  const [x, y] = interpolate(trail.points[end - 1], trail.points[end], t);
  const completed = [...trail.center.slice(0, end), coordinates([x, y])];
  return {
    x, y,
    route: `M${completed.join(' ')}`,
    stage: value === 0 ? 0 : 1 + Math.floor(value / 25),
  };
}

const names = ['準備出發', '穿越森林', '抵達半山腰', '穿越雲海', '接近山頂', '生活費覆蓋達標'];

function pines(trees, color) {
  return `<g fill="${color}">${trees.map(([x, y, size]) =>
    `<use href="#sj-fir" transform="translate(${x} ${y}) scale(${size})"/>`
  ).join('')}</g>`;
}

function sky(stage) {
  const summit = stage === 5;
  const sunY = [83, 77, 68, 61, 54, 83][stage];
  return `
    <rect width="560" height="280" fill="url(#sj-sky)"/>
    <g class="trail-sky-details">
      <g class="trail-day">
        <g transform="translate(268 ${sunY})">
          ${summit ? '<circle r="148" fill="url(#sj-sunrise)"/><path fill="#fff9d8" opacity=".42" d="M0 0-121-69-97-75ZM0 0-44-97-12-110ZM0 0 66-108 83-105ZM0 0 141-79 143-55Z"/>' : ''}
          <circle r="37" fill="#fff5ce"/><circle r="33" fill="${summit ? '#ffac50' : '#ffcc78'}"/>
        </g>
        <path fill="none" stroke="#365e85" stroke-width="1.7" stroke-linecap="round" d="M182 52q7-1 10 4 2-5 8-7m12-14q5-2 9 3 1-5 7-6M159 77q4-1 7 3 1-4 6-5"/>
      </g>
      <g class="trail-night" fill="#e2f5ff">
        <circle cx="268" cy="56" r="44" opacity=".08"/><circle cx="268" cy="56" r="33" opacity=".12"/>
        <path d="M277 33a25 25 0 1 0 15 30 21 21 0 0 1-15-30Z"/>
        <path stroke="#e2f5ff" stroke-linecap="round" stroke-width="2.6" d="M91 36h.1M159 66h.1M201 24h.1M213 89h.1M309 15h.1M320 69h.1M362 41h.1M433 50h.1M465 12h.1M534 25h.1M131 96h.1M393 8h.1"/>
        <path d="M180 40l1.5 5 5 1.5-5 1.5-1.5 5-1.5-5-5-1.5 5-1.5ZM395 18l1 4 4 1-4 1-1 4-1-4-4-1 4-1Z"/>
      </g>
      <g fill="var(--trail-cloud)" opacity=".8">
        <path d="M60 100l58-6q12-15 34-10 24-21 54 3 19-5 31 4l59 9Z"/>
        <path d="M292 61l37-5q12-15 28-10 16-13 36 4 30-1 34 6l35 5Z"/>
      </g>
    </g>`;
}

function valley(stage) {
  const lake = stage >= 2;
  const clouds = stage >= 3;
  return `
    <g transform="translate(0 ${stage * 5})">
      <path fill="var(--trail-far)" d="M0 154 112 90 157 115 190 94 252 130 299 90 317 99 369 58 421 103 465 68 560 124V270H0Z"/>
      <path fill="var(--trail-snow)" d="M318 99 369 58 421 103 385 86 391 96 369 77 355 91 358 81Z"/>
      <path fill="var(--trail-mid)" d="M0 84 83 103 111 98 158 129 179 117 241 162 295 120 320 127 401 83 462 130 560 83V267H0Z"/>
      <path fill="var(--trail-slope)" d="M0 113Q105 99 214 173L283 158 347 125 412 122 560 89V256H0Z"/>
      <path fill="var(--trail-far)" opacity=".65" d="M94 161 164 162 228 175 283 158 347 125 311 161 269 187H147Z"/>
    </g>
    ${lake ? `<path fill="url(#sj-lake)" d="M0 161Q105 151 165 162L214 167 262 161 371 157 290 221 0 250Z"/>
      <path stroke="var(--trail-snow)" stroke-linecap="round" stroke-width="2" d="M142 173h23m15 10h54m-30 6h37m-87 6h42m17-21h26m19-4h22"/>
      <path fill="var(--trail-slope)" d="M0 136Q94 131 147 164L194 171 118 176 0 189Z"/>` : `
      <path fill="var(--trail-hill)" d="M0 136Q109 96 230 193L289 213H0Z"/>
      <path fill="url(#sj-lake)" d="M203 173q95 5 27 17-52 9-14 17l-29 15q-45-27 33-35 57-7-17-14Z"/>
      ${pines([[57,172,1.6],[86,169,2.1],[109,175,1.15],[130,174,1.6],[153,182,.95],[172,180,1.3],[189,180,.7],[204,183,.65]],'var(--trail-pine)')}`}
    ${clouds ? `<g fill="var(--trail-cloudbank)">
      <path d="M0 144Q90 129 119 143Q154 110 201 141Q229 126 251 144Q286 127 308 140L376 145 320 157 0 160Z"/>
      <path opacity=".68" d="M72 130q61-5 92-19 13-8 30 5 24-4 42 8l62 6Z"/>
    </g>` : ''}
    ${pines([[64,233,2.1],[98,218,1.1],[119,218,1.4],[134,214,.84],[152,218,.67]],'var(--trail-hill)')}`;
}

function ridge(stage) {
  return `
    <path fill="var(--trail-hill)" d="M0 203 90 196 136 207 184 216 230 176 283 163 317 135 382 116 409 84 465 65 513 73 560 104V280H0Z"/>
    <path fill="var(--trail-grass)" d="M0 230 134 207 184 216 230 176 283 163 317 135 382 116 409 84 465 65 513 73 482 80 459 97 411 118 347 139 324 158 254 184 229 198 180 230Z"/>
    <path fill="var(--trail-rock)" d="M254 280 357 207 394 161 429 146 511 79 560 104V280Z"/>
    <path fill="var(--trail-pine)" opacity=".65" d="M343 260 402 193 422 154 510 79 481 132 463 137 416 216 405 208Z"/>
    <path fill="var(--trail-grass)" opacity=".65" d="M198 280 290 230 341 222 309 241 286 241 252 280ZM309 203l46-33-10 23Z"/>
    ${stage < 3 ? pines([[499,145,1.2],[521,162,1.9],[545,156,2.4],[559,143,1.1],[376,201,.9],[395,195,.67]],'var(--trail-pine)') : ''}
    <path fill="var(--trail-pine)" d="M0 236Q71 202 168 256L237 280H0ZM346 280Q436 208 560 184V280Z"/>
    ${pines([[407,251,1.1],[427,240,1.55],[453,225,1.12],[471,224,1.8],[511,217,2.25],[536,216,1.45],[558,214,2.6]],'var(--trail-pine)')}
    <path fill="var(--trail-near)" d="M425 280Q483 241 560 220V280H425ZM0 250 114 239 201 280H0Z"/>
    ${pines([[481,264,1.4],[509,259,1.9],[543,255,stage < 2 ? 3.8 : 2.7],[79,257,1.4],[114,261,1.9],[137,264,1.05]],'var(--trail-near)')}
    <g fill="var(--trail-earth)" opacity=".48">
      <ellipse cx="130" cy="264" rx="3" ry="1.2"/><ellipse cx="152" cy="269" rx="3" ry="1.2"/>
      <ellipse cx="164" cy="259" rx="2.4" ry="1"/><ellipse cx="183" cy="245" rx="2" ry=".9"/>
      <ellipse cx="192" cy="231" rx="1.8" ry=".7"/><ellipse cx="226" cy="214" rx="1.5" ry=".6"/>
    </g>`;
}

function routeMarker({ x, y, route, stage }, decorative) {
  const reached = stage === 5 && !decorative;
  return `
    <g clip-path="url(#sj-road)" fill="none" stroke-width="24" stroke-linejoin="round">
      <path class="trail-route" d="${trail.path}" stroke="var(--trail-path)"/>
      ${stage > 0 ? `<path class="trail-completed" d="${route}" stroke="url(#sj-ridge-tone)"/>` : ''}
      <path d="${trail.edge}" stroke="var(--trail-edge)" stroke-width="2" opacity=".48"/>
    </g>
    ${stage === 0 ? `<g transform="translate(206 222)">
      <path stroke="#542f25" stroke-width="4" d="M0 2v-34"/>
      <path fill="#ffb155" stroke="#6b432a" stroke-width="1.5" d="M-9-30H12L19-24 12-18H-9Z"/>
    </g>` : ''}
    ${stage >= 4 ? `<g class="trail-flag" transform="translate(${summitPoint.join(' ')})">
      <path stroke="var(--trail-pole)" stroke-width="3" d="M0 0v-54"/>
      <path fill="${reached ? '#ff6141' : '#ffb343'}" d="M1-52C15-60 21-42 38-48L29-38 38-28C20-23 16-38 1-31Z"/>
      <circle cy="-55" r="3" fill="#ffc966"/>
      ${reached ? '<path fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="m8-44 5 5 9-7"/>' : ''}
    </g>` : ''}
    <g class="trail-position" transform="translate(${x} ${y})">
      <circle class="trail-glow" r="34" fill="url(#sj-glow)"/>
      <circle r="11" fill="#16304c" opacity=".85"/>
      <circle r="8" fill="var(--trail-gold)"/>
      <circle r="4" fill="#fffae4"/>
    </g>`;
}

export function coverageLandscape(coverage, { decorative = false } = {}) {
  const location = coveragePosition(coverage);
  const stage = location.stage;
  const description = !Number.isFinite(coverage) ? '準備出發，尚無覆蓋率' : names[stage];
  const accessibility = decorative ? 'aria-hidden="true"' : `role="img" aria-label="退休登山旅程，${description}"`;
  return `<div class="journey-landscape${decorative ? '' : ' overview-landscape'}" data-stage="${stage}">
  <svg viewBox="0 0 560 280" ${accessibility}>
    <defs>
      <clipPath id="sj-road"><path d="${trail.outline}"/></clipPath>
      <linearGradient id="sj-ridge-tone" gradientUnits="userSpaceOnUse" x1="124" y1="286" x2="488" y2="81">
        <stop stop-color="var(--trail-earth)"/>
        <stop offset=".53" stop-color="var(--trail-blend)"/>
        <stop offset="1" stop-color="var(--trail-crest)"/>
      </linearGradient>
      <linearGradient id="sj-sky" gradientUnits="userSpaceOnUse" x2="0" y2="182">
        <stop stop-color="var(--trail-sky)"/><stop offset="1" stop-color="var(--trail-horizon)"/>
      </linearGradient>
      <linearGradient id="sj-lake" x2="0" y2="1">
        <stop stop-color="var(--trail-water)"/><stop offset="1" stop-color="var(--trail-shallows)"/>
      </linearGradient>
      <radialGradient id="sj-glow">
        <stop stop-color="#ffba4c" stop-opacity=".8"/><stop offset="1" stop-color="#ffc360" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="sj-sunrise">
        <stop stop-color="#fff8ca"/><stop offset="1" stop-color="#ffce80" stop-opacity="0"/>
      </radialGradient>
      <path id="sj-fir" d="M0-52-7-35-4-36-11-22-6-24-14-11-8-13-17-1-2-3-2 0H2V-3L17-1 8-13 14-11 6-24 11-22 4-36 7-35Z"/>
    </defs>
    ${sky(stage)}
    ${valley(stage)}
    ${ridge(stage)}
    ${routeMarker(location, decorative)}
  </svg></div>`;
}
