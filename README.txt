SMARTIK — итоговый тестовый пакет

СОСТАВ
- server.js — Express API, Telegram bot, SQLite, заказы, кошелёк и админские действия.
- public/index.html — Telegram Mini App.
- package.json — зависимости и команда запуска.

ПЕРЕД УСТАНОВКОЙ
1. Сделайте резервную копию текущего репозитория и базы данных, если она существует.
2. Не публикуйте BOT_TOKEN и не отправляйте его в чат/скриншоты.
3. Этот пакет не переносит автоматически данные из другой базы. Он сохраняет совместимость со старыми таблицами users/products/orders/topups/withdrawals/wallet_log и добавляет недостающие поля при запуске.
4. В пакете нет демонстрационных товаров. Добавляйте только реальные позиции через /addproduct.

RENDER — ENVIRONMENT
BOT_TOKEN=<секретный токен Telegram-бота>
BOT_USERNAME=SmartikApp
ADMIN_IDS=<Telegram ID администраторов через запятую>
NODE_ENV=production
DATABASE_PATH=/var/data/smartik.sqlite
APP_URL=https://smartik-electronics.onrender.com
SUPPORT_URL=<ссылка на поддержку, например https://t.me/SmartikApp>
WALLET_ENCRYPTION_KEY=<32 байта в Base64; сгенерировать: openssl rand -base64 32>

ВАЖНО О ХРАНЕНИИ
В Render добавьте Persistent Disk и смонтируйте его в /var/data. DATABASE_PATH должен указывать внутрь этого диска. Без постоянного диска SQLite на бесплатной эфемерной файловой системе может быть потеряна при перезапуске/переразмещении сервиса. Не принимайте реальные платежи и не храните реальные балансы до проверки постоянного хранения и резервного копирования.

ЗАПУСК
- Build command: npm install
- Start command: npm start
- Node: 22.x
- Before deployment generate a unique key with `openssl rand -base64 32` and save it only in Render Environment as WALLET_ENCRYPTION_KEY. Keep a secure offline backup of this key; without it encrypted card numbers cannot be recovered.
- После деплоя проверьте GET /api/health — ожидается JSON {"ok":true,"app":"SMARTIK"}.

КОМАНДЫ АДМИНИСТРАТОРА
/admin — список команд
/products — товары
/addproduct Название | Цена_сум | Остаток | Категория — добавить товар
/orders — новые заказы
/order ID — детали заказа
/topups — очередь пополнений
/assign_topup ID 16ЦИФР_КАРТЫ СУММА_К_ОПЛАТЕ МИНУТЫ — назначить реквизиты
/approve_topup ID и /reject_topup ID — обработать старую pending-заявку
/withdrawals — заявки на вывод
/approve_withdrawal ID — отметить перевод выполненным (только после фактического перевода)
/reject_withdrawal ID — отклонить и освободить резерв

ПРОЦЕСС ПОПОЛНЕНИЯ
Клиент создаёт одну активную заявку. Администратор назначает 16-значную карту, сумму к оплате и срок. Клиент отмечает оплату и загружает JPG/PNG/WEBP/PDF до 5 МБ. Администратор получает чек и вручную подтверждает или отклоняет. Баланс увеличивается только при подтверждении и только один раз.

ПРОЦЕСС ВЫВОДА
Полный номер карты клиента хранится в базе в зашифрованном виде (AES-256-GCM); для этого обязателен WALLET_ENCRYPTION_KEY. Сумма резервируется при создании заявки. При approve_withdrawal сумма списывается из баланса и резерва; перед командой администратор обязан фактически отправить перевод. При reject_withdrawal резерв возвращается.

ЗАМЕЧАНИЯ И ОГРАНИЧЕНИЯ ТЕСТОВОЙ СБОРКИ
- Синтаксис Node.js и встроенного клиентского JavaScript проверен.
- Полный end-to-end тест с реальным Telegram, Render и банковскими переводами не выполнялся.
- Перед реальными деньгами необходимо проверить persistent disk, резервное копирование, права ADMIN_IDS, доставку чеков и все сценарии на тестовых аккаунтах.
- Карточные реквизиты не должны попадать в публичные сообщения или логи. Не добавляйте секретные данные в репозиторий.
