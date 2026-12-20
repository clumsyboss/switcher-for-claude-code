const fs = require('fs')
const path = require('path')
const cp = require('child_process')

const profiles = require('./profiles')
const credstore = require('./credstore')
const locks = require('./locks')
const claude = require('./claude')
const store = require('./store')
const fsx = require('./fsx')

const LOCK_STALE_MS = 2 * 60 * 1000
const RUN_TIMEOUT_MS = 75 * 1000
const KILL_GRACE_MS = 5 * 1000
const RENEW_FIRST_MS = 15 * 60 * 1000
const MAX_AGE_MS = 5 * 60 * 1000
const SETUP_MS = 30 * 1000
const OWNER = 'owner.json'

const ARGS = ['-p', 'hi', '--model', 'haiku', '--no-session-persistence', '--tools', '',
  '--system-prompt', 'Reply with one word.', '--strict-mcp-config', '--settings', JSON.stringify({ disableAllHooks: true })]

const STRIP_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR']

function kickoffRoot(root) { return path.join(root, 'kickoff') }

function envFor(dir) {
  const env = claude.envFor(dir)
  for (const k of STRIP_ENV) delete env[k]
  return env
}

function envLive() {
  const env = claude.envFor(null)
  for (const k of STRIP_ENV) if (k !== 'CLAUDE_SECURESTORAGE_CONFIG_DIR') delete env[k]
  return env
}

async function runLive(run) {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'switcher-keepalive-'))
  try { return await (run || runCli)(dir, envLive()) } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {  }
  }
}

function runCli(dir, env, t) {
  const o = t || {}
  const timeoutMs = o.timeoutMs || RUN_TIMEOUT_MS
  const graceMs = o.graceMs || KILL_GRACE_MS
  return new Promise((resolveRun) => {
    let answered = false
    const resolve = (r) => { if (!answered) { answered = true; resolveRun(r) } }
    const bin = o.bin || claude.resolveBin()
    if (!bin) { resolve({ ok: false, reason: "Claude Code's command-line tool (claude) wasn't found" }); return }
    let timedOut = false
    let killer = null
    const child = claude.noStdin(cp.execFile(bin, o.args || ARGS, { cwd: dir, env: env || envFor(dir), windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, _stdout, stderr) => {
        clearTimeout(timer)
        clearTimeout(killer)
        if (!err) { resolve({ ok: true }); return }
        const last = claude.errorLine(stderr)
        resolve({ ok: false, reason: (timedOut ? 'it took too long' : (last || 'claude exited with ' + err.code)).slice(0, 200) })
      }))
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGTERM') } catch {  }
      killer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {  }
        setTimeout(() => {
          try { child.stdout && child.stdout.destroy(); child.stderr && child.stderr.destroy() } catch {  }
          resolve({ ok: false, reason: 'it took too long' })
        }, graceMs).unref?.()
      }, graceMs)
    }, timeoutMs)
  })
}

function destroy(dir) {
  try { credstore.remove(dir) } catch { return false }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {  }
  return !fs.existsSync(dir)
}

function recover(root, dir, name) {
  if (!name || !profiles.exists(root, name)) return 'none'
  let creds
  try { creds = credstore.read(dir) } catch { return 'unreadable' }
  const got = creds && creds.claudeAiOauth
  if (!got || !got.refreshToken) return 'none'
  const release = locks.tryAcquire(root, 'account-' + name, LOCK_STALE_MS)
  if (!release) return 'unreadable'
  try {
    const logins = require('./logins')
    if (logins.settleMoveLocked(root, name).action === 'error') return 'unreadable'
    const payload = profiles.readPayload(root, name)
    if (!payload.credentials) return profiles.pinningOnly(root, name) ? logins.rescueLocked(root, name, creds) : 'none'
    const saved = (payload.credentials && payload.credentials.claudeAiOauth) || {}
    if (got.refreshToken === saved.refreshToken) return 'none'
    if ((got.expiresAt || 0) < (saved.expiresAt || 0)) return 'none'
    profiles.updateCredentials(root, name, { ...payload.credentials, claudeAiOauth: got }, { ifRefreshToken: saved.refreshToken })
    return 'saved'
  } catch { return 'unreadable' } finally { release() }
}

function cleanup(root, opts) {
  const only = opts && opts.only
  let removed = 0
  for (const f of runFolders(root)) {
    if (f.running || (only && f.name !== only)) continue
    if (recover(root, f.dir, f.name) === 'unreadable') continue
    if (destroy(f.dir)) removed++
  }
  return removed
}

