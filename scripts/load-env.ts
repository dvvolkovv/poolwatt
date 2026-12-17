// Окружение для скриптов — первым импортом каждого скрипта, который ходит в базу.
//
// Скрипты запускаются как `./node_modules/.bin/tsx scripts/<имя>.ts`, без Next.js,
// а Next — единственный, кто сам грузит `.env.local`. Prisma сама подгружает только
// `.env`, а адрес базы и ключи на сервере лежат в `.env.local`. Без этого файла
// restart-bot.ts 17.12 в 05:14 упал на первом же обращении к базе: «Environment
// variable not found: DATABASE_URL».
//
// Порядок — как у Next.js и НЕ как в bot/config.ts: оболочка сильнее файлов,
// `.env.local` сильнее `.env`, ни один файл ничего не переписывает (`override` нет):
// адрес базы из оболочки всегда главнее. Сторож — src/lib/ops/scripts-env.test.ts.
//
// Не для всех: scripts/seed.ts наполняет таблицы и этот файл НЕ подключает — без
// DATABASE_URL в оболочке он падает, а не пишет молча в боевую базу (dex-03 17.12).
//
// ESM исполняет импорты по порядку, поэтому `import "./load-env";` первой строкой
// гарантирует окружение раньше, чем `@/lib/prisma` создаст клиент.

import { config as loadDotenv } from "dotenv";

loadDotenv({ path: ".env.local", quiet: true });
loadDotenv({ path: ".env", quiet: true });
