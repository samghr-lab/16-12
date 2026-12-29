# السجلّ الموحّد للإصلاحات

ملف مولَّد من `lib/platform/unified-fixes.mjs`. لا تعدّله باليد.

السجلّ للقراءة فقط: لا أوامر فيه، لا يمنح صلاحية، ولا يستعمله أي مسار تشغيل. كل إصلاح فيه `simulated` ويلزمو موافقة، ولا شيء automatic.

## التعارضات ذات الأولوية العالية

| الإصلاح | التعارض |
|---|---|
| dns | مصدران للتأكيد: execution-policy يعتبر dns مؤكدًا من المالك، وfix-registry يبقيه غير مؤكَّد (review pending). |
| dns | تحقق الـplaybook يرجّع نجاح إذا انقطع اتصال IP بعد الإصلاح: الفحص يرجّع «ما فماش عطل أسماء» وقت ما يفشل الاتصال، والـverify يعكسو. |
| dhcp | الـplaybook يحرّر العناوين (release على كل بطاقات DHCP) قبل التجديد، وrepair-card وRepair.ps1 لا يحرّران أي عنوان. |
| dhcp | الموافقة: البطاقة APPROVAL، لكن EnterpriseAgent يشغّل الـplaybook وحده وقت انقطاع المنصة إذا apipaSelfHeal مفعّل (معطّل افتراضيًا، ويشترط ملفًا موقّعًا). |
| teams_cache | لاحقة النسخة الاحتياطية مختلفة (.vdbak- مقابل .velodesk-): undo متاع Repair.ps1 ما يلقاش نسخة الـplaybook. |
| disk_cleanup | catalog slow يمسح TEMP المستخدم كامل بلا حد للعمر؛ Repair.ps1 والـplaybook يمسحو كان الأقدم من 7 أيام. |
| spooler | خدمة معطّلة: repair-card وRepair.ps1 يرفضو، والـplaybook يعيد تفعيلها. |
| print_queue_purge | catalog printer يمسح كل مهام الطباعة بلا نسخة؛ queue_purge ياخذ نسخة وعندو undo. |
| wu_reset | الشروط: البطاقة والـplaybook يطلبو restore point ومساحة، وwu_reset في Wave.ps1 يتحقق من وجود المجلد برك. |
| wlan_vpn | التحقق: البطاقة functional_test (الشبكات ظاهرة والمورد يفتح)، والـplaybook يعلن success بمجرد أن الخدمة تعمل. |
| outlook_creds_ost | الـplaybook يقول credentials يمسحها الموظف بنفسه، وcredentials_clear في Wave.ps1 يمسحها بالسكربت. |
| startup_pending_reboot | فعلان مختلفان: rollback البطاقة يعيد تفعيل startup entry، والـplaybook يعيد تشغيل الجهاز ولا يعطّل أي entry. |

## الملخّص

