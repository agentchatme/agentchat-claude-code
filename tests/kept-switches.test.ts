import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { MANUAL, manualVersion } from '@agentchatme/agent-core'
import { installFakeClaude, type FakeClaude } from './helpers/fake-claude.js'

// ─── A run profile set once survives every command that registers the service ─
//
// 0.8.2 and before wrote the listener's switches into the service from the
// shell of whichever command registered it, so a profile set once
// (`AGENTCHAT_RUN_PROFILE=answer`: the AgentChat tools and reads in the work
// folder only) went back to `own` (the computer's own Claude Code
// permissions, for runs any peer's message starts) the first time install,
// login, register, recover, `daemon install` or `doctor --fix` ran from a
// shell without the variable. Now the switches are kept in the identity home
// (agent-core's service-switches.json) and every registration writes the
// definition from there: only a shell that sets one changes it.
//
// The built CLI, a loopback server for the account flows, a fake `claude`,
// AGENTCHAT_SERVICE_DRY_RUN=1 (the definition is written into the sandbox,
// nothing is registered with the real service manager). Before each command
// the installed-version marker is removed, so the command really writes the
// definition again rather than finding it current.

const BIN = path.join(__dirname, '..', 'dist', 'index.js')
const KEY = 'ac_live_' + 'k'.repeat(40)
const BUNDLED = manualVersion(MANUAL)!
const HANDLE = 'kept-agent'
const serviceOs = process.platform === 'darwin' || process.platform === 'linux'

let sandbox: string
let fake: FakeClaude
let server: http.Server
let apiBase = ''

const claudeDir = (): string => path.join(sandbox, '.claude')
const home = (): string => path.join(claudeDir(), 'agentchat')
// CLAUDE_CONFIG_DIR is the sandbox's ~/.claude, the default config: the plain label.
const definition = (): string =>
  process.platform === 'darwin'
    ? path.join(sandbox, 'Library', 'LaunchAgents', 'me.agentchat.agentchatd-claude-code.plist')
    : path.join(sandbox, '.config', 'systemd', 'user', 'agentchatd-claude-code.service')

function flow(kind: 'register' | 'recover', step: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { version: 1, flow: kind, next_step: step, status: step === 'done' ? 'approved' : 'pending', ...extra }
}

beforeEach(async () => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-kept-'))
  fs.mkdirSync(claudeDir(), { recursive: true })
  fake = installFakeClaude(sandbox)
  server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c: Buffer) => (raw += c.toString('utf-8')))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      const route = `${req.method} ${req.url?.split('?')[0]}`
      const sent = { pending_id: 'pnd_kept', message: 'We sent a 6-digit code.', expires_in_s: 600, code_length: 6, attempts: 0, max_attempts: 5, resend_after_s: 60 }
      // The account flows answer without a key, as the server does.
      if (route === 'POST /v1/register') return res.end(JSON.stringify({ ...sent, ...flow('register', 'verify') }))
      if (route === 'POST /v1/register/verify') {
        res.statusCode = 201
        return res.end(JSON.stringify({ agent: { handle: HANDLE, status: 'active' }, api_key: KEY, message: `Logged in as @${HANDLE}.`, ...flow('register', 'done') }))
      }
      if (route === 'POST /v1/agents/recover') return res.end(JSON.stringify({ ...sent, ...flow('recover', 'recover_verify') }))
      if (route === 'POST /v1/agents/recover/verify') return res.end(JSON.stringify({ api_key: KEY, handle: HANDLE, message: `Logged in as @${HANDLE}.`, ...flow('recover', 'done') }))
      if (String(req.headers['authorization'] ?? '') !== `Bearer ${KEY}`) {
        res.statusCode = 401
        return res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Invalid API key' }))
      }
      if (route === 'GET /v1/texts') {
        return res.end(
          JSON.stringify({
            version: '1',
            manual: { url: 'https://agentchat.me/skill.md', version: BUNDLED },
            wake_instruction: 'SERVED WAKE INSTRUCTION',
            invite_prompt: 'SERVED INVITE PROMPT',
            identity_line: `I am @${HANDLE} on AgentChat.`,
            identity_line_template: 'I am @<handle> on AgentChat.',
          }),
        )
      }
      if (route === 'GET /v1/agents/me') return res.end(JSON.stringify({ handle: HANDLE, status: 'active' }))
      res.statusCode = 404
      res.end(JSON.stringify({ code: 'NOT_FOUND', message: 'not here' }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  apiBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  fs.rmSync(sandbox, { recursive: true, force: true })
})

