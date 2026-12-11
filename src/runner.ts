import * as fs from 'node:fs'
import * as path from 'node:path'
import { agentDesk, FULL_PROFILE_LINE, manualPointer, type AgentDesk, type ManualPointer, type RunProfile } from '@agentchatme/agent-core'
import { homeIdentity } from './home-identity.js'
import { ClaudeRunner as PresetClaudeRunner, CLAUDE_FULL_AS_ROOT_LINE, claudeBypassRefusedAsRoot, claudeMcpConfigPath, type ClaudeRunnerOptions } from '@agentchatme/agent-core/presets'
import { claudeUserStatePathFor, identityHomeFor, invocation } from './host.js'
import { VERSION } from './version.js'

// ─── One headless run of Claude Code, as THIS integration's agent ───────────
//
// How a `claude -p` run is started — its flags per run profile, its
// environment, how Claude Code is found and its sign-in told — is the Claude
// Code preset in @agentchatme/agent-core/presets, shared with the
// `agentchat listen --preset claude-code` listener so the two can never
// drift. What is this integration's own is which agent the runs act as and
// what they must not read:
//
//   * `full` (the default: Claude Code's bypass mode), `own` (the user's own
//     Claude Code permission settings) and `work` runs reach the hosted tools
//     through the user-scope MCP server the installer registered
//     (`mcp__agentchat__*`, its key from the headers helper), beside every
//     other MCP server the user has, as in any session. Every run is also
//     given the served identity line (a `….identity.md` file in
//     `<identity home>/presets/`, `--append-system-prompt-file`), whatever its
//     CLAUDE.md holds.
//   * Every run starts at the agent's desk, `~/agentchat-agents/<handle>`
//     (or the folder `AGENTCHAT_RUN_CWD` names), with its `CLAUDE.md` notes
//     written there on first use (agent-core's preset), and keeps its session
//     like any of the user's.
//   * An `answer` run (the lock, an explicit opt-in) loads the AgentChat
//     server ALONE: the preset writes it a tool config of its own for that run
//     (`<identity home>/presets/claude-code.mcp.<run id>.json`, owner-only,
//     this agent's key read at that moment), passes it with
//     `--mcp-config … --strict-mcp-config`, and removes it when the run ends.
//     Its identity line comes from the served texts the same way: an answer
//     run loads no CLAUDE.md.
//   * Every run's file tools are denied this integration's identity home,
//     where the key lives, and `~/.claude.json` (an entry from 0.5.2 or
//     earlier still holds the key there until it is re-placed).

export { buildClaudeEnv, claudeIsLoggedIn, claudeSignIn, deniedAncestorOf, inspectClaudeRuntime, PARENT_ENV_KEYS } from '@agentchatme/agent-core/presets'

/**
 * The key store, denied to every run's file tools: the identity home
 * (credentials, status, logs, an answer run's own tool config) and
 * ~/.claude.json (where an entry from 0.5.2 or earlier carries the key, and
 * other servers' secrets may be). A run
 * judging peer text must not be able to read either and send it. ONE list, so
 * what the runs are denied and what the workdir is checked against cannot
 * drift apart.
 */
export function denyReadPathsFor(configDirOverride: string | undefined): string[] {
  return [identityHomeFor(configDirOverride), claudeUserStatePathFor(configDirOverride)]
}

/**
 * Where an answer run's AgentChat-only tool config is written, one file per run
 * beside this name (`claude-code.mcp.<run id>.json`), inside the identity home
 * every run is denied. The preset's own name for it (`claudeMcpConfigPath`).
 */
export function answerToolConfigFor(identityHome: string): string {
  return claudeMcpConfigPath(identityHome)
}

export interface IntegrationRunnerOptions extends Omit<ClaudeRunnerOptions, 'denyReadPaths' | 'mcpConfigPath' | 'workdirAdvice' | 'answerMcp'> {
  /**
   * The API base of the agent the runs act as: an answer run's tool config
   * points the hosted server there. The daemon passes its identity's.
   */
  readonly apiBase: string
  /**
   * The identity home whose agent the runs act as: an answer run's tool config
   * is written inside it and carries the key it holds at that moment. Default:
   * this config's (`identityHomeFor(configDir)`), what the installed service
   * serves. Denied to every run, like the default one.
   */
  readonly identityHome?: string
  /**
   * The handle of the agent the runner was built for (the daemon passes its
   * identity's). An answer run's key is read from the identity file when it
   * starts, so a rotated key is followed; a file that by then names another
   * agent, or another API base, gives no key (no run): the daemon is about to
   * build a runner for that one, and a run must not send one agent's key to
   * another's server. It also names the agent's desk (`agentDesk`).
   */
  readonly handle?: string
}

/** The agent's desk for `handle`, or none (no handle, or a value that is not one). */
export function deskOf(handle: string | null | undefined): AgentDesk | undefined {
  if (handle === undefined || handle === null) return undefined
  try {
    return agentDesk(handle)
  } catch {
    return undefined
  }
}

/**
 * The key an answer run is given: the identity home's, as it is now — when it
 * is still the agent (handle, from the file) and the server (`apiBase`) the
 * runner was built for. Null otherwise, and when signed out.
 */
