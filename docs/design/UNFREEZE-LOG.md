# Unfreeze log

| Date | Item | What | Old sha256 | New | Approved by |
|---|---|---|---|---|---|
| 2026-12-28 | `public/demo` | deleted | `index.html` a9016a26451d1802af07c3bcef87490eef3c425e29b80d5ad65b7a5c95b665f2 (other files in git history) | none | owner, written in chat |
| 2026-12-28 | `public/fix` (old Phase 1 agent and self-service site) | deleted | `VeloDesk-Agent.ps1` 7f4aa8b18fc9940a252123c6440d6709ec8c5ad9abbf288c74f935cc71707cdd | none | owner, written in chat |
| 2026-12-28 | `lib/fix` | open for ADDING fixes only | | | owner, written in chat |
| 2026-12-29 | `agent/enterprise/playbooks/dns.ps1` | verification answers unknown without IP connectivity, never success | 123f76d7ad430cf08ea33b5fc8e9a6efbe134dd35635676f87eb95d20160cf60 | 1adfbb10cea7e16d9958c7339ba53f0ac2bc4667abbb18a76aa679489a851d8e | owner, written in chat |
| 2026-12-29 | `agent/enterprise/playbooks/apipa_dhcp.ps1` | release/renew only the 169.254 DHCP adapters; a disabled DHCP service is refused | 7fad7b0f76e6d4de424dfd0ab5c0730ada3438028fbbcc86dd68257cda3d9edb | ef17f6a268f201bd0ab86516f162fa39985dd6b60c3c5848fd0a54aec7217af6 | owner, written in chat |
| 2026-12-29 | `lib/fix/catalog.mjs` (`slow`) | deletes only files older than 7 days, never through junctions / reparse points | 02f85a4537bcf7fd48eb08c72bf2f95db839d80ddc31eb3e5e4993fc6b5bc235 | 8fdbe60d3f03a246f51a5078eff8bbce33072ba2c49e69b7c957be5fe7aeaacb | owner, written in chat |
| 2026-12-29 | `agent/endpoint/VeloDesk-EndpointAgent.ps1` | regenerated from the catalog; sha pin updated (S5-DM4 and agent interop) | 74a7b2a7d65e35f0f59e1805010ff14c881419a5a5ee16f8393f2827cbd7e5d9 | 8b73783e8949fc7605f3fd166637bbe2b6d24439791e517906f05f7eaf3513eb | owner, written in chat |
| 2026-12-29 | `agent/device/VeloDesk-DeviceAgent.ps1` | shared core regenerated from the Endpoint Agent (not pinned) | 0a542cff3be619682978fe860795856f209d0ae459f8c04d6f146e5308833099 | aacdbb17d1e30c554f3961793e2c6b8b9b0b3d576d938632376dc7dc5afd51d7 | follows from the row above |
| 2026-12-29 | `agent/endpoint/VeloDesk-EndpointAgent.ps1` | `Get-VdTempCount` counts files older than 7 days without reparse points, null when it cannot; slow needs a fault observed before | 8b73783e8949fc7605f3fd166637bbe2b6d24439791e517906f05f7eaf3513eb | 10e03d3f80234c6e53301b29c8e84a86f76354c1a3b0a5d34b0f97a36328a59c | owner, written in chat |
| 2026-12-29 | `agent/device/VeloDesk-DeviceAgent.ps1` | shared core regenerated (not pinned) | aacdbb17d1e30c554f3961793e2c6b8b9b0b3d576d938632376dc7dc5afd51d7 | 8a61e1bfba26a6b0291b7b411c841357e001d3c2741b2702943947fe980b649e | follows from the row above |
| 2026-12-29 | `agent/enterprise/playbooks/apipa_dhcp.ps1` | success only if each renewed adapter's gateway replies, otherwise unknown | ef17f6a268f201bd0ab86516f162fa39985dd6b60c3c5848fd0a54aec7217af6 | bbf8a5aa0b327c6f900fd59188f448dce26d80d9dfa03ba30ad6059ff08bc010 | owner, written in chat |
| 2026-12-30 | `scenario-gym/trees/field.mjs` | leaf FD-1.7 only: `approval: approver` | 27d074ef4a951ec9f1f538b4451d85cc1e25c39d2eb4b02d1dcd6217538a8282 | e5ff0023a8989e9c8df4084fcc0705fb3d9e5a4d76686cf90c24b3d1c1f1e965 | owner, written in chat |
| 2026-12-30 | `agent/repair/VeloDesk-Repair.ps1` | dhcp part only: verified only if the gateway replies, otherwise unknown | 18406bfd837946355941333e31be43365b0b58a33d407d3dcee1811da0338984 | 299dda0735c1df2945b1f3a276bd08ef53e98190cdb35fc77769b165c839c069 | owner, written in chat |
| 2027-01-01 | `agent/enterprise/VeloDesk-Probes.ps1` | remove the TeamViewer id probe only (no remote access in VeloHood) | 90b1f89f6738e2777e6c6e526f94be211179a675982d693318af26dc142d5645 | 31881ec5b2e525aa0607df3d77584a4a36ae29bbc77ab9ca5d5183d7ca9f4ba4 | owner, written in chat |

Still frozen: decision trees (`scenario-gym/trees`), and the rest of `agent/enterprise` (the unfreeze of 2026-12-29 covers the two playbooks above only). The EndpointAgent sha pin is the newest EndpointAgent value above.
