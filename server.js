require("dotenv").config();

const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const { Telegraf, Markup } = require("telegraf");

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const BOT_USERNAME = process.env.BOT_USERNAME || "SmartikApp";
const ADMIN_IDS = new Set((process.env.ADMIN_IDS || "").split(",").map(x => x.trim()).filter(Boolean));
const DEV_AUTH = process.env.DEV_AUTH === "true" && process.env.NODE_ENV !== "production";
const APP_URL = process.env.APP_URL || "";
const DB_PATH = process.env.DATABASE_PATH || "./data/smartik.sqlite";

if (!BOT_TOKEN) console.warn("BOT_TOKEN is empty: HTTP preview works, Telegram bot is disabled.");
fs.mkdirSync(path.dirname(path.resolve(DB_PATH)), { recursive: true });

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT, first_name TEXT, language TEXT DEFAULT 'ru',
  balance INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, price INTEGER NOT NULL CHECK(price >= 0),
  stock INTEGER NOT NULL DEFAULT 0 CHECK(stock >= 0), category TEXT NOT NULL DEFAULT 'Электроника',
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
  items_json TEXT NOT NULL, total INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL CHECK(amount > 0), status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL CHECK(amount > 0), card_last4 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS wallet_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, kind TEXT NOT NULL,
  amount INTEGER NOT NULL, note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

if (!db.prepare("SELECT COUNT(*) n FROM products").get().n) {
  const add = db.prepare("INSERT INTO products(title,price,stock,category) VALUES(?,?,?,?)");
  [
    ["Смартфон SMARTIK S1", 2499000, 8, "Смартфоны"],
    ["Беспроводные наушники", 399000, 15, "Аксессуары"],
    ["Умные часы", 599000, 10, "Гаджеты"],
    ["Портативная колонка", 449000, 12, "Аудио"]
  ].forEach(p => add.run(...p));
}

function verifyTelegramInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const calculated = crypto.createHmac("sha256", secret).update(dataCheckString).digest("hex");
  const a = Buffer.from(calculated, "hex"), b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Math.abs(Date.now() / 1000 - authDate) > 86400) return null;
  try { return JSON.parse(params.get("user") || "null"); } catch { return null; }
}
function auth(req, res, next) {
  let tgUser = verifyTelegramInitData(req.get("x-telegram-init-data") || "");
  if (!tgUser && DEV_AUTH) tgUser = { id: 100000001, first_name: "SMARTIK Test", username: "smartik_test" };
  if (!tgUser) return res.status(401).json({ error: "Откройте магазин через Telegram." });
  const id = String(tgUser.id);
  db.prepare(`INSERT INTO users(id,username,first_name) VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name`)
    .run(id, tgUser.username || null, tgUser.first_name || "Покупатель");
  req.user = db.prepare("SELECT * FROM users WHERE id=?").get(id);
  next();
}
const isAdmin = id => ADMIN_IDS.has(String(id));
const fmt = n => `${Number(n).toLocaleString("ru-RU")} сум`;
let bot = null;
function notifyAdmins(message, extra) {
  if (!bot) return;
  for (const id of ADMIN_IDS) bot.telegram.sendMessage(id, message, extra).catch(err => console.error("Admin notification failed:", err.message));
}
function notifyUser(userId, message) {
  if (bot) bot.telegram.sendMessage(userId, message).catch(err => console.error("Customer notification failed:", err.message));
}
function orderText(order) {
  const user = db.prepare("SELECT first_name,username,id FROM users WHERE id=?").get(order.user_id);
  const items = JSON.parse(order.items_json);
  return `🛒 Заказ #${order.id}\nПокупатель: ${user?.first_name || "Покупатель"}${user?.username ? " @" + user.username : ""} (${order.user_id})\n\n${items.map(x => `• ${x.title} × ${x.qty} — ${fmt(x.price * x.qty)}`).join("\n")}\n\nСумма: ${fmt(order.total)}\nСтатус: ${order.status === "new" ? "ожидает подтверждения" : order.status === "confirmed" ? "подтверждён" : "отклонён"}`;
}
function orderButtons(id) {
  return Markup.inlineKeyboard([
    [Markup.button.callback("✅ Подтвердить", `order:approve:${id}`), Markup.button.callback("❌ Отклонить", `order:reject:${id}`)]
  ]);
}

