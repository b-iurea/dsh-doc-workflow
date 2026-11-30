/** Headless E2E for the docflow tool — imports the real module with a stub ctx. */
import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert'
import { apply, leaseApi, notesApi } from '../index.js'

const ROOT = process.cwd()
const WS = path.join(ROOT, 'ws')
const WS2 = path.join(ROOT, 'ws-migrate')
const WS3 = path.join(ROOT, 'ws-migrate2')
const WS4 = path.join(ROOT, 'ws-answer')
const WS5 = path.join(ROOT, 'ws-tasks')
const WS6 = path.join(ROOT, 'ws-tasks2')
const WS7 = path.join(ROOT, 'ws-migrate3')

// --- lossless-JSON guard (mirrors the harness validation) ---
function scanLossless(v, where) {
  if (v === undefined) throw new Error(`lossless: undefined value at ${where}`)
  if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(`lossless: non-finite number at ${where}`)
  if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') throw new Error(`lossless: ${typeof v} at ${where}`)
  if (Array.isArray(v)) v.forEach((x, i) => scanLossless(x, `${where}[${i}]`))
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) throw new Error(`lossless: undefined key "${k}" at ${where}`)
      scanLossless(x, `${where}.${k}`)
    }
  }
}

// --- stub ctx factory ---
function stubTool(defaultDirectory) {
  let tool
  const disposers = []
  apply({
    effect: (fn) => { const c = fn(); disposers.push(typeof c === 'function' ? c : () => {}); return c },
    tools: { register: (t) => { tool = t; return () => {} } },
    systemPrompt: { section: () => () => {} },
    sessions: { get: () => undefined },
    workingDirectory: { defaultDirectory },
  })
  return { tool, disposers }
}

/** v1.4.0 (issue #17): stub ctx that captures webServer routes (loopback fence tests). */
function stubToolWithWeb(defaultDirectory) {
  let tool
  const routes = []
  const disposers = []
  apply({
    effect: (fn) => { const c = fn(); disposers.push(typeof c === 'function' ? c : () => {}); return c },
    tools: { register: (t) => { tool = t; return () => {} } },
    systemPrompt: { section: () => () => {} },
    sessions: { get: () => undefined },
    workingDirectory: { defaultDirectory },
    inject: (services, cb) => {
      if (services.includes('webServer'))
        cb({ effect: (fn) => { const c = fn(); if (typeof c === 'function') disposers.push(c); return c }, webServer: { register: (rt) => { routes.push(rt); return () => {} } } })
    },
  })
  return { tool, routes, disposers }
}

/** Fake node-http req for route handlers (loopback fence + JSON body). */
function fakeReq(body, opts = {}) {
  const address = opts.address || '127.0.0.1'
  const host = opts.host || '127.0.0.1:3080'
  const headers = { host }
  if (opts.origin !== undefined) headers.origin = opts.origin
  if (opts.secFetchSite !== undefined) headers['sec-fetch-site'] = opts.secFetchSite
  const payload = Buffer.from(JSON.stringify(body))
  return {
    socket: { remoteAddress: address },
    headers,
    [Symbol.asyncIterator]: () => {
      let done = false
      return { next: async () => (done ? { done: true, value: undefined } : ((done = true), { done: false, value: payload })) }
    },
  }
}

function fakeRes() {
  return {
    status: 0,
    body: '',
    writeHead(status, headers) {
      this.status = status
      this.headers = headers
    },
    end(body) {
      this.body = body
    },
  }
}

const { tool, disposers } = stubTool(WS)
const results = []
let n = 0
function record(id, cond, note) {
  results.push(`${cond ? 'PASS' : 'FAIL'} #${id} — ${note}`)
  if (!cond) { console.log(results.join('\n')); process.exit(1) }
}
async function call(args) {
  const out = await tool.execute(args, {})
  scanLossless(out, 'result')
  return out
}
async function callOn(t, args) {
  const out = await t.execute(args, {})
  scanLossless(out, 'result')
  return out
}

// synthetic, fully-verified v3 state parked at stage "tasks" (v3.1 fixtures)
function v3State(overrides) {
  return {
    kind: 'docflow', version: 3, dir: '.doc-workflow', objective: 'o', doc_roots: ['docs'], stage: 'tasks',
    gates: {
      understanding: { status: 'answered', asked: true, answered: true },
      gaps: { status: 'answered', asked: true, answered: true },
      interview: { status: 'answered', asked: true, answered: true },
    },
    interview: { answerOnly: false, delivery: ['code'], roles: ['Migrator'], answeredAt: 'x' },
    presets: { status: 'emitted', emittedAt: 'x', cards: [{ role: 'Migrator', why: 'w', source_entries: ['U1'], prompt_body: 'p', file: 'agents/migrator.md' }] },
    verification: { status: 'passed', lastRun: 'x', failed: [], unanchored: [], unattested: [], suspect: [], externals: [] },
    consistency: { status: 'passed', verdicts: {}, updatedAt: 'x' },
    entries: { U1: { useful: true, title: 't', content: 'c', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'The billing team confirmed that Billing API v2 goes live on 2026-03-01.', addedAt: 'x' } },
    pendingDocs: [], plan: { writtenAt: 'x', notes: 'NOTES.md', plan: 'PLAN.md' },
    notes: [], supersedions: [], exclude: [],
    createdAt: 'x', updatedAt: 'x',
    ...overrides,
  }
}

// fresh workspace
await fs.rm(WS, { recursive: true, force: true })
await fs.rm(WS2, { recursive: true, force: true })
await fs.rm(WS3, { recursive: true, force: true })
await fs.rm(WS4, { recursive: true, force: true })
await fs.rm(WS5, { recursive: true, force: true })
await fs.rm(WS6, { recursive: true, force: true })
await fs.rm(WS7, { recursive: true, force: true })
await fs.cp(path.join(ROOT, 'docs'), path.join(WS, 'docs'), { recursive: true })
assert(tool && tool.name === 'docflow', 'tool registered')

// 1. status before start
let r = await call({ action: 'status' })
record(1, r.ok && r.stage === 'no-workflow', 'status no-workflow')

// 2. start
r = await call({ action: 'start', objective: 'Decide whether the billing API v2 migration is feasible and schedule the cutover', doc_roots: ['docs'] })
record(2, r.ok && r.stage === 'reading', 'start -> reading')

// 3. add_entries pre-gate rejected
r = await call({ action: 'add_entries', entries: [{ useful: true, title: 'x', content: 'y', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'z' }] })
record(3, r.ok === false && /understanding gate/.test(r.error), 'pre-gate rejection: ' + r.error)

// 4. gates
r = await call({ action: 'gate_ask', phase: 'understanding', questions: [{ question: 'Q1 scope?', why: 'w' }, { question: 'Q2 date?', why: 'w2' }] })
assert(r.ok)
r = await call({ action: 'gate_answer', phase: 'understanding', answers: [{ question: 'Q1 scope?', answer: 'technical only' }, { question: 'Q2 date?', answer: 'no date fixed yet' }] })
record(4, r.ok && r.stage === 'reading', 'gate answered')
{
  const st = JSON.parse(await fs.readFile(path.join(WS, '.doc-workflow/state.json'), 'utf8'))
  record('4b', st.gates.understanding.asked === true && st.gates.understanding.answered === true && st.gates.understanding.status === 'answered', 'persisted flags')
}

// 4c. entry WITHOUT verbatim quote is rejected outright (no assumed content)
r = await call({ action: 'add_entries', entries: [{ useful: true, title: 'assumed', content: 'something I believe', source_kind: 'doc', source_file: 'docs/api.md' }] })
record('4c', r.ok === false && /source_quote/.test(r.error), 'assumed content rejected at add: ' + r.error)

// 5. add_entries batch (one bogus quote)
r = await call({ action: 'add_entries', entries: [
  { useful: true, title: 'v2 GA date', content: 'Billing API v2 goes live 2026-03-01', source_kind: 'doc', source_file: 'docs/api.md', source_line: 3, source_quote: 'The billing team confirmed that Billing API v2 goes live on 2026-03-01.', relevance: 'deadline' },
  { useful: true, title: 'BOGUS', content: 'invented claim', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'This sentence definitely does not appear anywhere in the documents.', relevance: 'negative test' },
  { useful: false, title: 'coffee machine', content: 'irrelevant retro chatter', source_kind: 'doc', source_file: 'docs/meeting.md', source_quote: 'People talked about the coffee machine being broken again.', relevance: 'noise' },
] })
record(5, r.ok && JSON.stringify(r.added) === '["U1","U2","N1"]', 'added U1,U2,N1')

// 6. attest + integrity fails on U2 (blue loop)
r = await call({ action: 'attest', verdict: 'ok', ids: ['ALL'] })
assert(r.ok)
r = await call({ action: 'verify' })
record(6, r.ok === false && r.passed === false && r.problems.failed.includes('U2') && r.stage === 'recheck', 'integrity failed on U2, stage recheck')

// 6b. crosscheck locked before integrity passes
r = await call({ action: 'crosscheck', verdicts: [{ a: 'U1', b: 'U2', verdict: 'consistent' }] })
record('6b', r.ok === false && /integrity/.test(r.error), 'crosscheck locked pre-integrity: ' + r.error)

// 7. fix U2 -> integrity passes -> CONSISTENCY phase opens (pending)
r = await call({ action: 'update_entry', id: 'U2', fields: { title: 'idempotency key', content: 'POST /v2/invoices requires an idempotency key header', source_quote: 'The endpoint `POST /v2/invoices` replaces `POST /v1/invoices` and requires an idempotency key header.' } })
assert(r.ok)
r = await call({ action: 'attest', verdict: 'ok', ids: ['U2'] })
assert(r.ok)
r = await call({ action: 'verify' })
record(7, r.passed === true && r.stage === 'consistency' && r.consistency === 'pending', 'integrity passed -> consistency phase, stage ' + r.stage)

// 7b. gaps gate still locked while the matrix is incomplete
r = await call({ action: 'gate_ask', phase: 'gaps', questions: [{ question: 'nope?', why: '' }] })
record('7b', r.ok === false && /consistency/.test(r.error), 'gaps locked until consistency complete: ' + r.error)

// 7c. crosscheck the only pair -> consistency passed -> gaps
r = await call({ action: 'crosscheck', verdicts: [{ a: 'U1', b: 'U2', verdict: 'consistent', note: 'GA date and idempotency requirement are independent facts, no contradiction' }] })
record('7c', r.ok && r.consistency === 'passed' && r.stage === 'gaps' && r.verified === true, 'crosscheck complete -> gaps')

// 8. index.md + verification.md + consistency.md content
{
  const idx = await fs.readFile(path.join(WS, '.doc-workflow/index.md'), 'utf8')
  const ver = await fs.readFile(path.join(WS, '.doc-workflow/verification.md'), 'utf8')
  const con = await fs.readFile(path.join(WS, '.doc-workflow/consistency.md'), 'utf8')
  record(8, idx.includes('## Useful information') && idx.includes('Integrity**: ok') && idx.includes('Source** (doc):') && /PASSED/.test(ver) && /CONSISTENT/.test(con), 'index + integrity + consistency rendered')
}

// 9. ingest -> reconfirm gate required for entries
r = await call({ action: 'ingest', paths: ['docs/new.md'] })
record('9a', r.ok && r.stage === 'reading' && JSON.stringify(r.pending) === '["docs/new.md"]', 'ingest pending')
r = await call({ action: 'add_entries', entries: [{ useful: true, title: 'x', content: 'y', source_kind: 'doc', source_file: 'docs/new.md', source_quote: 'z' }] })
record('9b', r.ok === false && /reconfirm/i.test(r.error), 'entries blocked pre-reconfirm: ' + r.error)
await call({ action: 'gate_ask', phase: 'understanding', questions: [{ question: 'Hard constraints?', why: '' }] })
r = await call({ action: 'gate_answer', phase: 'understanding', answers: [{ question: 'Hard constraints?', answer: 'yes' }] })
record('9c', r.ok, 'reconfirm gate answered')

