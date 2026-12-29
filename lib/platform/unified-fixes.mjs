/* Unified fix registry. READ-ONLY inventory: one entry per repair family, saying where it is defined, where the definitions disagree and who can run it.
   It carries no command, grants no permission, routes nothing and NOTHING imports it at run time: the platform behaves exactly as before.
   The registry's own stance for every entry: approval, never automatic, maturity "simulated". What a source declares about itself is kept under `definitions`.
   PowerShell sources cannot be imported: their facts are transcribed here and tests/p19-unified-fixes.test.mjs checks them against the scripts.
   Every hand-written conflict quotes evidence from the source file; when the source changes, the test fails and the entry must be reviewed. */
import { CATALOG } from "../fix/catalog.mjs";
import { WAVE1_CARDS } from "../business/wave1-cards.mjs";
import { REGISTRY as BUSINESS } from "../business/fix-registry.mjs";
import { REPAIR_CARDS } from "./repair-cards.mjs";
import { OWNER_CONFIRMED } from "./execution-policy.mjs";

export const SOURCES = Object.freeze({
  catalog: "lib/fix/catalog.mjs", repairCards: "lib/platform/repair-cards.mjs", wave1: "lib/business/wave1-cards.mjs",
  business: "lib/business/fix-registry.mjs", routes: "lib/platform/action-routes.mjs",
  repairPs: "agent/repair/VeloDesk-Repair.ps1", wavePs: "agent/repair/VeloDesk-Wave.ps1",
  runner: "agent/enterprise/VeloDesk-Playbooks.ps1", enterprise: "agent/enterprise/VeloDesk-EnterpriseAgent.ps1", endpoint: "agent/endpoint/VeloDesk-EndpointAgent.ps1",
});
export const playbookFile = (id) => "agent/enterprise/playbooks/" + id + ".ps1";

/* playbook id -> [condition, verification, rollback], transcribed. null verification = the script reports "inconclusive" on success paths. */
export const PLAYBOOKS = Object.freeze({
  dns: ["IP connectivity works and names do not resolve", "names resolve again", null],
  apipa_dhcp: ["a self-assigned address and a DHCP adapter that is up", "no self-assigned address remains", "renew again"],
  proxy_hosts_autoip: ["target and test URL given, not imposed by policy", "the test URL answers", "previous proxy flag or hosts file restored"],
  wlan_vpn: ["WLAN service stopped, or a named VPN service and no remote session", "the service is running", "previous service state restored"],
  spooler_device: ["device spooler (not shared, not a server) and stopped", "stays running; a printed page is the proof", "stop again"],
  print_stuck_job: ["exactly one stuck job and its owner agrees", "job gone; a new job printing is the proof", null],
  outlook_offline_outbox: ["Outlook hung and drafts saved", "process gone; a test message is the proof", null],
  outlook_creds_ost: ["OST path, mailbox complete on server, archives backed up, Outlook closed", "old file kept; opening and sending is the proof", "rename the old file back"],
  onedrive_sync: ["employee session; resume, or reset with explicit confirmation", "client running; a file reaching the web is the proof", "start the client"],
  teams_cache: ["employee session, not in a meeting, new-Teams cache present", "folder set aside; sign-in and a test call are the proof", "rename the folder back"],
  teams_audio_mic: ["employee session, microphone denied for the user only", "permission allowed; being heard is the proof", "previous permission restored"],
  disk_smart: ["disk SMART healthy", "free space increased", null],
  startup_pending_reboot: ["a reboot is pending, work saved, employee agreed", "only provable after the restart", "cancel the scheduled restart"],
  time_sync: ["source reachable and skew above 60 s", "skew at or below 60 s", "stop the time service if it was stopped"],
  wu_reset: ["10% free, no pending reboot, updates not blocked; restore point taken", "update service running; the update finishing is the proof", "old folder renamed back"],
  tuntrust: ["service name given by the company, no signing in progress", "service running; the certificate detected is the proof", "stop the service if it was stopped"],
});