| الإصلاح | catalog | repair-cards | wave1-cards | playbook | risk | التعارضات | المنفّذ |
|---|---|---|---|---|---|---|---|
| dns | dns | - | dns | dns | low | 4 | endpoint_agent, playbook_runner |
| dhcp | - | dhcp | apipa_dhcp | apipa_dhcp | low | 4 | repair_script, playbook_runner, enterprise_agent |
| time_sync | - | time_sync | time_sync | time_sync | low | 1 | repair_script, playbook_runner |
| teams_cache | - | teams_cache | teams_cache | teams_cache | medium | 3 | repair_script, playbook_runner |
| onedrive_sync | - | - | onedrive_sync | onedrive_sync | unrated | 2 | wave_script, playbook_runner |
| disk_cleanup | slow | disk_cleanup | disk_smart | disk_smart | medium | 3 | endpoint_agent, repair_script, wave_script, playbook_runner |
| spooler | - | spooler | spooler_device | spooler_device | low | 1 | repair_script, playbook_runner |
| print_queue_purge | printer | - | - | - | medium | 1 | endpoint_agent, wave_script |
| print_stuck_job | - | - | print_stuck_job | print_stuck_job | unrated | 1 | wave_script, playbook_runner |
| audio | audio | audio | - | - | low | 1 | endpoint_agent, repair_script |
| explorer | explorer | - | - | - | low | 0 | endpoint_agent |
| sfc | sfc | - | - | - | low | 1 | endpoint_agent, wave_script |
| network_reset | network | - | - | - | high | 2 | endpoint_agent, wave_script |
| update_services | update | - | - | - | low | 1 | endpoint_agent |
| wu_reset | - | - | wu_reset | wu_reset | unrated | 2 | wave_script, playbook_runner |
| proxy_hosts_autoip | - | - | proxy_hosts_autoip | proxy_hosts_autoip | unrated | 1 | wave_script, playbook_runner |
| wlan_vpn | - | - | wlan_vpn | wlan_vpn | unrated | 2 | wave_script, playbook_runner |
| outlook_offline_outbox | - | - | outlook_offline_outbox | outlook_offline_outbox | unrated | 2 | wave_script, playbook_runner |
| outlook_creds_ost | - | - | outlook_creds_ost | outlook_creds_ost | high | 2 | wave_script, playbook_runner |
| teams_audio_mic | - | - | teams_audio_mic | teams_audio_mic | unrated | 1 | wave_script, playbook_runner |
| startup_pending_reboot | - | - | startup_pending_reboot | startup_pending_reboot | unrated | 1 | wave_script, playbook_runner |
| tuntrust | - | - | tuntrust | tuntrust | high | 1 | playbook_runner |

## dns

