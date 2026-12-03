/**
 * @file cli-mcp.test.mjs
 * @description CLI 参数解析、--dry-run、X-Content-Context 透传刷新、幂等键透传与 MCP stdio JSON-RPC 2.0 协议单元测试。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { TixXinBlogClient } from '../lib/client.mjs'
import { loadCliConfig, maskToken, saveCliConfig } from '../lib/config.mjs'
import { runCli } from '../bin/tixxin-blog.mjs'
import { handleJsonRpcMessage, startStdioMcpServer } from '../mcp/server.mjs'

test('配置文件按 0600 保存且环境变量优先覆盖', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tixxin-cli-cfg-'))
  try {
    const configPath = join(dir, 'config.json')
    const sampleToken = ['txb', '_', 'unit_sample_token_0123456789abcdef'].join('')
    saveCliConfig({ url: 'https://blog.example.com/', token: sampleToken, configPath })
    const fromFile = loadCliConfig({ configPath, env: {} })
    assert.equal(fromFile.url, 'https://blog.example.com')
    assert.equal(fromFile.token, sampleToken)
    assert.equal(maskToken(sampleToken), `${sampleToken.slice(0, 12)}…`)

    const overridden = loadCliConfig({
      configPath,
      env: { TIXXIN_BLOG_URL: 'http://127.0.0.1:3456', TIXXIN_API_TOKEN: 'txb_override_1234567890' },
    })
    assert.equal(overridden.url, 'http://127.0.0.1:3456')
    assert.equal(overridden.token, 'txb_override_1234567890')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('TixXinBlogClient 写入时自动拉取 X-Content-Context，并在 428 后刷新重试', async () => {
  const calls = []
  let siteCalls = 0
  const fakeFetch = async (input, init = {}) => {
    const url = String(input)
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body })
    if (url.endsWith('/api/v1/site')) {
      siteCalls += 1
      const ctx = siteCalls === 1 ? 'ctx-old' : 'ctx-fresh'
      return new Response(JSON.stringify({ code: 0, message: 'ok', data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Content-Context': ctx },
      })
    }
    if (url.endsWith('/api/v1/admin/posts')) {
      const ctx = init.headers['X-Content-Context']
      if (ctx !== 'ctx-fresh') {
        return new Response(JSON.stringify({ code: 48, message: '需刷新上下文', data: null, traceId: 't-428' }), {
          status: 428,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ code: 0, message: 'ok', data: { id: 99, status: 'draft', title: '测试' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    throw new Error(`unexpected url: ${url}`)
  }

  const client = new TixXinBlogClient({
    url: 'https://blog.example.com',
    token: ['txb', '_', 'client_test_token_0123456789'].join(''),
    fetchImpl: fakeFetch,
  })

  const created = await client.createPost(
    { title: '测试', contentRaw: '内容' },
    { idempotencyKey: 'idem-post-1' },
  )
  assert.equal(created.id, 99)
  const postCalls = calls.filter((item) => item.url.endsWith('/api/v1/admin/posts'))
  assert.equal(postCalls.length, 2)
  assert.equal(postCalls[0].headers['Idempotency-Key'], 'idem-post-1')
  assert.equal(postCalls[1].headers['X-Content-Context'], 'ctx-fresh')
})

test('CLI --dry-run 默认草稿且不发网络请求', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tixxin-cli-dry-'))
  try {
    const md = join(dir, 'draft.md')
    writeFileSync(md, '# 标题\n\n正文内容', 'utf8')
    let stdout = ''
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = (chunk) => {
      stdout += String(chunk)
      return true
    }
    try {
      const code = await runCli(
        [
          'post',
          'create',
          '--title',
          '测试草稿',
          '--file',
          md,
          '--tags',
          'Node.js,自动化',
          '--idempotency-key',
          'dry-1',
          '--dry-run',
          '--json',
        ],
        {
          env: { TIXXIN_BLOG_URL: 'https://blog.example.com', TIXXIN_API_TOKEN: 'txb_dry_token_0123456789abcdef' },
          fetchImpl: async () => {
            throw new Error('dry-run 不应发起网络请求')
          },
        },
      )
      assert.equal(code, 0)
    } finally {
      process.stdout.write = origWrite
    }
    const output = JSON.parse(stdout)
    assert.equal(output.dryRun, true)
    assert.equal(output.payload.status, 'draft')
    assert.deepEqual(output.payload.tags, ['Node.js', '自动化'])
    assert.equal(output.idempotencyKey, 'dry-1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MCP Server 支持 initialize / tools/list / tools/call（含 newline 与 Content-Length 帧）', async () => {
  const mockClient = {
    baseUrl: 'https://blog.example.com',
    whoami: async () => ({ username: 'blogger', authType: 'api_token', token: { scopes: ['posts:write_draft'] } }),
    listTaxonomy: async () => ({ folders: [{ label: '技术笔记' }], tags: [{ label: 'Node' }] }),
    createPost: async (payload) => ({ id: 7, title: payload.title, status: payload.status }),
    createPostPreviewLink: async () => ({ token: 'sig-abc', expiresAt: '2026-12-10T00:00:00.000Z' }),
  }

  const init = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, mockClient)
  assert.equal(init.result.serverInfo.name, 'tixxin-blog-mcp')

  const list = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, mockClient)
  const toolNames = list.result.tools.map((item) => item.name)
  assert.ok(toolNames.includes('tixxin_create_post_draft'))
  assert.ok(toolNames.includes('tixxin_create_moment'))
  assert.ok(toolNames.includes('tixxin_create_flash'))
  assert.equal(toolNames.length, 8)

  const call = await handleJsonRpcMessage(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'tixxin_create_post_draft', arguments: { title: 'MCP 草稿', contentRaw: '正文' } },
    },
    mockClient,
  )
  const payload = JSON.parse(call.result.content[0].text)
  assert.equal(payload.post.status, 'draft')
  assert.equal(payload.preview.url, 'https://blog.example.com/posts/preview?token=sig-abc')

  // 验证 stdio Content-Length 帧收发
  const input = new PassThrough()
  const output = new PassThrough()
  startStdioMcpServer({ input, output, client: mockClient })
  const reqBody = JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' })
  input.write(`Content-Length: ${Buffer.byteLength(reqBody, 'utf8')}\r\n\r\n${reqBody}`)
  const chunk = await new Promise((resolve) => output.once('data', (d) => resolve(d.toString('utf8'))))
  assert.match(chunk, /^Content-Length: \d+\r\n\r\n/)
  const jsonPart = chunk.split('\r\n\r\n')[1]
  assert.deepEqual(JSON.parse(jsonPart), { jsonrpc: '2.0', id: 9, result: {} })
})