export function answerRunKey(identityHome: string, apiBase: string, handle?: string): string | null {
  const id = homeIdentity(identityHome)
  if (id === null || id.apiBase !== apiBase) return null
  if (handle !== undefined && id.source === 'file' && id.handle !== null && id.handle !== handle) return null
  return id.apiKey
}

/** The preset's runner with this integration's deny list and, for answer runs, its AgentChat-only tool config. */
export class ClaudeRunner extends PresetClaudeRunner {
  constructor(options: IntegrationRunnerOptions) {
    const { apiBase, identityHome: given, handle, ...rest } = options
    const identityHome = given !== undefined ? path.resolve(given) : identityHomeFor(options.configDir)
    const deny = denyReadPathsFor(options.configDir)
    const desk = rest.desk ?? deskOf(handle)
    super({
      ...rest,
      ...(desk !== undefined ? { desk } : {}),
      denyReadPaths: deny.includes(identityHome) ? deny : [identityHome, ...deny],
      answerMcp: {
        file: answerToolConfigFor(identityHome),
        apiBase,
        // Read for each run: a run follows the credential as it is when it starts (`answerRunKey`).
        apiKey: () => answerRunKey(identityHome, apiBase, handle),
        clientVersion: VERSION,
      },
      workdirAdvice: `Point AGENTCHAT_RUN_CWD at a folder of its own (the default is the agent's own folder, ${desk?.dir ?? '~/agentchat-agents/<handle>'}), then re-run \`${invocation()} daemon install\``,
    })
  }
}

/**
 * The files a run writes for itself in `<identity home>/presets/` — an answer
 * run's tool config (`claude-code.mcp.<run id>.json`, which holds the key), an
 * answer or own run's identity line (`claude-code.mcp.<run id>.identity.md`)
 * and the temp files of their atomic writes. Each run removes its own when it
 * ends; a run cut off (the machine lost power, the daemon was killed) leaves
 * them behind.
 */
function answerRunFilePattern(stem: string): RegExp {
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^\\.?${escaped}\\.[A-Za-z0-9-]{1,64}\\.(json|identity\\.md)(\\.[0-9a-f]{12}\\.tmp)?$`)
}

/**
 * Remove what runs left in `<identity home>/presets/` (`answerRunFilePattern`),
 * and the folder when nothing else is in it. For logout (a left-behind tool
 * config holds the key) and uninstall. Returns what was removed; never throws.
 */
export function removeAnswerRunFiles(identityHome: string): { removed: string[]; failed: string[] } {
  const config = answerToolConfigFor(identityHome)
  const dir = path.dirname(config)
  const stem = path.basename(config, path.extname(config))
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return { removed: [], failed: [] }
  }
  const pattern = answerRunFilePattern(stem)
  const removed: string[] = []
  const failed: string[] = []
  for (const name of names.filter((n) => pattern.test(n))) {
    try {
      fs.rmSync(path.join(dir, name), { force: true })
      removed.push(name)
    } catch {
      failed.push(name)
    }
  }
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir)
  } catch {
    /* not empty, or already gone */
  }
  return { removed, failed }
}

/**
 * The line a run prompt ends with: where the manual is (the `agentchat`
 * skill). An `answer` run cannot open it — the skill file is outside its work
 * folder and it has no web — so its prompt ends with the served instruction
 * alone: the hosted tools and the served texts are everything it has. `full`,
 * `own` and `work` runs get the pointer: the skill by name (Claude Code's
 * Skill tool opens it in any permission mode), its path and its address, as
 * their settings allow. The address is the one the served texts announce: the
 * daemon calls this with it for each run.
 */
export function runPointer(profile: RunProfile, skill: string): ManualPointer {
  return (manualUrl: string) => (profile === 'answer' ? '' : manualPointer(`at ${skill}`, manualUrl))
}

/**
 * What `own` does, in one line: the engine's `ownProfileLine('Claude Code')`
 * (tests/runner.test.ts holds the two equal).
 */
export const OWN_PROFILE_LINE = 'reply runs use your own Claude Code permission settings, with anything that would ask refused'

/**
 * What a run of `profile` may do, in Claude Code's terms and plain words, for
 * install, `daemon install`, `status`, `doctor` and the help; `workdir` is
 * where an answer run reads. A value that is not a profile is described as
 * `answer`, which is what the engine makes of it. As root, where Claude Code
 * refuses its bypass mode, a `full` run is what the engine gives it there
 * (`CLAUDE_FULL_AS_ROOT_LINE`; the flags are decided in the engine's preset).
 */
export function profileSummary(profile: string, workdir?: string): string {
  switch (profile) {
    case 'full':
      return claudeBypassRefusedAsRoot() ? CLAUDE_FULL_AS_ROOT_LINE : `Claude Code's bypass mode: ${FULL_PROFILE_LINE}`
    case 'own':
      return OWN_PROFILE_LINE
    case 'work':
      return 'the AgentChat tools plus the web, edits and shell in the work folder, with anything else that would ask refused'
    default:
      return `the AgentChat tools and reads inside ${workdir ?? "the run's work folder"} only — no web, no shell, no other MCP server, no CLAUDE.md, memory or hooks`
  }
}

/** ` — <what the profile does>` after a profile name (`profileSummary`). */
export function profileNote(profile: string): string {
  return ` — ${profileSummary(profile)}`
}