const app = express();
app.use(express.json({ limit: "100kb" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/api/health", (_req, res) => res.json({ ok: true, app: "SMARTIK" }));
app.get("/api/products", (_req, res) => res.json(db.prepare("SELECT id,title,price,stock,category FROM products WHERE active=1 ORDER BY id DESC").all()));
app.get("/api/profile", auth, (req, res) => {
  const u = db.prepare("SELECT id,first_name,username,balance,reserved,language FROM users WHERE id=?").get(req.user.id);
  res.json({ ...u, available: u.balance - u.reserved });
});
app.post("/api/language", auth, (req, res) => {
  const lang = ["ru", "uz", "uzc"].includes(req.body.language) ? req.body.language : "ru";
  db.prepare("UPDATE users SET language=? WHERE id=?").run(lang, req.user.id);
  res.json({ ok: true });
});
app.post("/api/orders", auth, (req, res) => {
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  if (!items.length || items.length > 30) return res.status(400).json({ error: "Корзина пуста или слишком большая." });
  const createOrder = db.transaction(() => {
    let total = 0; const clean = [];
    for (const item of items) {
      const id = Number(item.id), qty = Math.floor(Number(item.qty));
      if (!Number.isSafeInteger(id) || !Number.isSafeInteger(qty) || qty < 1 || qty > 20) throw new Error("Некорректное количество.");
      const p = db.prepare("SELECT * FROM products WHERE id=? AND active=1").get(id);
      if (!p || p.stock < qty) throw new Error(`Недостаточно товара: ${p ? p.title : "товар"}`);
      total += p.price * qty; clean.push({ id: p.id, title: p.title, price: p.price, qty });
    }
    const ins = db.prepare("INSERT INTO orders(user_id,items_json,total) VALUES(?,?,?)").run(req.user.id, JSON.stringify(clean), total);
    const dec = db.prepare("UPDATE products SET stock=stock-? WHERE id=? AND stock>=?");
    for (const x of clean) if (dec.run(x.qty, x.id, x.qty).changes !== 1) throw new Error("Остаток изменился. Повторите заказ.");
    return { id: ins.lastInsertRowid, total };
  });
  try {
    const result = createOrder();
    const order = db.prepare("SELECT * FROM orders WHERE id=?").get(result.id);
    notifyAdmins(`🛒 Новый заказ!\n\n${orderText(order)}`, orderButtons(result.id));
    res.json({ ok: true, ...result });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post("/api/wallet/topups", auth, (req, res) => {
  const amount = Math.floor(Number(req.body.amount));
  if (!Number.isSafeInteger(amount) || amount < 1000 || amount > 1000000000) return res.status(400).json({ error: "Укажите сумму от 1 000 до 1 000 000 000 сум." });
  const r = db.prepare("INSERT INTO topups(user_id,amount) VALUES(?,?)").run(req.user.id, amount);
  notifyAdmins(`💳 Заявка на пополнение #${r.lastInsertRowid}\nПокупатель: ${req.user.first_name} (${req.user.id})\nСумма: ${fmt(amount)}\nРеквизиты нужно выдать вручную.`);
  res.json({ ok: true, id: r.lastInsertRowid, message: "Заявка отправлена. Реквизиты сообщит администратор." });
});
app.post("/api/wallet/withdrawals", auth, (req, res) => {
  const amount = Math.floor(Number(req.body.amount)), card = String(req.body.cardLast4 || "").replace(/\D/g, "");
  if (!Number.isSafeInteger(amount) || amount < 1000 || card.length !== 4) return res.status(400).json({ error: "Укажите сумму и последние 4 цифры карты." });
  const reserve = db.transaction(() => {
    const u = db.prepare("SELECT balance,reserved FROM users WHERE id=?").get(req.user.id);
    if (u.balance - u.reserved < amount) throw new Error("Недостаточно доступных средств.");
    db.prepare("UPDATE users SET reserved=reserved+? WHERE id=?").run(amount, req.user.id);
    const r = db.prepare("INSERT INTO withdrawals(user_id,amount,card_last4) VALUES(?,?,?)").run(req.user.id, amount, card);
    db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(req.user.id, "withdrawal_reserved", amount, `Заявка #${r.lastInsertRowid}`);
    return r.lastInsertRowid;
  });
  try {
    const id = reserve();
    notifyAdmins(`🏦 Заявка на вывод #${id}\nПользователь: ${req.user.first_name} (${req.user.id})\nСумма: ${fmt(amount)}\nКарта: **** ${card}\nПроверьте и выполните перевод вручную.`);
    res.json({ ok: true, id, message: "Заявка отправлена на проверку администратору." });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

if (BOT_TOKEN) {
  bot = new Telegraf(BOT_TOKEN);
  bot.start(ctx => {
    const keyboard = APP_URL ? Markup.inlineKeyboard([[Markup.button.webApp("Открыть SMARTIK", APP_URL)]]) : undefined;
    ctx.reply("Добро пожаловать в SMARTIK — магазин электроники.", keyboard);
  });
  bot.command("admin", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    ctx.reply("Команды администратора:\n/orders — новые заказы\n/order ID — детали заказа\n/products — товары\n/addproduct NAME | PRICE | STOCK | CATEGORY\n/topups — пополнения\n/withdrawals — выводы");
  });
  bot.command("orders", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const rows = db.prepare("SELECT * FROM orders WHERE status='new' ORDER BY id DESC LIMIT 20").all();
    if (!rows.length) return ctx.reply("Новых заказов нет.");
    for (const o of rows) ctx.reply(orderText(o), orderButtons(o.id));
  });
  bot.command("order", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const id = Number(ctx.message.text.split(/\s+/)[1]);
    const o = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
    if (!o) return ctx.reply("Заказ не найден.");
    ctx.reply(orderText(o), o.status === "new" ? orderButtons(o.id) : undefined);
  });
  bot.action(/^order:(approve|reject):(\d+)$/, async ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Нет доступа.", { show_alert: true });
    const action = ctx.match[1], id = Number(ctx.match[2]);
    try {
      const tx = db.transaction(() => {
        const o = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
        if (!o || o.status !== "new") throw new Error("Заказ уже обработан или не найден.");
        if (action === "approve") {
          db.prepare("UPDATE orders SET status='confirmed' WHERE id=? AND status='new'").run(id);
        } else {
          const items = JSON.parse(o.items_json);
          for (const item of items) db.prepare("UPDATE products SET stock=stock+? WHERE id=?").run(item.qty, item.id);
          db.prepare("UPDATE orders SET status='rejected' WHERE id=? AND status='new'").run(id);
        }
        return o;
      });
      const o = tx();
      const status = action === "approve" ? "подтверждён" : "отклонён";
      await ctx.editMessageText(`${orderText({ ...o, status: action === "approve" ? "confirmed" : "rejected" })}\n\n${action === "approve" ? "✅ Администратор подтвердил заказ." : "❌ Заказ отклонён, остатки товаров возвращены."}`);
      await ctx.answerCbQuery(action === "approve" ? "Заказ подтверждён" : "Заказ отклонён");
      notifyUser(o.user_id, action === "approve" ? `✅ Ваш заказ #${id} подтверждён администратором SMARTIK. Мы свяжемся с вами для уточнения доставки.` : `❌ Ваш заказ #${id} отклонён. Если нужна помощь, напишите администратору SMARTIK.`);
    } catch (e) {
      await ctx.answerCbQuery(e.message, { show_alert: true });
    }
  });
  bot.command("products", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const rows = db.prepare("SELECT id,title,price,stock FROM products ORDER BY id DESC LIMIT 30").all();
    ctx.reply(rows.map(p => `#${p.id} ${p.title} — ${fmt(p.price)}, остаток ${p.stock}`).join("\n") || "Товаров пока нет.");
  });
  bot.command("addproduct", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const parts = ctx.message.text.replace(/^\/addproduct\s*/i, "").split("|").map(s => s.trim());
    if (parts.length !== 4) return ctx.reply("Формат: /addproduct Название | Цена | Остаток | Категория");
    const [name, priceRaw, stockRaw, category] = parts, price = Number(priceRaw), stock = Number(stockRaw);
    if (!name || !Number.isSafeInteger(price) || price < 0 || !Number.isSafeInteger(stock) || stock < 0) return ctx.reply("Проверьте название, цену и остаток.");
    const r = db.prepare("INSERT INTO products(title,price,stock,category) VALUES(?,?,?,?)").run(name, price, stock, category || "Электроника");
    ctx.reply(`Товар добавлен: #${r.lastInsertRowid} ${name}`);
  });
  bot.command("topups", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const rows = db.prepare("SELECT * FROM topups WHERE status='pending' ORDER BY id").all();
    ctx.reply(rows.map(x => `#${x.id} • ${x.user_id} • ${fmt(x.amount)}`).join("\n") || "Нет ожидающих заявок.");
  });
  bot.command("withdrawals", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const rows = db.prepare("SELECT * FROM withdrawals WHERE status='pending' ORDER BY id").all();
    ctx.reply(rows.map(x => `#${x.id} • ${x.user_id} • ${fmt(x.amount)} • ****${x.card_last4}`).join("\n") || "Нет ожидающих заявок.");
  });
  bot.command("approve_topup", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const id = Number(ctx.message.text.split(/\s+/)[1]);
    const tx = db.transaction(() => {
      const x = db.prepare("SELECT * FROM topups WHERE id=? AND status='pending'").get(id);
      if (!x) throw new Error("Заявка не найдена или уже обработана.");
      db.prepare("UPDATE topups SET status='approved' WHERE id=?").run(id);
      db.prepare("UPDATE users SET balance=balance+? WHERE id=?").run(x.amount, x.user_id);
      db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(x.user_id, "topup", x.amount, `Заявка #${id}`);
    });
    try { tx(); ctx.reply(`Пополнение #${id} подтверждено.`); } catch(e) { ctx.reply(e.message); }
  });
  bot.command("reject_topup", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const id = Number(ctx.message.text.split(/\s+/)[1]);
    const r = db.prepare("UPDATE topups SET status='rejected' WHERE id=? AND status='pending'").run(id);
    ctx.reply(r.changes ? `Заявка #${id} отклонена.` : "Заявка не найдена или уже обработана.");
  });
  bot.command("approve_withdrawal", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const id = Number(ctx.message.text.split(/\s+/)[1]);
    const tx = db.transaction(() => {
      const x = db.prepare("SELECT * FROM withdrawals WHERE id=? AND status='pending'").get(id);
      if (!x) throw new Error("Заявка не найдена или уже обработана.");
      const u = db.prepare("SELECT balance,reserved FROM users WHERE id=?").get(x.user_id);
      if (!u || u.balance < x.amount || u.reserved < x.amount) throw new Error("Ошибка резервирования баланса.");
      db.prepare("UPDATE users SET balance=balance-?,reserved=reserved-? WHERE id=?").run(x.amount, x.amount, x.user_id);
      db.prepare("UPDATE withdrawals SET status='paid' WHERE id=?").run(id);
      db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(x.user_id, "withdrawal_paid", -x.amount, `Заявка #${id}; перевод выполнен администратором`);
    });
    try { tx(); ctx.reply(`Вывод #${id} отмечен как выплаченный. Убедитесь, что перевод уже выполнен.`); } catch(e) { ctx.reply(e.message); }
  });
  bot.command("reject_withdrawal", ctx => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("Нет доступа.");
    const id = Number(ctx.message.text.split(/\s+/)[1]);
    const tx = db.transaction(() => {
      const x = db.prepare("SELECT * FROM withdrawals WHERE id=? AND status='pending'").get(id);
      if (!x) throw new Error("Заявка не найдена или уже обработана.");
      db.prepare("UPDATE users SET reserved=reserved-? WHERE id=?").run(x.amount, x.user_id);
      db.prepare("UPDATE withdrawals SET status='rejected' WHERE id=?").run(id);
      db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(x.user_id, "withdrawal_released", x.amount, `Заявка #${id} отклонена`);
    });
    try { tx(); ctx.reply(`Вывод #${id} отклонён, резерв возвращён.`); } catch(e) { ctx.reply(e.message); }
  });
  bot.catch(err => console.error("Bot error:", err));
  bot.launch().then(() => console.log("Telegram bot started")).catch(err => console.error("Telegram bot failed:", err.message));
  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
}
app.listen(PORT, () => console.log(`SMARTIK server listening on ${PORT}`));