// 10. add U3 from new.md; integrity ok; new pairs reopen the matrix
r = await call({ action: 'add_entries', entries: [{ useful: true, title: 'month-end batch', content: 'cutover must avoid the last 2 business days of the month', source_kind: 'doc', source_file: 'docs/new.md', source_quote: 'The cutover window for the billing migration must avoid month-end: invoices batch job runs on the last 2 business days of each month.', relevance: 'scheduling' }] })
record('10a', r.ok && r.added[0] === 'U3', 'U3 added')
await call({ action: 'attest', verdict: 'ok', ids: ['U3'] })
r = await call({ action: 'verify' })
record('10b', r.passed === true && r.stage === 'consistency' && r.consistency === 'pending', 'integrity passed again; matrix incomplete (new pairs missing)')

// 10c. record a CONFLICT on U2|U3 -> blocked
r = await call({ action: 'crosscheck', verdicts: [
  { a: 'U1', b: 'U3', verdict: 'consistent', note: 'GA date does not constrain the month-end window' },
  { a: 'U2', b: 'U3', verdict: 'conflict', note: 'api.md says cutover is free-form; new.md forbids month-end — dates clash' },
] })
record('10c', r.ok === false && r.consistency === 'conflict' && r.stage === 'consistency' && r.conflicts.length === 1, 'conflict recorded -> blocked')

// 10d. fix the conflicting entry (verdict auto-invalidated), re-review -> passed
r = await call({ action: 'update_entry', id: 'U3', fields: { content: 'cutover must avoid the last 2 business days of the month (confirmed constraint, api.md does not forbid it)' } })
assert(r.ok)
await call({ action: 'attest', verdict: 'ok', ids: ['U3'] })
r = await call({ action: 'verify' })
assert(r.passed === true, 'integrity re-passed after U3 fix')
r = await call({ action: 'crosscheck', verdicts: [
  { a: 'U1', b: 'U3', verdict: 'consistent', note: 'GA date does not constrain the month-end window' },
  { a: 'U2', b: 'U3', verdict: 'consistent', note: 'constraint refined: no actual contradiction with the idempotency requirement' },
] })
record('10d', r.ok && r.consistency === 'passed' && r.stage === 'gaps', 'conflict resolved -> gaps')

// 10e. external source entry: needs ref + quote; URL verified as "declared"
r = await call({ action: 'add_entries', entries: [{ useful: true, title: 'v1 sunset comms', content: 'v1 is retired 6 months after v2 GA per the internal newsletter', source_kind: 'external', source_ref: 'https://intranet.example.com/billing/newsletter-42', source_quote: 'Billing API v1 will be retired six months after the v2 general availability date.' }] })
record('10e', r.ok && r.added[0] === 'U4', 'external entry U4 added')
r = await call({ action: 'add_entries', entries: [{ useful: true, title: 'ext-bad', content: 'no ref', source_kind: 'external', source_quote: 'whatever' }] })
record('10e2', r.ok === false && /source_ref/.test(r.error), 'external without ref rejected')
await call({ action: 'attest', verdict: 'ok', ids: ['U4'] })
r = await call({ action: 'verify' })
record('10e3', r.passed === false && r.problems.externals.includes('U4') && r.stage === 'recheck' && /trusted/.test(r.hint || ''), 'un-vouched external URL blocks VERIFIED')
r = await call({ action: 'attest', verdict: 'trusted', ids: ['U4'], note: 'user reviewed the newsletter on 2026-11-13' })
assert(r.ok)
r = await call({ action: 'verify' })
record('10e4', r.passed === true && r.problems.externals.length === 0 && r.stage === 'consistency', 'trusted vouch clears the block; matrix reopened')
r = await call({ action: 'crosscheck', verdicts: [
  { a: 'U1', b: 'U4', verdict: 'consistent', note: 'sunset is relative to GA, compatible' },
  { a: 'U2', b: 'U4', verdict: 'consistent', note: 'orthogonal facts' },
  { a: 'U3', b: 'U4', verdict: 'consistent', note: 'orthogonal facts' },
] })
record('10f', r.ok && r.stage === 'gaps', 'matrix closed again -> gaps')

// 11. gaps gate -> interview gate -> presets -> plan
r = await call({ action: 'write_plan', notes_md: 'x', plan_md: 'y' })
record('11a', r.ok === false && /stage/.test(r.error), 'write_plan locked before gaps answered')
await call({ action: 'gate_ask', phase: 'gaps', questions: [{ question: 'Volume threshold to block cutover?', why: '' }] })
r = await call({ action: 'gate_answer', phase: 'gaps', answers: [{ question: 'Volume threshold to block cutover?', answer: 'unknown, monitor' }] })
record('11b', r.ok && r.stage === 'interview', 'gaps answered -> interview')

// 11b2. v3.1: emit_tasks outside the tasks stage is rejected (§4.1)
r = await call({ action: 'emit_tasks', tasks: [{ subject: 'nope', description: 'd', role: 'Migrator', plan_phase: 'P' }] })
record('11b2', r.ok === false && /only allowed at stage/.test(r.error) && /"tasks"/.test(r.error), 'emit_tasks rejected outside tasks stage: ' + r.error)

// 11c0. emit_presets before the interview gate is answered -> locked
r = await call({ action: 'emit_presets', cards: [{ role: 'Migrator', why: 'w', source_entries: ['U1'], prompt_body: 'p' }] })
record('11c0', r.ok === false && /interview/i.test(r.error), 'emit_presets pre-interview locked: ' + r.error)

// 11c1. gate_answer phase=interview WITHOUT payload -> fail
r = await call({ action: 'gate_answer', phase: 'interview', answers: [{ question: 'Roles?', answer: 'yes' }] })
record('11c1', r.ok === false && /interview payload/.test(r.error), 'interview answer needs payload: ' + r.error)

// 11c2. invalid payload (empty roles) -> fail, gate untouched
r = await call({ action: 'gate_answer', phase: 'interview', answers: [{ question: 'Roles?', answer: 'x' }], interview: { delivery: ['code'], roles: [] } })
record('11c2', r.ok === false && /delivery/.test(r.error), 'invalid interview payload rejected: ' + r.error)

// interview gate asked + answered with payload -> stage presets
r = await call({ action: 'gate_ask', phase: 'interview', questions: [{ question: 'Confirm roles migrator + reviewer, delivery code?', why: 'presets' }] })
assert(r.ok, 'interview gate asked')
r = await call({ action: 'gate_answer', phase: 'interview', answers: [{ question: 'Confirm roles migrator + reviewer, delivery code?', answer: 'yes, code only' }], interview: { delivery: ['code'], roles: ['migrator', 'reviewer'] } })
record('11c3', r.ok && r.stage === 'presets', 'interview answered -> presets')

// 11c5. card citing an unknown entry -> fail
r = await call({ action: 'emit_presets', cards: [{ role: 'Migrator', why: 'w', source_entries: ['U9'], prompt_body: 'p' }] })
record('11c5', r.ok === false && /U9/.test(r.error), 'card citing unknown entry rejected: ' + r.error)

// 11c6. card citing a non-useful entry -> fail
r = await call({ action: 'emit_presets', cards: [{ role: 'Migrator', why: 'w', source_entries: ['N1'], prompt_body: 'p' }] })
record('11c6', r.ok === false && /useful/.test(r.error), 'card citing non-useful entry rejected: ' + r.error)

// 11c7. good cards, overlapping write_scope -> emitted with advisory warning -> plan
const cardsA = [
  { role: 'Migrator', why: 'schema + data migration scripts for v1->v2 must be written and sequenced before cutover', source_entries: ['U1', 'U3'], prompt_body: 'You own the v1->v2 invoice migration. Respect the month-end freeze: no cutover tasks during the last 2 business days of any month. Produce reversible migrations.', write_scope: ['src/migrations/'] },
  { role: 'Reviewer', why: 'every migration must be reviewed against the idempotency key requirement before merge', source_entries: ['U2'], prompt_body: 'Review migrations and callers for the required idempotency key header on POST /v2/invoices. Block merges that miss it.', write_scope: ['src/migrations/'] },
]
r = await call({ action: 'emit_presets', cards: cardsA })
record('11c7', r.ok && r.stage === 'plan' && r.emitted === 2 && Array.isArray(r.warnings) && r.warnings.includes('write_scope overlap: Migrator ↔ Reviewer'), 'cards emitted with overlap warning -> plan')

// 11c8. artifacts on disk
{
  const pre = await fs.readFile(path.join(WS, '.doc-workflow/PRESETS.md'), 'utf8')
  const mig = await fs.readFile(path.join(WS, '.doc-workflow/agents/migrator.md'), 'utf8')
  record('11c8', pre.includes('agents/migrator.md') && mig.includes('role: Migrator') && mig.includes('source_entries:') && mig.includes('  - U1') && mig.includes('month-end freeze'), 'PRESETS.md + agents/migrator.md on disk')
}

r = await call({ action: 'write_plan', notes_md: '# Notes\n\nv2 GA 2026-03-01; idempotency key; avoid month-end; v1 +6mo.', plan_md: '# Plan\n\n1. Wire idempotency keys\n2. Schedule early March\n3. Alert v1 >100rps' })
record('11c', r.ok && r.stage === 'tasks', 'write_plan with emitted presets -> tasks stage (v3.1 §1; was done)')

// 12. final status (must be lossless — scanLossless already enforced) + generated team section
r = await call({ action: 'status' })
record(12, r.ok && r.stage === 'tasks' && r.entries.useful === 4 && r.entries.not_useful === 1 && r.verified === true && r.consistency.status === 'passed' && r.plan && r.plan.notes.endsWith('NOTES.md') && r.interview.status === 'answered' && r.interview.answer_only === false && JSON.stringify(r.interview.delivery) === '["code"]' && r.interview.roles.length === 2 && r.presets.status === 'emitted' && r.presets.cards.length === 2 && r.tasks.status === 'pending' && r.tasks.count === 0, 'status clean: tasks stage, 4U/1N, verified, interview + presets + pending tasks exposed')
{
  const plan = await fs.readFile(path.join(WS, '.doc-workflow/PLAN.md'), 'utf8')
  record('12b', plan.includes('## Delivery & team (generated)') && plan.includes('agents/migrator.md'), 'PLAN.md carries the generated delivery & team section')
  record('12b2', plan.includes('Task drafts: TASKS.md (pending)'), 'PLAN.md gains the task-drafts pointer, pending at first write (§7)')
}

// 12t. v3.1 emit_tasks — hard validations at the tasks stage (§4)
r = await call({ action: 'emit_tasks', tasks: [{ subject: 'Wire keys', description: 'd', role: 'Scribe', plan_phase: 'P' }] })
record('12t1', r.ok === false && /Scribe/.test(r.error) && /Migrator, Reviewer/.test(r.error), 'unknown role rejected listing valid card roles: ' + r.error)
r = await call({ action: 'emit_tasks', tasks: [{ subject: '   ', description: 'd', role: 'Migrator', plan_phase: 'P' }] })
record('12t2', r.ok === false && /non-empty subject/.test(r.error), 'empty subject rejected: ' + r.error)
r = await call({ action: 'emit_tasks', tasks: [
  { subject: 'Alpha', description: 'd', role: 'Migrator', plan_phase: 'P', blocked_by: ['beta'] },
  { subject: 'Beta', description: 'd', role: 'Reviewer', plan_phase: 'P', blocked_by: ['gamma'] },
  { subject: 'Gamma', description: 'd', role: 'Reviewer', plan_phase: 'P', blocked_by: ['alpha'] },
] })
record('12t3', r.ok === false && r.error.includes('alpha → beta → gamma → alpha'), 'blocked_by cycle rejected with the cycle path: ' + r.error)
r = await call({ action: 'emit_tasks', tasks: [{ subject: 'Solo', description: 'd', role: 'Migrator', plan_phase: 'P', blocked_by: ['solo'] }] })
record('12t4', r.ok === false && r.error.includes('solo → solo'), 'self-block rejected with the cycle path: ' + r.error)
r = await call({ action: 'emit_tasks', tasks: [{ subject: 'Solo', description: 'd', role: 'Migrator', plan_phase: 'P', blocked_by: ['nope-9'] }] })
record('12t5', r.ok === false && /nope-9/.test(r.error), 'blocked_by must reference an id in this batch: ' + r.error)
r = await call({ action: 'emit_tasks', tasks: [] })
record('12t6', r.ok === false && /skip_reason/.test(r.error), 'empty batch rejected without skip_reason: ' + r.error)

