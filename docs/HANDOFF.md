# VeloHood / VeloDesk — وثيقة التسليم (2026-12-29)

Owner: Samer Gharbi. Repo: `samghr-lab/16-12` (public). فرع العمل: `import/velodesk-p1-p5` (بعد دمج PR #35، `59feecc`). PR #1 (import → main) مفتوح ومراجعتو للمالك برك. **لم يُنشر شيء.**

مستويات الدليل: **simulated** (اختبارات ومحاكاة) · **source-proven** (قراءة الكود) · **real-environment** (Windows أو خدمة حقيقية).

## 1. شنوة المنصة اليوم
| الطبقة | الموجود | الدليل |
|---|---|---|
| السيرفر | Node 22 في `lib/platform`، يبدأ بـ`tools/start.mjs`؛ store ملفات أو PostgreSQL (`lib/store/pg-*`)؛ `Dockerfile` | simulated + CI. **لا يوجد deployment** |
| الواجهة | `/app/`: login، signup، onboard، desk، support، ops، journey، permissions، patch، reports، stop | simulated |
| Desk وتذاكر | تذاكر L1/L2، SLA، merge/reopen، مرفقات، بوت موظف (عربي، فرنسي، إنقليزي) | simulated |
| أشجار القرار | `scenario-gym/trees` (مجمّدة) + probes قراءة فقط من قائمة ثابتة | simulated |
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
- `/app/journey` (`lib/platform/sim-journey.mjs`): عطل → تنبيه → تذكرة → طلب → موافقة شخص آخر → تنفيذ محاكى → تحقق → إغلاق. عطلان فقط: `spooler` و`disk_cleanup`. لا يمرّ بالأشجار ولا بأمر موقّع للجهاز. simulated.

## 4. ما تغيّر في 2026-12-29
- #31 و#32: حذف Coach وpublic/demo وpublic/fix.
- #33: السجل الموحّد للإصلاحات (قراءة فقط).
- #34: `dns.ps1` يرجّع «غير معروف» بلا اتصال؛ `apipa_dhcp.ps1` يجدّد بطاقات 169.254 برك ويرفض خدمة معطّلة.
- #35: `slow` يمسح الملفات الأقدم من 7 أيام بلا junctions/reparse points؛ التحقق يعدّ نفس الملفات، و`before=0` ما يتقالش عليه «تحلّت».
- البصمات القديمة والجديدة في `docs/design/UNFREEZE-LOG.md`.

## 5. حالة الاختبارات
- محلي (Linux، head `a597cf4`): 1434؛ 1430 نجح، 1 فشل (`M5-04`، معروف من قبل)، 3 skipped.
- CI على Windows Server 2025 بعد دمج #35: 1440؛ 1337 نجح، 0 فشل، 103 skipped.
- اختباران متذبذبان، كل واحد فشل مرة: `P1-FS3` (Windows، run بتاريخ 2026-12-29 09:33Z) و`S5-P1` (محلي). السبب غير معروف.
- **غير متحقق:** Windows 10/11، طابعة حقيقية، Office، TPM، WDAC/EDR/domain، tenant حقيقي، Pooler/Supabase (staging gate قبل بيانات أي حريف).

## 6. مجمّد ولا يتبدّل بلا قرار المالك
- `scenario-gym/trees`، وباقي `agent/enterprise` (الرفع شمل `dns.ps1` و`apipa_dhcp.ps1` برك).
- تعديل الإصلاحات القديمة متوقف (2026-12-29).
- `OWNER_CONFIRMED`، `catalog.mjs`، EndpointAgent (sha مثبّت).
- لا دمج بلا موافقة صريحة، لا `main`، لا نشر، لا شراء، لا tenant trial. لا retention ولا privacy final قبل قرار المالك ومحامي.

## 7. مفتوح
| الموضوع | المطلوب |
|---|---|
| تعارضات السجل الموحّد | مسجَّلة، بلا تعديل حاليا |
| `apipa_dhcp` يشتغل كان كل البطاقات الفعلية 169.254 | قرار لاحق |
| مجلد غير مقروء داخل TEMP يخلي نتيجة `slow` «غير معروفة» | سلوك معروف |
| التنفيذ الحقيقي | تأكيد الموظف من حسابو، سباق الإلغاء في `orders.mjs`، تأكيد الإيقاف من الـagent |
| `retention.mjs` غير مستدعى؛ لا checkbox موافقة في signup | مع المحامي |
| روابط ميتة لـ`/coach` و`/fix` و`/demo` في الموقع القديم | تنظيف لاحق |
| على المالك | جهاز Windows 10/11 بـOffice وطابعة، hosting، ntfy topic، مراجعة قانونية (INPDP، 09-08)، code-signing cert، شركة pilot، branch protection |
