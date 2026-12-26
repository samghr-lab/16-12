/* One route for EVERY execution action of the decision trees: who does it and how. Read-only information; nothing here executes or grants anything.
   kind: script = a device repair script exists (simulated) | directory = handled by the simulated directory (wave C) | guided = written steps for a person.
   route (proposal, the company policy decides): employee_consent | technician_approval | guided_technician. Nothing is automatic until proven on real Windows. */
import { DIRECTORY_ACTIONS } from "./directory-sim.mjs";

const list = (s) => s.split(" ");
/* phase 2 engine (VeloDesk-Repair.ps1) or the DNS fix of the frozen catalog */
const DONE = { "service_restart:Audiosrv": "audio", teams_cache_clear: "teams_cache", dhcp_renew: "dhcp", "service_restart:Dhcp": "dhcp", time_sync: "time_sync", temp_cleanup: "disk_cleanup", "service_restart:Spooler": "spooler", dns_reset: "catalog:dns" };
/* VeloDesk-Wave.ps1, same ids */
const SCRIPT_A = list("privacy_permission_grant service_restart:WlanSvc service_restart:wuauserv proxy_off ip_auto hosts_clean wifi_profile_forget driver_enable power_plan_set startup_disable default_printer_set port_wsd_to_tcp snmp_status_disable job_cancel_single process_kill_reopen addin_disable sync_resume onedrive_reset browser_clean recycle_cleanup update_cleanup schedule_scan");
const SCRIPT_B = list("winsock_reset wu_reset sfc dism queue_purge credentials_clear ost_rebuild adware_clean driver_reinstall app_repair app_reinstall catalog_install");

