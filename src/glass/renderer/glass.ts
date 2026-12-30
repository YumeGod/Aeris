import { reducedMotionQuery } from '../../motion/motion.ts'
import { advanceChoice, advanceLight, hoverLens, railBridge, railChoiceAtHeight } from '../optics/hover.ts'
import { actionFlow } from '../optics/actionFlow.ts'
import { advanceTilt, entryTilt, glassWave, waveDuration } from '../optics/glassWave.ts'
import { glassMaterial, skyCrop } from '../appearance.ts'
import { defaultPreferences, type Preferences } from '../../domain/model.ts'
import { frameBudget } from './frameBudget.ts'
import { lightStep } from '../optics/controlOptics.ts'
import { selectionSpring } from '../optics/selectionSpring.ts'
import { drawSelectionOutline } from './selectionOutline.ts'
import { prepareMailbox, createMailScene } from './mailScene.ts'
import { mailEnvironment } from './mailEnvironment.ts'
import { mailParts, utilityStrip, primaryTools, replyStrip, commandSelector } from '../surfaces/mailbox.ts'
import { mailControls } from './mailControls.ts'
import '../../styles/glass.css'

type Point = { x: number; y: number }

export function createGlass(mail: HTMLElement, opaque = false) {
  const part = (name: keyof typeof mailParts) => mail.querySelector<HTMLElement>(mailParts[name].selector)!
  const canvas = mail.querySelector<HTMLCanvasElement>(mailParts.canvas.selector)!
  let open = false, composing = false
  let selection: HTMLElement | null = null
  const hover = hoverLens(mail)
  const commands = actionFlow()
  const budget = frameBudget()
  const reduced = matchMedia(reducedMotionQuery)
  const cfg = { veil: 1, opacity: 1 }
  const gl = opaque ? null : canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    preserveDrawingBuffer: false,
    powerPreference: 'low-power',
  })
  let compiling = 0
  let gpu = false
  let programs: ReturnType<typeof prepareMailbox> | undefined
  let scene: ReturnType<typeof createMailScene> | undefined
  let width = 0,
    height = 0,
    ratio = 1,
    night = false,
    plain = false,
    targetNight = 0,
    neutral = 0
  let theme = defaultPreferences.background,
    mist = 0,
    dusk = +(theme === 'dusk'),
    aurora = 0,
    imageAmount = 0
  let lens: ReturnType<typeof advanceChoice>, bridge: ReturnType<typeof railBridge>
  let previousChoice: Element | null | undefined
  let point: Point | null = null, pointer: Point | null = null
  let light: ReturnType<typeof advanceLight>, tilt: ReturnType<typeof advanceTilt>
  let targetVeil = 1,
    targetFilm = 1
  let { waveStrength, highlightStrength } = defaultPreferences
  let gazeX = 0,
    gazeY = 0,
    raf = 0,
    resumeMotion = false,
    until = 0,
    last = 0
  let opening = false, sceneDirty = true
  let bodyElement: Element | null = null, account: string | undefined
  let waveTime = -2000, waveX = 0, waveY = 0
  const animated = () => !reduced.matches
  const spring = selectionSpring()
  const environment = mailEnvironment(mail, gl, () => gpu, () => { sceneDirty = true }, update)
  const { skies, loadSky } = environment

  function buffersForSize() {
    if (!gpu || !scene || !width || !height) return
    allocationPending = false
    sceneDirty = true
    if (!scene.resize(width, height, ratio)) {
      gpu = false
      mail.classList.remove('optical')
    }
  }
  const bounds = (el: Element) => el.getBoundingClientRect()
  const parts = {
    shell: part('shell'),
    stack: part('stack'),
    front: part('front'),
    rail: part('rail'),
    selectRow: part('selectRow'),
  }
  const list = part('list')
  const controls = mailControls(mail, list, parts.front, commands, end => { until = Math.max(until, end) })
  let lastRowBox: DOMRect | null = null, lastTransform: string | undefined
  let springRow: HTMLElement | null | undefined
  let modal: Element | null
  const chosenButton = () => parts.rail.querySelector('.nav-tags > .nav-item.active, .tag-section:not([inert]) .nav-item.active')
  let allocationPending = false

  function draw(t: number) {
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
    const { photo } = environment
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
    const state = spring.advance({
      dt, live, opening, open, attached: !!selection && !composing && width > 685,
      folding: folding && springRow === selection, y, rowH, rowOffset,
    })
    const { py, transform, bond, peel, pullSide, splitSpan, splitY, echo, tendon, recovery, vy, tail, age, direction } = state
    springRow = selection
    opening = false
    const clipped =
      py + rowOffset < list.scrollTop - 1 ||
      py + rowOffset + rowH > list.scrollTop + list.clientHeight + 1
    const hideRow = !rowH || clipped || (!open && !gpu) || width <= 685
    if (parts.selectRow.hidden !== hideRow) parts.selectRow.hidden = hideRow
    if (!hideRow && transform !== undefined && lastTransform !== transform) {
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
    const batching = parts.stack.hasAttribute('data-batch')
    const onHeading = commands.inbox
    if (onHeading && (single || batching || folding || mail.hasAttribute('data-arranging'))) commands.reset()
    const flow = commands.step(rect, dt, !live, blocked || (!onHeading && !open), gpu)
    const commandDrops = onHeading ? undefined : flow
    if (flow?.moving) until = Math.max(until, t + 1)
    const trail = live ? hover.step(dt, gpu, bridge?.contact, blocked) : undefined
    if (trail && Math.hypot(trail.vx, trail.vy) > .1) until = Math.max(until, t + 1)
    // The login canvas owns the moving light during handoff. The inbox
    // underneath it only needs the frames requested by data or layout changes.
    const arriving = mail.hasAttribute('data-arriving')
    const moving = () => live && !arriving && (
      t < until || tilt || (gpu && controls.moving) ||
      (light && (!light.tracking || Math.hypot(light.slipX, light.slipY) > 0.004)) ||
      state.moving
    )
    if (gpu && scene) {
      const U = scene.bindings.uniforms
      // Sample native transitions so refraction stays registered to the controls.
      const tools = parts.front.querySelector(primaryTools)
      if (sceneDirty) {
        sceneDirty = false
        const cover = photo ? width / height / (photo.width / photo.height) : 0
        U.skyCrop(...skyCrop(width, height))
        U.photoRatio(Math.min(cover, 1), cover ? Math.min(1 / cover, 1) : 0)
        U.size(width, height)
        U.glintGain(highlightStrength / 100)
      }
      U.panelAlpha(panelOpacity)
      U.controlAlpha(tools ? Number(getComputedStyle(tools).opacity) : 1)
      U.palette(mist, dusk)
      U.photoMix(imageAmount)
      U.aurora(skies.aurora.ready ? aurora : 0)
      U.opacity(cfg.opacity)
      U.pointer(light?.x ?? 0, light?.y ?? 0)
      U.presence(light?.presence ?? 0)
      if (trail) U.glide(trail.x - rect.x, trail.y - rect.y, trail.rx, trail.ry)
      U.gaze(gazeX, gazeY)
      U.tilt(tilt?.x ?? 0, tilt?.y ?? 0)
      U.slip(light?.slipX ?? 0, light?.slipY ?? 0)
      U.night(targetNight)
      U.plain(neutral)
      U.frost(cfg.veil)
      U.bond(bond)
      U.neck(tendon.offset, peel, pullSide, tendon.amount)
      U.recovery(recovery, splitSpan)
      U.echo(echo.panel, echo.row, splitY - py, echo.strength)
      U.tailGain(echo.panelGain, echo.rowGain)
      const k = live ? 1 : 0
      U.ripple(Math.tanh(vy / 565) * k, tail * k, age, direction * k)
      const extent = overlap ? 1 : 0
      const ledge = 20
      const { detail, editor, frontDrops, highlighted } = controls.sample(scene.bindings, {
        t, dt, live, step, pointer, point, rect, view, open, composing, single, folding, batching,
        blocked, selection, panelOpacity, inboxAlpha, tools, onHeading, flow,
      })
      const dock = bounds(parts.rail)
      const target = !single && dock.width ? chosenButton() : null
      const horizontal = dock.width > dock.height
      let choice
      // Keep the same button identity as its highlight flows into the header.
      // A hidden row's own bounds extend beyond the clipped panel.
      const group = target?.closest<HTMLElement>('.rail-group')
      if (target && group && (group.dataset.state === 'closed' || group.hasAttribute('data-flowing'))) {
        const toggle = group.querySelector('.rail-toggle'), panel = group.querySelector('.rail-panel')
        if (toggle && panel) choice = railChoiceAtHeight(bounds(toggle), bounds(target), bounds(panel).height)
      }
      U.glideAlpha(trail && !single ? trail.alpha : 0, choice?.light ?? 1)
      lens = advanceChoice(lens, target, horizontal, dt, live, choice?.box)
      const activeTags = target?.closest<HTMLElement>('.nav-tags')
      const viewport = activeTags || (trail?.tags ? parts.rail.querySelector<HTMLElement>('.nav-tags') : null)
      // On phones the wrapper is display:contents; the horizontal dock has no scroll clip.
      const clip = viewport?.offsetHeight ? bounds(viewport) : null
      const clipChoice = !!clip && !!activeTags && !!lens
      if (clipChoice && lens && (lens.y + lens.ry <= clip.top || lens.y - lens.ry >= clip.bottom)) lens = undefined
      const follow = trail && !single && trail.horizontal === horizontal ? trail : undefined
      bridge = railBridge(bridge, lens, follow, dt)
      if (lens) U.chosen(lens.x - rect.x, lens.y - rect.y, lens.rx, lens.ry)
      else U.chosen(0, 0, 0, 0)
      if (clip)
        U.lensClip(clip.top - rect.y, clip.bottom - rect.y, +clipChoice, trail?.tags ? 1 : 0)
      else U.lensClip(0, 0, 0, 0)
      U.lensShape(lens?.radius ?? 0, trail?.radius ?? 0, +horizontal, bridge?.reach ?? 0)
      U.lensPull(bridge?.pull ?? 0)
      // Keep the outgoing glass seam until the reader is transparent. The
      // inbox already has its full width and must not darken the whole pane.
      if (open || selection || !panelOpacity) lastRowBox = hideRow ? null : bounds(parts.selectRow)
      const surfaces = { ...parts, ...detail }
      for (const key of Object.keys(surfaces) as Array<keyof typeof surfaces>) {
        const el = surfaces[key]
        if (
          !el ||
          (covered && (key === 'stack' || key === 'rail')) ||
          ((key === 'front' || key === 'selectRow') && panelOpacity === 0)
        ) {
          U[key](0, 0, 0, 0)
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
        U[key](b.x - rect.x + w / 2, b.y - rect.y + b.height / 2, w / 2, b.height / 2)
      }
      {
        const wave = glassWave(t - waveTime, live, waveStrength)
        U.impact(wave.impact)
        U.travel(wave.travel)
        U.waveCenter(waveX, waveY)
        const foreground = frontDrops || detail.sendBox || highlighted || commandDrops
        scene.paint({
          t, ratio, moving: !!moving(), covered, editor: !!editor, modal: !!modal,
          panelOpacity, foreground: !!foreground, frontDrops, commandDrops,
        })
      }
    }
    if (gpu && !mail.classList.contains('optical')) mail.classList.add('optical')
    if (!gpu) drawSelectionOutline(mail, rect, reader, bounds(parts.selectRow), open && width > 685 && !hideRow, state)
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
  function resetLenses(switched = false) {
    lens = undefined
    controls.reset(switched)
    point = pointer = null
    light = undefined
    lastRowBox = null
    hover.reset()
    commands.reset()
  }
  function measure() {
    if (width === mail.clientWidth && height === mail.clientHeight && gpu) return
    resetLenses()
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
    spring.invalidate()
    update(mail.hasAttribute('data-arriving') ? 0 : 780)
  }
  function optics() {
    measure()
    if (!gl) return
    try {
      const prepared = prepareMailbox(gl)
      programs = prepared
      // While the login card opens, let the compositor keep running.
      // A direct inbox load has no covering panel, so paint it immediately.
      const finish = () => {
        compiling = 0
        if (gl.isContextLost()) return
        if (mail.hasAttribute('data-arriving') && prepared.pending()) {
          compiling = requestAnimationFrame(finish)
          return
        }
        try {
          scene = createMailScene(gl, canvas, prepared, budget)
          gpu = true
          buffersForSize()
          environment.initialize(scene.bindings.uniforms)
          update(0)
        } catch (e) {
          gpu = false
          console.warn('Aeris', e instanceof Error ? e.message : e)
        }
      }
      finish()
    } catch (e) {
      console.warn('Aeris', e instanceof Error ? e.message : e)
    }
  }

  const events = new AbortController(),
    { signal } = events
  const stopHover = (event?: Event) => {
    // Keep the brief touch feedback even if release precedes the next frame.
    if (!(event instanceof PointerEvent) || event.pointerType !== 'touch' || event.type === 'pointercancel') commands.leave()
    const active = !!pointer
    controls.leave()
    point = pointer = null
    if (hover.leave() || controls.overRow || active) update(580)
  }
  mail.addEventListener(
    'pointermove',
    (e) => {
      if (!animated()) return
      if (!e.isPrimary || !(e.target instanceof Element) || e.target.closest('dialog, .popover, .am-contacts, .notice')) return stopHover()
      if (e.pointerType !== 'touch') hover.track(e)
      controls.input(e.target, e)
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
  const refocus = (e: FocusEvent) => {
    if (!(e.target instanceof Element)) return
    if (e.type === 'focusin' && e.target.matches(':focus-visible')) commands.input(e.target)
    if (e.type === 'focusin' && e.target.closest('.pop-select')) stopHover()
    if (e.target.closest(`${mailParts.heading.selector},${mailParts.front.selector},.row,${utilityStrip}`)) update(620)
  }
  mail.addEventListener('focusin', refocus, { signal })
  mail.addEventListener('focusout', refocus, { signal })
  const stillHover = (e: PointerEvent) => {
    if (!(e.target instanceof Element)) return
    if (!animated() && e.target.closest(`${utilityStrip},${commandSelector}`)) {
      controls.stillHover(e.target, e)
      update(0)
    }
  }
  mail.addEventListener('pointerover', stillHover, { signal })
  mail.addEventListener('pointerout', stillHover, { signal })
  mail.addEventListener('pointercancel', stopHover, { signal })
  mail.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') stopHover(e) }, { signal })
  mail.addEventListener('keydown', e => {
    stopHover()
    if (e.target instanceof Element) controls.input(e.target)
  }, { signal })
  mail.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch') {
        stopHover()
        hover.reset()
      }
      if (!animated() || !e.isPrimary || e.button !== 0 || !(e.target instanceof Element) || e.target.closest('dialog, .popover, .am-contacts, .notice')) return
      controls.input(e.target, e)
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
      if (!(e.target instanceof Element)) return
      if (e.target.matches(`.nav-tags,${mailParts.rail.selector}`)) update(520)
      else if (e.target.matches(`${mailParts.list.selector},.reading,.am-scroll`)) update(controls.overRow ? 430 : 90)
    },
    { signal, capture: true },
  )
  mail.addEventListener(
    'transitionrun',
    (e) => {
      if (!(e.target instanceof Element)) return
      if (e.target.matches(`.base,${replyStrip},${primaryTools},.am-chip,.row,.row-actions,.current-folder,.envelope-wrap,.thread-fold,.stamps,.search-lane,.find`))
        update(560)
    },
    { signal },
  )
  mail.addEventListener(
    'animationstart',
    (e) => {
      if (!(e.target instanceof Element)) return
      if (e.target.matches(`${primaryTools},${replyStrip},.am-chip,.am-token,.paper-body,.row,.rail,.reading,.empty,.mail-load`)) update(400)
    },
    { signal },
  )
  mail.addEventListener('transitionend', e => {
    // Popups have an independent canvas. Their own fades should not wake
    // a settled fullscreen reader under the backdrop filter.
    if (e.target instanceof Element && !e.target.closest('dialog, .popover, .am-contacts, .notice, .hint')) update(0)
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
      spring.invalidate()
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
  modal = mail.querySelector('dialog[open]')
  const actions = new MutationObserver(records => {
    if (records.some(record => record.attributeName === 'data-flowing' && parts.rail.contains(record.target))) {
      if (parts.rail.querySelector('.rail-group[data-flowing]')) update(680)
    }
    if (records.some(record => record.attributeName === 'open')) modal = mail.querySelector('dialog[open]')
    // Release the page highlight as the overlay opens. Otherwise the
    // first move inside it restarts a full-screen fade behind the dialog.
    if (modal || mail.dataset.menu) stopHover()
    for (const { attributeName, target } of records) {
      if (attributeName === 'data-actions-open' && target instanceof Element) controls.rowChanged(target)
    }
    update(records.some(record => record.attributeName !== 'open') ? 540 : 0)
  })
  actions.observe(mail, { subtree: true, attributeFilter: ['data-actions-open', 'data-state', 'data-flowing', 'data-menu', 'open'] })
  loadSky(skies[theme])
  loadSky(skies.aurora)
  optics()
  return {
    refresh() {
      update(0)
    },
    sync(prefs: Preferences, isNight: boolean, id: string, writing: boolean) {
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
      composing = writing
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
      environment.wallpaper(prefs.wallpaper ?? null)
      if (switched) {
        account = id
        tilt = mail.hasAttribute('data-arriving') ? undefined : entryTilt
        mist = +(theme === 'mist')
        dusk = +(theme === 'dusk')
        aurora = +(theme === 'aurora')
        imageAmount = 0
        resetLenses(true)
        cfg.veil = targetVeil
        cfg.opacity = targetFilm
        targetNight = +night
        neutral = +plain
        spring.invalidate()
        waveTime = -2000
        if (raf) cancelAnimationFrame(raf)
        draw(performance.now())
      } else update(moving ? 780 : 0)
    },
    destroy() {
      mail.classList.remove('optical')
      hover.reset()
      commands.reset()
      events.abort()
      observer.disconnect()
      actions.disconnect()
      contentObserver.disconnect()
      cancelAnimationFrame(raf)
      cancelAnimationFrame(compiling)
      scene?.destroy()
      environment.destroy()
      programs?.destroy()
    },
  }
}
