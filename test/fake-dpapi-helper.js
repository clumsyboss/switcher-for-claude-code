const args = Object.fromEntries(process.argv.slice(2).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]))
if (args.pidfile) require('fs').appendFileSync(args.pidfile, process.pid + '\n')
const startMs = Number(args.start) || 0
const callMs = Number(args.call) || 0
const mode = args.mode || 'normal'
const MARK = Buffer.from('FKD1')
const flip = (b) => Buffer.from(b.map((x) => x ^ 0x33))
const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

if (mode === 'die') process.exit(3)
sleep(startMs)
let served = 0
let buf = ''
process.stdin.setEncoding('ascii')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let at
  while ((at = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, at).replace(/\r$/, '')
    buf = buf.slice(at + 1)
    const [id, op, b64] = line.split(' ')
    if (mode === 'silent') continue
    if (mode.startsWith('die-after-') && id !== '0' && served >= Number(mode.slice(10))) process.exit(4)
    if (id !== '0') served++
    sleep(callMs)
    const bytes = Buffer.from(b64 || '', 'base64')
    if (op === 'P') process.stdout.write(id + ' ok ' + Buffer.concat([MARK, flip(bytes)]).toString('base64') + '\r\n')
    else if (op === 'U' && bytes.subarray(0, 4).equals(MARK)) process.stdout.write(id + ' ok ' + flip(bytes.subarray(4)).toString('base64') + '\r\n')
    else process.stdout.write(id + ' err CryptographicException\r\n')
  }
})
process.stdin.on('end', () => process.exit(0))
