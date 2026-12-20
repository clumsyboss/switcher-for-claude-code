const fs = require('fs')
const path = require('path')

const artifacts = require('./artifacts')
const fsx = require('./fsx')
const profiles = require('./profiles')
const remote = require('./remote')
const store = require('./store')
const windows = require('./windows')

const pathsOf = (opts) => (opts && opts.home ? { home: opts.home } : undefined)
const writeOpts = (root, paths) => Object.assign({}, paths, { copyDir: path.join(root, 'backups') })

const heldSettings = (r, paths) => fsx.inPlaceLine('~/.claude/settings.json', r.copy, paths && paths.home)

function applyPreferences(root, name, opts) {
  const o = opts || {}
  const log = o.log || (() => {})
  const paths = pathsOf(o)
  const out = { remote: null, artifacts: null }
  if (!name) return out
  if (store.remoteManaged(root)) {
    const off = store.getRemote(root, name) === 'off'
    try {
      out.remote = remote.setDisabled(off, writeOpts(root, paths))
      if (out.remote.inPlace) log(heldSettings(out.remote, paths))
      if (out.remote.changed) log('remote control ' + (off ? 'disabled' : 'enabled') + ' for "' + name + '"')
    } catch (e) { log('remote control: ' + fsx.tildeIn(e && e.message, o.home)) }
  }
  if (store.artifactsManaged(root)) {
    const off = store.getArtifacts(root, name) === 'off'
    try {
      out.artifacts = artifacts.setOff(off, writeOpts(root, paths), root)
      if (out.artifacts.inPlace) log(heldSettings(out.artifacts, paths))
      if (out.artifacts.changed) log('artifacts ' + (off ? 'turned off' : 'back on') + ' for "' + name + '"')
    } catch (e) { log('artifacts: ' + fsx.tildeIn(e && e.message, o.home)) }
  }
  return out
}

function setFor(root, name, on, opts, what, save, set) {
  const o = opts || {}
  const log = o.log || (() => {})
  const paths = pathsOf(o)
  save(root, name, on ? 'on' : 'off')
  let applied = false
  let warning = null
  if (profiles.activeProfile(root, paths) === name) {
    try {
      const r = set(on, writeOpts(root, paths))
      applied = r.changed
      if (r.inPlace) log(heldSettings(r, paths))
    } catch (e) {
      log(what + ': ' + fsx.tildeIn(e && e.message, o.home))
      warning = (e && fsx.tildeIn(e.message, o.home)) || 'it could not be changed'
    }
  }
  try {
    if (fs.existsSync(windows.windowDir(root, name)) && windows.syncSettings(root, name, paths)) applied = true
  } catch (e) { log('window settings sync: ' + (e && e.message)) }
  return { applied, warning }
}

function setRemoteFor(root, name, on, opts) {
  return setFor(root, name, on, opts, 'remote control', store.setRemote, (v, paths) => remote.setDisabled(!v, paths))
}

function setArtifactsFor(root, name, on, opts) {
  return setFor(root, name, on, opts, 'artifacts', store.setArtifacts, (v, paths) => artifacts.setOff(!v, paths, root))
}

module.exports = { applyPreferences, setRemoteFor, setArtifactsFor }