export const REPAIR_SCRIPT_IDS = Object.freeze({ spooler: {}, dhcp: {}, time_sync: {}, teams_cache: { consent: true }, disk_cleanup: {}, audio: {} });

/* Wave.ps1 gates: c = -Consent needed, a = -Approved needed (wave B always). */
const W = (wave, g = "") => Object.freeze({ wave, consent: g.includes("c"), approval: wave === "B" || g.includes("a") });
export const WAVE_SCRIPT = Object.freeze({
  privacy_permission_grant: W("A", "c"), "service_restart:WlanSvc": W("A"), "service_restart:wuauserv": W("A"), proxy_off: W("A", "ca"), ip_auto: W("A", "a"), hosts_clean: W("A", "a"),
  wifi_profile_forget: W("A", "c"), driver_enable: W("A", "a"), startup_disable: W("A", "c"), default_printer_set: W("A", "c"), port_wsd_to_tcp: W("A", "a"), snmp_status_disable: W("A", "a"),
  job_cancel_single: W("A", "c"), process_kill_reopen: W("A", "c"), addin_disable: W("A", "c"), sync_resume: W("A", "c"), onedrive_reset: W("A", "ca"), browser_clean: W("A", "c"),
  recycle_cleanup: W("A", "c"), update_cleanup: W("A", "a"), schedule_scan: W("A", "a"), power_plan_set: W("A"),
  winsock_reset: W("B", "c"), wu_reset: W("B"), sfc: W("B"), dism: W("B"), queue_purge: W("B"), credentials_clear: W("B", "c"), ost_rebuild: W("B", "c"), adware_clean: W("B"),
  driver_reinstall: W("B", "c"), app_repair: W("B", "c"), app_reinstall: W("B", "c"), catalog_install: W("B"),
});

/* Wave.ps1 repairs that belong to none of the four definition sources: no card, no playbook, no risk rating. */
export const UNCARDED = Object.freeze(["driver_enable", "power_plan_set", "default_printer_set", "port_wsd_to_tcp", "snmp_status_disable", "addin_disable", "browser_clean", "schedule_scan", "dism", "adware_clean", "driver_reinstall", "app_repair", "app_reinstall", "catalog_install"]);

const ev = (file, text) => Object.freeze({ file, text });
const C = (severity, text, ...evidence) => Object.freeze({ severity, text, evidence: Object.freeze(evidence) });
const WAVE = SOURCES.wavePs, REP = SOURCES.repairPs, CAT = SOURCES.catalog, W1 = SOURCES.wave1, RC = SOURCES.repairCards;