// 12t7. happy path -> done, with the no-markers coverage warning (§4.7)
const tasksA = [
  { subject: 'Wire idempotency keys', description: 'Add the idempotency key header to every POST /v2/invoices caller path; block merges that miss it.', role: 'Reviewer', plan_phase: 'Phase 1 — keys' },
  { subject: 'Migration scripts', description: 'Write reversible v1->v2 invoice migrations, sequenced before cutover; respect the month-end freeze.', role: 'Migrator', plan_phase: 'Phase 1 — keys' },
  { subject: 'Cutover runbook', description: 'Document the early-March cutover avoiding the last 2 business days; wire the v1 >100rps alert.', role: 'Migrator', plan_phase: 'Phase 2 — cutover', write_scopes: ['docs/ops/'], blocked_by: ['migration-scripts', 'migration-scripts', 'wire-idempotency-keys'] },
]
r = await call({ action: 'emit_tasks', tasks: tasksA })
record('12t7', r.ok && r.stage === 'done' && r.emitted === 3 && Array.isArray(r.warnings) && r.warnings.includes('coverage: PLAN.md phase markers not found'), 'emit_tasks happy path -> done + no-markers coverage warning')
{
  const tk = await fs.readFile(path.join(WS, '.doc-workflow/TASKS.md'), 'utf8')
  record('12t8', tk.includes('# Task drafts') && tk.includes('machine consumers') && tk.includes('team_task_create') && tk.includes('## Cutover runbook') && tk.includes('- **role**: Migrator · **plan phase**: Phase 2 — cutover') && tk.includes('- **write_scopes**: `docs/ops/`') && tk.includes('- **blocked_by**: migration-scripts, wire-idempotency-keys') && tk.includes('Document the early-March cutover'), 'TASKS.md rendered: header + 1:1 pointer + sections + deduped blocked_by + description')
}
{
  const st = JSON.parse(await fs.readFile(path.join(WS, '.doc-workflow/state.json'), 'utf8'))
  const it = st.tasks.items
  record('12t9', st.tasks.status === 'emitted' && !st.tasks.stale && it.length === 3 && it[0].id === 'wire-idempotency-keys' && it[0].description.startsWith('Add the idempotency key') && JSON.stringify(it[0].write_scopes) === '["src/migrations/"]' && JSON.stringify(it[2].write_scopes) === '["docs/ops/"]' && JSON.stringify(it[2].blocked_by) === '["migration-scripts","wire-idempotency-keys"]' && it.every((x) => x.subject && x.role && x.plan_phase), 'state tasks items complete: description kept, card-inherited + overridden scopes, deduped refs')
}
r = await call({ action: 'status' })
record('12t10', r.tasks.status === 'emitted' && r.tasks.count === 3 && r.tasks.stale === false && r.tasks.warnings.length === 1 && !!r.tasks.emittedAt, 'status tasks block: emitted + count + warnings + emittedAt')

// 12t11. staleness chain (§5): entry update -> presets.stale AND tasks.stale
r = await call({ action: 'update_entry', id: 'U1', fields: { content: 'Billing API v2 goes live 2026-03-01 (double-checked)' } })
assert(r.ok)
r = await call({ action: 'status' })
record('12t11', r.presets.status === 'stale' && r.tasks.status === 'emitted' && r.tasks.stale === true, 'staleness chain: update_entry -> presets.stale + tasks.stale')
// restore integrity so the pre-existing interview-reanswer continuation below still runs
await call({ action: 'attest', verdict: 'ok', ids: ['U1'] })
r = await call({ action: 'verify' })
assert(r.passed === true, 'integrity re-passed after the staleness-chain update')
r = await call({ action: 'crosscheck', verdicts: [
  { a: 'U1', b: 'U2', verdict: 'consistent', note: 'GA date and idempotency requirement are independent facts, no contradiction' },
  { a: 'U1', b: 'U3', verdict: 'consistent', note: 'GA date does not constrain the month-end window' },
  { a: 'U1', b: 'U4', verdict: 'consistent', note: 'sunset is relative to GA, compatible' },
] })
assert(r.consistency === 'passed', 'crosscheck re-closed after the staleness-chain update')

// 12c. re-answer the interview -> emitted presets go stale, stage back to presets
r = await call({ action: 'gate_answer', phase: 'interview', answers: [{ question: 'Roles still migrator + reviewer?', answer: 'add a docs writer, deliver docs too' }], interview: { delivery: ['code', 'docs'], roles: ['migrator', 'reviewer', 'docs-writer'] } })
record('12c', r.ok && r.stage === 'presets', 'interview re-answered -> presets')
r = await call({ action: 'status' })
record('12c2', r.presets.status === 'stale' && r.stage === 'presets', 're-answer marks emitted presets stale')

// 12d. re-emit with 3 cards, no write_scope at all -> plan, no warnings
const cardsB = cardsA.map(({ write_scope, ...c }) => c)
r = await call({ action: 'emit_presets', cards: [...cardsB, { role: 'Docs Writer', why: 'the v1 sunset comms and the GA date must reach internal docs', source_entries: ['U4', 'U1'], prompt_body: 'Update internal docs with the v2 GA date (2026-03-01) and the v1 sunset (GA + 6 months).' }] })
record('12d', r.ok && r.stage === 'plan' && r.emitted === 3 && r.warnings === undefined, 're-emit 3 cards, no scope-overlap warnings -> plan')
r = await call({ action: 'write_plan', notes_md: 'n2', plan_md: 'p2\n\n## Fasi\n\n**Prep (entro 2026-02-20)**\n\n**Migrazione**\n\n**Cutover**\n' })
{
  const plan = await fs.readFile(path.join(WS, '.doc-workflow/PLAN.md'), 'utf8')
  record('12e', r.ok && r.stage === 'tasks' && plan.includes('agents/docs-writer.md'), 're-written PLAN.md lists the new role card, lands on tasks stage (v3.1)')
  record('12e0', plan.includes('Task drafts: TASKS.md (emitted 3)'), 'PLAN.md pointer reflects the emitted task drafts (§7)')
}
// 12e2. re-run emit_tasks from tasks overwrites cleanly: stale cleared, coverage recomputed (§4.7 soft)
r = await call({ action: 'emit_tasks', tasks: [
  { subject: 'Wire idempotency keys', description: 'Add the idempotency key header to every POST /v2/invoices caller path; block merges that miss it.', role: 'Reviewer', plan_phase: 'Prep (entro 2026-02-20)' },
  { subject: 'Migration scripts', description: 'Write reversible v1->v2 invoice migrations, sequenced before cutover; respect the month-end freeze.', role: 'Migrator', plan_phase: 'Migrazione' },
  { subject: 'Sunset comms', description: 'Announce v1 retirement (GA + 6 months) in internal docs once cutover is scheduled.', role: 'Docs Writer', plan_phase: 'Migrazione' },
] })
record('12e2', r.ok && r.stage === 'done' && r.emitted === 3 && Array.isArray(r.warnings) && r.warnings.length === 1 && r.warnings.includes('coverage: plan phase "Cutover" has no task'), 're-emit overwrites, clears stale, soft coverage warning for unreferenced phase')
{
  const st = JSON.parse(await fs.readFile(path.join(WS, '.doc-workflow/state.json'), 'utf8'))
  record('12e3', st.tasks.status === 'emitted' && !st.tasks.stale && st.tasks.items.length === 3, 'state after overwrite: emitted, stale cleared')
}

// 12f. ingest after done -> presets stale + interview reconfirm armed + tasks staleness chain (§5)
r = await call({ action: 'ingest', paths: ['docs/new.md'] })
{
  const st = JSON.parse(await fs.readFile(path.join(WS, '.doc-workflow/state.json'), 'utf8'))
  record('12f', r.ok && r.stage === 'reading' && st.presets.status === 'stale' && st.gates.interview.reconfirm === true && st.tasks.status === 'emitted' && st.tasks.stale === true, 'ingest: presets stale + interview reconfirm + tasks staleness chain')
}

// 13. migration of a v1 state (line-only anchor, verification passed) -> stale + indexing + consistency shell
{
  const { tool: t2, disposers: d2 } = stubTool(WS2)
  await fs.mkdir(path.join(WS2, '.doc-workflow'), { recursive: true })
  const v1 = {
    kind: 'docflow', version: 1, dir: '.doc-workflow', objective: 'old objective', doc_roots: ['docs'], stage: 'gaps',
    gates: { understanding: { status: 'answered', asked: true, answered: true }, gaps: { status: 'open' } },
    verification: { status: 'passed', lastRun: '2026-01-01T00:00:00.000Z', failed: [], unanchored: ['U1'], unattested: [], suspect: [] },
    entries: { U1: { useful: true, title: 't', content: 'c', source_file: 'docs/api.md', source_line: 1, addedAt: 'x' } },
    pendingDocs: [], plan: {}, createdAt: 'x', updatedAt: 'x',
  }
  await fs.writeFile(path.join(WS2, '.doc-workflow/state.json'), JSON.stringify(v1), 'utf8')
  const out = await callOn(t2, { action: 'status' })
  record('13a', out.stage === 'indexing' && out.verification === 'stale' && out.consistency.status === 'n/a', 'v1 state migrated: demoted to indexing/stale')
  const st = JSON.parse(await fs.readFile(path.join(WS2, '.doc-workflow/state.json'), 'utf8'))
  record('13b', st.version === 3 && st.entries.U1.source_kind === 'doc' && st.consistency && st.presets.status === 'none', 'migration persisted (version 3, source_kind doc, presets shell)')
  d2.forEach((d) => d())
}

// 13c-e. migration of a v2 state parked at plan -> demoted to interview, verification preserved
{
  const { tool: t3, disposers: d3 } = stubTool(WS3)
  await fs.mkdir(path.join(WS3, '.doc-workflow'), { recursive: true })
  const v2 = {
    kind: 'docflow', version: 2, dir: '.doc-workflow', objective: 'v2 objective', doc_roots: ['docs'], stage: 'plan',
    gates: { understanding: { status: 'answered', asked: true, answered: true }, gaps: { status: 'answered', asked: true, answered: true } },
    verification: { status: 'passed', lastRun: '2026-01-01T00:00:00.000Z', failed: [], unanchored: [], unattested: [], suspect: [], externals: [] },
    consistency: { status: 'passed', verdicts: {}, updatedAt: '2026-01-01T00:00:00.000Z' },
    entries: {},
    pendingDocs: [], plan: {}, createdAt: 'x', updatedAt: 'x',
  }
  await fs.writeFile(path.join(WS3, '.doc-workflow/state.json'), JSON.stringify(v2), 'utf8')
  const out = await callOn(t3, { action: 'status' })
  const st3 = JSON.parse(await fs.readFile(path.join(WS3, '.doc-workflow/state.json'), 'utf8'))
  record('13c', out.stage === 'interview' && st3.version === 3 && st3.gates.interview.status === 'open' && st3.verification.status === 'passed', 'v2 plan state demoted to interview, v3 persisted, verification kept')
  r = await callOn(t3, { action: 'gate_ask', phase: 'interview', questions: [{ question: 'Roles for the old objective?', why: '' }] })
  assert(r.ok, 'interview ask on migrated folder')
  r = await callOn(t3, { action: 'gate_answer', phase: 'interview', answers: [{ question: 'Roles for the old objective?', answer: 'code, one role' }], interview: { delivery: ['code'], roles: ['coder'] } })
  const ivMd = await fs.readFile(path.join(WS3, '.doc-workflow/questions-interview.md'), 'utf8')
  record('13d', r.ok && r.stage === 'presets' && ivMd.includes('# Interview questions'), 'migrated folder interview flow works, questions-interview.md ensured')
  d3.forEach((d) => d())
}

