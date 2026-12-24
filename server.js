require("dotenv").config();
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const multer = require("multer");
const Database = require("better-sqlite3");
const { Telegraf, Markup } = require("telegraf");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const APP_URL = process.env.APP_URL || "";
const ADMIN_IDS = new Set((process.env.ADMIN_IDS || "").split(",").map(x => x.trim()).filter(Boolean));
const DB_PATH = process.env.DATABASE_PATH || "./data/smartik.sqlite";
const SUPPORT_URL = process.env.SUPPORT_URL || `https://t.me/${process.env.BOT_USERNAME || "SmartikApp"}`;
const WALLET_ENCRYPTION_KEY = process.env.WALLET_ENCRYPTION_KEY || "";
fs.mkdirSync(path.dirname(path.resolve(DB_PATH)), {recursive:true});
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
 id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, price INTEGER NOT NULL CHECK(price>=0),
 stock INTEGER NOT NULL DEFAULT 0 CHECK(stock>=0), category TEXT NOT NULL DEFAULT 'Электроника',
 active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS orders (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
 items_json TEXT NOT NULL, total INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'new',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 customer_name TEXT, phone TEXT, address TEXT, delivery_note TEXT
);
CREATE TABLE IF NOT EXISTS topups (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
 amount INTEGER NOT NULL CHECK(amount>0), status TEXT NOT NULL DEFAULT 'queued',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS withdrawals (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
 amount INTEGER NOT NULL CHECK(amount>0), card_last4 TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS wallet_log (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, kind TEXT NOT NULL,
 amount INTEGER NOT NULL, note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);
const columns = db.prepare("PRAGMA table_info(topups)").all().map(x=>x.name);
for (const [name,sql] of [
 ["card_number","ALTER TABLE topups ADD COLUMN card_number TEXT"],
 ["pay_amount","ALTER TABLE topups ADD COLUMN pay_amount INTEGER"],
 ["expires_at","ALTER TABLE topups ADD COLUMN expires_at TEXT"],
 ["paid_at","ALTER TABLE topups ADD COLUMN paid_at TEXT"],
 ["receipt_blob","ALTER TABLE topups ADD COLUMN receipt_blob BLOB"],
 ["receipt_mime","ALTER TABLE topups ADD COLUMN receipt_mime TEXT"],
 ["receipt_name","ALTER TABLE topups ADD COLUMN receipt_name TEXT"]
]) if (!columns.includes(name)) db.exec(sql);
const withdrawalColumns = db.prepare("PRAGMA table_info(withdrawals)").all().map(x=>x.name);
if (!withdrawalColumns.includes("card_enc")) db.exec("ALTER TABLE withdrawals ADD COLUMN card_enc TEXT");
const orderColumns = db.prepare("PRAGMA table_info(orders)").all().map(x=>x.name);
for (const [name, sql] of [["customer_name","ALTER TABLE orders ADD COLUMN customer_name TEXT"],["phone","ALTER TABLE orders ADD COLUMN phone TEXT"],["address","ALTER TABLE orders ADD COLUMN address TEXT"],["delivery_note","ALTER TABLE orders ADD COLUMN delivery_note TEXT"]]) if (!orderColumns.includes(name)) db.exec(sql);
// Preserve legacy pending rows unchanged so /approve_topup and /reject_topup keep working.

// No fictitious inventory is inserted. Add real products with /addproduct.

const fmt=n=>`${Number(n).toLocaleString("ru-RU")} сум`;
const isAdmin=id=>ADMIN_IDS.has(String(id));
let bot=null;

function verifyInitData(data) {
 if (!BOT_TOKEN || !data) return null;
 const p=new URLSearchParams(data), hash=p.get("hash"); if(!hash) return null; p.delete("hash");
 const check=[...p.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join("\n");
 const secret=crypto.createHmac("sha256","WebAppData").update(BOT_TOKEN).digest();
 const calc=crypto.createHmac("sha256",secret).update(check).digest("hex");
 const a=Buffer.from(calc,"hex"),b=Buffer.from(hash,"hex");
 if(a.length!==b.length || !crypto.timingSafeEqual(a,b)) return null;
 const stamp=Number(p.get("auth_date")||0); if(!stamp || Date.now()/1000-stamp>86400) return null;
 try{return JSON.parse(p.get("user")||"null")}catch{return null}
}
function auth(req,res,next) {
 const tg=verifyInitData(req.get("x-telegram-init-data")||"");
 if(!tg) return res.status(401).json({error:"Откройте SMARTIK через Telegram."});
 const id=String(tg.id);
 db.prepare(`INSERT INTO users(id,username,first_name) VALUES(?,?,?)
 ON CONFLICT(id) DO UPDATE SET username=excluded.username,first_name=excluded.first_name`)
 .run(id,tg.username||null,tg.first_name||"Покупатель");
 req.user=db.prepare("SELECT * FROM users WHERE id=?").get(id); next();
}
const admin=(req,res,next)=>isAdmin(req.user.id)?next():res.status(403).json({error:"Нет доступа."});
require("./admin")(app, db, auth, admin);
function encryptCard(card) {
 if (!/^[A-Za-z0-9+/]{43}=$/.test(WALLET_ENCRYPTION_KEY)) throw Error("Администратор не настроил WALLET_ENCRYPTION_KEY (32 байта в Base64). Вывод временно недоступен.");
 const key=Buffer.from(WALLET_ENCRYPTION_KEY,"base64"); if(key.length!==32) throw Error("Неверный WALLET_ENCRYPTION_KEY.");
 const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv("aes-256-gcm",key,iv);
 const data=Buffer.concat([cipher.update(card,"utf8"),cipher.final()]);
 return [iv.toString("base64"),cipher.getAuthTag().toString("base64"),data.toString("base64")].join(".");
}
function decryptCard(value) {
 if(!value) return "не указан"; const [iv,tag,data]=value.split("."); const key=Buffer.from(WALLET_ENCRYPTION_KEY,"base64");
 const decipher=crypto.createDecipheriv("aes-256-gcm",key,Buffer.from(iv,"base64"));decipher.setAuthTag(Buffer.from(tag,"base64"));
 return Buffer.concat([decipher.update(Buffer.from(data,"base64")),decipher.final()]).toString("utf8");
}
function tellUser(id,msg,extra){if(bot) bot.telegram.sendMessage(id,msg,extra).catch(e=>console.error("send user:",e.message))}
function tellAdmins(msg,extra){if(bot) for(const id of ADMIN_IDS) bot.telegram.sendMessage(id,msg,extra).catch(e=>console.error("send admin:",e.message))}
function adminTopupButtons(id){return Markup.inlineKeyboard([[Markup.button.callback("✅ Подтвердить оплату",`topup:ok:${id}`),Markup.button.callback("❌ Отклонить",`topup:no:${id}`)]])}

app.use(express.json({limit:"100kb"}));
app.use(express.static(path.join(__dirname,"public")));
app.get("/api/health",(_q,s)=>s.json({ok:true,app:"SMARTIK"}));
app.get("/api/products",(_q,s)=>s.json(db.prepare("SELECT id,title,price,stock,category FROM products WHERE active=1 ORDER BY id DESC").all()));
app.get("/api/profile",auth,(q,s)=>{const u=db.prepare("SELECT id,first_name,username,balance,reserved,language FROM users WHERE id=?").get(q.user.id);s.json({...u,available:u.balance-u.reserved,isAdmin:isAdmin(q.user.id),supportUrl:SUPPORT_URL})});
app.post("/api/language",auth,(q,s)=>{const l=["ru","uz","uzc"].includes(q.body.language)?q.body.language:"ru";db.prepare("UPDATE users SET language=? WHERE id=?").run(l,q.user.id);s.json({ok:true})});

// Customer wallet requests and current payment instruction.
app.get("/api/wallet/topups",auth,(q,s)=>{
 const rows=db.prepare("SELECT id,amount,status,pay_amount,card_number,expires_at,paid_at,created_at FROM topups WHERE user_id=? AND status IN ('pending','queued','assigned','awaiting_receipt','review') ORDER BY id DESC LIMIT 10").all(q.user.id);
 s.json(rows);
});
app.post("/api/wallet/topups",auth,(q,s)=>{
 const amount=Math.floor(Number(q.body.amount));
 if(!Number.isSafeInteger(amount)||amount<1000||amount>1000000000) return s.status(400).json({error:"Укажите сумму от 1 000 до 1 000 000 000 сум."});
 try {
  const id=db.transaction(()=>{
   const active=db.prepare("SELECT id FROM topups WHERE user_id=? AND status IN ('pending','queued','assigned','awaiting_receipt','review')").get(q.user.id);
   if(active) throw Error(`У вас уже есть активная заявка №${active.id}.`);
   return db.prepare("INSERT INTO topups(user_id,amount,status) VALUES(?,?,'queued')").run(q.user.id,amount).lastInsertRowid;
  })();
  tellAdmins(`💳 Заявка на пополнение №${id}\nКлиент: ${q.user.first_name} (@${q.user.username||"нет username"})\nTelegram ID: ${q.user.id}\nЗапрошено: ${fmt(amount)}\nСтатус: очередь`);
  s.json({ok:true,id,message:"Заявка поставлена в очередь."});
 } catch(e) { s.status(409).json({error:e.message}); }
});
app.post("/api/wallet/topups/:id/cancel",auth,(q,s)=>{
 const r=db.prepare("UPDATE topups SET status='cancelled' WHERE id=? AND user_id=? AND status IN ('queued','assigned')").run(Number(q.params.id),q.user.id);
 if(!r.changes)return s.status(409).json({error:"Заявку уже нельзя отменить."});s.json({ok:true});
});
app.post("/api/wallet/topups/:id/paid",auth,(q,s)=>{
 const r=db.prepare("UPDATE topups SET status='awaiting_receipt',paid_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND status='assigned' AND strftime('%s',expires_at)>strftime('%s','now')").run(Number(q.params.id),q.user.id);
 if(!r.changes)return s.status(409).json({error:"Срок оплаты истёк или заявка уже обработана."});s.json({ok:true});
});
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024},fileFilter:(_q,f,cb)=>cb(null,["image/jpeg","image/png","image/webp","application/pdf"].includes(f.mimetype))});
app.post("/api/wallet/topups/:id/receipt",auth,upload.single("receipt"),(q,s)=>{
 const f=q.file;if(!f)return s.status(400).json({error:"Загрузите JPG, PNG, WEBP или PDF до 5 МБ."});
 const id=Number(q.params.id);
 const r=db.prepare("UPDATE topups SET receipt_blob=?,receipt_mime=?,receipt_name=?,status='review' WHERE id=? AND user_id=? AND status='awaiting_receipt'").run(f.buffer,f.mimetype,f.originalname.slice(0,150),id,q.user.id);
 if(!r.changes)return s.status(409).json({error:"Заявка не ожидает чек или уже обработана."});
 const t=db.prepare("SELECT * FROM topups WHERE id=?").get(id);
 if(bot) for(const adminId of ADMIN_IDS){
  const caption=`🧾 Чек по заявке №${id}\nКлиент: ${q.user.first_name} (@${q.user.username||"нет username"})\nTelegram ID: ${q.user.id}\nЗапрошено: ${fmt(t.amount)}\nК оплате: ${fmt(t.pay_amount)}\nКарта: ${t.card_number}\nПроверьте поступление в банковском приложении.`;
  const source={source:f.buffer,filename:f.originalname};
  const send=f.mimetype==="application/pdf"?bot.telegram.sendDocument(adminId,source,{caption,...adminTopupButtons(id)}):bot.telegram.sendPhoto(adminId,source,{caption,...adminTopupButtons(id)});
  send.catch(e=>console.error("receipt delivery:",e.message));
 }
 s.json({ok:true,message:"Чек отправлен администратору."});
});

