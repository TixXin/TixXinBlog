#!/usr/bin/env node
/**
 * @file server.mjs
 * @description 零依赖 stdio JSON-RPC 2.0 MCP Server：同时兼容换行分隔与 Content-Length 帧格式，复用 TixXinBlogClient。
 */
import { TixXinApiError, TixXinBlogClient } from '../lib/client.mjs'
import { loadCliConfig } from '../lib/config.mjs'
import { dispatchMcpTool, MCP_TOOLS } from './tools.mjs'

const SERVER_INFO = { name: 'tixxin-blog-mcp', version: '0.1.0' }
const SUPPORTED_PROTOCOL = '2024-11-05'

export async function handleJsonRpcMessage(message, client) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: message?.id ?? null,
      error: { code: -32600, message: 'Invalid JSON-RPC request' },
    }
  }
  // 通知消息没有 id，不需要回复
  if (message.id === undefined) return null

  try {
    if (message.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: message.params?.protocolVersion || SUPPORTED_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      }
    }
    if (message.method === 'ping') {
      return { jsonrpc: '2.0', id: message.id, result: {} }
    }
    if (message.method === 'tools/list') {
      return { jsonrpc: '2.0', id: message.id, result: { tools: MCP_TOOLS } }
    }
    if (message.method === 'tools/call') {
      const name = message.params?.name
      const args = message.params?.arguments ?? {}
      try {
        const result = await dispatchMcpTool(client, name, args)
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          },
        }
      } catch (error) {
        const detail =
          error instanceof TixXinApiError
            ? { status: error.status, code: error.code, message: error.message, traceId: error.traceId }
            : { message: error instanceof Error ? error.message : String(error) }
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify(detail, null, 2) }],
          },
        }
      }
    }
    return {
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: `Method not found: ${message.method}` },
    }
  } catch (error) {
    return {
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
    }
  }
}

/** 启动 stdio MCP 循环；按输入帧风格原样回写（newline 或 Content-Length） */
export function startStdioMcpServer({ input = process.stdin, output = process.stdout, client }) {
  let buffer = Buffer.alloc(0)
  let framedMode = false

  const writeResponse = (payload) => {
    const json = JSON.stringify(payload)
    if (framedMode) {
      const length = Buffer.byteLength(json, 'utf8')
      output.write(`Content-Length: ${length}\r\n\r\n${json}`)
    } else {
      output.write(`${json}\n`)
    }
  }

  let processing = Promise.resolve()
  const enqueue = (raw) => {
    processing = processing.then(async () => {
      let msg
      try {
        msg = JSON.parse(raw)
      } catch {
        writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
        return
      }
      const reply = await handleJsonRpcMessage(msg, client)
      if (reply) writeResponse(reply)
    })
  }

  const drain = () => {
    while (buffer.length > 0) {
      const asText = buffer.toString('utf8')
      if (/^Content-Length:/i.test(asText)) {
        framedMode = true
        const sep = buffer.indexOf('\r\n\r\n')
        if (sep === -1) return
        const header = buffer.subarray(0, sep).toString('utf8')
        const match = /Content-Length:\s*(\d+)/i.exec(header)
        if (!match) {
          buffer = buffer.subarray(sep + 4)
          continue
        }
        const len = Number(match[1])
        const bodyStart = sep + 4
        if (buffer.length < bodyStart + len) return
        const body = buffer.subarray(bodyStart, bodyStart + len).toString('utf8')
        buffer = buffer.subarray(bodyStart + len)
        enqueue(body)
      } else {
        const nl = buffer.indexOf('\n')
        if (nl === -1) return
        const line = buffer.subarray(0, nl).toString('utf8').trim()
        buffer = buffer.subarray(nl + 1)
        if (line) enqueue(line)
      }
    }
  }

  input.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
    drain()
  })
}

const isMain = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]
if (isMain) {
  const cfg = loadCliConfig()
  const client = new TixXinBlogClient({ url: cfg.url, token: cfg.token })
  startStdioMcpServer({ client })
}
