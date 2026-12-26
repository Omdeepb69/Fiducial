import { start } from './server.ts'
const arg = (k: string) => { const i = process.argv.indexOf('--' + k); return i < 0 ? undefined : process.argv[i + 1] }
const hosted = process.argv.includes('--hosted'), s = await start({ port: Number(arg('port') ?? process.env.PORT ?? 4600), host: arg('host') ?? (hosted ? '0.0.0.0' : '127.0.0.1'), dataDir: arg('data'), hosted })
console.log(`Fiducial is running at ${s.url}`)
const stop = () => void s.close().then(() => process.exit(0)); process.on('SIGINT', stop); process.on('SIGTERM', stop)
