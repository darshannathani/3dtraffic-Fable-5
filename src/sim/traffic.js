import * as THREE from 'three'
import { TRAFFIC } from '../config.js'

/** Ahmedabad vehicle mix. Index = instanced mesh index. */
export const VEHICLE_TYPES = [
  { id: 'car',  frac: 0.32, len: 4.4,  vmax: 12.5, accel: 2.8 },
  { id: 'bike', frac: 0.42, len: 2.0,  vmax: 13.5, accel: 3.6 },
  { id: 'auto', frac: 0.18, len: 2.8,  vmax: 9.5,  accel: 2.6 },
  { id: 'bus',  frac: 0.08, len: 10.5, vmax: 9.0,  accel: 1.6 },
]

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

export class TrafficSim {
  /**
   * @param routes  from `buildRoutes(net)`
   * @param net     the network those routes were built on. It used to be the
   *                module-level one, which pinned the sim to the bundled
   *                region however much city the renderer had streamed in.
   */
  constructor(routes, net) {
    this.routes = routes
    this.network = net
    this.time = 0
    this.congestion = 0.7 // 0 = jammed … 1 = free flow (from TomTom)
    // Everything per-arm is sized from the junction the graph found, not the
    // four arms this file used to assume. `armCount` is 3, 4, 5 or 6 depending
    // on the junction, and arm indices are the graph's own ordering.
    const armCount = net?.armCount ?? 0
    this.armCount = armCount
    const perArm = fill => Array.from({ length: armCount }, () => fill)
    // per-arm live congestion, from TomTom or the simulated fallback
    this.armCongestion = perArm(0.7)
    // per-arm MEASURED flow (mean speed/vmax of that arm's at-grade fleet),
    // updated every step — drives the road heatmap + HUD queue panel
    this.armFlow = perArm(1)
    this.stats = { queues: perArm(0), stopped: 0, moving: 0 }
    this.density = 1
    this.vehicles = []
    this.byRoute = routes.map(() => [])
    // running mean speed/vmax per route → colours the road heatmap strip
    routes.forEach(r => { r.flow = 1 })

    // per-route capacity: bounded by physical length AND by demand weight
    // (so the quiet west lane never absorbs overflow)
    const caps = routes.map(r => {
      const byLen = Math.floor(r.len / (r.atGrade ? 6.5 : 12))
      const byWeight = Math.ceil(r.weight * 20)
      return Math.max(2, Math.min(byLen, byWeight))
    })

    let id = 0
    for (let ti = 0; ti < VEHICLE_TYPES.length; ti++) {
      const T = VEHICLE_TYPES[ti]
      const count = Math.round(TRAFFIC.VEHICLE_COUNT * T.frac)
      // weighted route pick among routes this type may use
      const eligible = routes
        .map((r, i) => ({ i, w: r.weight }))
        .filter(({ i }) => !routes[i].types || routes[i].types.includes(ti))
      const totalW = eligible.reduce((a, b) => a + b.w, 0)

      for (let k = 0; k < count; k++) {
        let r = -1
        for (let tries = 0; tries < 8 && r < 0; tries++) {
          let pick = Math.random() * totalW
          for (const e of eligible) {
            pick -= e.w
            if (pick <= 0) {
              if (this.byRoute[e.i].length < caps[e.i]) r = e.i
              break
            }
          }
        }
        if (r < 0) {
          // everything weighted is full — take the emptiest eligible lane
          // (never dump overflow into quiet low-weight lanes)
          let best = eligible[0].i, room = -Infinity
          for (const e of eligible) {
            if (routes[e.i].weight < 1) continue
            const free = caps[e.i] - this.byRoute[e.i].length
            if (free > room) { room = free; best = e.i }
          }
          r = best
        }
        const v = {
          id: id++,
          type: ti,
          route: r,
          s: 0, // spaced evenly below
          speed: T.vmax * (0.3 + Math.random() * 0.5),
          vmax: T.vmax * (0.85 + Math.random() * 0.3),
          len: T.len,
          accel: T.accel,
          jitter: (Math.random() - 0.5) * (ti === 1 ? 1.4 : 0.5),
          active: true,
        }
        this.vehicles.push(v)
        this.byRoute[r].push(v)
      }
    }

    // spread each route's fleet evenly so nothing starts overlapped
    this.byRoute.forEach((list, r) => {
      const usable = routes[r].len - 2
      const n = list.length
      list.forEach((v, i) => {
        v.s = ((i + Math.random() * 0.55) / Math.max(n, 1)) * usable
      })
    })
    this.typeCounts = VEHICLE_TYPES.map(
      (_, i) => this.vehicles.filter(v => v.type === i).length,
    )

    // route-switching support: when a vehicle finishes its path it can be
    // reassigned to a different eligible route (weight ≥ 1 so the quiet west
    // lane never gets flooded) instead of looping the identical path forever.
    this.caps = caps
    this._reassign = []
    this._eligible = VEHICLE_TYPES.map((_, ti) =>
      routes
        .map((r, i) => ({ i, w: r.weight }))
        .filter(({ i }) =>
          (!routes[i].types || routes[i].types.includes(ti)) && routes[i].weight >= 1),
    )

    // scratch objects for matrix writes
    this._m = new THREE.Matrix4()
    this._p = new THREE.Vector3()
    this._q = new THREE.Quaternion()
    this._e = new THREE.Euler()
    this._sc = new THREE.Vector3()
  }