const GUIDED = {
  A: {
    reboot_retry: "اطلب من الموظف حفظ عمله وإغلاق البرامج ثم أعد التشغيل من قائمة Start.",
    reboot_with_baseline: "سجّل الأداء الحالي، اطلب حفظ العمل ثم أعد التشغيل، وقارن بعده.",
    audio_default_device_set: "من أيقونة الصوت اختر جهاز الإخراج الصحيح، ثم شغّل صوت الاختبار.",
    radio_wifi_on: "شغّل Wi-Fi من الإعدادات أو زر الطائرة، وتأكد من المفتاح الفعلي على الحاسوب.",
    work_offline_off: "في Outlook، تبويب Send/Receive: ألغِ Work Offline وتأكد من ظهور Connected.",
    outbox_clear_resend: "انقل الرسالة العالقة من Outbox إلى Drafts، صغّر المرفق إن كان كبيرًا، ثم أعد الإرسال.",
    "index_rebuild:outlook": "Indexing Options ثم Advanced ثم Rebuild. انتظر انتهاء الفهرسة قبل اختبار البحث.",
    library_shortcut_reinstall: "من موقع SharePoint أو Teams اختر Add shortcut to OneDrive من جديد.",
    file_assoc_reset: "Settings ثم Default apps: اختر التطبيق الصحيح لنوع الملف.",
    "token_cache_clear:app": "سجّل الخروج من التطبيق، امسح حسابه من Access work or school إن لزم، ثم سجّل الدخول.",
    app_device_select: "من إعدادات التطبيق اختر الميكروفون والسماعة والكاميرا الصحيحة ثم أجرِ مكالمة اختبار.",
  },
  B: {
    dotnet_repair: "شغّل أداة إصلاح .NET الرسمية من Microsoft بعد أخذ restore point.",
    office_repair: "Apps ثم Microsoft 365 ثم Modify: ابدأ بـQuick Repair، وOnline Repair فقط إن فشل.",
    reinstall_correct: "تأكد من الإصدار والمعمارية الصحيحين من الـcatalog، أزل الخاطئ ثم ثبّت الصحيح.",
    fonts_install: "ثبّت الخط المعتمد من مصدر الشركة فقط.",
    license_rebind: "تحقق من الترخيص المسند للمستخدم، سجّل الخروج من التطبيق ثم الدخول.",
    driver_update: "نزّل driver من مصنّع الجهاز فقط، وخذ restore point قبله.",
    dock_driver: "حدّث firmware وdriver الـdock من موقع المصنّع وأعد توصيله.",
    wifi_direct_driver: "حدّث driver بطاقة Wi-Fi من المصنّع ثم أعد اقتران العرض اللاسلكي.",
    bt_repair_correct_profile: "احذف الجهاز من Bluetooth وأعد اقترانه ثم اختر profile الصحيح (صوت أو مكالمة).",
    vpn_client_repair: "أصلح أو أعد تثبيت عميل VPN المعتمد من الشركة، ولا تغيّر إعدادات الخادم.",
    profile_repair: "انسخ بيانات المستخدم أولًا، ثم أنشئ profile جديدًا ولا تحذف القديم قبل التأكد.",
    secure_channel_repair: "تقني بحساب domain: Test-ComputerSecureChannel ثم أعد الربط إن فشل. لا تُخزّن كلمة السر.",
    duplex_unit_enable: "من خصائص الطابعة، تبويب Device Settings: فعّل وحدة duplex إن كانت مركّبة.",
    outlook_profile_new: "Mail من Control Panel: أضف profile جديدًا واتركه القديم حتى التأكد.",
    display_driver_clean_reinstall: "خذ restore point، أزل driver الشاشة ثم ثبّت نسخة المصنّع.",
    kb_hide: "أوقف التحديث المسبب عبر سياسة التحديث للشركة، مع تاريخ مراجعة.",
    av_exception: "لا استثناء تلقائيًا: مسؤول الأمن يراجع الملف أولًا، ويكون الاستثناء محددًا ومؤقتًا وموثقًا.",
    middleware_restart_install: "أعد تشغيل أو تثبيت middleware البطاقة أو التوقيع من المصدر المعتمد.",
    rename_files: "اقترح الأسماء الصحيحة على المستخدم. لا تغيّر ملفاته دون موافقته.",
  },
  D: {
    reimage: "آخر حل. تأكد من النسخ الاحتياطي ومفتاح BitLocker وموافقة المسؤول قبل أي مسح.",
    system_restore: "اختر restore point قبل العطل، وأبلغ المستخدم أن البرامج المثبتة بعدها تُزال.",
    bcd_rebuild: "من Windows Recovery فقط، بعد التأكد من مفتاح BitLocker والنسخ الاحتياطي.",
    startup_repair: "Windows Recovery ثم Startup Repair.",
    bitlocker_key_task: "تحقق من هوية المستخدم ثم أعطِ recovery key من AD أو Entra. لا يُكتب المفتاح في التذكرة.",
    driver_rollback: "Device Manager ثم خصائص الجهاز ثم Roll Back Driver.",
    update_uninstall: "Windows Update ثم Update history ثم Uninstall updates، مع restore point.",
    kb_uninstall: "أزل KB المحدد فقط بعد التأكد أنه السبب، وسجّل رقمه في التذكرة.",
    remote_wipe: "قرار مسؤول مع شخص ثانٍ. تأكيد ضياع أو سرقة الجهاز كتابيًا. لا رجوع.",
    remote_lock: "تأكد من هوية المبلّغ ثم اقفل الجهاز من Intune أو أداة الإدارة.",
    device_scan: "افحص العتاد بأداة المصنّع وسجّل رمز النتيجة.",
    document: "وثّق الحالة والحل في التذكرة وقاعدة المعرفة.",
    backup_hdmi_cable: "جرّب كابلًا أو منفذًا آخر.",
    pst_repair_with_backup: "انسخ ملف PST أولًا، ثم شغّل ScanPST على النسخة.",
  },
};

const routes = new Map();
const put = (action, wave, kind, route, impl) => routes.set(action, Object.freeze({ action, wave, kind, route, impl }));
const WAVE_B_DIRECT = new Set(SCRIPT_B);
for (const [a, impl] of Object.entries(DONE)) put(a, "done", "script", "technician_approval", impl);
/* same repairs that need -Approved in the script */
const APPROVAL_A = new Set(list("proxy_off ip_auto hosts_clean port_wsd_to_tcp snmp_status_disable onedrive_reset update_cleanup schedule_scan driver_enable"));
for (const a of SCRIPT_A) put(a, "A", "script", APPROVAL_A.has(a) ? "technician_approval" : "employee_consent", a);
for (const a of WAVE_B_DIRECT) put(a, "B", "script", "technician_approval", a);
for (const a of Object.keys(DIRECTORY_ACTIONS)) put(a, "C", "directory", "technician_approval", a);
for (const [wave, set] of Object.entries(GUIDED)) for (const [a, steps] of Object.entries(set)) put(a, wave, "guided", "guided_technician", steps);

export const ACTION_ROUTES = routes;
export const routeFor = (action) => routes.get(String(action)) || null;
export const routesForLeaf = (leaf) => (leaf?.cls === "X" ? (leaf.actions || []).map(routeFor).filter(Boolean) : []);