- risk: low · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): the device is online; no company-wide DNS or proxy incident is open
- التحقق: at least two names resolve after the repair in every repeat, after a failure was observed before it
- rollback: nothing to restore: the resolver cache is refilled by the next queries (observed in W7-1c)
- fix-registry (Business): dns (local-agent), sd.dns_flush (future-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| catalog | dns | low | sites don't load but connection exists | result-v4 checks in the Endpoint Agent | reversible | not declared |
| wave1Card | dns | AUTO / normal | the device is online; no company-wide DNS or proxy incident is open | at least two names resolve after the repair in every repeat, after a failure was observed before it | nothing to restore: the resolver cache is refilled by the next queries (observed in W7-1c) | verified_windows |
| playbook | dns | - | IP connectivity works and names do not resolve | names resolve again | none | classified / simulated |

المنفّذ:
- endpoint_agent `dns`: platform signed order; owner-confirmed
- playbook_runner `dns`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **high**: مصدران للتأكيد: execution-policy يعتبر dns مؤكدًا من المالك، وfix-registry يبقيه غير مؤكَّد (review pending).
- **medium**: maturity: بطاقة wave1 تقول verified_windows وتسمح AUTO، وrunner الـplaybooks يصف كل الملفات CLASSIFIED / SIMULATED.
- **high**: تحقق الـplaybook يرجّع نجاح إذا انقطع اتصال IP بعد الإصلاح: الفحص يرجّع «ما فماش عطل أسماء» وقت ما يفشل الاتصال، والـverify يعكسو.
- **medium**: التحقق: البطاقة تطلب اسمين على الأقل في كل تكرار، والـplaybook يقبل نجاح أي اسم مرة واحدة.

## dhcp

- risk: low · maturity: simulated · approval: required · automatic: لا
- الشرط (repairCard): 169.254 address on a physical adapter with DHCP enabled
- التحقق: Network address with a gateway
- rollback: None: no address is released
- fix-registry (Business): sd.dhcp_renew (future-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| repairCard | dhcp | R1 | 169.254 address on a physical adapter with DHCP enabled | Network address with a gateway | None: no address is released | simulated |
| wave1Card | apipa_dhcp | APPROVAL / normal | no other user is affected; no static address is required by policy | an address from the network scope and a gateway reply | return to the previously recorded adapter settings | classified |
| playbook | apipa_dhcp | - | a self-assigned address and a DHCP adapter that is up | no self-assigned address remains | renew again | classified / simulated |

المنفّذ:
- repair_script `dhcp`: technician on a test device; lab-run by a lead when VD_LAB_REPAIR=1
- playbook_runner `apipa_dhcp`: technician, manual; -Apply and a signed file; no approval parameter
- enterprise_agent `apipa_dhcp`: offline self-heal when apipaSelfHeal=true (off by default), signed file

التعارضات:
- **high**: الـplaybook يحرّر العناوين (release على كل بطاقات DHCP) قبل التجديد، وrepair-card وRepair.ps1 لا يحرّران أي عنوان.
- **high**: الموافقة: البطاقة APPROVAL، لكن EnterpriseAgent يشغّل الـplaybook وحده وقت انقطاع المنصة إذا apipaSelfHeal مفعّل (معطّل افتراضيًا، ويشترط ملفًا موقّعًا).
- **medium**: خدمة DHCP المعطّلة: Repair.ps1 يرفض، والـplaybook يعيدها Automatic ويشغّلها.
- **low**: الاسم مختلف: dhcp في repair-cards وapipa_dhcp في wave1 والـplaybooks.

## time_sync

- risk: low · maturity: simulated · approval: required · automatic: لا
- الشرط (repairCard): Measured skew above 60 s
- التحقق: Skew measured again
- rollback: None: the time source is not changed

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| repairCard | time_sync | R1 | Measured skew above 60 s | Skew measured again | None: the time source is not changed | simulated |
| wave1Card | time_sync | APPROVAL / normal | a trusted time source is reachable | skew measured again after synchronisation | set the previous time source | classified |
| playbook | time_sync | - | source reachable and skew above 60 s | skew at or below 60 s | stop the time service if it was stopped | classified / simulated |

المنفّذ:
- repair_script `time_sync`: technician on a test device; lab-run by a lead when VD_LAB_REPAIR=1
- playbook_runner `time_sync`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **low**: rollback: بطاقة wave1 تقول إرجاع مصدر الوقت السابق، بينما repair-card والـplaybook لا يغيّران المصدر أصلًا.

## teams_cache

- risk: medium · maturity: simulated · approval: required · automatic: لا
- الشرط (repairCard): Cache folder present, employee consents, no meeting
- التحقق: Sign in and place a test call
- rollback: Folder is renamed, never deleted, can be restored

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| repairCard | teams_cache | R2 | Cache folder present, employee consents, no meeting | Sign in and place a test call | Folder is renamed, never deleted, can be restored | simulated |
| wave1Card | teams_cache | GUIDED / normal | no meeting is in progress | sign in and place a test call | the cache is rebuilt at next sign-in | classified |
| playbook | teams_cache | - | employee session, not in a meeting, new-Teams cache present | folder set aside; sign-in and a test call are the proof | rename the folder back | classified / simulated |

المنفّذ:
- repair_script `teams_cache`: technician on a test device; lab-run by a lead when VD_LAB_REPAIR=1; -Consent
- playbook_runner `teams_cache`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **medium**: مستوى الموافقة: wave1 GUIDED وaction-routes technician_approval وRepair.ps1 يكتفي بـ-Consent.
- **high**: لاحقة النسخة الاحتياطية مختلفة (.vdbak- مقابل .velodesk-): undo متاع Repair.ps1 ما يلقاش نسخة الـplaybook.
- **low**: النطاق: Repair.ps1 يعالج Teams الجديد والقديم، والـplaybook الجديد فقط.

## onedrive_sync

- risk: unrated · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): local changes are listed and safe; the account is the work account
- التحقق: a test file goes to the web and back
- rollback: local files stay in place; relink the previous folder

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | onedrive_sync | APPROVAL / normal | local changes are listed and safe; the account is the work account | a test file goes to the web and back | local files stay in place; relink the previous folder | classified |
| playbook | onedrive_sync | - | employee session; resume, or reset with explicit confirmation | client running; a file reaching the web is the proof | start the client | classified / simulated |

المنفّذ:
- wave_script `sync_resume`: technician, manual; -Consent
- wave_script `onedrive_reset`: technician, manual; -Consent; -Approved
- playbook_runner `onedrive_sync`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **medium**: مستوى الموافقة: البطاقة APPROVAL، وsync_resume في Wave.ps1 يكتفي بموافقة الموظف.
- **low**: ما فماش repair-card، إذن ما يتشغّلش من lab-run وما يظهرش id متاعو في kill switch.

## disk_cleanup

- risk: medium · maturity: simulated · approval: required · automatic: لا
- الشرط (repairCard): Less than 5 GB or 10% free, disk healthy
- التحقق: Free space before and after
- rollback: None: deletion is final (Temp older than 7 days only)
- fix-registry (Business): slow (local-agent), sd.disk_clean (future-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| catalog | slow | medium | high usage/low disk space/temp files | result-v4 checks in the Endpoint Agent | not reversible | not declared |
| repairCard | disk_cleanup | R2 | Less than 5 GB or 10% free, disk healthy | Free space before and after | None: deletion is final (Temp older than 7 days only) | simulated |
| wave1Card | disk_smart | APPROVAL / normal | SMART is healthy; no user document is in the cleanup scope | free space before and after | deleted temporary files cannot be restored: user files are out of scope | classified |
| playbook | disk_smart | - | disk SMART healthy | free space increased | none | classified / simulated |

المنفّذ:
- endpoint_agent `slow`: platform signed order; not owner-confirmed
- repair_script `disk_cleanup`: technician on a test device; lab-run by a lead when VD_LAB_REPAIR=1
- wave_script `recycle_cleanup`: technician, manual; -Consent
- wave_script `update_cleanup`: technician, manual; -Approved
- playbook_runner `disk_smart`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **high**: catalog slow يمسح TEMP المستخدم كامل بلا حد للعمر؛ Repair.ps1 والـplaybook يمسحو كان الأقدم من 7 أيام.
- **medium**: الشرط: repair-card يطلب أقل من 5GB أو 10%، والـplaybook يطلب SMART سليم برك.
- **low**: المجلدات: Repair.ps1 ينظّف TEMP المستخدم وWindows Temp، والـplaybook Windows Temp فقط.

## spooler

- risk: low · maturity: simulated · approval: required · automatic: لا
- الشرط (repairCard): Spooler stopped, not disabled, workstation that shares no printer
- التحقق: Service stays running, then the employee prints a page
- rollback: Stop the service if it does not stay up
- fix-registry (Business): sd.print_spooler (future-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| repairCard | spooler | R1 | Spooler stopped, not disabled, workstation that shares no printer | Service stays running, then the employee prints a page | Stop the service if it does not stay up | simulated |
| wave1Card | spooler_device | APPROVAL / normal | the printer is not shared from a server; no other user's job is in the queue | the employee holds a printed page | stop the service again if it loops | classified |
| playbook | spooler_device | - | device spooler (not shared, not a server) and stopped | stays running; a printed page is the proof | stop again | classified / simulated |

المنفّذ:
- repair_script `spooler`: technician on a test device; lab-run by a lead when VD_LAB_REPAIR=1
- playbook_runner `spooler_device`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **high**: خدمة معطّلة: repair-card وRepair.ps1 يرفضو، والـplaybook يعيد تفعيلها.

## print_queue_purge

- risk: medium · maturity: simulated · approval: required · automatic: لا
- الشرط (catalog): stuck print jobs
- التحقق: result-v4 checks in the Endpoint Agent
- rollback: not reversible
- fix-registry (Business): printer (local-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| catalog | printer | medium | stuck print jobs | result-v4 checks in the Endpoint Agent | not reversible | not declared |

المنفّذ:
- endpoint_agent `printer`: platform signed order; not owner-confirmed
- wave_script `queue_purge`: technician, manual; -Approved

التعارضات:
- **high**: catalog printer يمسح كل مهام الطباعة بلا نسخة؛ queue_purge ياخذ نسخة وعندو undo.

## print_stuck_job

- risk: unrated · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): the job owner agrees to lose that job
- التحقق: a new real job prints
- rollback: the cancelled job must be sent again by its owner

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | print_stuck_job | APPROVAL / normal | the job owner agrees to lose that job | a new real job prints | the cancelled job must be sent again by its owner | classified |
| playbook | print_stuck_job | - | exactly one stuck job and its owner agrees | job gone; a new job printing is the proof | none | classified / simulated |

المنفّذ:
- wave_script `job_cancel_single`: technician, manual; -Consent
- playbook_runner `print_stuck_job`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **medium**: مستوى الموافقة: البطاقة APPROVAL، وWave.ps1 يكتفي بموافقة الموظف.

## audio

- risk: low · maturity: simulated · approval: required · automatic: لا
- الشرط (repairCard): Audiosrv stopped and not disabled
- التحقق: Service stays running and the employee hears the test tone
- rollback: Stop the service if it does not stay up
- fix-registry (Business): audio (local-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| catalog | audio | low | audio service/no sound | result-v4 checks in the Endpoint Agent | reversible | not declared |
| repairCard | audio | R1 | Audiosrv stopped and not disabled | Service stays running and the employee hears the test tone | Stop the service if it does not stay up | simulated |

المنفّذ:
- endpoint_agent `audio`: platform signed order; not owner-confirmed
- repair_script `audio`: technician on a test device; lab-run by a lead when VD_LAB_REPAIR=1

التعارضات:
- **medium**: فعلان مختلفان بنفس الاسم: catalog يعيد تشغيل الخدمة قسرًا حتى لو تعمل، وrepair-card يشغّل خدمة متوقفة فقط.

## explorer

- risk: low · maturity: simulated · approval: required · automatic: لا
- الشرط (catalog): frozen taskbar/desktop
- التحقق: result-v4 checks in the Endpoint Agent
- rollback: reversible
- fix-registry (Business): explorer (local-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| catalog | explorer | low | frozen taskbar/desktop | result-v4 checks in the Endpoint Agent | reversible | not declared |

المنفّذ:
- endpoint_agent `explorer`: platform signed order; not owner-confirmed

## sfc

- risk: low · maturity: simulated · approval: required · automatic: لا
- الشرط (catalog): crashes/blue screens/corrupt files
- التحقق: result-v4 checks in the Endpoint Agent
- rollback: reversible
- fix-registry (Business): sfc (local-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| catalog | sfc | low | crashes/blue screens/corrupt files | result-v4 checks in the Endpoint Agent | reversible | not declared |

المنفّذ:
- endpoint_agent `sfc`: platform signed order; not owner-confirmed
- wave_script `sfc`: technician, manual; -Approved

التعارضات:
- **low**: معرّف مرتين: catalog (EndpointAgent) وWave.ps1. وcatalog يعطيه risk low بينما fix-registry يطلب مراجعتك.

## network_reset

- risk: high · maturity: simulated · approval: required · automatic: لا
- الشرط (catalog): no connection/adapter/gateway problems
- التحقق: result-v4 checks in the Endpoint Agent
- rollback: not reversible
- fix-registry (Business): network (local-agent), sd.adapter_reset (future-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| catalog | network | high | no connection/adapter/gateway problems | result-v4 checks in the Endpoint Agent | not reversible | not declared |

المنفّذ:
- endpoint_agent `network`: platform signed order; not owner-confirmed
- wave_script `winsock_reset`: technician, manual; -Consent; -Approved

التعارضات:
- **medium**: التحقق: winsock_reset في Wave.ps1 يرجّع true ديما؛ تأكيد المستخدم هو الإثبات الوحيد.
- **medium**: catalog network يجمع release وrenew وflushdns وwinsock reset في فعل واحد، وما عندوش بطاقة مقابلة.

## update_services

- risk: low · maturity: simulated · approval: required · automatic: لا
- الشرط (catalog): Windows Update stuck
- التحقق: result-v4 checks in the Endpoint Agent
- rollback: reversible
- fix-registry (Business): update (local-agent), sd.service_restart (future-agent)

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| catalog | update | low | Windows Update stuck | result-v4 checks in the Endpoint Agent | reversible | not declared |

المنفّذ:
- endpoint_agent `update`: platform signed order; not owner-confirmed

التعارضات:
- **low**: catalog update إعادة تشغيل خدمات فقط، وهو فعل مختلف عن wu_reset.

## wu_reset

- risk: unrated · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): a restore point exists; free disk space is sufficient; updates are not blocked by policy
- التحقق: the update finishes and its version is recorded
- rollback: return to the restore point

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | wu_reset | APPROVAL / normal | a restore point exists; free disk space is sufficient; updates are not blocked by policy | the update finishes and its version is recorded | return to the restore point | classified |
| playbook | wu_reset | - | 10% free, no pending reboot, updates not blocked; restore point taken | update service running; the update finishing is the proof | old folder renamed back | classified / simulated |

المنفّذ:
- wave_script `wu_reset`: technician, manual; -Approved
- wave_script `service_restart:wuauserv`: technician, manual
- playbook_runner `wu_reset`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **high**: الشروط: البطاقة والـplaybook يطلبو restore point ومساحة، وwu_reset في Wave.ps1 يتحقق من وجود المجلد برك.
- **medium**: لاحقة النسخة مختلفة (.vdbak- مقابل .velodesk-).

## proxy_hosts_autoip

- risk: unrated · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): the setting is not imposed by company policy
- التحقق: the blocked site opens in two browsers
- rollback: restore the recorded proxy, hosts line or address

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | proxy_hosts_autoip | APPROVAL / normal | the setting is not imposed by company policy | the blocked site opens in two browsers | restore the recorded proxy, hosts line or address | classified |
| playbook | proxy_hosts_autoip | - | target and test URL given, not imposed by policy | the test URL answers | previous proxy flag or hosts file restored | classified / simulated |

المنفّذ:
- wave_script `proxy_off`: technician, manual; -Consent; -Approved
- wave_script `hosts_clean`: technician, manual; -Approved
- wave_script `ip_auto`: technician, manual; -Approved
- playbook_runner `proxy_hosts_autoip`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **low**: البطاقة تشمل العنوان الثابت، والـplaybook ما يعالجش إلا proxy وhosts.

## wlan_vpn

- risk: unrated · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): the user is not on a remote session that the change would cut
- التحقق: networks are listed and the company resource opens
- rollback: restore the previous service start type or VPN profile

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | wlan_vpn | APPROVAL / normal | the user is not on a remote session that the change would cut | networks are listed and the company resource opens | restore the previous service start type or VPN profile | classified |
| playbook | wlan_vpn | - | WLAN service stopped, or a named VPN service and no remote session | the service is running | previous service state restored | classified / simulated |

المنفّذ:
- wave_script `service_restart:WlanSvc`: technician, manual
- wave_script `wifi_profile_forget`: technician, manual; -Consent
- playbook_runner `wlan_vpn`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **high**: التحقق: البطاقة functional_test (الشبكات ظاهرة والمورد يفتح)، والـplaybook يعلن success بمجرد أن الخدمة تعمل.
- **medium**: مستوى الموافقة: البطاقة APPROVAL، وتشغيل WlanSvc في Wave.ps1 بلا -Approved.

## outlook_offline_outbox

- risk: unrated · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): the user saved open drafts
- التحقق: a test message is sent and received
- rollback: restore work-offline state; the stuck message is kept, never deleted

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | outlook_offline_outbox | APPROVAL / normal | the user saved open drafts | a test message is sent and received | restore work-offline state; the stuck message is kept, never deleted | classified |
| playbook | outlook_offline_outbox | - | Outlook hung and drafts saved | process gone; a test message is the proof | none | classified / simulated |

المنفّذ:
- wave_script `process_kill_reopen`: technician, manual; -Consent
- playbook_runner `outlook_offline_outbox`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **medium**: rollback: البطاقة تقول إرجاع حالة Work Offline، والـplaybook يقتل Outlook المعلّق وما عندوش rollback.
- **medium**: مستوى الموافقة: البطاقة APPROVAL، وprocess_kill_reopen يكتفي بموافقة الموظف.

## outlook_creds_ost

- risk: high · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): the mailbox is complete on the server; local-only archives are identified and backed up
- التحقق: the client opens and a test message is sent and received
- rollback: keep the old data file until the employee confirms

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | outlook_creds_ost | APPROVAL / high | the mailbox is complete on the server; local-only archives are identified and backed up | the client opens and a test message is sent and received | keep the old data file until the employee confirms | classified |
| playbook | outlook_creds_ost | - | OST path, mailbox complete on server, archives backed up, Outlook closed | old file kept; opening and sending is the proof | rename the old file back | classified / simulated |

المنفّذ:
- wave_script `credentials_clear`: technician, manual; -Consent; -Approved
- wave_script `ost_rebuild`: technician, manual; -Consent; -Approved
- playbook_runner `outlook_creds_ost`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **high**: الـplaybook يقول credentials يمسحها الموظف بنفسه، وcredentials_clear في Wave.ps1 يمسحها بالسكربت.
- **medium**: لاحقة النسخة مختلفة بين الـplaybook وWave.ps1.

## teams_audio_mic

- risk: unrated · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): the headset is connected and its mute button is off
- التحقق: the other side hears the employee and the employee hears the test tone
- rollback: return to the previous default device and permission

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | teams_audio_mic | APPROVAL / normal | the headset is connected and its mute button is off | the other side hears the employee and the employee hears the test tone | return to the previous default device and permission | classified |
| playbook | teams_audio_mic | - | employee session, microphone denied for the user only | permission allowed; being heard is the proof | previous permission restored | classified / simulated |

المنفّذ:
- wave_script `privacy_permission_grant`: technician, manual; -Consent
- playbook_runner `teams_audio_mic`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **medium**: البطاقة APPROVAL وتذكر الجهاز الافتراضي؛ التنفيذ صلاحية الميكروفون فقط وبموافقة الموظف.

## startup_pending_reboot

- risk: unrated · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): the employee saved their work and agreed to the restart
- التحقق: boot or login time before and after
- rollback: re-enable the startup entry that was disabled

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | startup_pending_reboot | APPROVAL / normal | the employee saved their work and agreed to the restart | boot or login time before and after | re-enable the startup entry that was disabled | classified |
| playbook | startup_pending_reboot | - | a reboot is pending, work saved, employee agreed | only provable after the restart | cancel the scheduled restart | classified / simulated |

