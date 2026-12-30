/* Phase 2: links execution leaves of the decision trees to a repair card (condition, risk, verification, rollback, stop). Read-only information for the technician.
   Nothing here executes anything, grants a permission or changes OWNER_CONFIRMED. The script is agent/repair/VeloDesk-Repair.ps1 (manual, test device).
   maturity "simulated" = passed simulation only; it stays so until real Windows 10/11 evidence exists. No imports. */
const tx = (ar, fr, en) => Object.freeze({ ar, fr, en });
const card = (id, risk, verifyKind, undo, leaves, t) => Object.freeze({ id, risk, verifyKind, undo, maturity: "simulated", leaves: Object.freeze(leaves), title: t.title, condition: t.condition, verification: t.verification, rollback: t.rollback, stop: t.stop });

export const REPAIR_CARDS = Object.freeze({
  spooler: card("spooler", "R1", "user_observation", true, ["printer:PR-L3"], {
    title: tx("تشغيل خدمة الطباعة (Spooler)", "Redémarrer le Spooler", "Start the Print Spooler"),
    condition: tx("Spooler متوقف وغير معطّل، على حاسوب عمل لا يشارك طابعات", "Spooler arrêté, non désactivé, poste de travail sans imprimante partagée", "Spooler stopped, not disabled, workstation that shares no printer"),
    verification: tx("الخدمة تبقى تعمل، ثم يطبع الموظف ورقة", "Le service reste démarré, puis l'employé imprime une page", "Service stays running, then the employee prints a page"),
    rollback: tx("إيقاف الخدمة إن لم تبقَ تعمل", "Arrêter le service s'il ne tient pas", "Stop the service if it does not stay up"),
    stop: tx("خادم طباعة أو الخدمة تتوقف ثانية: صعّد", "Serveur d'impression ou arrêt répété : escalader", "Print server or repeated stop: escalate") }),
  dhcp: card("dhcp", "R1", "measurement", false, ["network:N-4", "network:N-DHCPSVC"], {
    title: tx("تجديد عنوان DHCP", "Renouveler le bail DHCP", "Renew the DHCP lease"),
    condition: tx("عنوان 169.254 على بطاقة فعلية وDHCP مفعّل، وخدمة DHCP Client غير معطّلة", "Adresse 169.254 sur une carte physique avec DHCP activé, service DHCP Client non désactivé", "169.254 address on a physical adapter with DHCP enabled, DHCP Client service not disabled"),
    verification: tx("عنوان من الشبكة مع gateway يردّ، وإلا: غير معروف", "Adresse du réseau et passerelle qui répond, sinon : inconnu", "Network address and a gateway that replies, otherwise unknown"),
    rollback: tx("لا يوجد: لا يُحرَّر أي عنوان", "Aucun : aucune adresse n'est libérée", "None: no address is released"),
    stop: tx("عنوان ثابت، أو عدة أجهزة متأثرة: صعّد لمسؤول الشبكة", "Adresse fixe ou plusieurs postes : escalader au réseau", "Static address or several devices: escalate to network owner") }),
  time_sync: card("time_sync", "R1", "measurement", false, ["network:N-CLOCK", "signin:S-CLOCK", "software:SW-G3"], {
    title: tx("مزامنة الساعة", "Synchroniser l'heure", "Synchronise the clock"),
    condition: tx("انحراف الساعة المقاس أكبر من 60 ثانية", "Décalage mesuré supérieur à 60 s", "Measured skew above 60 s"),
    verification: tx("قياس الانحراف من جديد", "Nouvelle mesure du décalage", "Skew measured again"),
    rollback: tx("لا يوجد: مصدر الوقت لا يتغيّر", "Aucun : la source de temps n'est pas modifiée", "None: the time source is not changed"),
    stop: tx("المصدر غير متاح أو الانحراف يعود: افحص البطارية CMOS وصعّد", "Source injoignable ou décalage persistant : pile CMOS, escalader", "Source unreachable or skew returns: check CMOS battery, escalate") }),
  teams_cache: card("teams_cache", "R2", "functional_test", true, ["av:AV-TEAMS-CACHE"], {
    title: tx("إعادة بناء Teams cache", "Reconstruire le cache Teams", "Rebuild the Teams cache"),
    condition: tx("مجلد cache موجود، والموظف موافق وليس في اجتماع", "Cache présent, accord de l'employé, pas de réunion", "Cache folder present, employee consents, no meeting"),
    verification: tx("تسجيل دخول ومكالمة تجريبية", "Connexion et appel test", "Sign in and place a test call"),
    rollback: tx("المجلد يُعاد تسميته ولا يُحذف، ويمكن إرجاعه", "Le dossier est renommé, jamais supprimé, restaurable", "Folder is renamed, never deleted, can be restored"),
    stop: tx("نسخة الويب تفشل أيضًا أو حلقة تسجيل دخول: صعّد", "La version web échoue aussi ou boucle de connexion : escalader", "Web client fails too or sign-in loops: escalate") }),
  disk_cleanup: card("disk_cleanup", "R2", "measurement", false, ["performance:P-4"], {
    title: tx("تنظيف الملفات المؤقتة", "Nettoyer les fichiers temporaires", "Clean temporary files"),
    condition: tx("المساحة الحرة أقل من 5GB أو 10%، والقرص Healthy", "Moins de 5 Go ou 10 % libres, disque sain", "Less than 5 GB or 10% free, disk healthy"),
    verification: tx("المساحة الحرة قبل وبعد", "Espace libre avant et après", "Free space before and after"),
    rollback: tx("لا يوجد: الملفات المحذوفة لا تعود (Temp أقدم من 7 أيام فقط)", "Aucun : suppression définitive (Temp de plus de 7 jours)", "None: deletion is final (Temp older than 7 days only)"),
    stop: tx("القرص غير سليم: احفظ البيانات أولًا ولا تصلح", "Disque défaillant : sauvegarder d'abord", "Disk unhealthy: save data first") }),
  audio: card("audio", "R1", "user_observation", true, ["av:AV-1.7"], {
    title: tx("تشغيل خدمة الصوت", "Démarrer le service audio", "Start the audio service"),
    condition: tx("خدمة Audiosrv متوقفة وغير معطّلة", "Service Audiosrv arrêté et non désactivé", "Audiosrv stopped and not disabled"),
    verification: tx("الخدمة تبقى تعمل، والموظف يسمع صوت الاختبار", "Le service reste démarré et l'employé entend le son test", "Service stays running and the employee hears the test tone"),
    rollback: tx("إيقاف الخدمة إن لم تبقَ تعمل", "Arrêter le service s'il ne tient pas", "Stop the service if it does not stay up"),
    stop: tx("الخدمة تتوقف ثانية: صعّد", "Arrêt répété : escalader", "Stops again: escalate") }),
});

const BY_LEAF = new Map(Object.values(REPAIR_CARDS).flatMap((c) => c.leaves.map((l) => [l, c])));
export const repairFor = (tree, leafId) => BY_LEAF.get(String(tree) + ":" + String(leafId)) || null;
