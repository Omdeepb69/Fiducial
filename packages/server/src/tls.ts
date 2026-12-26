import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const der = (tag: number, ...c: (Buffer | number[])[]) => { const b = Buffer.concat(c.map(x => Buffer.from(x))), n = b.length, l = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]; return Buffer.concat([Buffer.from([tag, ...l]), b]) }
const seq = (...c: (Buffer | number[])[]) => der(0x30, ...c), oid = (hex: string) => der(6, Buffer.from(hex, 'hex')), time = (d: Date) => der(0x18, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'))

/** A self-signed P-256 certificate for the companion link. Phones trust it through the pairing code, not through a certificate authority. */
export function certificate(dir: string): { key: string; cert: string; fingerprint: string } {
  const kf = join(dir, 'companion.key'), cf = join(dir, 'companion.crt')
  if (!existsSync(kf) || !existsSync(cf)) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), alg = seq(oid('2a8648ce3d040302')), name = seq(der(0x31, seq(oid('550403'), der(0x0C, Buffer.from('Fiducial companion'))))), now = new Date(), serial = randomBytes(12); serial[0] = serial[0] & 0x7F | 1
    const tbs = seq(der(0xA0, der(2, [2])), der(2, serial), alg, name, seq(time(new Date(now.getTime() - 864e5)), time(new Date(now.getTime() + 3650 * 864e5))), name, publicKey.export({ type: 'spki', format: 'der' })), sig = sign('sha256', tbs, privateKey), cert = seq(tbs, alg, der(3, [0], sig))
    writeFileSync(kf, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 }); writeFileSync(cf, `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`)
  }
  const cert = readFileSync(cf, 'utf8'); return { key: readFileSync(kf, 'utf8'), cert, fingerprint: createHash('sha256').update(new X509Certificate(cert).raw).digest('hex') }
}