// 14. answer-only objective (ws-answer): interview skips presets explicitly
{
  const { tool: t4, disposers: d4 } = stubTool(WS4)
  await fs.cp(path.join(ROOT, 'docs'), path.join(WS4, 'docs'), { recursive: true })
  const fast = async (args) => {
    const out = await callOn(t4, args)
    assert(out.ok !== false, `fast-forward step failed: ${JSON.stringify(args)} -> ${JSON.stringify(out)}`)
    return out
  }
  await fast({ action: 'start', objective: 'Answer whether the v2 GA date is at risk from the month-end batch', doc_roots: ['docs'] })
  await fast({ action: 'gate_ask', phase: 'understanding', questions: [{ question: 'Audience?', why: '' }] })
  await fast({ action: 'gate_answer', phase: 'understanding', answers: [{ question: 'Audience?', answer: 'billing leads' }] })
  await fast({ action: 'add_entries', entries: [
    { useful: true, title: 'v2 GA date', content: 'Billing API v2 goes live 2026-03-01', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'The billing team confirmed that Billing API v2 goes live on 2026-03-01.' },
    { useful: true, title: 'idempotency key', content: 'POST /v2/invoices requires an idempotency key', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'The endpoint `POST /v2/invoices` replaces `POST /v1/invoices` and requires an idempotency key header.' },
  ] })
  await fast({ action: 'attest', verdict: 'ok', ids: ['ALL'] })
  await fast({ action: 'verify' })
  await fast({ action: 'crosscheck', verdicts: [{ a: 'U1', b: 'U2', verdict: 'consistent', note: 'independent facts' }] })
  await fast({ action: 'gate_ask', phase: 'gaps', questions: [{ question: 'Any risk threshold?', why: '' }] })
  r = await fast({ action: 'gate_answer', phase: 'gaps', answers: [{ question: 'Any risk threshold?', answer: 'no' }] })
  record('14a', r.stage === 'interview', 'answer-only workspace reaches interview stage')
  const rLock = await callOn(t4, { action: 'emit_presets', cards: [{ role: 'X', why: 'w', source_entries: ['U1'], prompt_body: 'p' }] })
  record('14b', rLock.ok === false && /interview/i.test(rLock.error), 'emit_presets locked before interview: ' + rLock.error)
  await fast({ action: 'gate_ask', phase: 'interview', questions: [{ question: 'Is this analysis-only?', why: '' }] })
  r = await fast({ action: 'gate_answer', phase: 'interview', answers: [{ question: 'Is this analysis-only?', answer: 'yes, just the answer' }], interview: { answer_only: true } })
  record('14c', r.ok && r.stage === 'plan', 'answer-only interview -> plan (no presets stage)')
  r = await callOn(t4, { action: 'status' })
  record('14d', r.interview.answer_only === true && r.presets.status === 'skipped' && r.presets.skip_reason === 'interview: delivery=answer-only, no execution roles', 'status: answer_only + presets skipped with exact reason')
  const rAO = await callOn(t4, { action: 'emit_presets', cards: [{ role: 'X', why: 'w', source_entries: ['U1'], prompt_body: 'p' }] })
  record('14e', rAO.ok === false && /answer-only/i.test(rAO.error), 'emit_presets rejected for answer-only objective')
  r = await fast({ action: 'write_plan', notes_md: 'n', plan_md: 'v2 GA (2026-03-01) does not collide with month-end if scheduled before the last 2 business days.' })
  {
    const plan = await fs.readFile(path.join(WS4, '.doc-workflow/PLAN.md'), 'utf8')
    record('14f', r.ok && r.stage === 'done' && !plan.includes('Delivery & team'), 'answer-only plan written WITHOUT the generated team section')
  }
  r = await callOn(t4, { action: 'status' })
  record('14g', r.stage === 'done' && r.tasks.status === 'pending' && r.tasks.count === 0 && r.tasks.stale === false && Array.isArray(r.tasks.warnings) && r.tasks.warnings.length === 0, 'answer-only: still lands done, tasks serialized as pending with empty block (§3)')
  d4.forEach((d) => d())
}

// 15. synthetic v3 state at stage tasks: skip path + re-run rejection (WS5)
{
  const { tool: t5, disposers: d5 } = stubTool(WS5)
  await fs.mkdir(path.join(WS5, '.doc-workflow'), { recursive: true })
  await fs.writeFile(path.join(WS5, '.doc-workflow/state.json'), JSON.stringify(v3State()))
  r = await callOn(t5, { action: 'status' })
  record('15a', r.ok && r.stage === 'tasks' && r.tasks.status === 'pending' && r.tasks.count === 0 && r.tasks.stale === false && r.tasks.warnings.length === 0, 'v3 tasks state loads, status reports pending tasks (§3)')
  r = await callOn(t5, { action: 'emit_tasks', tasks: [] })
  record('15b', r.ok === false && /skip_reason/.test(r.error), 'empty batch without skip_reason rejected (WS5)')
  r = await callOn(t5, { action: 'emit_tasks', tasks: [], skip_reason: 'single-owner change, tracked outside the board' })
  record('15c', r.ok && r.stage === 'done' && r.skipped === true, 'emit_tasks skip path with explicit skip_reason -> done')
  {
    const tk = await fs.readFile(path.join(WS5, '.doc-workflow/TASKS.md'), 'utf8')
    record('15d', tk.includes('# Task drafts') && tk.includes('team_task_create') && tk.includes('_Skipped: single-owner change, tracked outside the board_'), 'skipped TASKS.md: header + pointer + _Skipped: reason_ (§6)')
  }
  r = await callOn(t5, { action: 'status' })
  record('15e', r.tasks.status === 'skipped' && r.tasks.skipReason === 'single-owner change, tracked outside the board' && r.tasks.count === 0, 'status tasks skipped + skipReason (camelCase, lead note)')
  r = await callOn(t5, { action: 'emit_tasks', tasks: [{ subject: 'Late task', description: 'd', role: 'Migrator', plan_phase: 'P' }] })
  record('15f', r.ok === false && /only allowed at stage/.test(r.error), 'emit_tasks after skip (stage done) rejected as wrong-stage')
  d5.forEach((d) => d())
}

// 16. presets skipped at tasks stage: role-source rejection + legal skip (WS6)
{
  const { tool: t6, disposers: d6 } = stubTool(WS6)
  await fs.mkdir(path.join(WS6, '.doc-workflow'), { recursive: true })
  await fs.writeFile(path.join(WS6, '.doc-workflow/state.json'), JSON.stringify(v3State({ presets: { status: 'skipped', skipReason: 'answer-only', skippedAt: 'x' } })))
  r = await callOn(t6, { action: 'emit_tasks', tasks: [{ subject: 'Ghost work', description: 'd', role: 'Ghost', plan_phase: 'P' }] })
  record('16a', r.ok === false && /presets/.test(r.error), 'tasks with skipped presets rejected — no role source (§4.2)')
  r = await callOn(t6, { action: 'emit_tasks', tasks: [], skip_reason: 'no roles, nothing to draft' })
  record('16b', r.ok && r.stage === 'done' && r.skipped === true, 'skipped presets -> tasks skipped with skip_reason')
  d6.forEach((d) => d())
}

// 17. legacy v3 state at stage done (no tasks block): accepted as-is, no retro-demotion (WS7)
{
  const { tool: t7, disposers: d7 } = stubTool(WS7)
  await fs.mkdir(path.join(WS7, '.doc-workflow'), { recursive: true })
  await fs.writeFile(path.join(WS7, '.doc-workflow/state.json'), JSON.stringify(v3State({ stage: 'done' })))
  r = await callOn(t7, { action: 'status' })
  record('17a', r.ok && r.stage === 'done' && r.tasks.status === 'pending' && r.tasks.count === 0, 'legacy v3 done without tasks block loads untouched, status synthesizes pending (§1)')
  {
    const st = JSON.parse(await fs.readFile(path.join(WS7, '.doc-workflow/state.json'), 'utf8'))
    record('17b', st.version === 3 && st.stage === 'done' && st.tasks === undefined, 'no retro-write: persisted state keeps version 3, done, no tasks field (§2 additive)')
  }
  d7.forEach((d) => d())
}

