/**
 * @file summarizer.mjs
 * @description 可插拔 LLM 总结与防流水账路由：支持 agy-cli / claude-cli / OpenAI-compatible / Anthropic / Gemini / mock，二次安全脱敏、每日限额与确定性幂等键。
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { expandHome } from './config.mjs'
import { scanAndRedact } from './redactor.mjs'

const execFileAsync = promisify(execFile)

const SYSTEM_PROMPT = [
  '你是单博主技术博客的内容编辑助手。你会收到脱敏后的当日 AI 编程/研发会话摘要。',
  '你的任务是先做价值评估，避免产出“今日修了几个 bug”式的 AI 流水账：',
  '- 若今日没有值得沉淀的技术洞察、工程权衡或有趣进展，必须输出 decision="skip" 且 items=[]。',
  '- 零碎踩坑或一句话心得 -> kind="flash"（type 可选 idea/todo/memo）。',
  '- 阶段进展或轻松随想 -> kind="moment"（附带简短 topics）。',
  '- 只有存在完整“背景 -> 排查/权衡 -> 结论”的主题，才输出 kind="post"（含 title、summary、Markdown content、tags）。',
  '绝不编造未在摘要中出现的事实，绝不输出任何路径、账号、邮箱、密钥或内部域名。',
  '严格只输出合法 JSON：{"decision":"skip"|"publish","reason":"...","items":[{"kind":"post"|"moment"|"flash","title":"...","summary":"...","content":"...","tags":[],"topics":[],"type":"memo","mood":""}]}',
].join('\n')

function stripAnsi(text) {
  return String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
}

function extractJsonObject(rawText) {
  const trimmed = stripAnsi(rawText).trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) throw new Error('模型输出中未找到有效 JSON 对象')
  return JSON.parse(candidate.slice(start, end + 1))
}

async function callAgyCli(llmConfig, userPrompt, env) {
  const bin = expandHome(llmConfig.binPath || '~/.local/bin/agy')
  const timeoutSec = Number(llmConfig.timeoutSeconds || 180)
  const prompt = `${SYSTEM_PROMPT}\n\n${userPrompt}\n\n请严格只输出上述单个 JSON 对象，不要附加任何解释或代码块标记。`
  const args = [
    '--disable-slash-commands',
    '--effort',
    String(llmConfig.effort || 'low'),
    '--print-timeout',
    `${timeoutSec}s`,
    ...(llmConfig.model ? ['--model', String(llmConfig.model)] : []),
    '-p',
    prompt,
  ]
  const { stdout } = await execFileAsync(bin, args, {
    env,
    timeout: (timeoutSec + 15) * 1000,
    maxBuffer: 4 * 1024 * 1024,
  })
  return extractJsonObject(stdout)
}

async function callClaudeCli(llmConfig, userPrompt, env) {
  const bin = expandHome(llmConfig.binPath || '~/.local/bin/claude')
  const timeoutSec = Number(llmConfig.timeoutSeconds || 180)
  const prompt = `${SYSTEM_PROMPT}\n\n${userPrompt}\n\n请严格只输出上述单个 JSON 对象。`
  const args = ['-p', prompt, ...(llmConfig.model ? ['--model', String(llmConfig.model)] : [])]
  const { stdout } = await execFileAsync(bin, args, {
    env,
    timeout: timeoutSec * 1000,
    maxBuffer: 4 * 1024 * 1024,
  })
  return extractJsonObject(stdout)
}

function deterministicUuidV4(seed) {
  const bytes = createHash('sha256').update(seed).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

async function callOpenAiCompatible(llmConfig, userPrompt, env, fetchImpl) {
  const apiKey = env[llmConfig.apiKeyEnv || 'OPENAI_API_KEY']
  if (!apiKey) throw new Error(`缺少环境变量 ${llmConfig.apiKeyEnv || 'OPENAI_API_KEY'}`)
  const baseUrl = (llmConfig.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
  const res = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: llmConfig.model || 'gpt-4o-mini',
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
    }),
  })
  if (!res.ok) throw new Error(`OpenAI 兼容接口调用失败：HTTP ${res.status}`)
  const data = await res.json()
  return extractJsonObject(data.choices?.[0]?.message?.content ?? '')
}

async function callAnthropic(llmConfig, userPrompt, env, fetchImpl) {
  const apiKey = env[llmConfig.apiKeyEnv || 'ANTHROPIC_API_KEY']
  if (!apiKey) throw new Error(`缺少环境变量 ${llmConfig.apiKeyEnv || 'ANTHROPIC_API_KEY'}`)
  const baseUrl = (llmConfig.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '')
  const res = await fetchImpl(`${baseUrl}/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: llmConfig.model || 'claude-3-5-haiku-latest',
      max_tokens: 2048,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userPrompt }],
    }),
  })
  if (!res.ok) throw new Error(`Anthropic 接口调用失败：HTTP ${res.status}`)
  const data = await res.json()
  const text = (data.content ?? []).map((item) => item.text ?? '').join('\n')
  return extractJsonObject(text)
}

async function callGemini(llmConfig, userPrompt, env, fetchImpl) {
  const apiKey = env[llmConfig.apiKeyEnv || 'GEMINI_API_KEY']
  if (!apiKey) throw new Error(`缺少环境变量 ${llmConfig.apiKeyEnv || 'GEMINI_API_KEY'}`)
  const model = llmConfig.model || 'gemini-2.5-flash'
  const baseUrl = (llmConfig.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '')
  const res = await fetchImpl(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.3 },
    }),
  })
  if (!res.ok) throw new Error(`Gemini 接口调用失败：HTTP ${res.status}`)
  const data = await res.json()
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('\n') ?? ''
  return extractJsonObject(text)
}

/** 确定性本地 mock 总结器，用于离线单测与 --dry-run 演练 */
function runMockSummarizer(sessions, dateKey) {
  const totalLen = sessions.reduce((sum, item) => sum + item.text.length, 0)
  if (sessions.length === 0 || totalLen < 40) {
    return { decision: 'skip', reason: '当日有效研发记录不足，跳过发布避免流水账', items: [] }
  }
  const projects = [...new Set(sessions.map((item) => item.project))]
  const agents = [...new Set(sessions.map((item) => item.agent))]
  const excerpt = sessions[0].text.split('\n').slice(0, 6).join('\n')
  const items = [
    {
      kind: 'flash',
      type: 'memo',
      content: `记录一下 ${dateKey} 在 ${projects.join('、')} 中的工程折腾（来源：${agents.join('/')}），核心收口见对应草稿。`,
      tags: ['工程记录', ...projects.slice(0, 2)],
    },
    {
      kind: 'moment',
      content: `今天在 ${projects.join('、')} 推进了一轮自动化整理，顺手把会话里值得保留的经验归档成草稿。`,
      topics: ['折腾记录'],
      mood: '专注',
    },
  ]
  if (totalLen >= 160) {
    items.push({
      kind: 'post',
      title: `${dateKey} ${projects[0]} 工程复盘笔记`,
      summary: `汇总 ${dateKey} 在 ${projects.join('、')} 的核心实现与排查结论。`,
      content: `## 背景与进展\n\n本次复盘整理自 ${agents.join(' / ')} 的受控工作区会话。\n\n## 关键摘录\n\n${excerpt}\n`,
      tags: ['复盘', ...projects.slice(0, 3)],
    })
  }
  return { decision: 'publish', reason: `汇总 ${sessions.length} 段高价值会话`, items }
}

