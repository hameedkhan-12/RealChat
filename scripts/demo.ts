/**
 * `npm run demo`: fills a LOCAL database with a sample real-estate website so
 * every dashboard page has something to show. Sign in once at
 * http://localhost:3000 first, then run it; the sample website is added to
 * your account next to anything you already have.
 *
 *   npm run demo                       # the only (or newest) signed-up user
 *   npm run demo -- --email you@x.com  # a specific user
 *   npm run demo -- --reset            # delete the sample website and build it again
 *   npm run demo -- --force            # allow a non-local database (never production)
 */
import { client } from '@/lib/prisma'
import { demoRefusal, DEMO_DOMAIN_NAME } from '@/lib/demo-seed'
import { seedDemo } from '@/server/demo-seed'

const USAGE = `npm run demo [-- options]
  --email <address>  add the sample website to this user (default: the newest user)
  --reset            delete the sample website and build it again
  --force            allow a database that is not on this machine (never production)`

function args(argv: string[]) {
  const out = { email: null as string | null, reset: false, force: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--reset') out.reset = true
    else if (a === '--force') out.force = true
    else if (a === '--help' || a === '-h') out.help = true
    else if (a === '--email') out.email = argv[++i] ?? null
    else if (a.startsWith('--email=')) out.email = a.slice('--email='.length)
    else throw new Error(`Unknown option ${a}. Try --help.`)
  }
  return out
}

async function pickOwner(email: string | null) {
  if (email) {
    const user = await client.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true, fullname: true, email: true } })
    if (!user) throw new Error(`No user with the email ${email}. Sign in once at the app, then run this again.`)
    return { user, others: 0 }
  }
  const users = await client.user.findMany({ orderBy: { createdAt: 'desc' }, take: 2, select: { id: true, fullname: true, email: true } })
  if (!users.length) throw new Error('No users yet. Start the app (npm run dev), sign up at http://localhost:3000, then run npm run demo again.')
  return { user: users[0], others: users.length - 1 }
}

async function main() {
  const opts = args(process.argv.slice(2))
  if (opts.help) {
    console.log(USAGE)
    return
  }
  const refusal = demoRefusal({ databaseUrl: process.env.DATABASE_URL, nodeEnv: process.env.NODE_ENV, force: opts.force })
  if (refusal) throw new Error(refusal)

  const { user, others } = await pickOwner(opts.email)
  if (others) console.log(`More than one user found. Using the newest, ${user.fullname}${user.email ? ` <${user.email}>` : ''}. Pass --email to choose.`)

  const result = await seedDemo(user, { reset: opts.reset })
  if (!result.created) {
    console.log(`${user.fullname} already has the sample website ${DEMO_DOMAIN_NAME}. Nothing changed. Run with --reset to build it again.`)
    return
  }
  const c = result.counts
  console.log(`Added ${DEMO_DOMAIN_NAME} for ${user.fullname}:`)
  console.log(`  ${c.projects} projects, ${c.units} units, ${c.answers} answers, a 6-question chat flow`)
  console.log(`  ${c.conversations} conversations, ${c.leads} leads, ${c.followUps} follow-ups, ${c.visits} site visits, ${c.paymentPlans} payment plan`)
  console.log(`Open http://localhost:3000/dashboard and pick "${DEMO_DOMAIN_NAME}" in the website switcher.`)
}

main()
  .then(() => client.$disconnect())
  .catch(async (error) => {
    console.error(`npm run demo: ${error instanceof Error ? error.message : String(error)}`)
    await client.$disconnect()
    process.exit(1)
  })