// ---------------------------------------------------------------------------
// 18. v1.3.1 reflow — DESIGN-v1.3.1.md §6 expectations (appended checks R1..R16)
// ---------------------------------------------------------------------------
{
  // §3 surface: enum wiring, to_stage param, description mention (guidance untouched)
  record('R1', tool.parameters.properties.action.enum.includes('reflow') &&
    tool.parameters.properties.action.enum.indexOf('reflow') === tool.parameters.properties.action.enum.indexOf('emit_tasks') + 1 &&
    JSON.stringify(tool.parameters.properties.to_stage.enum) === '["reading","indexing","consistency","gaps","interview","presets","plan","tasks"]' &&
    /-> reflow\(to_stage(?:, paths\?)?\): re-run any step at or upstream of the current stage/.test(tool.description),
  'tool surface §3: action enum += reflow after emit_tasks, to_stage enum of 8, description mentions reflow')

  // §6 starting fixture: full flow to done — U1..U4 + full verdicts + presets emitted + tasks emitted
  const reflowEntries = () => ({
    U1: { useful: true, title: 't1', content: 'c1', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'q1', addedAt: 'x' },
    U2: { useful: true, title: 't2', content: 'c2', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'q2', addedAt: 'x' },
    U3: { useful: true, title: 't3', content: 'c3', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'q3', addedAt: 'x' },
    U4: { useful: true, title: 't4', content: 'c4', source_kind: 'external', source_ref: 'https://example.com/x', source_quote: 'q4', addedAt: 'x' },
    N1: { useful: false, title: 'n1', content: 'cn', source_kind: 'doc', source_file: 'docs/meeting.md', source_quote: 'qn', addedAt: 'x' },
  })
  const allVerdicts = () => {
    const ids = ['U1', 'U2', 'U3', 'U4']
    const v = {}
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) v[[ids[i], ids[j]].sort().join('|')] = { verdict: 'consistent', note: 'fixture', at: 'x' }
    return v
  }
  const doneFixture = (overrides) =>
    v3State({
      stage: 'done',
      entries: reflowEntries(),
      consistency: { status: 'passed', verdicts: allVerdicts(), updatedAt: 'x' },
      tasks: { status: 'emitted', emittedAt: 'x', items: [{ id: 't1', subject: 'T1', description: 'd', role: 'Migrator', plan_phase: 'P', write_scopes: [], blocked_by: [] }], warnings: [] },
      ...overrides,
    })
  async function reflowCase(name, stateObj) {
    const dirp = path.join(ROOT, 'ws-reflow-' + name)
    await fs.rm(dirp, { recursive: true, force: true })
    await fs.mkdir(path.join(dirp, '.doc-workflow'), { recursive: true })
    await fs.writeFile(path.join(dirp, '.doc-workflow/state.json'), JSON.stringify(stateObj), 'utf8')
    const { tool: tt, disposers: dd } = stubTool(dirp)
    const readState = async () => JSON.parse(await fs.readFile(path.join(dirp, '.doc-workflow/state.json'), 'utf8'))
    return { dirp, tt, dd, readState }
  }
  const canon = (v) => JSON.stringify(v, (k, val) => (val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : val))
  const stripTime = (o) => { const x = JSON.parse(JSON.stringify(o)); delete x.updatedAt; return x }

  // §1 legality from "presets" + enum validation on bad/missing to_stage
  {
    const c = await reflowCase('legality', doneFixture({ stage: 'presets' }))
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'tasks' })
    record('R2a', r.ok === false && /from stage "presets"/.test(r.error) && /Legal targets from "presets": reading, indexing, consistency, gaps, interview, presets/.test(r.error), 'reflow(tasks) from presets rejected naming current stage + legal targets: ' + r.error)
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'plan' })
    record('R2b', r.ok === false && /from stage "presets"/.test(r.error), 'reflow(plan) from presets rejected — forward jumps stay gated')
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'presets' })
    record('R2c', r.ok === true && r.reflowed_to === 'presets' && r.stage === 'presets', 'target == current is legal (re-run in place)')
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'nope' })
    record('R2d', r.ok === false && r.error === 'reflow requires to_stage: one of reading, indexing, consistency, gaps, interview, presets, plan, tasks.', 'unknown to_stage rejected with the enum')
    r = await callOn(c.tt, { action: 'reflow' })
    record('R2e', r.ok === false && /to_stage/.test(r.error), 'missing to_stage rejected with the enum')
    c.dd.forEach((d) => d())
  }

  // from done every target is legal; response carries the §2 tail fields
  {
    const c = await reflowCase('done-all', doneFixture())
    r = await callOn(c.tt, { action: 'status' })
    record('R3a', JSON.stringify(r.reflow_targets) === '["reading","indexing","consistency","gaps","interview","presets","plan","tasks"]', 'status reflow_targets at done = all 8 steps')
    const outs = []
    for (const t of ['tasks', 'plan', 'presets', 'interview', 'gaps', 'consistency', 'indexing', 'reading'])
      outs.push(await callOn(c.tt, { action: 'reflow', to_stage: t }))
    record('R3b', outs.every((o) => o.ok === true && o.stage === o.reflowed_to && Array.isArray(o.kept) && o.kept.length > 0 && Array.isArray(o.invalidated) && o.invalidated.every((x) => typeof x === 'string') && Array.isArray(o.next)) && outs.at(-1).stage === 'reading', 'from done every target legal; kept[]/invalidated[] readable strings; stage===reflowed_to; next present')
    c.dd.forEach((d) => d())
  }

  // §1 recheck behaves as indexing position
  {
    const c = await reflowCase('recheck', doneFixture({ stage: 'recheck' }))
    r = await callOn(c.tt, { action: 'status' })
    record('R4a', JSON.stringify(r.reflow_targets) === '["reading","indexing"]', 'status reflow_targets at recheck maps to the indexing position')
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'indexing' })
    record('R4b', r.ok === true && r.stage === 'indexing', 'reflow(indexing) from recheck is legal')
    const c2 = await reflowCase('recheck2', doneFixture({ stage: 'recheck' }))
    r = await callOn(c2.tt, { action: 'reflow', to_stage: 'consistency' })
    record('R4c', r.ok === false && /from stage "recheck"/.test(r.error) && /Legal targets from "recheck": reading, indexing/.test(r.error), 'reflow(consistency) from recheck rejected naming "recheck": ' + r.error)
    c.dd.forEach((d) => d())
    c2.dd.forEach((d) => d())
  }

  // reflow(reading): nothing cleared — deep-equal bar stage + updatedAt
  {
    const c = await reflowCase('reading', doneFixture())
    const seed = await c.readState()
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'reading' })
    const st = await c.readState()
    record('R5', r.ok && st.stage === 'reading' && r.invalidated.length === 0 && st.updatedAt !== seed.updatedAt &&
      canon(stripTime(st)) === canon(stripTime({ ...seed, stage: 'reading' })), 'reflow(reading): only stage + updatedAt change, invalidated empty')
    c.dd.forEach((d) => d())
  }

  // §2 cascade indexing (fresh verification shell, verdicts cleared, HOLD at indexing)
  {
    const c = await reflowCase('indexing', doneFixture())
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'indexing' })
    const st = await c.readState()
    record('R6a', r.ok && r.reflowed_to === 'indexing' && st.stage === 'indexing' &&
      st.verification.status === 'unverified' && st.verification.failed.length === 0 && st.verification.unanchored.length === 0 && st.verification.unattested.length === 0 && st.verification.suspect.length === 0 && st.verification.externals.length === 0 &&
      Object.keys(st.consistency.verdicts).length === 0 && st.consistency.status === 'pending' &&
      st.presets.status === 'stale' && st.tasks.status === 'emitted' && st.tasks.stale === true &&
      JSON.stringify(Object.keys(st.entries).sort()) === '["N1","U1","U2","U3","U4"]',
    'reflow(indexing): verification fresh shell, verdicts {} -> pending, HOLD stage indexing (no auto-route despite recompute), presets+tasks stale, entries kept')
    r = await callOn(c.tt, { action: 'status' })
    record('R6b', r.reflow_targets.length === 2 && r.reflow_targets[1] === 'indexing', 'status reflow_targets at indexing = reading,indexing')
    c.dd.forEach((d) => d())
  }

  // §2 cascade consistency (verification kept, verdicts cleared, stage consistency)
  {
    const c = await reflowCase('consistency', doneFixture())
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'consistency' })
    const st = await c.readState()
    record('R7', r.ok && st.stage === 'consistency' && st.verification.status === 'passed' && st.verification.lastRun === 'x' &&
      Object.keys(st.consistency.verdicts).length === 0 && st.consistency.status === 'pending' &&
      st.presets.status === 'stale' && st.tasks.stale === true, 'reflow(consistency): verification kept (passed, lastRun x), verdicts {} -> pending, presets+tasks stale')
    c.dd.forEach((d) => d())
  }

  // §2 consistency n/a subcase: replicate verify-pass routing
  {
    const entries = reflowEntries()
    for (const id of ['U2', 'U3', 'U4']) entries[id].useful = false
    const c = await reflowCase('con-na', doneFixture({ entries }))
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'consistency' })
    const st = await c.readState()
    record('R8a', r.ok && r.stage === 'presets' && st.stage === 'presets' && st.consistency.status === 'n/a' && st.gates.gaps.status === 'answered', 'reflow(consistency) n/a + gaps answered: afterGapsAnswered routing lands at presets (presets stale)')
    c.dd.forEach((d) => d())
  }
  {
    const entries = reflowEntries()
    for (const id of ['U2', 'U3', 'U4']) entries[id].useful = false
    const c = await reflowCase('con-na2', doneFixture({
      entries,
      gates: {
        understanding: { status: 'answered', asked: true, answered: true },
        gaps: { status: 'pending', asked: true, answered: false },
        interview: { status: 'locked' },
      },
    }))
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'consistency' })
    const st = await c.readState()
    record('R8b', r.ok && r.stage === 'gaps' && st.stage === 'gaps' && st.gates.gaps.status === 'open' && st.gates.gaps.answered === false && st.gates.interview.status === 'locked', 'reflow(consistency) n/a + gaps unanswered: stage gaps + gaps gate opened (history flags kept), interview untouched')
    c.dd.forEach((d) => d())
  }

  // §2 cascade gaps (reopen with reconfirm, history kept, interview chain reopened)
  {
    const c = await reflowCase('gaps', doneFixture())
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'gaps' })
    const st = await c.readState()
    record('R9', r.ok && st.stage === 'gaps' && st.gates.gaps.status === 'open' && st.gates.gaps.reconfirm === true && st.gates.gaps.asked === true && st.gates.gaps.answered === true &&
      st.gates.interview.status === 'open' && st.gates.interview.reconfirm === true &&
      st.presets.status === 'stale' && st.tasks.stale === true, 'reflow(gaps): gaps open+reconfirm with asked/answered history kept, interview reopened, presets+tasks stale')
    c.dd.forEach((d) => d())
  }

  // §2 cascade interview (record kept, gate reopened)
  {
    const c = await reflowCase('interview', doneFixture())
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'interview' })
    const st = await c.readState()
    record('R10', r.ok && st.stage === 'interview' && st.gates.interview.status === 'open' && st.gates.interview.reconfirm === true &&
      JSON.stringify(st.interview.roles) === '["Migrator"]' && st.interview.answeredAt === 'x' &&
      st.presets.status === 'stale' && st.tasks.stale === true && st.gates.gaps.status === 'answered', 'reflow(interview): gate open+reconfirm, interview record kept, presets+tasks stale, gaps untouched')
    c.dd.forEach((d) => d())
  }

  // §2 cascade presets: full reset + write_plan blocked until re-emit + full return-to-done chain
  {
    const c = await reflowCase('presets', doneFixture())
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'presets' })
    const st = await c.readState()
    record('R11a', r.ok && st.stage === 'presets' && canon(st.presets) === '{"status":"pending"}' && st.tasks.stale === true, 'reflow(presets): presets fully reset to pending (cards cleared), tasks stale-chain')
    r = await callOn(c.tt, { action: 'write_plan', notes_md: 'n', plan_md: 'p' })
    record('R11b', r.ok === false && /stage "plan"/.test(r.error) && /current: presets/.test(r.error), 'write_plan rejected after reflow(presets) until presets re-emitted: ' + r.error)
    r = await callOn(c.tt, { action: 'emit_presets', cards: [{ role: 'Migrator', why: 'fixture re-emit', source_entries: ['U1'], prompt_body: 'p' }] })
    record('R11c', r.ok && r.stage === 'plan', 're-emitting presets after reflow(presets) -> plan')
    r = await callOn(c.tt, { action: 'write_plan', notes_md: 'n', plan_md: 'x\n\n## Fasi\n\n**P1**\n' })
    record('R11d', r.ok && r.stage === 'tasks', 'write_plan lands at tasks (presets emitted again)')
    r = await callOn(c.tt, { action: 'emit_tasks', tasks: [{ subject: 'Reflowed task', description: 'd', role: 'Migrator', plan_phase: 'P1' }] })
    record('R11e', r.ok && r.stage === 'done', 'full re-emit after reflow(presets) returns to done — guards fired correctly in between')
    c.dd.forEach((d) => d())
  }

  // §2 cascade plan: block cleared, presets untouched, tasks stale
  {
    const c = await reflowCase('plan', doneFixture())
    await fs.writeFile(path.join(c.dirp, '.doc-workflow/NOTES.md'), '# NOTES\n\nmarker: file stays as reference\n', 'utf8')
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'plan' })
    const st = await c.readState()
    const notes = await fs.readFile(path.join(c.dirp, '.doc-workflow/NOTES.md'), 'utf8')
    record('R12', r.ok && st.stage === 'plan' && canon(st.plan) === '{}' && st.presets.status === 'emitted' && st.presets.cards.length === 1 && st.tasks.stale === true && notes.includes('file stays as reference'), 'reflow(plan): plan block cleared, presets untouched, tasks stale, NOTES.md file kept')
    c.dd.forEach((d) => d())
  }

  // §2 cascade tasks: block deleted (status synthesizes pending), TASKS.md file stays
  {
    const c = await reflowCase('tasks', doneFixture())
    await fs.writeFile(path.join(c.dirp, '.doc-workflow/TASKS.md'), '# Task drafts\n\nmarker: file stays as reference\n', 'utf8')
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'tasks' })
    const st = await c.readState()
    const doc = await fs.readFile(path.join(c.dirp, '.doc-workflow/TASKS.md'), 'utf8')
    r = await callOn(c.tt, { action: 'status' })
    record('R13a', st.stage === 'tasks' && st.tasks === undefined && doc.includes('file stays as reference'), 'reflow(tasks): drafts block deleted, TASKS.md file kept as reference')
    record('R13b', r.tasks.status === 'pending' && r.tasks.count === 0, 'status synthesizes pending tasks once the block is gone (v3.1 §1)')
    c.dd.forEach((d) => d())
  }

  // §5 reflow over migrated legacy states (fresh copies, index position)
  {
    const c = await reflowCase('migr-v2', {
      kind: 'docflow', version: 2, dir: '.doc-workflow', objective: 'v2 legacy', doc_roots: ['docs'], stage: 'plan',
      gates: { understanding: { status: 'answered', asked: true, answered: true }, gaps: { status: 'answered', asked: true, answered: true } },
      verification: { status: 'passed', lastRun: '2026-01-01T00:00:00.000Z', failed: [], unanchored: [], unattested: [], suspect: [], externals: [] },
      consistency: { status: 'passed', verdicts: {}, updatedAt: '2026-01-01T00:00:00.000Z' },
      entries: { U1: { useful: true, title: 't', content: 'c', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'q', addedAt: 'x' } },
      pendingDocs: [], plan: {}, createdAt: 'x', updatedAt: 'x',
    })
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'indexing' })
    const st = await c.readState()
    record('R14', r.ok && st.version === 3 && st.stage === 'indexing' && st.verification.status === 'unverified' && st.entries.U1 !== undefined, 'reflow(indexing) on migrated v2 state: migrates then applies, entries preserved')
    c.dd.forEach((d) => d())
  }
  {
    const c = await reflowCase('migr-v1', {
      kind: 'docflow', version: 1, dir: '.doc-workflow', objective: 'old objective', doc_roots: ['docs'], stage: 'gaps',
      gates: { understanding: { status: 'answered', asked: true, answered: true }, gaps: { status: 'open' } },
      verification: { status: 'passed', lastRun: '2026-01-01T00:00:00.000Z', failed: [], unanchored: ['U1'], unattested: [] },
      entries: { U1: { useful: true, title: 't', content: 'c', source_file: 'docs/api.md', source_line: 1, addedAt: 'x' } },
      pendingDocs: [], plan: {}, createdAt: 'x', updatedAt: 'x',
    })
    r = await callOn(c.tt, { action: 'reflow', to_stage: 'indexing' })
    const st = await c.readState()
    record('R15', r.ok && st.version === 3 && st.stage === 'indexing' && st.verification.status === 'unverified' && st.entries.U1 !== undefined && st.consistency.status === 'n/a', 'reflow(indexing) on migrated v1 state (line-anchor era): entries preserved, verification refreshed')
    c.dd.forEach((d) => d())
  }

  // §3 reflow_targets in the status payload at several stages
  {
    const c = await reflowCase('targets', doneFixture({ stage: 'consistency' }))
    r = await callOn(c.tt, { action: 'status' })
    record('R16a', JSON.stringify(r.reflow_targets) === '["reading","indexing","consistency"]', 'status reflow_targets at consistency')
    const c2 = await reflowCase('targets2', doneFixture({ stage: 'plan' }))
    r = await callOn(c2.tt, { action: 'status' })
    record('R16b', r.reflow_targets.length === 7 && r.reflow_targets.at(-1) === 'plan', 'status reflow_targets at plan = the 7 upstream-or-current steps')
    c.dd.forEach((d) => d())
    c2.dd.forEach((d) => d())
  }
}

