# Reminders: honest limits (P15)

A reminder is shown only while the app (or the browser tab / installed app) is open. This build has no
background delivery: no push, no email, no service-worker timer, no Notification permission flow. Never
promise otherwise in the UI. Catalogue-ready strings (same text in `messages.ts`):

| key | English | Persian |
| --- | --- | --- |
| limitationOpenOnly | Reminders only appear while the app or browser is open. | یادآورها فقط وقتی برنامه یا مرورگر باز است نمایش داده می‌شوند. |
| limitationNoBackground | If the app is closed, nothing fires at the planned time; missed reminders are shown the next time you open it. | اگر برنامه بسته باشد، یادآور در زمان مقرر اعلان نمی‌شود؛ هنگام باز کردن دوباره، یادآورهای از دست‌رفته نشان داده می‌شوند. |
| limitationNoOtherChannels | Email and push need an account and a server; only in-app reminders work here. | ایمیل و اعلان فشاری بدون حساب و سرور ممکن نیست؛ فقط یادآور داخل برنامه کار می‌کند. |
| limitationDevice | "Shown" marks are kept on this device only. | نشان «دیده شد» فقط روی همین دستگاه ذخیره می‌شود. |

## Behaviour (what is actually implemented)
- The check runs every 30 s, when the tab becomes visible or focused, and after local writes. Throttled or
  frozen background tabs may check late; a sleeping computer checks on wake.
- A repeating reminder shows at most its latest occurrence (catch-up window 14 days), never a burst.
  A one-off reminder that was missed stays pending until shown.
- Paused reminders, reminders on done tasks, and instants before creation / schedule change / resume never fire.
- Task reminders follow the task's current date/time (recomputed on read). `due` uses the deadline day at 00:00,
  `start` the planned day at 00:00, `scheduled` the planned day at the reminder's own time; the offset is
  elapsed minutes. A deleted task or a task without that date means no planned time.
- Only the in-app channel is accepted when saving; email / web push are refused as invalid.
- Habit reminders (time, "only if not done") use the same in-app check for today only.
- Recurrence uses the shared day-rule helper; a rule whose start is more than ~11 years back (4000 days) is not planned.
