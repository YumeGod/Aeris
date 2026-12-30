import { afterglow, timing } from './motion.ts'
import { advanceChoice, advanceLens, advanceLight, hoverLens, lensTarget, railBridge, railChoiceAtHeight } from './hover.ts'
import { bindDrops, menuLens } from './menuLens.ts'
import { actionFlow } from './actionFlow.ts'
import { editorLens } from './editorLens.ts'
import { surfaceContact } from './contact.ts'
import { advanceTilt, entryTilt, glassWave, waveDuration } from './glassWave.ts'
import { glassMaterial, skyCrop, skyPhotos } from './appearance.ts'
import { defaultPreferences } from './model.ts'
import { checkGlass, glassShaders, linkGlass } from './glassShaders.ts'
import { frameBudget } from './frameBudget.ts'
import { focusAmount, lightStep, refractionPower } from './controlOptics.ts'
import fs from './glass.frag?raw'
import './glass.css'

const detailTargets = [
  '.am-token', '.am-chip:not(.am-leaving) .am-peek', '.remote-fetch-failed button',
  '.am-choose', '.thread-toggle', '.thread-range', '.am-token button:last-child', '.am-remove',
  '.am-head button', '.header .back',
].join(',')

// The field and the hit area stay still. Only their refracted image
// follows the pointer, using the same spring as the navigation rail.
function toolTarget(button, area, offset, point, strength) {
  const b = button.getBoundingClientRect()
  const inset = button.matches('.row-actions .ico, .erase') ? 2 : 0
  const x = b.left - area.left + inset, y = b.top - area.top + offset + inset
  const width = b.width - 2 * inset, height = b.height - 2 * inset
  const radius = parseFloat(getComputedStyle(button).borderTopLeftRadius) || 18
  const aim = point && point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom
    ? { x: Math.max(x, Math.min(x + width, point.x - area.left)),
        y: Math.max(y, Math.min(y + height, point.y - area.top + offset)) }
    : { x: x + width / 2, y: y + height / 2 }
  return lensTarget(aim, [{ x, y, width, height, radius, strength }], true)
}

