// Prints a fresh VAPID key pair for Web Push. Put the values into the server environment
// (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT) — never commit them.
// Usage: node scripts/gen-vapid.mjs
import webpush from 'web-push'

const { publicKey, privateKey } = webpush.generateVAPIDKeys()
process.stdout.write(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}\nVAPID_SUBJECT=mailto:you@example.com\n`)