// Admin endpoints: queue, assign 16-digit card, exact amount and expiration.
app.get("/api/admin/topups",auth,admin,(q,s)=>s.json(db.prepare("SELECT t.id,t.user_id,t.amount,t.status,t.created_at,u.first_name,u.username FROM topups t JOIN users u ON u.id=t.user_id WHERE t.status IN ('pending','queued','assigned','awaiting_receipt','review') ORDER BY t.id").all()));
app.post("/api/admin/topups/:id/assign",auth,admin,(q,s)=>{
 const id=Number(q.params.id),card=String(q.body.cardNumber||"").replace(/\D/g,""),pay=Math.floor(Number(q.body.payAmount)),mins=Math.floor(Number(q.body.minutes));
 if(card.length!==16||!Number.isSafeInteger(pay)||pay<1000||!Number.isSafeInteger(mins)||mins<1||mins>1440)return s.status(400).json({error:"Введите 16 цифр карты, сумму от 1 000 и время 1–1 440 минут."});
 const expiry=new Date(Date.now()+mins*60000).toISOString();
 try{
  const t=db.transaction(()=>{const x=db.prepare("SELECT * FROM topups WHERE id=? AND status IN ('queued','pending')").get(id);if(!x)throw Error("Заявка не найдена в очереди.");db.prepare("UPDATE topups SET status='assigned',card_number=?,pay_amount=?,expires_at=? WHERE id=?").run(card,pay,expiry,id);return x})();
  tellUser(t.user_id,"Уважаемый клиент! У нас появилась возможность принять вашу оплату. Откройте мини-приложение SMARTIK — реквизиты уже доступны в разделе «Кошелёк».");
  s.json({ok:true,id,expiresAt:expiry});
 }catch(e){s.status(409).json({error:e.message})}
});
app.get("/api/admin/topups/:id/receipt",auth,admin,(q,s)=>{
 const t=db.prepare("SELECT receipt_blob,receipt_mime,receipt_name FROM topups WHERE id=? AND status='review'").get(Number(q.params.id));
 if(!t||!t.receipt_blob)return s.status(404).json({error:"Чек не найден."});
 s.set("Content-Type",t.receipt_mime);s.set("Content-Disposition",`inline; filename="${String(t.receipt_name||"receipt").replace(/["\r\n]/g,"")}"`);s.send(t.receipt_blob);
});

