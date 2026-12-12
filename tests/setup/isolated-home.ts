import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

// ─── No test writes in the real home folder ─────────────────────────────────
//
// A preset run starts at the agent's desk, `~/agentchat-agents/<handle>`, and
// makes it (with its notes file) when it is missing. A test that runs a preset
// with an agent, under the developer's real HOME, would leave a desk there.
// So each test file gets a home folder of its own; a test that needs another
// sets HOME (and USERPROFILE) itself, as before.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-test-home-'))
process.env['HOME'] = home
process.env['USERPROFILE'] = home
