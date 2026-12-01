# المحاسبة المتقدمة للملفات — Advanced File Accounting

نظام محاسبة ملفات (وظائف/مشاريع) بسهولة شبيهة بإكسل، لكنه يُشغّل محاسبة احترافية بالكامل خلف الكواليس.
An Excel-simple file (job) accounting system that runs professional double-entry accounting automatically.

**Stack:** Next.js 16 (App Router) · TypeScript · PostgreSQL / Supabase · JSON API · Vercel

---

## المبدأ الجوهري / Core principle

> المستخدم يُدخل **مبلغًا وعملة وخزينة وتاريخًا ووصفًا** فقط. النظام يستنتج القيد المحاسبي الكامل،
> يحوّل العملات بسعر تاريخي، يُحدّث الخزائن، ويُحدّث أرباح الملفات — دون أن يطلب من المستخدم حساب مدين/دائن.

All financial math runs **server-side in PostgreSQL** with exact `NUMERIC` decimals — never floating point,
never computed in the browser, never hardcoded.

---

## الميزات / Features

### الوضع البسيط (الافتراضي) / Simple Mode (default)
- **لوحة المعلومات** — إجمالي المبيعات، التكاليف الفعلية، الأرباح/الخسائر، أرصدة العملاء، أرصدة الخزائن (USD/EGP)، السحب الشخصي.
- **الملفات** — جدول شبيه بإكسل بـ 26+ عمودًا، تعديل داخل الخلية، لصق صفوف من إكسل، أعمدة قابلة للإظهار/الإعادة ترتيب/الحفظ، تثبيت عمود رقم الملف، إجماليات تلقائية.
- **الحركات (الإيرادات والمصروفات)** — إدخال سريع متعدد الصفوف، معاينة حية، تأكيد قبل الترحيل.
- **الخانات (بنك / شركة / الأردن / فيزا)** — كل خانة بحسابها المستقل في شجرة الحسابات، فلكل واحدة رصيدها وحركة الداخل والخارج على حدة، وكلها تظهر في لوحة التحكم كخانة مستقلة. خانة الفيزا التزام: سدادها نقل بين خانتين ولا يمسّ الربح.
- **مواعيد الدفع** — لكل ملف تاريخ استحقاق، وتنبيه في لوحة التحكم قبل التاريخ بيومين (ومتأخر/النهارده).
- **الخزائن** — أرصدة USD/EGP تُحدّث تلقائيًا، تحويل عملة مربوط (ليس إيرادًا ولا مصروفًا)، رأس مال/إيداع، دفتر حركة.
- **السحوبات الشخصية** — لكل شخص، مع المرتجعات، ولا تؤثر على ربحية الملفات.
- **التقارير** — حسب الفترة/العملة/العميل/الحالة، تصدير CSV / JSON / Excel / PDF.

### الحسابات / Accounts
- الحساب الأول (اللي أنشأته بنفسك عند `/login`) هو الحساب الأساسي: لا يمكن إيقافه ولا تخفيض صلاحيته.
- أي حد بيدخل من رابط `/join` يعمل حسابه بنفسه: اسمه هو اسم الدخول، ورقم سري من 4 أرقام يختاره هو، بصلاحية عرض/إدخال أساسية — ويقدر يدخل ويشتغل على طول.
- سجل «مين عدّل إيه وامتى» في الإعدادات — للمدير فقط، لا يراه باقي المستخدمين.

### الوضع المتقدم / Advanced Mode
دفتر اليومية، دفتر الأستاذ، شجرة الحسابات، ميزان المراجعة، الميزانية العمومية، الفترات المحاسبية، الإعدادات وسجل التدقيق.

### محرك المحاسبة / Accounting engine
- عملة أساس USD، وEGP كعملة عرض. كل حركة تحتفظ بسعر صرفها التاريخي ولا يُعاد حسابها أبدًا.
- قيد مزدوج متوازن لكل عملية (`post_journal`)، مع منع الترحيل في فترة مقفلة.
- التكاليف غير المدفوعة تُسجّل كالتزامات، ويُسوّى السداد بأولوية FIFO.
- الترحيلات المُرحّلة غير قابلة للتعديل الصامت: الإلغاء يكتب قيدًا عكسيًا مرتبطًا (`void_transaction` / `correct_transaction`).
- سجل تدقيق لكل عملية (`audit_log`).

### المعادلات (على الخادم) / Server-authoritative formulas
| المعادلة | الصيغة |
|---|---|
| الربح المتوقع | سعر البيع − التكلفة التقديرية |
| الربح الفعلي | الإيراد المعترف به − التكلفة الفعلية |
| فرق التكلفة | التقديرية − الفعلية |
| عجز التكلفة | max(الفعلية − التقديرية, 0) — **ليس خسارة** |
| وفر التكلفة | max(التقديرية − الفعلية, 0) |
| الخسارة الفعلية | max(الفعلية − الإيراد, 0) |
| رصيد العميل | max(الصافي المفوتر − المدفوعات, 0) |
| الزيادة/الدفع الزائد | max(المدفوعات − المفوتر, 0) |
| تكاليف غير مسددة | الالتزام المستحق − مدفوعات الموردين |
| صافي التدفق النقدي للملف | المقبوضات − المدفوعات |

---

## التشغيل / Getting started

```bash
npm install
npm run dev          # http://localhost:3000
```

أول تشغيل يطلب إنشاء مستخدم (PIN). بعد ذلك كل جلسة محمية بكوكي `httpOnly`.

