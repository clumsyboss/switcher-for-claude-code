require('./fake-security')
const fs = require('fs')
const os = require('os')
const path = require('path')

const claude = require('../lib/claude.js')

const TMP = path.join(os.tmpdir(), 'cs-claude-' + Date.now())
const HOME = path.join(TMP, 'home')

let pass = 0, fail = 0
function check(label, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label) }
  else { fail++; console.log('  FAIL  ' + label + (extra ? '  <- ' + extra : '')) }
}

function extension(base, name, exe) {
  const dir = path.join(HOME, base, 'extensions', name)
  fs.mkdirSync(path.join(dir, 'resources', 'native-binary'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'resources', 'native-binary', exe), '')
  return dir
}

const rel = (p) => path.relative(HOME, p).split(path.sep).join('/')

function main() {
  console.log('-- the copy inside the Claude Code extension --')
  check('nothing installed, nothing found', claude.bundled(HOME, [], 'win32', 'x64').length === 0)

  extension('.vscode', 'anthropic.claude-code-2.1.300-win32-x64', 'claude.exe')
  extension('.vscode', 'anthropic.claude-code-2.1.322-win32-x64', 'claude.exe')
  extension('.vscode', 'anthropic.claude-code-2.1.400-darwin-arm64', 'claude')
  extension('.vscode', 'anthropic.chatgpt-9.9.9', 'claude.exe')
  extension('.vscode-insiders', 'anthropic.claude-code-2.1.310-win32-x64', 'claude.exe')
  let got = claude.bundled(HOME, [], 'win32', 'x64').map(rel)
  check('on Windows: every installed version, newest first, from VS Code and Insiders', got.join() === [
    '.vscode/extensions/anthropic.claude-code-2.1.322-win32-x64/resources/native-binary/claude.exe',
    '.vscode-insiders/extensions/anthropic.claude-code-2.1.310-win32-x64/resources/native-binary/claude.exe',
    '.vscode/extensions/anthropic.claude-code-2.1.300-win32-x64/resources/native-binary/claude.exe',
  ].join(), got.join(' '))
  const HOME3 = path.join(TMP, 'home3')
  for (const v of ['2.1.99', '2.1.100']) fs.mkdirSync(path.join(HOME3, '.vscode', 'extensions', 'anthropic.claude-code-' + v + '-win32-x64'), { recursive: true })
  check('versions compare as numbers, not text (2.1.100 before 2.1.99)', claude.bundled(HOME3, [], 'win32', 'x64')[0].includes('2.1.100'))
  check('another platform\'s build and other extensions are left out',
    !got.some((g) => g.includes('darwin') || g.includes('chatgpt')))

  got = claude.bundled(HOME, [], 'darwin', 'arm64').map(rel)
  check('on macOS: the macOS build, named claude', got.length === 1 &&
    got[0] === '.vscode/extensions/anthropic.claude-code-2.1.400-darwin-arm64/resources/native-binary/claude')
  check("on an Intel Mac: never Apple silicon's build, nor Windows'", claude.bundled(HOME, [], 'darwin', 'x64').length === 0)
  check('on Windows on Arm: not the Intel build', claude.bundled(HOME, [], 'win32', 'arm64').length === 0)

  const elsewhere = path.join(TMP, 'portable', 'anthropic.claude-code-2.1.330-win32-x64')
  got = claude.bundled(HOME, [elsewhere], 'win32', 'x64')
  check('the folder VS Code reports comes first, wherever it is',
    got[0] === path.join(elsewhere, 'resources', 'native-binary', 'claude.exe') && got.length === 4)

  extension('.vscode', 'anthropic.claude-code-3.0.0', process.platform === 'win32' ? 'claude.exe' : 'claude')
  check('a build for every platform counts too', rel(claude.bundled(HOME, [])[0]) ===
    '.vscode/extensions/anthropic.claude-code-3.0.0/resources/native-binary/' + (process.platform === 'win32' ? 'claude.exe' : 'claude'))

  const HOME4 = path.join(TMP, 'home4')
  const ext4 = (base, name) => fs.mkdirSync(path.join(HOME4, base, 'extensions', name), { recursive: true })
  ext4('.cursor', 'anthropic.claude-code-2.1.340-darwin-x64')
  ext4('.windsurf', 'anthropic.claude-code-2.1.341-darwin-arm64')
  ext4('.vscode-oss', 'anthropic.claude-code-2.1.339-darwin-x64')
  ext4('.cursor', 'anthropic.claude-code-2.1.342-win32-x64')
  got = claude.bundled(HOME4, [], 'darwin', 'x64').map((p) => path.relative(HOME4, p).split(path.sep).join('/'))
  check('found in Cursor, Windsurf and VSCodium too, only the builds for this system and chip, newest first', got.join() === [
    '.cursor/extensions/anthropic.claude-code-2.1.340-darwin-x64/resources/native-binary/claude',
    '.vscode-oss/extensions/anthropic.claude-code-2.1.339-darwin-x64/resources/native-binary/claude',
  ].join(), got.join(' '))
  got = claude.bundled(HOME4, [], 'darwin', 'arm64').map((p) => path.relative(HOME4, p).split(path.sep).join('/'))
  check('on Apple silicon: its own build', got.join() === '.windsurf/extensions/anthropic.claude-code-2.1.341-darwin-arm64/resources/native-binary/claude', got.join(' '))
  ext4('.vscode', 'anthropic.claude-code-2.1.350-alpine-x64')
  ext4('.vscode', 'anthropic.claude-code-2.1.350-linux-x64')
  ext4('.vscode', 'anthropic.claude-code-2.1.350-linux-arm64')
  ext4('.vscode', 'anthropic.claude-code-2.1.350-linux-armhf')
  got = claude.bundled(HOME4, [], 'linux', 'x64').map((p) => path.relative(HOME4, p).split(path.sep).join('/'))
  check("on Linux: its own chip's build, the usual one before Alpine's", got.join() === [
    '.vscode/extensions/anthropic.claude-code-2.1.350-linux-x64/resources/native-binary/claude',
    '.vscode/extensions/anthropic.claude-code-2.1.350-alpine-x64/resources/native-binary/claude',
  ].join(), got.join(' '))
  check('a 32-bit Arm Linux finds the armhf build', claude.bundled(HOME4, [], 'linux', 'arm').map((p) => path.basename(path.dirname(path.dirname(path.dirname(p))))).join() ===
    'anthropic.claude-code-2.1.350-linux-armhf')

  console.log('\n-- resolveBin, with no other claude anywhere --')
  const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, PATH: process.env.PATH, SHELL: process.env.SHELL }
  const HOME2 = path.join(TMP, 'home2')
  process.env.USERPROFILE = HOME2
  process.env.HOME = HOME2
  process.env.PATH = ''
  process.env.SHELL = path.join(TMP, 'no-shell')
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const own = (v) => path.join(HOME2, '.vscode', 'extensions', 'anthropic.claude-code-' + v + '-' + process.platform + '-' + (process.arch === 'arm' ? 'armhf' : process.arch))
  const binOf = (dir) => path.join(dir, 'resources', 'native-binary', exe)
  for (const v of ['2.1.300', '2.1.322']) { fs.mkdirSync(path.dirname(binOf(own(v))), { recursive: true }); fs.writeFileSync(binOf(own(v)), '') }
  const systemWide = claude.candidates(HOME2).find((c) => fs.existsSync(c))
  if (systemWide) console.log('  (skipped: this machine has claude installed at ' + systemWide + ', which is found first)')
  else try {
    const hinted = path.join(TMP, 'portable', 'anthropic.claude-code-2.1.330')
    claude.addBundledHint(undefined)
    claude.addBundledHint('')
    claude.addBundledHint(hinted)
    check('found: the newest installed copy, the hinted one being missing', claude.resolveBin() === binOf(own('2.1.322')), claude.resolveBin())
    fs.rmSync(own('2.1.322'), { recursive: true, force: true })
    check('after an update deletes that folder, it looks again instead of keeping a path that has gone',
      claude.resolveBin() === binOf(own('2.1.300')), claude.resolveBin())
    fs.mkdirSync(path.dirname(binOf(hinted)), { recursive: true })
    fs.writeFileSync(binOf(hinted), '')
    fs.rmSync(own('2.1.300'), { recursive: true, force: true })
    check('the folder VS Code reports is used first', claude.resolveBin() === binOf(hinted), claude.resolveBin())
    fs.rmSync(hinted, { recursive: true, force: true })
    check('and with nothing left, nothing is found', claude.resolveBin() === null)
  } finally {
    for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  }

  fs.rmSync(TMP, { recursive: true, force: true })
  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  if (fail) process.exit(1)
}

main()