  setDensity(f) {
    this.density = f
    for (const v of this.vehicles) {
      v.active = ((v.id * 0.61803398875) % 1) < f
    }
  }

  /** Feed per-arm congestion (0 jammed … 1 free) from live/simulated data. */
  setArmCongestion(arms) {
    if (!arms) return
    for (let i = 0; i < this.armCount; i++) {
      if (arms[i] != null) this.armCongestion[i] = arms[i]
    }
  }

  step(dt) {
    this.time += dt

    // per-arm accumulators for measured flow + queue stats
    const armSum = new Array(this.armCount).fill(0)
    const armCnt = new Array(this.armCount).fill(0)
    const queues = new Array(this.armCount).fill(0)
    let stopped = 0, moving = 0

    for (let r = 0; r < this.routes.length; r++) {
      const route = this.routes[r]
      const arm = route.entryArm
      const list = this.byRoute[r]
      if (!list.length) continue
      list.sort((a, b) => a.s - b.s)

      // this route's congestion: at-grade lanes follow their arm; the
      // flyover stays expressway-fast regardless (it never signals)
      const armC = (arm >= 0 ? this.armCongestion[arm] : null) ?? this.congestion
      const cong = route.atGrade ? armC : Math.max(0.8, this.congestion)

      let flowSum = 0, flowCnt = 0

      for (let k = list.length - 1; k >= 0; k--) {
        const v = list[k]
        if (!v.active) continue

        let target = v.vmax * (0.3 + 0.7 * cong)
        if (!route.atGrade) target *= 1.35

        // follow the leader (two-wheelers squeeze tighter)
        let lead = null
        for (let m = k + 1; m < list.length; m++) {
          if (list[m].active) { lead = list[m]; break }
        }
        if (lead) {
          const gap = lead.s - lead.len * 0.5 - (v.s + v.len * 0.5)
          const safe = (v.type === 1 ? 1.1 : 2.2) + v.speed * 0.7
          if (gap < safe) {
            target = Math.min(target, Math.max(0, lead.speed + (gap - safe) * 1.2))
          }
          if (gap < 0.8) target = 0
        }

        // open, unsignalised junction: everyone filters slowly through
        // the box under the bridge (the flyover never slows)
        if (route.atGrade && Math.abs(v.s - route.sJC) < 34) {
          target = Math.min(target, 5.5 + (v.id % 5) * 0.4)
        }

        const prev = v.speed
        const diff = target - v.speed
        v.speed = Math.max(0, v.speed + clamp(diff, -8 * dt, v.accel * dt))
        // brake intensity: hard deceleration (max ~8 m/s²) OR crawling
        v.brake = clamp((prev - v.speed) / dt / 6, 0, 1)
        if (v.speed < 1.2) v.brake = Math.max(v.brake, 0.55)
        v.s += v.speed * dt
        if (v.s >= route.len - 1) {
          v.s -= route.len - 1
          v.speed = Math.min(v.speed, 6)
          // most vehicles pick a fresh route through the junction next lap,
          // so the fleet's turning mix keeps changing (deferred to avoid
          // mutating byRoute lists mid-iteration)
          if (Math.random() < 0.6) this._reassign.push({ v, from: r })
        }

        // stats
        const ratio = v.speed / v.vmax
        flowSum += ratio; flowCnt++
        if (v.speed < 1.2) stopped++; else moving++
        if (route.atGrade && arm >= 0) {
          armSum[arm] += ratio; armCnt[arm]++
          if (v.speed < 1.2 && Math.abs(v.s - route.sJC) < 46) queues[arm]++
        }
      }

      // smooth the per-route flow so the heatmap doesn't strobe
      const rf = flowCnt ? flowSum / flowCnt : 1
      route.flow += (rf - route.flow) * 0.08
    }

    for (let a = 0; a < this.armCount; a++) {
      const af = armCnt[a] ? armSum[a] / armCnt[a] : 1
      this.armFlow[a] += (af - this.armFlow[a]) * 0.08
    }
    this.stats = { queues, stopped, moving }

    // process route switches now that all per-route lists are done iterating
    if (this._reassign.length) {
      for (const { v, from } of this._reassign) {
        const elig = this._eligible[v.type]
        if (!elig.length) continue
        let total = 0
        for (const e of elig) total += e.w
        let pick = Math.random() * total
        let target = elig[0].i
        for (const e of elig) { pick -= e.w; if (pick <= 0) { target = e.i; break } }
        if (target === from) continue
        if (this.byRoute[target].length >= this.caps[target]) continue
        const list = this.byRoute[from]
        const idx = list.indexOf(v)
        if (idx >= 0) list.splice(idx, 1)
        v.route = target
        v.s = 0
        v.speed = Math.min(v.speed, 5)
        this.byRoute[target].push(v)
      }
      this._reassign.length = 0
    }
  }

