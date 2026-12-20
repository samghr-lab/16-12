// An integrated, time-driven model of a small Microsoft hybrid estate. ONE source of truth; every view is derived from it:
//   AD (users, lockout, password state)  --Entra Connect delta sync every 30 min-->  Entra ID (users, roles, MFA, licenses)
//   Entra state -> Microsoft Graph (served by lib/graph-sim.mjs over HTTP)
//   Windows 11 devices (domain/hybrid joined) in network segments; GPO refresh (~90-120 min) needs a path to a DC;
//   Microsoft Defender signature updates (every 8 h) need internet; a threat is caught only with fresh signatures.
//   Network faults (partition a segment from the DC / internet) therefore ripple into GPO drift, stale signatures, sign-in failures.
// Result is [simulated]: this models documented behaviour with stated assumptions (marked ASSUMPTION). It is not a real estate.
const MIN = 60000, H = 3600000, D = 86400000;
const pad = (n) => String(n).padStart(2, "0");
const adDate = (t) => { const d = new Date(t); return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const isoDate = (t) => new Date(t).toISOString().slice(0, 19) + "Z";

export function createWorld(opts = {}) {
  const o = { users: 60, seed: 42, cloudAdmins: 2, guests: 3, leavers: 0, dormant: 0, noMfa: 0, ...opts };
  let s = o.seed; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const W = { t: Date.now(), log: [] };
  W.net = { HQ: { dc: true, internet: true }, Branch: { dc: true, internet: true }, Remote: { dc: false, internet: true } }; // Remote = home workers without VPN
  W.gpos = [{ id: "gpo-baseline", name: "Workstation baseline", ou: "OU=Workstations", enabled: true, enforced: false, version: 1, settings: { defenderRealtime: true, firewall: true, screenLockMin: 10, minPwdLen: 12 } }];
  W.sync = { last: W.t, everyMin: 30 };
  W.entra = { securityDefaults: true, ca: [], users: [] };
  W.ad = { users: [] };
  W.devices = [];
  const log = (m) => W.log.push([W.t, m]);

  const mkDevice = (u, i) => {
    const seg = i % 10 === 0 ? "Branch" : i % 10 === 1 ? "Remote" : "HQ";
    return { name: "PC-" + u.sam.toUpperCase(), user: u.sam, segment: seg, ou: "OU=Workstations", os: "Windows 11 24H2", joined: "hybrid", clockSkewS: 0,
      nextGpo: W.t + Math.floor(rnd() * 90) * MIN, gpo: { applied: [{ id: "gpo-baseline", ver: 1 }], settings: { ...W.gpos[0].settings } }, lastGpoRefresh: W.t - Math.floor(rnd() * 90) * MIN,
      defender: { enabled: true, sigUpdated: W.t - Math.floor(rnd() * 8) * H, nextSig: W.t + Math.floor(rnd() * 8) * H, threats: [] } };
  };
  for (let i = 0; i < o.users; i++) {
    const sam = "u" + i, last = W.t - (1 + Math.floor(rnd() * 60)) * D;
    const u = { sam, upn: `${sam}@corp.local`, enabled: true, locked: false, pwdExpired: false, dept: ["IT", "HR", "Sales", "Finance", "Ops"][i % 5], privileged: false, pwdLastSet: W.t - 90 * D, lastLogon: last };
    W.ad.users.push(u);
    W.entra.users.push({ upn: `${sam}@corp.com`, sam, enabled: true, type: "Member", dept: u.dept, manager: true, lastSignIn: last, licensed: true, roles: [], mfa: true });
    W.devices.push(mkDevice(u, i));
  }
  const byIdx = (arr, from, k) => arr.slice(from, from + k);
  let cur = 2;                                                       // keep u0,u1 as untouched control accounts
  const pickUsers = (k) => { const r = byIdx(W.ad.users, cur, k); cur += k; return r; };
  pickUsers(o.dormant).forEach((u) => { const t = W.t - (120 + Math.floor(rnd() * 300)) * D, e = W.entra.users.find((x) => x.sam === u.sam); u.lastLogon = t; e.lastSignIn = t; });
  pickUsers(o.noMfa).forEach((u) => { W.entra.users.find((x) => x.sam === u.sam).mfa = false; });
  for (let i = 0; i < o.cloudAdmins; i++) W.entra.users.push({ upn: `cloudadmin${i}@corp.com`, sam: "", enabled: true, type: "Member", dept: "IT", manager: true, lastSignIn: W.t - 2 * D, licensed: true, roles: ["Global Administrator"], mfa: false });
  for (let i = 0; i < o.guests; i++) W.entra.users.push({ upn: `guest${i}_ext#EXT#@corp.onmicrosoft.com`, sam: "", enabled: true, type: "Guest", dept: "", manager: false, lastSignIn: W.t - 20 * D, licensed: false, roles: [], mfa: null });

  const adUser = (sam) => W.ad.users.find((u) => u.sam === sam), entraOf = (sam) => W.entra.users.find((e) => e.sam === sam);
  const applyGpo = (d) => { const g = W.gpos.filter((x) => x.enabled && (x.ou === d.ou || x.ou === "DOMAIN")).sort((a, b) => a.enforced - b.enforced);
    d.gpo = { applied: g.map((x) => ({ id: x.id, ver: x.version })), settings: Object.assign({}, ...g.map((x) => x.settings)) }; d.lastGpoRefresh = W.t; };
  const runSync = () => { for (const u of W.ad.users) { let e = entraOf(u.sam); if (!e) { e = { upn: u.upn.replace("corp.local", "corp.com"), sam: u.sam, enabled: u.enabled, type: "Member", dept: u.dept, manager: true, lastSignIn: u.lastLogon, licensed: false, roles: [], mfa: false }; W.entra.users.push(e); } else e.enabled = u.enabled; } W.sync.last = W.t; log("entra-connect delta sync"); };

  const tick = () => {
    if (W.net.HQ.dc && W.net.HQ.internet && W.t - W.sync.last >= W.sync.everyMin * MIN) runSync();   // the sync server lives in HQ
    for (const d of W.devices) { const seg = W.net[d.segment];
      if (W.t >= d.nextGpo) { if (seg.dc) { applyGpo(d); d.nextGpo = W.t + (90 + Math.floor(rnd() * 30)) * MIN; } else d.nextGpo = W.t + 5 * MIN; }
      if (W.t >= d.defender.nextSig) { if (seg.internet) { d.defender.sigUpdated = W.t; d.defender.nextSig = W.t + 8 * H; } else d.defender.nextSig = W.t + 5 * MIN; } }
  };
  const api = {
    W, now: () => W.t,
    advance(minutes) { for (let m = 0; m < minutes; m += 5) { W.t += 5 * MIN; tick(); } },
    // ---- actions (what happens in the estate) ----
    disableUser(sam) { adUser(sam).enabled = false; log("AD: disabled " + sam); },
    lockUser(sam) { adUser(sam).locked = true; },
    expirePassword(sam) { adUser(sam).pwdExpired = true; },
    editGpo(id, patch) { const g = W.gpos.find((x) => x.id === id); Object.assign(g.settings, patch); g.version++; log("GPO " + id + " v" + g.version); },
    setNet(seg, patch) { Object.assign(W.net[seg], patch); log("net " + seg + " " + JSON.stringify(patch)); },
    setClockSkew(name, s2) { W.devices.find((d) => d.name === name).clockSkewS = s2; },
    // ASSUMPTION: a threat is detected and quarantined only if real-time protection is on (via GPO) AND signatures are < 7 days old.
    infect(name, threat) { const d = W.devices.find((x) => x.name === name), fresh = (W.t - d.defender.sigUpdated) < 7 * D, caught = d.gpo.settings.defenderRealtime && d.defender.enabled && fresh;
      d.defender.threats.push({ name: threat, status: caught ? "quarantined" : "active" }); return caught; },
    // ---- views: the shapes real tools/APIs would show ----
    adExport: () => W.ad.users.map((u) => ({ samaccountname: u.sam, userprincipalname: u.upn, enabled: u.enabled ? "True" : "False", lastlogondate: adDate(u.lastLogon), passwordlastset: adDate(u.pwdLastSet), passwordneverexpires: "False", manager: "boss", department: u.dept, privileged: u.privileged ? "True" : "False" })),
    entraExport: () => W.entra.users.map((e) => ({ userprincipalname: e.upn, onpremsam: e.sam, accountenabled: e.enabled ? "True" : "False", usertype: e.type, onpremsync: e.sam ? "True" : "False", department: e.dept, manager: e.manager ? "boss@corp.com" : "", lastsignin: isoDate(e.lastSignIn), licenses: e.licensed ? "SPE_E3" : "", roles: e.roles.join(";"), mfaregistered: e.mfa === null ? "" : e.mfa ? "True" : "False" })),
    graphScenario: () => ({ securityDefaults: W.entra.securityDefaults, tenant: { ca: W.entra.ca, users: W.entra.users.map((e, i) => ({ id: "e" + i, userPrincipalName: e.upn, accountEnabled: e.enabled, userType: e.type, createdDateTime: isoDate(W.t - 500 * D), licensed: e.licensed, lastSignIn: e.type === "Guest" ? null : isoDate(e.lastSignIn), mfa: e.mfa === true, hasManager: e.manager, roles: e.roles })) } }),
    device(name) { const d = W.devices.find((x) => x.name === name), seg = W.net[d.segment], cur = Object.fromEntries(W.gpos.map((g) => [g.id, g.version]));
      return { name: d.name, os: d.os, user: d.user, segment: d.segment, dcReachable: seg.dc, internetReachable: seg.internet, clockSkewS: d.clockSkewS,
        gpoStale: d.gpo.applied.some((a) => a.ver !== cur[a.id]), gpoSettings: d.gpo.settings, lastGpoRefreshMin: Math.round((W.t - d.lastGpoRefresh) / MIN),
        defender: { realtime: d.gpo.settings.defenderRealtime && d.defender.enabled, sigAgeH: Math.round((W.t - d.defender.sigUpdated) / H), threats: d.defender.threats } }; },
    // facts in the vocabulary of scenario-gym/trees (what a VeloDesk agent could observe on the device)
    gymFacts(name) { const d = W.devices.find((x) => x.name === name), seg = W.net[d.segment], u = adUser(d.user), f = { others_affected: W.devices.filter((x) => x.segment === d.segment).length > 1 && !seg.dc };
      if (!seg.dc) f.dc_unreachable = true;
      if (!u.enabled) f.account_state = "disabled"; else if (u.locked) f.account_state = "locked"; else if (u.pwdExpired) f.account_state = "expired";
      if (Math.abs(d.clockSkewS) > 300) { f.clock_skew_over_policy = true; f.skew_measured = d.clockSkewS; f.policy_limit = 300; }
      f.internet_ok = seg.internet; return f; },
    // ---- ground truth, computed ONLY from the world (never from VeloDesk code) ----
    oracle() {
      const whoOf = (e) => { const a = e.sam && adUser(e.sam); return a ? a.upn : e.upn; };
      const members = W.entra.users.filter((e) => e.type === "Member"), idle = (t) => (W.t - t) / D > 90, out = { leaverGap: new Set(), dormant: new Set(), noMfa: new Set(), unusedLicenses: new Set(), staleGpoDevices: new Set(), staleSigDevices: new Set() };
      for (const e of members) { const a = e.sam && adUser(e.sam), aOn = a ? a.enabled : null, last = Math.max(a ? a.lastLogon : 0, e.lastSignIn);
        if (a && aOn === false && e.enabled) out.leaverGap.add(whoOf(e));
        if ((aOn === true || e.enabled) && idle(last)) out.dormant.add(whoOf(e));
        if (e.enabled && e.mfa === false) out.noMfa.add(whoOf(e));
        if (e.licensed && (!e.enabled || idle(e.lastSignIn))) out.unusedLicenses.add(whoOf(e)); }
      for (const d of W.devices) { const v = api.device(d.name); if (v.gpoStale) out.staleGpoDevices.add(d.name); if (v.defender.sigAgeH >= 72) out.staleSigDevices.add(d.name); }
      return out; },
  };
  return api;
}