// Orders are charged from wallet atomically; no unpaid order is created.
app.post("/api/orders",auth,(q,s)=>{
 const items=Array.isArray(q.body.items)?q.body.items:[];
 const customerName=String(q.body.customerName||"").trim().slice(0,100), phone=String(q.body.phone||"").trim().slice(0,40), address=String(q.body.address||"").trim().slice(0,300), deliveryNote=String(q.body.deliveryNote||"").trim().slice(0,300);
 if(!customerName||!phone||!address)return s.status(400).json({error:"Заполните имя, телефон и адрес доставки."});
 if(!items.length||items.length>30)return s.status(400).json({error:"Корзина пуста или слишком большая."});
 try{
  const out=db.transaction(()=>{
   let total=0;const clean=[];
   for(const item of items){const id=Number(item.id),qty=Math.floor(Number(item.qty));if(!Number.isSafeInteger(id)||!Number.isSafeInteger(qty)||qty<1||qty>20)throw Error("Некорректное количество.");const p=db.prepare("SELECT * FROM products WHERE id=? AND active=1").get(id);if(!p||p.stock<qty)throw Error(`Недостаточно товара: ${p?p.title:"товар"}`);total+=p.price*qty;clean.push({id:p.id,title:p.title,price:p.price,qty})}
   const u=db.prepare("SELECT balance,reserved FROM users WHERE id=?").get(q.user.id);
   if(u.balance-u.reserved<total)throw Error("INSUFFICIENT_BALANCE:"+total);
   const dec=db.prepare("UPDATE products SET stock=stock-? WHERE id=? AND stock>=?");
   for(const x of clean)if(dec.run(x.qty,x.id,x.qty).changes!==1)throw Error("Остаток товара изменился. Повторите заказ.");
   db.prepare("UPDATE users SET balance=balance-? WHERE id=?").run(total,q.user.id);
   const r=db.prepare("INSERT INTO orders(user_id,items_json,total,status,customer_name,phone,address,delivery_note) VALUES(?,?,?,'paid',?,?,?,?)").run(q.user.id,JSON.stringify(clean),total,customerName,phone,address,deliveryNote);
   db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(q.user.id,"purchase",-total,`Заказ №${r.lastInsertRowid}`);
   return {id:r.lastInsertRowid,total};
  })();
  tellAdmins(`🛒 Оплачен заказ №${out.id}\nКлиент: ${customerName} (${q.user.id})\nТелефон: ${phone}\nАдрес: ${address}\nКомментарий: ${deliveryNote||"—"}\nСумма: ${fmt(out.total)}`);
  s.json({ok:true,...out});
 }catch(e){if(e.message.startsWith("INSUFFICIENT_BALANCE:"))return s.status(402).json({error:"Недостаточно средств на балансе.",required:Number(e.message.split(":")[1])});s.status(400).json({error:e.message})}
});

