// SMARTIK ADMIN CATALOG 1.0
// Integrate from server.js after `const admin = ...`:
// require("./admin")(app, db, auth, admin);
module.exports = function registerAdminCatalog(app, db, auth, admin) {
  const hasColumn = (table, name) => db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === name);
  if (!hasColumn("products", "description")) db.exec("ALTER TABLE products ADD COLUMN description TEXT");
  if (!hasColumn("products", "image_url")) db.exec("ALTER TABLE products ADD COLUMN image_url TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit(created_at);
  `);

  const log = (req, action, type, id, details = {}) => {
    db.prepare("INSERT INTO admin_audit(admin_id,action,target_type,target_id,details) VALUES(?,?,?,?,?)")
      .run(String(req.user.id), action, type, id == null ? null : String(id), JSON.stringify(details));
  };
  const cleanText = (v, max) => String(v ?? "").trim().slice(0, max);
  const validPrice = v => Number.isSafeInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 100000000000;
  const validStock = v => Number.isSafeInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 10000000;

  app.get("/api/admin/catalog/products", auth, admin, (_req, res) => {
    res.json(db.prepare("SELECT id,title,description,image_url,price,stock,category,active,created_at FROM products ORDER BY active DESC, id DESC").all());
  });

  app.post("/api/admin/catalog/products", auth, admin, (req, res) => {
    const title = cleanText(req.body.title, 140);
    const description = cleanText(req.body.description, 2000);
    const category = cleanText(req.body.category, 80) || "Электроника";
    const imageUrl = cleanText(req.body.imageUrl, 1000);
    const price = Number(req.body.price), stock = Number(req.body.stock);
    if (!title || !validPrice(price) || !validStock(stock)) return res.status(400).json({error:"Проверьте название, цену и остаток."});
    if (imageUrl && !/^https:\/\/\S+$/i.test(imageUrl)) return res.status(400).json({error:"Ссылка на фото должна начинаться с https://"});
    const id = db.prepare("INSERT INTO products(title,price,stock,category,active,description,image_url) VALUES(?,?,?,?,1,?,?)")
      .run(title, price, stock, category, description, imageUrl || null).lastInsertRowid;
    log(req, "product_create", "product", id, {title, category, price, stock});
    res.json({ok:true,id});
  });

  app.put("/api/admin/catalog/products/:id", auth, admin, (req, res) => {
    const id = Number(req.params.id);
    const old = db.prepare("SELECT * FROM products WHERE id=?").get(id);
    if (!old) return res.status(404).json({error:"Товар не найден."});
    const title = cleanText(req.body.title, 140);
    const description = cleanText(req.body.description, 2000);
    const category = cleanText(req.body.category, 80) || "Электроника";
    const imageUrl = cleanText(req.body.imageUrl, 1000);
    const price = Number(req.body.price), stock = Number(req.body.stock);
    if (!title || !validPrice(price) || !validStock(stock)) return res.status(400).json({error:"Проверьте название, цену и остаток."});
    if (imageUrl && !/^https:\/\/\S+$/i.test(imageUrl)) return res.status(400).json({error:"Ссылка на фото должна начинаться с https://"});
    db.prepare("UPDATE products SET title=?,description=?,image_url=?,price=?,stock=?,category=? WHERE id=?")
      .run(title, description, imageUrl || null, price, stock, category, id);
    log(req, "product_update", "product", id, {before:{title:old.title,price:old.price,stock:old.stock,category:old.category},after:{title,price,stock,category}});
    res.json({ok:true});
  });

  // Soft delete: preserve product rows and historic order snapshots.
  app.delete("/api/admin/catalog/products/:id", auth, admin, (req, res) => {
    const id = Number(req.params.id);
    const p = db.prepare("SELECT id,title,active FROM products WHERE id=?").get(id);
    if (!p) return res.status(404).json({error:"Товар не найден."});
    db.prepare("UPDATE products SET active=0 WHERE id=?").run(id);
    log(req, "product_deactivate", "product", id, {title:p.title});
    res.json({ok:true});
  });

  app.post("/api/admin/catalog/products/:id/restore", auth, admin, (req, res) => {
    const id = Number(req.params.id);
    const p = db.prepare("SELECT id,title FROM products WHERE id=?").get(id);
    if (!p) return res.status(404).json({error:"Товар не найден."});
    db.prepare("UPDATE products SET active=1 WHERE id=?").run(id);
    log(req, "product_restore", "product", id, {title:p.title});
    res.json({ok:true});
  });

  app.get("/api/admin/catalog/categories", auth, admin, (_req, res) => {
    const rows = db.prepare("SELECT DISTINCT category FROM products ORDER BY category COLLATE NOCASE").all();
    res.json(rows.map(x => x.category));
  });

  app.post("/api/admin/catalog/categories", auth, admin, (req, res) => {
    const name = cleanText(req.body.name, 80);
    if (!name) return res.status(400).json({error:"Введите название категории."});
    const exists = db.prepare("SELECT 1 FROM products WHERE lower(category)=lower(?) LIMIT 1").get(name);
    if (exists) return res.status(409).json({error:"Такая категория уже есть."});
    // Category labels are stored on products; a category is created when the first product is assigned.
    log(req, "category_label_created", "category", name, {});
    res.json({ok:true,name,notice:"Категория появится в списке после добавления в неё первого товара."});
  });

  app.put("/api/admin/catalog/categories", auth, admin, (req, res) => {
    const from = cleanText(req.body.from, 80), to = cleanText(req.body.to, 80);
    if (!from || !to) return res.status(400).json({error:"Укажите старое и новое название."});
    const count = db.prepare("UPDATE products SET category=? WHERE category=?").run(to, from).changes;
    log(req, "category_rename", "category", from, {to, productsChanged:count});
    res.json({ok:true,productsChanged:count});
  });

  app.get("/api/admin/catalog/bestsellers", auth, admin, (_req, res) => {
    const orders = db.prepare("SELECT items_json FROM orders WHERE status IN ('paid','processing','shipped','delivered')").all();
    const totals = new Map();
    for (const order of orders) {
      let items = [];
      try { items = JSON.parse(order.items_json || "[]"); } catch {}
      for (const item of items) {
        const id = Number(item.id), qty = Number(item.qty) || 0;
        if (!Number.isSafeInteger(id) || qty <= 0) continue;
        const row = totals.get(id) || {id, title:item.title || "Товар", units:0, orders:0};
        row.units += qty; row.orders += 1; totals.set(id, row);
      }
    }
    const result = [...totals.values()].sort((a,b)=>b.units-a.units).slice(0,20);
    res.json({hasSales:orders.length>0,items:result});
  });

  app.get("/api/admin/audit", auth, admin, (_req, res) => {
    res.json(db.prepare("SELECT id,admin_id,action,target_type,target_id,details,created_at FROM admin_audit ORDER BY id DESC LIMIT 100").all());
  });
};
