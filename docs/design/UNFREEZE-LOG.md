# Unfreeze log

| Date | Item | What | Old sha256 | New | Approved by |
|---|---|---|---|---|---|
| 2026-12-28 | `public/demo` | deleted | `index.html` a9016a26451d1802af07c3bcef87490eef3c425e29b80d5ad65b7a5c95b665f2 (other files in git history) | none | owner, written in chat |
| 2026-12-28 | `public/fix` (old Phase 1 agent and self-service site) | deleted | `VeloDesk-Agent.ps1` 7f4aa8b18fc9940a252123c6440d6709ec8c5ad9abbf288c74f935cc71707cdd | none | owner, written in chat |
| 2026-12-28 | `lib/fix` | open for ADDING fixes only | | | owner, written in chat |
| 2026-12-29 | `lib/fix/catalog.mjs` (`slow`) | deletes only files older than 7 days, never through junctions / reparse points | 02f85a4537bcf7fd48eb08c72bf2f95db839d80ddc31eb3e5e4993fc6b5bc235 | 8fdbe60d3f03a246f51a5078eff8bbce33072ba2c49e69b7c957be5fe7aeaacb | owner, written in chat |
| 2026-12-29 | `agent/endpoint/VeloDesk-EndpointAgent.ps1` | regenerated from the catalog; sha pin updated (S5-DM4 and agent interop) | 74a7b2a7d65e35f0f59e1805010ff14c881419a5a5ee16f8393f2827cbd7e5d9 | 8b73783e8949fc7605f3fd166637bbe2b6d24439791e517906f05f7eaf3513eb | owner, written in chat |
| 2026-12-29 | `agent/device/VeloDesk-DeviceAgent.ps1` | shared core regenerated from the Endpoint Agent (not pinned) | 0a542cff3be619682978fe860795856f209d0ae459f8c04d6f146e5308833099 | aacdbb17d1e30c554f3961793e2c6b8b9b0b3d576d938632376dc7dc5afd51d7 | follows from the row above |

Still frozen: decision trees (`scenario-gym/trees`). The EndpointAgent sha pin is the newest value above.