### قاعدة البيانات / Database

Two interchangeable drivers, chosen automatically:

| Driver | When | Notes |
|---|---|---|
| `local` | no Supabase credentials visible | embedded PostgreSQL (PGlite, `.data/pg`) — offline / live preview |
| `supabase` | `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (or `NEXT_PUBLIC_` / `SUPABASE_SERVICE_KEY` variants) | real Postgres via PostgREST RPC |

Either way the app **applies `supabase/migrations/*.sql` itself**, tracked in `_afa_migrations`.
`npm run build` runs `scripts/migrate.mjs` first, so a deployment starts against an up-to-date
schema and every migration step appears in the build log. The whole pending batch is sent in one
`apply_migrations(files)` request, so a fresh database needs a single round trip.

### Parameter binding
SQL reaching Postgres by RPC is **bound, never concatenated**. `exec_sql(query, params)` accepts a
JSON object of values and substitutes `:name` placeholders:

| JSON value | Becomes |
|---|---|
| string | `'…'` with quotes escaped (`quote_literal`) |
| number / boolean | inlined as-is |
| `null` | `NULL` |
| object / array | `($1 -> 'key')::jsonb` |

Strings never round-trip through `jsonb`, so hashes, tokens and searches keep their exact bytes.
A placeholder left unbound raises `UNBOUND_PARAM` rather than silently binding `NULL`.

`/health` reports the active driver and which credential variable names the process can see
(never the values) — the fastest way to confirm a deployment is on Supabase.

### الأمان / Security
- كل الدوال تُنفَّذ بصلاحية `service_role` فقط. `PUBLIC` و`anon` و`authenticated` مسحوبة صلاحياتها،
  فلا يمكن لمفتاح المتصفح العام استدعاء أي دالة مالية يتجاوز `api()`.
- `api()` يتحقق من الجلسة أولًا؛ أي نداء بلا جلسة يُرفض بـ `AUTH_REQUIRED`.
- كل الدوال `SECURITY DEFINER` مثبَّتة على `search_path = public, pg_temp`.
- إدارة المستخدمين لمدير النظام فقط. الحساب الرئيسي (أقدم حساب نشط) محمي من التعطيل
  ومن تخفيض الصلاحية، ولا يمكن تخفيض آخر مدير نشط — فلا يقفل النظام نفسه.
- الرقم السري لا يغادر المتصفح كنص: يُرسل إلى الخادم لتجزئته بالفلفل، ثم تُحفظ البصمة.
- حذف ملف متاح فقط للملفات التي ليس لها حركات مالية؛ وإلا فالأرشفة هي الخيار.
  عند الحذف تُلغى فاتورة الملف بقيود عكسية، ويبقى القيدان في دفتر اليومية
  (بلا ارتباط بالملف) مع رقم الملف في الوصف، فلا تضيع ذمة رقابية.
- البوّابات (`exec_script`, `exec_sql`, `exec_one`) للخادم فقط.
- الربط بالاسم (`:name`) وليس بدمج النصوص: النصوص تُدرج كقيم escaped، والكائنات تمرّ كـ `jsonb`.
  أي `placeholders` غير مربوطة تُرفض بـ `UNBOUND_PARAM` بدل أن تصبح `NULL` صامتًا.

```bash
SUPABASE_URL=https://<ref>.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=<service-role-key> \
AFA_PIN_PEPPER=<long-random-secret> \
npm run build && npm start
```

Manual push (optional): `bash scripts/push-migrations.sh`.

### متغيرات البيئة / Environment variables
| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | server-only key (never exposed to the browser) |
| `AFA_PIN_PEPPER` | server-side pepper for PIN digests — **set in production** |
| `AFA_DATA_DIR` | optional path for the embedded database |

---

## المعمارية / Architecture

```
src/
  app/
    (app)/                ← protected route group (sidebar + guard)
      page.tsx            dashboard
      files/              spreadsheet + file workspace
      transactions/  treasury/  withdrawals/  reports/
      journal/  ledger/  accounts/  trial-balance/  balance-sheet/  periods/  settings/
    api/auth/route.ts     setup · login · logout
    api/rpc/route.ts      the single JSON API entry point
    api/export/route.ts   csv · json · xlsx · pdf
    login/                first-run + PIN login
  components/             ui.tsx, app-shell.tsx, transaction-form.tsx, files-grid/*
  lib/
    server/               sql-runner.ts (driver) · auth.ts
    client/               api.ts · hooks.ts
    shared/               columns.ts · format.ts · types.ts · labels.ts
supabase/migrations/      0001 … 0012 (schema → engine → views → APIs → reports → auth → gateway → delete → users)
src/db/tests/run.ts       68 engine assertions (npx tsx src/db/tests/run.ts)
src/db/tests/gateway.mts  36 binding, delete + user assertions (npx tsx src/db/tests/gateway.mts)
                           both: npm run verify
```

### JSON API
`POST /api/rpc` with `{ "fn": "<name>", "payload": {...} }` → `{ data }` or `{ error: { code, message } }`.
Every operation goes through one SQL dispatcher (`public.api(token, fn, payload)`) which validates the
session first, so no business logic can bypass authentication or the accounting engine.

---

## الاختبارات / Tests

```bash
npx tsx src/db/tests/run.ts     # 68 assertions — engine, balances, reports, void/reversal
npx tsc --noEmit                # types
npm run build                   # production build
```
