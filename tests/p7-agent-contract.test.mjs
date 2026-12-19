/* P7 security contract S1/S2 as source scans over every agent script (evidence level: [source-scan], T0; a text scan, NOT a proof: an obfuscated call such as `& "$a$b" $cmd` is not caught (reviewer finding, 2026-12-19). The real defences are the runtime guard Get-StepTool and the signed catalog; says nothing about runtime on Windows).
   S1 no free-form command from the network: no Invoke-Expression/iex, no -EncodedCommand; the ONE dynamic scriptblock is Invoke-VdStep, which refuses any step that Get-StepTool does not map.
   S2 outbound only: the agents never open a listening socket (no HttpListener/TcpListener/Start-Listen). Outbound TcpClient in a probe is allowed. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import path from "node:path";
const ROOT = path.resolve(import.meta.dirname, ".."), AG = path.join(ROOT, "agent");
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === "tests" ? [] : walk(path.join(d, e.name))) : /\.ps1$/i.test(e.name) ? [path.join(d, e.name)] : []);
const files = walk(AG), rel = (f) => path.relative(ROOT, f).split(path.sep).join("/"), src = (f) => fs.readFileSync(f, "utf8");
const strip = (s) => s.replace(/<#[\s\S]*?#>/g, "").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n"); /* comments may name the banned things */

test("P7-C0 the scan covers every agent script (a new folder cannot hide from it)", () => {
  assert.ok(files.length >= 20, "agent scripts found: " + files.length);
  for (const must of ["agent/device/VeloDesk-DeviceAgent.ps1", "agent/endpoint/VeloDesk-EndpointAgent.ps1", "agent/enterprise/VeloDesk-EnterpriseAgent.ps1"]) assert.ok(files.map(rel).includes(must), must);
});
test("P7-C1 S1: no Invoke-Expression/iex and no -EncodedCommand in any agent script", () => {
  const bad = files.filter((f) => /Invoke-Expression|(^|[\s;(|&])iex(\s|$)|-EncodedCommand|-enc\s+[A-Za-z0-9+\/=]{20,}/i.test(strip(src(f)))).map(rel);
  assert.deepEqual(bad, []);
});
test("P7-C2 S1: [scriptblock]::Create exists only in Invoke-VdStep of the two fix agents, behind the Get-StepTool guard, never fed by anything else", () => {
  const hits = files.filter((f) => /\[scriptblock\]::Create/i.test(strip(src(f)))).map(rel).sort();
  assert.deepEqual(hits, ["agent/device/VeloDesk-DeviceAgent.ps1", "agent/endpoint/VeloDesk-EndpointAgent.ps1"]);
  for (const h of hits) {
    const s = strip(src(path.join(ROOT, h))), n = (s.match(/\[scriptblock\]::Create/gi) || []).length; assert.equal(n, 1, h + ": exactly one use");
    const m = s.match(/function Invoke-VdStep\(\[string\]\$Step\)\{[\s\S]*?\n\}/); assert.ok(m, h + ": Invoke-VdStep found");
    assert.match(m[0], /\$tool=Get-StepTool \$Step; if\(-not \$tool\)\{return @\{tool='powershell';exitCode=1\}\}/, h + ": an unmapped step is never run");
    assert.ok(m[0].indexOf("Get-StepTool") < m[0].indexOf("[scriptblock]::Create"), h + ": the guard comes first");
  }
});
test("P7-C3 S1: the step text comes from the file's own catalog table: $x is a $F[...] entry and the only Invoke-VdStep call iterates $x.c", () => {
  for (const h of ["agent/device/VeloDesk-DeviceAgent.ps1", "agent/endpoint/VeloDesk-EndpointAgent.ps1"]) {
    const s = strip(src(path.join(ROOT, h)));
    const calls = [...s.matchAll(/Invoke-VdStep\s+([^\s;)}]+)/g)].map((m) => m[1]).filter((c) => c !== "$Step"); assert.deepEqual(calls, ["$st"], h + ": one call, with $st");
    assert.match(s, /foreach\(\$st in \(\$x\.c -split '; '\)\)\{[^}]*Invoke-VdStep \$st/, h + ": $st iterates the table command $x.c");
    assert.match(s, /\$x=\$F\[/, h + ": $x is taken from the $F catalog table");
    assert.ok(!/\$(req|order|body|resp|response)\.(\w*[Cc]ommand|script|steps?)\b/.test(s), h + ": no command/script/steps field of a request or response is read");
  }
});
test("P7-C4 S2: no listening socket anywhere", () => {
  const bad = files.filter((f) => /HttpListener|TcpListener|UdpClient\s*\(\s*\d|\[System\.Net\.Sockets\.Socket\].*Listen|netsh\s+http\s+add\s+urlacl/i.test(strip(src(f)))).map(rel);
  assert.deepEqual(bad, []);
});
test("P7-C5 the only network client in the agents is outbound (TcpClient/WebRequest/Invoke-WebRequest), listed so a new one is noticed", () => {
  const found = {}; for (const f of files) { const s = strip(src(f)); for (const [k, re] of Object.entries({ TcpClient: /System\.Net\.Sockets\.TcpClient/, InvokeWebRequest: /Invoke-WebRequest/, InvokeRestMethod: /Invoke-RestMethod/, WebClient: /Net\.WebClient|HttpClient/ })) if (re.test(s)) (found[k] ||= []).push(rel(f)); }
  assert.deepEqual(Object.keys(found).sort(), ["InvokeWebRequest", "TcpClient"].sort(), JSON.stringify(found));
});
