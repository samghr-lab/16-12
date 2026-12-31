# المرحلة 2: محرك الإصلاح (`agent/repair`)

أداة **يدوية** للتقني على **جهاز تجريبي**. ليست جزءًا من أي agent، غير موقعة، ولا تشغّلها المنصة. لا تغيّر `OWNER_CONFIRMED` ولا سياسة التنفيذ، ولا يوجد زر تشغيل في الواجهة.

## الاستعمال (PowerShell على Windows، من مجلد المشروع)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File agent\repair\VeloDesk-Repair.ps1 -Id all                       # خطة فقط، قراءة فقط
powershell -NoProfile -ExecutionPolicy Bypass -File agent\repair\VeloDesk-Repair.ps1 -Id spooler -Execute           # يطبّق
powershell -NoProfile -ExecutionPolicy Bypass -File agent\repair\VeloDesk-Repair.ps1 -Id teams_cache -Execute -Consent
powershell -NoProfile -ExecutionPolicy Bypass -File agent\repair\VeloDesk-Repair.ps1 -Id teams_cache -Undo -Consent
```

`spooler` و`dhcp` و`time_sync` و`audio` تحتاج Administrator. `teams_cache` يُشغَّل في جلسة الموظف.

## البطاقات الست

| id | الخطر | أوراق الأشجار | التحقق | التراجع |
|---|---|---|---|---|
| spooler | R1 | printer PR-L3 | الموظف يطبع | إيقاف الخدمة |
| dhcp | R1 | network N-4 | عنوان + gateway | لا يوجد (لا يُحرَّر عنوان) |
| time_sync | R1 | network N-CLOCK، signin S-CLOCK، software SW-G3 | قياس الانحراف | لا يوجد (المصدر لا يتغيّر) |
| teams_cache | R2 | av AV-TEAMS-CACHE | مكالمة تجريبية | إرجاع المجلد |
| disk_cleanup | R2 | performance P-4 | المساحة قبل/بعد | لا يوجد (حذف نهائي) |
| audio | R1 | av AV-1.7 | الموظف يسمع | إيقاف الخدمة |

خارج النطاق عمدًا: PR-L4 (خادم طباعة)، N-GWLEASE (عنوان قديم من شبكة أخرى: البطاقة تعالج 169.254 فقط)، وفي P-4 لا تُفرَّغ سلة المحذوفات ولا update cache.

## مراجعة أمنية مختصرة

- الوضع الافتراضي خطة؛ `-Id all` لا يقبل التنفيذ.
- تنظيف القرص: ملفات أقدم من 7 أيام داخل مجلد اسمه `Temp` فقط، ولا يتبع reparse points. **خطر متبقٍّ:** بين الفحص والحذف يمكن لمستخدم محلي وضع junction داخل `windir\Temp` عند التشغيل بصلاحية admin. لذلك لا يصلح للتشغيل التلقائي كـ SYSTEM قبل معالجة هذا.
- Teams cache: إعادة تسمية لا حذف. النسخ `.vdbak-*` تبقى وتشغل مساحة.
- رسالة الخطأ الخام في `detail` قد تحوي مسارًا باسم المستخدم؛ لا تُرسل للمنصة (الأداة لا ترسل شيئًا).
- السكربت غير موقّع.

## مستوى الدليل

- **محاكاة:** `tests/p9-repair.test.mjs` (كل cmdlet مزيّف، عمليات الملفات حقيقية داخل مجلد مؤقت).
- **غير مجرَّب:** أي إصلاح على Windows 10/11 حقيقي. لا يُربط شيء بالتشغيل التلقائي قبل ذلك.

## تجربة Ren على Windows 10/11 (جهاز تجريبي)

1. `-Id all` وأرسل المخرجات.
2. `Stop-Service Spooler` ثم `-Id spooler` ثم `-Execute`، واطبع ورقة.
3. `Stop-Service Audiosrv -Force` ثم `-Id audio -Execute`.
4. قدّم الساعة 5 دقائق ثم `-Id time_sync -Execute`.
5. `teams_cache` مع `-Consent`، ثم مكالمة، ثم `-Undo`.
6. `dhcp` و`disk_cleanup` على VM فقط.