function runFolders(root) {
  let entries = []
  try { entries = fs.readdirSync(kickoffRoot(root)) } catch { return [] }
  const out = []
  for (const e of entries) {
    const dir = path.join(kickoffRoot(root), e)
    const owner = fsx.readJsonLoose(path.join(dir, OWNER), null)
    let born = 0
    try { born = (owner && Number(owner.startedAt)) || fs.statSync(dir).mtimeMs } catch { continue }
    const settingUp = !owner && Date.now() - born < SETUP_MS
    const running = settingUp || !!(owner && Number.isInteger(owner.pid) && fsx.pidAlive(owner.pid) && Date.now() - born < MAX_AGE_MS)
    const legacy = !owner && /^(.+)-[A-Za-z0-9]{6}$/.exec(e)
    const name = owner && store.validName(owner.name) ? owner.name
      : legacy && store.validName(legacy[1]) ? legacy[1] : null
    out.push({ dir, name, running })
  }
  return out
}

function hasRunFolder(root, name) {
  return runFolders(root).some((f) => f.name === name)
}

async function startSession(root, name, deps) {
  const d = deps || {}
  const run = d.run || runCli
  if (profiles.readMeta(root, name).needsLogin) {
    return { ok: false, reason: 'its saved login has expired, so sign it in again first' }
  }
  if (profiles.pinningOnly(root, name)) {
    return { ok: false, reason: 'it is used for pinning only, so sign it in again first' }
  }

  const firstCreds = profiles.readPayload(root, name).credentials
  if (!firstCreds) return { ok: false, reason: 'it is used for pinning only, so sign it in again first' }
  const first = firstCreds.claudeAiOauth || {}
  if (d.renew && first.expiresAt && first.expiresAt - Date.now() < RENEW_FIRST_MS) {
    const r = await d.renew(root, name, { force: true })
    if (r && r.failed === 'rejected') return { ok: false, reason: 'its saved login has expired, so sign it in again first' }
  }

  const release = await locks.acquire(root, 'account-' + name, { staleMs: LOCK_STALE_MS, waitMs: 30000 })
  if (!release) return { ok: false, reason: 'its login is being renewed right now, so try again in a minute' }
  let dir = null
  let keep = false
  try {
    const tracker = require('./tracker')
    if (require('./logins').settleMoveLocked(root, name).action === 'error') {
      return { ok: false, reason: 'its login is being moved to pinning, so try again in a minute' }
    }
    const payload = profiles.readPayload(root, name)
    if (!payload.credentials || !payload.credentials.claudeAiOauth) return { ok: false, reason: 'it is used for pinning only, so sign it in again first' }
    const saved = payload.credentials.claudeAiOauth
    if (tracker.liveNow(root, name, profiles.readMeta(root, name), saved)) {
      return { ok: false, reason: "it's the account Claude Code is using now, so its session starts with your next message" }
    }

    fs.mkdirSync(kickoffRoot(root), { recursive: true })
    dir = fs.mkdtempSync(path.join(kickoffRoot(root), name + '-' + process.pid + '-'))
    store.lockdown(dir)
    fsx.writeJsonAtomic(path.join(dir, OWNER), { pid: process.pid, name, startedAt: Date.now() })
    const before = saved.refreshToken
    credstore.write(dir, payload.credentials)
    fsx.writeJsonAtomic(path.join(dir, '.claude.json'), { ...profiles.identityOf(payload), hasCompletedOnboarding: true }, { mode: 0o600 })

    const res = await run(dir)

    let after = null
    try { after = credstore.read(dir) } catch { keep = true }
    const rt = after && after.claudeAiOauth && after.claudeAiOauth.refreshToken
    if (rt && rt !== before) {
      try {
        profiles.updateCredentials(root, name, after, { ifRefreshToken: before })
      } catch (e) {
        keep = true
        return { ok: false, reason: 'its renewed login could not be saved yet (' + e.message + '); it will be retried' }
      }
    }
    return res
  } finally {
    if (dir && !keep) destroy(dir)
    release()
  }
}

module.exports = { startSession, cleanup, recover, destroy, hasRunFolder, runCli, runLive, envFor, envLive, ARGS, STRIP_ENV, RUN_TIMEOUT_MS, LOCK_STALE_MS, MAX_AGE_MS, kickoffRoot }
