/**
 * dsh-memory-evolve2 — 简版全景图（P6-2）：把画板的节点按连线分层重排。
 *
 * 原插件的 CoIView 2128 行靠 LLM 反复总结生成「想法 + 关系」的数据模型；
 * 这里不做总结、不做力导向，只把已有的 boards.json 换一种摆放方式：
 *   - 入度为 0 的节点当根，逐层向下（BFS），同层按原顺序横排；
 *   - 环里的节点（没有根可达）整体接在最后一层，不丢；
 *   - 布局是**纯函数**，坐标算得出来就能单测，面板只管画。
 * @module dsh-memory-evolve2/coi
 */
/** 列间距（层与层的横向距离）。 */
const COL_GAP = 220
/** 行间距（同层节点纵向距离）。 */
const ROW_GAP = 96
/** 起始留白。 */
const PAD = 40

/**
 * 按连线分层重排一块板。
 * @param {{nodes?: Array<object>, edges?: Array<object>}} board - 画板。
 * @returns {{nodes: Array<{id: string, text: string, x: number, y: number, kind: string, layer: number}>, edges: Array<object>, width: number, height: number, roots: number, orphans: number}} 排好版的结果。
 */
export function layeredLayout(board) {
  const source = Array.isArray(board?.nodes) ? board.nodes : []
  const nodes = source
    .map((row, index) => ({
      id: String(row?.id ?? index),
      text: String(row?.text ?? ''),
      kind: String(row?.kind ?? ''),
      order: index,
    }))
    .filter((row) => row.id !== '')
  const known = new Map(nodes.map((row) => [row.id, row]))
  const edges = (Array.isArray(board?.edges) ? board.edges : [])
    .map((row) => ({ from: String(row?.from ?? ''), to: String(row?.to ?? ''), label: row?.label === undefined ? '' : String(row.label) }))
    .filter((row) => known.has(row.from) && known.has(row.to))

  const outgoing = new Map(nodes.map((row) => [row.id, []]))
  const indegree = new Map(nodes.map((row) => [row.id, 0]))
  for (const edge of edges) {
    outgoing.get(edge.from).push(edge.to)
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1)
  }

  const layerOf = new Map()
  const roots = nodes.filter((row) => (indegree.get(row.id) ?? 0) === 0).map((row) => row.id)
  // 第一层是根；之后按「第一次走到」定层（BFS），访问过的不再进队——
  // 否则环 b→c→b 会让层号一路加上去，永远走不完。
  const visited = new Set()
  const queue = []
  for (const id of roots) {
    layerOf.set(id, 0)
    visited.add(id)
    queue.push({ id, layer: 0 })
  }
  while (queue.length > 0) {
    const current = queue.shift()
    for (const next of outgoing.get(current.id) ?? []) {
      if (visited.has(next)) continue
      visited.add(next)
      layerOf.set(next, current.layer + 1)
      queue.push({ id: next, layer: current.layer + 1 })
    }
  }
  // 环里的节点没有根能走到：整体接在最后一层，不丢。
  let orphans = 0
  let lastLayer = layerOf.size === 0 ? 0 : Math.max(...layerOf.values())
  for (const row of nodes) {
    if (layerOf.has(row.id)) continue
    orphans += 1
    layerOf.set(row.id, lastLayer + 1)
  }

  const byLayer = new Map()
  for (const row of nodes) {
    const layer = layerOf.get(row.id) ?? 0
    const list = byLayer.get(layer) ?? []
    list.push(row)
    byLayer.set(layer, list)
  }

  const placed = []
  let width = PAD
  let height = PAD
  for (const layer of [...byLayer.keys()].sort((a, b) => a - b)) {
    const list = byLayer.get(layer).sort((a, b) => a.order - b.order)
    list.forEach((row, index) => {
      const x = PAD + layer * COL_GAP
      const y = PAD + index * ROW_GAP
      placed.push({ id: row.id, text: row.text, kind: row.kind, layer, x, y })
      width = Math.max(width, x + 160)
      height = Math.max(height, y + 56)
    })
  }
  const rank = new Map(placed.map((row) => [row.id, row.order ?? 0]))
  return {
    nodes: placed,
    edges: edges.map((row) => ({ ...row })),
    width: width + PAD,
    height: height + PAD,
    roots: roots.length,
    orphans,
    ranks: rank.size,
  }
}
