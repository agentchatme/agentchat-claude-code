import { parseArgs } from 'node:util'
import * as path from 'node:path'
import * as fs from 'node:fs'
import { log, resolveRunProfile, ensureInstallId, readRememberedHost, removeEmptyFolders, sessionNoteScriptPath, telemetryOff, writeSessionNotePointer, type IntegrationClient, type RunWorkdir } from '@agentchatme/agent-core'
import { describeClaudeProfile } from '@agentchatme/agent-core/presets'
import { runIntegration, type RunnerFactory, type RunnerIdentity } from '@agentchatme/agent-core/daemon'
import { anchorFile, CLIENT, claudeConfigOverride, formerRunWorkdirsFor, identityHome, LABEL, runWorkdirFor, skillPath } from './host.js'
import { ClaudeRunner, removeAnswerRunFiles, runPointer } from './runner.js'

// ─── The integration daemon binary ──────────────────────────────────────────
//
// A SEPARATE bundle from the CLI, and that separation is load-bearing twice:
//
//   1. `ws` is CommonJS and reaches for `require` at runtime. Bundled into the
//      CLI's single-file ESM artifact it dies at startup. Keeping the socket
//      layer in its own binary means the CLI cannot regress that way.
//   2. A service should run a script whose entire job is to serve. The unit
//      names this file, so there is no subcommand to get wrong.
//
// The host is a compile-time fact here exactly as it is in the CLI: this file
// imports Claude Code's runner and Claude Code's home, and cannot name another
// coding agent. A run's prompt is the server's text for that run — the
// prompt for one conversation (one run per conversation that owes a reply),
// the invite prompt, or from an older server the wake instruction for the
// whole tray — fetched for the `claude-code` runtime
// (`GET /v1/texts?runtime=claude-code`, tool names already spelled
// `mcp__agentchat__agentchat_inbox` for a user-scope server named
// `agentchat`; code.claude.com/docs/en/mcp.md: `mcp__<server>__<tool>`),
// then one pointer to the skill — the one line only this package knows — in
// the profiles whose runs can open it (`runPointer`), naming the manual's
// address as the texts in hand announce it. Two placements follow the same
// texts from then on: the skill file follows the manual they announce
// (`manualPath`: synced at daemon start and whenever the texts change, and
// retried while it is not the announced version), and this agent's identity
// block in CLAUDE.md follows the served identity line (`anchorPath`: only
// this agent's own block, under the engine's rules; none is created, and one
// edited by hand or another agent's is left as it is).
//
// The runner is built per identity (a `RunnerFactory`): an answer run's own
// AgentChat-only tool config points at the API base of the agent the daemon
// serves, the runs start at that agent's desk (`~/agentchat-agents/<handle>`,
// unless AGENTCHAT_RUN_CWD names another folder), and a new sign-in builds a
// new runner. Building it is also when what an interrupted run left in the
// identity home is removed (an answer run's tool config holds a key; a run's
// identity line): this daemon holds the home's lock, and no run of the new
// runner has started yet; one of the previous runner's that is still
// stopping already read its files. And when a former default work folder
// (inside Claude Code's config folder, before 0.9.0) is removed if it is
// empty; one with anything in it is left for its owner (`doctor` names it).

/**
 * What the daemon names itself with on every request and on the socket's
 * hello: this integration, the home's install id (none under
 * AGENTCHAT_TELEMETRY=off) and the runtime's version as a command last read
 * it (`readRememberedHost`: the daemon does not run `--version` before it
 * starts). The service runs a copy in the identity home, so no install
 * method is known here.
 */
function daemonClient(home: string): IntegrationClient {
  const installId = telemetryOff() ? null : ensureInstallId(home)
  const host = readRememberedHost(home)
  const { installMethod: _method, ...client } = CLIENT
  return { ...client, ...(installId !== null ? { installId } : {}), ...(host !== null ? { host } : {}) }
}

/**
 * The session-start note reads the notes file of the folder this agent's runs
 * start in: the daemon, which knows that folder, keeps the pointer on it
 * (install and `doctor --fix` write it too). Only where the note is installed
 * (its script is there). Never fails the daemon.
 */
function followSessionNote(home: string, handle: string, workdir: string): void {
  try {
    if (!fs.existsSync(sessionNoteScriptPath(home))) return
    const file = path.join(workdir, 'CLAUDE.md')
    if (writeSessionNotePointer(home, { handle, file })) log.info(`the session-start note now reads ${file}`)
  } catch (err) {
    log.warn(`could not update the session-start note's pointer: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let values: { home?: string | undefined; workdir?: string | undefined }
  try {
    ;({ values } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { home: { type: 'string' }, workdir: { type: 'string' } },
    }))
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err))
    console.error('Usage: agentchat-daemon [--home <dir>] [--workdir <dir>]')
    return 1
  }

  // `--home` is what the installed unit passes. Defaulting to this
  // integration's own home keeps a hand-run daemon honest.
  const home = values.home !== undefined ? path.resolve(values.home) : identityHome()
  const configDir = claudeConfigOverride()
  // The unit passes no `--workdir`: runs work in AGENTCHAT_RUN_CWD (a kept
  // switch, in the unit) or, by default, at the agent's desk — outside
  // Claude Code's config folder and the identity home, which every run's file
  // tools are denied (runner.ts).
  const workdir: RunWorkdir = values.workdir !== undefined ? path.resolve(values.workdir) : runWorkdirFor(configDir)
  const profile = resolveRunProfile()
  const factory = {
    // The runner's own name and label (`ClaudeRunner.name`, `.label`), for status before any identity is known.
    name: 'claude',
    label: LABEL,
    // What its runs may do, as status says it before any identity is known (the runner's `profileLine` after).
    profileLine: describeClaudeProfile(profile),
    create: (identity: RunnerIdentity) => {
      const { removed } = removeAnswerRunFiles(identity.home)
      if (removed.length > 0) log.info(`removed ${removed.length} file(s) an interrupted run left in ${identity.home}`)
      const former = removeEmptyFolders(formerRunWorkdirsFor(configDir), identity.workdir)
      if (former.length > 0) log.info(`removed the empty former work folder(s) ${former.join(', ')}: runs start at ${identity.workdir} now`)
      const runner = new ClaudeRunner({ configDir, workdir: identity.workdir, profile, identityHome: identity.home, apiBase: identity.apiBase, handle: identity.handle })
      followSessionNote(identity.home, identity.handle, runner.workdir())
      return runner
    },
  }
  // Assigned, not written in place: the pinned engine's RunnerFactory may not know `label` yet.
  const runner: RunnerFactory = factory

  return await runIntegration({
    home,
    workdir,
    profile,
    runner,
    client: daemonClient(home),
    manualPointer: runPointer(profile, skillPath()),
    manualPath: skillPath(),
    anchorPath: anchorFile(),
  })
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (err) => {
    console.error(String(err instanceof Error ? (err.stack ?? err.message) : err))
    process.exitCode = 1
  },
)
