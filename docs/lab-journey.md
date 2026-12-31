# الرحلة كاملة في أمر واحد

```powershell
node tools/journey.mjs                  # كل الحلقات، الإصلاحات بالمحاكاة
node tools/journey.mjs --keep           # تبقى المنصة شغالة وتطبع حسابات الدخول للتجربة في المتصفح
node tools/journey.mjs --real=audio     # إصلاح الصوت حقيقي على هذا الجهاز (جهاز تجريبي، PowerShell كـ Administrator)
```

يشغّل خادمًا حقيقيًا على `127.0.0.1` ببيانات مؤقتة ويقوده عبر HTTP فقط، ويطبع لكل حلقة PASS أو FAIL أو CLOSED.

- agent الجهاز يمثّله Node (نفس البروتوكول والتوقيعات)، وليس agent Windows.
- زر «وافق وشغّل على جهاز المختبر» لا يظهر إلا مع `VD_LAB_REPAIR=1`. المنصة ترفض هذا الوضع في production أو على HOST غير loopback. يبدأه lead فقط، ليس صاحب الطلب، ويُرسل للـ runner معرّف إصلاح من قائمة ثابتة لا أمرًا.
- `spooler` لا يُشغَّل من مسار المختبر: الشجرة تشترط أربعة فحوص ولا يوجد مصدر يقرأها من جهاز حقيقي. في `/app/journey` المحاكي هو من يجيب عنها.
- بطاقات audio وdhcp وtime_sync وdisk_cleanup وteams_cache يختارها المسؤول يدويًا في السكربت؛ فحوص الجهاز لا تثبت كل أوراقها.
- DNS التلقائي من التذكرة مغلق عمدًا (`ownerConfirmed: false` في `fix-registry.mjs`). ولا يوجد HTTP route لـ `setAutoFixes`.