export function createGlass(mail, opaque = false) {
  const q = (s) => mail.querySelector(s),
    canvas = q('.glass-canvas')
  let open = false,
    composing = null,
    selection = null
  const hover = hoverLens(mail)
  const commands = actionFlow()
  const utilities = menuLens(q('.utilities'), 'utilities')
  const budget = frameBudget()
  const rowContact = surfaceContact(), fieldContact = surfaceContact()
  let scopeStrip, scopeLens, routingGroup, routingLens, messageLenses
  let writingArea, writingLens
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const canHover = matchMedia('(hover: hover) and (pointer: fine)')
  const cfg = {
    refraction: refractionPower,
    veil: 1,
    opacity: 1,
    depth: 1,
    relief: 1,
    motion: true,
    flow: 1,
    join: 1,
    ...timing,
  }
  const gl = opaque ? null : canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    preserveDrawingBuffer: false,
    powerPreference: 'low-power',
  })
  let compiling = 0
  let gpu = false,
    program,
    present,
    region,
    U = {},
    width = 0,
    height = 0,
    ratio = 1,
    night = false,
    plain = false,
    targetNight = 0,
    searchFocus = 0,
    folderFocus = 0,
    headerFocus = 0,
    headerButton,
    neutral = 0
  let theme = defaultPreferences.background,
    mist = 0,
    dusk = +(theme === 'dusk'),
    aurora = 0,
    imageAmount = 0
  let lens, bridge, previousChoice, rowLens, hoveredRow, rowActions
  let detailLens, detailArea, detailTarget, shortcutLens, shortcutRow
  let point = null, pointer = null, light, tilt
  let targetVeil = 1,
    targetFilm = 1
  let { waveStrength, highlightStrength } = defaultPreferences
  let gazeX = 0,
    gazeY = 0,
    raf = 0,
    resumeMotion = false,
    until = 0,
    last = 0,
    py = 0,
    vy = 0,
    init = true
  const animated = () => cfg.motion && !reduced.matches
  // Only decode the optional landscapes when selected. The three photos
  // share a crop so their horizon stays level during a crossfade.
  const skies = {
    glow: { file: skyPhotos.glow, name: 'scenery', unit: 2, image: new Image() },
    aurora: { file: 'aurora.svg', name: 'waterLight', unit: 3, image: new Image() },
    mist: { file: skyPhotos.mist, name: 'rainVeil', unit: 4, image: new Image() },
    dusk: { file: skyPhotos.dusk, name: 'eveningTide', unit: 5, image: new Image() },
  }
  let photoTexture,
    photo = null,
    source = null,
    photoURL,
    account,
    buffer
  let refreshed,
    sceneDirty = true,
    buffers = [],
    waveTime = -2000,
    waveX = 0,
    waveY = 0
  let tail = 0,
    tailV = 0,
    age = 1,
    direction = 0,
    aim = null
  let bond = 1,
    initialBond = 1,
    opening = false
  let origin = 0,
    peel = 2,
    pullSide = 0,
    pullStrength = 0,
    carrying = false,
    travelFrom = 0
  let splitY = 0,
    splitSpan = 0
  const returning = () => (peel <= 1 || peel >= 1.38 ? 0 : Math.min(1, (peel - 1) / 0.38))
  // Independent of the click highlight: anchor this one to the pinched glass.
  let echoMs = Infinity,
    bodyElement = null
  function afterWave() {
    return afterglow(echoMs, animated() && selection && composing === null && width > 685 ? pullStrength : 0)
  }
  const ease = (start, end, t) => {
    const x = Math.min(1, Math.max(0, (t - start) / (end - start)))
    return x * x * (3 - 2 * x)
  }
  function stretchAt(phase) {
    const old = initialBond * (1 - ease(0.015, 0.55, peel))
    const wait = !carrying ? 0 : Math.min(0.08, Math.max(0, (cfg.returnMs - 160) / 1850))
    const approach = phase - wait * (1 - ease(0.67, 0.98, phase))
    const touch = ease(0.48, 0.76, approach)
    const settle =
      0.093 *
      Math.sin((approach - 0.694) * 18) *
      ease(0.68, 0.776, approach) *
      (1 - ease(0.8, 0.99, approach))
    return Math.max(0, old + touch + settle)
  }
  function startMove(y) {
    echoMs = Infinity
    direction = Math.sign(y - py)
    aim = y
    age = 0
    initialBond = bond
    travelFrom = py
    if (peel < 1.38) {
      carrying = true
      return
    }
    carrying = bond > 0.43
    if (carrying) {
      origin = py
      peel = 0
      pullSide = direction
      pullStrength = ease(0.37, 0.81, bond)
    } else {
      initialBond = 0
      age = 0.26
    }
  }
  function ligament() {
    const t = returning()
    const a = ease(0.115, 0.328, peel) * (1 - ease(1.03, 1.38, peel)) * pullStrength
    return { offset: t > 0 ? splitY - py : (origin - py) * 0.93, amount: a }
  }
  function buffersForSize() {
    if (!gpu || !refreshed || !width || !height) return
    allocationPending = false
    sceneDirty = true
    canvas.width = Math.max(1, Math.round(width * ratio))
    canvas.height = Math.max(1, Math.round(height * ratio))
    gl.activeTexture(gl.TEXTURE0)
    for (const item of buffers) {
      gl.bindTexture(gl.TEXTURE_2D, item.map)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        canvas.width,
        canvas.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      )
      gl.bindFramebuffer(gl.FRAMEBUFFER, item.target)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, item.map, 0)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gpu = false
        mail.classList.remove('optical')
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindTexture(gl.TEXTURE_2D, null)
  }
  function initGL() {
    if (!gl) return
    function build(program) {
      const uniforms = {}
      for (const k of [
        'wallpaper',
        'readRegion',
        ...Object.values(skies).map((sky) => sky.name),
        'aurora',
        'skyCrop',
        'shell',
        'searchBox',
        'composeBox',
        'sendBox',
        'insertBox',
        'listViewport',
        'rowFlow',
        'lastFlow',
        'fieldFlow',
        'rowPhase',
        'lastPhase',
        'fieldPhase',
        'searchLight',
        'photoRatio',
        'photoMix',
        'palette',
        'gaze',
        'slip',
        'panelAlpha',
        'controlAlpha',
        'opacity',
        'size',
        'dpr',
        'night',
        'plain',
        'power',
        'frost',
        'lift',
        'pointer',
        'presence',
        'front',
        'stack',
        'rail',
        'selectRow',
        'below',
        'layer',
        'finalLayer',
        'detailBox',
        'detailLight',
        'folderBox',
        'headerBox',
        'syncBox',
        'batchBox',
        'findBox',
        'filterBox',
        'toolAlpha',
        'emptyIcon',
        'listAction',
        'rowActions',
        'shortcutBox',
        'shortcutAlpha',
        'actionLight',
        'chosen',
        'glide',
        'glideAlpha',
        'lensShape',
        'lensClip',
        'lensPull',
        'tilt',
        'waveCenter',
        'impact',
        'glintGain',
        'travel',
        'relief',
        'fluid',
        'ripple',
        'bond',
        'rounding',
        'neck',
        'recovery',
        'echo',
        'tailGain',
      ])
        uniforms[k] = gl.getUniformLocation(program, k)
      return { uniforms, drops: bindDrops(gl, program), messages: bindDrops(gl, program, 'mail'),
        utilities: bindDrops(gl, program, 'rail') }
    }
    checkGlass(gl, program)
    checkGlass(gl, present)
    refreshed = build(program)
    region = gl.getUniformLocation(present, 'region')
    gl.useProgram(program)
    // Uniforms belong to the program, including across the scaled presentation
    // pass. Initialize its fixed material and samplers once per GL context.
    U = refreshed.uniforms
    gl.uniform1i(U.below, 0)
    gl.uniform1i(U.wallpaper, 1)
    gl.uniform1f(U.power, cfg.refraction)
    gl.uniform1f(U.lift, cfg.depth)
    gl.uniform1f(U.relief, cfg.relief)
    gl.uniform1f(U.fluid, 1)
    gl.uniform1f(U.rounding, cfg.join)
    buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    buffers = [0, 1].map(() => {
      const map = gl.createTexture(),
        target = gl.createFramebuffer()
      gl.bindTexture(gl.TEXTURE_2D, map)
      for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE)
      for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
        gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR)
      return { map, target }
    })
    // Validate the targets before queueing the expensive sky uploads, so
    // the status checks don't wait for the uploads and mipmaps to complete.
    gpu = true
    buffersForSize()
    function imageTexture(unit) {
      const tex = gl.createTexture()
      gl.activeTexture(unit)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE)
      for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
        gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR)
      gl.activeTexture(gl.TEXTURE0)
      return tex
    }
    photoTexture = imageTexture(gl.TEXTURE1)
    for (const sky of Object.values(skies)) {
      const unit = gl.TEXTURE0 + sky.unit
      sky.texture = imageTexture(unit)
      uploadEnvironment(sky.image, sky.texture, unit)
      gl.uniform1i(U[sky.name], sky.unit)
    }
    uploadPhoto()
  }
  const bounds = (el) => el.getBoundingClientRect()
  const parts = {
    shell: q('.case'),
    stack: q('.pile'),
    front: q('.front'),
    rail: q('.dock'),
    selectRow: q('.focus'),
  }
  const list = q('.list'), heading = q('.heading'), composeButton = q('.dock .compose')
  const syncButton = heading.querySelector('.mail-connection'), findButton = heading.querySelector('.search-icon')
  let lastRowBox = null, lastTransform, springRow, expandedRow, modal
  const chosenButton = () => parts.rail.querySelector('.nav-tags > .nav-item.active, .tag-section:not([inert]) .nav-item.active')
  function simpleGlass(stage) {
    const pane = bounds(parts.front),
      row = bounds(parts.selectRow)
    const visible =
      open &&
      width > 685 &&
      !parts.selectRow.hidden &&
      pane.width > 0 &&
      row.width > 0 &&
      pane.left > row.left
    mail.classList.toggle('joined', visible)
    if (!visible) return
    const x = pane.left - stage.left,
      y = pane.top - stage.top,
      right = x + pane.width,
      bottom = y + pane.height
    const a = row.left - stage.left,
      t = row.top - stage.top,
      h = row.height / 2,
      c = t + h,
      d = t + h * 2,
      r = 23
    const center = c - tail * 9
    const panel =
      'M ' +
      (x + 36) +
      ' ' +
      y +
      ' H ' +
      (right - 36) +
      ' q 36 0 36 36 V ' +
      (bottom - 36) +
      ' q 0 36 -36 36 H ' +
      (x + 36) +
      ' q -36 0 -36 -36 '
    const listEdge = ' H ' + (a + r) + ' q -23 0 -23 -23 V ' + (t + r) + ' q 0 -23 23 -23 H ' + (x - 51)
    const panelEnd = ' V ' + (y + 36) + ' q 0 -36 36 -36 Z'
    const reach = ease(0.28, 1, bond)
    const neck = reach * h * 0.81 + 1,
      pull = 4 * ease(0.02, 0.28, bond)
    let shape
    if (pullStrength > 0.4 && peel < 1) {
      const fixed = c + ligament().offset
      const attach = center - pullSide * ease(0, 0.64, peel) * 10
      const length = Math.hypot(attach - fixed, 22)
      const span = 0.74 + (h * 0.81 - 0.74) * Math.pow(1 - peel, 1.65)
      const mid = (fixed + attach) / 2,
        px = x - 11
      const dx = ((attach - fixed) / length) * span,
        dy = (22 / length) * span
      const nx = px + dx,
        ny = mid + dy,
        sx = px - dx,
        sy = mid - dy
      const openSize = 23 + span
      const vx = 7.1,
        vy = (attach - fixed) * 0.245
      shape =
        panel +
        ' V ' +
        (fixed + openSize) +
        ' C ' +
        x +
        ' ' +
        (fixed + span) +
        ' ' +
        Math.min(x, nx + vx) +
        ' ' +
        (ny - vy) +
        ' ' +
        nx +
        ' ' +
        ny
      shape +=
        ' C ' + (nx - vx) + ' ' + (ny + vy) + ' ' + (x - 14) + ' ' + d + ' ' + (x - 51) + ' ' + d + listEdge
      shape +=
        ' C ' +
        (x - 14) +
        ' ' +
        t +
        ' ' +
        (sx - vx) +
        ' ' +
        (sy + vy) +
        ' ' +
        sx +
        ' ' +
        sy +
        ' C ' +
        Math.min(x, sx + vx) +
        ' ' +
        (sy - vy) +
        ' ' +
        x +
        ' ' +
        (fixed - span) +
        ' ' +
        x +
        ' ' +
        (fixed - openSize) +
        panelEnd
    } else if (returning() > 0 && pullStrength > 0.4 && bond <= 0.28) {
      const fixed = c + ligament().offset,
        span = splitSpan - 1.8 * pullSide - 3.5 * tail
      // Two separate cubic outlines start at the same two cut points.
      // Rotate the round tips to face each other while their bases settle.
      function endCap(reader) {
        const u = Math.min(1, returning() * (reader ? 1 : 1.16)),
          k = (1 - u) ** 3 * (1 + 2.25 * u)
        const weight = ease(0.08, 0.86, u),
          mix = (a, b) => a + (b - a) * weight
        const height = reader ? fixed : center
        const cx = reader ? x - 11 * k : x - 16 + pull + (5 - pull) * k
        const cy = reader ? fixed + 0.5 * span * k : center - (10 * pullSide + 0.5 * span) * k
        const rad = (0.74 + 3.4 * ease(0, 0.36, u)) * (1 - ease(0.4, 0.94, u))
        const theta = Math.atan2(span, 22) * (1 - ease(0.06, 0.59, u))
        const ax = -Math.cos(theta),
          ay = Math.sin(theta),
          side = reader ? 1 : -1
        const dx = side * rad * ay,
          dy = side * rad * -ax
        const vx = side * rad * 1.333 * ax,
          vy = side * rad * 1.333 * ay
        const tip =
          ' C ' + [cx + dx + vx, cy + dy + vy, cx - dx + vx, cy - dy + vy, cx - dx, cy - dy].join(' ')
        const handle = side * 7.1 * k * (1 - ease(0.15, 0.66, u)),
          vertical = side * span * 0.245 * k
        const final = reader ? 10 : 21
        const ox = reader ? x : mix(x - 14, x - 23)
        const oy = reader ? mix(fixed + rad, height + 8) : t,
          ey = reader ? mix(fixed - rad, height - 9) : d
        const start = reader ? ' V ' + (fixed + 23.74) : ''
        const clampX = (v) => (reader ? Math.min(x, v) : v)
        const part1 = [
          ox,
          oy,
          clampX(cx + dx + handle),
          cy + dy - vertical + weight * side * final,
          cx + dx,
          cy + dy,
        ]
        const part2 = [
          clampX(cx - dx - handle),
          cy - dy + vertical - weight * side * final,
          ox,
          ey,
          reader ? x : x - 51,
          reader ? fixed - 23.74 : d,
        ]
        return start + ' C ' + part1.join(' ') + tip + ' C ' + part2.join(' ')
      }
      shape = panel + endCap(true) + panelEnd + ' M ' + (x - 51) + ' ' + d + listEdge + endCap(false) + ' Z'
    } else if (bond <= 0.28) {
      const end = x - 16 + pull
      shape =
        panel +
        ' V ' +
        (center + 32) +
        ' C ' +
        x +
        ' ' +
        (center + 8) +
        ' ' +
        (x - pull) +
        ' ' +
        (center + 10) +
        ' ' +
        (x - pull) +
        ' ' +
        center +
        ' S ' +
        x +
        ' ' +
        (center - 9) +
        ' ' +
        x +
        ' ' +
        (center - 32) +
        panelEnd
      shape +=
        ' M ' +
        (x - 51) +
        ' ' +
        d +
        listEdge +
        ' C ' +
        (x - 23) +
        ' ' +
        t +
        ' ' +
        end +
        ' ' +
        (center - 21) +
        ' ' +
        end +
        ' ' +
        center +
        ' S ' +
        (x - 23) +
        ' ' +
        d +
        ' ' +
        (x - 51) +
        ' ' +
        d +
        ' Z'
    } else {
      const pin = x - 8 - 5 * reach,
        low = center + neck,
        high = center - neck
      shape =
        panel +
        ' V ' +
        (low + 23) +
        ' Q ' +
        x +
        ' ' +
        low +
        ' ' +
        pin +
        ' ' +
        low +
        ' C ' +
        (pin - 12) +
        ' ' +
        low +
        ' ' +
        (x - 21) +
        ' ' +
        d +
        ' ' +
        (x - 51) +
        ' ' +
        d +
        listEdge
      shape +=
        ' C ' +
        (x - 21) +
        ' ' +
        t +
        ' ' +
        (pin - 12) +
        ' ' +
        high +
        ' ' +
        pin +
        ' ' +
        high +
        ' Q ' +
        x +
        ' ' +
        high +
        ' ' +
        x +
        ' ' +
        (high - 23) +
        panelEnd
    }
    q('.waterline path').setAttribute('d', shape)
    const tailLight = q('.tinywave'),
      wave = afterWave(),
      u = wave.panel
    const opacity =
      wave.strength * wave.panelGain * ease(0, 0.14, u) * (1 - ease(0.12, 1, u)) * (1 - 0.32 * u)
    tailLight.setAttribute('opacity', 0.32 * opacity)
    if (opacity > 0) {
      const radius = 57 * u * (1.49 - 0.49 * u),
        at = c + splitY - py
      tailLight.setAttribute(
        'd',
        'M ' +
          (x + 0.6) +
          ' ' +
          (at - radius) +
          ' a ' +
          radius / 2.7 +
          ' ' +
          radius +
          ' 0 0 1 0 ' +
          2 * radius,
      )
      tailLight.style.strokeWidth = String(1.2 + 1.9 * u)
    }
  }
  // Standalone actions move in content coordinates, even while scrolling.
  function detailHighlight(rect, dt, live, hit, blocked, visible) {
    let target
    if (open && !blocked) {
      if (hit && parts.front.contains(hit) && !hit.closest(':disabled, [inert], .am-contacts'))
        target = hit.closest(detailTargets)
    }
    if (target !== detailTarget && live) until = Math.max(until, performance.now() + 480)
    detailTarget = target
    if (target) {
      const area = target.closest('.am-scroll, .reading') ?? parts.front
      if (detailArea !== area) detailLens = undefined
      detailArea = area
    }
    if (!live || !visible || !detailArea?.isConnected) detailLens = undefined
    if (!target && !detailLens) {
      detailArea = undefined
      gl.uniform4f(U.detailLight, 0, 0, 0, 0)
      return
    }
    const area = bounds(detailArea)
    const offset = detailArea.scrollTop
    const aim = target && toolTarget(target, area, offset, pointer, .54)
    detailLens = advanceLens(detailLens, aim, live ? dt : 1)
    if (detailLens) {
      const { x, y, rx, ry, radius, alpha } = detailLens
      gl.uniform4f(U.detailBox, x + area.left - rect.left, y + area.top - rect.top - offset, rx, ry)
      gl.uniform4f(U.detailLight, radius, alpha, area.top - rect.top, area.bottom - rect.top)
    } else gl.uniform4f(U.detailLight, 0, 0, 0, 0)
  }
  let allocationPending = false
  // Positive x locates a shared contact, -1 lets a single rim respond
  // to approach, and zero leaves compact controls and reduced motion alone.
  function sendFlow(location, phase, flow, responsive = false) {
    if (flow) gl.uniform4f(location, flow.x, flow.shear, flow.lift, flow.speed)
    else gl.uniform4f(location, responsive ? -1 : 0, 0, 0, 0)
    gl.uniform2f(phase, flow?.left.bias ?? 0, flow?.right.bias ?? 0)
  }
  function draw(t) {
    raf = 0
    // Account switches also draw synchronously, outside the browser's
    // throttled frame queue. Defer them along with ordinary updates.
    if (document.hidden) {
      resumeMotion = true
      return
    }
    if (allocationPending && gpu) {
      if (!width || !height) return
      buffersForSize()
    }
    const rect = bounds(mail),
      dt = Math.max(0.004, Math.min(0.033, (t - last) * 0.001 || 0.016))
    if (pointer) point = { x: pointer.x - rect.left, y: pointer.y - rect.top }
    last = t
    const live = animated(),
      step = lightStep(dt, live)
    const panelOpacity = Number(getComputedStyle(parts.front).opacity)
    // Keep the outgoing row, its velocity and its neck until the reader is
    // invisible. Reopening mid-fade then picks up the same physical surface.
    if (!open && (!panelOpacity || width <= 685 || !selection?.isConnected)) selection = null
    if (!live || opening || init || composing !== null || !selection || width <= 685)
      echoMs = Infinity
    if (Number.isFinite(echoMs)) {
      echoMs += 1000 * dt
      if (echoMs >= cfg.returnMs + cfg.fadeMs + cfg.lingerMs) echoMs = Infinity
    }
    light = live && gpu ? advanceLight(light, point, dt) : undefined
    tilt = live && gpu ? advanceTilt(tilt, light?.slipX ?? 0, light?.slipY ?? 0, dt) : undefined
    // The distant sky moves much less than the glass under the pointer.
    const travel = open || composing ? 0.45 : 1
    const drift = live ? 1 - Math.exp(-dt * 9) : 1
    gazeX += ((light?.tracking ? (light.x / width - 0.5) * travel : 0) - gazeX) * drift
    gazeY += ((light?.tracking ? (light.y / height - 0.5) * travel : 0) - gazeY) * drift
    targetNight += ((night ? 1 : 0) - targetNight) * step
    neutral += ((plain ? 1 : 0) - neutral) * step
    // Keep the previous scene visible until the requested texture is ready.
    if (!skies[theme] || skies[theme].ready) {
      mist += (+(theme === 'mist') - mist) * step
      dusk += (+(theme === 'dusk') - dusk) * step
      aurora += (+(theme === 'aurora') - aurora) * step
    }
    imageAmount += (+(theme === 'wallpaper' && !!photo) - imageAmount) * step
    cfg.veil += (targetVeil - cfg.veil) * step
    if (Math.abs(cfg.veil - targetVeil) < .0001) cfg.veil = targetVeil
    cfg.opacity += (targetFilm - cfg.opacity) * step
    // The spring owns selection changes. A fold only moves its coordinate
    // system, so don't restart the spring on every layout frame.
    const folding = parts.stack.hasAttribute('data-folding')
    const view = bounds(list)
    const rowH = selection?.offsetHeight ?? 0
    const y = selection?.offsetTop ?? 0
    const rowOffset = selection && folding
      ? bounds(selection).top - view.top + list.scrollTop - y
      : 0
    let transform
    if (rowH) {
      if (live && opening) {
        py = aim = y
        vy = tail = tailV = direction = 0
        initialBond = bond = 0
        age = 0.449
        init = false
        peel = 2
        carrying = false
      } else if (!live || init || aim === null) {
        py = aim = y
        vy = tail = tailV = direction = 0
        age = bond = 1
        init = false
        peel = 2
        carrying = false
      } else if (folding && springRow === selection && aim !== y) {
        const displacement = y - aim
        py += displacement
        travelFrom += displacement
        splitY += displacement
        origin += displacement
        aim = y
      } else if (aim !== y) {
        startMove(y)
      }
      const sub = dt * 0.5
      const far = travelFrom + Math.sign(y - travelFrom) * Math.min(Math.abs(y - travelFrom), rowH * 1.15)
      const release = !carrying ? 1 : ease(0.278, 0.535, age)
      const goal = far + (y - far) * release
      for (let i = 0; i < 2; i++) {
        const force = 86 + 220 * release,
          drag = 17.5 + 12 * release
        vy += ((goal - py) * force - vy * drag) * sub
        py += vy * sub
        tailV += ((Math.tanh(vy / 565) - tail) * 430 - tailV * 23) * sub
        tail += tailV * sub
      }
      const period = 0.86 + (cfg.hold - 320) * 0.001
      age = Math.min(1, age + dt / period)
      if (peel < 1.38) {
        if (peel < 1) {
          peel = Math.min(
            1,
            Math.max(
              peel + ((dt * 1000) / cfg.hold) * (direction === pullSide ? 1 : 2.4),
              Math.abs(py - origin) / (rowH * 1.022),
            ),
          )
          if (peel === 1) {
            if (open && width > 685 && composing === null) {
              echoMs = 0
            }
            splitY = py + (origin - py) * 0.93
            splitSpan = py - splitY - 8.2 * pullSide - 5.5 * tail * cfg.flow
          }
        } else peel += (dt * 380) / cfg.returnMs
      }
      bond = stretchAt(age)
      if (age === 1) {
        direction = 0
        tail = tailV = 0
        peel = 2
        carrying = false
      }
      if (Math.abs(y - py) < 0.2 && Math.abs(vy) < 2) {
        py = y
        vy = 0
      }
      const stretch = 0.074 * Math.tanh(Math.abs(vy) / 660)
      transform =
        'translateY(' + (py + rowOffset) + 'px) scale(' + (1 - stretch * 0.32) + ',' + (1 + stretch) + ')'
    } else {
      age = bond = 1
      tail = tailV = direction = 0
      aim = null
      peel = 2
      carrying = false
    }
    springRow = selection
    opening = false
    const clipped =
      py + rowOffset < list.scrollTop - 1 ||
      py + rowOffset + rowH > list.scrollTop + list.clientHeight + 1
    const hideRow = !rowH || clipped || (!open && !gpu) || width <= 685
    if (parts.selectRow.hidden !== hideRow) parts.selectRow.hidden = hideRow
    if (!hideRow && lastTransform !== transform) {
      parts.selectRow.style.transform = transform
      lastTransform = transform
    }
    // On narrow screens the incoming reader covers the entire list.
    // Keep its backing glass until the reader has finished fading in.
    const reader = bounds(parts.front),
      rear = bounds(parts.stack)
    // On phones the list and dock fade together. Let the actual CSS
    // transition drive their lenses, including when Back reverses it.
    const inboxAlpha = width <= 685 ? Number(getComputedStyle(parts.stack).opacity) : 1
    const single = width <= 685 && open && inboxAlpha === 0
    const overlap =
      width > 685 &&
      (open || panelOpacity > 0.035) &&
      reader.width > 0 &&
      rear.width > 0 &&
      reader.left > rear.left
    const covered = single && panelOpacity === 1
    if (modal && !modal.isConnected) modal = null
    const blocked = !!(mail.dataset.menu || modal)
    const commandDrops = commands.step(rect, dt, !live, blocked || !open, gpu)
    if (commandDrops?.moving) until = Math.max(until, t + 1)
    const trail = live ? hover.step(dt, gpu, bridge?.contact, blocked) : undefined
    if (trail && Math.hypot(trail.vx, trail.vy) > .1) until = Math.max(until, t + 1)
    // The login canvas owns the moving light during handoff. The inbox
    // underneath it only needs the frames requested by data or layout changes.
    const arriving = mail.hasAttribute('data-arriving')
    const moving = () => live && !arriving && (
      t < until || tilt || (gpu && ((folderFocus > 0 && folderFocus < 1) || (headerFocus > 0 && headerFocus < 1))) ||
      (light && (!light.tracking || Math.hypot(light.slipX, light.slipY) > 0.004)) ||
      age < 1 || Number.isFinite(echoMs) || (Math.abs(vy) > 0.2 && rowH)
    )
    if (gpu) {
      // Sample native transitions so refraction stays registered to the controls.
      const tools = parts.front.querySelector('.tools')
      if (sceneDirty) {
        sceneDirty = false
        const cover = photo ? width / height / (photo.width / photo.height) : 0
        gl.uniform2f(U.skyCrop, ...skyCrop(width, height))
        gl.uniform2f(U.photoRatio, Math.min(cover, 1), cover ? Math.min(1 / cover, 1) : 0)
        gl.uniform2f(U.size, width, height)
        gl.uniform1f(U.glintGain, highlightStrength / 100)
      }
      gl.uniform1f(U.panelAlpha, panelOpacity)
      gl.uniform1f(U.controlAlpha, tools ? Number(getComputedStyle(tools).opacity) : 1)
      gl.uniform2f(U.palette, mist, dusk)
      gl.uniform1f(U.photoMix, imageAmount)
      gl.uniform1f(U.aurora, skies.aurora.ready ? aurora : 0)
      gl.uniform1f(U.opacity, cfg.opacity)
      gl.uniform2f(U.pointer, light?.x ?? 0, light?.y ?? 0)
      gl.uniform1f(U.presence, light?.presence ?? 0)
      if (trail) gl.uniform4f(U.glide, trail.x - rect.x, trail.y - rect.y, trail.rx, trail.ry)
      gl.uniform2f(U.gaze, gazeX, gazeY)
      gl.uniform2f(U.tilt, tilt?.x ?? 0, tilt?.y ?? 0)
      gl.uniform2f(U.slip, light?.slipX ?? 0, light?.slipY ?? 0)
      gl.uniform1f(U.night, targetNight)
      gl.uniform1f(U.plain, neutral)
      gl.uniform1f(U.frost, cfg.veil)
      gl.uniform1f(U.bond, bond)
      const tendon = ligament()
      gl.uniform4f(U.neck, tendon.offset, peel, pullSide, tendon.amount)
      gl.uniform2f(U.recovery, returning(), splitSpan)
      const echo = afterWave()
      gl.uniform4f(U.echo, echo.panel, echo.row, splitY - py, echo.strength)
      gl.uniform2f(U.tailGain, echo.panelGain, echo.rowGain)
      const k = live ? cfg.flow : 0
      gl.uniform4f(U.ripple, Math.tanh(vy / 565) * k, tail * k, age, direction * k)
      const extent = Math.min(1, cfg.relief) * (overlap ? 1 : 0)
      const ledge = 20
      if (expandedRow && !expandedRow.isConnected) expandedRow = null
      const focused = document.activeElement
      const byKey = focused?.matches(':focus-visible') ? focused : null
      const overList = pointer && canHover.matches && !single && pointer.x >= view.left &&
        pointer.x <= view.right && pointer.y >= view.top && pointer.y <= view.bottom
      const hit = pointer && !blocked && (overList || open)
        ? document.elementFromPoint(pointer.x, pointer.y) : null
      detailHighlight(rect, dt, live, point ? hit : byKey, blocked, panelOpacity)
      const editor = (open && composing) || (!open && panelOpacity && writingArea)
        ? parts.front.querySelector('.am-scroll') : null
      const field = heading.querySelector('.find')
      const lane = field?.parentElement
      const searchAlpha = lane && !single
        ? Number(getComputedStyle(lane).opacity) * Number(getComputedStyle(lane.parentElement).opacity)
        : 0
      searchFocus = focusAmount(searchFocus, field?.matches(':focus-within'), step)
      gl.uniform2f(U.searchLight, searchAlpha, searchFocus)
      if (editor !== writingArea) {
        writingArea = editor
        writingLens = editor ? editorLens(editor) : undefined
        fieldContact.reset()
      }
      const batching = heading.parentElement.hasAttribute('data-batch')
      const scope = single ? null : heading.querySelector(batching ? '.batch-options:not([inert])' : '.scope')
      const visible = scope?.offsetWidth ? scope : null
      if (scopeStrip !== visible) {
        scopeStrip = visible
        scopeLens = visible ? menuLens(visible) : undefined
      }
      const drops = scopeLens?.step(rect, dt, !live, !!blocked)
      refreshed.drops(drops, visible ? Number(getComputedStyle(visible.parentElement).opacity) : 0)
      const utilityDrops = utilities.step(rect, dt, !live, blocked || single)
      refreshed.utilities(single ? undefined : utilityDrops)
      if (drops?.moving || utilityDrops?.moving) until = Math.max(until, t + 1)
      // More than one message can now show its routing details inline.
      // The active recipient list owns the lens, even in an earlier reply.
      const routing = editor ? parts.front.querySelector('.am-format-drawer:not([inert]) .am-format')
        : (open || panelOpacity)
          ? (point ? hit : byKey)?.closest('.envelope-wrap[aria-hidden=false] .routing')
            ?? (routingGroup?.isConnected && routingGroup.matches('.envelope-wrap[aria-hidden=false] .routing') ? routingGroup : null)
          : null
      if (routing !== routingGroup) {
        routingGroup = routing
        routingLens = routing ? menuLens(routing) : undefined
      }
      // The format strip borrows the foreground pass only while the
      // pointer is there. Continue integrating the field underneath it.
      const toolDrops = routingLens?.step(rect, dt, !live, !!blocked)
      const writingDrops = writingLens?.step(rect, dt, !live, !!blocked, fieldContact.releaseRate)
      const frontDrops = toolDrops || writingDrops
      const activeEditor = !!writingLens && !toolDrops && live && !blocked
      if (!activeEditor) fieldContact.reset()
      const fieldMotion = activeEditor ? fieldContact.step(frontDrops, point, dt) : undefined
      sendFlow(U.fieldFlow, U.fieldPhase, fieldMotion?.flow, activeEditor)
      if (frontDrops?.moving || fieldMotion?.moving) until = Math.max(until, t + 1)
      const folder = single ? null : heading.querySelector('.current-folder')
      const lit = folder && (folder.matches('[aria-expanded=true],:focus-visible') ||
        (canHover.matches && folder.matches(':hover')))
      folderFocus = folder ? focusAmount(folderFocus, lit, step) : 0
      // Empty state and pagination are mutually exclusive last children.
      // Scope light probes to this small subtree, never to every message.
      const footer = !single && list.lastElementChild?.matches('.empty,.mail-load') ? list.lastElementChild : null
      const action = footer?.querySelector('button')
      const hot = single || blocked || batching ? null : heading.querySelector(':is(.cancel-search,.scope-picker,.erase):enabled:is(:hover,:focus-visible,[aria-expanded=true])')
      if (hot !== headerButton && hot) {
        headerButton = hot
        headerFocus = 0
      }
      headerFocus = !batching && !single && headerButton?.isConnected ? focusAmount(headerFocus, !!hot, step) : 0
      if (!headerFocus) headerButton = null
      const alpha = (el) => (el ? Number(getComputedStyle(el).opacity) : 0)
      const detail = {
        folderBox: folderFocus ? folder : null,
        headerBox: headerButton,
        syncBox: single ? null : syncButton,
        batchBox: single ? null : heading.querySelector('.batch-toggle'),
        findBox: single ? null : findButton,
        filterBox: single ? null : heading.querySelector('.filter-icon'),
        emptyIcon: footer?.querySelector('.empty-glass'),
        listAction: action,
        searchBox: searchAlpha > 0.001 ? field : null,
        composeBox: single ? null : composeButton,
        sendBox: editor && parts.front.querySelector('.am-actions .am-send'),
        insertBox: editor && tools,
      }
      // Search and selection animate the two action groups independently.
      gl.uniform4f(U.toolAlpha, alpha(detail.syncBox?.parentElement), alpha(detail.batchBox),
        alpha(detail.findBox?.parentElement), inboxAlpha)
      // The hover lens is behind the words and foreground actions. During a
      // layout transition the sheet, rather than the pointer, owns the row.
      const paused = !live || single || mail.hasAttribute('data-arranging') ||
        folding || blocked
      const focusRow = byKey && list.contains(byKey) && byKey.closest('.row')
      const activeRow = expandedRow || (overList && hit && list.contains(hit) && hit.closest('.row:hover')) || focusRow || null
      // Resolve from the actual hover state so a stationary pointer still
      // catches the row that arrives under it after a scroll or a fold.
      const row = paused || activeRow === selection ? null : activeRow
      if (row !== hoveredRow && !paused) until = Math.max(until, t + 390)
      hoveredRow = row
      if (paused) {
        messageLenses = undefined
        rowContact.reset()
      }
      else messageLenses ??= menuLens(list)
      rowLens = messageLenses?.step(rect, dt, false, false, row, rowContact.releaseRate)
      const rowMotion = !paused ? rowContact.step(rowLens, point, dt) : undefined
      sendFlow(U.rowFlow, U.rowPhase, rowMotion?.flow, !paused)
      sendFlow(U.lastFlow, U.lastPhase, rowMotion?.trail)
      if (rowLens?.moving || rowMotion?.moving) until = Math.max(until, t + 1)
      refreshed.messages(rowLens)
      // A row's shortcuts appear after a dwell and remain visible briefly
      // after pointer exit. Use their own animation, not the row hover alpha.
      const shortcuts = activeRow?.querySelector('.row-actions')
      if (shortcuts || !rowActions?.isConnected || !alpha(rowActions)) rowActions = shortcuts
      detail.rowActions = single ? null : rowActions
      // Only the active row is inspected, regardless of the inbox size.
      // As the small lens rises the group yields its light to that button.
      if (activeRow && shortcutRow !== activeRow) {
        shortcutRow = activeRow
        shortcutLens = undefined
      }
      if (paused || !shortcutRow?.isConnected) shortcutLens = shortcutRow = undefined
      const shortcut = !paused && activeRow && (byKey || hit)?.closest('.row-actions .ico:enabled, button.row-file:enabled, .row-action-toggle:enabled')
      const tool = shortcut && activeRow.contains(shortcut) ? shortcut : null
      const targetTool = tool && toolTarget(tool, view, list.scrollTop, pointer, .62)
      shortcutLens = advanceLens(shortcutLens, targetTool, dt)
      if (shortcutLens) {
        const { x, y, rx, ry, alpha: gain } = shortcutLens
        gl.uniform4f(U.shortcutBox, x + view.left - rect.left, y + view.top - rect.top - list.scrollTop, rx, ry)
        if (!tool) until = Math.max(until, t + 1)
        gl.uniform1f(U.shortcutAlpha, gain)
      } else gl.uniform1f(U.shortcutAlpha, 0)
      gl.uniform4f(U.actionLight, folderFocus * alpha(folder?.parentElement),
        alpha((action ?? detail.emptyIcon)?.parentElement), alpha(detail.rowActions),
        headerFocus * alpha(headerButton?.parentElement))
      gl.uniform2f(U.listViewport, view.top - rect.top, view.bottom - rect.top)
      const dock = bounds(parts.rail)
      const target = !single && dock.width ? chosenButton() : null
      const horizontal = dock.width > dock.height
      let choice
      // Keep the same button identity as its highlight flows into the header.
      // A hidden row's own bounds extend beyond the clipped panel.
      const group = target?.closest('.rail-group')
      if (group && (group.dataset.state === 'closed' || group.hasAttribute('data-flowing'))) {
        const head = bounds(group.querySelector('.rail-toggle')), row = bounds(target)
        choice = railChoiceAtHeight(head, row, bounds(group.querySelector('.rail-panel')).height)
      }
      gl.uniform2f(U.glideAlpha, trail && !single ? trail.alpha : 0, choice?.light ?? 1)
      lens = advanceChoice(lens, target, horizontal, dt, live, choice?.box)
      const activeTags = target?.closest('.nav-tags')
      const viewport = activeTags || (trail?.tags && q('.dock .nav-tags'))
      // On phones the wrapper is display:contents; the horizontal dock has no scroll clip.
      const clip = viewport?.offsetHeight ? bounds(viewport) : null
      const clipChoice = !!clip && !!activeTags && !!lens
      if (clipChoice && (lens.y + lens.ry <= clip.top || lens.y - lens.ry >= clip.bottom)) lens = null
      const follow = trail && !single && trail.horizontal === horizontal ? trail : null
      bridge = railBridge(bridge, lens, follow, dt)
      if (lens) gl.uniform4f(U.chosen, lens.x - rect.x, lens.y - rect.y, lens.rx, lens.ry)
      else gl.uniform4f(U.chosen, 0, 0, 0, 0)
      if (clip)
        gl.uniform4f(U.lensClip, clip.top - rect.y, clip.bottom - rect.y, +clipChoice, trail?.tags ? 1 : 0)
      else gl.uniform4f(U.lensClip, 0, 0, 0, 0)
      gl.uniform4f(U.lensShape, lens?.radius ?? 0, trail?.radius ?? 0, +horizontal, bridge?.reach ?? 0)
      gl.uniform1f(U.lensPull, bridge?.pull ?? 0)
      // Keep the outgoing glass seam until the reader is transparent. The
      // inbox already has its full width and must not darken the whole pane.
      if (open || selection || !panelOpacity) lastRowBox = hideRow ? null : bounds(parts.selectRow)
      for (const [key, el] of Object.entries({ ...parts, ...detail })) {
        if (!U[key]) continue
        if (
          !el ||
          (covered && (key === 'stack' || key === 'rail')) ||
          ((key === 'front' || key === 'selectRow') && panelOpacity === 0)
        ) {
          gl.uniform4f(U[key], 0, 0, 0, 0)
          continue
        }
        const b = key === 'selectRow' && lastRowBox ? lastRowBox
          : key === 'stack' ? rear : key === 'front' ? reader : key === 'rail' ? dock : bounds(el)
        let w = b.width
        if (extent && w > 0 && (key === 'stack' || key === 'selectRow')) {
          const tip = key === 'stack' ? ledge : -15.4 + 7.35 * bond - 1.8 * tendon.amount
          if (key === 'selectRow') w = Math.max(1, reader.left + tip - b.left)
          else w += extent * (reader.left + tip - b.right)
        }
        gl.uniform4f(U[key], b.x - rect.x + w / 2, b.y - rect.y + b.height / 2, w / 2, b.height / 2)
      }
      {
        const wave = glassWave(t - waveTime, live, waveStrength)
        gl.uniform1f(U.impact, wave.impact)
        gl.uniform1f(U.travel, wave.travel)
        gl.uniform2f(U.waveCenter, waveX, waveY)
        // No reader or toolbar in the closed inbox. A single-pane reader
        // likewise has neither a list nor a dock. Skip these passes in pairs
        // to preserve the ping-pong buffer order while a pane opens/closes.
        // With no foreground controls the reader can finish the image
        // itself. Keep the same grain, without a fullscreen copy pass.
        const foreground = frontDrops || detail.sendBox || detailLens || commandDrops
        const finalLayer = panelOpacity === 0 ? 2 : foreground ? 4 : 3
        // Keep the canvas and both textures allocated at full detail. Only
        // shrink the area shaded in motion. A final linear sample fills the
        // display, with grain still locked to display pixels. On the last
        // frame the normal full-resolution path needs no extra pass.
        const W = canvas.width, H = canvas.height
        // Relative cost of the extra overlapping layers. Keep one density
        // across the whole reader even as individual toolbar lenses appear.
        const paneCost = covered || finalLayer === 2 ? 1 : editor ? 1.88 : 1.46
        const cost = paneCost + (modal ? .8 : 0)
        const scale = moving() ? budget.scale(t, W * H, cost) : 1
        const w = Math.max(1, Math.round(W * scale)), h = Math.max(1, Math.round(H * scale))
        const scaled = w !== W || h !== H
        gl.viewport(0, 0, w, h)
        gl.uniform4f(U.readRegion, w / W, h / H, (w - .5) / W, (h - .5) / H)
        gl.uniform1f(U.dpr, ratio * scale)
        gl.uniform1i(U.finalLayer, scaled ? -1 : finalLayer)
        for (let j = 0; j <= finalLayer; j++) {
          if (covered && (j === 1 || j === 2)) continue
          if (j === 4) {
            refreshed.drops(frontDrops)
            // Layer 2 has consumed the utility pair. Reuse its uniforms here
            // without displacing a focused composer field or copied address.
            refreshed.utilities(commandDrops)
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, !scaled && j === finalLayer ? null : buffers[j % 2].target)
          gl.bindTexture(gl.TEXTURE_2D, buffers[(j + 1) % 2].map)
          gl.uniform1i(U.layer, j)
          gl.drawArrays(gl.TRIANGLES, 0, 3)
        }
        if (scaled) {
          gl.useProgram(present)
          gl.viewport(0, 0, W, H)
          gl.uniform4f(region, w / W, h / H, (w - .5) / W, (h - .5) / H)
          gl.bindFramebuffer(gl.FRAMEBUFFER, null)
          gl.bindTexture(gl.TEXTURE_2D, buffers[finalLayer % 2].map)
          gl.drawArrays(gl.TRIANGLES, 0, 3)
          gl.useProgram(program)
        }
      }
    }
    if (gpu && !mail.classList.contains('optical')) mail.classList.add('optical')
    if (!gpu) simpleGlass(rect)
    if (moving()) raf = requestAnimationFrame(draw)
    else budget.rest()
  }
  function update(ms = 780) {
    if (document.hidden) {
      if (ms > 0) resumeMotion = true
      return
    }
    // A layout-only refresh must not extend an animation. The RAF timestamp
    // can precede performance.now() even when the scene is already at rest.
    if (ms > 0 && animated()) until = Math.max(until, performance.now() + ms)
    if (!raf) raf = requestAnimationFrame(draw)
  }
  function measure() {
    if (width === mail.clientWidth && height === mail.clientHeight && gpu) return
    lens = null
    scopeStrip = scopeLens = undefined
    routingGroup = routingLens = messageLenses = undefined
    writingArea = writingLens = undefined
    rowContact.reset()
    fieldContact.reset()
    rowLens = hoveredRow = undefined
    detailLens = detailArea = detailTarget = shortcutLens = shortcutRow = undefined
    point = pointer = null
    light = undefined
    lastRowBox = null
    hover.reset()
    commands.reset()
    // A breakpoint change is an immediate relayout. Save the sliding
    // transition for an actual navigation, not a viewport resize.
    ;[...parts.stack.getAnimations(), ...parts.rail.getAnimations({ subtree: true })].forEach((animation) => {
      if ('transitionProperty' in animation) animation.finish()
    })
    width = mail.clientWidth
    height = mail.clientHeight
    budget.rest()
    ratio = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(2100000 / (width * height)))
    // Resizing a non-alpha canvas clears it to black. Allocate and render
    // together, including the resize caused by opening a software keyboard.
    allocationPending = true
    init = true
    update(mail.hasAttribute('data-arriving') ? 0 : 780)
  }
  function optics() {
    measure()
    if (!gl) return
    try {
      const parallel = gl.getExtension('KHR_parallel_shader_compile')
      program = linkGlass(gl, glassShaders + fs)
      present = linkGlass(gl, `precision highp float;
      varying vec2 uv;
      uniform vec4 region;
      uniform sampler2D image;
      void main(){
        vec2 st=min(vec2(uv.x,1.-uv.y)*region.xy,region.zw);
        vec3 c=texture2D(image,st).rgb;
        float grain=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*42283.36);
        gl_FragColor=vec4(c+(grain-.5)*.007,1.);
      }`)
      // While the login card opens, let the compositor keep running.
      // A direct inbox load has no covering panel, so paint it immediately.
      function finish() {
        compiling = 0
        if (gl.isContextLost()) return
        if (parallel && mail.hasAttribute('data-arriving') &&
            (!gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) ||
             !gl.getProgramParameter(present, parallel.COMPLETION_STATUS_KHR))) {
          compiling = requestAnimationFrame(finish)
          return
        }
        try {
          initGL()
          update(0)
        } catch (e) {
          gpu = false
          console.warn('Aeris', e.message)
        }
      }
      finish()
    } catch (e) {
      console.warn('Aeris', e.message)
    }
  }

  function uploadEnvironment(image, texture, unit) {
    gl.activeTexture(unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    if (image.naturalWidth) {
      // Stage the SVG through a canvas even at its native size. Uploading
      // the vector image directly makes WebGL rasterize its filters
      // synchronously during the transition from login.
      const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
      const extent = (n) => Math.min(limit, 2 ** Math.ceil(Math.log2(n)))
      const w = extent(image.naturalWidth), h = extent(image.naturalHeight)
      let pixels = image
      if (image === skies.aurora.image || w !== image.naturalWidth || h !== image.naturalHeight) {
        const copy = document.createElement('canvas')
        copy.width = w
        copy.height = h
        const ctx = copy.getContext('2d')
        if (ctx) {
          ctx.drawImage(image, 0, 0, w, h)
          pixels = copy
        }
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      if (pixels.width === w && pixels.height === h) {
        gl.generateMipmap(gl.TEXTURE_2D)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      }
    } else
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array([184, 212, 238, 255]),
      )
    gl.activeTexture(gl.TEXTURE0)
  }
  function uploadPhoto() {
    if (!gpu) return
    sceneDirty = true
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, photoTexture)
    if (photo) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photo)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    gl.activeTexture(gl.TEXTURE0)
  }
  function wallpaper(file) {
    if (source === file) return
    if (photoURL) URL.revokeObjectURL(photoURL)
    photo = null
    source = file
    photoURL = null
    mail.style.removeProperty('--photo')
    uploadPhoto()
    if (!file) return
    const image = new Image(),
      url = (photoURL = URL.createObjectURL(file))
    image.onload = () => {
      if (photoURL !== url) return
      mail.style.setProperty('--photo', 'url("' + url + '")')
      const limit = Math.min(3840, gpu ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 3840)
      const scale = limit / Math.max(image.width, image.height)
      if (scale < 1) {
        photo = document.createElement('canvas')
        photo.width = Math.max(1, Math.round(image.width * scale))
        photo.height = Math.max(1, Math.round(image.height * scale))
        photo.getContext('2d').drawImage(image, 0, 0, photo.width, photo.height)
      } else photo = image
      uploadPhoto()
      update(650)
    }
    image.src = url
  }
  const events = new AbortController(),
    { signal } = events
  const stopHover = (event) => {
    // Keep the brief touch feedback even if release precedes the next frame.
    if (event?.pointerType !== 'touch' || event.type === 'pointercancel') commands.leave()
    const active = !!pointer
    writingLens?.input(false)
    point = pointer = null
    if (hover.leave() || rowLens || active) update(580)
  }
  mail.addEventListener(
    'pointermove',
    (e) => {
      if (!animated()) return
      if (!e.isPrimary || e.target.closest('dialog, .popover, .am-contacts, .notice')) return stopHover()
      if (e.pointerType !== 'touch') hover.track(e)
      commands.input(e.target, e)
      utilities.input(false, e)
      scopeLens?.input(false, e)
      routingLens?.input(false, e)
      writingLens?.input(e.pointerType !== 'touch')
      // Coalesce raw viewport positions. Only draw() needs a layout read.
      pointer = { x: e.clientX, y: e.clientY }
      update(520)
    },
    { signal },
  )
  mail.addEventListener('pointerleave', stopHover, { signal })
  window.addEventListener('blur', stopHover, { signal })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopHover()
      if (raf) {
        cancelAnimationFrame(raf)
        raf = 0
        resumeMotion = true
      }
      budget.rest()
    } else {
      update(resumeMotion ? 780 : 0)
      resumeMotion = false
    }
  }, { signal })
  const refocus = (e) => {
    if (e.type === 'focusin' && e.target.matches(':focus-visible')) commands.input(e.target)
    if (e.type === 'focusin' && e.target.closest('.pop-select')) stopHover()
    if (e.target.closest('.heading,.front,.row,.utilities')) update(620)
  }
  mail.addEventListener('focusin', refocus, { signal })
  mail.addEventListener('focusout', refocus, { signal })
  const stillHover = (e) => {
    if (!animated() && e.target.closest('.utilities, .front .tools, .front .bottom')) {
      commands.input(e.target, e)
      utilities.input(false, e)
      update(0)
    }
  }
  mail.addEventListener('pointerover', stillHover, { signal })
  mail.addEventListener('pointerout', stillHover, { signal })
  mail.addEventListener('pointercancel', stopHover, { signal })
  mail.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') stopHover(e) }, { signal })
  mail.addEventListener('keydown', e => {
    stopHover()
    commands.input(e.target)
    utilities.input(true)
    scopeLens?.input(true)
    routingLens?.input(true)
  }, { signal })
  mail.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch') {
        stopHover()
        hover.reset()
      }
      if (!animated() || !e.isPrimary || e.button !== 0 || e.target.closest('dialog, .popover, .am-contacts, .notice')) return
      commands.input(e.target, e)
      utilities.input(false, e)
      scopeLens?.input(false, e)
      routingLens?.input(false, e)
      writingLens?.input(e.pointerType !== 'touch')
      const r = bounds(mail)
      waveX = e.clientX - r.left
      waveY = e.clientY - r.top
      pointer = { x: e.clientX, y: e.clientY }
      if (waveStrength) waveTime = performance.now()
      update(waveStrength ? waveDuration : 0)
    },
    { signal },
  )
  mail.addEventListener(
    'scroll',
    (e) => {
      if (e.target.matches('.nav-tags,.dock')) update(520)
      else if (e.target.matches('.list,.reading,.am-scroll')) update(rowLens ? 430 : 90)
    },
    { signal, capture: true },
  )
  mail.addEventListener(
    'transitionrun',
    (e) => {
      if (e.target.matches('.base,.quick,.tools,.am-chip,.row,.row-actions,.current-folder,.envelope-wrap,.thread-fold,.stamps,.search-lane,.find'))
        update(560)
    },
    { signal },
  )
  mail.addEventListener(
    'animationstart',
    (e) => {
      if (e.target.matches('.tools,.quick,.am-chip,.am-token,.paper-body,.row,.rail,.reading,.empty,.mail-load')) update(400)
    },
    { signal },
  )
  mail.addEventListener('transitionend', e => {
    // Popups have an independent canvas. Their own fades should not wake
    // a settled fullscreen reader under the backdrop filter.
    if (!e.target.closest('dialog, .popover, .am-contacts, .notice, .hint')) update(0)
  }, { signal })
  canvas.addEventListener(
    'webglcontextlost',
    (e) => {
      e.preventDefault()
      gpu = false
      cancelAnimationFrame(compiling)
      mail.classList.remove('optical')
      update(0)
    },
    { signal },
  )
  canvas.addEventListener(
    'webglcontextrestored',
    () => {
      width = 0
      optics()
    },
    { signal },
  )
  reduced.addEventListener(
    'change',
    () => {
      hover.reset()
      commands.reset()
      point = pointer = null
      init = true
      waveTime = -2000
      update(0)
    },
    { signal },
  )
  const contentObserver = new ResizeObserver(() => update(0))
  const observer = new ResizeObserver(measure)
  observer.observe(mail)
  // Scope touch actions and modal checks to mutations. A hidden or absent
  // panel must not force a full mailbox query for each pointer sample.
  modal = q('dialog[open]')
  const actions = new MutationObserver(records => {
    if (records.some(record => record.attributeName === 'data-flowing' && parts.rail.contains(record.target))) {
      if (parts.rail.querySelector('.rail-group[data-flowing]')) update(680)
    }
    if (records.some(record => record.attributeName === 'open')) modal = q('dialog[open]')
    // Release the page highlight as the overlay opens. Otherwise the
    // first move inside it restarts a full-screen fade behind the dialog.
    if (modal || mail.dataset.menu) stopHover()
    for (const { attributeName, target } of records) {
      if (attributeName !== 'data-actions-open') continue
      if (target.matches('.row[data-actions-open=true]')) expandedRow = target
      else if (target === expandedRow) expandedRow = undefined
    }
    update(records.some(record => record.attributeName !== 'open') ? 540 : 0)
  })
  actions.observe(mail, { subtree: true, attributeFilter: ['data-actions-open', 'data-state', 'data-flowing', 'data-menu', 'open'] })
  function loadSky(sky) {
    if (!gl || !sky || sky.image.src) return
    sky.image.onload = () => {
      sky.ready = true
      if (!gpu) return
      uploadEnvironment(sky.image, sky.texture, gl.TEXTURE0 + sky.unit)
      update(mail.hasAttribute('data-arriving') ? 0 : 780)
    }
    sky.image.src = import.meta.env.BASE_URL + sky.file
  }
  loadSky(skies[theme])
  loadSky(skies.aurora)
  optics()
  return {
    refresh() {
      update(0)
    },
    sync(prefs, isNight, id, writing) {
      const material = glassMaterial(prefs)
      const expanded = mail.dataset.spread === 'yes' && parts.front.getAttribute('aria-hidden') === 'false',
        switched = id !== account
      const chosen = chosenButton()
      const moving =
        night !== isNight ||
        theme !== prefs.background ||
        expanded !== open ||
        mail.hasAttribute('data-arranging') ||
        targetVeil !== material.frost ||
        targetFilm !== material.opacity ||
        previousChoice !== chosen ||
        !!composing !== writing
      previousChoice = chosen
      opening = expanded && !switched && (!open || opening) && !springRow
      open = expanded
      composing = writing ? true : null
      const body = parts.front.querySelector('.paper-body,.am-editor')
      if (bodyElement !== body) {
        contentObserver.disconnect()
        bodyElement = body
        if (body) {
          contentObserver.observe(body)
          for (const field of body.querySelectorAll('.am-field, .am-letter')) contentObserver.observe(field)
        }
      }
      if (expanded) {
        if (!selection?.isConnected || !selection.matches('.row[aria-current="true"]'))
          selection = list.querySelector('.row[aria-current="true"]')
      } else if (switched) selection = null
      night = isNight
      plain = prefs.background === 'plain'
      theme = prefs.background
      loadSky(skies[theme] ?? skies.glow)
      targetVeil = material.frost
      targetFilm = material.opacity
      if (highlightStrength !== prefs.highlightStrength) sceneDirty = true
      highlightStrength = prefs.highlightStrength
      waveStrength = prefs.waveStrength
      if (!waveStrength) waveTime = -2000
      wallpaper(prefs.wallpaper ?? null)
      if (switched) {
        lastRowBox = null
        account = id
        tilt = mail.hasAttribute('data-arriving') ? undefined : entryTilt
        mist = +(theme === 'mist')
        dusk = +(theme === 'dusk')
        aurora = +(theme === 'aurora')
        imageAmount = 0
        lens = null
        scopeStrip = scopeLens = undefined
        routingGroup = routingLens = messageLenses = undefined
        writingArea = writingLens = undefined
        rowContact.reset()
        fieldContact.reset()
        folderFocus = 0
        headerFocus = 0
        headerButton = null
        rowActions = undefined
        rowLens = hoveredRow = undefined
        detailLens = detailArea = detailTarget = shortcutLens = shortcutRow = undefined
        point = pointer = null
        light = undefined
        hover.reset()
        commands.reset()
        cfg.veil = targetVeil
        cfg.opacity = targetFilm
        targetNight = +night
        neutral = +plain
        init = true
        echoMs = Infinity
        waveTime = -2000
        if (raf) cancelAnimationFrame(raf)
        draw(performance.now())
      } else update(moving ? 780 : 0)
    },
    destroy() {
      mail.classList.remove('optical')
      hover.reset()
      commands.reset()
      for (const sky of Object.values(skies)) sky.image.onload = null
      events.abort()
      observer.disconnect()
      actions.disconnect()
      contentObserver.disconnect()
      cancelAnimationFrame(raf)
      cancelAnimationFrame(compiling)
      if (photoURL) URL.revokeObjectURL(photoURL)
      photoURL = null
      if (gl && program) {
        for (const b of buffers) {
          gl.deleteFramebuffer(b.target)
          gl.deleteTexture(b.map)
        }
        gl.deleteBuffer(buffer)
        for (const sky of Object.values(skies)) gl.deleteTexture(sky.texture)
        gl.deleteTexture(photoTexture)
        gl.deleteProgram(present)
        gl.deleteProgram(program)
      }
    },
  }
}