// Existing withdrawal flow retained with safe reservation.
app.post("/api/wallet/withdrawals",auth,(q,s)=>{
 const amount=Math.floor(Number(q.body.amount)),card=String(q.body.cardNumber||"").replace(/\D/g,"");
 if(!Number.isSafeInteger(amount)||amount<1000||card.length!==16)return s.status(400).json({error:"Укажите сумму и полный номер карты из 16 цифр."});
 try{const encrypted=encryptCard(card);const id=db.transaction(()=>{const u=db.prepare("SELECT balance,reserved FROM users WHERE id=?").get(q.user.id);if(!u||u.balance-u.reserved<amount)throw Error("Недостаточно доступных средств.");db.prepare("UPDATE users SET reserved=reserved+? WHERE id=?").run(amount,q.user.id);const r=db.prepare("INSERT INTO withdrawals(user_id,amount,card_last4,card_enc) VALUES(?,?,?,?)").run(q.user.id,amount,card.slice(-4),encrypted);db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(q.user.id,"withdrawal_reserved",amount,`Заявка №${r.lastInsertRowid}`);return r.lastInsertRowid})();tellAdmins(`🏦 Вывод №${id}\nКлиент: ${q.user.first_name} (${q.user.id})\nСумма: ${fmt(amount)}\nКарта: ${card}`);s.json({ok:true,id})}catch(e){s.status(400).json({error:e.message})}
});

