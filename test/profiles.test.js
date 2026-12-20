require('./fake-security')
const fs = require('fs')
const os = require('os')
const path = require('path')

const profiles = require('../lib/profiles.js')
const credstore = require('../lib/credstore.js')

const TMP = path.join(os.tmpdir(), 'cs-prof-' + Date.now())
const HOME = path.join(TMP, 'home')
const ROOT = path.join(TMP, 'switcher')
const OPTS = { home: HOME }

let pass = 0, fail = 0
function check(label, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label) }
  else { fail++; console.log('  FAIL  ' + label + (extra ? '  <- ' + extra : '')) }
}

const P = profiles.paths(OPTS)

function writeLogin(email, org, token) {
  fs.mkdirSync(P.claudeDir, { recursive: true })
  credstore.write(null, {
    claudeAiOauth: { accessToken: token, refreshToken: token + '-r', expiresAt: 123 },
    trustedDeviceToken: 'device-' + email,
  }, OPTS)
}

function writeConfig(email, org, extra) {
  fs.writeFileSync(P.claudeJson, JSON.stringify({
    oauthAccount: { emailAddress: email, organizationName: org, seatTier: 'max' },
    userID: 'uid-' + email,
    projects: { 'c:/work/repo': { history: ['chat-1', 'chat-2'], allowedTools: ['Bash'] } },
    numStartups: 42,
    tipsHistory: { 'some-tip': 1 },
    cachedUsageUtilization: { accountUuid: 'uuid-' + email, utilization: {} },
    cachedArtifactRoster: { accountUuid: 'uuid-' + email },
    githubWebConnectionStatusCache: { accountUuid: 'uuid-' + email },
    groveConfigCache: { 'uuid-a': {}, 'uuid-b': {} },
    ...(extra || {}),
  }, null, 2))
}