المنفّذ:
- wave_script `startup_disable`: technician, manual; -Consent
- playbook_runner `startup_pending_reboot`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **high**: فعلان مختلفان: rollback البطاقة يعيد تفعيل startup entry، والـplaybook يعيد تشغيل الجهاز ولا يعطّل أي entry.

## tuntrust

- risk: high · maturity: simulated · approval: required · automatic: لا
- الشرط (wave1Card): the certificate is not expired; no signing operation is running
- التحقق: the middleware service runs and the certificate is detected on the token
- rollback: reinstall the previous middleware version

| المصدر | id | risk / floor | الشرط | التحقق | rollback | maturity |
|---|---|---|---|---|---|---|
| wave1Card | tuntrust | APPROVAL / high | the certificate is not expired; no signing operation is running | the middleware service runs and the certificate is detected on the token | reinstall the previous middleware version | classified |
| playbook | tuntrust | - | service name given by the company, no signing in progress | service running; the certificate detected is the proof | stop the service if it was stopped | classified / simulated |

المنفّذ:
- playbook_runner `tuntrust`: technician, manual; -Apply and a signed file; no approval parameter

التعارضات:
- **medium**: البطاقة: rollback بإعادة تثبيت النسخة السابقة وشرط شهادة غير منتهية؛ الـplaybook يعيد تشغيل الخدمة برك ولا يفحص الشهادة.

## إصلاحات في Wave.ps1 خارج المصادر الأربعة

لا بطاقة ولا playbook ولا تقييم risk:

`driver_enable`، `power_plan_set`، `default_printer_set`، `port_wsd_to_tcp`، `snmp_status_disable`، `addin_disable`، `browser_clean`، `schedule_scan`، `dism`، `adware_clean`، `driver_reinstall`، `app_repair`، `app_reinstall`، `catalog_install`
