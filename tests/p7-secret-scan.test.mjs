/* P7 S10: no secrets in Git. Evidence: [source-scan] of every tracked file (git ls-files) for well-known secret SHAPES. It cannot find a secret with no recognisable shape; that is stated, not hidden.
   Fake values in tests must be built by concatenation (as tests/coach-secrets does), so that a literal in the repository never matches a real secret shape. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process"; import { fileURLToPath } from "node:url";
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const SHAPES = Object.freeze({
  private_key_block: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[ \t]*\r?\n?[A-Za-z0-9+\/=\r\n]{80,}/, aws_access_key: /\bAKIA[0-9A-Z]{16}\b/, google_api_key: /\bAIza[0-9A-Za-z_-]{35}\b/, github_token: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, github_pat: /\bgithub_pat_[A-Za-z0-9_]{50,}\b/,
  slack_token: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, groq_key: /\bgsk_[A-Za-z0-9]{24,}\b/, openai_like: /\bsk-[A-Za-z0-9]{32,}\b/, azure_client_secret: /\b[A-Za-z0-9_~.-]{3}8Q~[A-Za-z0-9_~.-]{30,}\b/, jwt: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
});
/* documented fakes: this test file exists to prove that log redaction removes secret-shaped values, so it must contain secret-shaped FAKES. Reviewed 2026-12-19; any other file or shape is NOT allowed. */
export const ALLOW = Object.freeze({ "tests/coach-secrets.test.mjs": ["google_api_key", "groq_key"] });
const files = () => execFileSync("git", ["ls-files", "-z"], { cwd: ROOT }).toString().split("\0").filter(Boolean).filter((f) => !/\.(png|jpg|jpeg|gif|ico|woff2?|ttf|zip|bundle|pfx|cer|exe|dll|pdf)$/i.test(f));
export function scan(list, read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8")) { const hits = []; for (const f of list) { let t; try { t = read(f); } catch { continue; } if (t.length > 3_000_000) continue; for (const [name, re] of Object.entries(SHAPES)) { const m = re.exec(t); if (m && !(ALLOW[f] || []).includes(name)) hits.push({ file: f, shape: name, line: t.slice(0, m.index).split("\n").length }); } } return hits; }
test("P7-SC1 the scanner finds each secret shape (built by concatenation, so this file cannot trip itself; a private-key HEADER alone is a placeholder, a header followed by a key body is a hit) and ignores ordinary text", () => {
  const fake = { private_key_block: "-----BEGIN " + "PRIVATE KEY-----\n" + "A".repeat(100), aws_access_key: "AK" + "IA" + "ABCDEFGHIJKLMNOP", google_api_key: "AI" + "za" + "A".repeat(35), github_token: "gh" + "p_" + "a".repeat(36), github_pat: "github" + "_pat_" + "A".repeat(60), slack_token: "xo" + "xb-" + "1234567890-abcdef", groq_key: "gs" + "k_" + "a".repeat(30), openai_like: "s" + "k-" + "a".repeat(40), azure_client_secret: "abc" + "8Q" + "~" + "x".repeat(34), jwt: "ey" + "J" + "a".repeat(20) + ".ey" + "J" + "b".repeat(20) + "." + "c".repeat(20) };
  for (const [k, v] of Object.entries(fake)) assert.deepEqual(scan(["x"], () => "const a = '" + v + "';").map((h) => h.shape), [k], k);
  assert.deepEqual(scan(["x"], () => "const key = process.env.GRAPH_CLIENT_SECRET; // placeholder, set in the server environment\nsk-short AKIA12"), []);
});
test("P7-SC2 no tracked file contains a well-known secret shape", () => { const hits = scan(files()); assert.deepEqual(hits, [], "secret-shaped content in: " + hits.map((h) => h.file + ":" + h.line + " (" + h.shape + ")").join(", ")); });
test("P7-SC3 no tracked file is a key/certificate store or an env file with values; .env.example (if any) holds only placeholders", () => {
  const list = files(); const bad = list.filter((f) => /(^|\/)(\.env(\.[a-z]+)?|.*\.pfx|.*\.p12|.*\.pem|id_rsa|id_ecdsa|.*\.key)$/i.test(f) && !/\.env\.example$/.test(f)); assert.deepEqual(bad, []);
  for (const f of list.filter((x) => /\.env\.example$/.test(x))) for (const line of fs.readFileSync(path.join(ROOT, f), "utf8").split("\n")) { const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line); if (m && m[2].trim()) assert.match(m[2].trim(), /^(<[^>]*>|changeme|your[-_a-z]*|placeholder|xxx+|)$/i, f + " " + m[1]); }
});
test("P7-SC4 a private-key header without a body is a placeholder (not a hit); the allow-list is exactly the documented fakes", () => {
  assert.deepEqual(scan(["x"], () => "Set-Content $bk '-----BEGIN " + "PRIVATE KEY-----'"), []); assert.deepEqual(scan(["x"], () => "-----BEGIN " + "PRIVATE KEY-----\nTOPSECRET\n-----END " + "PRIVATE KEY-----"), []);
  assert.deepEqual(ALLOW, { "tests/coach-secrets.test.mjs": ["google_api_key", "groq_key"] }); assert.deepEqual(scan(["other.js"], () => "AI" + "za" + "A".repeat(35)).map((h) => h.shape), ["google_api_key"], "the allow-list is per file");
});