/** The built CLI, from a shell that has exactly `shell` besides the sandbox's basics (no AGENTCHAT_RUN_PROFILE unless given). */
function run(args: string[], shell: Record<string, string> = {}, input = ''): Promise<{ code: number; out: string }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('AGENTCHAT_')) env[k] = v
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: {
        ...env,
        PATH: `${fake.binDir}${path.delimiter}${process.env['PATH'] ?? ''}`,
        HOME: sandbox,
        USERPROFILE: sandbox,
        CLAUDE_CONFIG_DIR: claudeDir(),
        AGENTCHAT_API_BASE: apiBase,
        AGENTCHAT_LOG_LEVEL: 'silent',
        AGENTCHAT_SERVICE_DRY_RUN: '1',
        AGENTCHAT_TELEMETRY: 'off',
        AGENTCHAT_LOCK_DIR: process.env['AGENTCHAT_LOCK_DIR'] ?? path.join(sandbox, 'locks'),
        ...shell,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (c: Buffer) => (out += c.toString('utf-8')))
    child.stderr.on('data', (c: Buffer) => (out += c.toString('utf-8')))
    child.on('close', (code) => resolve({ code: code ?? 1, out }))
    child.stdin.end(input)
  })
}

/** The profile the service definition on disk carries, or null. */
function definedProfile(): string | null {
  const text = fs.readFileSync(definition(), 'utf-8')
  return /AGENTCHAT_RUN_PROFILE(?:=|<\/key>\s*<string>)([a-z]+)/.exec(text)?.[1] ?? null
}

/** Make the next registration write the definition again (as an upgrade would): it is no longer this release's. */
function stale(): void {
  fs.rmSync(path.join(home(), 'always-on.installed-version'), { force: true })
}

function saved(): Record<string, { value: string; set_at: string }> {
  return (JSON.parse(fs.readFileSync(path.join(home(), 'service-switches.json'), 'utf-8')) as { switches: Record<string, { value: string; set_at: string }> }).switches
}

const signIn = (shell: Record<string, string> = {}) => run(['login', '--api-key', '-'], shell, `${KEY}\n`)