/* family -> source ids + conflicts */
const FAMILIES = {
  dns: { catalog: ["dns"], wave1: "dns", playbook: "dns", business: ["dns", "sd.dns_flush"], conflicts: [
    C("high", "مصدران للتأكيد: execution-policy يعتبر dns مؤكدًا من المالك، وfix-registry يبقيه غير مؤكَّد (review pending).", ev("lib/platform/execution-policy.mjs", "OWNER_CONFIRMED = Object.freeze({ dns: true })"), ev(SOURCES.business, 'review: "pending"')),
    C("medium", "maturity: بطاقة wave1 تقول verified_windows وتسمح AUTO، وrunner الـplaybooks يصف كل الملفات CLASSIFIED / SIMULATED.", ev(W1, 'proofLevel: "verified_windows"'), ev(SOURCES.runner, "CLASSIFIED / SIMULATED")),
    C("high", "تحقق الـplaybook يرجّع نجاح إذا انقطع اتصال IP بعد الإصلاح: الفحص يرجّع «ما فماش عطل أسماء» وقت ما يفشل الاتصال، والـverify يعكسو.", ev("agent/enterprise/VeloDesk-Probes.ps1", "if(-not (Test-VdeTcp '1.1.1.1' 443)){return $false}"), ev(playbookFile("dns"), "verify={ param($p,$s) -not (Get-VdeNameFail) }")),
    C("medium", "التحقق: البطاقة تطلب اسمين على الأقل في كل تكرار، والـplaybook يقبل نجاح أي اسم مرة واحدة.", ev(W1, "at least two names resolve"), ev("agent/enterprise/VeloDesk-Probes.ps1", "return [bool]($ok -eq 0)")),
  ] },
  dhcp: { repairCard: "dhcp", wave1: "apipa_dhcp", playbook: "apipa_dhcp", repairScript: "dhcp", business: ["sd.dhcp_renew"], conflicts: [
    C("high", "الـplaybook يحرّر العناوين (release على كل بطاقات DHCP) قبل التجديد، وrepair-card وRepair.ps1 لا يحرّران أي عنوان.", ev(playbookFile("apipa_dhcp"), "/release"), ev(RC, "None: no address is released")),
    C("high", "الموافقة: البطاقة APPROVAL، لكن EnterpriseAgent يشغّل الـplaybook وحده وقت انقطاع المنصة إذا apipaSelfHeal مفعّل (معطّل افتراضيًا، ويشترط ملفًا موقّعًا).", ev(SOURCES.enterprise, "Invoke-VdPlaybook -Id apipa_dhcp -Apply")),
    C("medium", "خدمة DHCP المعطّلة: Repair.ps1 يرفض، والـplaybook يعيدها Automatic ويشغّلها.", ev(REP, "dhcp_service_disabled"), ev(playbookFile("apipa_dhcp"), "Set-Service -Name Dhcp -StartupType Automatic")),
    C("low", "الاسم مختلف: dhcp في repair-cards وapipa_dhcp في wave1 والـplaybooks.", ev(RC, 'card("dhcp"'), ev(W1, 'card("apipa_dhcp"')),
  ] },
  time_sync: { repairCard: "time_sync", wave1: "time_sync", playbook: "time_sync", repairScript: "time_sync", conflicts: [
    C("low", "rollback: بطاقة wave1 تقول إرجاع مصدر الوقت السابق، بينما repair-card والـplaybook لا يغيّران المصدر أصلًا.", ev(W1, "set the previous time source"), ev(RC, "None: the time source is not changed")),
  ] },
  teams_cache: { repairCard: "teams_cache", wave1: "teams_cache", playbook: "teams_cache", repairScript: "teams_cache", conflicts: [
    C("medium", "مستوى الموافقة: wave1 GUIDED وaction-routes technician_approval وRepair.ps1 يكتفي بـ-Consent.", ev(W1, 'card("teams_cache", "device", "GUIDED"'), ev(SOURCES.routes, 'teams_cache_clear: "teams_cache"'), ev(REP, "consent_required")),
    C("high", "لاحقة النسخة الاحتياطية مختلفة (.vdbak- مقابل .velodesk-): undo متاع Repair.ps1 ما يلقاش نسخة الـplaybook.", ev(REP, ".vdbak-"), ev(playbookFile("teams_cache"), ".velodesk-")),
    C("low", "النطاق: Repair.ps1 يعالج Teams الجديد والقديم، والـplaybook الجديد فقط.", ev(REP, "'Microsoft/Teams'"), ev(playbookFile("teams_cache"), "MSTeams_8wekyb3d8bbwe")),
  ] },
  onedrive_sync: { wave1: "onedrive_sync", playbook: "onedrive_sync", wave: ["sync_resume", "onedrive_reset"], conflicts: [
    C("medium", "مستوى الموافقة: البطاقة APPROVAL، وsync_resume في Wave.ps1 يكتفي بموافقة الموظف.", ev(W1, 'card("onedrive_sync", "device", "APPROVAL"'), ev(WAVE, "Add-VdRepair 'sync_resume' @{wave='A';user=$true;consent=$true;ok=")),
    C("low", "ما فماش repair-card، إذن ما يتشغّلش من lab-run وما يظهرش id متاعو في kill switch.", ev("lib/platform/kill-switch.mjs", "[...IDS, ...Object.keys(REPAIR_CARDS)]")),
  ] },
  disk_cleanup: { catalog: ["slow"], repairCard: "disk_cleanup", wave1: "disk_smart", playbook: "disk_smart", repairScript: "disk_cleanup", wave: ["recycle_cleanup", "update_cleanup"], business: ["slow", "sd.disk_clean"], conflicts: [
    C("medium", "تحقق slow في EndpointAgent يعدّ عناصر المستوى الأول في TEMP الكل، لا الملفات القديمة: إذا ما تنقصش، النتيجة failed حتى لو الأمر خدم صحيح.", ev(SOURCES.endpoint, "function Get-VdTempCount"), ev(CAT, "AddDays(-7)")),
    C("medium", "الشرط: repair-card يطلب أقل من 5GB أو 10%، والـplaybook يطلب SMART سليم برك.", ev(RC, "Less than 5 GB or 10% free"), ev(playbookFile("disk_smart"), "smart_not_healthy_save_data_first")),
    C("low", "المجلدات: Repair.ps1 ينظّف TEMP المستخدم وWindows Temp، والـplaybook Windows Temp فقط.", ev(REP, "@($env:TEMP, "), ev(playbookFile("disk_smart"), "Join-Path $env:windir 'Temp'")),
  ] },
  spooler: { repairCard: "spooler", wave1: "spooler_device", playbook: "spooler_device", repairScript: "spooler", business: ["sd.print_spooler"], conflicts: [
    C("high", "خدمة معطّلة: repair-card وRepair.ps1 يرفضو، والـplaybook يعيد تفعيلها.", ev(RC, "Spooler stopped, not disabled"), ev(playbookFile("spooler_device"), "Set-Service -Name Spooler -StartupType Automatic")),
  ] },
  print_queue_purge: { catalog: ["printer"], wave: ["queue_purge"], business: ["printer"], conflicts: [
    C("high", "catalog printer يمسح كل مهام الطباعة بلا نسخة؛ queue_purge ياخذ نسخة وعندو undo.", ev(CAT, "spool\\\\PRINTERS"), ev(WAVE, "nothing_left_to_restore_from")),
  ] },
  print_stuck_job: { wave1: "print_stuck_job", playbook: "print_stuck_job", wave: ["job_cancel_single"], conflicts: [
    C("medium", "مستوى الموافقة: البطاقة APPROVAL، وWave.ps1 يكتفي بموافقة الموظف.", ev(WAVE, "Add-VdRepair 'job_cancel_single' @{wave='A';user=$true;consent=$true;target=")),
  ] },
  audio: { catalog: ["audio"], repairCard: "audio", repairScript: "audio", business: ["audio"], conflicts: [
    C("medium", "فعلان مختلفان بنفس الاسم: catalog يعيد تشغيل الخدمة قسرًا حتى لو تعمل، وrepair-card يشغّل خدمة متوقفة فقط.", ev(CAT, "Restart-Service Audiosrv"), ev(RC, "Audiosrv stopped and not disabled")),
  ] },
  explorer: { catalog: ["explorer"], business: ["explorer"], conflicts: [] },
  sfc: { catalog: ["sfc"], wave: ["sfc"], business: ["sfc"], conflicts: [
    C("low", "معرّف مرتين: catalog (EndpointAgent) وWave.ps1. وcatalog يعطيه risk low بينما fix-registry يطلب مراجعتك.", ev(WAVE, "Add-VdRepair 'sfc'"), ev(SOURCES.business, "needs a timeout, progress and verification review")),
  ] },
  network_reset: { catalog: ["network"], wave: ["winsock_reset"], business: ["network", "sd.adapter_reset"], conflicts: [
    C("medium", "التحقق: winsock_reset في Wave.ps1 يرجّع true ديما؛ تأكيد المستخدم هو الإثبات الوحيد.", ev(WAVE, "verify={ param($t,$s) return $true }")),
    C("medium", "catalog network يجمع release وrenew وflushdns وwinsock reset في فعل واحد، وما عندوش بطاقة مقابلة.", ev(CAT, "netsh winsock reset"), ev(W1, "Deliberately NOT mapped")),
  ] },
  update_services: { catalog: ["update"], business: ["update", "sd.service_restart"], conflicts: [
    C("low", "catalog update إعادة تشغيل خدمات فقط، وهو فعل مختلف عن wu_reset.", ev(W1, "`update` (restart only)")),
  ] },
  wu_reset: { wave1: "wu_reset", playbook: "wu_reset", wave: ["wu_reset", "service_restart:wuauserv"], conflicts: [
    C("high", "الشروط: البطاقة والـplaybook يطلبو restore point ومساحة، وwu_reset في Wave.ps1 يتحقق من وجود المجلد برك.", ev(W1, "a restore point exists"), ev(WAVE, "return Block 'update_folder_missing'")),
    C("medium", "لاحقة النسخة مختلفة (.vdbak- مقابل .velodesk-).", ev(WAVE, "$d+'.vdbak-'"), ev(playbookFile("wu_reset"), "'.velodesk-'")),
  ] },
  proxy_hosts_autoip: { wave1: "proxy_hosts_autoip", playbook: "proxy_hosts_autoip", wave: ["proxy_off", "hosts_clean", "ip_auto"], conflicts: [
    C("low", "البطاقة تشمل العنوان الثابت، والـplaybook ما يعالجش إلا proxy وhosts.", ev(W1, "static address recorded"), ev(playbookFile("proxy_hosts_autoip"), "@('proxy','hosts')")),
  ] },
  wlan_vpn: { wave1: "wlan_vpn", playbook: "wlan_vpn", wave: ["service_restart:WlanSvc", "wifi_profile_forget"], conflicts: [
    C("high", "التحقق: البطاقة functional_test (الشبكات ظاهرة والمورد يفتح)، والـplaybook يعلن success بمجرد أن الخدمة تعمل.", ev(W1, "networks are listed and the company resource opens"), ev(playbookFile("wlan_vpn"), "[bool]((Get-Service -Name $s.name).Status -eq 'Running')")),
    C("medium", "مستوى الموافقة: البطاقة APPROVAL، وتشغيل WlanSvc في Wave.ps1 بلا -Approved.", ev(WAVE, "Add-VdRepair 'service_restart:WlanSvc' @{wave='A';admin=$true;ok=")),
  ] },
  outlook_offline_outbox: { wave1: "outlook_offline_outbox", playbook: "outlook_offline_outbox", wave: ["process_kill_reopen"], conflicts: [
    C("medium", "rollback: البطاقة تقول إرجاع حالة Work Offline، والـplaybook يقتل Outlook المعلّق وما عندوش rollback.", ev(W1, "restore work-offline state"), ev(playbookFile("outlook_offline_outbox"), "rollback=$null")),
    C("medium", "مستوى الموافقة: البطاقة APPROVAL، وprocess_kill_reopen يكتفي بموافقة الموظف.", ev(WAVE, "Add-VdRepair 'process_kill_reopen' @{wave='A';user=$true;consent=$true;ok=")),
  ] },
  outlook_creds_ost: { wave1: "outlook_creds_ost", playbook: "outlook_creds_ost", wave: ["credentials_clear", "ost_rebuild"], conflicts: [
    C("high", "الـplaybook يقول credentials يمسحها الموظف بنفسه، وcredentials_clear في Wave.ps1 يمسحها بالسكربت.", ev(playbookFile("outlook_creds_ost"), "removed by the employee in Credential Manager"), ev(WAVE, "cmdkey \"/delete:$t\"")),
    C("medium", "لاحقة النسخة مختلفة بين الـplaybook وWave.ps1.", ev(playbookFile("outlook_creds_ost"), "'.velodesk-'"), ev(WAVE, ".vdbak-")),
  ] },
  teams_audio_mic: { wave1: "teams_audio_mic", playbook: "teams_audio_mic", wave: ["privacy_permission_grant"], conflicts: [
    C("medium", "البطاقة APPROVAL وتذكر الجهاز الافتراضي؛ التنفيذ صلاحية الميكروفون فقط وبموافقة الموظف.", ev(W1, "return to the previous default device and permission"), ev(playbookFile("teams_audio_mic"), "no supported command sets the default audio device")),
  ] },
  startup_pending_reboot: { wave1: "startup_pending_reboot", playbook: "startup_pending_reboot", wave: ["startup_disable"], conflicts: [
    C("high", "فعلان مختلفان: rollback البطاقة يعيد تفعيل startup entry، والـplaybook يعيد تشغيل الجهاز ولا يعطّل أي entry.", ev(W1, "re-enable the startup entry that was disabled"), ev(playbookFile("startup_pending_reboot"), "It never disables a startup entry")),
  ] },
  tuntrust: { wave1: "tuntrust", playbook: "tuntrust", conflicts: [
    C("medium", "البطاقة: rollback بإعادة تثبيت النسخة السابقة وشرط شهادة غير منتهية؛ الـplaybook يعيد تشغيل الخدمة برك ولا يفحص الشهادة.", ev(W1, "reinstall the previous middleware version"), ev(playbookFile("tuntrust"), "Nothing is installed")),
  ] },
};

