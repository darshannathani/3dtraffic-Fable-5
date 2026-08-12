/**
 * The road network as a real graph: welded nodes, junction-to-junction edges,
 * and junctions with however many arms they actually have.
 *
 * This replaces the assumption the scene was built on — one junction, exactly
 * four arms called N/E/S/W, found by matching road names with regexes. That
 * works for Vakil Bridge and nothing else. A city has thousands of junctions
 * with three, four, five or six arms and no useful names, so arms have to be
 * derived rather than declared.
 *
 * How ways become a graph:
 *
 *   1. WELD every way vertex into a shared node. When the bake carried OSM
 *      node ids through (see scripts/build-osm.mjs), ways that meet share an
 *      id and welding is exact. Older bakes have no ids, so nearby vertices
 *      are welded by position instead — and even *with* ids, mappers in this
 *      area routinely leave adjacent ways unconnected, so a short-range
 *      positional pass runs either way.
 *   2. SPLIT each way at every welded node used by more than one way. What
 *      falls out between two such nodes is an edge.
 *   3. MERGE straight through degree-2 nodes, so an edge runs junction to
 *      junction rather than stopping at every mapping artefact.
 *
 * Coordinates are plain [x, z] scene metres, matching the rest of sim/.
 */

/** Vertices this close are the same place, in metres. */
const WELD_R = 1.5

/**
 * Vertices up to this far apart are welded when neither way carries an id for
 * them, or when two ways clearly end at each other without sharing a node.
 * Sized from the gaps mappers actually leave between adjoining ways here.
 */
const SNAP_R = 12

/**
 * Two edges meeting within this angle at a degree-2 node are the same road
 * carrying on; a sharper meeting is a real corner and stays a node.
 */
const THROUGH_ANGLE = Math.PI / 2.5

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

/**
 * Which grade a road runs at. A flyover crossing the road beneath it must not
 * become a junction with it — in plan view the two cross, but they never meet.
 * OSM says so with `layer`; where the tag is missing, `bridge`/`tunnel` imply
 * it. Ramps still connect properly because a shared OSM node id outranks this.
 */
export const levelOf = road =>
  road.layer ?? (road.bridge ? 1 : road.tunnel ? -1 : 0)

/** Normalise to (-π, π]. */
function wrapPi(a) {
  while (a > Math.PI) a -= Math.PI * 2
  while (a <= -Math.PI) a += Math.PI * 2
  return a
}

/** Scene polar angle of b as seen from a: cos → +X (east), sin → +Z (south). */
const angleOf = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0])

/** Compass bearing in degrees, 0 = north, 90 = east. Scene north is -Z. */
export function bearingOf(a, b) {
  const deg = (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180) / Math.PI
  return (deg + 360) % 360
}

// ── vertex welding ────────────────────────────────────────────────────

/**
 * A uniform grid keyed on cell coordinates, used to find nearby vertices
 * without an O(n²) sweep. Cell size is the search radius, so a lookup only
 * ever touches the 9 cells around a point.
 */
class SpatialIndex {
  constructor(cell) {
    this.cell = cell
    this.map = new Map()
  }

  _key(x, z) {
    return `${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`
  }

  add(x, z, value) {
    const k = this._key(x, z)
    let bucket = this.map.get(k)
    if (!bucket) { bucket = []; this.map.set(k, bucket) }
    bucket.push(value)
  }

  near(x, z) {
    const cx = Math.floor(x / this.cell)
    const cz = Math.floor(z / this.cell)
    const out = []
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const bucket = this.map.get(`${cx + i},${cz + j}`)
        if (bucket) out.push(...bucket)
      }
    }
    return out
  }
}

/**
 * Collapse every way vertex onto a shared node id.
 *
 * Returns `{ nodes, vertexNode }` where `vertexNode[w][i]` is the node index
 * for vertex i of road w.
 */