async function main() {
  fs.mkdirSync(HOME, { recursive: true })
  fs.mkdirSync(ROOT, { recursive: true })
  console.log('fake home:', HOME)

  console.log('\n-- capture account A --')
  writeLogin('a@example.com', 'Org A', 'TOKEN-A')
  writeConfig('a@example.com', 'Org A')
  check('sees a current login', profiles.hasCurrentLogin(OPTS))
  const capA = profiles.capture(ROOT, 'acctA', OPTS)
  check('captured identity', capA.email === 'a@example.com', JSON.stringify(capA))
  check('profile blob written', profiles.exists(ROOT, 'acctA'))
  const blob = fs.readFileSync(path.join(ROOT, 'profiles', 'acctA.enc'))
  check('blob is encrypted (no token in plaintext)', !blob.toString('utf8').includes('TOKEN-A'))
  check('sidecar meta is readable and non-secret', (() => {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'profiles', 'acctA.meta.json'), 'utf8'))
    return m.email === 'a@example.com' && !JSON.stringify(m).includes('TOKEN-A')
  })())

  console.log('\n-- log in as account B, capture it --')
  writeLogin('b@example.com', 'Org B', 'TOKEN-B')
  writeConfig('b@example.com', 'Org B')
  profiles.capture(ROOT, 'acctB', OPTS)
  check('two profiles listed', profiles.list(ROOT).length === 2,
    JSON.stringify(profiles.list(ROOT).map((p) => p.name)))
  check('active profile detected as B', profiles.activeProfile(ROOT, OPTS) === 'acctB',
    String(profiles.activeProfile(ROOT, OPTS)))

  console.log('\n-- add a conversation, then switch A -> verify nothing is lost --')
  const proj = path.join(P.claudeDir, 'projects', 'c--work-repo')
  fs.mkdirSync(proj, { recursive: true })
  fs.writeFileSync(path.join(proj, 'session-xyz.jsonl'), '{"msg":"my important chat"}\n')
  fs.mkdirSync(path.join(P.claudeDir, 'todos'), { recursive: true })
  fs.writeFileSync(path.join(P.claudeDir, 'todos', 't.json'), '{"todo":1}')

  const applied = profiles.apply(ROOT, 'acctA', OPTS)
  check('switch reports account A', applied.email === 'a@example.com', JSON.stringify(applied))

  const creds = credstore.read(null, OPTS)
  check('credentials are now A', creds.claudeAiOauth.accessToken === 'TOKEN-A',
    creds.claudeAiOauth.accessToken)
  check('trustedDeviceToken swapped too', creds.trustedDeviceToken === 'device-a@example.com')

  const cfg = JSON.parse(fs.readFileSync(P.claudeJson, 'utf8'))
  check('oauthAccount is now A', cfg.oauthAccount.emailAddress === 'a@example.com')
  check('userID swapped', cfg.userID === 'uid-a@example.com', cfg.userID)

  check('CONVERSATION FILE SURVIVES',
    fs.readFileSync(path.join(proj, 'session-xyz.jsonl'), 'utf8').includes('my important chat'))
  check('project history survives',
    cfg.projects['c:/work/repo'].history.length === 2, JSON.stringify(cfg.projects))
  check('allowedTools survive', cfg.projects['c:/work/repo'].allowedTools[0] === 'Bash')
  check('todos survive', fs.existsSync(path.join(P.claudeDir, 'todos', 't.json')))
  check('unrelated machine state survives', cfg.numStartups === 42 && !!cfg.tipsHistory)

  console.log('\n-- stale account caches cleared --')
  check('cachedUsageUtilization cleared', cfg.cachedUsageUtilization === undefined)
  check('cachedArtifactRoster cleared', cfg.cachedArtifactRoster === undefined)
  check('githubWebConnectionStatusCache cleared', cfg.githubWebConnectionStatusCache === undefined)
  check('uuid-keyed cache left intact', !!cfg.groveConfigCache && Object.keys(cfg.groveConfigCache).length === 2)

  console.log('\n-- switch back to B --')
  profiles.apply(ROOT, 'acctB', OPTS)
  const creds2 = credstore.read(null, OPTS)
  const cfg2 = JSON.parse(fs.readFileSync(P.claudeJson, 'utf8'))
  check('credentials are B again', creds2.claudeAiOauth.accessToken === 'TOKEN-B')
  check('identity is B again', cfg2.oauthAccount.emailAddress === 'b@example.com')
  check('conversation still there after 2 switches',
    fs.existsSync(path.join(proj, 'session-xyz.jsonl')))
  check('project history still there', cfg2.projects['c:/work/repo'].history.length === 2)

  console.log('\n-- refresh capture does not lose a rotated token --')
  writeLogin('b@example.com', 'Org B', 'TOKEN-B-ROTATED')
  profiles.capture(ROOT, 'acctB', OPTS)
  profiles.apply(ROOT, 'acctA', OPTS)
  profiles.apply(ROOT, 'acctB', OPTS)
  const creds3 = credstore.read(null, OPTS)
  check('rotated token preserved through a round trip',
    creds3.claudeAiOauth.accessToken === 'TOKEN-B-ROTATED', creds3.claudeAiOauth.accessToken)

  console.log('\n-- remove a profile --')
  profiles.remove(ROOT, 'acctA')
  check('profile gone', !profiles.exists(ROOT, 'acctA'))
  check('meta gone', !fs.existsSync(path.join(ROOT, 'profiles', 'acctA.meta.json')))
  check('live login untouched by removal', credstore.exists(null, OPTS))

  console.log('\n-- importFromDir: move a staged login into a profile --')
  const stage = path.join(TMP, 'stage-c')
  fs.mkdirSync(stage, { recursive: true })
  fs.writeFileSync(path.join(stage, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: 'TOKEN-C', refreshToken: 'REFRESH-C' },
  }))
  fs.writeFileSync(path.join(stage, '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: 'c@example.com', organizationName: 'Org C' }, userID: 'uid-c',
    projects: { should: 'not be copied' },
  }))
  const imp = profiles.importFromDir(ROOT, 'acctC', stage, { move: true })
  check('import reports identity', imp.email === 'c@example.com', JSON.stringify(imp))
  check('profile created', profiles.exists(ROOT, 'acctC'))
  check('source credentials removed after verified copy', !fs.existsSync(path.join(stage, '.credentials.json')))
  check('source config left in place', fs.existsSync(path.join(stage, '.claude.json')))
  check('encrypted blob holds no plaintext token',
    !fs.readFileSync(path.join(ROOT, 'profiles', 'acctC.enc')).toString('utf8').includes('TOKEN-C'))

  profiles.apply(ROOT, 'acctC', OPTS)
  const credsC = credstore.read(null, OPTS)
  const cfgC = JSON.parse(fs.readFileSync(P.claudeJson, 'utf8'))
  check('imported profile applies as the live login', credsC.claudeAiOauth.accessToken === 'TOKEN-C')
  check('staged project state was not carried over', cfgC.projects && !cfgC.projects.should)

  console.log('\n-- importFromDir: copy mode keeps the source --')
  const stageD = path.join(TMP, 'stage-d')
  fs.mkdirSync(stageD, { recursive: true })
  fs.writeFileSync(path.join(stageD, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: 'TOKEN-D', refreshToken: 'REFRESH-D' },
  }))
  let noId = null
  try { profiles.importFromDir(ROOT, 'acctD', stageD, { fallback: { email: 'd@example.com', org: 'Org D' } }) } catch (e) { noId = e }
  check('a login without account details is not imported yet', noId && noId.code === 'ENOIDENTITY' && !profiles.exists(ROOT, 'acctD'))
  check('and its login is left where it is', fs.existsSync(path.join(stageD, '.credentials.json')))
  fs.writeFileSync(path.join(stageD, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'd@example.com', organizationName: 'Org D', accountUuid: 'uuid-d' } }))
  profiles.importFromDir(ROOT, 'acctD', stageD, { fallback: { email: 'd@example.com', org: 'Org D' } })
  check('copy mode leaves the source login', fs.existsSync(path.join(stageD, '.credentials.json')))
  check('once Claude Code has written them, it is imported',
    (profiles.list(ROOT).find((p) => p.name === 'acctD') || {}).email === 'd@example.com')

  console.log('\n-- importFromDir: nothing to import --')
  let threw = false
  try { profiles.importFromDir(ROOT, 'acctE', path.join(TMP, 'no-such-dir'), { move: true }) } catch { threw = true }
  check('throws when the folder has no login', threw)
  check('no empty profile left behind', !profiles.exists(ROOT, 'acctE'))

  console.log('\n-- findByEmail / capturedAt --')
  check('finds the profile holding an email', profiles.findByEmail(ROOT, 'c@example.com') === 'acctC')
  check('ignores the excluded name', profiles.findByEmail(ROOT, 'c@example.com', 'acctC') === null)
  check('unknown email finds nothing', profiles.findByEmail(ROOT, 'nobody@example.com') === null)
  check('capturedAt is a recent timestamp', Date.now() - profiles.capturedAt(ROOT, 'acctC') < 60000)
  console.log('\n-- remote control switch writes settings.json safely --')
  const remote = require('../lib/remote.js')
  const settingsFile = remote.settingsPath(OPTS)
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true })
  fs.writeFileSync(settingsFile, JSON.stringify({
    env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_EXPORTER_OTLP_HEADERS: 'secret-header' },
    hooks: { SessionEnd: [{ matcher: '*', hooks: [{ type: 'command', command: 'relay.bat' }] }] },
    theme: 'dark',
    remoteControlAtStartup: true,
  }, null, 2))

  check('starts enabled', remote.isDisabled(OPTS) === false)

  const off = remote.setDisabled(true, OPTS)
  check('reports the change', off.changed === true && off.disabled === true)
  check('flag written', remote.isDisabled(OPTS) === true)
  const afterOff = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  check('disableRemoteControl set to true', afterOff.disableRemoteControl === true)
  check('hooks preserved', afterOff.hooks.SessionEnd[0].hooks[0].command === 'relay.bat')
  check('env preserved', afterOff.env.OTEL_EXPORTER_OTLP_HEADERS === 'secret-header')
  check('other settings preserved', afterOff.theme === 'dark' && afterOff.remoteControlAtStartup === true)

  check('setting it again is a no-op', remote.setDisabled(true, OPTS).changed === false)

  const on = remote.setDisabled(false, OPTS)
  check('turning it back on reports a change', on.changed === true && on.disabled === false)
  const afterOn = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  check('flag removed rather than left as false', !('disableRemoteControl' in afterOn))
  check('everything else still intact',
    afterOn.theme === 'dark' && afterOn.env.CLAUDE_CODE_ENABLE_TELEMETRY === '1' &&
    afterOn.hooks.SessionEnd[0].hooks[0].command === 'relay.bat')
  check('no temp files left behind',
    fs.readdirSync(path.dirname(settingsFile)).every((f) => !f.includes('.tmp-')))

  console.log('\n-- remote control preference is per account --')
  const store2 = require('../lib/store.js')
  store2.setRemote(ROOT, 'acctB', 'off')
  check('stored for one account', store2.getRemote(ROOT, 'acctB') === 'off')
  check('other accounts unaffected', store2.getRemote(ROOT, 'acctC') === 'on')
  check('survives a registry round trip',
    JSON.parse(fs.readFileSync(path.join(ROOT, 'registry.json'), 'utf8')).remote.acctB === 'off')
  store2.setRemote(ROOT, 'acctB', 'on')
  check('clearing removes the entry',
    !JSON.parse(fs.readFileSync(path.join(ROOT, 'registry.json'), 'utf8')).remote.acctB)

  console.log('\n-- a missing settings.json is created, not crashed on --')
  fs.rmSync(settingsFile, { force: true })
  check('reads as enabled when absent', remote.isDisabled(OPTS) === false)
  remote.setDisabled(true, OPTS)
  check('creates the file with just the flag', (() => {
    const j = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    return j.disableRemoteControl === true && Object.keys(j).length === 1
  })())
  console.log('\n-- Artifacts per account writes enableArtifact, and only false --')
  const artifacts = require('../lib/artifacts.js')
  fs.writeFileSync(settingsFile, JSON.stringify({ theme: 'dark', hooks: { Stop: [] } }, null, 2))
  check('on by default', artifacts.isOff(OPTS) === false)
  check('turning it off reports a change', artifacts.setOff(true, OPTS).changed === true)
  let a1 = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  check('writes enableArtifact: false', a1.enableArtifact === false && artifacts.isOff(OPTS) === true)
  check('keeps everything else', a1.theme === 'dark' && Array.isArray(a1.hooks.Stop))
  check('off again is a no-op', artifacts.setOff(true, OPTS).changed === false)
  artifacts.setOff(false, OPTS)
  a1 = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  check('on removes the key rather than writing true', !('enableArtifact' in a1) && a1.theme === 'dark')
  check('on again is a no-op', artifacts.setOff(false, OPTS).changed === false)
  store2.setArtifacts(ROOT, 'acctB', 'off')
  check('the preference is per account', store2.getArtifacts(ROOT, 'acctB') === 'off' && store2.getArtifacts(ROOT, 'acctC') === 'on')
  check('and marks the setting as managed', store2.artifactsManaged(ROOT) === true)
  store2.setArtifacts(ROOT, 'acctB', 'on')
  check('with nobody off, nothing is managed', store2.artifactsManaged(ROOT) === false)

  console.log('\n-- a settings.json that is not valid JSON is never rewritten --')
  const broken = '{ "hooks": { "Stop": [ ] }, // a comment\n "theme": "dark" }'
  fs.writeFileSync(settingsFile, broken)
  let refused = null
  try { artifacts.setOff(true, OPTS) } catch (e) { refused = e }
  check('Artifacts refuses, with a reason', refused && /not valid JSON/.test(refused.message))
  refused = null
  try { remote.setDisabled(true, OPTS) } catch (e) { refused = e }
  check('so does Remote Control', refused && /not valid JSON/.test(refused.message))
  check('and the file is exactly as it was', fs.readFileSync(settingsFile, 'utf8') === broken)
  fs.writeFileSync(settingsFile, '\uFEFF{"theme":"dark"}')
  check('a byte-order mark is not mistaken for damage', artifacts.setOff(true, OPTS).changed === true &&
    JSON.parse(fs.readFileSync(settingsFile, 'utf8')).theme === 'dark')

  console.log('\n-- one account\'s login is never saved under another (audit #1, #2) --')
  {
    const secrets = require('../lib/secrets.js')
    const H2 = path.join(TMP, 'home2')
    const R2 = path.join(TMP, 'root2')
    fs.mkdirSync(H2, { recursive: true })
    fs.mkdirSync(R2, { recursive: true })
    const O2 = { home: H2 }
    const P2 = profiles.paths(O2)
    const live = (email, uuid, rt) => {
      fs.mkdirSync(P2.claudeDir, { recursive: true })
      credstore.write(null, { claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 3600e3 } }, O2)
      let prev = { projects: { '/w': { allowedTools: ['Bash'] } }, mcpServers: { s: { command: 'x' } } }
      try { prev = JSON.parse(fs.readFileSync(P2.claudeJson, 'utf8')) || prev } catch {  }
      fs.writeFileSync(P2.claudeJson, JSON.stringify({ ...prev, oauthAccount: { emailAddress: email, organizationName: 'Org', accountUuid: uuid }, userID: 'u-' + uuid }, null, 2))
    }
    const saveRaw = (name, payload) => fs.writeFileSync(path.join(profiles.profilesDir(R2), name + '.enc'),
      secrets.protect(Buffer.from(JSON.stringify({ capturedAt: new Date().toISOString(), ...payload }))))
    const rtOf = (n) => profiles.readPayload(R2, n).credentials.claudeAiOauth.refreshToken
    const liveRt = () => credstore.read(null, O2).claudeAiOauth.refreshToken
    const code = (fn) => { try { fn(); return null } catch (e) { return e.code || e.message } }

    live('one@x.co', 'uuid-1', 'RT-1'); profiles.capture(R2, 'one', O2)
    live('two@x.co', 'uuid-2', 'RT-2'); profiles.capture(R2, 'two', O2)
    live('one@x.co', 'uuid-1b', 'RT-1B'); profiles.capture(R2, 'one-b', O2)
    check('one email in two organizations: the live one is told apart by its uuid', profiles.activeProfile(R2, O2) === 'one-b', profiles.activeProfile(R2, O2))
    check('saving the live login over a different account is refused',
      code(() => profiles.capture(R2, 'one', O2)) === 'EACCOUNTMISMATCH' && rtOf('one') === 'RT-1')
    check('so is saving it under a second name', code(() => profiles.capture(R2, 'copy', O2)) === 'EACCOUNTMISMATCH' && !profiles.exists(R2, 'copy'))
    check('a duplicate account found by uuid, not just email', profiles.findSameAccount(R2, { accountUuid: 'uuid-2', email: 'x@y.z' }) === 'two')

    const noId = JSON.parse(fs.readFileSync(P2.claudeJson, 'utf8'))
    delete noId.oauthAccount
    fs.writeFileSync(P2.claudeJson, JSON.stringify(noId))
    check('a login without account details is never saved', code(() => profiles.capture(R2, 'one-b', O2)) === 'ENOIDENTITY' && rtOf('one-b') === 'RT-1B')
    live('one@x.co', 'uuid-1b', 'RT-1B')
    profiles.capture(R2, 'one-b', O2)
    check('a saved account is backed up before it is overwritten',
      fs.readdirSync(path.join(R2, 'backups')).some((f) => /^one-b-.*\.enc$/.test(f)))

    saveRaw('bare', { credentials: { claudeAiOauth: { accessToken: 'AT-N', refreshToken: 'RT-N' } }, identity: {} })
    check('an account saved without its details is not switched to', code(() => profiles.apply(R2, 'bare', O2)) === 'ENOIDENTITY' && liveRt() === 'RT-1B')

    for (const [what, text] of [['half-written', '{"projects": {"/w": {'], ['empty', ''], ['null', 'null']]) {
      fs.writeFileSync(P2.claudeJson, text)
      const c = code(() => profiles.apply(R2, 'two', O2))
      check('a ' + what + ' ~/.claude.json stops the switch, and is left exactly as it was',
        c === 'EUNREADABLEJSON' && fs.readFileSync(P2.claudeJson, 'utf8') === text && liveRt() === 'RT-1B', String(c))
    }
    fs.writeFileSync(P2.claudeJson, '﻿' + JSON.stringify({ projects: { '/w': { allowedTools: ['Bash'] } }, mcpServers: { s: {} },
      oauthAccount: { emailAddress: 'one@x.co', accountUuid: 'uuid-1b' }, userID: 'u-1b' }))
    profiles.apply(R2, 'two', O2)
    const afterBom = JSON.parse(fs.readFileSync(P2.claudeJson, 'utf8'))
    check('a byte-order mark is not damage: the switch goes ahead and keeps everything else',
      afterBom.oauthAccount.accountUuid === 'uuid-2' && afterBom.projects['/w'] && afterBom.mcpServers.s && liveRt() === 'RT-2')

    saveRaw('nouid', { credentials: { claudeAiOauth: { accessToken: 'AT-3', refreshToken: 'RT-3' } },
      identity: { oauthAccount: { emailAddress: 'three@x.co', accountUuid: 'uuid-3' } } })
    profiles.apply(R2, 'nouid', O2)
    check('identity keys the account lacks are removed, not left over from the previous one',
      !('userID' in JSON.parse(fs.readFileSync(P2.claudeJson, 'utf8'))))

    live('two@x.co', 'uuid-2', 'RT-2')
    profiles.apply(R2, 'two', O2)
    fs.copyFileSync(path.join(profiles.profilesDir(R2), 'two.enc'), path.join(profiles.profilesDir(R2), 'two-old.enc'))
    profiles.writeMeta(R2, 'two-old', { ...profiles.readMeta(R2, 'two'), capturedAt: '2020-01-01T00:00:00.000Z' })
    check('with one account saved twice, the live one is the copy saved last', profiles.activeProfile(R2, O2) === 'two')
    check('saving the live login into it still works (no dead end)', code(() => profiles.capture(R2, 'two', O2)) === null)
    check('and the duplicate is reported', JSON.stringify(profiles.duplicates(R2)) === '[["two","two-old"]]', JSON.stringify(profiles.duplicates(R2)))
    profiles.remove(R2, 'two-old')

    const stageX = path.join(TMP, 'stage-x')
    fs.mkdirSync(stageX, { recursive: true })
    credstore.write(stageX, { claudeAiOauth: { accessToken: 'AT-X', refreshToken: 'RT-X' } }, O2)
    profiles.importFromDir(R2, 'xen', stageX, { move: true, confirmedEmail: 'x@x.co', fallback: { org: 'Org X' } })
    check('a confirmed sign-in without written details is named by the email the CLI reported',
      profiles.readMeta(R2, 'xen').email === 'x@x.co' && profiles.readPayload(R2, 'xen').identity.oauthAccount.emailAddress === 'x@x.co')

    if (process.platform !== 'win32') {
      fs.chmodSync(P2.claudeJson, 0o600)
      profiles.apply(R2, 'two', O2)
      check('~/.claude.json stays private (0600) after a switch', (fs.statSync(P2.claudeJson).mode & 0o777) === 0o600,
        (fs.statSync(P2.claudeJson).mode & 0o777).toString(8))
      const real = path.join(TMP, 'dotfiles-claude.json')
      fs.renameSync(P2.claudeJson, real)
      fs.symlinkSync(real, P2.claudeJson)
      profiles.apply(R2, 'nouid', O2)
      check('a symlinked ~/.claude.json stays a link, and the file it points to is what changes',
        fs.lstatSync(P2.claudeJson).isSymbolicLink() && JSON.parse(fs.readFileSync(real, 'utf8')).oauthAccount.accountUuid === 'uuid-3')
      fs.rmSync(P2.claudeJson)
      fs.renameSync(real, P2.claudeJson)

      if (!(process.getuid && process.getuid() === 0)) {
        const before = liveRt()
        fs.chmodSync(H2, 0o500)
        let failed = false
        try { profiles.apply(R2, 'two', O2) } catch { failed = true }
        fs.chmodSync(H2, 0o700)
        check('if ~/.claude.json can\'t be written, the previous login is put back', failed && liveRt() === before, liveRt())
      }
    } else {
      const twoRt = profiles.readPayload(R2, 'two').credentials.claudeAiOauth.refreshToken
      if (liveRt() === twoRt) profiles.apply(R2, 'nouid', O2)
      const marker = path.join(TMP, 'holding')
      const holder = require('child_process').spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '$f = [IO.File]::Open(' + "'" + P2.claudeJson.replace(/'/g, "''") + "'" + ', [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read); ' +
        '[IO.File]::WriteAllText(' + "'" + marker.replace(/'/g, "''") + "'" + ', \'\'); Start-Sleep -Seconds 15; $f.Close()'], { stdio: 'ignore', windowsHide: true })
      const fsx = require('../lib/fsx.js')
      for (let i = 0; i < 600 && !fs.existsSync(marker); i++) fsx.sleepSync(25)
      const before = liveRt()
      const cfgBefore = fs.readFileSync(P2.claudeJson, 'utf8')
      let failed = null
      try { profiles.apply(R2, 'two', O2) } catch (e) { failed = e.code || e.message }
      holder.kill()
      check('if ~/.claude.json can\'t be written, the previous login is put back',
        failed === 'EHELD' && before !== twoRt && liveRt() === before && fs.readFileSync(P2.claudeJson, 'utf8') === cfgBefore, String(failed))
    }
  }

  console.log('\n-- login end dates for accounts saved before they were kept beside them --')
  {
    const secrets = require('../lib/secrets.js')
    const R3 = path.join(TMP, 'root3')
    fs.mkdirSync(profiles.profilesDir(R3), { recursive: true })
    const END = Date.now() + 20 * 86400e3
    const save = (name, oauth) => {
      fs.writeFileSync(path.join(profiles.profilesDir(R3), name + '.enc'), secrets.protect(Buffer.from(JSON.stringify({
        credentials: { claudeAiOauth: oauth }, identity: { oauthAccount: { emailAddress: name + '@example.com', accountUuid: 'uuid-' + name } },
        capturedAt: new Date().toISOString() }))))
      profiles.writeMeta(R3, name, { email: name + '@example.com', accountUuid: 'uuid-' + name })
    }
    save('dated', { accessToken: 'AT-1', refreshToken: 'RT-1', refreshTokenExpiresAt: END })
    save('undated', { accessToken: 'AT-2', refreshToken: 'RT-2' })
    const filled = profiles.fillLoginExpiry(R3)
    check('an account whose saved login has an end date gets it beside it', profiles.readMeta(R3, 'dated').loginExpiresAt === END &&
      JSON.stringify(filled) === '["dated"]', JSON.stringify(filled))
    check('one whose saved login doesn\'t say is left as it was', !('loginExpiresAt' in profiles.readMeta(R3, 'undated')))
    check('and the next start changes nothing', profiles.fillLoginExpiry(R3).length === 0)
  }

  console.log('\n-- an account saved straight after a sign-in gets its organization\'s name from the others in it --')
  {
    const secrets = require('../lib/secrets.js')
    const R5 = path.join(TMP, 'root5')
    fs.mkdirSync(profiles.profilesDir(R5), { recursive: true })
    const save = (name, orgUuid, org) => {
      fs.writeFileSync(path.join(profiles.profilesDir(R5), name + '.enc'), secrets.protect(Buffer.from(JSON.stringify({
        credentials: { claudeAiOauth: { accessToken: 'AT-' + name, refreshToken: 'RT-' + name } },
        identity: { oauthAccount: { emailAddress: name + '@example.com', accountUuid: 'uuid-' + name, organizationUuid: orgUuid } },
        capturedAt: new Date().toISOString() }))))
      profiles.writeMeta(R5, name, { email: name + '@example.com', org, accountUuid: 'uuid-' + name, orgUuid })
    }
    save('teamA', 'org-team', 'Team Co')
    save('teamB', 'org-team', 'Team Co')
    save('fresh', 'org-team', null)
    save('alone', 'org-alone', null)
    save('split1', 'org-split', 'Old Name')
    save('split2', 'org-split', 'New Name')
    save('split3', 'org-split', null)
    const filled = profiles.fillOrgNames(R5)
    check('the account with only the organization\'s id gets the name the others in it give',
      profiles.readMeta(R5, 'fresh').org === 'Team Co' && JSON.stringify(filled) === '["fresh"]', JSON.stringify(filled))
    check('one alone in its organization is left as it was', profiles.readMeta(R5, 'alone').org === null)
    check('one whose organization the others name two ways is left as it was', profiles.readMeta(R5, 'split3').org === null)
    check('the others keep their own names', profiles.readMeta(R5, 'split1').org === 'Old Name' && profiles.readMeta(R5, 'teamA').org === 'Team Co')
    check('and the next start changes nothing', profiles.fillOrgNames(R5).length === 0)

    const dir = path.join(TMP, 'signin5')
    fs.mkdirSync(dir, { recursive: true })
    const SO = { home: path.join(TMP, 'home5') }
    credstore.write(dir, { claudeAiOauth: { accessToken: 'AT-new', refreshToken: 'RT-new', expiresAt: 1, subscriptionType: 'team' } }, SO)
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({
      oauthAccount: { emailAddress: 'new@example.com', accountUuid: 'uuid-new', organizationUuid: 'org-team' }, userID: 'uid-new' }))
    const res = profiles.importFromDir(R5, 'newcomer', dir, SO)
    check('a sign-in saved before Claude Code wrote the organization\'s name is saved with it',
      res.org === 'Team Co' && profiles.readMeta(R5, 'newcomer').org === 'Team Co', JSON.stringify(res))
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({
      oauthAccount: { emailAddress: 'solo@example.com', accountUuid: 'uuid-solo', organizationUuid: 'org-nobody' }, userID: 'uid-solo' }))
    credstore.write(dir, { claudeAiOauth: { accessToken: 'AT-solo', refreshToken: 'RT-solo', expiresAt: 1 } }, SO)
    check('control: one in an organization no saved account is in has no name to take',
      profiles.importFromDir(R5, 'solo', dir, SO).org === null)
  }

  console.log('\n-- the active account comes from the live login, not from a line a pinned chat wrote --')
  {
    const H4 = path.join(TMP, 'home4')
    const R4 = path.join(TMP, 'switcher4')
    const O4 = { home: H4 }
    const P4 = profiles.paths(O4)
    fs.mkdirSync(P4.claudeDir, { recursive: true })
    const END_X = Date.now() + 20 * 86400e3
    const END_Y = Date.now() + 25 * 86400e3
    const live = (rt, end) => credstore.write(null, { claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: end } }, O4)
    const idOf = (who) => ({ accountUuid: 'uuid-' + who, emailAddress: who + '@example.com', organizationName: 'Org ' + who, organizationUuid: 'org-' + who })
    const line = (who, extra) => {
      let cfg = {}
      try { cfg = JSON.parse(fs.readFileSync(P4.claudeJson, 'utf8')) } catch { cfg = { projects: { 'c:/w': { history: ['h'] } }, numStartups: 7, userID: 'uid-kept' } }
      cfg.oauthAccount = Object.assign(idOf(who), extra || {})
      fs.writeFileSync(P4.claudeJson, JSON.stringify(cfg, null, 2))
    }
    const lineWho = () => JSON.parse(fs.readFileSync(P4.claudeJson, 'utf8')).oauthAccount.accountUuid
    const settled = () => { const f = credstore.filePath(null, O4); const t = (Date.now() - 60e3) / 1000; if (fs.existsSync(f)) fs.utimesSync(f, t, t) }
    live('RT-Y', END_Y); line('y'); profiles.capture(R4, 'y', O4)
    live('RT-X', END_X); line('x'); profiles.capture(R4, 'x', O4)
    check('both saved; x is live', profiles.activeProfile(R4, O4) === 'x')

    line('y', { profileFetchedAt: Date.now() })
    check('the line names y now', profiles.activeByLine(R4, O4) === 'y')
    check('the active account is still x, the live login\'s owner', profiles.activeProfile(R4, O4) === 'x', String(profiles.activeProfile(R4, O4)))
    settled()
    const before = JSON.parse(fs.readFileSync(P4.claudeJson, 'utf8'))
    const r = profiles.putBackIdentity(R4, O4)
    const after = JSON.parse(fs.readFileSync(P4.claudeJson, 'utf8'))
    check('the line is put back to x', r && r.name === 'x' && r.from.accountUuid === 'uuid-y' && lineWho() === 'uuid-x', JSON.stringify(r))
    check('only the identity keys changed: everything else is as it was',
      JSON.stringify(Object.assign({}, after, { oauthAccount: null })) === JSON.stringify(Object.assign({}, before, { oauthAccount: null })))
    check('and nothing to do the second time', profiles.putBackIdentity(R4, O4) === null)

    live('RT-X2', END_X + 40); settled()
    line('y')
    check('a renewal of the live login keeps the same active account', profiles.activeProfile(R4, O4) === 'x', String(profiles.activeProfile(R4, O4)))
    check('and the line is put back after it too', (profiles.putBackIdentity(R4, O4) || {}).name === 'x' && lineWho() === 'uuid-x')

    line('y')
    live('RT-X2', END_X + 40)
    check('a login written a moment ago: the line is left for now', profiles.putBackIdentity(R4, O4) === null && lineWho() === 'uuid-y')
    settled(); profiles.putBackIdentity(R4, O4)

    live('RT-NEW', Date.now() + 30 * 86400e3); settled()
    line('z')
    check('a sign-in to an unknown account: no active account, as before', profiles.activeProfile(R4, O4) === null)
    check('and its line is never put back', profiles.putBackIdentity(R4, O4) === null && lineWho() === 'uuid-z')
    line('y')
    check('a new login whose line names a saved account: that account, as before (a /login not kept yet)', profiles.activeProfile(R4, O4) === 'y')
    check('and that line is never put back either', profiles.putBackIdentity(R4, O4) === null && lineWho() === 'uuid-y')

    live('RT-X3', END_X + 50); settled()
    profiles.writeMeta(R4, 'y', Object.assign(profiles.readMeta(R4, 'y'), { loginExpiresAt: END_X + 90 }))
    line('y')
    check('ends near two accounts: the one the line names, when it is one of them', profiles.activeProfile(R4, O4) === 'y')
    line('x')
    check('or the other', profiles.activeProfile(R4, O4) === 'x')
    profiles.writeMeta(R4, 'y', Object.assign(profiles.readMeta(R4, 'y'), { loginExpiresAt: END_Y }))

    const realRead = credstore.read
    credstore.read = (dir, o) => { if (dir === null) throw new Error('locked'); return realRead(dir, o) }
    line('y')
    let unreadable
    try { unreadable = profiles.activeProfile(R4, O4) } finally { credstore.read = realRead }
    check('the live login unreadable: the line decides, as before', unreadable === 'y')
  }

  console.log('-- the account list, kept by the profiles folder\'s stamp --')
  {
    const R5 = path.join(TMP, 'kept-list')
    const dir = profiles.profilesDir(R5)
    fs.mkdirSync(dir, { recursive: true })
    const side = (n, extra) => fs.writeFileSync(path.join(dir, n + '.meta.json'), JSON.stringify({ email: n + '@example.com', accountUuid: 'u-' + n, ...(extra || {}) }))
    for (const n of ['a1', 'a2', 'a3']) { fs.writeFileSync(path.join(dir, n + '.enc'), 'not a real record'); side(n) }
    const settle = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
    const counts = { read: 0, stat: 0 }
    const oRead = fs.readFileSync, oStat = fs.statSync
    fs.readFileSync = function () { counts.read++; return oRead.apply(this, arguments) }
    fs.statSync = function () { counts.stat++; return oStat.apply(this, arguments) }
    const look = () => { counts.read = 0; counts.stat = 0; const l = profiles.list(R5); return { l, read: counts.read, stat: counts.stat, names: l.map((m) => m.name).join(',') } }
    try {
      settle(); look()
      let r = look()
      check('nothing changed: the list opens no sidecar and looks at one stamp, the folder\'s', r.l.length === 3 && r.read === 0 && r.stat === 1, JSON.stringify({ read: r.read, stat: r.stat }))
      const again = look()
      again.l[0].email = 'changed@example.com'
      check('each call gives new objects (a caller may change them)', again.l[0] !== r.l[0] && look().l[0].email === 'a1@example.com')
      profiles.writeMeta(R5, 'a2', { ...profiles.readMeta(R5, 'a2'), needsLogin: true })
      check('a write through the Switcher shows at once', look().l.find((m) => m.name === 'a2').needsLogin === true)
      settle(); look()
      fs.writeFileSync(path.join(dir, 'a3.meta.json.tmp-1'), JSON.stringify({ email: 'a3@example.com', accountUuid: 'u-a3', org: 'Other window' }))
      fs.renameSync(path.join(dir, 'a3.meta.json.tmp-1'), path.join(dir, 'a3.meta.json'))
      check('another window\'s write (a file renamed over the sidecar) shows at the next look', look().l.find((m) => m.name === 'a3').org === 'Other window')
      settle(); look()
      fs.writeFileSync(path.join(dir, 'a4.enc'), 'not a real record'); side('a4')
      fs.rmSync(path.join(dir, 'a1.enc')); fs.rmSync(path.join(dir, 'a1.meta.json'))
      check('an account saved or removed by another window shows at the next look', look().names === 'a2,a3,a4', look().names)
      settle(); look()
      side('a3', { org: 'Edited in place' })
      check('a sidecar edited in place shows in readMeta at once', profiles.readMeta(R5, 'a3').org === 'Edited in place')
      side('a4', { org: 'Also in place' }); settle()
      profiles.writeMeta(R5, 'a2', { ...profiles.readMeta(R5, 'a2'), needsLogin: false })
      check('and in the list once anything in the folder changes', look().l.find((m) => m.name === 'a4').org === 'Also in place')
      settle(); look()
      side('a3', { org: 'In place again' }); settle()
      await new Promise((res) => setImmediate(res))
      r = look()
      check('a sidecar edited in place shows in the list at the next turn of the event loop (one stamp per sidecar, one read)',
        r.l.find((m) => m.name === 'a3').org === 'In place again' && r.read === 1 && r.stat === 4, JSON.stringify({ read: r.read, stat: r.stat }))
      r = look()
      check('and the lists after it in that turn look at the folder\'s stamp only', r.read === 0 && r.stat === 1, JSON.stringify({ read: r.read, stat: r.stat }))
      profiles.remove(R5, 'a4')
      check('an account removed through the Switcher is gone at once', look().names === 'a2,a3')
      check('a folder that is gone lists nothing', (fs.rmSync(dir, { recursive: true, force: true }), profiles.list(R5).length === 0))
    } finally { fs.readFileSync = oRead; fs.statSync = oStat }
  }

  console.log('-- who ~/.claude.json names, kept without the rest of the file --')
  {
    const H6 = path.join(TMP, 'home6')
    const O6 = { home: H6 }
    const cj = profiles.paths(O6).claudeJson
    fs.mkdirSync(H6, { recursive: true })
    check('no file: null', profiles.identityLine(O6) === null && profiles.currentIdentity(O6) === null)
    fs.writeFileSync(cj, JSON.stringify({ oauthAccount: { emailAddress: 'k@example.com', accountUuid: 'u-k' }, userID: 'uid-k', primaryApiKey: 'sk-made-up', projects: { x: {} } }))
    const line = profiles.identityLine(O6)
    check('only the identity keys come back, never the rest (an API key there stays out)', JSON.stringify(Object.keys(line)) === '["oauthAccount","userID"]' && !JSON.stringify(line).includes('sk-made-up'))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
    profiles.identityLine(O6)
    fs.writeFileSync(cj + '.tmp', JSON.stringify({ oauthAccount: { emailAddress: 'm@example.com', accountUuid: 'u-m' } })); fs.renameSync(cj + '.tmp', cj)
    check('Claude Code writing another account there shows at the next look', profiles.currentIdentity(O6).email === 'm@example.com')
    fs.writeFileSync(cj, '{"oauthAccount": {')
    check('a half-written file: null (as before)', profiles.identityLine(O6) === null && profiles.currentIdentity(O6) === null)
  }

  console.log('\n-- a record replaced by another writer right after this one wrote it keeps no wrong facts (review finding 3) --')
  {
    const secrets = require('../lib/secrets.js')
    const fsx = require('../lib/fsx.js')
    const R5 = path.join(TMP, 'race')
    const dir = path.join(R5, 'profiles')
    fs.mkdirSync(dir, { recursive: true })
    const blob = path.join(dir, 'alice.enc')
    const login = (t) => ({ claudeAiOauth: { accessToken: 'made-up-at-' + t, refreshToken: 'made-up-rt-' + t, expiresAt: Date.now() + 8 * 3600e3 } })
    const ident = { oauthAccount: { accountUuid: 'u-alice', emailAddress: 'alice@example.invalid' } }
    const seal = (p) => secrets.protect(Buffer.from(JSON.stringify(p), 'utf8'))
    fsx.writeFileAtomic(blob, seal({ credentials: login('OLD'), identity: ident }), { mode: 0o600 })
    fs.writeFileSync(path.join(dir, 'alice.meta.json'), JSON.stringify({ accountUuid: 'u-alice', email: 'alice@example.invalid' }))
    const realStat = fs.statSync
    const realRename = fs.renameSync
    let armed = false
    let raced = false
    fs.statSync = function (p, o) {
      if (armed && o && o.bigint && path.resolve(String(p)) === path.resolve(blob)) {
        armed = false
        raced = true
        fsx.writeFileAtomic(blob, seal({ credentials: login('THEIRS'), identity: ident }), { mode: 0o600 })
      }
      return realStat.apply(this, arguments)
    }
    fs.renameSync = function (a, b) { const r = realRename.apply(this, arguments); if (!raced && path.resolve(String(b)) === path.resolve(blob)) armed = true; return r }
    try { profiles.restoreMainLogin(R5, 'alice', login('OURS')) } finally { fs.statSync = realStat; fs.renameSync = realRename }
    check('the other writer did come in between (the race happened)', raced)
    const kept = profiles.recordFacts(R5, 'alice')
    check('no facts are kept under the other file\'s stamp (ours would be wrong)', !kept || kept.rtTag === profiles.tokenTag('made-up-rt-THEIRS'), JSON.stringify(kept && kept.rtTag))
    check('which saved account holds the live login is answered from the file (theirs: alice)', profiles.loginOwner(R5, login('THEIRS'), 'alice') === 'alice')
    check('and ours, no longer on disk, is no one\'s', profiles.loginOwner(R5, login('OURS'), 'alice') === null)
    profiles.restoreMainLogin(R5, 'alice', login('NEXT'))
    const after = profiles.recordFacts(R5, 'alice')
    check('a write with no one in between keeps its facts', after && after.rtTag === profiles.tokenTag('made-up-rt-NEXT'), JSON.stringify(after && after.rtTag))
  }

  console.log('\n-- a profiles folder with whole-second times (FAT, exFAT) is listed afresh every time (review PR2 finding 2) --')
  {
    const R7 = path.join(TMP, 'coarse')
    const dir = profiles.profilesDir(R7)
    fs.mkdirSync(dir, { recursive: true })
    for (const n of ['c1', 'c2']) {
      fs.writeFileSync(path.join(dir, n + '.enc'), 'not a real record')
      fs.writeFileSync(path.join(dir, n + '.meta.json'), JSON.stringify({ email: n + '@example.com', accountUuid: 'u-' + n }))
    }
    const oDir = fs.readdirSync
    let dirs = 0
    fs.readdirSync = function () { dirs++; return oDir.apply(this, arguments) }
    const twice = () => { dirs = 0; profiles.list(R7); profiles.list(R7); return dirs }
    try {
      const whole = Math.floor(Date.now() / 1000) - 60
      fs.utimesSync(dir, whole, whole)
      check('whole-second folder times: the names are read on every list', twice() === 2, String(dirs))
      const fine = Date.now() / 1000 - 60.123
      fs.utimesSync(dir, fine, fine)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
      check('control: fine folder times: the names are kept by the folder\'s stamp', twice() === 1, String(dirs))
    } finally { fs.readdirSync = oDir }
  }

  console.log('\n===== ' + pass + ' passed, ' + fail + ' failed =====')
  fs.rmSync(TMP, { recursive: true, force: true })
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
