const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

let cached
let bundledHints = []

function newestNvm(home) {
  const base = path.join(home, '.nvm', 'versions', 'node')
  let versions = []
  try { versions = fs.readdirSync(base) } catch { return [] }
  const key = (v) => v.replace(/^v/, '').split('.').map((n) => Number(n) || 0)
  versions.sort((a, b) => { const x = key(a); const y = key(b); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] })
  return versions.map((v) => path.join(base, v, 'bin', 'claude'))
}

function candidates(home) {
  if (process.platform === 'win32') {
    return [
      path.join(home, 'AppData', 'Roaming', 'npm', 'node_modules',
        '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
      path.join(home, '.local', 'bin', 'claude.exe'),
    ]
  }
  return [
    path.join(home, '.local', 'bin', 'claude'),
    path.join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    path.join(home, '.npm-global', 'bin', 'claude'),
    path.join(home, '.volta', 'bin', 'claude'),
    path.join(home, '.asdf', 'shims', 'claude'),
    path.join(home, 'Library', 'pnpm', 'claude'),
    path.join(home, '.local', 'share', 'pnpm', 'claude'),
    path.join(home, '.bun', 'bin', 'claude'),
    ...newestNvm(home),
    '/usr/bin/claude',
  ]
}

function fromPath() {
  try {
    const out = cp.execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], {
      encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'],
    })
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      .sort((a, b) => (b.endsWith('.exe') ? 1 : 0) - (a.endsWith('.exe') ? 1 : 0))[0] || null
  } catch { return null }
}

function fromLoginShell() {
  if (process.platform === 'win32') return null
  const sh = process.env.SHELL || '/bin/zsh'
  try {
    const out = cp.execFileSync(sh, ['-lic', 'command -v claude'], {
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    })
    const hit = out.split(/\r?\n/).map((x) => x.trim()).filter((x) => path.isAbsolute(x)).pop()
    return hit && fs.existsSync(hit) ? hit : null
  } catch { return null }
}

const EXTENSION_DIRS = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.vscode-oss']

function addBundledHint(dir) {
  if (typeof dir === 'string' && dir && !bundledHints.includes(dir)) bundledHints.push(dir)
}

function targets(platform, arch) {
  const chip = arch === 'arm' ? 'armhf' : arch
  if (platform === 'linux') return ['linux-' + chip, 'alpine-' + chip]
  return [platform + '-' + chip]
}

function bundled(home, hints, platform, arch) {
  const p = platform || process.platform
  const ok = targets(p, arch || process.arch)
  const found = []
  for (const base of EXTENSION_DIRS) {
    const dir = path.join(home, base, 'extensions')
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const n of names) {
      const m = /^anthropic\.claude-code-(\d+)\.(\d+)\.(\d+)(?:-([a-z0-9]+-[a-z0-9]+))?$/.exec(n)
      if (!m || (m[4] && !ok.includes(m[4]))) continue
      found.push({ dir: path.join(dir, n), v: [+m[1], +m[2], +m[3]], rank: m[4] ? ok.indexOf(m[4]) : ok.length })
    }
  }
  found.sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2] || a.rank - b.rank)
  const exe = p === 'win32' ? 'claude.exe' : 'claude'
  return [...(hints || []), ...found.map((f) => f.dir)].map((d) => path.join(d, 'resources', 'native-binary', exe))
}

function resolveBin() {
  if (cached && fs.existsSync(cached)) return cached
  cached = null
  const home = os.homedir()
  for (const c of candidates(home)) if (fs.existsSync(c)) return (cached = c)
  const hit = fromPath() || fromLoginShell() || bundled(home, bundledHints).find((c) => fs.existsSync(c))
  if (hit) cached = hit
  return hit || null
}

function isDefaultDir(configDir) {
  if (!configDir) return true
  const a = path.resolve(configDir)
  const b = path.resolve(os.homedir(), '.claude')
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function envFor(configDir, extra) {
  const env = { ...process.env, ...(extra || {}) }
  const setAside = env.CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR
  delete env.CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR
  if (isDefaultDir(configDir)) {
    delete env.CLAUDE_CONFIG_DIR
    if (setAside !== undefined && env.CLAUDE_SECURESTORAGE_CONFIG_DIR === undefined) env.CLAUDE_SECURESTORAGE_CONFIG_DIR = setAside
  } else {
    env.CLAUDE_CONFIG_DIR = configDir
    delete env.CLAUDE_SECURESTORAGE_CONFIG_DIR
  }
  return env
}

function authStatus(configDir, timeout = 30000) {
  const bin = resolveBin()
  if (!bin) return { ok: false, error: 'claude CLI not found on PATH' }
  const r = cp.spawnSync(bin, ['auth', 'status', '--json'], {
    env: envFor(configDir), encoding: 'utf8', windowsHide: true, timeout,
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024,
  })
  if (r.error) return { ok: false, error: r.error.message }
  let j
  try { j = JSON.parse((r.stdout || '').trim()) } catch {
    return { ok: false, error: (r.stderr || '').trim() || `claude exited ${r.status}` }
  }
  return {
    ok: true,
    loggedIn: !!j.loggedIn,
    email: j.email || null,
    orgName: j.orgName || null,
    subscriptionType: j.subscriptionType || null,
    authMethod: j.authMethod || null,
  }
}

const STDERR_NOISE = /no stdin data received|redirect stdin explicitly/i

function noStdin(child) {
  try { if (child && child.stdin) child.stdin.end() } catch {  }
  return child
}

function errorLine(stderr) {
  return String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !STDERR_NOISE.test(l)).pop() || null
}

module.exports = { resolveBin, envFor, authStatus, candidates, bundled, addBundledHint, noStdin, errorLine }