function weldVertices(roads) {
  const nodes = []            // { x, z, ways:Set, osmId|null }
  const byOsmId = new Map()   // osm node id → node index
  const index = new SpatialIndex(Math.max(WELD_R, SNAP_R))
  const vertexNode = roads.map(r => new Array(r.pts.length).fill(-1))

  const makeNode = (x, z, osmId, level) => {
    const n = { x, z, ways: new Set(), osmId: osmId ?? null, level }
    const i = nodes.push(n) - 1
    index.add(x, z, i)
    if (osmId != null) byOsmId.set(osmId, i)
    return i
  }

  // Pass 1: exact welds by OSM node id, plus a tight positional weld for
  // vertices that are the same place but have no id to say so.
  roads.forEach((road, w) => {
    const ids = road.nodes
    const level = levelOf(road)
    road.pts.forEach((p, i) => {
      const osmId = ids ? ids[i] : null

      // a shared node id is OSM stating outright that these ways meet, which
      // is how a ramp legitimately joins the road it lands on
      if (osmId != null && byOsmId.has(osmId)) {
        const n = byOsmId.get(osmId)
        vertexNode[w][i] = n
        nodes[n].ways.add(w)
        return
      }

      let hit = -1
      let hd = WELD_R
      for (const n of index.near(p[0], p[1])) {
        // never merge two vertices that OSM says are distinct nodes
        if (osmId != null && nodes[n].osmId != null && nodes[n].osmId !== osmId) continue
        if (nodes[n].level !== level) continue // the flyover does not meet the road below
        const d = dist([nodes[n].x, nodes[n].z], p)
        if (d < hd) { hd = d; hit = n }
      }

      const n = hit >= 0 ? hit : makeNode(p[0], p[1], osmId, level)
      if (hit >= 0 && osmId != null && nodes[n].osmId == null) {
        nodes[n].osmId = osmId
        byOsmId.set(osmId, n)
      }
      vertexNode[w][i] = n
      nodes[n].ways.add(w)
    })
  })

  // Pass 2: snap dangling way ENDS onto a nearby node of another way. OSM here
  // often leaves a side road stopping a few metres short of the road it joins;
  // without this those roads never become arms of anything.
  roads.forEach((road, w) => {
    const level = levelOf(road)
    for (const i of [0, road.pts.length - 1]) {
      const n = vertexNode[w][i]
      if (nodes[n].ways.size > 1) continue // already a junction
      // an endpoint OSM gave an id to is already connected as intended;
      // snapping it somewhere else would invent a junction
      if (nodes[n].osmId != null && road.nodes) continue

      let hit = -1
      let hd = SNAP_R
      for (const m of index.near(nodes[n].x, nodes[n].z)) {
        if (m === n || nodes[m].ways.has(w)) continue
        if (nodes[m].level !== level) continue
        const d = dist([nodes[m].x, nodes[m].z], [nodes[n].x, nodes[n].z])
        if (d < hd) { hd = d; hit = m }
      }
      if (hit < 0) continue

      // move this way's endpoint onto the other node
      vertexNode[w][i] = hit
      nodes[hit].ways.add(w)
      nodes[n].ways.delete(w)
    }
  })

  return { nodes, vertexNode }
}

// ── edges ─────────────────────────────────────────────────────────────

/** Attributes an edge inherits from its way. */
function edgeAttrs(road) {
  return {
    cls: road.cls,
    name: road.name ?? null,
    oneway: !!road.oneway,
    bridge: !!road.bridge,
    tunnel: !!road.tunnel,
    layer: road.layer ?? 0,
    lanes: road.lanes ?? null,
    transit: !!road.transit,
  }
}

/** Total length of a polyline. */
function polylineLength(pts) {
  let L = 0
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i])
  return L
}

/** The node at the other end of `edge` from `node`. */
const farEndOf = (edge, node) => (edge.a === node ? edge.b : edge.a)

