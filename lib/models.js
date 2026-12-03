/**
 * dsh-memory-evolve2 — 模型清单（de_models 工具 + 设置页「模型」内页）。
 *
 * 数据来自宿主 llm 服务（ctx.llm.listProviders / listModels）——这里只读，不路由、
 * 不改配置。宿主没有 llm 服务时如实说「宿主未暴露模型清单」，不编造。
 * @module dsh-memory-evolve2/models
 */
/**
 * 读宿主模型清单。
 * @param {object} ctx - cordis 上下文（llm 服务可选）。
 * @param {{provider?: string}} [options] - 过滤。
 * @returns {Promise<{ok: boolean, providers: Array<object>, total: number, message: string}>} 清单。
 */
export async function readModels(ctx, options = {}) {
  const llm = typeof ctx?.get === 'function' ? ctx.get('llm') : undefined
  if (llm === undefined || llm === null || typeof llm.listProviders !== 'function') {
    return { ok: false, providers: [], total: 0, message: '宿主未暴露模型清单（llm 服务不可用）' }
  }
  let providers
  try {
    providers = llm.listProviders()
  } catch (error) {
    return { ok: false, providers: [], total: 0, message: '读取供应商失败：' + (error instanceof Error ? error.message : String(error)) }
  }
  const wanted = typeof options.provider === 'string' && options.provider.trim() !== '' ? options.provider.trim() : ''
  const rows = []
  for (const provider of Array.isArray(providers) ? providers : []) {
    const id = String(provider?.id ?? '')
    if (id === '') continue
    if (wanted !== '' && id !== wanted) continue
    let models = []
    try {
      models = typeof llm.listModels === 'function' ? await llm.listModels(id) : []
    } catch {
      models = []
    }
    rows.push({
      id,
      name: String(provider?.name ?? id),
      models: (Array.isArray(models) ? models : []).map((model) => ({
        id: String(model?.id ?? ''),
        name: String(model?.name ?? model?.id ?? ''),
        description: String(model?.description ?? ''),
        supportsImage: Array.isArray(model?.inputModalities) ? model.inputModalities.includes('image') : null,
      })),
    })
  }
  const total = rows.reduce((sum, row) => sum + row.models.length, 0)
  const lines = rows.map((row) => '- ' + row.name + '（' + row.id + '）：' + (row.models.length === 0 ? '无可用模型' : row.models.map((model) => model.name).join('、')))
  return {
    ok: true,
    providers: rows,
    total,
    message: '供应商 ' + rows.length + ' 个，模型 ' + total + ' 个' + (lines.length === 0 ? '' : '\n' + lines.join('\n')),
  }
}

/**
 * 构造 de_models 工具定义（只读查询；要改模型去 DSH 设置页）。
 * @param {object} ctx - cordis 上下文。
 * @returns {object} 工具定义。
 */
export function modelsTool(ctx) {
  return {
    name: 'de_models',
    description: '查询当前可用模型清单：每个供应商下有哪些模型、是否支持图片输入。只读；要切换模型去 DSH 设置页。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        provider: { type: 'string', description: '只看某个供应商路由 id（如 deepseek）。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          total: { type: 'number' },
          providers: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                models: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: true,
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      description: { type: 'string' },
                      supportsImage: { type: 'boolean' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    execute: async (args) => {
      const result = await readModels(ctx, { provider: args?.provider })
      if (!result.ok) return { ok: false, message: result.message }
      return result
    },
  }
}
