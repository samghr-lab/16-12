/* [SIMULATED] Fault simulator for the decision trees. A "device" here is a plain object: nothing runs on any computer and nothing in the platform imports this yet.
   Batch 1: network, a 169.254 address (leaf N-4, and N-DHCPSVC when the DHCP Client service is stopped). A scenario builds a broken device; read() gives what the device would report (a key it cannot read is OMITTED, never guessed);
   the tree engine picks the leaf; renewDhcp() models `-Id dhcp` of agent/repair/VeloDesk-Repair.ps1 (a test compares the two); verify() asks the tree's own question,
   "does the gateway reply?", a second time. The trees and the engine are passed in by the caller (as for the bot); nothing about them changes. */

const APIPA = /^169\.254\./;
const nic = (x = {}) => ({ name: "Ethernet", index: 3, ip: "169.254.3.4", dhcp: true, gateway: false, ...x });
const device = (x = {}) => ({
  adapters: [nic()], dhcpService: { status: "Running", startType: "Automatic" },
  server: "answers",          // answers | silent | no_gateway : what a renew gets
  gatewayReplies: true, relapses: false, othersAffected: false, linkLight: "ok", unreadable: [],
  ...x,
});

const S = (title, expect, build = {}) => Object.freeze({ title, expect: Object.freeze(expect), build: () => device(typeof build === "function" ? build() : build) });
const ok = { leaf: "N-4", run: "verified:address_and_gateway", end: "verified" };
const failed = (run) => ({ leaf: "N-4", run, end: "escalate" });
export const SCENARIOS = Object.freeze({
  n4_lease_lost: S("The lease was lost and the DHCP server answers again", ok),
  n4_client_stopped: S("The DHCP Client service is stopped, not disabled", { ...ok, leaf: "N-DHCPSVC" }, () => ({ dhcpService: { status: "Stopped", startType: "Manual" } })),
  n4_second_adapter_healthy: S("One adapter is self-assigned, another one is healthy", ok, () => ({ adapters: [nic({ name: "Wi-Fi", index: 7, ip: "10.0.0.9", gateway: true }), nic()] })),
  n4_server_silent: S("No DHCP answer (server down or scope full)", failed("failed:no_address_after_renew_escalate_network"), { server: "silent" }),
  n4_lease_without_gateway: S("An address arrives without a gateway", failed("failed:no_address_after_renew_escalate_network"), { server: "no_gateway" }),
  n4_gateway_silent: S("Address and gateway arrive but the gateway does not reply", failed("unknown:gateway_no_reply"), { gatewayReplies: false }),
  n4_relapse: S("The address falls back to 169.254 right after the renewal", failed(ok.run), { relapses: true }),
  n4_service_disabled: S("The DHCP Client service is disabled", failed("blocked:dhcp_service_disabled"), () => ({ dhcpService: { status: "Stopped", startType: "Disabled" } })),
  n4_dhcp_off_on_adapter: S("DHCP is off on the self-assigned adapter", failed("blocked:dhcp_disabled_static_policy"), () => ({ adapters: [nic({ dhcp: false })] })),
  n4_others_affected: S("Other devices are affected too", { leaf: "N-GATE", run: null, end: "escalate" }, { othersAffected: true, server: "silent" }),
  n4_cable_dead: S("No link light: a cable comes before any address work", { leaf: "N-1", run: null, end: "guided" }, { linkLight: "dead" }),
  n4_address_unreadable: S("The address could not be read", { leaf: null, run: null, end: "escalate" }, { unreadable: ["ip"] }),
});

export function read(d) {
  const f = { others_affected: d.othersAffected, link_light: d.linkLight, dhcp_client: d.dhcpService.startType === "Disabled" ? "disabled" : d.dhcpService.status === "Running" ? "running" : "stopped" };
  if (!d.unreadable.includes("ip")) f.ip_apipa = d.adapters.some((a) => APIPA.test(a.ip));
  return f;
}

export function diagnose(d, { trees, decide }) {
  const r = decide({ entry: "network", symptom: "أ", facts: read(d) }, trees);
  return { leaf: r.source === "leaf" ? r.leaf : null, cls: r.cls, reason: r.reason || null };
}

/* -> { status, reason, adapter }. A refusal changes nothing on the device. */
export function renewDhcp(d) {
  const out = (status, reason, adapter = null) => ({ status, reason, adapter });
  if (!d.adapters.length) return out("blocked", "no_adapter_up");
  const bad = d.adapters.filter((a) => APIPA.test(a.ip)); if (!bad.length) return out("not_needed", "no_self_assigned_address");
  const t = bad.find((a) => a.dhcp); if (!t) return out("blocked", "dhcp_disabled_static_policy");
  if (d.dhcpService.startType === "Disabled") return out("blocked", "dhcp_service_disabled");
  d.dhcpService.status = "Running";
  if (d.server !== "silent") { t.ip = "10.0.0.20"; t.gateway = d.server === "answers"; }
  if (APIPA.test(t.ip) || !t.gateway) return out("failed", "no_address_after_renew_escalate_network", t.name);
  return d.gatewayReplies ? out("verified", "address_and_gateway", t.name) : out("unknown", "gateway_no_reply", t.name);
}

/* a second look, later than the script's own: the lease is still there and the gateway replies */
export function verify(d, adapter) {
  const a = d.adapters.find((x) => x.name === adapter); if (!a) return false;
  if (d.relapses) { a.ip = "169.254.3.4"; a.gateway = false; }
  return !APIPA.test(a.ip) && a.gateway && d.gatewayReplies;
}

const RENEWS = ["N-4", "N-DHCPSVC"];   // the leaves whose action is the dhcp script

/* one scenario from fault to verdict. Only these leaves run anything. end: verified | guided | escalate */
export function simulate(id, engine) {
  if (!Object.prototype.hasOwnProperty.call(SCENARIOS, id)) throw new Error("unknown scenario: " + id);
  const d = SCENARIOS[id].build(), facts = read(d), found = diagnose(d, engine);
  if (!RENEWS.includes(found.leaf) || found.reason) return { id, facts, ...found, run: null, end: found.cls === "G" ? "guided" : "escalate", simulated: true };
  const r = renewDhcp(d), good = r.status === "verified" && verify(d, r.adapter);
  return { id, facts, ...found, run: r.status + ":" + r.reason, end: good ? "verified" : "escalate", simulated: true };
}