// 19. v1.3.2 auto-discovery of new/changed files under doc_roots — issue #11 (checks D1..D8)
{
  const dirp = path.join(ROOT, 'ws-discover')
  await fs.rm(dirp, { recursive: true, force: true })
  await fs.mkdir(path.join(dirp, 'docs'), { recursive: true })
  await fs.writeFile(path.join(dirp, 'docs/a.md'), 'alpha\n', 'utf8')
  const { tool: td, disposers: dd } = stubTool(dirp)
  r = await callOn(td, { action: 'start', objective: 'o', doc_roots: ['docs'] })
  record('D1a', r.ok, 'discover fixture start')
  r = await callOn(td, { action: 'status' })
  record('D1b', r.ok && Array.isArray(r.discovered) && r.discovered.length === 0 && r.doc_snapshot && r.doc_snapshot.files === 1, 'start baselines the snapshot: existing docs known, nothing discovered')
  await fs.writeFile(path.join(dirp, 'docs/b.md'), 'beta\n', 'utf8')
  await fs.writeFile(path.join(dirp, 'docs/a.md'), 'alpha v2 longer\n', 'utf8')
  r = await callOn(td, { action: 'status' })
  const dpaths = (r.discovered || []).map((d) => `${d.path}:${d.kind}`)
  record('D2', JSON.stringify(dpaths) === '["docs/a.md:changed","docs/b.md:new"]', 'status discovers changed + new files: ' + JSON.stringify(dpaths))
  record('D2b', (r.next || []).some((s) => /AUTO-DISCOVERY/.test(s) && /do not ingest without/i.test(s)), 'guidance surfaces the discovery and forbids silent ingest')
  r = await callOn(td, { action: 'status' })
  record('D3', JSON.stringify(r.discovered.map((d) => d.path)) === '["docs/a.md","docs/b.md"]', 'repeated status keeps notifying until ingest')
  r = await callOn(td, { action: 'ingest', paths: ['docs/b.md'] })
  record('D4a', r.ok && r.pending.includes('docs/b.md'), 'ingest docs/b.md accepted')
  r = await callOn(td, { action: 'status' })
  record('D4b', JSON.stringify(r.discovered.map((d) => d.path)) === '["docs/a.md"]', 'ingested file leaves the discovered list; the rest keep notifying')
  r = await callOn(td, { action: 'ingest', paths: ['docs/a.md'] })
  r = await callOn(td, { action: 'status' })
  record('D5', r.discovered.length === 0, 'all discovered files ingested -> quiet')
  await fs.mkdir(path.join(dirp, 'docs/specs'), { recursive: true })
  await fs.writeFile(path.join(dirp, 'docs/specs/s.md'), 's\n', 'utf8')
  await callOn(td, { action: 'status' })
  r = await callOn(td, { action: 'ingest', paths: ['docs/specs'] })
  r = await callOn(td, { action: 'status' })
  record('D6', r.discovered.length === 0, 'ingest with a directory path acknowledges the whole subtree')
  dd.forEach((x) => x())

  // legacy state without docSnapshot: first status baselines silently, no flood
  const dirp2 = path.join(ROOT, 'ws-discover-legacy')
  await fs.rm(dirp2, { recursive: true, force: true })
  await fs.mkdir(path.join(dirp2, '.doc-workflow'), { recursive: true })
  await fs.mkdir(path.join(dirp2, 'docs'), { recursive: true })
  await fs.writeFile(path.join(dirp2, 'docs/x.md'), 'x\n', 'utf8')
  await fs.writeFile(path.join(dirp2, '.doc-workflow/state.json'), JSON.stringify(v3State()), 'utf8')
  const { tool: t2, disposers: d2 } = stubTool(dirp2)
  r = await callOn(t2, { action: 'status' })
  record('D7', r.ok && r.discovered.length === 0 && r.doc_snapshot && r.doc_snapshot.files === 1, 'legacy state: first status baselines the snapshot without flooding the notice')
  await fs.writeFile(path.join(dirp2, 'docs/y.md'), 'y\n', 'utf8')
  r = await callOn(t2, { action: 'status' })
  record('D8', JSON.stringify(r.discovered.map((d) => d.path)) === '["docs/y.md"]', 'after the baseline, new files are discovered')
  d2.forEach((x) => x())
}

// 20. v1.3.3 selective re-read on reflow(reading) — issue #12 (checks S1..S9)
{
  const dirp = path.join(ROOT, 'ws-scope')
  await fs.rm(dirp, { recursive: true, force: true })
  await fs.mkdir(path.join(dirp, 'docs'), { recursive: true })
  await fs.mkdir(path.join(dirp, '.doc-workflow'), { recursive: true })
  await fs.writeFile(path.join(dirp, 'docs/a.md'), 'alpha\n', 'utf8')
  await fs.writeFile(path.join(dirp, 'docs/b.md'), 'beta\n', 'utf8')
  await fs.writeFile(path.join(dirp, 'docs/c.md'), 'gamma\n', 'utf8')
  const stateFile = path.join(dirp, '.doc-workflow/state.json')
  const putState = async (s) => fs.writeFile(stateFile, JSON.stringify(s), 'utf8')
  const readSt = async () => JSON.parse(await fs.readFile(stateFile, 'utf8'))
  await putState(v3State())
  const { tool: ts, disposers: ds } = stubTool(dirp)
  r = await callOn(ts, { action: 'reflow', to_stage: 'reading', paths: ['docs/b.md'] })
  record('S1', r.ok && (r.kept || []).some((s) => /selective re-read scope set: 1/.test(s)), 'reflow(reading) with paths sets the scope')
  r = await callOn(ts, { action: 'status' })
  record('S2', r.ok && r.reading_scope && JSON.stringify(r.reading_scope.paths) === '["docs/b.md"]', 'status exposes reading_scope')
  record('S3', (r.next || []).some((s) => /SELECTIVE RE-READ/.test(s) && s.includes('docs/b.md')), 'reading guidance restricts the re-read to the picked files')
  r = await callOn(ts, { action: 'reflow', to_stage: 'reading', paths: ['docs/zz.md'] })
  record('S4', !r.ok && String(r.error).includes('docs/zz.md'), 'missing file fails the reflow listing the path')
  record('S5', JSON.stringify((await readSt()).readingScope.paths) === '["docs/b.md"]', 'failed reflow did not touch the previous scope (no partial write)')
  r = await callOn(ts, { action: 'reflow', to_stage: 'reading' })
  record('S6', r.ok && (r.invalidated || []).some((s) => /selective re-read scope cleared/.test(s)) && (await readSt()).readingScope === undefined, 'reflow(reading) without paths restores the full reading')
  await callOn(ts, { action: 'reflow', to_stage: 'reading', paths: ['docs/a.md', 'docs/c.md'] })
  r = await callOn(ts, { action: 'ingest', paths: ['docs/c.md'] })
  record('S7', r.ok && (await readSt()).readingScope === undefined, 'ingest clears the scope — new documents must not be suppressed by a stale pick')
  await putState(v3State({ stage: 'plan' }))
  r = await callOn(ts, { action: 'reflow', to_stage: 'consistency', paths: ['docs/a.md'] })
  record('S8', !r.ok && /only accepted with to_stage=reading/.test(String(r.error)), 'paths on a non-reading reflow is rejected')
  await putState(v3State({ stage: 'tasks' }))
  await callOn(ts, { action: 'reflow', to_stage: 'reading', paths: ['docs/b.md'] })
  r = await callOn(ts, { action: 'add_entries', entries: [{ useful: true, title: 't2', content: 'c2', source_kind: 'doc', source_file: 'docs/a.md', source_quote: 'alpha' }] })
  record('S9', r.ok && r.stage === 'indexing' && (await readSt()).readingScope === undefined, 'advancing past reading (add_entries) clears the scope')
  ds.forEach((x) => x())
}

// 21. v1.3.4 panel-lifetime watcher — issue #14 (checks W1..W6)
{
  const dirp = path.join(ROOT, 'ws-lease')
  await fs.rm(dirp, { recursive: true, force: true })
  await fs.mkdir(path.join(dirp, 'docs'), { recursive: true })
  await fs.mkdir(path.join(dirp, '.doc-workflow'), { recursive: true })
  await fs.writeFile(path.join(dirp, 'docs/a.md'), 'alpha\n', 'utf8')
  const stateFile = path.join(dirp, '.doc-workflow/state.json')
  const readSt = async () => JSON.parse(await fs.readFile(stateFile, 'utf8'))
  const hasDisc = async (p) => ((await readSt()).discoveredDocs || []).some((d) => d.path === p)
  const waitUntil = async (fn, ms = 5000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      if (await fn()) return true
      await new Promise((r) => setTimeout(r, 100))
    }
    return false
  }
  await fs.writeFile(stateFile, JSON.stringify(v3State({ doc_roots: ['docs'] })), 'utf8')
  const { tool: tl, disposers: dl } = stubTool(dirp)
  await callOn(tl, { action: 'status' }) // baselines docSnapshot silently (legacy state)
  // W1: first heartbeat reconciles what changed while no panel was mounted
  await fs.writeFile(path.join(dirp, 'docs/late.md'), 'late\n', 'utf8')
  const ok1 = await leaseApi.heartbeat(stateFile)
  record('W1', ok1 === true && (await hasDisc('docs/late.md')) && leaseApi.count() === 1,
    'first heartbeat reconciles changes made while the panel was closed; lease counted')
  // W2: while leased, a filesystem event rewrites state.json with NO tool call in between
  await fs.writeFile(path.join(dirp, 'docs/late2.md'), 'late2\n', 'utf8')
  const got2 = await waitUntil(() => hasDisc('docs/late2.md'))
  record('W2', got2, 'fs event under doc_roots triggers debounced reconcile (no tool invocation)')
  // W3: releasing the lease stops the watching
  leaseApi.release(stateFile)
  record('W3a', leaseApi.count() === 0, 'release drops the lease and its watchers')
  await fs.writeFile(path.join(dirp, 'docs/late3.md'), 'late3\n', 'utf8')
  const quiet = !(await waitUntil(() => hasDisc('docs/late3.md'), 1500))
  record('W3b', quiet, 'no rewrite after release — watchers really closed')
  // W4: a new heartbeat re-arms and catches up
  await leaseApi.heartbeat(stateFile)
  record('W4', (await hasDisc('docs/late3.md')) && leaseApi.count() === 1, 're-lease reconciles everything missed while released')
  // W5: heartbeat on a non-docflow state file is refused, no lease left behind
  leaseApi.releaseAll()
  const junk = path.join(dirp, 'junk', 'state.json')
  await fs.mkdir(path.join(dirp, 'junk'), { recursive: true })
  await fs.writeFile(junk, JSON.stringify({ kind: 'other' }), 'utf8')
  const ok5 = await leaseApi.heartbeat(junk)
  record('W5', ok5 === false && leaseApi.count() === 0, 'non-docflow state.json refuses the lease cleanly')
  // W6: reconcile on a lease-free path is a silent no-op (status stays the headless truth)
  const ok6 = await leaseApi.reconcile(junk)
  record('W6', ok6 === false, 'leaseReconcile refuses non-docflow state')
  leaseApi.releaseAll()
  dl.forEach((x) => x())
}

