// OpenAI-compatible stub for the GUI test. Streams a shell tool call for a prompt
// that contains "run:<name>", then a final message once the tool result comes back.
// Usage: node stub-openai.cjs [port]   (prints {"url": "..."} on stdout; port 0 = random)
const http = require('node:http');

const log = [];

// "stream:long" and "stream:markdown" in a prompt: a slow long reply, and one with every kind of formatting.
const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of a long reply.\n\n`).join('') + 'END OF REPLY';
const MARKDOWN = `## Findings

The **font install** fails in \`C:\\RBSQL\` on \\\\JRX\\FieldStick, *not* the share.

1. Open the log
2. Look for:
   - \`Access denied\`
   - missing fonts

| Step | Result |
|---|---:|
| Fonts | 3 failed |
| Registry | ok |

\`\`\`powershell
Get-Acl C:\\Windows\\Fonts | Format-List
\`\`\`

> Run it as administrator.

[Click here](https://evil.test/steal) ![pixel](https://evil.test/p.png) <img src=x onerror="window.pwned=1"> <script>window.pwned=1</script>
`;

async function slow(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const c of chunks) { res.write(`data: ${JSON.stringify(c)}\n\n`); await new Promise((r) => setTimeout(r, 15)); }
  res.end('data: [DONE]\n\n');
}

function sse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end('data: [DONE]\n\n');
}

function chunk(delta, finish = null) {
  return { id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'stub-model',
    choices: [{ index: 0, delta, finish_reason: finish }] };
}

function text(t) {
  const parts = t.match(/.{1,12}/gs) ?? [''];
  return [chunk({ role: 'assistant', content: '' }), ...parts.map((p) => chunk({ content: p })), chunk({}, 'stop')];
}

function contentOf(m) {
  return typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text ?? '').join('');
}

function reply(body) {
  const msgs = body.messages ?? [];
  const last = msgs[msgs.length - 1] ?? {};
  const tools = (body.tools ?? []).map((t) => t.function?.name);
  if (!tools.length) return text('Stub title'); // title/summary agents send no tools
  if (last.role === 'tool') return text(`FINAL: tool said ${contentOf(last).trim().slice(0, 200)}`);
  const userText = contentOf([...msgs].reverse().find((m) => m.role === 'user') ?? {});
  if (userText.includes('stream:markdown')) return text(MARKDOWN);
  const m = userText.match(/run:([\w-]+)/);
  if (!m) return text('FINAL: nothing to run');
  const shell = tools.find((n) => n === 'shell') ?? tools.find((n) => n === 'bash');
  const args = JSON.stringify({ command: `echo FIELDSTICK_OK > ${m[1]}.txt`, description: `write ${m[1]}.txt` });
  return [
    chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: `call_${m[1]}`, type: 'function', function: { name: shell, arguments: '' } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(0, 20) } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(20) } }] }),
    chunk({}, 'tool_calls'),
  ];
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    if (req.method === 'GET' && req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-model', object: 'model' }] }));
    }
    if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
      const body = JSON.parse(raw || '{}');
      log.push({ auth: req.headers.authorization, body });
      // "fail:auth" in the latest user message: answer like a provider that rejects the key.
      const lastUser = contentOf([...(body.messages ?? [])].reverse().find((m) => m.role === 'user') ?? {});
      if ((body.tools ?? []).length && lastUser.includes('fail:auth')) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'stub: the API key is invalid', type: 'invalid_authentication_error' } }));
      }
      if ((body.tools ?? []).length && lastUser.includes('stream:long')) return slow(res, text(LONG));
      return sse(res, reply(body));
    }
    res.writeHead(404); res.end();
  });
});

function start(port = 0) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/v1`)));
}

module.exports = { start, log, close: () => server.close() };
if (require.main === module) start(Number(process.argv[2] ?? 0)).then((url) => console.log(JSON.stringify({ url })));
