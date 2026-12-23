# SMARTIK — electronics shop starter

Telegram Mini App + Telegram bot starter for the SMARTIK electronics store.

## Included
- Russian, Uzbek Latin and Uzbek Cyrillic interface language selection.
- Product catalogue, cart and order submission.
- Telegram Mini App `initData` verification on the server.
- SQLite database with product, order and wallet-request tables.
- Manual top-up workflow: customer asks to top up; administrator provides payment details manually.
- Withdrawal requests reserve the requested amount. Admin approval records completion after the administrator has made the real-world card transfer; rejection releases the reserved amount.
- Admin notifications are in Russian.

## Requirements
- Node.js 20+
- A Telegram bot token from BotFather
- Public HTTPS deployment URL for Telegram Mini App use

## Local setup
1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env`.
4. Set `BOT_TOKEN`, `ADMIN_IDS` and (when deployed) `APP_URL`.
5. Run `npm start`.
6. Open `http://localhost:3000` for a local preview. For preview without Telegram, set `DEV_AUTH=true` only on your local machine.

## Telegram setup
Set the bot's menu button / Web App URL to your deployed HTTPS `APP_URL`. The bot sends a button to open the shop when a user sends `/start`.

## Admin commands
- `/admin` — show admin commands.
- `/products` — list products.
- `/addproduct NAME | PRICE | STOCK | CATEGORY` — add a product. Example: `/addproduct iPhone 16 | 12000000 | 5 | Смартфоны`
- `/topups` — list pending top-up requests.
- `/withdrawals` — list pending withdrawal requests.
- `/approve_topup ID` — approve a top-up after checking payment manually.
- `/reject_topup ID` — reject a top-up.
- `/approve_withdrawal ID` — mark a withdrawal as paid after the administrator has actually transferred the money to the customer's card.
- `/reject_withdrawal ID` — reject and release the reserved balance.

## Important operational notes
- Payment requisites are not sent automatically. An administrator must contact the customer and provide requisites manually.
- The app does not itself transfer money to bank cards. An administrator must make the transfer outside the app before approving a withdrawal.
- Do not enable `DEV_AUTH` in production.
- Set a persistent disk for `DATABASE_PATH` on the hosting provider. Ephemeral filesystems can lose SQLite data.
- Keep `.env` private. Never paste your bot token into GitHub or chat.
- Before accepting real payments, add your chosen payment-provider integration, legal/business details, delivery rules and operational support process.
- This is a starter for testing, not a payment-certified production system. Test all flows with a private test bot and test accounts first.