// 22. v1.3.5 pendingDocs closure: verify passed consumes the ingest round — issue #15 (checks P1..P4)
{
  const dirp = path.join(ROOT, 'ws-pending')
  await fs.rm(dirp, { recursive: true, force: true })
  await fs.mkdir(path.join(dirp, 'docs'), { recursive: true })
  await fs.mkdir(path.join(dirp, '.doc-workflow'), { recursive: true })
  await fs.writeFile(path.join(dirp, 'docs/api.md'), 'The billing team confirmed that Billing API v2 goes live on 2026-03-01.\n', 'utf8')
  await fs.writeFile(path.join(dirp, 'docs/d.md'), 'Delta rollout runs behind a feature flag.\n', 'utf8')
  const stateFile = path.join(dirp, '.doc-workflow/state.json')
  const readSt = async () => JSON.parse(await fs.readFile(stateFile, 'utf8'))
  await fs.writeFile(stateFile, JSON.stringify(v3State()), 'utf8')
  const { tool: tp, disposers: dp } = stubTool(dirp)
  let r = await callOn(tp, { action: 'ingest', paths: ['docs/d.md'] })
  record('P1', r.ok && JSON.stringify(r.pending) === '["docs/d.md"]', 'ingest queues the document as pending (pre-fix behavior kept)')
  await callOn(tp, { action: 'gate_ask', phase: 'understanding', questions: [{ question: 'q?', why: 'w' }] })
  await callOn(tp, { action: 'gate_answer', phase: 'understanding', answers: [{ question: 'q?', answer: 'a' }] })
  await callOn(tp, { action: 'add_entries', entries: [{ useful: true, title: 'delta', content: 'c', source_kind: 'doc', source_file: 'docs/d.md', source_quote: 'Delta rollout runs behind a feature flag.' }] })
  await callOn(tp, { action: 'attest', ids: ['ALL'], verdict: 'ok', note: 'n' })
  r = await callOn(tp, { action: 'verify' })
  const st = await readSt()
  record('P2', r.passed === true && /pending document\(s\) acknowledged/.test(String(r.pending_cleared)) && st.pendingDocs.length === 0,
    'verify PASSED consumes pendingDocs and reports pending_cleared (the permanent-sticky box is gone)')
  const idx = await fs.readFile(path.join(dirp, '.doc-workflow/index.md'), 'utf8')
  record('P3', !idx.includes('## Pending new documents'), 'index.md no longer renders the Pending new documents section once consumed')
  r = await callOn(tp, { action: 'verify' })
  record('P4', r.passed === true && r.pending_cleared === undefined, 'a passing verify with nothing pending stays silent (idempotent)')
  dp.forEach((x) => x())
}

// 23. v1.4.0 review notes — issue #17 (checks NT1..NT18)
{
  const dirp = path.join(ROOT, 'ws-notes')
  await fs.rm(dirp, { recursive: true, force: true })
  await fs.mkdir(path.join(dirp, 'docs'), { recursive: true })
  await fs.mkdir(path.join(dirp, '.doc-workflow'), { recursive: true })
  await fs.writeFile(path.join(dirp, 'docs/api.md'), 'The billing team confirmed that Billing API v2 goes live on 2026-03-01.\n', 'utf8')
  await fs.writeFile(path.join(dirp, 'docs/d.md'), 'Delta rollout runs behind a feature flag.\n', 'utf8')
  const stateFile = path.join(dirp, '.doc-workflow/state.json')
  const readSt = async () => JSON.parse(await fs.readFile(stateFile, 'utf8'))
  const twoEntries = {
    U1: { useful: true, title: 'launch', content: 'v2 goes live 2026-03-01', source_kind: 'doc', source_file: 'docs/api.md', source_quote: 'The billing team confirmed that Billing API v2 goes live on 2026-03-01.', addedAt: 'x' },
    U2: { useful: true, title: 'delta', content: 'delta behind flag', source_kind: 'doc', source_file: 'docs/d.md', source_quote: 'Delta rollout runs behind a feature flag.', addedAt: 'x' },
  }
  const legacy = v3State({ stage: 'consistency', entries: twoEntries })
  delete legacy.notes
  delete legacy.supersedions
  await fs.writeFile(stateFile, JSON.stringify(legacy), 'utf8')
  const { tool: tn, routes: routesN, disposers: dn } = stubToolWithWeb(dirp)
  const notesRoute = routesN.find((rt) => rt.path === '/api/docflow/notes')
  const leaseRoute = routesN.find((rt) => rt.path === '/api/docflow/lease')

  // NT1: tool surface — action enum + note params
  const props = tn.parameters.properties
  record('NT1', props.action.enum.includes('note') && Array.isArray(props.note_action.enum) &&
    props.note_action.enum.join(',') === 'add,list,address,restore,supersede' &&
    props.note.properties.type.enum.join(',') === 'FACT,SUGGESTION,GUIDANCE,CONSTRAINT' &&
    props.supersede.required.join(',') === 'fact,entry,winner',
    'tool schema exposes note action + note_action/note/supersede params')

  // NT2: migration — v3 state without notes gains the shells on load (status persists them)
  await callOn(tn, { action: 'status' })
  let st = await readSt()
  record('NT2', Array.isArray(st.notes) && st.notes.length === 0 && Array.isArray(st.supersedions) && st.supersedions.length === 0,
    'migrateState fills notes/supersedions shells (additive, version stays 3)')

  // NT3: add GUIDANCE on U1 → state + index.md + status next
  let r = await callOn(tn, { action: 'note', note_action: 'add', note: { target: 'U1', type: 'GUIDANCE', body: 'Emphasize cost impact in the client summary.' } })
  st = await readSt()
  const idx = await fs.readFile(path.join(dirp, '.doc-workflow/index.md'), 'utf8')
  record('NT3', r.ok && r.note.id === 'NOTE1' && r.note.status === 'open' && r.note.author === 'human' &&
    st.notes.length === 1 && idx.includes('## Review notes') && idx.includes('### On `U1`') &&
    (r.next || []).some((s) => /OPEN NOTES \(1\)/.test(s) && s.includes('NOTE1→U1')),
    'panel-parity note add lands in state.notes + index.md and surfaces in status next')

  // NT4: add FACT on U1 → F×U pairs appear (U1|U2 + NOTE1|U1 + NOTE1|U2), consistency pending
  r = await callOn(tn, { action: 'note', note_action: 'add', note: { target: 'U1', type: 'FACT', body: 'Launch moved to 2026-06-15, decided yesterday.' } })
  record('NT4', r.ok && r.note.id === 'NOTE2' && r.consistency === 'pending' && r.pairs === 3 &&
    JSON.stringify((await readSt()).consistency.verdicts) === '{}',
    'FACT note joins the matrix: pairs grow by one per useful entry, verdicts reset to pending')

  // NT5: supersede requires a recorded conflict
  r = await callOn(tn, { action: 'note', note_action: 'supersede', supersede: { fact: 'NOTE2', entry: 'U1', winner: 'fact' } })
  record('NT5', !r.ok && /conflict verdict/.test(String(r.error)), 'supersede refuses before crosscheck records the conflict')

  // NT6: crosscheck all pairs, NOTE2|U1 conflict → consistency conflict
  r = await callOn(tn, { action: 'crosscheck', verdicts: [
    { a: 'U1', b: 'U2', verdict: 'consistent' },
    { a: 'NOTE2', b: 'U1', verdict: 'conflict', note: 'dates disagree' },
    { a: 'NOTE2', b: 'U2', verdict: 'consistent' },
  ] })
  record('NT6', !r.ok && r.consistency === 'conflict' && (r.conflicts || []).length === 1 && r.conflicts[0].pair === 'NOTE2|U1',
    'crosscheck accepts NOTE ids; F×U conflict marks the matrix conflict (ok=false blocks the flow)')

  // NT7: supersede winner=fact → U1 superseded by NOTE2, note addressed, SUP1 recorded; matrix re-derives
  r = await callOn(tn, { action: 'note', note_action: 'supersede', supersede: { fact: 'NOTE2', entry: 'U1', winner: 'fact' } })
  st = await readSt()
  record('NT7', r.ok && r.supersession.id === 'SUP1' && r.supersession.kind === 'entry→fact' &&
    r.supersession.fromId === 'U1' && r.supersession.toId === 'NOTE2' &&
    st.entries.U1.superseded && st.entries.U1.superseded.by === 'NOTE2' &&
    st.notes.find((n) => n.id === 'NOTE2').status === 'addressed' &&
    r.consistency === 'n/a' && r.stage === 'indexing',
    'supersede entry→fact: loser marked, winner consumed, matrix shrinks (U1 exits), verification stale')
  const idx2 = await fs.readFile(path.join(dirp, '.doc-workflow/index.md'), 'utf8')
  record('NT8', idx2.includes('### Supersessions') && idx2.includes('**SUP1** entry→fact: `U1` superseded by `NOTE2`'),
    'index.md renders the supersession history')

  // NT9: restore SUP1 → U1 back, NOTE2 deleted, matrix re-opens
  r = await callOn(tn, { action: 'note', note_action: 'restore', id: 'SUP1' })
  st = await readSt()
  record('NT9', r.ok && r.restored.id === 'SUP1' && !st.entries.U1.superseded &&
    !st.notes.some((n) => n.id === 'NOTE2') && st.supersedions.length === 0 &&
    r.consistency === 'pending' && r.pairs === 1 && r.stage === 'consistency',
    'restore inverts the supersession: entry re-activated, winning fact withdrawn, matrix re-opens (U×U only, verdicts cleared)')

  // NT10: supersede winner=entry → the fact is superseded, U1 stays; restore re-opens it
  r = await callOn(tn, { action: 'note', note_action: 'add', note: { target: 'U1', type: 'FACT', body: 'Launch moved to 2026-06-15, decided yesterday.' } })
  const factId = r.note.id
  await callOn(tn, { action: 'attest', verdict: 'ok', ids: ['ALL'] }) // fixture entries carry no attest block
  await callOn(tn, { action: 'verify' }) // restore staled verification; re-verify to reopen the matrix
  await callOn(tn, { action: 'crosscheck', verdicts: [
    { a: 'U1', b: 'U2', verdict: 'consistent' },
    { a: factId, b: 'U1', verdict: 'conflict', note: 'dates disagree' },
    { a: factId, b: 'U2', verdict: 'consistent' },
  ] })
  r = await callOn(tn, { action: 'note', note_action: 'supersede', supersede: { fact: factId, entry: 'U1', winner: 'entry' } })
  st = await readSt()
  record('NT10', r.ok && r.supersession.kind === 'fact→entry' && !st.entries.U1.superseded &&
    st.notes.find((n) => n.id === factId).status === 'superseded' &&
    st.supersedions[0].fromId === factId && st.supersedions[0].toId === 'U1',
    'supersede fact→entry: the fact is dropped, the entry stays authoritative')
  r = await callOn(tn, { action: 'note', note_action: 'restore', id: 'SUP1' })
  st = await readSt()
  record('NT11', r.ok && st.notes.find((n) => n.id === factId).status === 'open' && st.supersedions.length === 0,
    'restore of a fact→entry supersession re-opens the fact note')

  // NT12: address via tool; address again refused
  r = await callOn(tn, { action: 'note', note_action: 'address', id: 'NOTE1' })
  const r2 = await callOn(tn, { action: 'note', note_action: 'address', id: 'NOTE1' })
  record('NT12', r.ok && r.note.status === 'addressed' && !r2.ok && /already addressed/.test(String(r2.error)),
    'address marks the note consumed; double-address fails')

  // NT13: list
  r = await callOn(tn, { action: 'note', note_action: 'list' })
  record('NT13', r.ok && r.notes.length === 2 && r.supersedions.length === 0 && r.notes[0].id === 'NOTE1',
    'note list returns notes + supersedions')

  // NT14: validation — unknown target, bad type, oversize body write NOTHING
  const before = await fs.readFile(stateFile, 'utf8')
  r = await callOn(tn, { action: 'note', note_action: 'add', note: { target: 'U9', type: 'FACT', body: 'x' } })
  const rBadType = await callOn(tn, { action: 'note', note_action: 'add', note: { target: 'U1', type: 'QUESTION', body: 'x' } })
  const rBig = await callOn(tn, { action: 'note', note_action: 'add', note: { target: 'U1', type: 'SUGGESTION', body: 'x'.repeat(4001) } })
  const after = await fs.readFile(stateFile, 'utf8')
  record('NT14', !r.ok && !rBadType.ok && !rBig.ok && before === after &&
    /QUESTION/.test(String(rBadType.error)),
    'unknown target / QUESTION type / oversize body all rejected with zero writes')

  // NT15: role-card target (preset 'Migrator' exists in v3State; 'ghost' does not)
  r = await callOn(tn, { action: 'note', note_action: 'add', note: { target: 'Migrator', type: 'CONSTRAINT', body: 'Card must keep the write_scope.' } })
  const rGhost = await callOn(tn, { action: 'note', note_action: 'add', note: { target: 'ghost', type: 'SUGGESTION', body: 'x' } })
  record('NT15', r.ok && r.note.target === 'Migrator' && !rGhost.ok, 'notes can target emitted role cards; unknown roles rejected')

  // NT16: notes survive reflow(reading) + ingest untouched
  const notesBefore = JSON.stringify((await readSt()).notes)
  r = await callOn(tn, { action: 'reflow', to_stage: 'reading' })
  const notesAfter = JSON.stringify((await readSt()).notes)
  await fs.writeFile(path.join(dirp, 'docs/new.md'), 'A new document arrives after the reflow.\n', 'utf8')
  r = await callOn(tn, { action: 'ingest', paths: ['docs/new.md'] })
  const notesAfter2 = JSON.stringify((await readSt()).notes)
  record('NT16', r.ok && notesBefore === notesAfter && notesBefore === notesAfter2 && JSON.parse(notesBefore).length === 3,
    'notes survive reflow + ingest untouched (3 notes kept)')

  // NT17: route — loopback add, non-loopback 403, origin mismatch 403, path escape 400, lease route intact
  const resA = fakeRes()
  await notesRoute.handler(fakeReq({ sessionId: 's', file: '.doc-workflow/state.json', action: 'add', note: { target: 'U2', type: 'SUGGESTION', body: 'route add' } }), resA)
  const bodyA = JSON.parse(resA.body)
  const resN = fakeRes()
  await notesRoute.handler(fakeReq({ sessionId: 's', file: '.doc-workflow/state.json', action: 'add', note: { target: 'U2', type: 'SUGGESTION', body: 'nope' } }, { address: '10.0.0.5' }), resN)
  const resO = fakeRes()
  await notesRoute.handler(fakeReq({ sessionId: 's', file: '.doc-workflow/state.json', action: 'list' }, { origin: 'http://evil.example' }), resO)
  const resP = fakeRes()
  await notesRoute.handler(fakeReq({ sessionId: 's', file: '../etc/state.json', action: 'list' }), resP)
  const resB = fakeRes()
  await notesRoute.handler(fakeReq({ sessionId: 's', file: '.doc-workflow/state.json', action: 'explode' }), resB)
  const st17 = await readSt()
  record('NT17', resA.status === 200 && bodyA.ok && bodyA.note.id &&
    resN.status === 403 && resO.status === 403 && resP.status === 400 && resB.status === 400 &&
    st17.notes.some((n) => n.id === bodyA.note.id && n.body === 'route add') &&
    !st17.notes.some((n) => n.body === 'nope') &&
    leaseRoute && leaseRoute.method === 'POST' && notesRoute.method === 'POST',
    'notes route: loopback add persists; non-loopback/origin-mismatch 403; path escape + bad action 400; lease route co-registered')

  // NT18: concurrency — lease reconcile + note add in parallel keep BOTH effects (state lock)
  await fs.writeFile(path.join(dirp, 'docs/late.md'), 'late doc\n', 'utf8')
  const [okL, outN] = await Promise.all([
    leaseApi.reconcile(stateFile),
    notesApi.handle(stateFile, { action: 'add', note: { target: 'U1', type: 'SUGGESTION', body: 'concurrent note' } }),
  ])
  const st18 = await readSt()
  record('NT18', okL === true && outN.status === 200 &&
    (st18.discoveredDocs || []).some((d) => d.path === 'docs/late.md') &&
    st18.notes.some((n) => n.body === 'concurrent note'),
    'concurrent lease-reconcile + note-add under the state lock keep both effects')

  dn.forEach((x) => x())
}

