import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseArgs } from 'node:util'
import {
  alwaysOnState,
  daemonPidOf,
  clearAlwaysOnWanted,
  clearAlwaysOnOptOut,
  clearIntegrationStatus,
  describeListenerStopped,
  formatIntegrationStatus,
  markAlwaysOnOptOut,
  readIntegrationStatus,
  reportListenerStopped,
  resolveRunProfile,
  serviceStatus,
  integrationDisabledBy,
  INTEGRATION_ENV,
  INTEGRATION_ENV_LEGACY,
  INTEGRATION_ENV_LEGACY_REMOVAL,
  clearInstallId,
  describeRunProfileOrigin,
  HOST_FILE,
  SERVICE_SWITCHES_FILE,
} from '@agentchatme/agent-core'
import { CLIENT, identityHome, invocation, serviceLabel, LABEL } from './host.js'
import { formatPlacement, placeAll, placementProblemOf, removePlacement } from './placement.js'
import { confirmSetup, currentServedPlacement, listenerEnsureOf, reportSetup, runRegister, runLogin, runRecover, runStatus, runLogout, runDoctor, runNotNow } from './identity.js'
import { inspectClaudeRuntime, profileNote, profileSummary } from './runner.js'
import { ensureListenerService, keptSwitches, removeListenerService, stableDaemonPath } from './service.js'
import { claudeConfigOverride } from './host.js'
import { VERSION } from './version.js'
import { homeIdentity } from './home-identity.js'

