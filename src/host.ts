import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  INTEGRATION_ENV,
  INTEGRATION_ENV_LEGACY,
  MANUAL_FILENAME,
  MANUAL_SKILL_NAME,
  RUN_BUDGET_ENV,
  RUN_CWD_ENV,
  RUN_PROFILE_ENV,
  chooseRunWorkdir,
  formerDefaultRunCwd,
  runWorkdirOf,
  serviceLabelFor,
  installMethodOf,
  type IntegrationClient,
  type RunWorkdir,
  type RunWorkdirChoice,
} from '@agentchatme/agent-core'
import { CLAUDE_MCP_SERVER_NAME, claudeFormerWorkdirs, claudeUserStatePathFor as presetUserStatePathFor } from '@agentchatme/agent-core/presets'
import { VERSION } from './version.js'

// ─── The only file in this repo that knows a host exists ────────────────────
//
// Everything host-specific about the Claude Code integration is here. The rest
// of the package reads these; @agentchatme/agent-core knows none of them.
//
// There is deliberately no `--platform` flag and no host detection. This
// binary acts on the Claude Code agent because that is what it IS, not because
// of a runtime argument — so "acted on the wrong agent" is not a bug that can
// be written here.

/** Claude Code's supported relocation knob. Unset is NOT the same as `~/.claude`. */
export function claudeConfigOverride(): string | undefined {
  const override = process.env['CLAUDE_CONFIG_DIR']
  return override !== undefined && override.trim().length > 0 ? path.resolve(override) : undefined
}

export function claudeHome(): string {
  return claudeConfigOverride() ?? path.join(os.homedir(), '.claude')
}

/** THE identity home for this agent. Passed into every agent-core call. */
export function identityHome(): string {
  return identityHomeFor(claudeConfigOverride())
}

/** The identity home for a given config dir (the daemon's runner carries it as an option). */
export function identityHomeFor(configDirOverride: string | undefined): string {
  return path.join(configDirOverride ?? path.join(os.homedir(), '.claude'), 'agentchat')
}

/**
 * The work folders releases before 0.9.0 used by default, inside Claude Code's
 * config folder (`agentchat-workdir`; `agentchat/daemon-workdir` before that;
 * `agentchat-answer-workdir`, the home-folder fallback). Claude Code asks
 * before every edit there, so a run could change nothing. A kept
 * `AGENTCHAT_RUN_CWD` that names one is read as no choice; the daemon removes
 * an empty one, and `doctor` names one with anything left in it.
 */
export function formerRunWorkdirsFor(configDirOverride: string | undefined): string[] {
  return claudeFormerWorkdirs(configDirOverride)
}

/**
 * A kept switch value that means nothing any more: an `AGENTCHAT_RUN_CWD`
 * naming a work folder an earlier release used by default (read as no choice).
 * The kept switches read it as unset, and the next registration (install,
 * `login`, `register`, `recover`, `daemon install`, `doctor --fix`) takes it
 * out of `service-switches.json` and the service definition, and says so.
 */
export function droppedSwitch(name: string, value: string): boolean {
  return name === RUN_CWD_ENV && formerDefaultRunCwd({ env: { [RUN_CWD_ENV]: value }, formerDefaults: formerRunWorkdirsFor(claudeConfigOverride()) }) !== null
}

/**
 * What the daemon's runs work in, as the daemon is given it: `AGENTCHAT_RUN_CWD`
 * (a kept switch, written into the service) when it names a folder that is no
 * former default, else each agent's desk, `~/agentchat-agents/<handle>`
 * (agent-core's `runWorkdirOf`). A hand-run daemon's `--workdir` flag
 * outranks both; the installed unit never passes one.
 */
export function runWorkdirFor(configDirOverride: string | undefined, env: NodeJS.ProcessEnv = process.env): RunWorkdir {
  return runWorkdirOf({ env, formerDefaults: formerRunWorkdirsFor(configDirOverride) })
}

/** Where the runs of `handle` work, and why (`run_cwd` or `desk`; no folder while no agent is signed in), for `status` and `doctor`. */
export function resolveRunWorkdir(configDirOverride: string | undefined, handle: string | null, env: NodeJS.ProcessEnv = process.env): RunWorkdirChoice {
  return chooseRunWorkdir(handle, { env, formerDefaults: formerRunWorkdirsFor(configDirOverride) })
}

/** Claude Code's always-loaded user instruction file: the identity line goes here. */
export function anchorFile(): string {
  return path.join(claudeHome(), 'CLAUDE.md')
}

/**
 * Where Claude Code keeps user-scoped MCP servers: `~/.claude.json`, or
 * `$CLAUDE_CONFIG_DIR/.claude.json` when the directory is relocated
 * (code.claude.com/docs/en/mcp.md, "User scope").
 */
export function claudeUserStatePath(): string {
  return claudeUserStatePathFor(claudeConfigOverride())
}

export function claudeUserStatePathFor(configDirOverride: string | undefined): string {
  return presetUserStatePathFor(configDirOverride)
}

export function settingsPath(): string {
  return path.join(claudeHome(), 'settings.json')
}

