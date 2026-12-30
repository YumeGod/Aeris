import { afterglow, timing } from '../../motion/motion.ts'

interface SelectionStep {
  dt: number
  live: boolean
  opening: boolean
  open: boolean
  attached: boolean
  folding: boolean
  y: number
  rowH: number
  rowOffset: number
}

export const ease = (start: number, end: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - start) / (end - start)))
  return x * x * (3 - 2 * x)
}

// One spring drives both the optical seam and the SVG fallback. Keep the
// old attachment point while a move reverses, even across a column fold.
export function selectionSpring() {
  let py = 0, vy = 0, init = true
  let tail = 0,
    tailV = 0,
    age = 1,
    direction = 0,
    aim: number | null = null
  let bond = 1,
    initialBond = 1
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
  let echoMs = Infinity

  function stretchAt(phase: number) {
    const old = initialBond * (1 - ease(0.015, 0.55, peel))
    const wait = !carrying ? 0 : Math.min(0.08, Math.max(0, (timing.returnMs - 160) / 1850))
    const approach = phase - wait * (1 - ease(0.67, 0.98, phase))
    const touch = ease(0.48, 0.76, approach)
    const settle =
      0.093 *
      Math.sin((approach - 0.694) * 18) *
      ease(0.68, 0.776, approach) *
      (1 - ease(0.8, 0.99, approach))
    return Math.max(0, old + touch + settle)
  }
  function startMove(y: number) {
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

  function advance({ dt, live, opening, open, attached, folding, y, rowH, rowOffset }: SelectionStep) {
    if (!live || opening || init || !attached)
      echoMs = Infinity
    if (Number.isFinite(echoMs)) {
      echoMs += 1000 * dt
      if (echoMs >= timing.returnMs + timing.fadeMs + timing.lingerMs) echoMs = Infinity
    }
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
      } else if (folding && aim !== y) {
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
      const period = 0.86 + (timing.hold - 320) * 0.001
      age = Math.min(1, age + dt / period)
      if (peel < 1.38) {
        if (peel < 1) {
          peel = Math.min(
            1,
            Math.max(
              peel + ((dt * 1000) / timing.hold) * (direction === pullSide ? 1 : 2.4),
              Math.abs(py - origin) / (rowH * 1.022),
            ),
          )
          if (peel === 1) {
            if (open && attached) {
              echoMs = 0
            }
            splitY = py + (origin - py) * 0.93
            splitSpan = py - splitY - 8.2 * pullSide - 5.5 * tail
          }
        } else peel += (dt * 380) / timing.returnMs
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

    return {
      py, vy, tail, age, direction, bond, peel, pullSide, pullStrength, splitY, splitSpan,
      transform, tendon: ligament(), recovery: returning(),
      echo: afterglow(echoMs, live && attached ? pullStrength : 0),
      moving: age < 1 || Number.isFinite(echoMs) || (Math.abs(vy) > 0.2 && !!rowH),
    }
  }

  return { advance, invalidate() { init = true } }
}

export type SelectionFrame = ReturnType<ReturnType<typeof selectionSpring>['advance']>