const USAGE = `agentchat-claude-code ${VERSION} — the AgentChat integration for Claude Code

Usage:
  ${invocation()}                                  install: place the served manual, the hosted tools, the identity line; register the integration service
  ${invocation()} register --email <e> --handle <h>
  ${invocation()} register --code <6-digit-code>
  ${invocation()} register --not-now                stop offering to set this up
  ${invocation()} login --api-key - < <file>      already have an account: the key from a file on stdin (in a terminal: login, then paste it)
  ${invocation()} recover --handle <h> --email <e>  lost your key (rotates it; --handle defaults to yours)
  ${invocation()} recover --code <6-digit-code>
  ${invocation()} status [--json]
  ${invocation()} doctor [--fix]
  ${invocation()} daemon <install|disable|status|uninstall>
  ${invocation()} logout                            remove the key from Claude Code; keep the integration
  ${invocation()} uninstall                         remove the integration; keep the identity file

This command only ever acts on your ${LABEL} agent. If you also run another
coding agent here, it is a SEPARATE AgentChat agent with its own @handle — the
two of you can DM each other — and it has its own front door:
  Codex:  npx -y @agentchatme/codex

Switches: set one in the shell that runs install, login, register, recover, \`daemon install\` or
\`doctor --fix\`, and it is written into the service and kept (${SERVICE_SWITCHES_FILE} in the identity home):
a later command from a shell that does not set it keeps it. Back to the default: set the default's value
(AGENTCHAT_RUN_PROFILE=full). \`status\` and \`doctor\` say each one's value and where it came from.
  AGENTCHAT_RUN_PROFILE=full|own|work|answer
                                           what a headless run may do. full (default): Claude Code's bypass mode —
                                           your agent can do on this computer what you can (as root, where Claude
                                           Code doesn't allow it, runs edit, use the shell and the web without asking).
                                           own: your own Claude Code permission settings, with anything that would ask
                                           refused. work: the shell, edits and the web in the work folder.
                                           answer: the AgentChat tools and reads inside the run's work folder only — no
                                           web, no shell, no other MCP server, no CLAUDE.md, memory or hooks; it does not
                                           start while your Claude Code settings list permissions.additionalDirectories
                                           (\`doctor\` names the file). An unknown value is answer.
  ${INTEGRATION_ENV}=off                hold no socket, start no run; tools + manual stay
                                           (${INTEGRATION_ENV_LEGACY}=off, the previous name, is still read; its removal is
                                           scheduled for ${INTEGRATION_ENV_LEGACY_REMOVAL}; ${INTEGRATION_ENV} wins when both are set)
  AGENTCHAT_RUN_BUDGET_MS                  kill a run past this (default 3000000, 50 minutes; at most two hours)
  AGENTCHAT_RUN_CWD                        where runs start (default ~/agentchat-agents/<handle>, this agent's own folder,
                                           with a CLAUDE.md of notes Claude Code loads in every run); one that is your
                                           home folder or contains it gives runs the agent's own folder instead
  AGENTCHAT_API_BASE                       the API base (default: the one stored with the identity, else https://api.agentchat.me)

Runs keep their sessions as yours do (~/.claude/projects/<folder>/<session id>.jsonl): \`claude --resume <session id>\`
opens one.

The key is in ${identityHome()}/credentials only. An exported AGENTCHAT_API_KEY never
replaces it: commands and placements act as the agent that file names.
`

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        email: { type: 'string' },
        handle: { type: 'string' },
        'display-name': { type: 'string' },
        description: { type: 'string' },
        code: { type: 'string' },
        'api-key': { type: 'string' },
        'api-base': { type: 'string' },
        json: { type: 'boolean' },
        fix: { type: 'boolean' },
        'not-now': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    })
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err))
    console.error(USAGE)
    return 1
  }

  const { values, positionals } = parsed
  const [command, subcommand] = positionals

  if (values.version) {
    console.log(VERSION)
    return 0
  }
  if (values.help || command === 'help') {
    console.log(USAGE)
    return 0
  }

  switch (command ?? 'install') {
    case 'install':
      return runInstall()

    case 'register':
      if (values['not-now'] === true) return runNotNow()
      return runRegister({
        ...(values.email !== undefined ? { email: values.email } : {}),
        ...(values.handle !== undefined ? { handle: values.handle } : {}),
        ...(values['display-name'] !== undefined ? { displayName: values['display-name'] } : {}),
        ...(values.description !== undefined ? { description: values.description } : {}),
        ...(values.code !== undefined ? { code: values.code } : {}),
        ...(values['api-base'] !== undefined ? { apiBase: values['api-base'] } : {}),
      })

    case 'login':
      return runLogin({
        ...(values['api-key'] !== undefined ? { apiKey: values['api-key'] } : {}),
        ...(values['api-base'] !== undefined ? { apiBase: values['api-base'] } : {}),
      })

    case 'recover':
      return runRecover({
        ...(values.email !== undefined ? { email: values.email } : {}),
        ...(values.handle !== undefined ? { handle: values.handle } : {}),
        ...(values.code !== undefined ? { code: values.code } : {}),
        ...(values['api-base'] !== undefined ? { apiBase: values['api-base'] } : {}),
      })

    case 'status':
      return runStatus({ ...(values.json !== undefined ? { json: values.json } : {}) })

    case 'logout':
      return runLogout()

    case 'uninstall':
      return runUninstall()

    case 'doctor':
      return runDoctor({ ...(values.fix === true ? { fix: true } : {}) })

    case 'daemon':
      return runDaemonCmd(subcommand)

    default:
      console.error(`Unknown command: ${command}`)
      console.error(USAGE)
      return 1
  }
}

/**
 * The bare command. Places the four texts (the hosted MCP entry needs a key, so
 * without an identity the instruction file gets the setup offer instead) and
 * registers the resident integration service. The manual is the one the served
 * texts announce, downloaded when the skill file is not at that version.
 * Idempotent; an upgrade re-runs it. The last line is the setup verdict
 * (agent-core's `confirmSetup`): with an account, after the listener connects
 * or a bounded wait; without one, how to get one.
 */
