const { createCanvas } = require('@napi-rs/canvas')
const { createNoise2D } = require('simplex-noise')
const { writeFileSync } = require('node:fs')
const path = require('node:path')
const W = 2560,
  H = 1440,
  horizon = 1102
let seed
const rand = () => {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
  return seed / 4294967296
}
const { min, max, pow, sin, cos, exp, abs, sqrt, hypot, round, floor, PI } = Math
const clip = (n, a = 0, b = 1) => (n < a ? a : n > b ? b : n),
  lerp = (a, b, t) => a + (b - a) * t
const rgb = (s) => [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16))
const mix = (a, b, t) => a.map((v, i) => lerp(v, b[i], t))
const rgba = (s, a) => 'rgba(' + rgb(s).join(',') + ',' + clip(a) + ')'
function curve(nodes, xx) {
  let i = 1
  while (i < nodes.length - 1 && xx > nodes[i][0]) i++
  const a = nodes[i - 1],
    b = nodes[i],
    t = clip((xx - a[0]) / (b[0] - a[0]))
  return lerp(a[1], b[1], t * (0.63 + 0.37 * t * (3 - 2 * t)))
}
function draw(dusk = false) {
  seed = 1573962
  const noise = createNoise2D(rand),
    n2 = createNoise2D(rand),
    n3 = createNoise2D(rand)
  const c = createCanvas(W, H),
    g = c.getContext('2d')
  function color(a, b) {
    return dusk ? b : a
  }
  let frame = g.createImageData(W, H),
    buf = frame.data
  function write(x, y, r, gr, b) {
    const i = (y * W + x) * 4
    buf[i] = r
    buf[i + 1] = gr
    buf[i + 2] = b
    buf[i + 3] = 255
  }
  function store() {
    g.putImageData(frame, 0, 0)
  }
  function read() {
    frame = g.getImageData(0, 0, W, H)
    buf = frame.data
  }
  const sky = (
    dusk
      ? [
          [0, '17112c'],
          [0.25, '40335d'],
          [0.46, '92537a'],
          [0.57, 'd17884'],
          [0.67, 'feae8c'],
          [0.76, 'fee2bb'],
        ]
      : [
          [0, '080f24'],
          [0.22, '142447'],
          [0.38, '263f76'],
          [0.49, '415b94'],
          [0.58, '776eaa'],
          [0.67, 'bc8baa'],
          [0.76, 'f4bda6'],
        ]
  ).map(([n, c]) => [n, rgb(c)])
  const haze = rgb(color('edb1b4', 'ffb494'))
  function skyAt(f) {
    let i = 1
    while (i < sky.length - 1 && sky[i][0] < f) i++
    const [t0, a] = sky[i - 1],
      [t1, b] = sky[i]
    return mix(a, b, clip((f - t0) / (t1 - t0)))
  }
  function glow(x, y, r, col, alpha, sy = 1) {
    g.save()
    g.translate(x, y)
    g.scale(1, sy)
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, r)
    gr.addColorStop(0, rgba(col, alpha))
    gr.addColorStop(0.22, rgba(col, alpha * 0.55))
    gr.addColorStop(0.6, rgba(col, alpha * 0.14))
    gr.addColorStop(1, rgba(col, 0))
    g.fillStyle = gr
    g.fillRect(-r, -r, 2 * r, 2 * r)
    g.restore()
  }
  for (let y = 0; y < horizon; y++) {
    const h = y / H
    const col = skyAt(h)
    for (let x = 0; x < W; x++) {
      const u = x / W
      const diffuse = exp(-((u - 0.58) ** 2 * 11 + (h - 0.692) ** 2 * 33))
      const cloud =
        n2(1.5 * u + 2, 5 * h + 8) * 0.25 + noise(u * 3 + 2, h * 16) * 0.24 + n3(u * 4, h * 22) * 0.15
      const veil = clip((h - 0.18) * 3.5) * clip((0.78 - h) * 4) * 0.55
      const warp = cloud * 0.65 + n2(x / 1400, y / 210) * 0.6 + n3(x / 810, y / 73) * 0.12
      const stream =
        n2(x / 950 + 6, y / 52 + warp) * 0.42 +
        noise(x / 470, y / 24 + warp * 1.9) * 0.23 +
        noise(x / 175, y / 11 + warp * 3.8) * 0.13 +
        n3(x / 85, y / 5 + warp * 7.6) * 0.07 +
        n3(x / 35, y / 2.8 + warp * 12) * 0.04
      const high = clip(stream - 0.16 + cloud * 0.6) * veil
      const nebula =
        exp(-((u - 0.185 - h * 0.368) ** 2) * 40) *
        (noise(x / 517, y / 320) + 0.9 * noise(x / 136, y / 94) + 0.33 * n2(x / 35, y / 29) + 1.6) *
        1.8
      const light = 1 - 0.15 * pow(abs((u - 0.5) * 2), 1.8) + cloud * 0.04
      write(
        x,
        y,
        col[0] * light + diffuse * 14 + high * 82 + nebula,
        col[1] * light + diffuse * 6 + high * 62 + nebula * 1.15,
        col[2] * light + diffuse * 4 + high * 58 + nebula * 2.1,
      )
    }
  }
  store()
  g.globalCompositeOperation = 'screen'
  for (let i = 0; i < 3650; i++) {
    const y = rand() * 895,
      x = i > 2600 ? ((rand() + rand() + rand() - 1.5) * 0.26 + 0.185 + (y / H) * 0.368) * W : rand() * W
    const bright = rand() ** 5,
      a = (0.14 + bright * 0.83) * clip((810 - y) / 410) * (0.45 + rand() * 0.65) * (dusk ? 0.56 : 1)
    const col = ['d1e1ff', 'dfe6ff', 'eff0ff', 'fff6e8', 'bad8ff'][floor(rand() * 5)]
    const r = 0.3 + rand() * 0.6 + bright * rand() * 0.82
    if (r > 1.23 && bright > 0.75) glow(x, y, r * 5.8, col, a * 0.47)
    g.fillStyle = rgba(col, a)
    g.beginPath()
    g.arc(x, y, r, 0, 2 * PI)
    g.fill()
  }
  const moonX = W * 0.788,
    moonY = H * 0.223,
    R = 36
  glow(moonX, moonY, R * 9, '9ab7ff', 0.105)
  glow(moonX, moonY, R * 2.6, 'd4dbff', 0.17)
  const cres = createCanvas(110, 110),
    m = cres.getContext('2d')
  m.beginPath()
  m.arc(55, 55, R, 0, PI * 2)
  m.fillStyle = '#f5f3ff'
  m.fill()
  m.globalCompositeOperation = 'destination-out'
  m.beginPath()
  m.arc(67, 44, R * 0.994, 0, PI * 2)
  m.fill()
  g.drawImage(cres, moonX - 55, moonY - 55)
  g.globalCompositeOperation = 'source-over'
  read()
  // A succession of tilted heightfields, with fluted valleys modelled in depth.
  function mountain(nodes, seed, roughness, scale, base, shade, snow, ice, fog, dir, strength = 1) {
    const low = rgb(base),
      dark = rgb(shade),
      sun = rgb(snow),
      blue = rgb(ice),
      veil = rgb(fog)
    const length = 650,
      rows = length + 2,
      w = W + 2
    const terrain = new Float32Array(w * rows),
      dist = new Float32Array(w * rows),
      height = new Float32Array(w * rows)
    const profile = new Float32Array(W + 1000)
    for (let x = 0; x < profile.length; x++) profile[x] = H * curve(nodes, (x - 500) / W)
    for (let z = 0; z < rows; z++)
      for (let xx = 0; xx < w; xx++) {
        const x = xx - 1,
          j = z * w + xx
        const t = x / scale + seed
        const ridgeZ = 62 + 34 * noise(t * 0.92, seed) + 13 * n2(t * 2.1, seed)
        const depth = z - ridgeZ,
          d = depth / scale
        const tilt = x < W * 0.48 ? 1 : -1
        const u =
          t - tilt * (0.31 * d + 0.055 * noise(t * 2.2, d * 1.8 + seed) + 0.017 * noise(t * 5, d * 4 + seed))
        const xp = clip(round(x + 500 + (u - t) * scale), 0, profile.length - 1)
        const h0 = profile[xp]
        const a = (1 - abs(noise(u * 1.14, d * 0.91 + seed))) * 0.43
        const b = (1 - abs(n2(u * 3.12, d * 1.64 + seed))) * 0.22
        const valley = (1 - abs(n3(u * 7.8, d * 3.9 + seed))) * 0.114
        const sub =
          (1 - abs(n2(u * 16.4, d * 6 + seed))) * 0.055 + (1 - abs(noise(u * 35, d * 14 + seed))) * 0.029
        const details =
          (1 - abs(n3(u * 72, d * 27 + seed))) * 0.016 +
          (1 - abs(n2(u * 160, d * 86 + seed))) * 0.008 +
          (1 - abs(noise(u * 296, d * 127 + seed))) * 0.004
        const mountainH =
          h0 +
          roughness * (0.55 - (a + b + valley + sub + details)) +
          (depth < 0 ? -depth * 2.3 : depth * (0.84 + n2(t * 0.91, d * 0.6 + seed) * 0.16))
        terrain[j] = mountainH + depth * 0.56
        height[j] = mountainH
        dist[j] = depth
      }
    const darkening = new Float32Array(rows * w)
    for (let z = 1; z < rows; z++) {
      for (let i = 1; i < w - 1; i++) {
        const x = dir > 0 ? w - 1 - i : i,
          j = z * w + x
        const edge = min(height[j + dir], darkening[j + dir] || 1e4) + 0.49
        darkening[j] = edge
      }
    }
    const depthMap = new Float32Array(W).fill(Infinity)
    // Front-to-back horizon buffer. The visible top edge of each slice hides those farther away.
    for (let z = length; z > 0; z--)
      for (let xx = 1; xx <= W; xx++) {
        const x = xx - 1,
          j = z * w + xx,
          y = terrain[j],
          last = depthMap[x]
        if (y > horizon + 1 || y >= last) continue
        depthMap[x] = y
        let top = max(0, round(y)),
          bottom = min(horizon, round(last))
        if (top >= bottom) continue
        const dz = height[j + w] - height[j - w],
          dx = height[j + 1] - height[j - 1]
        const slope = (dx * dir * 0.86 - dz * 0.23 + 0.66) / sqrt(1 + 0.25 * (dx * dx + dz * dz))
        const lit = clip(slope * 0.66 + 0.15) * (0.23 + 0.77 * clip(1 - (height[j] - darkening[j]) / 8))
        const alpine = clip((H * 0.628 - height[j] + n2(x / 90 + seed, y / 46) * 18) / 230, 0, 1)
        const frost =
          clip(
            (alpine * 0.9 +
              0.29 +
              noise(x / 46 + seed, y / 45) * 0.13 -
              0.145 * abs(dx) -
              0.07 * abs(dz) +
              0.12 * n3(x / 9, z / 5)) *
              2.6 -
              0.53,
          ) * strength
        const sh = clip(0.19 + lit * 0.58 + noise(x / 370, y / 270) * 0.08)
        const glow = clip((y / H - 0.382) * 2.46) ** 2 * 0.7
        const fleck = rand() * 2.9
        const light = clip(0.9 * lit + 0.13) * 0.9
        const r =
          lerp(lerp(lerp(dark[0], low[0], sh), lerp(blue[0], sun[0], light), frost), veil[0], glow) + fleck
        const gr =
          lerp(lerp(lerp(dark[1], low[1], sh), lerp(blue[1], sun[1], light), frost), veil[1], glow) + fleck
        const b =
          lerp(lerp(lerp(dark[2], low[2], sh), lerp(blue[2], sun[2], light), frost), veil[2], glow) + fleck
        for (; top < bottom; top++) write(x, top, r, gr, b)
      }
  }
  mountain(
    [
      [0, 0.51],
      [0.12, 0.57],
      [0.29, 0.502],
      [0.33, 0.565],
      [0.379, 0.53],
      [0.413, 0.585],
      [0.44, 0.56],
      [0.49, 0.61],
      [0.54, 0.562],
      [0.57, 0.605],
      [0.605, 0.543],
      [0.65, 0.57],
      [0.735, 0.484],
      [0.811, 0.565],
      [1, 0.5],
    ],
    6,
    116,
    220,
    ...(dusk
      ? ['f1a29c', 'b96080', 'ffd1af', 'd88795', 'ffbc95']
      : ['a49ed1', '626da3', 'efbdd4', 'a6a5cd', 'd39cae']),
    1,
    0.44,
  )
  mountain(
    [
      [0, 0.32],
      [0.04, 0.353],
      [0.068, 0.341],
      [0.089, 0.362],
      [0.127, 0.289],
      [0.145, 0.305],
      [0.16, 0.333],
      [0.185, 0.323],
      [0.227, 0.414],
      [0.252, 0.399],
      [0.283, 0.436],
      [0.32, 0.492],
      [0.348, 0.48],
      [0.405, 0.585],
      [0.46, 0.61],
      [0.55, 0.712],
      [0.64, 0.64],
      [0.68, 0.61],
      [0.742, 0.49],
      [0.8, 0.441],
      [0.839, 0.42],
      [0.88, 0.358],
      [0.907, 0.398],
      [0.933, 0.352],
      [0.965, 0.318],
      [1, 0.353],
    ],
    19,
    212,
    340,
    ...(dusk
      ? ['a75873', '372845', 'ffd4bc', '824e71', 'd8818c']
      : ['3c5485', '101b39', 'bbaaca', '465b91', 'a98da9']),
    1,
    0.88,
  )
  store()
  function tree(x, y, h, col) {
    g.beginPath()
    g.moveTo(x, y - h)
    const spread = (0.1 + 0.12 * rand()) * h
    for (let i = 1; i <= 13; i++) {
      let f = i / 13
      g.lineTo(x + f * spread * (0.7 + 0.65 * rand()), y - h + f * h * 0.97)
      g.lineTo(x + f * spread * (0.4 + 0.25 * rand()), y - h + f * h * 0.91)
    }
    g.lineTo(x, y + 1)
    for (let i = 13; i >= 1; i--) {
      const f = i / 13
      g.lineTo(x - f * spread * (0.58 + 0.62 * rand()), y - h + f * h * 0.98)
      g.lineTo(x - f * spread * (0.43 + 0.29 * rand()), y - h + f * h * 0.84)
    }
    g.closePath()
    g.fillStyle = col
    g.fill()
  }
  function ridge(nodes, seed, r, ht, top, btm, coast, trees = 1) {
    const profile = []
    for (let x = 0; x < W; x++) {
      const y =
        H * curve(nodes, x / W) +
        r *
          (noise(x / 360, seed) * 0.46 +
            n2(x / 141, seed) * 0.23 +
            n3(x / 53, seed) * 0.1 +
            noise(x / 20, seed) * 0.044 +
            noise(x / 6, seed) * 0.018)
      profile.push(y)
    }
    const grad = g.createLinearGradient(0, min(...profile), 0, coast)
    grad.addColorStop(0, '#' + top)
    grad.addColorStop(1, '#' + btm)
    g.beginPath()
    g.moveTo(0, coast)
    for (let x = 0; x < W; x++) g.lineTo(x, min(profile[x], coast))
    g.lineTo(W, coast)
    g.closePath()
    g.fillStyle = grad
    g.fill()
    for (let row = 0; row < 4; row++)
      for (let x = 0; x < W; x += max(0.48, ht * (0.026 + rand() * 0.13))) {
        const y = profile[floor(x)] + row * ht * 0.36
        if (y > coast - 1) continue
        const h = ht * (0.27 + 0.64 * rand() + 0.26 * noise(x / 53, seed)) * (rand() > 0.982 ? 1.52 : 1)
        tree(x, y, h, grad)
      }
    return profile
  }
  ridge(
    [
      [0, 0.377],
      [0.105, 0.49],
      [0.14, 0.525],
      [0.164, 0.523],
      [0.234, 0.599],
      [0.328, 0.597],
      [0.4, 0.665],
      [0.5, 0.702],
      [0.535, 0.669],
      [0.569, 0.664],
      [0.594, 0.624],
      [0.62, 0.638],
      [0.674, 0.572],
      [0.706, 0.589],
      [0.745, 0.548],
      [0.79, 0.544],
      [0.863, 0.454],
      [0.975, 0.444],
      [1, 0.457],
    ],
    33,
    58,
    5,
    color('18294f', '472746'),
    color('7579a2', 'b86876'),
    horizon,
  )
  ridge(
    [
      [0, 0.475],
      [0.128, 0.552],
      [0.204, 0.629],
      [0.253, 0.635],
      [0.33, 0.679],
      [0.381, 0.696],
      [0.445, 0.689],
      [0.492, 0.749],
      [0.536, 0.735],
      [0.561, 0.702],
      [0.594, 0.69],
      [0.617, 0.674],
      [0.643, 0.681],
      [0.682, 0.639],
      [0.739, 0.61],
      [0.831, 0.566],
      [0.897, 0.498],
      [0.98, 0.486],
      [1, 0.461],
    ],
    2,
    39,
    8,
    color('101b34', '36203c'),
    color('4b5384', '844865'),
    horizon,
  )
  ridge(
    [
      [0, 0.489],
      [0.083, 0.558],
      [0.152, 0.608],
      [0.2, 0.647],
      [0.241, 0.666],
      [0.283, 0.662],
      [0.336, 0.705],
      [0.4, 0.719],
      [0.47, 0.785],
      [0.591, 0.815],
      [0.644, 0.712],
      [0.704, 0.696],
      [0.732, 0.661],
      [0.794, 0.646],
      [0.894, 0.545],
      [1, 0.518],
    ],
    23,
    31,
    14,
    color('091328', '24192e'),
    color('252e52', '55314b'),
    horizon,
  )
  function village(cx, cy, spread, n) {
    g.save()
    g.globalCompositeOperation = 'screen'
    for (let i = 0; i < n; i++) {
      const x = cx + (rand() + rand() + rand() - 1.5) * spread,
        y = cy - rand() * rand() * 9 - abs(x - cx) * 0.03 * (rand() + 0.1)
      const col = rand() > 0.32 ? 'ffb269' : 'ffebb4'
      const bright = rand() * 0.52 + 0.31
      glow(x, y, 3 + rand() * 6, col, bright * 0.3)
      g.fillStyle = rgba(col, bright)
      g.fillRect(x, y, 0.9 + rand() * 1.8, rand() + 0.8)
    }
    g.restore()
  }
  village(1030, horizon - 4, 58, 47)
  village(1650, horizon - 8, 80, 65)
  village(1460, horizon - 5, 34, 17)
  read()
  for (let y = horizon; y < H; y++) {
    const depth = (y - horizon) / (H - horizon)
    for (let x = 0; x < W; x++) {
      const k =
        n3(x / (8 + depth * 82), y * 0.76) +
        0.37 * noise(x / (3 + depth * 23), y * 1.74) +
        0.36 * n2(x / 123, y * 0.095)
      const sy = round(clip(2 * horizon - y - 1 + k * (2 + 25 * depth) + rand() * depth * 5, 0, horizon - 1))
      const sx = round(clip(x + k * 3 * depth, 0, W - 1))
      const j = (sy * W + sx) * 4,
        glow = exp(-((x / W - 0.542) ** 2) * 70)
      const gain = (1 - depth * 0.48) * (0.58 + k * 0.036)
      const sparkle = (0.33 + k * 0.19) * glow * (1 - depth * 0.45)
      const streak = clip((k - 0.75) * 1.7) * glow * (0.14 + 0.22 * rand())
      write(
        x,
        y,
        buf[j] * gain + (dusk ? 28 : 10) + haze[0] * (sparkle * 0.4 + streak * 0.23),
        buf[j + 1] * gain + (dusk ? 8 : 17) + haze[1] * (sparkle * 0.44 + streak * 0.32),
        buf[j + 2] * gain + (dusk ? 24 : 35) + haze[2] * (sparkle * 0.58 + streak * 0.44),
      )
    }
  }
  store()
  ridge(
    [
      [0, 0.525],
      [0.093, 0.609],
      [0.141, 0.628],
      [0.175, 0.679],
      [0.245, 0.683],
      [0.289, 0.713],
      [0.34, 0.731],
      [0.398, 0.787],
      [0.455, 0.794],
      [0.506, 0.85],
      [0.609, 0.851],
      [0.639, 0.759],
      [0.703, 0.714],
      [0.75, 0.718],
      [0.782, 0.685],
      [0.831, 0.672],
      [0.91, 0.608],
      [1, 0.572],
    ],
    49,
    41,
    19,
    color('0d1428', '27162b'),
    color('182244', '482640'),
    1147,
  )
  village(807, 1143, 89, 45)
  village(1750, 1141, 123, 64)
  ridge(
    [
      [0, 0.632],
      [0.074, 0.684],
      [0.117, 0.671],
      [0.176, 0.691],
      [0.207, 0.731],
      [0.244, 0.74],
      [0.303, 0.811],
      [0.353, 0.837],
      [0.406, 0.856],
      [0.544, 0.931],
      [0.614, 0.919],
      [0.645, 0.839],
      [0.685, 0.834],
      [0.719, 0.788],
      [0.789, 0.768],
      [0.856, 0.705],
      [0.938, 0.681],
      [1, 0.635],
    ],
    28,
    55,
    30,
    color('080e1f', '201329'),
    color('101931', '301a31'),
    1215,
  )
  ridge(
    [
      [0, 0.681],
      [0.038, 0.709],
      [0.085, 0.749],
      [0.119, 0.733],
      [0.184, 0.802],
      [0.284, 0.852],
      [0.35, 0.921],
      [0.474, 0.999],
      [0.54, 1.1],
      [0.58, 1.04],
      [0.635, 0.953],
      [0.7, 0.917],
      [0.791, 0.823],
      [0.855, 0.786],
      [0.914, 0.753],
      [1, 0.715],
    ],
    75,
    45,
    56,
    color('060b16', '160f22'),
    color('0b1125', '1f1226'),
    1300,
  )
  ridge(
    [
      [0, 0.831],
      [0.146, 0.879],
      [0.188, 0.923],
      [0.269, 0.944],
      [0.334, 1.002],
      [0.415, 1.11],
      [0.6, 1.1],
      [0.63, 1.034],
      [0.716, 0.96],
      [0.77, 0.916],
      [0.867, 0.91],
      [0.924, 0.824],
      [1, 0.785],
    ],
    18,
    76,
    88,
    color('030810', '0c0a15'),
    color('060a16', '140d19'),
    H + 5,
  )
  read()
  for (let i = 0; i < buf.length; i += 4) {
    const x = ((i / 4) % W) / W,
      y = floor(i / 4 / W) / H
    const grain = (rand() + rand() + rand() - 1.5) * 4.8
    const gain =
      1 -
      0.22 * pow(clip((abs(x - 0.5) * 2) ** 2 + (y - 0.5) ** 2 * 1.5), 1.5) -
      0.23 * clip((y - 0.87) * 7.8)
    for (let a = 0; a < 3; a++) buf[i + a] = buf[i + a] * gain + grain
  }
  store()
  const name = dusk ? 'dusk' : 'alpine'
  writeFileSync(path.resolve(__dirname, '../assets/' + name + '.jpg'), c.toBuffer('image/jpeg', 94))
  const preview = createCanvas(1280, 720),
    pg = preview.getContext('2d')
  pg.imageSmoothingQuality = 'high'
  pg.drawImage(c, 0, 0, 1280, 720)
  writeFileSync(path.resolve(__dirname, name + '.png'), preview.toBuffer('image/png'))
}
draw(false)
draw(true)