/** Cut a polyline at `maxLen`, interpolating the final point. */
function clipPolyline(pts, maxLen) {
  const out = [pts[0]]
  let len = 0
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i])
    if (len + seg >= maxLen) {
      const t = (maxLen - len) / (seg || 1)
      out.push([
        pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t,
        pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t,
      ])
      return out
    }
    out.push(pts[i])
    len += seg
  }
  return out
}

/**
 * Cut each way at nodes shared with another way, and at its own endpoints.
 * Everything between two cuts is one edge.
 */
function buildEdges(roads, nodes, vertexNode) {
  const edges = []

  roads.forEach((road, w) => {
    const vn = vertexNode[w]
    const isCut = i =>
      i === 0 || i === vn.length - 1 || nodes[vn[i]].ways.size > 1

    let start = 0
    for (let i = 1; i < vn.length; i++) {
      if (!isCut(i)) continue
      const a = vn[start]
      const b = vn[i]
      const pts = road.pts.slice(start, i + 1)
      // a way that loops back on itself produces a zero-length stub; skip it
      if (a !== b && pts.length >= 2) {
        edges.push({
          id: edges.length,
          a, b, pts,
          nodes: road.nodes ? road.nodes.slice(start, i + 1) : null,
          length: polylineLength(pts),
          way: w,
          ...edgeAttrs(road),
        })
      }
      start = i
    }
  })

  return edges
}

/**
 * Merge edges that run straight through a degree-2 node, so an edge spans
 * junction to junction. Mapping splits a road wherever a tag changes — a
 * bridge starting, the lane count going from 3 to 2 — and without this every
 * such split would read as a junction.
 */
function mergeThrough(edges, nodes) {
  const incident = nodes.map(() => [])
  for (const e of edges) {
    incident[e.a].push(e)
    if (e.b !== e.a) incident[e.b].push(e)
  }

  const dead = new Set()
  const endDir = (e, node) => {
    // heading of the edge as it leaves `node`
    if (e.a === node) return angleOf(e.pts[0], e.pts[1])
    return angleOf(e.pts.at(-1), e.pts.at(-2))
  }

  for (let n = 0; n < nodes.length; n++) {
    const live = incident[n].filter(e => !dead.has(e.id))
    if (live.length !== 2) continue
    const [p, q] = live
    if (p === q) continue
    // only merge when the two really are the same road carrying on
    if (p.cls !== q.cls || p.name !== q.name || p.oneway !== q.oneway) continue
    if (Math.abs(wrapPi(endDir(p, n) - endDir(q, n))) < Math.PI - THROUGH_ANGLE) continue

    // orient both so they run …→ n →…, then concatenate
    const pPts = p.b === n ? p.pts : [...p.pts].reverse()
    const pFar = p.b === n ? p.a : p.b
    const qPts = q.a === n ? q.pts : [...q.pts].reverse()
    const qFar = q.a === n ? q.b : q.a
    if (pFar === qFar) continue // a loop; leave it alone

    // a one-way pair can only merge if they actually point the same way
    if (p.oneway && !(p.b === n && q.a === n)) continue

    const pNodes = p.nodes && (p.b === n ? p.nodes : [...p.nodes].reverse())
    const qNodes = q.nodes && (q.a === n ? q.nodes : [...q.nodes].reverse())

    p.pts = [...pPts, ...qPts.slice(1)]
    p.nodes = pNodes && qNodes ? [...pNodes, ...qNodes.slice(1)] : null
    p.a = pFar
    p.b = qFar
    p.length = polylineLength(p.pts)
    p.bridge = p.bridge || q.bridge
    p.lanes = p.lanes ?? q.lanes
    // Mappers tag a bus corridor on the stretch they surveyed and not on the
    // next one, so a welded way keeps the claim rather than losing it to the
    // fragment that was silent.
    p.transit = p.transit || q.transit
    dead.add(q.id)

    // keep the incidence lists usable for later nodes
    const swap = list => {
      const i = list.indexOf(q)
      if (i >= 0) list[i] = p
    }
    swap(incident[qFar])
    incident[n] = []
  }

  return edges.filter(e => !dead.has(e.id)).map((e, i) => ({ ...e, id: i }))
}

