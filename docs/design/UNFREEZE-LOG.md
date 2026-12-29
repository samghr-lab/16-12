# Unfreeze log

| Date | Item | What | Old sha256 | New | Approved by |
|---|---|---|---|---|---|
| 2026-12-28 | `public/demo` | deleted | `index.html` a9016a26451d1802af07c3bcef87490eef3c425e29b80d5ad65b7a5c95b665f2 (other files in git history) | none | owner, written in chat |
| 2026-12-28 | `public/fix` (old Phase 1 agent and self-service site) | deleted | `VeloDesk-Agent.ps1` 7f4aa8b18fc9940a252123c6440d6709ec8c5ad9abbf288c74f935cc71707cdd | none | owner, written in chat |
| 2026-12-28 | `lib/fix` | open for ADDING fixes only | | | owner, written in chat |
| 2026-12-29 | `agent/enterprise/playbooks/dns.ps1` | verification answers unknown without IP connectivity, never success | 123f76d7ad430cf08ea33b5fc8e9a6efbe134dd35635676f87eb95d20160cf60 | 1adfbb10cea7e16d9958c7339ba53f0ac2bc4667abbb18a76aa679489a851d8e | owner, written in chat |
| 2026-12-29 | `agent/enterprise/playbooks/apipa_dhcp.ps1` | release/renew only the 169.254 DHCP adapters; a disabled DHCP service is refused | 7fad7b0f76e6d4de424dfd0ab5c0730ada3438028fbbcc86dd68257cda3d9edb | 4ea60c2ae7ad986d1b75a2b2aabf25a1b84637d86735e8be0683707ad630e96c | owner, written in chat |

Still frozen: decision trees (`scenario-gym/trees`), and the rest of `agent/enterprise` (the unfreeze of 2026-12-29 covers these two playbooks only). The EndpointAgent sha pin is unchanged.