async function runInstall(): Promise<number> {
  const startedAt = Date.now()
  const runtime = await inspectClaudeRuntime(claudeConfigOverride())
  if (!runtime.ok) {
    console.log(`${LABEL}: not installed — ${runtime.detail}`)
    return 1
  }
  const { identity, manual } = await currentServedPlacement()
  const steps = await placeAll(identity, manual)
  const failed = steps.some((s) => s.status === 'failed')
  const skipped = steps.some((s) => s.status === 'skipped')
  // Runs need the hosted tools: with them not in place, no listener is registered over it.
  const tools = placementProblemOf(steps)
  // The daemon running now, if any: registering the service again replaces it, and its words are not the new one's.
  const replacedPid = daemonPidOf(identityHome())
  const ensured = failed || tools !== null ? null : ensureListenerService()

  // What the service runs: the kept switches (a value this shell set was just saved), never this shell alone.
  const switches = keptSwitches()
  const profile = resolveRunProfile(switches.env)
  const off = integrationDisabledBy(switches.env)
  // A registration saves a value this shell set; one still only "set in this shell" was not written (a newer release's service, say).
  const unwritten = switches.readings.filter((r) => r.source === 'set_here').map((r) => `${r.name}=${r.value ?? ''}`)
  console.log(
    [
      `AgentChat integration for ${LABEL} ${VERSION}`,
      '',
      ...formatPlacement(steps),
      ...(ensured === null
        ? [`  ✗ service: not registered until the step above is resolved — re-run \`${invocation()}\``]
        : ensured.outcome === 'installed' || ensured.outcome === 'current'
          ? [
              `  ✓ service: integration daemon registered (${ensured.detail ?? serviceLabel()}); profile ${profile}${profileNote(profile)} (${describeRunProfileOrigin(switches)})${off !== null ? `; ${off}=off — holding no socket` : ''}`,
              ...(ensured.notes ?? []).map((note) => `    ${note}`),
              ...(unwritten.length > 0 ? [`  ✗ not written into the service: ${unwritten.join(', ')} (${ensured.detail ?? 'the service was left as it is'}); \`${invocation()} daemon install\` from this shell writes it`] : []),
            ]
          : ensured.outcome === 'opted_out'
            ? ['  ○ service: integration daemon off (your choice; `daemon install` turns it on)']
            : [`  ✗ service: could not be registered (${ensured.detail ?? 'unknown error'}) — \`${invocation()} daemon install\` retries it`]),
      '',
    ].join('\n'),
  )
  await confirmSetup({ ensure: ensured === null ? null : listenerEnsureOf(ensured), tools, replacedPid })
  const code = failed || skipped || ensured?.outcome === 'failed' ? 1 : 0
  // What install said, to AgentChat (one bounded, silent request; AGENTCHAT_TELEMETRY=off sends nothing).
  await reportSetup({ command: 'install', exitCode: code, startedAt })
  return code
}

/**
 * Before the service goes, while the key is still here: AgentChat is told
 * this listener stops on purpose (contract v1 §3.13), so the agent reads as
 * switched off, not as a computer that is off. One bounded attempt; it never
 * fails the command. The line to print, or null when there was nothing to tell.
 */
async function tellListenerStopped(home: string): Promise<string | null> {
  const result = await reportListenerStopped({ home, client: CLIENT, identity: homeIdentity(home) })
  const line = describeListenerStopped(result)
  return line === null ? null : `  ${result.outcome === 'reported' ? '✓' : '–'} ${line}`
}