if(BOT_TOKEN){
 bot=new Telegraf(BOT_TOKEN);
 bot.start(ctx=>ctx.reply("Добро пожаловать в SMARTIK — магазин электроники.",APP_URL?Markup.inlineKeyboard([[Markup.button.webApp("Открыть SMARTIK",APP_URL)]]):undefined));
 bot.command("admin",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");ctx.reply("Панель SMARTIK:\n/topups — очередь пополнений\n/orders — последние заказы\n/products — товары")});
 bot.command("topups",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const rows=db.prepare("SELECT * FROM topups WHERE status IN ('pending','queued','assigned','awaiting_receipt','review') ORDER BY id").all();if(!rows.length)return ctx.reply("Очередь пуста.");for(const t of rows)ctx.reply(`Заявка №${t.id}\nКлиент: ${t.user_id}\nЗапрошено: ${fmt(t.amount)}\nСтатус: ${t.status}`)});
 bot.command("orders",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const rows=db.prepare("SELECT id,user_id,total,status FROM orders ORDER BY id DESC LIMIT 15");const all=rows.all();ctx.reply(all.map(x=>`№${x.id} · ${x.user_id} · ${fmt(x.total)} · ${x.status}`).join("\n")||"Заказов нет.")});
 bot.command("order",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const id=Number(ctx.message.text.split(/\s+/)[1]);const o=db.prepare("SELECT o.*,u.first_name,u.username FROM orders o JOIN users u ON u.id=o.user_id WHERE o.id=?").get(id);if(!o)return ctx.reply("Заказ не найден.");let items=[];try{items=JSON.parse(o.items_json)}catch{};ctx.reply(`Заказ №${o.id}\nКлиент: ${o.customer_name||o.first_name} (@${o.username||"нет username"})\nТелефон: ${o.phone||"не указан"}\nАдрес: ${o.address||"не указан"}\nКомментарий: ${o.delivery_note||"—"}\n${items.map(x=>`• ${x.title} × ${x.qty}`).join("\n")}\nСумма: ${fmt(o.total)}\nСтатус: ${o.status}`)});
 // Backward-compatible handling for legacy pending top-up requests.
 bot.command("approve_topup",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const id=Number(ctx.message.text.split(/\s+/)[1]);try{db.transaction(()=>{const x=db.prepare("SELECT * FROM topups WHERE id=? AND status='pending'").get(id);if(!x)throw Error("Старая заявка не найдена или уже обработана.");db.prepare("UPDATE topups SET status='approved' WHERE id=?").run(id);db.prepare("UPDATE users SET balance=balance+? WHERE id=?").run(x.amount,x.user_id);db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(x.user_id,"topup",x.amount,`Старая заявка №${id}`)})();ctx.reply(`Старая заявка №${id} подтверждена.`)}catch(e){ctx.reply(e.message)}});
 bot.command("reject_topup",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const id=Number(ctx.message.text.split(/\s+/)[1]);const r=db.prepare("UPDATE topups SET status='rejected' WHERE id=? AND status='pending'").run(id);ctx.reply(r.changes?`Старая заявка №${id} отклонена.`:"Старая заявка не найдена или уже обработана.")});
 bot.command("products",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const rows=db.prepare("SELECT id,title,price,stock FROM products ORDER BY id DESC LIMIT 30").all();ctx.reply(rows.map(p=>`#${p.id} ${p.title} — ${fmt(p.price)}, остаток ${p.stock}`).join("\n")||"Товаров пока нет.")});
 bot.command("addproduct",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const parts=ctx.message.text.replace(/^\/addproduct\s*/i,"").split("|").map(x=>x.trim());if(parts.length!==4)return ctx.reply("Формат: /addproduct Название | Цена | Остаток | Категория");const [name,pr,st,cat]=parts,price=Number(pr),stock=Number(st);if(!name||!Number.isSafeInteger(price)||price<0||!Number.isSafeInteger(stock)||stock<0)return ctx.reply("Проверьте данные товара.");const r=db.prepare("INSERT INTO products(title,price,stock,category) VALUES(?,?,?,?)").run(name,price,stock,cat||"Электроника");ctx.reply(`Товар добавлен: #${r.lastInsertRowid} ${name}`)});
 bot.command("withdrawals",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const rows=db.prepare("SELECT * FROM withdrawals WHERE status='pending' ORDER BY id").all();ctx.reply(rows.map(x=>`#${x.id} • ${x.user_id} • ${fmt(x.amount)} • ${x.card_enc?decryptCard(x.card_enc):"****"+x.card_last4}`).join("\n")||"Нет ожидающих заявок.")});
 bot.command("approve_withdrawal",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const id=Number(ctx.message.text.split(/\s+/)[1]);try{db.transaction(()=>{const x=db.prepare("SELECT * FROM withdrawals WHERE id=? AND status='pending'").get(id);if(!x)throw Error("Заявка не найдена или обработана.");const u=db.prepare("SELECT balance,reserved FROM users WHERE id=?").get(x.user_id);if(!u||u.balance<x.amount||u.reserved<x.amount)throw Error("Ошибка резерва баланса.");db.prepare("UPDATE users SET balance=balance-?,reserved=reserved-? WHERE id=?").run(x.amount,x.amount,x.user_id);db.prepare("UPDATE withdrawals SET status='paid' WHERE id=?").run(id);db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(x.user_id,"withdrawal_paid",-x.amount,`Заявка №${id}`)})();ctx.reply(`Вывод №${id} отмечен выплаченным. Сначала убедитесь, что перевод выполнен.`)}catch(e){ctx.reply(e.message)}});
 bot.command("reject_withdrawal",ctx=>{if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");const id=Number(ctx.message.text.split(/\s+/)[1]);try{db.transaction(()=>{const x=db.prepare("SELECT * FROM withdrawals WHERE id=? AND status='pending'").get(id);if(!x)throw Error("Заявка не найдена или обработана.");db.prepare("UPDATE users SET reserved=reserved-? WHERE id=?").run(x.amount,x.user_id);db.prepare("UPDATE withdrawals SET status='rejected' WHERE id=?").run(id);db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(x.user_id,"withdrawal_released",x.amount,`Заявка №${id} отклонена`)})();ctx.reply(`Вывод №${id} отклонён, резерв возвращён.`)}catch(e){ctx.reply(e.message)}});
 bot.command("assign_topup",ctx=>{
  if(!isAdmin(ctx.from.id))return ctx.reply("Нет доступа.");
  const parts=ctx.message.text.trim().split(/\s+/);
  if(parts.length!==5)return ctx.reply("Формат: /assign_topup ID 16ЦИФР_КАРТЫ СУММА ВРЕМЯ_МИНУТ\\nПример: /assign_topup 12 8600123456789012 250004 15");
  const id=Number(parts[1]),card=parts[2].replace(/\D/g,""),pay=Math.floor(Number(parts[3])),mins=Math.floor(Number(parts[4]));
  if(!Number.isSafeInteger(id)||card.length!==16||!Number.isSafeInteger(pay)||pay<1000||!Number.isSafeInteger(mins)||mins<1||mins>1440)return ctx.reply("Проверьте ID, 16 цифр карты, сумму и время 1–1440 минут.");
  try{
   const expiry=new Date(Date.now()+mins*60000).toISOString();
   const t=db.transaction(()=>{const x=db.prepare("SELECT * FROM topups WHERE id=? AND status IN ('queued','pending')").get(id);if(!x)throw Error("Заявка не найдена в очереди.");db.prepare("UPDATE topups SET status='assigned',card_number=?,pay_amount=?,expires_at=? WHERE id=?").run(card,pay,expiry,id);return x})();
   tellUser(t.user_id,"Уважаемый клиент! У нас появилась возможность принять вашу оплату. Откройте мини-приложение SMARTIK — реквизиты уже доступны в разделе «Кошелёк».");
   ctx.reply(`Реквизиты отправлены клиенту по заявке №${id}. Срок оплаты: ${mins} мин.`);
  }catch(e){ctx.reply(e.message)}
 });
 bot.action(/^topup:(ok|no):(\d+)$/,async ctx=>{
  if(!isAdmin(ctx.from.id))return ctx.answerCbQuery("Нет доступа.",{show_alert:true});
  const id=Number(ctx.match[2]),ok=ctx.match[1]==="ok";
  try{
   const t=db.transaction(()=>{const x=db.prepare("SELECT * FROM topups WHERE id=? AND status='review'").get(id);if(!x)throw Error("Заявка уже обработана или не найдена.");if(ok){db.prepare("UPDATE topups SET status='approved',receipt_blob=NULL WHERE id=?").run(id);db.prepare("UPDATE users SET balance=balance+? WHERE id=?").run(x.pay_amount,x.user_id);db.prepare("INSERT INTO wallet_log(user_id,kind,amount,note) VALUES(?,?,?,?)").run(x.user_id,"topup",x.pay_amount,`Заявка №${id}`)}else db.prepare("UPDATE topups SET status='rejected',receipt_blob=NULL WHERE id=?").run(id);return x})();
   await ctx.editMessageCaption((ctx.callbackQuery.message.caption||"Чек")+(ok?"\n\n✅ Оплата подтверждена.":"\n\n❌ Оплата отклонена."));
   await ctx.answerCbQuery(ok?"Баланс пополнен":"Оплата отклонена");
   tellUser(t.user_id,ok?`✅ Ваш баланс SMARTIK пополнен на ${fmt(t.pay_amount)}.`:`❌ Ваша оплата не подтверждена. Поддержка: ${SUPPORT_URL}`);
  }catch(e){await ctx.answerCbQuery(e.message,{show_alert:true})}
 });
 bot.catch(e=>console.error("Telegram bot:",e));
 bot.launch().then(()=>console.log("Telegram bot started")).catch(e=>console.error("Bot launch:",e.message));
 process.once("SIGINT",()=>bot.stop("SIGINT"));process.once("SIGTERM",()=>bot.stop("SIGTERM"));
}
app.listen(PORT,()=>console.log(`SMARTIK listening on ${PORT}`));
