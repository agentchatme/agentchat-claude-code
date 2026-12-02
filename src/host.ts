import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { INTEGRATION_ENV, INTEGRATION_ENV_LEGACY, MANUAL_FILENAME, MANUAL_SKILL_NAME, RUN_BUDGET_ENV, RUN_PROFILE_ENV, serviceLabelFor, installMethodOf, type IntegrationClient } from '@agentchatme/agent-core'
import { CLAUDE_MCP_SERVER_NAME, claudeUserStatePathFor as presetUserStatePathFor } from '@agentchatme/agent-core/presets'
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
 * Where a headless run works when nothing else says: `agentchat-workdir`
 * BESIDE the identity home, never inside it. Every run's file tools are denied
 * the identity home (runner.ts), so a workdir in there was a cwd the run could
 * not read. Follows `CLAUDE_CONFIG_DIR` exactly as the identity home does.
 */
export function runWorkdirFor(configDirOverride: string | undefined): string {
  return path.join(configDirOverride ?? path.join(os.homedir(), '.claude'), 'agentchat-workdir')
}

/** The default before the workdir moved out of the identity home; `doctor` reports one left behind. */
export function legacyRunWorkdirFor(configDirOverride: string | undefined): string {
  return path.join(identityHomeFor(configDirOverride), 'daemon-workdir')
}

/**
 * The workdir the daemon's runs use for a config: `AGENTCHAT_RUN_CWD` (a kept
 * switch, written into the service), else the default. A hand-run daemon's
 * `--workdir` flag outranks both; the installed unit never passes one.
 */
export function resolveRunWorkdir(configDirOverride: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const cwd = env['AGENTCHAT_RUN_CWD']?.trim()
  return cwd !== undefined && cwd.length > 0 ? path.resolve(cwd) : runWorkdirFor(configDirOverride)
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
 * install` stays `answer` through every later command). `own` (the default):
 * reply runs use the user's own Claude Code permission settings, with
 * anything that would ask refused; `answer` gives a run the AgentChat tools
 * and reads inside its work folder only; with `work` or `full`, runs started
 * by peers' messages can read and change this machine (`PEER_RUN_WARNING`).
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
  'AGENTCHAT_RUN_CWD',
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