// ── the graph ─────────────────────────────────────────────────────────

/**
 * An arm of a junction: one edge leaving it, with the heading it leaves on.
 *
 * `angle` is the scene polar angle (what the old hand-authored
 * `JUNCTION.arms[].angle` meant), `bearing` is the compass bearing used to
 * sample live traffic data.
 */
function armOf(edge, node, nodes) {
  const outward = edge.a === node ? edge.pts : [...edge.pts].reverse()
  const from = [nodes[node].x, nodes[node].z]
  // look ~25 m out so a wiggly first segment doesn't set the heading
  let tip = outward[1]
  let run = dist(outward[0], outward[1])
  for (let i = 2; i < outward.length && run < 25; i++) {
    tip = outward[i]
    run += dist(outward[i - 1], outward[i])
  }
  return {
    edge: edge.id,
    node,
    pts: outward,
    length: edge.length,
    cls: edge.cls,
    name: edge.name,
    bridge: edge.bridge,
    oneway: edge.oneway,
    // The bake carries a `lanes` tag where OSM has one, and an arm dropping it
    // sent every consumer back to the road class's default — so a tagged
    // six-lane arterial was as wide as an untagged two-lane one.
    lanes: edge.lanes ?? null,
    transit: !!edge.transit,
    angle: angleOf(from, tip),
    bearing: bearingOf(from, tip),
  }
}

/** Closest point on a polyline to p, and how far away it is. */
function closestOn(pts, p) {
  let best = null
  let bd = Infinity
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const vx = b[0] - a[0]
    const vz = b[1] - a[1]
    const len2 = vx * vx + vz * vz
    let t = len2 ? ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / len2 : 0
    t = Math.max(0, Math.min(1, t))
    const q = [a[0] + vx * t, a[1] + vz * t]
    const d = dist(q, p)
    if (d < bd) { bd = d; best = q }
  }
  return { point: best, dist: bd }
}

/** Resample a polyline at roughly `step` metres. */
function resample(pts, step) {
  const L = polylineLength(pts)
  const n = Math.max(1, Math.round(L / step))
  const out = [pts[0]]
  let target = L / n
  let acc = 0
  for (let i = 1; i < pts.length; i++) {
    let seg = dist(pts[i - 1], pts[i])
    let from = pts[i - 1]
    while (acc + seg >= target && out.length <= n) {
      const t = (target - acc) / (seg || 1)
      const p = [from[0] + (pts[i][0] - from[0]) * t, from[1] + (pts[i][1] - from[1]) * t]
      out.push(p)
      seg -= target - acc
      from = p
      acc = 0
      target = L / n
    }
    acc += seg
  }
  if (out.length <= n) out.push(pts.at(-1))
  return out
}

/**
 * Average a set of parallel carriageways into one centreline.
 *
 * A dual carriageway is two ways in OSM, and the scene wants the road. Walk
 * the longest one and average in the nearest point of each sibling that stays
 * within `maxSep`, which is what keeps the result centred rather than tracking
 * one side.
 */
function centrelineOf(polylines, maxSep = 45) {
  if (polylines.length === 1) return polylines[0]
  const spine = polylines.reduce((a, b) => (polylineLength(b) > polylineLength(a) ? b : a))
  const others = polylines.filter(p => p !== spine)
  return resample(spine, 4).map(p => {
    let sx = p[0]
    let sz = p[1]
    let n = 1
    for (const o of others) {
      const c = closestOn(o, p)
      if (c.dist <= maxSep) { sx += c.point[0]; sz += c.point[1]; n++ }
    }
    return [sx / n, sz / n]
  })
}