  /** Write every vehicle into its type's InstancedMesh. */
  writeInstances(meshes) {
    const counters = [0, 0, 0, 0]
    const { _m: m, _p: p, _q: q, _e: e, _sc: sc } = this
    for (const v of this.vehicles) {
      const idx = counters[v.type]++
      v._idx = idx // instance slot, so the colour pass can find this vehicle
      const mesh = meshes[v.type]
      if (!mesh) continue
      if (!v.active) {
        sc.set(0, 0, 0)
        p.set(0, -10, 0)
        q.identity()
      } else {
        const route = this.routes[v.route]
        const k = clamp(Math.floor(v.s), 0, route.n - 1)
        const f = v.s - k
        const i3 = k * 3
        const x0 = route.xyz[i3], y0 = route.xyz[i3 + 1], z0 = route.xyz[i3 + 2]
        const x1 = route.xyz[i3 + 3], y1 = route.xyz[i3 + 4], z1 = route.xyz[i3 + 5]
        const h0 = route.heading[k]
        let dh = route.heading[k + 1] - h0
        if (dh > Math.PI) dh -= Math.PI * 2
        if (dh < -Math.PI) dh += Math.PI * 2
        const h = h0 + dh * f
        // lateral jitter (bikes weave)
        const lx = Math.cos(h) * v.jitter
        const lz = -Math.sin(h) * v.jitter
        p.set(
          x0 + (x1 - x0) * f + lx,
          y0 + (y1 - y0) * f,
          z0 + (z1 - z0) * f + lz,
        )
        e.set(0, h, 0)
        q.setFromEuler(e)
        sc.set(1, 1, 1)
      }
      m.compose(p, q, sc)
      mesh.setMatrixAt(idx, m)
    }
    for (const mm of meshes) {
      if (mm) mm.instanceMatrix.needsUpdate = true
    }
  }

  /**
   * Move every route by a scene-frame shift, for when the world rebases.
   *
   * Rebasing is a change of FRAME, not of place: the same tarmac, re-expressed
   * about a new origin. Rebuilding the routes would be the obvious response
   * and the wrong one — it throws away every vehicle's position and restarts
   * the traffic. Translating keeps each vehicle's `s` (its distance along its
   * route) exactly as valid as it was, so nothing on screen moves at all.
   */
  translate(dx, dz) {
    if (!dx && !dz) return
    for (const r of this.routes) {
      for (let k = 0; k <= r.n; k++) {
        r.xyz[k * 3] += dx
        r.xyz[k * 3 + 2] += dz
      }
    }
  }
}
