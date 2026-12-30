/* Restarting a database needs an approval at every layer: the tree leaf, the route and the only executor (the directory simulator). [simulated] */
import test from "node:test"; import assert from "node:assert/strict";
import { TREES } from "../scenario-gym/trees/index.mjs";
import { routeFor } from "../lib/platform/action-routes.mjs";
import { createDirectoryActions, createDirectorySim } from "../lib/platform/directory-sim.mjs";

test("P26-1 leaf FD-1.7 asks an approver, the route asks a technician", () => {
  const leaf = TREES.field.leaves.find((l) => l.id === "FD-1.7");
  assert.deepEqual([leaf.cls, leaf.approval, [...leaf.actions]], ["X", "approver", ["service_restart:db"]]);
  assert.equal(routeFor("service_restart:db").route, "technician_approval");
});
test("P26-2 the executor changes nothing without another person's approval", () => {
  const directory = createDirectorySim(), { run } = createDirectoryActions({ directory });
  const go = (approvedBy) => run("service_restart:db", { target: "db", requestedBy: "tech@acme.test", approvedBy, execute: true });
  assert.equal(go(null).reason, "approval_required");
  assert.equal(go("tech@acme.test").reason, "approver_must_be_another_person");
  assert.equal(directory.get().servers.services.db, "Stopped");
  assert.equal(go("lead@acme.test").status, "verified");
});