/**
 * Group junction nodes that are really one junction.
 *
 * A dual carriageway crossing another meets at four nodes, not one; a
 * staggered junction is two nodes a few metres apart. Treating each as its own
 * junction gives the scene 11 m "arms" that dead-end into their own slip
 * roads. So nodes within `radius` of each other collapse into one composite
 * junction whose arms are the edges that actually leave the cluster.
 */
function clusterNodes(nodeIds, nodes, radius) {
  const parent = new Map(nodeIds.map(n => [n, n]))
  const find = a => {
    while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a) }
    return a
  }
  const union = (a, b) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }

  const index = new SpatialIndex(radius)
  for (const n of nodeIds) index.add(nodes[n].x, nodes[n].z, n)
  for (const n of nodeIds) {
    for (const m of index.near(nodes[n].x, nodes[n].z)) {
      if (m !== n && dist([nodes[n].x, nodes[n].z], [nodes[m].x, nodes[m].z]) <= radius) union(n, m)
    }
  }

  const groups = new Map()
  for (const n of nodeIds) {
    const r = find(n)
    if (!groups.has(r)) groups.set(r, [])
    groups.get(r).push(n)
  }
  return [...groups.values()]
}

/**
 * The road classes the bake keeps, and therefore every class the renderer can
 * be handed. Footways, cycleways and paths are not here: they triple the way
 * count and nothing in the scene uses them.
 *
 * This lives beside the other per-class tables, and both `scripts/build-osm.mjs`
 * and `render/roadworks.js` read it, because the two drifting apart is a silent
 * hole in the map: the bake kept `trunk` and `motorway` while the renderer had
 * no width for them, so 283 km of the city's biggest roads — the arterials, the
 * ones you actually navigate by — were baked, streamed, and drawn by nothing.
 * A road class the renderer has never heard of must come out narrow, not
 * invisible.
 */
export const ROAD_CLASSES = new Set([
  'motorway', 'motorway_link',
  'trunk', 'trunk_link',
  'primary', 'primary_link',
  'secondary', 'secondary_link',
  'tertiary', 'tertiary_link',
  'unclassified', 'residential', 'living_street',
  'service', 'road', 'track', 'busway',
])

/**
 * How important a road is, for picking the junction a scene is built around
 * and for ordering arms. Higher is bigger.
 */
export const CLASS_RANK = {
  motorway: 9, trunk: 8, primary: 7, secondary: 6, tertiary: 5,
  unclassified: 4, residential: 3, living_street: 2, service: 1.5,
  busway: 3, road: 3, track: 1, motorway_link: 6, trunk_link: 5.5,
  primary_link: 5, secondary_link: 4.5, tertiary_link: 4,
}
export const rankOf = cls => CLASS_RANK[cls] ?? 1

/**
 * Collapse arms that are the same road leaving on the same heading — the two
 * carriageways of a dual, or a carriageway plus its service road.
 *
 * The survivor carries an averaged centreline and remembers its members, so
 * callers that want the individual carriageways can still get at them.
 */
function mergeArms(arms, centre, mergeDeg) {
  const out = []
  for (const arm of arms) {
    const twin = out.find(o =>
      Math.abs(wrapPi(((o.bearing - arm.bearing) * Math.PI) / 180)) < (mergeDeg * Math.PI) / 180 &&
      o.bridge === arm.bridge &&
      (o.name === arm.name || o.cls === arm.cls))
    if (!twin) {
      out.push({ ...arm, members: [{ edge: arm.edge, node: arm.node }], carriageways: [arm.pts] })
      continue
    }
    twin.members.push({ edge: arm.edge, node: arm.node })
    twin.carriageways.push(arm.pts)
    twin.length = Math.max(twin.length, arm.length)
    twin.name = twin.name ?? arm.name
    // One carriageway of a dual carrying the busway makes the arm a transit arm
    twin.transit = twin.transit || arm.transit
    // Lanes are PER CARRIAGEWAY; `dual` is what doubles them downstream, so
    // take the wider carriageway rather than the sum.
    twin.lanes = Math.max(twin.lanes ?? 0, arm.lanes ?? 0) || null
    // the merged arm is only as small as its biggest road
    if (rankOf(arm.cls) > rankOf(twin.cls)) twin.cls = arm.cls
  }

  for (const arm of out) {
    if (arm.carriageways.length > 1) {
      arm.pts = centrelineOf(arm.carriageways)
      const tip = arm.pts[Math.min(arm.pts.length - 1, 6)]
      arm.angle = angleOf(centre, tip)
      arm.bearing = bearingOf(centre, tip)
    }
    arm.dual = arm.carriageways.length > 1
  }
  return out
}