const RANK = { R1: 1, R2: 2, low: 1, medium: 2, high: 3 }, LEVEL = ["unrated", "low", "medium", "high"];
const freeze = (o) => { if (o && typeof o === "object") { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const catById = Object.fromEntries(CATALOG.map((f) => [f.id, f]));

function definitionsOf(f) {
  const d = {};
  if (f.catalog) d.catalog = f.catalog.map((id) => { const x = catById[id]; return { id, risk: x.risk, condition: x.when, verification: "result-v4 checks in the Endpoint Agent", rollback: x.reversible ? "reversible" : "not reversible", maturity: "not declared" }; });
  if (f.repairCard) { const x = REPAIR_CARDS[f.repairCard]; d.repairCard = { id: x.id, risk: x.risk, condition: x.condition.en, verification: x.verification.en, rollback: x.rollback.en, maturity: x.maturity }; }
  if (f.wave1) { const x = WAVE1_CARDS[f.wave1]; d.wave1Card = { id: x.fixId, sensitivity: x.sensitivity, floor: x.approvalFloor, condition: x.preconditions.join("; "), verification: x.verificationMethod.description, rollback: x.rollbackPlan.description, maturity: x.proofLevel }; }
  if (f.playbook) { const [condition, verification, rollback] = PLAYBOOKS[f.playbook]; d.playbook = { id: f.playbook, condition, verification, rollback: rollback ?? "none", maturity: "classified / simulated" }; }
  return d;
}
function executorsOf(f) {
  const out = [];
  for (const id of f.catalog || []) out.push({ runner: "endpoint_agent", id, how: "platform signed order" + (OWNER_CONFIRMED[id] === true ? "; owner-confirmed" : "; not owner-confirmed") });
  if (f.repairScript) out.push({ runner: "repair_script", id: f.repairScript, how: "technician on a test device; lab-run by a lead when VD_LAB_REPAIR=1" + (REPAIR_SCRIPT_IDS[f.repairScript].consent ? "; -Consent" : "") });
  for (const id of f.wave || []) { const g = WAVE_SCRIPT[id]; out.push({ runner: "wave_script", id, how: "technician, manual" + (g.consent ? "; -Consent" : "") + (g.approval ? "; -Approved" : "") }); }
  if (f.playbook) out.push({ runner: "playbook_runner", id: f.playbook, how: "technician, manual; -Apply and a signed file; no approval parameter" });
  if (f.playbook === "apipa_dhcp") out.push({ runner: "enterprise_agent", id: "apipa_dhcp", how: "offline self-heal when apipaSelfHeal=true (off by default), signed file" });
  return out;
}
function build(key, f) {
  const definitions = definitionsOf(f);
  const rated = [...(definitions.catalog || []), ...(definitions.repairCard ? [definitions.repairCard] : [])].map((x) => RANK[x.risk]);
  if (definitions.wave1Card?.sensitivity === "high") rated.push(RANK.high);
  /* text is taken from the first source that has it; a conflict is NOT resolved by this order */
  const from = ["repairCard", "wave1Card", "playbook", "catalog"].find((k) => definitions[k]);
  const t = from === "catalog" ? definitions.catalog[0] : definitions[from];
  return { key, definedIn: Object.keys(definitions), definitions, business: (f.business || []).map((id) => ({ id, engine: BUSINESS[id].engine })), executors: executorsOf(f), conflicts: f.conflicts,
    risk: LEVEL[Math.max(0, ...rated)], condition: t.condition, verification: t.verification, rollback: t.rollback, textFrom: from,
    maturity: "simulated", approval: "required", automatic: false };
}
export const FIXES = freeze(Object.fromEntries(Object.entries(FAMILIES).map(([k, f]) => [k, build(k, f)])));
export const FAMILY_IDS = freeze(Object.fromEntries(Object.entries(FAMILIES).map(([k, f]) => [k, { catalog: f.catalog || [], repairCard: f.repairCard || null, wave1: f.wave1 || null, playbook: f.playbook || null, repairScript: f.repairScript || null, wave: f.wave || [] }])));

const cell = (x) => String(x).replace(/\|/g, "/");
export function renderMarkdown() {
  const all = Object.values(FIXES), high = all.flatMap((e) => e.conflicts.filter((c) => c.severity === "high").map((c) => [e.key, c.text]));
  const L = ["# السجلّ الموحّد للإصلاحات", "", "ملف مولَّد من `lib/platform/unified-fixes.mjs`. لا تعدّله باليد.", "",
    "السجلّ للقراءة فقط: لا أوامر فيه، لا يمنح صلاحية، ولا يستعمله أي مسار تشغيل. كل إصلاح فيه `simulated` ويلزمو موافقة، ولا شيء automatic.", "",
    "## التعارضات ذات الأولوية العالية", "", "| الإصلاح | التعارض |", "|---|---|", ...high.map(([k, t]) => `| ${k} | ${cell(t)} |`), "",
    "## الملخّص", "", "| الإصلاح | catalog | repair-cards | wave1-cards | playbook | risk | التعارضات | المنفّذ |", "|---|---|---|---|---|---|---|---|",
    ...all.map((e) => { const d = e.definitions; return `| ${e.key} | ${(d.catalog || []).map((x) => x.id).join(", ") || "-"} | ${d.repairCard?.id || "-"} | ${d.wave1Card?.id || "-"} | ${d.playbook?.id || "-"} | ${e.risk} | ${e.conflicts.length} | ${[...new Set(e.executors.map((x) => x.runner))].join(", ")} |`; }), ""];
  for (const e of all) {
    L.push("## " + e.key, "", `- risk: ${e.risk} · maturity: ${e.maturity} · approval: ${e.approval} · automatic: لا`, `- الشرط (${e.textFrom}): ${e.condition}`, `- التحقق: ${e.verification}`, `- rollback: ${e.rollback}`);
    if (e.business.length) L.push("- fix-registry (Business): " + e.business.map((b) => `${b.id} (${b.engine})`).join(", "));
    L.push("", "| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |", "|---|---|---|---|---|---|---|");
    for (const [src, v] of Object.entries(e.definitions)) for (const x of [v].flat()) L.push(`| ${src} | ${x.id} | ${x.risk || (x.floor ? x.floor + " / " + x.sensitivity : "-")} | ${cell(x.condition)} | ${cell(x.verification)} | ${cell(x.rollback)} | ${x.maturity} |`);
    L.push("", "المنفّذ:", ...e.executors.map((x) => `- ${x.runner} \`${x.id}\`: ${x.how}`), "");
    if (e.conflicts.length) L.push("التعارضات:", ...e.conflicts.map((c) => `- **${c.severity}**: ${c.text}`), "");
  }
  L.push("## إصلاحات في Wave.ps1 خارج المصادر الأربعة", "", "لا بطاقة ولا playbook ولا تقييم risk:", "", UNCARDED.map((x) => "`" + x + "`").join("، "), "");
  return L.join("\n");
}