/** Personal skills: `~/.claude/skills/<name>/SKILL.md` (code.claude.com/docs/en/skills.md). */
export function skillsDir(): string {
  return path.join(claudeHome(), 'skills')
}

export function skillDir(): string {
  return path.join(skillsDir(), MANUAL_SKILL_NAME)
}

/** The manual, as the `agentchat` skill (the served one; it follows `GET /v1/texts`' `manual`). */
export function skillPath(): string {
  return path.join(skillDir(), MANUAL_FILENAME)
}

export const LABEL = 'Claude Code'

/** How this bundle was installed, when that is certain (`installMethodOf`). */
const installMethodHere = installMethodOf(fileURLToPath(import.meta.url))

/**
 * How this integration names itself to the server: the runtime as the texts
 * endpoint spells it (`GET /v1/texts?runtime=claude-code`) and this package's
 * version, sent as the client identity on every request and on the socket.
 * Nothing branches on it.
 */
export const CLIENT: IntegrationClient = {
  runtime: 'claude-code',
  version: VERSION,
  // `npx` when this bundle runs from npm's exec cache; otherwise left out (never guessed).
  ...(installMethodHere !== null ? { installMethod: installMethodHere } : {}),
}

/** The service label of the default config (`~/.claude`) — the label every install before per-home labels used. */
export const SERVICE_BASE_LABEL = 'agentchatd-claude-code'

/**
 * The listener service's label for THIS config. `launchctl` / `systemctl
 * --user` address the user's domain whatever HOME or CLAUDE_CONFIG_DIR say, so
 * a relocated config dir gets its own label (`agentchatd-claude-code-<8 hex>`)
 * and can never address the default config's service; `~/.claude` keeps the
 * plain label, so existing installs keep working. The label is a name on disk
 * and in the service manager: renaming it would orphan every installed unit.
 */
export function serviceLabel(): string {
  return serviceLabelFor(SERVICE_BASE_LABEL, identityHome(), identityHomeFor(undefined))
}

/** Labels this config's service replaces: a relocated config was installed under the plain label before. */
export function supersededServiceLabels(): string[] {
  return serviceLabel() === SERVICE_BASE_LABEL ? [] : [SERVICE_BASE_LABEL]
}

/**
 * The user-scope MCP server name: the preset's, so the server the installer
 * registers is the one the runs' allow rule (`mcp__agentchat__*`) and the
 * served texts' tool names (`mcp__agentchat__agentchat_inbox`) assume.
 */
export const MCP_SERVER_NAME = CLAUDE_MCP_SERVER_NAME

/** Exactly what a user types to reach this integration. */
export function invocation(): string {
  const override = process.env['AGENTCHAT_CLI_NAME']?.trim()
  if (override !== undefined && override.length > 0) return override
  return 'npx -y @agentchatme/claude-code'
}

export function hostCopy(): { invoke: string; label: string } {
  return { invoke: invocation(), label: LABEL }
}

/**
 * The listener's switches. A launchd/systemd service does not inherit the
 * login shell, so they are written into the service definition — from
 * agent-core's kept switches (`service-switches.json` in the identity home),
 * never straight from the shell: a value the shell running install, login,
 * register, recover, `daemon install` or `doctor --fix` sets is an explicit
 * change and is saved; a shell that does not set one keeps what is saved
 * (`AGENTCHAT_RUN_PROFILE=answer npx -y @agentchatme/claude-code daemon
 * install` stays `answer` through every later command). `full` (the
 * default): Claude Code's bypass mode, the agent able to do on this computer
 * what its person can; `own`: the user's own Claude Code permission settings,
 * with anything that would ask refused; `work`: the shell, edits and the web
 * in the work folder; `answer`: the AgentChat tools and reads inside the work
 * folder only.
 *
 * `INTEGRATION_ENV_LEGACY` is the off switch's previous name, kept as a
 * compatibility reader: the daemon still reads it until 2027-02-01 (agent
 * contract v1, section 7), so an operator who still sets it must find it in
 * the unit. It is agent-core's constant, not a string here, so the day
 * agent-core drops it this build breaks instead of keeping dead code.
 */
export const SERVICE_SWITCHES: readonly string[] = [
  RUN_PROFILE_ENV,
  INTEGRATION_ENV,
  INTEGRATION_ENV_LEGACY,
  RUN_BUDGET_ENV,
  RUN_CWD_ENV,
  'AGENTCHAT_RUN_MAX_BUDGET_USD',
]

/**
 * The locations the service must see, from the shell that registers it:
 * `CLAUDE_CONFIG_DIR` (which config, so which identity home) and
 * `AGENTCHAT_API_BASE` (which server; the identity keeps its own in
 * `credentials`, and commands read this from their shell, so the daemon
 * follows the same shell). The switches are not here: `SERVICE_SWITCHES`.
 */
export function serviceEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  const configDir = claudeConfigOverride()
  if (configDir !== undefined) env['CLAUDE_CONFIG_DIR'] = configDir
  const apiBase = process.env['AGENTCHAT_API_BASE']?.trim()
  if (apiBase !== undefined && apiBase.length > 0) env['AGENTCHAT_API_BASE'] = apiBase
  return env
}