/**
 * Build the graph from a baked region or tile: `{ roads, signals? }`.
 *
 * Roads with fewer than two points are ignored. Everything else is welded,
 * split and merged as described at the top of the file.
 */
export function buildGraph({ roads, signals } = {}, { clusterRadius = 32, armMergeDeg = 28 } = {}) {
  const usable = (roads ?? []).filter(r => r?.pts?.length >= 2)
  const { nodes, vertexNode } = weldVertices(usable)
  const edges = mergeThrough(buildEdges(usable, nodes, vertexNode), nodes)

  const incident = nodes.map(() => [])
  for (const e of edges) {
    incident[e.a].push(e)
    if (e.b !== e.a) incident[e.b].push(e)
  }

  const signalSet = new Set(signals ?? [])

  // degree 1 is a dead end, degree 2 a bend; 3 or more is a junction
  const branchNodes = nodes.map((_, i) => i).filter(i => incident[i].length >= 3)

  const junctions = clusterNodes(branchNodes, nodes, clusterRadius).map((members, id) => {
    const inCluster = new Set(members)
    const x = members.reduce((s, n) => s + nodes[n].x, 0) / members.length
    const z = members.reduce((s, n) => s + nodes[n].z, 0) / members.length

    // an edge with both ends in the cluster is internal to the junction
    const outgoing = []
    for (const n of members) {
      for (const e of incident[n]) {
        const far = farEndOf(e, n)
        if (inCluster.has(far)) continue
        outgoing.push(armOf(e, n, nodes))
      }
    }

    const arms = mergeArms(outgoing, [x, z], armMergeDeg).sort((p, q) => p.bearing - q.bearing)
    const osmIds = members.map(n => nodes[n].osmId).filter(v => v != null)
    return {
      id,
      nodes: members,
      x,
      z,
      osmIds,
      signalised: osmIds.some(v => signalSet.has(v)),
      arms,
      // a junction is only as major as its biggest road
      rank: arms.length ? Math.max(...arms.map(a => rankOf(a.cls))) : 0,
    }
  }).filter(j => j.arms.length >= 3)

  junctions.forEach((j, i) => { j.id = i })

  const jIndex = new SpatialIndex(120)
  junctions.forEach(j => jIndex.add(j.x, j.z, j))

  return {
    nodes,
    edges,
    junctions,
    incident,

    /** Every edge touching `node`. */
    edgesAt: node => incident[node] ?? [],

    /**
     * Follow an arm outward past the minor junctions it crosses, so a scene
     * arm is a road you can drive down rather than the 11 m stub OSM happens
     * to have split off at the first side street.
     *
     * At each node the straightest continuation wins, nudged towards edges
     * that share the arm's name and road class. Two limits stop the walk
     * wandering off down side streets: `maxTurn` at any single node, and
     * `maxDrift` on the total deviation from the direction the arm left the
     * junction on. Without the second, several legal turns compound and the
     * "west arm" ends up pointing south.
     */
    extendArm(arm, maxLen = 400, { maxTurn = Math.PI / 3.6, maxDrift = Math.PI / 2.4 } = {}) {
      // A dual carriageway has to be extended one carriageway at a time and
      // averaged afterwards. Averaging first and then walking the graph would
      // step from the centreline back onto a carriageway, which shows up as a
      // kink where the arm leaves the junction.
      const members = arm.members ?? [{ edge: arm.edge, node: arm.node }]
      const walked = members.map(m =>
        this.walkOut(m.edge, m.node, maxLen, { maxTurn, maxDrift, like: arm }))
      const line = walked.length > 1 ? centrelineOf(walked) : walked[0]
      return clipPolyline(line, maxLen)
    },

    /** Follow one edge outward from `node`, straightest-continuation first. */
    walkOut(edgeId, node, maxLen = 400, {
      maxTurn = Math.PI / 3.6, maxDrift = Math.PI / 2.4, like = null,
    } = {}) {
      const seed = edges[edgeId]
      const pts = seed.a === node ? [...seed.pts] : [...seed.pts].reverse()
      const want = like ?? seed
      const seedHeading = angleOf(pts[0], pts[1])
      let from = edgeId
      let len = polylineLength(pts)
      const visited = new Set([edgeId])
      node = farEndOf(seed, node)

      while (len < maxLen) {
        const here = pts.at(-1)
        const prev = pts.at(-2) ?? here
        const heading = angleOf(prev, here)

        let pick = null
        let pickScore = -Infinity
        for (const e of incident[node] ?? []) {
          if (e.id === from || visited.has(e.id)) continue
          const outward = e.a === node ? e.pts : [...e.pts].reverse()
          if (outward.length < 2) continue
          const next = angleOf(outward[0], outward[1])
          const turn = Math.abs(wrapPi(next - heading))
          if (turn > maxTurn) continue
          // and it must still be heading the way the arm set out
          if (Math.abs(wrapPi(next - seedHeading)) > maxDrift) continue
          // straightness dominates; name and class only break near-ties, and
          // dropping down the road hierarchy is discouraged — a tertiary road
          // does not "carry on" as somebody's unnamed service lane
          const score = -turn * 3
            + (e.name && e.name === want.name ? 1.2 : 0)
            + (e.cls === want.cls ? 0.6 : 0)
            - Math.max(0, rankOf(want.cls) - rankOf(e.cls)) * 0.7
          if (score > pickScore) { pickScore = score; pick = { e, outward } }
        }
        if (!pick) break

        visited.add(pick.e.id)
        pts.push(...pick.outward.slice(1))
        len += pick.e.length
        from = pick.e.id
        node = farEndOf(pick.e, node)
      }

      return pts
    },

    /** The junction nearest (x, z), optionally filtered. */
    nearestJunction(x, z, { minArms = 3, minRank = 0, maxDist = Infinity } = {}) {
      let best = null
      let bd = maxDist
      // the spatial index only covers ±1 cell, so fall back to a full scan
      // when nothing is close — a city has thousands of junctions, not millions
      const pool = jIndex.near(x, z)
      const search = pool.length ? pool : junctions
      for (const j of search) {
        if (j.arms.length < minArms || j.rank < minRank) continue
        const d = Math.hypot(j.x - x, j.z - z)
        if (d < bd) { bd = d; best = j }
      }
      if (!best && search !== junctions) {
        for (const j of junctions) {
          if (j.arms.length < minArms || j.rank < minRank) continue
          const d = Math.hypot(j.x - x, j.z - z)
          if (d < bd) { bd = d; best = j }
        }
      }
      return best
    },

    /** The busiest junction within `radius` of (x, z) — the scene's centre. */
    principalJunction(x = 0, z = 0, radius = 150) {
      let best = null
      let bestScore = -Infinity
      for (const j of junctions) {
        const d = Math.hypot(j.x - x, j.z - z)
        if (d > radius) continue
        // prefer big roads and many arms, and break ties by closeness
        const score = j.rank * 10 + j.arms.length - d / 50
        if (score > bestScore) { bestScore = score; best = j }
      }
      return best ?? this.nearestJunction(x, z)
    },
  }
}
