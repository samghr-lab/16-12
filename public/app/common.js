/* Shared by every page under /app: language (ar RTL, fr, en), API calls with the session's CSRF token, header, simulation banner. Data is only ever set as text. */
const LANGS = ["ar", "fr", "en"];
const T = {
  su_title: ["طلب تجربة المنصة", "Demander un essai", "Request a trial"], su_company: ["اسم الشركة", "Nom de l'entreprise", "Company name"], su_contact: ["اسم المسؤول", "Nom du responsable", "Your name"], su_email: ["البريد الإلكتروني", "E-mail", "Email"], su_login: ["اسم الدخول المطلوب (أحرف لاتينية)", "Identifiant souhaité (lettres latines)", "Desired login name (latin letters)"],
  su_send: ["إرسال الطلب", "Envoyer la demande", "Send request"], su_saved: ["احفظ رمز المتابعة؛ لا يظهر مرة أخرى:", "Conservez ce code de suivi ; il ne sera plus affiché :", "Keep this status code; it is not shown again:"], su_check: ["متابعة الطلب", "Suivre la demande", "Check status"], su_code: ["رمز المتابعة", "Code de suivi", "Status code"],
  su_pending: ["قيد المراجعة من فريق VeloDesk.", "En cours d'examen par VeloDesk.", "Under review by VeloDesk."], su_rejected: ["تم رفض الطلب.", "Demande refusée.", "Request rejected."], su_accepted: ["تم قبول الطلب. رمز تفعيل حسابك (يظهر مرة واحدة) — استعمله في صفحة الدخول:", "Demande acceptée. Votre code d'activation (affiché une fois) — utilisez-le sur la page de connexion :", "Accepted. Your activation code (shown once) — use it on the sign-in page:"], su_trial: ["نهاية التجربة", "Fin de l'essai", "Trial ends"],
  su_note: ["لا يُنشأ أي حساب قبل موافقة المالك. لا ترسل كلمات سر.", "Aucun compte n'est créé avant l'accord du propriétaire. N'envoyez aucun mot de passe.", "No account is created before the owner accepts. Never send passwords."],
  nav_ops: ["الأجهزة", "Parc", "Devices"], nav_patch: ["التحديثات", "Correctifs", "Patches"], nav_reports: ["التقارير", "Rapports", "Reports"],
  nav_journey: ["رحلة الإصلاح", "Parcours de réparation", "Repair journey"],
  jn_how: ["عطل على جهاز وهمي ← تذكرة ← طلب إصلاح ← موافقة شخص آخر ← تنفيذ ← تحقق ← إغلاق.", "Panne sur un poste simulé → ticket → demande → approbation par une autre personne → exécution → vérification → clôture.", "Fault on a fake device → ticket → request → approval by another person → run → verification → closure."],
  jn_break: ["اصنع عطلاً", "Créer une panne", "Break something"],
  jn_problem: ["العطل", "Panne", "Problem"],
  jn_do_break: ["اصنع العطل", "Provoquer la panne", "Cause the fault"],
  jn_stubborn: ["الإصلاح لن ينجح (لتجربة فشل التحقق)", "La réparation échouera (test de la vérification)", "The repair will not work (to try a failed check)"],
  jn_seed: ["أنشئ الأسطول الوهمي أولاً من:", "Créez d'abord le parc simulé depuis :", "Create the demo fleet first from:"],
  jn_r_spooler: ["خدمة الطباعة متوقفة", "Spooler arrêté", "Print Spooler stopped"],
  jn_r_disk_cleanup: ["القرص شبه ممتلئ", "Disque presque plein", "Disk almost full"],
  jn_r_dhcp: ["لا شبكة: عنوان 169.254", "Pas de réseau : adresse 169.254", "No network: 169.254 address"],
  jn_offline: ["الجهاز مقطوع: المنصة لا ترسل أي أمر إليه. ينفّذ الفنّي الإصلاح على الجهاز نفسه", "Poste hors ligne : aucune commande à distance. Le technicien exécute la réparation sur place", "The device is offline: no remote command is possible. The technician runs the repair at the device"],
  jn_run_local: ["نفّذتُه على الجهاز (محاكاة)", "Exécuté sur le poste (simulé)", "I ran it at the device (simulated)"],
  jn_for: ["الموظف صاحب التذكرة (لعطل الشبكة)", "Employé concerné (panne réseau)", "Employee concerned (network fault)"],
  jn_ask_user: ["هل عادت الشبكة وفتحت المواقع؟", "Le réseau est-il revenu et les sites s'ouvrent-ils ?", "Is the network back and do web pages open?"],
  jn_user_yes: ["نعم", "Oui", "Yes"],
  jn_user_no: ["لا", "Non", "No"],
  jn_v_self_assigned: ["عنوان 169.254", "adresse 169.254", "169.254 address"],
  jn_v_network_address: ["عنوان من الشبكة وgateway يردّ", "adresse du réseau, passerelle répond", "network address, gateway replies"],
  jn_v_not_verified: ["لم يتأكد", "non confirmé", "not confirmed"],
  jn_ev_opened: ["فتح التذكرة", "Ticket ouvert", "Opened"],
  jn_reading: ["القياس قبل ← بعد", "Mesure avant → après", "Reading before → after"],
  jn_request: ["اطلب الإصلاح", "Demander la réparation", "Request the repair"],
  jn_approve: ["وافق", "Approuver", "Approve"],
  jn_reject: ["ارفض", "Refuser", "Reject"],
  jn_run: ["نفّذ", "Exécuter", "Run"],
  jn_works: ["الموظف طبع ورقة (محاكاة)", "L'employé a imprimé (simulé)", "The employee printed (simulated)"],
  jn_broken: ["ما زال لا يعمل", "Ça ne marche toujours pas", "Still not working"],
  jn_close: ["أغلق التذكرة", "Clôturer le ticket", "Close the ticket"],
  jn_wait: ["ينتظر موافقة مسؤول غير الذي طلب", "En attente d'un responsable autre que le demandeur", "Waiting for a lead other than the requester"],
  jn_halted: ["إيقاف التنفيذ مفعّل أو تغيّر بعد الطلب", "Arrêt d'urgence actif ou modifié depuis la demande", "Kill switch is on, or changed since the request"],
  jn_s_open: ["تذكرة مفتوحة", "Ticket ouvert", "Ticket open"],
  jn_s_requested: ["ينتظر الموافقة", "En attente d'approbation", "Waiting for approval"],
  jn_s_approved: ["موافق عليه", "Approuvé", "Approved"],
  jn_s_rejected: ["مرفوض", "Refusé", "Rejected"],
  jn_s_running: ["قيد التنفيذ", "En cours", "Running"],
  jn_s_awaiting_user: ["ينتظر تأكيد الموظف", "En attente de l'employé", "Waiting for the employee"],
  jn_s_verified: ["تم التحقق", "Vérifié", "Verified"],
  jn_s_not_verified: ["لم ينجح: التذكرة باقية", "Non vérifié : ticket ouvert", "Not verified: ticket stays open"],
  jn_s_cancelled: ["أُلغي", "Annulé", "Cancelled"],
  jn_s_closed: ["أُغلق", "Clos", "Closed"],
  jn_ev_requested: ["طلب الإصلاح", "Demande", "Requested"],
  jn_ev_approved: ["موافقة", "Approbation", "Approved"],
  jn_ev_rejected: ["رفض", "Refus", "Rejected"],
  jn_ev_started: ["بدأ التنفيذ", "Exécution", "Started"],
  jn_ev_stopped: ["أوقفه Kill Switch", "Arrêté (kill switch)", "Stopped by the kill switch"],
  jn_ev_ticket_moved: ["تغيّرت حالة التذكرة", "Ticket modifié", "Ticket changed"],
  jn_ev_awaiting_user: ["القياس سليم، ينتظر الموظف", "Mesure bonne, attente employé", "Reading good, waiting for the employee"],
  jn_ev_verified: ["تم التحقق", "Vérifié", "Verified"],
  jn_ev_not_verified: ["فشل التحقق", "Vérification échouée", "Check failed"],
  jn_ev_closed: ["إغلاق", "Clôture", "Closed"],
  close_reason: ["سبب الإغلاق (إجباري)", "Motif de clôture (obligatoire)", "Closure reason (required)"],
  closure_manual: ["إغلاق يدوي، بلا تحقق", "Clôture manuelle, sans vérification", "Closed by hand, not verified"],
  closure_verified_simulated: ["أُغلق بعد تحقق (محاكاة)", "Clos après vérification (simulé)", "Closed after a check (simulated)"],
  closure_duplicate: ["أُغلق كتذكرة مكررة", "Clos comme doublon", "Closed as a duplicate"],
  jn_s_expired: ["انتهت الموافقة", "Approbation expirée", "Approval expired"],
  jn_s_blocked: ["لا يُنفَّذ: شرط الإصلاح غير متوفر", "Non exécutable : condition non remplie", "Cannot run: the repair's condition is not met"],
  jn_expired: ["سجّل انتهاء الموافقة", "Enregistrer l'expiration", "Record the expiry"],
  jn_ev_expired: ["انتهت الموافقة", "Approbation expirée", "Approval expired"],
  jn_ev_blocked: ["الإصلاح ممنوع بشرطه", "Réparation refusée par sa condition", "Refused by the repair's condition"],
  jn_ev_cancelled: ["أُلغي", "Annulé", "Cancelled"],
  jn_escalated: ["تصعيد إلى", "Escaladé vers", "Escalated to"],
  jn_team_network: ["مسؤول الشبكة", "l'équipe réseau", "the network owner"],
  jn_team_l2: ["فني L2", "le technicien N2", "the L2 technician"],
  jn_why_gateway_no_reply: ["الـgateway لا يردّ", "la passerelle ne répond pas", "the gateway does not reply"],
  jn_why_no_address: ["لم يصل عنوان من الشبكة", "aucune adresse reçue", "no address from the network"],
  jn_why_relapsed_169254: ["رجع عنوان 169.254", "l'adresse 169.254 est revenue", "the 169.254 address came back"],
  jn_why_verification_failed: ["فشل التحقق", "vérification échouée", "the check failed"],
  jn_why_employee_says_no: ["الموظف يقول: ما زال لا يعمل", "l'employé dit que ça ne marche pas", "the employee says it still does not work"],
  jn_why_service_disabled: ["خدمة DHCP Client معطّلة", "service DHCP Client désactivé", "the DHCP Client service is disabled"],
  jn_why_approval_rejected: ["رُفضت الموافقة", "approbation refusée", "approval was rejected"],
  jn_why_approval_expired: ["انتهت الموافقة قبل التنفيذ", "approbation expirée avant l'exécution", "approval expired before the run"],
  jn_why_kill_switch: ["زر الإيقاف منع التنفيذ", "arrêt d'urgence", "the kill switch prevented it"],
  jn_evidence: ["الدليل", "Preuves", "Evidence"],
  jn_e_leaf: ["ورقة القرار", "Feuille de décision", "Decision leaf"],
  jn_e_run: ["رد السكربت", "Réponse du script", "Script result"],
  jn_e_address: ["العنوان", "Adresse", "Address"],
  jn_e_gateway: ["gateway", "Passerelle", "Gateway"],
  jn_e_dhcpClient: ["خدمة DHCP Client", "Service DHCP Client", "DHCP Client service"],
  jn_e_employeeConfirmed: ["جواب الموظف", "Réponse de l'employé", "Employee's answer"],
  jn_user_escalated: ["حوّلنا المشكلة للفريق التقني، وتذكرتك تبقى مفتوحة.", "Le problème est transmis au support ; votre ticket reste ouvert.", "The problem went to the support team; your ticket stays open."],
  jn_variant: ["حالة عطل الشبكة", "Cas de panne réseau", "Network fault case"],
  jn_var_n4_lease_lost: ["يُصلَح بالتجديد", "Réparé par le renouvellement", "Fixed by a renewal"],
  jn_var_n4_client_stopped: ["خدمة DHCP Client متوقفة", "Service DHCP Client arrêté", "DHCP Client stopped"],
  jn_var_n4_gateway_silent: ["gateway ساكت", "Passerelle muette", "Silent gateway"],
  jn_var_n4_relapse: ["يرجع 169.254", "Retour en 169.254", "Falls back to 169.254"],
  jn_var_n4_service_disabled: ["خدمة DHCP Client معطّلة", "Service DHCP Client désactivé", "DHCP Client disabled"],
  jn_s_closed_manually: ["أُنهيت يدوياً من التذاكر، بلا تحقق", "Terminé à la main au support, sans vérification", "Finished by hand at the desk, not verified"],
  op_off: ["شاشات العمليات غير مفعّلة على هذا الخادم (محاكاة فقط).", "Les écrans d'exploitation ne sont pas activés sur ce serveur (simulation).", "Operations screens are not enabled on this server (simulation only)."],
  op_sim: ["بيانات محاكاة: الأجهزة sim-pc وهمية ولا يُغيَّر شيء على أي حاسوب.", "Données simulées : les postes sim-pc sont fictifs, aucun ordinateur n'est modifié.", "Simulated data: the sim-pc devices are fake and nothing changes on any computer."],
  op_seed: ["أنشئ / حدّث الأسطول الوهمي", "Créer / actualiser le parc simulé", "Create / refresh the demo fleet"], op_device: ["الجهاز", "Poste", "Device"], op_health: ["الصحة", "Santé", "Health"], op_alerts: ["التنبيهات", "Alertes", "Alerts"], op_age: ["آخر قراءة (دقيقة)", "Dernier relevé (min)", "Last reading (min)"], op_tickets: ["تذاكر مفتوحة", "Tickets ouverts", "Open tickets"],
  h_ok: ["سليم", "OK", "OK"], h_warn: ["تحذير", "Attention", "Warning"], h_crit: ["حرج", "Critique", "Critical"], h_unknown: ["غير معروف", "Inconnu", "Unknown"],
  op_network: ["اكتشاف الشبكة", "Découverte réseau", "Network discovery"], op_unmanaged: ["أجهزة غير مسجلة", "Non gérés", "Unmanaged hosts"], op_risky: ["منافذ خطرة", "Ports exposés", "Risky ports"], op_stale: ["مسجلة ولم تُرَ", "Gérés mais non vus", "Managed, not seen"], op_security: ["ملاحظات أمنية", "Constats de sécurité", "Security findings"], op_ticket: ["التذكرة", "Ticket", "Ticket"],
  pa_compliance: ["نسبة المطابقة", "Conformité", "Compliance"], pa_missing: ["تحديثات ناقصة", "Correctifs manquants", "Missing patches"], pa_patch: ["التحديث", "Correctif", "Patch"], pa_select: ["اختر الأجهزة", "Choisir les postes", "Select devices"], pa_plan: ["خطط", "Planifier", "Plan"], pa_jobs: ["المهام", "Travaux", "Jobs"],
  pa_dry: ["تجربة دون تنفيذ", "Essai à blanc", "Dry run"], pa_approve: ["وافق", "Approuver", "Approve"], pa_apply: ["طبّق (محاكاة)", "Appliquer (simulé)", "Apply (simulated)"], pa_cancel: ["إلغاء", "Annuler", "Cancel"],
  pa_rule: ["من يخطط لا يوافق: تقني يخطط والمسؤول يوافق.", "Celui qui planifie n'approuve pas : le technicien planifie, le responsable approuve.", "The planner cannot approve: a technician plans, the lead approves."],
  rp_none: ["غير متاح", "Indisponible", "Not available"],
  rp_tickets: ["التذاكر", "Tickets", "Tickets"], rp_recurring: ["المشاكل المتكررة", "Problèmes récurrents", "Recurring problems"], rp_fleet: ["صحة الأسطول", "Santé du parc", "Fleet health"], rp_assets: ["الأصول", "Actifs", "Assets"], rp_patches: ["التحديثات", "Correctifs", "Patches"], rp_security: ["الأمن", "Sécurité", "Security"], rp_identity: ["الهوية", "Identités", "Identity"], rp_risks: ["التوقعات", "Prévisions", "Forecasts"],
  rk_total: ["المجموع", "Total", "Total"], rk_open: ["مفتوحة", "Ouverts", "Open"], rk_closed: ["مغلقة", "Clos", "Closed"], "rk_sla.ok": ["SLA: ضمن المهلة", "SLA : dans les délais", "SLA: on time"], "rk_sla.at_risk": ["SLA: قرب التجاوز", "SLA : bientôt dépassé", "SLA: at risk"], "rk_sla.breached": ["SLA: متجاوزة", "SLA : dépassé", "SLA: breached"], "rk_sla.met": ["SLA: انتهت في المهلة", "SLA : terminé à temps", "SLA: finished on time"], "rk_sla.missed": ["SLA: انتهت متأخرة", "SLA : terminé en retard", "SLA: finished late"], "rk_sla.unmeasured": ["SLA: غير محسوبة", "SLA : non mesuré", "SLA: not measured"], rk_slaMetPct: ["نسبة احترام SLA %", "Respect du SLA %", "SLA met %"],
  "rk_byChannel.Monitoring alert": ["من المراقبة", "Depuis la supervision", "From monitoring"], "rk_byChannel.Security monitoring": ["من المراقبة الأمنية", "Depuis la sécurité", "From security monitoring"],
  rk_recurring: ["متكررة على نفس الجهاز", "Récurrents sur un poste", "Recurring on one device"], rk_widespread: ["منتشرة على عدة أجهزة", "Répandus sur plusieurs postes", "Across several devices"], rk_devices: ["أجهزة", "Postes", "Devices"], rk_ok: ["سليمة", "OK", "OK"], rk_warn: ["تحذير", "Attention", "Warning"], rk_crit: ["حرجة", "Critiques", "Critical"], rk_stale: ["بلا قراءة حديثة", "Sans relevé récent", "Stale"], rk_synthetic: ["وهمية", "Simulés", "Simulated"], rk_real: ["حقيقية", "Réels", "Real"],
  rk_unowned: ["بلا صاحب", "Sans utilisateur", "Unowned"], rk_revoked: ["ملغاة", "Révoqués", "Revoked"], rk_healthUnknown: ["صحتها غير معروفة", "Santé inconnue", "Health unknown"], rk_reported: ["أبلغت", "Remontés", "Reporting"], rk_compliantPct: ["نسبة المطابقة %", "Conformité %", "Compliant %"],
  "rk_bySeverity.critical": ["حرجة جدًا", "Critique", "Critical"], "rk_bySeverity.high": ["عالية", "Élevée", "High"], "rk_bySeverity.medium": ["متوسطة", "Moyenne", "Medium"], rk_lastRun: ["آخر مزامنة", "Dernière synchro", "Last sync"], rk_anomalies: ["ملاحظات", "Anomalies", "Anomalies"], rk_proposals: ["اقتراحات", "Propositions", "Proposals"], rk_forecasts: ["توقعات", "Prévisions", "Forecasts"], rk_soonest: ["الأقرب", "La plus proche", "Soonest"],
  nav_stop: ["إيقاف التنفيذ", "Arrêt d'urgence", "Kill switch"],
  ks_intro: ["يوقف تنفيذ الإصلاحات من الخادم فورًا. لا يسترجع أمرًا وصل إلى الجهاز بالفعل. الأوامر المنتظرة لا تعود بعد رفع الإيقاف.", "Arrête l'exécution des réparations côté serveur. Un ordre déjà reçu par un poste ne peut pas être rappelé. Les ordres en attente ne reviennent pas après la levée.", "Stops repair execution at the server. A request a device already received cannot be recalled. Waiting orders do not come back after release."],
  ks_platform: ["كل المنصة", "Toute la plateforme", "Whole platform"], ks_company: ["شركتي", "Mon entreprise", "My company"], ks_companies: ["الشركات", "Entreprises", "Companies"], ks_repairs: ["إصلاح معيّن", "Une réparation", "One repair"],
  ks_on: ["موقوف", "Arrêté", "Stopped"], ks_off: ["يعمل", "Actif", "Running"], ks_stop: ["أوقف", "Arrêter", "Stop"], ks_release: ["ارفع الإيقاف", "Lever", "Release"], ks_reason: ["السبب (اختياري)", "Motif (facultatif)", "Reason (optional)"],
  nav_signups: ["الطلبات والاشتراكات", "Demandes et abonnements", "Sign-ups and plans"], accept: ["قبول", "Accepter", "Accept"], reject: ["رفض", "Refuser", "Reject"], days: ["أيام التجربة", "Jours d'essai", "Trial days"], reqs: ["طلبات التسجيل", "Demandes d'inscription", "Sign-up requests"], subs: ["الاشتراكات", "Abonnements", "Subscriptions"],
  a_activate: ["تفعيل (ACTIVE)", "Activer (ACTIVE)", "Activate (ACTIVE)"], a_suspend: ["إيقاف", "Suspendre", "Suspend"], a_extend: ["تمديد 7 أيام", "Prolonger 7 jours", "Extend 7 days"], a_end: ["إنهاء العرض", "Terminer l'essai", "End trial"], blocked: ["اشتراك شركتك متوقف أو منتهٍ. تواصل مع VeloDesk.", "L'abonnement de votre entreprise est suspendu ou expiré. Contactez VeloDesk.", "Your company's subscription is suspended or expired. Contact VeloDesk."],
  nav_perm: ["الأذونات والتدقيق", "Droits et audit", "Permissions and audit"], p_people: ["الأشخاص والأدوار", "Personnes et rôles", "People and roles"], p_policy: ["السياسة الحالية (غير الافتراضي)", "Politique actuelle (hors défaut)", "Current policy (non-default)"], p_audit: ["آخر الأحداث الموثّقة", "Derniers événements journalisés", "Latest audited events"], acct: ["الحساب", "Compte", "Account"], when: ["الوقت", "Heure", "Time"], what: ["الحدث", "Événement", "Event"], who: ["الفاعل", "Acteur", "Actor"],
  w_apipa: ["عنوان APIPA", "APIPA", "APIPA"], w_disk_low: ["القرص ممتلئ", "Disque plein", "Disk low"], w_smart_bad: ["SMART سيئ", "SMART défaillant", "SMART bad"], w_spooler_stopped: ["Spooler متوقف", "Spooler arrêté", "Spooler stopped"], w_tuntrust_down: ["TunTrust متوقف", "TunTrust arrêté", "TunTrust down"],
  w_note: ["المراقبات: الوكيل يبلّغ عن المشكلات الجديدة فقط ولا يبلّغ بزوالها، فما يظهر هو «آخر رصد» وليس حالة حية.", "Surveillance : l'agent signale seulement les nouveaux problèmes, jamais leur disparition ; c'est donc « dernière détection », pas un état en direct.", "Watchers: the agent reports only NEW problems, never that one went away, so this shows 'last detected', not a live state."],
  title: ["VeloDesk", "VeloDesk", "VeloDesk"],
  sim: ["وضع المحاكاة — غير موقَّع على Windows. لا يوجد ما يثبت تنفيذاً حقيقياً على أي جهاز.", "Mode simulation — non signé sous Windows. Aucune exécution réelle n'est prouvée.", "Simulation mode — not signed for Windows. No real execution on any device is proven."],
  login: ["تسجيل الدخول", "Connexion", "Sign in"], logout: ["خروج", "Déconnexion", "Sign out"], user: ["اسم الدخول", "Identifiant", "Login name"], key: ["مفتاح الوصول", "Clé d'accès", "Access key"],
  totp: ["رمز التطبيق (6 أرقام)", "Code de l'application (6 chiffres)", "Authenticator code (6 digits)"], activate: ["تفعيل حساب جديد", "Activer un nouveau compte", "Activate a new account"],
  code: ["رمز التفعيل", "Code d'activation", "Activation code"], next: ["التالي", "Suivant", "Next"], confirm: ["تأكيد", "Confirmer", "Confirm"],
  savekey: ["احفظ مفتاح الوصول في مدير كلمات السر الآن؛ لن يظهر مرة أخرى. ثم أضف السر في تطبيق التحقق.", "Enregistrez la clé d'accès dans votre gestionnaire maintenant ; elle ne sera plus affichée. Ajoutez ensuite le secret à l'application.", "Save the access key in your password manager now; it is not shown again. Then add the secret to your authenticator."],
  recov_save: ["احفظ رموز الاسترجاع هذه بعيداً عن الهاتف؛ كل رمز يُستعمل مرة واحدة ولن تظهر مرة أخرى.", "Conservez ces codes de récupération loin du téléphone ; chacun sert une seule fois et ne sera plus affiché.", "Keep these recovery codes away from your phone; each works once and is never shown again."],
  recov_title: ["فقدت الهاتف؟ استرجاع الحساب", "Téléphone perdu ? Récupérer le compte", "Lost your phone? Recover the account"],
  recov_code: ["رمز الاسترجاع", "Code de récupération", "Recovery code"],
  recov_go: ["استرجاع", "Récupérer", "Recover"],
  activated: ["تم التفعيل. يمكنك الدخول (انتظر الرمز التالي).", "Compte activé. Connectez-vous (attendez le code suivant).", "Activated. Sign in (wait for the next code)."],
  /* tickets (phase 1) */
  st_NEW: ["جديدة", "Nouveau", "New"], st_DIAGNOSING: ["قيد التشخيص", "Diagnostic", "Diagnosing"], st_AUTO_REMEDIATING: ["إصلاح آلي", "Réparation automatique", "Auto repair"], st_VERIFYING: ["بانتظار تأكيد الموظف", "Attente de confirmation", "Awaiting confirmation"],
  st_RESOLVED_AUTO: ["حُلت آلياً", "Résolu automatiquement", "Resolved automatically"], st_RESOLVED_GUIDED: ["حُلت بالإرشاد", "Résolu par guidage", "Resolved by guidance"], st_CLOSED_TIMEOUT: ["أُغلقت دون تأكيد", "Clos sans confirmation", "Closed, unconfirmed"],
  st_ESCALATED_L2: ["بانتظار الدعم", "En attente du support", "Waiting for support"], st_PENDING_APPROVAL: ["بانتظار الموافقة", "En attente d'approbation", "Waiting for approval"], st_IN_PROGRESS_L2: ["يعمل عليها الدعم", "En cours", "In progress"], st_RESOLVED_L2: ["حلها الدعم", "Résolu par le support", "Resolved by support"], st_CLOSED: ["مغلقة", "Clos", "Closed"],
  cat_network: ["الشبكة", "Réseau", "Network"], cat_signin: ["الدخول والحساب", "Connexion et compte", "Sign-in and account"], cat_performance: ["بطء الجهاز", "Performance", "Performance"], cat_software: ["البرامج", "Logiciels", "Software"], cat_printer: ["الطابعة", "Imprimante", "Printer"], cat_cloud: ["الملفات السحابية", "Cloud", "Cloud files"], cat_email: ["البريد", "Messagerie", "Email"], cat_files: ["الملفات", "Fichiers", "Files"], cat_mobile: ["الهاتف", "Téléphone", "Mobile"], cat_av: ["الصوت والصورة", "Audio et vidéo", "Audio and video"], cat_rooms: ["قاعات الاجتماع", "Salles de réunion", "Meeting rooms"], cat_boot: ["إقلاع الجهاز", "Démarrage", "Boot"], cat_field: ["أجهزة الميدان", "Matériel de terrain", "Field equipment"], cat_security: ["الأمن", "Sécurité", "Security"], cat_Other: ["أخرى", "Autre", "Other"],
  tickets: ["التذاكر", "Tickets", "Tickets"], mine: ["تذاكري", "Mes tickets", "My tickets"], subject: ["الموضوع", "Sujet", "Subject"], requester: ["صاحب الطلب", "Demandeur", "Requester"], category: ["التصنيف", "Catégorie", "Category"], priority: ["الأولوية", "Priorité", "Priority"], assignee: ["المكلّف", "Assigné à", "Assignee"], nobody: ["غير مكلّف", "Non assigné", "Unassigned"], me: ["أنا", "Moi", "Me"], updated: ["آخر تغيير", "Modifié", "Updated"],
  impact: ["التأثير", "Impact", "Impact"], urgency: ["الاستعجال", "Urgence", "Urgency"], lv_high: ["مرتفع", "Élevé", "High"], lv_medium: ["متوسط", "Moyen", "Medium"], lv_low: ["منخفض", "Faible", "Low"],
  sla: ["مهلة SLA", "Délai SLA", "SLA"], sla_ok: ["ضمن المهلة", "Dans les délais", "On time"], sla_at_risk: ["قرب التجاوز", "Bientôt dépassé", "At risk"], sla_breached: ["تجاوز المهلة", "Dépassé", "Breached"], sla_met: ["تم", "Fait", "Met"], sla_response: ["الاستجابة", "Réponse", "Response"], sla_resolution: ["الحل", "Résolution", "Resolution"], due: ["قبل", "avant le", "by"],
  search: ["بحث (رقم، اسم، نص)", "Recherche (numéro, nom, texte)", "Search (number, name, text)"], all: ["الكل", "Tous", "All"], f_open: ["المفتوحة", "Ouverts", "Open"], f_closed: ["المنتهية", "Terminés", "Finished"],
  dialog: ["حوار الموظف مع البوت", "Échange avec l'assistant", "Conversation with the bot"], who_bot: ["البوت", "Assistant", "Bot"], who_employee: ["الموظف", "Employé", "Employee"], who_support: ["الدعم", "Support", "Support"],
  lab_title: ["تشغيل في المختبر", "Exécution en labo", "Lab run"], lab_run: ["وافق وشغّل على جهاز المختبر", "Approuver et exécuter sur la machine de labo", "Approve and run on the lab machine"], lab_consent: ["الموظف موافق (Teams)", "Accord de l'employé (Teams)", "Employee consents (Teams)"], lab_refresh: ["تحديث", "Actualiser", "Refresh"],
  repair_card: ["بطاقة الإصلاح", "Fiche de réparation", "Repair card"], rc_condition: ["الشرط", "Condition", "Condition"], rc_verify: ["التحقق", "Vérification", "Verification"], rc_rollback: ["التراجع", "Retour arrière", "Rollback"], rc_stop: ["متى تتوقف", "Arrêter si", "Stop when"],
  routes_title: ["خطوات الإصلاح الممكنة", "Actions possibles", "Possible actions"], rk_script: ["سكريبت (محاكاة فقط)", "Script (simulation seulement)", "Script (simulation only)"], rk_directory: ["دليل الشركة (محاكاة)", "Annuaire (simulé)", "Directory (simulated)"], rk_guided: ["إرشاد يدوي", "Procédure manuelle", "Manual steps"],
  rc_simulated: ["مجرّبة في المحاكاة فقط. لا تعمل تلقائيًا", "Testée en simulation seulement. Jamais automatique", "Simulation-tested only. Never automatic"],
  comments: ["التعليقات", "Commentaires", "Comments"], comment: ["تعليق", "Commentaire", "Comment"], add: ["إضافة", "Ajouter", "Add"], internal: ["داخلي (لا يراه الموظف)", "Interne (invisible pour l'employé)", "Internal (hidden from the employee)"], public: ["ظاهر للموظف", "Visible par l'employé", "Visible to the employee"],
  files_att: ["المرفقات (صور)", "Pièces jointes (images)", "Attachments (images)"], attach: ["إرفاق صورة", "Joindre une image", "Attach image"], att_note: ["يرى المرفقاتِ صاحبُ الطلب وفريقُ الدعم. تُزال البيانات الوصفية، أما ما يظهر داخل الصورة فيبقى. لا ترفع كلمات سر.", "Visibles par le demandeur et le support. Les métadonnées sont retirées, pas le contenu visible. N'envoyez aucun mot de passe.", "Visible to the requester and support. Metadata is removed; what is visible in the picture stays. Never upload passwords."],
  reopen: ["إعادة فتح", "Rouvrir", "Reopen"], reopen_why: ["ما الذي ما زال لا يعمل؟", "Qu'est-ce qui ne marche toujours pas ?", "What is still not working?"], reopen_of: ["إعادة فتح للتذكرة", "Réouverture du ticket", "Reopening of ticket"], reopened_as: ["أعيد فتحها في التذكرة", "Rouvert dans le ticket", "Reopened as ticket"],
  merge: ["دمج كمكررة", "Fusionner comme doublon", "Merge as duplicate"], merge_into: ["رقم التذكرة الأصلية", "Numéro du ticket d'origine", "Original ticket number"], merged_into: ["دُمجت في التذكرة", "Fusionné dans le ticket", "Merged into ticket"], duplicates: ["تذاكر مكررة", "Doublons", "Duplicates"],
  tech_details: ["تفاصيل تقنية", "Détails techniques", "Technical details"], back: ["إغلاق العرض", "Fermer l'affichage", "Close view"], ask_bot: ["اطلب المساعدة", "Demander de l'aide", "Ask for help"],
  nav_support: ["الدعم", "Assistance", "Support"], nav_desk: ["التذاكر", "Tickets", "Desk"], nav_policy: ["السياسات", "Politiques", "Policy"], nav_ai: ["الذكاء", "IA", "AI"], nav_onboard: ["التسجيل", "Inscription", "Onboarding"],
  describe: ["صف المشكلة (لا تكتب أي كلمة سر أو رمز)", "Décrivez le problème (jamais de mot de passe)", "Describe the problem (never type a password or PIN)"], send: ["إرسال", "Envoyer", "Send"], refresh: ["تحديث", "Actualiser", "Refresh"], fresh: ["مشكلة جديدة", "Nouveau problème", "New problem"],
  yes: ["نعم", "Oui", "Yes"], no: ["لا", "Non", "No"], solved: ["تصلّحت", "C'est réparé", "It works now"], still: ["ما زالت", "Toujours en panne", "Still broken"],
  shot: ["صورة الخطأ (png / jpg)", "Capture de l'erreur (png / jpg)", "Error screenshot (png / jpg)"],
  shotoff: ["إرسال الصور معطل: لا يُسمح به إلا في وضع ENTERPRISE_PAID_AI.", "Envoi d'images désactivé : autorisé uniquement en mode ENTERPRISE_PAID_AI.", "Screenshots are disabled: allowed only in ENTERPRISE_PAID_AI mode."],
  only_role: ["هذه الصفحة ليست لدورك.", "Cette page n'est pas pour votre rôle.", "This page is not for your role."], saved: ["تم الحفظ.", "Enregistré.", "Saved."], error: ["تعذر التنفيذ", "Échec", "Failed"],
  mfa: ["تأكيد MFA (رمز جديد من التطبيق) — صالح 5 دقائق", "Confirmation MFA (nouveau code) — valable 5 minutes", "MFA confirmation (a fresh code) — valid 5 minutes"],
  mode: ["الوضع", "Mode", "Mode"], demo: ["DEMO_FREE_AI — تحذير: المزود المجاني قد يستعمل البيانات. لا ترسل بيانات حقيقية.", "DEMO_FREE_AI — attention : un service gratuit peut utiliser les données. Aucune donnée réelle.", "DEMO_FREE_AI — warning: a free tier may use the data. No real data."],
  ent: ["ENTERPRISE_PAID_AI", "ENTERPRISE_PAID_AI", "ENTERPRISE_PAID_AI"], none_ai: ["بدون ذكاء (قواعد فقط)", "Sans IA (règles seules)", "No AI (rules only)"], ack: ["أقر بشروط الخدمة غير المدفوعة", "J'accepte les conditions de l'offre gratuite", "I acknowledge the unpaid-tier terms"],
  provider: ["المزود", "Fournisseur", "Provider"], model: ["اسم الموديل (قابل للتعديل)", "Nom du modèle (modifiable)", "Model name (editable)"], apikey: ["مفتاح API (اتركه فارغاً للإبقاء)", "Clé API (vide = inchangée)", "API key (leave empty to keep)"], billed: ["مشروع Gemini بفوترة مفعلة", "Projet Gemini avec facturation", "Gemini project has billing enabled"],
  save: ["حفظ", "Enregistrer", "Save"], test: ["اختبار الاتصال", "Tester la connexion", "Test connection"], unset: ["غير محدد", "Non défini", "Not set"],
  cards: ["بطاقات الإصلاح", "Fiches de réparation", "Repair cards"], types: ["أنواع التذاكر", "Types de tickets", "Ticket types"], filter: ["بحث", "Filtrer", "Filter"], dflt: ["افتراضي (بموافقة L2)", "Par défaut (approbation L2)", "Default (L2 approval)"],
  DISABLED: ["معطل", "Désactivé", "Disabled"], GUIDE_ONLY: ["إرشاد", "Guidage", "Guide only"], APPROVAL_L2: ["بموافقة L2", "Approbation L2", "L2 approval"], AUTO_L1: ["آلي L1", "Auto L1", "Auto L1"], PROACTIVE_AUTO: ["استباقي", "Proactif", "Proactive"],
  locked: ["مقفل", "Verrouillé", "Locked"], nowin: ["غير مؤكد على Windows", "Non confirmé sous Windows", "Not confirmed on Windows"], noowner: ["المالك لم يؤكد", "Non confirmé par le propriétaire", "Owner has not confirmed"],
  devices: ["الأجهزة", "Appareils", "Devices"], host: ["الاسم", "Nom", "Host"], owner: ["صاحبه", "Utilisateur", "User"], seen: ["آخر ظهور", "Vu la dernière fois", "Last seen"], never: ["لم يتصل", "Jamais", "Never"], state: ["الحالة", "État", "State"],
  q1: ["طابور L1 (مراقبة)", "File L1 (suivi)", "L1 queue (watch)"], q2: ["طابور L2", "File L2", "L2 queue"], empty: ["لا شيء", "Rien", "Nothing"], open: ["فتح", "Ouvrir", "Open"],
  approve: ["موافقة وتشغيل الإصلاح", "Approuver et lancer la réparation", "Approve and run the fix"], refuse: ["رفض", "Refuser", "Refuse"], tv: ["فتح جلسة TeamViewer", "Ouvrir une session TeamViewer", "Open TeamViewer session"], take: ["أخذ التذكرة", "Prendre", "Take"], resolve: ["حُلت", "Résolu", "Resolved"], close: ["إغلاق", "Clore", "Close"],
  queued: ["الطلب أُرسل للجهاز؛ لم تصل نتيجة تنفيذ بعد.", "Demande envoyée à l'appareil ; aucun résultat reçu.", "Request queued for the device; no execution result yet."], tvlink: ["رابط الجلسة (سُجلت في التدقيق)", "Lien de session (journalisé)", "Session link (recorded in the audit)"],
  company: ["إنشاء شركة", "Créer une entreprise", "Create a company"], tid: ["معرّف الشركة", "Identifiant entreprise", "Company ID"], cname: ["اسم الشركة", "Nom de l'entreprise", "Company name"], lead: ["اسم المسؤول", "Nom du responsable", "Lead name"], llogin: ["اسم دخول المسؤول", "Identifiant du responsable", "Lead login name"],
  emp: ["إضافة موظف", "Ajouter un employé", "Add a person"], name: ["الاسم", "Nom", "Name"], role: ["الدور", "Rôle", "Role"], employee: ["موظف", "Employé", "Employee"], technician: ["تقني", "Technicien", "Technician"],
  token: ["رمز تسجيل الوكيل", "Jeton d'inscription de l'agent", "Agent enrollment token"], hostname: ["اسم الحاسوب", "Nom de l'ordinateur", "Computer name"], gen: ["توليد", "Générer", "Generate"],
  map: ["ربط الموظف بالجهاز", "Lier une personne à un appareil", "Map a person to a device"], giveonce: ["سلّم رمز التفعيل لصاحبه؛ يظهر مرة واحدة.", "Remettez ce code à la personne ; affiché une seule fois.", "Give this activation code to the person; shown once."],
  steps: ["خطوات التثبيت (مختبر فقط: السكربت غير موقَّع)", "Installation (laboratoire : script non signé)", "Install steps (lab only: the script is not signed)"], leadonly: ["رمز الجهاز والربط: لمسؤول الشركة (lead) فقط.", "Jeton et liaison : responsable (lead) uniquement.", "Device token and mapping: company lead only."],
};
let lang = "ar";
try { const l = localStorage.getItem("vd_lang"); if (LANGS.includes(l)) lang = l; } catch { /* per-viewer convenience only */ }
export const t = (k) => (T[k] ? T[k][LANGS.indexOf(lang)] : k);
const painters = [];
export const curLang = () => lang;
export const when = (v) => (v ? new Date(v).toLocaleString(lang === "ar" ? "ar-TN-u-nu-latn" : lang, { dateStyle: "short", timeStyle: "short" }) : "—");
export function onLang(fn) { painters.push(fn); }
export const $ = (id) => document.getElementById(id);
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (k === "on") for (const [n, f] of Object.entries(v)) e.addEventListener(n, f); else if (v !== undefined && v !== null) e[k] = v; }
  e.append(...kids.filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
export const L = (tag, key, props = {}) => el(tag, { ...props, textContent: t(key) }, ); /* translated element, repainted on language change */
let csrf = null;
export async function api(path, { method = "GET", body } = {}) {
  const headers = {}; if (body !== undefined) headers["content-type"] = "application/json"; if (csrf && method !== "GET") headers["x-csrf"] = csrf;
  try {
    const r = await fetch(path, { method, headers, credentials: "same-origin", body: body === undefined ? undefined : JSON.stringify(body) });
    let data = {}; try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, ok: r.ok, data };
  } catch { return { status: 0, ok: false, data: { error: "network" } }; }
}
export function say(node, res, okText) { node.className = res.ok ? "ok" : "bad"; node.textContent = res.ok ? okText || t("saved") : t("error") + ": " + (res.data.error || res.data.reason || res.status); }
function paint() {
  document.documentElement.lang = lang; document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  for (const n of document.querySelectorAll("[data-i18n]")) n.textContent = t(n.dataset.i18n);
  for (const f of painters) f();
}
/* step-up box used by the pages that change sensitive things */
export function stepUpBox(node) {
  const input = el("input", { inputMode: "numeric", autocomplete: "one-time-code", maxLength: 6 }), out = el("p"), label = el("label"), btn = el("button", { type: "button" });
  label.dataset.i18n = "mfa"; btn.dataset.i18n = "confirm";
  btn.addEventListener("click", async () => { const r = await api("/api/auth/step-up", { method: "POST", body: { totp: input.value } }); say(out, r, "MFA ✓"); input.value = ""; });
  node.append(label, input, btn, out); paint();
}
/* roles: null = no sign-in needed; "owner" = platform owner; or a list of person roles. Returns the status object, or null when the page must not continue. */
export async function boot(roles) {
  const s = (await api("/api/app/status")).data; csrf = s.csrf || null;
  const u = s.user;
  const nav = el("header", {}, el("strong", { textContent: "VeloDesk" }));
  const link = (href, key) => { const a = el("a", { href }); a.dataset.i18n = key; nav.append(a); };
  if (u) {
    link("/app/support", "nav_support");
    if (u.role !== "employee") { link("/app/desk", "nav_desk"); link("/app/admin/policy", "nav_policy"); }
    if (s.ops && u.role === "employee") link("/app/journey", "nav_journey");
    if (s.ops && u.role !== "employee") { link("/app/ops", "nav_ops"); link("/app/journey", "nav_journey"); link("/app/patch", "nav_patch"); if (u.role === "lead") link("/app/reports", "nav_reports"); }
    if (u.owner) { link("/app/admin/ai", "nav_ai"); link("/app/admin/signups", "nav_signups"); }
    if (u.owner || u.role === "lead") link("/app/onboard", "nav_onboard");
    if (u.owner || u.role !== "employee") link("/app/stop", "nav_stop");
    if (u.role === "lead") link("/app/permissions", "nav_perm");
  }
  nav.append(el("span", { className: "sp" }));
  const pick = el("select", {}, ...LANGS.map((l) => el("option", { value: l, textContent: l.toUpperCase() })));
  pick.value = lang; pick.style.width = "auto"; pick.setAttribute("aria-label", "language");
  pick.addEventListener("change", () => { lang = pick.value; try { localStorage.setItem("vd_lang", lang); } catch { /* ignore */ } paint(); });
  nav.append(pick);
  if (u) { const out = el("button", { className: "alt", type: "button", on: { click: async () => { await api("/api/auth/logout", { method: "POST", body: {} }); location.href = "/app/login"; } } }); out.dataset.i18n = "logout"; nav.append(el("span", { className: "mute", textContent: u.name }), out); }
  document.body.prepend(nav);
  if (s.simulation !== false) { const b = el("div", { className: "banner", id: "sim" }); b.dataset.i18n = "sim"; document.body.prepend(b); }
  paint();
  if (s.blocked) { const m = document.querySelector("main"); m.replaceChildren(el("div", { className: "card bad", textContent: t("blocked") })); return null; }
  if (roles === null) return s;
  if (!u) { location.href = "/app/login"; return null; }
  const allowed = roles === "owner" ? u.owner : roles.includes(u.role) || (roles.includes("owner") && u.owner);
  if (!allowed) { const m = document.querySelector("main"); m.replaceChildren(el("div", { className: "card bad", textContent: t("only_role") })); return null; }
  return s;
}
export { paint };