/**
 * 调用可插拔 LLM 生成内容路由，并执行二次脱敏、分级草稿策略、每日上限与确定性去重键生成。
 */
export async function summarizeSessions({ sessions, dateKey, config, dailyCounts = {}, env = process.env, fetchImpl = fetch }) {
  if (!sessions.length) {
    return { decision: 'skip', reason: '没有新增的白名单会话', items: [], blockedOutputs: [] }
  }

  const userPrompt = [
    `日期：${dateKey}`,
    `以下是经过前置脱敏的 ${sessions.length} 段本机研发会话摘要：`,
    ...sessions.map((s, i) => `\n--- 会话 ${i + 1} [${s.agent} / ${s.project}] ---\n${s.text}`),
  ].join('\n')

  const provider = config.llm?.provider ?? 'mock'
  let raw
  if (provider === 'mock') raw = runMockSummarizer(sessions, dateKey)
  else if (provider === 'agy-cli') raw = await callAgyCli(config.llm, userPrompt, env)
  else if (provider === 'claude-cli') raw = await callClaudeCli(config.llm, userPrompt, env)
  else if (provider === 'anthropic') raw = await callAnthropic(config.llm, userPrompt, env, fetchImpl)
  else if (provider === 'gemini') raw = await callGemini(config.llm, userPrompt, env, fetchImpl)
  else raw = await callOpenAiCompatible(config.llm, userPrompt, env, fetchImpl)

  if (raw?.decision === 'skip' || !Array.isArray(raw?.items) || raw.items.length === 0) {
    return { decision: 'skip', reason: raw?.reason || '模型评估无高价值内容，静默跳过', items: [], blockedOutputs: [] }
  }

  const publishCfg = config.publish ?? {}
  const allowDirect = new Set(Array.isArray(publishCfg.allowDirectPublish) ? publishCfg.allowDirectPublish : [])
  const caps = {
    post: publishCfg.maxPostsPerDay ?? 1,
    moment: publishCfg.maxMomentsPerDay ?? 2,
    flash: publishCfg.maxFlashesPerDay ?? 3,
  }
  const used = {
    post: dailyCounts.post ?? 0,
    moment: dailyCounts.moment ?? 0,
    flash: dailyCounts.flash ?? 0,
  }

  const items = []
  const blockedOutputs = []

  for (const item of raw.items) {
    const kind = item?.kind
    if (!['post', 'moment', 'flash'].includes(kind)) continue
    if (used[kind] >= caps[kind]) continue

    // 发布前二次硬脱敏：绝不信任模型输出本身不含敏感凭据
    const combined = `${item.title ?? ''}\n${item.summary ?? ''}\n${item.content ?? ''}`
    const check = scanAndRedact(combined)
    if (check.blocked) {
      blockedOutputs.push({ kind, reasons: check.reasons })
      continue
    }

    const safeTitle = scanAndRedact(item.title ?? '').text.trim()
    const safeSummary = scanAndRedact(item.summary ?? '').text.trim()
    const safeContent = scanAndRedact(item.content ?? '').text.trim()
    if (!safeContent) continue

    const fingerprint = createHash('sha256')
      .update(`${dateKey}:${kind}:${safeTitle}:${safeContent.slice(0, 200)}`)
      .digest('hex')
      .slice(0, 12)
    const idempotencyKey = `digest-${dateKey}-${kind}-${fingerprint}`

    // 分级发布：长文永远 draft；朋友圈/闪念默认 draft，仅当 allowDirectPublish 显式启用时直发
    const directPublish = kind !== 'post' && allowDirect.has(kind)
    used[kind] += 1

    if (kind === 'post') {
      items.push({
        kind: 'post',
        idempotencyKey,
        payload: {
          title: safeTitle || `${dateKey} 研发复盘草稿`,
          summary: safeSummary,
          contentRaw: safeContent,
          folder: publishCfg.postFolder || '技术笔记',
          category: publishCfg.postCategory || 'tech',
          tags: Array.isArray(item.tags) ? item.tags.map(String).slice(0, 10) : [],
          status: 'draft',
        },
      })
    } else if (kind === 'moment') {
      items.push({
        kind: 'moment',
        idempotencyKey,
        payload: {
          requestId: deterministicUuidV4(idempotencyKey),
          content: safeContent,
          topics: Array.isArray(item.topics) ? item.topics.map(String).slice(0, 10) : [],
          mood: item.mood ? String(item.mood).slice(0, 40) : undefined,
          device: publishCfg.deviceLabel || 'MacBook',
          status: directPublish ? 'published' : 'draft',
        },
      })
    } else {
      items.push({
        kind: 'flash',
        idempotencyKey,
        payload: {
          content: safeContent,
          type: ['idea', 'todo', 'memo'].includes(item.type) ? item.type : 'memo',
          tags: Array.isArray(item.tags) ? item.tags.map(String).slice(0, 10) : [],
          isDraft: !directPublish,
        },
      })
    }
  }

  return {
    decision: items.length > 0 ? 'publish' : 'skip',
    reason: raw.reason || '',
    items,
    blockedOutputs,
  }
}