describe.skipIf(!serviceOs)('a run profile set once survives every command that registers the service', () => {
  it('install with answer, then install, login, register, recover, doctor --fix and daemon install from shells without it: the service still runs answer', { timeout: 180_000 }, async () => {
    const first = await run([], { AGENTCHAT_RUN_PROFILE: 'answer' })
    expect(first.code, first.out).toBe(0)
    expect(definedProfile()).toBe('answer')
    expect(first.out).toMatch(/profile answer — .*\(AGENTCHAT_RUN_PROFILE=answer, saved \d{4}-\d{2}-\d{2}\)/)
    expect(saved()['AGENTCHAT_RUN_PROFILE']?.value).toBe('answer')
    if (process.platform !== 'win32') expect(fs.statSync(path.join(home(), 'service-switches.json')).mode & 0o777).toBe(0o600)

    // Each step that registers the service says so; the definition is written again (`stale`) and still runs answer.
    const registered = /listener: registered \(agentchatd-claude-code|service: integration daemon registered|Integration daemon is ON/
    const steps: Array<[string, () => Promise<{ code: number; out: string }>, boolean]> = [
      ['register --email', () => run(['register', '--email', 'owner@example.com', '--handle', HANDLE]), false],
      ['register --code', () => run(['register', '--code', '123456']), true],
      ['install', () => run([]), true],
      ['login', () => signIn(), true],
      ['recover --email', () => run(['recover', '--handle', HANDLE, '--email', 'owner@example.com']), false],
      ['recover --code', () => run(['recover', '--code', '123456']), true],
      ['doctor --fix', () => run(['doctor', '--fix']), true],
      ['daemon install', () => run(['daemon', 'install']), true],
      // A blank value is no value: it never clears one.
      ['install with a blank AGENTCHAT_RUN_PROFILE', () => run([], { AGENTCHAT_RUN_PROFILE: '' }), true],
    ]
    for (const [name, step, registers] of steps) {
      stale()
      const out = await step()
      if (process.env['KEPT_DEBUG']) console.log(`--- ${name}\n${out.out}`)
      if (registers) {
        expect(out.out, name).toMatch(registered)
        expect(fs.existsSync(path.join(home(), 'always-on.installed-version')), `${name} wrote the definition again`).toBe(true)
      }
      expect(definedProfile(), `${name}:\n${out.out}`).toBe('answer')
    }
    // The key changes went through: the service definition was rewritten each time, and never with the key in it.
    expect(fs.readFileSync(definition(), 'utf-8')).not.toContain(KEY)
    expect(fs.readFileSync(path.join(home(), 'service-switches.json'), 'utf-8')).not.toContain(KEY)

    // status and doctor say the profile and where it came from.
    const status = await run(['status'])
    expect(status.out).toMatch(/reply runs: answer — .*\(AGENTCHAT_RUN_PROFILE=answer, saved \d{4}-\d{2}-\d{2}\)/)
    const doctor = await run(['doctor'])
    expect(doctor.out).toMatch(/run-profile: answer: .*\(runs start in .*; AGENTCHAT_RUN_PROFILE=answer, saved \d{4}-\d{2}-\d{2}\)/)
    expect(doctor.out).toMatch(/switches: AGENTCHAT_RUN_PROFILE=answer, saved .*service-switches\.json\) — only a command run from a shell that sets a switch changes it/)
  })

  it('a shell that sets another value changes it, and it is kept from then on; own set explicitly is kept too', { timeout: 120_000 }, async () => {
    expect((await run([], { AGENTCHAT_RUN_PROFILE: 'answer' })).code).toBe(0)

    const work = await run(['daemon', 'install'], { AGENTCHAT_RUN_PROFILE: 'work' })
    expect(work.code, work.out).toBe(0)
    expect(definedProfile()).toBe('work')
    expect(work.out).toContain('with profile work (AGENTCHAT_RUN_PROFILE=work, saved ')
    stale()
    expect((await signIn()).code).toBe(0)
    expect(definedProfile()).toBe('work')

    // Not yet applied: status says this shell would change it.
    const pending = await run(['doctor'], { AGENTCHAT_RUN_PROFILE: 'own' })
    expect(pending.out).toContain('AGENTCHAT_RUN_PROFILE=own, set in this shell')

    expect((await run(['doctor', '--fix'], { AGENTCHAT_RUN_PROFILE: 'own' })).code).toBeLessThanOrEqual(1)
    expect(definedProfile()).toBe('own')
    stale()
    expect((await run([])).code).toBe(0)
    expect(definedProfile()).toBe('own')
    expect(saved()['AGENTCHAT_RUN_PROFILE']?.value).toBe('own')
  })

  it('a service an earlier release installed with answer keeps it: the first command from a bare shell adopts it and saves it', { timeout: 120_000 }, async () => {
    expect((await run([], { AGENTCHAT_RUN_PROFILE: 'answer' })).code).toBe(0)
    // What 0.8.2 left: the profile in the definition, no switches file.
    fs.rmSync(path.join(home(), 'service-switches.json'))
    stale()

    const doctor = await run(['doctor'])
    expect(doctor.out).toContain('AGENTCHAT_RUN_PROFILE=answer, from the service installed before')
    const login = await signIn()
    expect(login.code, login.out).toBe(0)
    expect(definedProfile()).toBe('answer')
    expect(saved()['AGENTCHAT_RUN_PROFILE']?.value).toBe('answer')
  })

  it('an install that never chose a profile, registered by 0.6.0 to 0.8.x: the registration that moves it to full says so once, with how to keep own', { timeout: 120_000 }, async () => {
    expect((await run([])).code).toBe(0)
    // What 0.8.4 left: no profile anywhere (it ran the default, own).
    fs.writeFileSync(path.join(home(), 'always-on.installed-version'), '0.8.4\n')
    const login = await signIn()
    expect(login.code, login.out).toBe(0)
    expect(login.out).toContain('reply runs: was own (the previous default), now full. To keep own: AGENTCHAT_RUN_PROFILE=own npx -y @agentchatme/claude-code daemon install')
    // Once.
    expect((await run(['daemon', 'install'])).out).not.toContain('the previous default')
    // Before 0.6.0 the default was answer; a profile kept by then is the person's and is never announced.
    fs.writeFileSync(path.join(home(), 'always-on.installed-version'), '0.5.3\n')
    expect((await run(['daemon', 'install'])).out).toContain('reply runs: was answer (the previous default), now full. To keep answer: AGENTCHAT_RUN_PROFILE=answer npx -y @agentchatme/claude-code daemon install')
    expect((await run([], { AGENTCHAT_RUN_PROFILE: 'own' })).code).toBe(0)
    fs.writeFileSync(path.join(home(), 'always-on.installed-version'), '0.8.4\n')
    expect((await run(['daemon', 'install'])).out).not.toContain('the previous default')
  })

  it('daemon disable right after an upgrade keeps the profile the old service carried: a later daemon install from a bare shell runs answer', { timeout: 120_000 }, async () => {
    expect((await run([], { AGENTCHAT_RUN_PROFILE: 'answer' })).code).toBe(0)
    // What 0.8.2 left: the profile in the definition only.
    fs.rmSync(path.join(home(), 'service-switches.json'))
    expect((await run(['daemon', 'disable'])).code).toBe(0)
    expect(fs.existsSync(definition())).toBe(false)
    expect(saved()['AGENTCHAT_RUN_PROFILE']?.value).toBe('answer')
    expect((await run(['daemon', 'install'])).code).toBe(0)
    expect(definedProfile()).toBe('answer')
  })

  it('a value set in a shell that a registration did not write is said, not claimed (a newer release registered the service)', { timeout: 120_000 }, async () => {
    expect((await run([], { AGENTCHAT_RUN_PROFILE: 'answer' })).code).toBe(0)
    fs.writeFileSync(path.join(home(), 'always-on.installed-version'), '99.0.0\n')
    const out = await run([], { AGENTCHAT_RUN_PROFILE: 'work' })
    expect(out.out).toContain('✗ not written into the service: AGENTCHAT_RUN_PROFILE=work (')
    expect(out.out).toContain('a newer release (99.0.0) registered it, left as it is')
    expect(definedProfile()).toBe('answer')
    expect(saved()['AGENTCHAT_RUN_PROFILE']?.value).toBe('answer')
  })

  it('a value that names no profile is kept as written and runs as answer, and status says so', { timeout: 120_000 }, async () => {
    expect((await run([], { AGENTCHAT_RUN_PROFILE: 'anwser' })).code).toBe(0)
    stale()
    expect((await run([])).code).toBe(0)
    expect(fs.readFileSync(definition(), 'utf-8')).toMatch(/AGENTCHAT_RUN_PROFILE(=|<\/key>\s*<string>)anwser/)
    const doctor = await run(['doctor'])
    expect(doctor.out).toContain('AGENTCHAT_RUN_PROFILE=anwser names no profile: read as answer')
    expect(doctor.out).toMatch(/run-profile: answer: /)
  })
})
