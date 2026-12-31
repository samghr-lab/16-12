# RMM وMonitoring وPSA: الحالة والنواقص

كل ما هنا **simulated**: `/api/ops` ما يتركّبش إلا بـ`VD_OPS=1` (loopback، وممنوع في production). لا deployment. لا شي تجرّب على Windows حقيقي.

## 1. Implemented (كود + اختبارات محلية)

| الوحدة | الميزة | الاختبار (سليم وفاشل) |
|---|---|---|
| Servers | profile لكل جهاز: `server` أو `workstation`، وقائمة `criticalServices` خاصة؛ الخدمة اللي ما يبلّغش عليها الـagent تظهر `unreported` | P30-3, P30-4 |
| Devices | تذكرة `offline` بعد 30 دقيقة بلا telemetry (servers افتراضيًا؛ workstation بطلب)، حتى للجهاز اللي عمرو ما بلّغ | P30-5, P30-6 |
| Monitoring → Tickets | ملاحظة recovery داخلية (القيمة الغايبة ما تتعدّش تعافي)، flapping، نافذة maintenance، تذكرة وحدة حتى مع طلبات متوازية | P30-1, 2, 7, 15, 18 |
| Network | نتائج checks (`gateway`, `internet`, `dns`, `tcp`): تذكرة بعد 3 إخفاقات، recovery بعد نجاحين | P30-8, 9, 16 |
| Events | 5 أنواع typed بعتبات ونافذة زمنية؛ النص الحر يتطيّح؛ التكرار ما يتعدّش | P30-10, 14 |
| Discovery | findings متاع ports خطيرة تولّي تذاكر، كان بطلب الـlead | P30-11 |
| Inventory | سجل تغييرات hardware وsoftware؛ تغيير hardware يفتح تذكرة؛ القراءة الناقصة موش حذف | P30-12, 13 |
| إشارات ما تتقاسش مرتين | `hw:` و`event:` وقت maintenance ولا desk طايح تتحفظ (`mon/pending`) وتتفتح في أول `tick` | P30-17 |
| PSA | ساعات العقد الشهرية، time entries على التذكرة (`requestId` ضد التكرار، void بلا حذف)، كشف شهري فيه التذاكر الجاية من Monitoring | P31-1..5 |
| API | صلاحيات المسارات، ومسار كامل على server حقيقي محلي | P31-6, 7 |

### المسارات

- `GET /api/ops/monitor` (staff)
- `POST /api/ops/monitor/{profile,maintenance,maintenance-end,checks,events,discovery-tickets}` (lead)
- `POST /api/ops/psa/{time,entries,void}` (staff)، `psa/{contract,statement}` (lead)
- `POST /api/ops/tick` ولّى يعمل sweep للـoffline وللإشارات المعلّقة

## 2. Simulated

| الميزة | علاش |
|---|---|
| Network checks وSystem events | ما فما حتى collector؛ المصدر يتثبّت `synthetic` في الـAPI |
| Discovery | ملاحظات مولّدة؛ ما فما حتى scan |
| كشف الساعات | أرقام تجريبية، موش فاتورة |

## 3. Untested

- `Get-VdTelemetry` و`Get-VdInventory` على Windows حقيقي (الكود موجود من قبل، ما تبدّلش).
- المفاتيح الجديدة على Postgres (الاختبارات على memory/file store).
- الحمل: أسطول كبير، وآلاف time entries (الكشف يقرا الكل).

## 4. النواقص ومهام التنفيذ

| المهمة | الوحدة | النقص | شرط القبول |
|---|---|---|---|
| R-1 | Monitoring | الـsweep يخدم كان بـ`tick` يدوي؛ ما فما scheduler | تذكرة offline تتفتح بلا تدخّل، باختبار ساعة وهمية |
| R-2 | UI | ما فما شاشة للمراقبة ولا للـPSA | شاشة بـ3 لغات تعرض profiles والشبكة والتغييرات وتسجّل الوقت |
| R-3 | Services | الـagent يقرا 4 خدمات برك | القائمة تجي من profile موقّع ومحدود؛ اختبار Windows أصلي |
| R-4 | Events | الـagent ما يقراش Event Log | أنواع typed فقط، بلا نص؛ route مصادق؛ اختبار Windows أصلي |
| R-5 | Network | ما فما probe حقيقي | أهداف يحددها الـlead من allowlist؛ بلا scan |
| R-6 | Thresholds | العتبات ثابتة لكل الأجهزة | عتبات لكل profile بحدود، مع اختبار رفض |
| R-7 | PSA | لا أسعار ولا export ولا موافقة على الوقت | CSV export وموافقة lead غير صاحب الإدخال |
| R-8 | Scale | قوائم تتقرا كاملة، وأهداف الشبكة بلا سقف | سقف وpagination باختبار |

## 5. قرارات المالك

| القرار | التوصية |
|---|---|
| شكون يحدّد ساعات العقد: lead متاع الشركة (كيما توّا) ولا مالك المنصة؟ | مالك المنصة، قبل أي استعمال حقيقي |
| workstation مطفي: تذكرة ولا لا؟ | لا (الافتراضي الحالي) |

## حدود معروفة

- `offline` معناها "بلا telemetry"، حتى لو الجهاز يبعث حاجة أخرى.
- الأشهر والتواريخ بـUTC (تونس UTC+1).