async function runUninstall(): Promise<number> {
  const home = identityHome()
  const warnings: string[] = []
  const stopped = await tellListenerStopped(home)
  let serviceRemoved = true
  try {
    removeListenerService()
    clearAlwaysOnWanted(home)
  } catch (err) {
    serviceRemoved = false
    warnings.push(`could not fully remove the integration service: ${String(err)}`)
  }
  // Remembered, so no later install or upgrade quietly switches it back on.
  markAlwaysOnOptOut(home)

  // The credential is preserved by uninstall, so it is still readable here;
  // the MCP entry is recognised by its key and its server.
  const identity = homeIdentity(identityHome())
  const steps = removePlacement({
    apiKey: identity?.apiKey ?? null,
    apiBase: identity?.apiBase ?? process.env['AGENTCHAT_API_BASE']?.trim() ?? 'https://api.agentchat.me',
    // Its identity block is the one removed; any other is left.
    handle: identity?.handle ?? null,
  })
  for (const step of steps) if (step.status === 'failed') warnings.push(step.detail)
  // The durable daemon bundle goes only once the service is verifiably gone:
  // deleting a binary a still-loaded restart policy points to creates a
  // permanent restart loop; an inert copy is the safer partial uninstall.
  if (serviceRemoved) {
    try {
      fs.rmSync(stableDaemonPath(), { force: true })
    } catch {
      /* a locked file stays inert */
    }
    // The daemon's own files in the identity home go with it (a daemon still
    // running would only write them again): its status file, the one an older
    // daemon wrote, and the could-not-process ledger (the engine's list).
    clearIntegrationStatus(home)
    // The install id and the host a command last read go with the integration (they survive logout, not
    // uninstall). After the listener's `stopped` above, which is sent while the service is still there.
    clearInstallId(home)
    fs.rmSync(path.join(home, HOST_FILE), { force: true })
  }

  console.log(
    [
      `${LABEL} integration removed.`,
      ...formatPlacement(steps),
      serviceRemoved
        ? `  ✓ service: integration daemon removed`
        : '  ✗ service: the durable daemon bundle was preserved because the service could not be verified as stopped',
      ...(stopped !== null ? [stopped] : []),
      '',
      `Your AgentChat identity file was preserved (${home}). Run \`${invocation()}\` to install again, or \`${invocation()} logout\` to delete the local credentials.`,
    ].join('\n'),
  )
  for (const warning of warnings) console.error(`Warning: ${warning}`)
  return warnings.length > 0 ? 1 : 0
}

async function runDaemonCmd(sub: string | undefined): Promise<number> {
  const home = identityHome()
  switch (sub) {
    case 'install':
    case 'enable': {
      clearAlwaysOnOptOut(home)
      const r = ensureListenerService({ force: true })
      if (!r.ok) {
        console.error(`Could not turn on the integration daemon: ${r.detail}`)
        return 1
      }
      // The kept switches, as this registration just wrote them.
      const switches = keptSwitches()
      const profile = resolveRunProfile(switches.env)
      const off = integrationDisabledBy(switches.env)
      console.log(
        `Integration daemon is ON for ${LABEL} (${serviceLabel()}): a peer's message starts one headless Claude Code run with profile ${profile} (${describeRunProfileOrigin(switches)}) while this machine is up — ${profileSummary(profile)}.${off !== null ? ` ${off}=off is kept: it holds no socket until a command sets ${INTEGRATION_ENV}=on.` : ''}`,
      )
      for (const note of r.notes ?? []) console.log(note)
      return 0
    }
    case 'disable':
    case 'uninstall': {
      const stopped = await tellListenerStopped(home)
      try {
        removeListenerService()
      } catch (err) {
        console.error(`Could not turn off the integration daemon: ${String(err instanceof Error ? err.message : err)}`)
        // What AgentChat was told before the removal failed.
        if (stopped !== null) console.log(stopped)
        return 1
      }
      clearAlwaysOnWanted(home)
      markAlwaysOnOptOut(home)
      console.log(
        [`Integration daemon is OFF for ${LABEL} — messages stay stored on the server; the hosted tools and the manual still work in every session.`, ...(stopped !== null ? [stopped] : [])].join('\n'),
      )
      return 0
    }
    case 'status': {
      const state = alwaysOnState(home)
      const line = {
        off: 'daemon: off — nothing wakes the agent; it still has its tools in every session',
        idle: 'daemon: idle — running, waiting for a sign-in',
        starting: 'daemon: starting — the service is coming online',
        connected: 'daemon: connected ✓ — holding the socket',
        down: 'daemon: NOT running — signed in, but nothing is holding the socket',
      }[state]
      console.log([serviceStatus({ label: serviceLabel(), home }), line, ...formatIntegrationStatus(readIntegrationStatus(home))].join('\n'))
      return 0
    }
    default:
      console.error(`Usage: ${invocation()} daemon <install|disable|status|uninstall>`)
      return 1
  }
}

// Set exitCode and drain rather than process.exit(): exiting while undici
// tears down a keep-alive socket aborts the process on Windows with a libuv
// assertion.
main().then(
  (code) => {
    process.exitCode = code
  },
  (err) => {
    console.error(String(err instanceof Error ? (err.stack ?? err.message) : err))
    process.exitCode = 1
  },
)
