/* decision-tree-requests-v1.md — service requests (access, joiners, leavers, licences). P4 PROPOSAL written by Claude; every change needs a named approval. */
export default { name: "requests", version: "v1", source: "decision-tree-requests-v1.md", entries: ["*"],
  verify: ["access_removed_verified", "activated_status", "app_does_its_job", "signin_by_user", "user_opens_requested_resource"],
  leaves: [
    { id: "RQ-APP", ref: "P4", layer: 1, entries: "*", when: { request: "app_access" }, cls: "X", actions: ["request:app_access"], approval: "approver", verify: ["user_opens_requested_resource"] },
    { id: "RQ-FOLDER", ref: "P4", layer: 1, entries: "*", when: { request: "folder_permission" }, cls: "X", actions: ["request:folder_permission"], approval: "approver", verify: ["user_opens_requested_resource"] },
    { id: "RQ-MAILBOX", ref: "P4", layer: 1, entries: "*", when: { request: "shared_mailbox" }, cls: "X", actions: ["request:shared_mailbox"], approval: "approver", verify: ["user_opens_requested_resource"] },
    { id: "RQ-GROUP", ref: "P4", layer: 1, entries: "*", when: { request: "group_membership" }, cls: "X", actions: ["request:group_membership"], approval: "approver", verify: ["user_opens_requested_resource"] },
    { id: "RQ-LICENSE", ref: "P4", layer: 1, entries: "*", when: { request: "license" }, cls: "X", actions: ["request:assign_license"], approval: "approver", verify: ["activated_status"] },
    { id: "RQ-INSTALL", ref: "P4", layer: 1, entries: "*", when: { request: "software_install" }, cls: "X", actions: ["catalog_install"], approval: "approver", verify: ["app_does_its_job"] },
    { id: "RQ-ONBOARD", ref: "P4", layer: 1, entries: "*", when: { request: "onboarding" }, cls: "X", actions: ["request:onboard_user"], approval: "manager", verify: ["signin_by_user"] },
    { id: "RQ-CONTRACTOR", ref: "P4", layer: 1, entries: "*", when: { request: "contractor_access" }, cls: "X", actions: ["request:contractor_access"], approval: "manager", verify: ["signin_by_user"] },
    { id: "RQ-OFFBOARD", ref: "P4", layer: 1, entries: "*", when: { request: "offboarding" }, cls: "X", actions: ["request:offboard_user"], approval: "manager", verify: ["access_removed_verified"] },
    { id: "RQ-DEVICE", ref: "P4", layer: 1, entries: "*", when: { request: "new_device" }, cls: "E", actions: ["escalate:purchase_decision"], evidence: ["user_role", "current_device"], verify: ["ticket_enriched"] },
  ] };
