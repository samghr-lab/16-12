#!/usr/bin/env node
/* Demo of the SIMULATED company: node tools/directory-demo.mjs. Fictional data, nothing leaves this process. */
import { DIRECTORY_ACTIONS, createDirectoryActions, createDirectorySim } from "../lib/platform/directory-sim.mjs";

const directory = createDirectorySim(), log = [], { run } = createDirectoryActions({ directory, audit: (e) => log.push(e) });
const who = { requestedBy: "karim@acme.test", approvedBy: "tech@velodesk.test", identityVerified: true, execute: true };
const show = (title, action, target, extra = {}) => { const r = run(action, { ...who, target, ...extra }); console.log(title.padEnd(44), action.padEnd(28), r.status, "(" + r.reason + ")" + (r.changedIn ? " -> " + r.changedIn : "")); };
console.log("SIMULATED Active Directory + Entra ID (" + Object.keys(DIRECTORY_ACTIONS).length + " actions)\n");
show("Karim is locked: no approval yet", "sd_task:unlock", "karim@acme.test", { approvedBy: null });
show("Karim is locked: identity not checked", "sd_task:unlock", "karim@acme.test", { identityVerified: false });
show("Karim is locked: approved", "sd_task:unlock", "karim@acme.test");
show("Salma's password expired", "sd_task:pw_reset", "salma@acme.test");
show("Ines forwards mail to a stranger", "rules_fix", "ines@acme.test");
show("Ines: unknown app and delegate", "review_backdoors", "ines@acme.test");
show("Finance file is corrupt", "version_history_restore", "finance/budget.xlsx");
show("Privileged account is refused", "sd_task:unlock", "admin@acme.test");
console.log("\naudit entries:", log.length);
