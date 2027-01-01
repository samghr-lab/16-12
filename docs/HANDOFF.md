# VeloHood / VeloDesk — وثيقة التسليم (2026-12-30)

Owner: Samer Gharbi. Repo: `samghr-lab/16-12` (public). فرع العمل: `import/velodesk-p1-p5` (بعد دمج PR #43، `21c1998`). PR #1 (import → main) مفتوح ومراجعتو للمالك برك. **لم يُنشر شيء.**

مستويات الدليل: **simulated** (اختبارات ومحاكاة) · **source-proven** (قراءة الكود) · **real-environment** (Windows أو خدمة حقيقية).

## 1. شنوة المنصة اليوم
| الطبقة | الموجود | الدليل |
|---|---|---|
| السيرفر | Node 22 في `lib/platform`، يبدأ بـ`tools/start.mjs`؛ store ملفات أو PostgreSQL (`lib/store/pg-*`)؛ `Dockerfile` | simulated + CI. **لا يوجد deployment** |
| الواجهة | `/app/`: login، signup، onboard، desk، support، ops، journey، permissions، patch، reports، stop | simulated |
| Desk وتذاكر | تذاكر L1/L2، SLA، merge/reopen، مرفقات، بوت موظف (عربي، فرنسي، إنقليزي) | simulated |
| أشجار القرار | `scenario-gym/trees` (مجمّدة إلا برفع صريح) + probes قراءة فقط من قائمة ثابتة | simulated |
| الإصلاحات | 8 في `lib/fix/catalog.mjs`؛ 6 بطاقات في `repair-cards.mjs`؛ السجل الموحّد `docs/fix-registry-unified.md` (22 عائلة) | simulated؛ بعضها real على `windows-2025` hosted فقط |
| Agent | PowerShell، Windows فقط: `agent/endpoint`، `agent/device`، `agent/repair` (يدوي)، `agent/enterprise` (يدوي، غير موصول بأوامر المنصة) | CI على Windows Server 2025 |
| الموقع القديم | صفحات `public/`، `netlify/functions/diagnose.js`، Python (`main.py`، `backend/`) | باقية، غير مراجعة هنا |

## 2. القفل على التنفيذ
- `OWNER_CONFIRMED` فيه `dns` برك (قرار 2026-12-13). إعداد الشركة الافتراضي: كل شيء بموافقة.
- `fix-registry.mjs` يبقي dns غير مؤكَّد، فالإصلاح التلقائي من التذكرة يذهب للتقني (تعارض مسجَّل، مقصود تركه).
- `VD_OPS=1`: محاكاة، localhost فقط، مرفوض في production وstaging. `VD_LAB_REPAIR=1`: مختبر، localhost فقط.
- Kill Switch على مستوى المنصة والشركة والإصلاح (`docs/kill-switch.md`).

## 3. الرحلات الموجودة
- `node tools/journey.mjs` (`docs/lab-journey.md`): سيرفر حقيقي على 127.0.0.1 عبر HTTP؛ agent الجهاز يمثّلو Node. simulated.
- `/app/journey` (`lib/platform/sim-journey.mjs`): عطل → تنبيه → تذكرة → طلب → موافقة شخص آخر → تنفيذ محاكى → تحقق → إغلاق. `spooler` و`disk_cleanup`: من تنبيه، بلا أشجار. simulated.
- نفس الصفحة، `dhcp` (الدفعة 1 من `N-4`، مسار النجاح برك): الفنّي يفتح تذكرة باسم موظف → الأشجار تختار `N-4` أو `N-DHCPSVC` → طلب → موافقة lead غير الطالب مع step-up → **تنفيذ محلي على الجهاز** (مقطوع، لا أمر عن بعد) → تحقق من العنوان ورد الـgateway → تأكيد الموظف من حسابو → إغلاق. النتيجة تتسجّل في `simoutcome/` برموز وتاريخ برك. ما فماش أمر موقّع. simulated.
- الدفعة 2 من `N-4` (مسارات الفشل): gateway ساكت، رجوع 169.254، خدمة DHCP Client معطّلة (ما تتطلبش موافقة أصلا)، «ما يخدمش» من الموظف، موافقة مرفوضة أو منتهية، وزر الإيقاف. كل حالة: تصعيد لـ«مسؤول الشبكة» أو L2 بدليل في التذكرة وملاحظة داخلية، ونتيجة في `simoutcome/`، والتذكرة تبقى مفتوحة. انتهاء الموافقة يتسجّل عند أول محاولة بعدو (ما فماش مؤقّت). `spooler` و`disk_cleanup` ما تبدّلوش. simulated.
- RMM وPSA (simulated، `VD_OPS=1` برك): profile للسيرفر، offline، recovery وmaintenance، checks للشبكة وأحداث typed (مصدرها synthetic)، تغيّر الـinventory، وPSA أدنى (ساعات ووقت وكشف، موش فاتورة). التفاصيل والنواقص في `docs/design/RMM-PSA-gaps.md`. الفرع `feat/rmm-monitoring-psa`: محلي 1493، منهم 1488 نجح و2 فشلو معروفين (`M5-04` و`tools/win-vm-test`) و3 skipped.

## 4. ما تغيّر في 2026-12-29
- #31 و#32: حذف Coach وpublic/demo وpublic/fix.
- #33: السجل الموحّد للإصلاحات (قراءة فقط).
- #34: `dns.ps1` يرجّع «غير معروف» بلا اتصال؛ `apipa_dhcp.ps1` يجدّد بطاقات 169.254 برك ويرفض خدمة معطّلة.
- #35: `slow` يمسح الملفات الأقدم من 7 أيام بلا junctions/reparse points؛ التحقق يعدّ نفس الملفات، و`before=0` ما يتقالش عليه «تحلّت».
- البصمات القديمة والجديدة في `docs/design/UNFREEZE-LOG.md`.

## 4ب. ما تغيّر بعد ذلك (#36 إلى #43)
- #37: محاكي أعطال `lib/platform/fault-sim.mjs` (شبكة). #38: المسار القديم ما يشغّلش `spooler` بلا الفحوص الأربعة.
- #39: 48 ورقة جديدة في الأشجار. #40: `docs/action-map.csv` (مرجعي).
- #41 و#42: `apipa_dhcp.ps1` و`dhcp` في `VeloDesk-Repair.ps1` ينجحو كان إذا الـgateway يردّ، وإلا «غير معروف».
- #42: ورقة `FD-1.7` (restart قاعدة البيانات) بموافقة. #43: `N-DHCPSVC` مربوطة ببطاقة `dhcp`.

## 5. حالة الاختبارات
- محلي (Linux، فرع الدفعة 1 من `N-4`): 1458؛ 1454 نجح، 1 فشل (`M5-04`)، 3 skipped.
- محلي (Linux، head `a597cf4`): 1434؛ 1430 نجح، 1 فشل (`M5-04`، معروف من قبل)، 3 skipped.
- CI على Windows Server 2025 بعد دمج #35: 1440؛ 1337 نجح، 0 فشل، 103 skipped.
- اختباران متذبذبان، كل واحد فشل مرة: `P1-FS3` (Windows، run بتاريخ 2026-12-29 09:33Z) و`S5-P1` (محلي). السبب غير معروف.
- **غير متحقق:** Windows 10/11، طابعة حقيقية، Office، TPM، WDAC/EDR/domain، tenant حقيقي، Pooler/Supabase (staging gate قبل بيانات أي حريف).

## 6. مجمّد ولا يتبدّل بلا قرار المالك
- `scenario-gym/trees`، وباقي `agent/enterprise`. كل رفع تجميد محصور ومسجّل في `UNFREEZE-LOG.md`.
- تعديل الإصلاحات القديمة متوقف (2026-12-29).
- `OWNER_CONFIRMED`، `catalog.mjs`، EndpointAgent (sha مثبّت).
- لا دمج بلا موافقة صريحة، لا `main`، لا نشر، لا شراء، لا tenant trial. لا retention ولا privacy final قبل قرار المالك ومحامي.

## 7. مفتوح
| الموضوع | المطلوب |
|---|---|
| تعارضات السجل الموحّد | مسجَّلة، بلا تعديل حاليا |
| `N-4`: عرض الدليل (دفعة 3) | بعد مراجعة الدفعة 2 |
| `apipa_dhcp` يشتغل كان كل البطاقات الفعلية 169.254 | قرار لاحق |
| مجلد غير مقروء داخل TEMP يخلي نتيجة `slow` «غير معروفة» | سلوك معروف |
| التنفيذ الحقيقي | تأكيد الموظف من حسابو، سباق الإلغاء في `orders.mjs`، تأكيد الإيقاف من الـagent |
| `retention.mjs` غير مستدعى؛ لا checkbox موافقة في signup | مع المحامي |
| روابط ميتة لـ`/coach` و`/fix` و`/demo` في الموقع القديم | تنظيف لاحق |
| على المالك | جهاز Windows 10/11 بـOffice وطابعة، hosting، ntfy topic، مراجعة قانونية (INPDP، 09-08)، code-signing cert، شركة pilot، branch protection |

## 2027-01-01 — no remote access
Owner decision: VeloHood has no remote access, remote assistance or remote control, and nothing replaces it. Removed: remote-session module and routes, TeamViewer id probe/field/button/link. Guard: `tests/p34-no-remote-access.test.mjs`. Old audit entries of type `remote_session` stay visible. Older design reports that mention remote sessions are history.
