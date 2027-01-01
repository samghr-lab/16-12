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
- `POST /api/ops/psa/{time,entries,void}` (staff)، `psa/statement` (lead)
- `POST /api/ops/psa/contract` `{tenantId, includedMinutes}`: مالك المنصة أو مفوَّض منه، مع step-up
- `POST /api/ops/psa/delegate` `{personId, grant}`: مالك المنصة برك، مع step-up

### صلاحية ساعات العقد

lead متاع شركة حريفة ما ينجمش يبدّل ساعاتو. المفوَّض لازم يكون موظف نشط (technician ولا lead) في شركة المالك، ويتثبّت وقت الاستعمال. كل منح وسحب وتغيير ورفض يدخل في الـaudit (القيمة القديمة والجديدة).

### عدم تكرار التذاكر

رقم التذكرة يتحجز تحت مفتاح ثابت قبل الكتابة (`desk/x/`)، فإعادة المحاولة بعد crash تلقى نفس التذكرة. إشارات `hw:` و`event:` تتسجّل مع التغيير نفسو (`outbox`) قبل أي محاولة.

### أنواع الوقت

`onsite`، `phone`، `ticket_work`، `admin`. هي وصف للخدمة المسجّلة برك، ولا وحدة تفتح اتصال بجهاز.
- `POST /api/ops/tick` ولّى يعمل sweep للـoffline وللإشارات المعلّقة
- `GET /api/ops/scheduler` (staff): حالة الـsweep التلقائي متاع الشركة

### الـScheduler (R-1)

- يخدم وحدو كي `VD_OPS=1`، كل 60 ثانية. `VD_SCHEDULER_MS` يبدّل المدة، و`VD_SCHEDULER=off` يوقّفو.
- لكل شركة lease وstate داخل نطاقها، وback-off عند الفشل، وtimeout، وaudit قبل وبعد كل run فيه خدمة. الـrun الفارغ يسجّل heartbeat برك.
- الفشل يبان في `lastOk` و`consecutiveFailures` و`stalled` وفي الـaudit. ما فما حتى تنبيه خارجي.
- حدود: الشركات تتعالج وحدة وحدة؛ تعدّد السيرفرات ما تجرّبش إلا بمثيلين على memory store.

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
| R-1 ✅ (simulated) | Monitoring | scheduler | P33-1..9 |
| R-9 | Monitoring | لا تنبيه خارجي كي الـscheduler يفشل ولا يوقف | يوصل للـhealth sinks باختبار |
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
| الكود القديم فيه remote assistance (simulated) و`teamviewerClientId`، وهذا يتعارض مع "VeloHood ما يدعمش remote access". نحّيوه؟ | نعم، في PR وحدو بعد ما تأكد |
| workstation مطفي: تذكرة ولا لا؟ | لا (الافتراضي الحالي) |

## حدود معروفة

- crash بين تحديث حالة التنبيه وكتابة ملاحظة recovery يضيّع الملاحظة (ما يضيّعش التذكرة).
- ضمان عدم التكرار يغطي تذاكر المراقبة برك، موش تذاكر `sec-monitor`.

- `offline` معناها "بلا telemetry"، حتى لو الجهاز يبعث حاجة أخرى.
- الأشهر والتواريخ بـUTC (تونس UTC+1).