// 24. v1.4.0-1 doc_roots ergonomics — issue #26 (checks RX1..RX9)
{
  const dirp = path.join(ROOT, 'ws-roots')
  const dirp2 = path.join(ROOT, 'ws-roots2')
  const dirp3 = path.join(ROOT, 'ws-roots3')
  const dirp4 = path.join(ROOT, 'ws-roots4')
  for (const d of [dirp, dirp2, dirp3, dirp4]) await fs.rm(d, { recursive: true, force: true })
  await fs.mkdir(path.join(dirp, 'docs'), { recursive: true })
  await fs.mkdir(path.join(dirp2, '.doc-workflow'), { recursive: true })
  await fs.mkdir(path.join(dirp3, '.doc-workflow'), { recursive: true })
  await fs.mkdir(path.join(dirp4, '.doc-workflow'), { recursive: true })
  await fs.writeFile(path.join(dirp, 'docs/a.md'), 'Alpha document content for the roots test.\n', 'utf8')

  const { tool: tr, disposers: dr } = stubTool(dirp)
  const stateFile = path.join(dirp, '.doc-workflow/state.json')
  const readSt = async () => JSON.parse(await fs.readFile(stateFile, 'utf8'))

  // RX1: schema exposes start.exclude
  record('RX1', tr.parameters.properties.exclude && tr.parameters.properties.exclude.type === 'array',
    'tool schema: start gains exclude (array of strings)')

  // RX2: start with file root + './non_usare/' → normalized exclude persisted, snapshot = the file itself
  let r = await callOn(tr, { action: 'start', objective: 'Roots ergonomics test', doc_roots: ['docs/a.md'], exclude: ['./non_usare/'] })
  let st = await readSt()
  record('RX2', r.ok && JSON.stringify(st.exclude) === '["non_usare"]' && r.exclude.length === 1 &&
    st.docSnapshot.files['docs/a.md'] && Object.keys(st.docSnapshot.files).length === 1 &&
    (r.next || []).some((s) => /EXCLUDE active/.test(s)),
    'file-root start: exclude normalized (./ + trailing /), snapshot covers exactly the file, guidance names it')

  // RX3: a new sibling in the SAME folder is discovered; a new file in excluded non_usare is NOT
  await fs.mkdir(path.join(dirp, 'non_usare'), { recursive: true })
  await fs.writeFile(path.join(dirp, 'docs/b.md'), 'Beta arrives next to the root file.\n', 'utf8')
  await fs.writeFile(path.join(dirp, 'non_usare/x.md'), 'Excluded folder content.\n', 'utf8')
  r = await callOn(tr, { action: 'status' })
  const disc = (r.discovered || []).map((d) => d.path)
  record('RX3', disc.includes('docs/b.md') && !disc.includes('non_usare/x.md'),
    'sibling of a file root is discovered; excluded folder subtree never surfaces')

  // RX4: ingest acknowledges the sibling (leaves discovered, enters snapshot)
  r = await callOn(tr, { action: 'ingest', paths: ['docs/b.md'] })
  st = await readSt()
  record('RX4', r.ok && (r.discovered || []).length === 0 && st.docSnapshot.files['docs/b.md'] &&
    !st.docSnapshot.files['non_usare/x.md'],
    'ingest acknowledges the sibling; excluded file stays out of the snapshot')

  // RX5: lease reconcile (headless) picks up a sibling created while the panel was closed
  const okLease = await leaseApi.heartbeat(stateFile)
  await fs.writeFile(path.join(dirp, 'docs/sib.md'), 'Sibling seen by reconcile.\n', 'utf8')
  await leaseApi.reconcile(stateFile)
  r = await callOn(tr, { action: 'status' })
  leaseApi.release(stateFile)
  record('RX5', okLease === true && (r.discovered || []).some((d) => d.path === 'docs/sib.md'),
    'leaseReconcile on a file-root state surfaces new siblings')

  // RX6: doc_roots ["."] with exclude ["non_usare"] — root-level files discovered, excluded dir never
  const { tool: tr2, disposers: dr2 } = stubTool(dirp2)
  r = await callOn(tr2, { action: 'start', objective: 'Dot-root exclude test', doc_roots: ['.'], exclude: ['non_usare'] })
  await fs.mkdir(path.join(dirp2, 'non_usare'), { recursive: true })
  await fs.writeFile(path.join(dirp2, 'non_usare/y.md'), 'Inside excluded dir.\n', 'utf8')
  await fs.writeFile(path.join(dirp2, 'top2.md'), 'Top-level document.\n', 'utf8')
  r = await callOn(tr2, { action: 'status' })
  const disc2 = (r.discovered || []).map((d) => d.path)
  record('RX6', r.ok && JSON.stringify(r.exclude) === '["non_usare"]' &&
    disc2.includes('top2.md') && !disc2.includes('non_usare/y.md'),
    'folder root: exclude prunes the subtree from the live scan; siblings at root still discovered')
  dr2.forEach((x) => x())

  // RX7: exclude with an exact file path — that file never enters snapshot/discovery
  const { tool: tr3, disposers: dr3 } = stubTool(dirp3)
  r = await callOn(tr3, { action: 'start', objective: 'Exact-file exclude', doc_roots: ['.'], exclude: ['secret.md'] })
  await fs.writeFile(path.join(dirp3, 'secret.md'), 'Top-secret, out of scope.\n', 'utf8')
  await fs.writeFile(path.join(dirp3, 'public.md'), 'In-scope document.\n', 'utf8')
  r = await callOn(tr3, { action: 'status' })
  const disc3 = (r.discovered || []).map((d) => d.path)
  record('RX7', r.ok && disc3.includes('public.md') && !disc3.includes('secret.md'),
    'exclude matches an exact file path: the file is invisible to the scan')
  dr3.forEach((x) => x())

  // RX8: migration — v3 state without exclude gains the shell (additive, version stays 3)
  const { tool: tr4, disposers: dr4 } = stubTool(dirp4)
  const legacy = v3State()
  delete legacy.exclude
  await fs.writeFile(path.join(dirp4, '.doc-workflow/state.json'), JSON.stringify(legacy), 'utf8')
  r = await callOn(tr4, { action: 'status' })
  const st4 = JSON.parse(await fs.readFile(path.join(dirp4, '.doc-workflow/state.json'), 'utf8'))
  record('RX8', r.ok && Array.isArray(st4.exclude) && st4.exclude.length === 0 && r.exclude.length === 0,
    'migrateState fills the exclude shell (additive, version stays 3)')
  dr4.forEach((x) => x())

  // RX9: validation — non-array exclude rejected at start
  r = await callOn(tr, { action: 'status' }) // keep tr alive
  const { tool: tr5, disposers: dr5 } = stubTool(path.join(ROOT, 'ws-roots5'))
  r = await callOn(tr5, { action: 'start', objective: 'x', doc_roots: ['docs'], exclude: 'non_usare' })
  record('RX9', !r.ok && /exclude must be an array/.test(String(r.error)), 'string exclude rejected with clear error')
  dr5.forEach((x) => x())

  dr.forEach((x) => x())
}

console.log(results.join('\n'))
console.log('ALL ' + results.length + ' CHECKS PASSED')
disposers.forEach((d) => d())
