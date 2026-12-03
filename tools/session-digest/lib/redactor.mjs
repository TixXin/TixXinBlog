/**
 * @file redactor.mjs
 * @description 确定性本地安全扫描与脱敏引擎：在送入 LLM 前与发布前双道拦截，命中高危凭据直接阻断，PII 与本机路径自动打码。
 */

const CRITICAL_PATTERNS = [
  { name: 'private_key', pattern: new RegExp(`-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----`) },
  { name: 'tixxin_pat', pattern: /\btxb_[A-Za-z0-9_-]{20,}\b/ },
  { name: 'openai_key', pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/ },
  { name: 'anthropic_key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'github_token', pattern: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{24,}\b/ },
  { name: 'aws_access_key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'google_api_key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: 'slack_token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/ },
  { name: 'db_connection_url', pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^/\s:@]+:[^@\s]+@[^\s]+/i },
  { name: 'jwt_token', pattern: /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/ },
  { name: 'bearer_header', pattern: /\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/-]{16,}/i },
  { name: 'cookie_header', pattern: /\b(?:Set-)?Cookie\s*:\s*[^;\n]{8,}/i },
  {
    name: 'secret_assignment',
    pattern: /\b(?:API_KEY|SECRET_KEY|ACCESS_SECRET|PRIVATE_KEY|DB_PASSWORD|PASSWORD|TOKEN)\s*[:=]\s*['"]?[A-Za-z0-9._/+=-]{16,}['"]?/i,
  },
]

const PII_REPLACERS = [
  { name: 'home_path_mac', pattern: /\/Users\/[A-Za-z0-9._-]+\//g, replace: '~/' },
  { name: 'home_path_linux', pattern: /\/home\/[A-Za-z0-9._-]+\//g, replace: '~/' },
  {
    name: 'private_ipv4',
    pattern: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g,
    replace: '[PRIVATE_IP]',
  },
  { name: 'email', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replace: '[EMAIL_REDACTED]' },
  { name: 'cn_phone', pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g, replace: '[PHONE_REDACTED]' },
]

/** 计算字符串香农熵，用于辅助识别未知前缀的高熵密钥字面量 */
export function shannonEntropy(value) {
  if (!value) return 0
  const counts = new Map()
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let entropy = 0
  for (const count of counts.values()) {
    const p = count / value.length
    entropy -= p * Math.log2(p)
  }
  return entropy
}

function detectHighEntropyAssignments(text) {
  const hits = []
  const pattern = /\b(?:secret|key|token|credential|passwd|apikey)[a-z0-9_-]*\s*[:=]\s*['"]([A-Za-z0-9+/_=-]{24,})['"]/gi
  for (const match of text.matchAll(pattern)) {
    const candidate = match[1]
    if (candidate && shannonEntropy(candidate) >= 3.8) {
      hits.push('high_entropy_secret')
      break
    }
  }
  return hits
}

/**
 * 扫描并脱敏单段文本：
 * - blocked === true：命中高危密钥/私钥/连接串，必须阻断该片段进入模型与发布队列
 * - blocked === false：返回脱敏后的安全文本与命中的 PII 脱敏统计
 */
export function scanAndRedact(text) {
  const input = String(text ?? '')
  const criticalHits = []
  for (const rule of CRITICAL_PATTERNS) {
    if (rule.pattern.test(input)) criticalHits.push(rule.name)
  }
  for (const hit of detectHighEntropyAssignments(input)) criticalHits.push(hit)
  if (criticalHits.length > 0) {
    return { blocked: true, reasons: [...new Set(criticalHits)], text: '', redactions: [] }
  }

  let sanitized = input
  const redactions = []
  for (const rule of PII_REPLACERS) {
    const next = sanitized.replace(rule.pattern, rule.replace)
    if (next !== sanitized) {
      redactions.push(rule.name)
      sanitized = next
    }
  }
  return { blocked: false, reasons: [], text: sanitized, redactions }
}
