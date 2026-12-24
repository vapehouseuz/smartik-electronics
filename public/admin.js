// SMARTIK ADMIN CATALOG 1.0 — loaded only after being added to index.html
(() => {
  const tg = window.Telegram?.WebApp;
  const initData = tg?.initData || "";
  const req = async (url, body, method) => {
    const opts = {method: method || (body ? "POST" : "GET"), headers: {"x-telegram-init-data": initData}};
    if (body) { opts.headers["Content-Type"]="application/json"; opts.body=JSON.stringify(body); }
    const r = await fetch(url, opts); const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Ошибка запроса");
    return d;
  };
  const esc = x => String(x ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const money = n => Number(n||0).toLocaleString("ru-RU")+" сум";
  let products=[], categories=[];
  const style = document.createElement("style");
  style.textContent = `
    #smartikAdminTab{display:none} #smartikAdmin{padding:14px;border:1px solid #57492d;border-radius:18px;background:#111722;margin:18px 0}
    #smartikAdmin .adm-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
    #smartikAdmin input,#smartikAdmin textarea,#smartikAdmin select{width:100%;padding:11px;margin:5px 0 9px;border-radius:10px;border:1px solid #354052;background:#090e17;color:#fff}
    #smartikAdmin button{padding:10px;border:0;border-radius:10px;background:#d9b45b;color:#17130a;font-weight:800;margin:3px}
    #smartikAdmin button.alt{background:#263244;color:#f2d88f;border:1px solid #47556b}
    #smartikAdmin button.del{background:#512c2c;color:#ffe1e1}
    #smartikAdmin .adm-card{padding:12px;border:1px solid #303b4d;border-radius:13px;margin:9px 0}
    #smartikAdmin .adm-muted{font-size:12px;color:#9ba6b8}
    #smartikAdmin .adm-section{margin-top:16px;padding-top:12px;border-top:1px solid #303b4d}
    #smartikAdmin .adm-actions{display:flex;flex-wrap:wrap;gap:5px}
  `;
  document.head.appendChild(style);

  async function start() {
    let profile;
    try { profile = await req("/api/profile"); } catch { return; }
    if (!profile.isAdmin) return;
    const nav = document.querySelector(".bottom");
    if (!nav) return;
    const tab = document.createElement("button");
    tab.id="smartikAdminTab"; tab.className="tab"; tab.innerHTML="<b>⚙</b>Админ";
    nav.appendChild(tab); tab.style.display="block";
    const main = document.querySelector("main.wrap");
    const panel = document.createElement("section");
    panel.id="smartikAdmin"; panel.className="hidden";
    panel.innerHTML = `
      <div class="row"><h2>SMARTIK ADMIN</h2><span class="adm-muted">Каталог</span></div>
      <div class="adm-grid">
        <button id="admAdd">＋ Добавить товар</button>
        <button class="alt" id="admReload">↻ Обновить</button>
      </div>
      <div class="adm-section"><h3>Товар</h3>
        <input id="admId" type="hidden">
        <input id="admTitle" maxlength="140" placeholder="Название товара">
        <textarea id="admDescription" rows="2" maxlength="2000" placeholder="Описание"></textarea>
        <input id="admPrice" type="number" min="0" placeholder="Цена, сум">
        <input id="admStock" type="number" min="0" placeholder="Количество на складе">
        <input id="admCategory" list="admCategories" maxlength="80" placeholder="Категория">
        <datalist id="admCategories"></datalist>
        <input id="admImage" type="url" placeholder="Ссылка на фото (https://...)">
        <div class="adm-actions"><button id="admSave">Сохранить товар</button><button class="alt" id="admClear">Очистить</button></div>
        <div id="admNotice" class="adm-muted"></div>
      </div>
      <div class="adm-section"><h3>Категории</h3>
        <div class="adm-muted">Переименование категории обновит её у всех товаров.</div>
        <div class="adm-grid"><input id="admCatFrom" placeholder="Текущая категория"><input id="admCatTo" placeholder="Новое название"></div>
        <button class="alt" id="admRenameCat">Переименовать категорию</button>
        <div class="adm-grid"><input id="admNewCat" placeholder="Новая категория"><button class="alt" id="admCreateCat">Добавить название</button></div>
      </div>
      <div class="adm-section"><h3>Хиты продаж</h3><div id="admHits" class="adm-muted">Загрузка…</div></div>
      <div class="adm-section"><h3>Товары</h3><input id="admSearch" placeholder="Поиск по названию или категории"><div id="admProducts"></div></div>
      <div class="adm-section"><h3>Последние действия администраторов</h3><div id="admAudit" class="adm-muted"></div></div>
    `;
    main.appendChild(panel);

    const showAdmin = async () => {
      document.querySelectorAll("main section").forEach(x=>x.classList.add("hidden"));
      panel.classList.remove("hidden");
      document.querySelectorAll(".tab").forEach(x=>x.classList.remove("active"));
      tab.classList.add("active");
      await reload();
    };
    tab.addEventListener("click", showAdmin);
    document.querySelectorAll(".tab[data-view]").forEach(b=>b.addEventListener("click",()=>{panel.classList.add("hidden");tab.classList.remove("active");}));
    const el = id => document.getElementById(id);
    const clearForm = () => ["admId","admTitle","admDescription","admPrice","admStock","admCategory","admImage"].forEach(id=>el(id).value="");
    el("admAdd").onclick=()=>{clearForm();el("admTitle").focus();};
    el("admClear").onclick=clearForm;
    el("admReload").onclick=reload;
    el("admSave").onclick=async()=>{
      const id=el("admId").value;
      const body={title:el("admTitle").value,description:el("admDescription").value,price:Number(el("admPrice").value),stock:Number(el("admStock").value),category:el("admCategory").value,imageUrl:el("admImage").value};
      try{
        if(id) await req(`/api/admin/catalog/products/${id}`,body,"PUT");
        else await req("/api/admin/catalog/products",body,"POST");
        el("admNotice").textContent="Сохранено."; clearForm(); await reload();
      }catch(e){el("admNotice").textContent=e.message;}
    };
    el("admRenameCat").onclick=async()=>{try{const r=await req("/api/admin/catalog/categories",{from:el("admCatFrom").value,to:el("admCatTo").value},"PUT");el("admNotice").textContent=`Обновлено товаров: ${r.productsChanged}`;await reload();}catch(e){el("admNotice").textContent=e.message;}};
    el("admCreateCat").onclick=()=>{const name=el("admNewCat").value.trim();if(!name)return;el("admCategory").value=name;el("admNotice").textContent="Название категории введено. Сохрани товар, чтобы категория появилась в каталоге.";};
    el("admSearch").oninput=renderProducts;
    async function reload(){
      try{
        [products,categories]=await Promise.all([req("/api/admin/catalog/products"),req("/api/admin/catalog/categories")]);
        el("admCategories").innerHTML=categories.map(c=>`<option value="${esc(c)}">`).join("");
        renderProducts();
        const hits=await req("/api/admin/catalog/bestsellers");
        el("admHits").innerHTML=hits.items.length?hits.items.map((x,i)=>`<div class="adm-card">#${i+1} <b>${esc(x.title)}</b><div class="adm-muted">Куплено: ${x.units} шт. · Заказов с товаром: ${x.orders}</div></div>`).join(""):"Пока нет оплаченных покупок. Хиты продаж появятся автоматически после первых заказов.";
        const audit=await req("/api/admin/audit");
        el("admAudit").innerHTML=audit.length?audit.slice(0,12).map(a=>`<div class="adm-card"><b>${esc(a.action)}</b><div class="adm-muted">Администратор ${esc(a.admin_id)} · ${esc(a.target_type)} ${esc(a.target_id||"")} · ${esc(a.created_at)}</div></div>`).join(""):"Действий пока нет.";
      }catch(e){el("admNotice").textContent=e.message;}
    }
    function renderProducts(){
      const q=el("admSearch").value.toLowerCase();
      const rows=products.filter(p=>(p.title+" "+p.category).toLowerCase().includes(q));
      el("admProducts").innerHTML=rows.length?rows.map(p=>`<div class="adm-card">
        <div><b>${esc(p.title)}</b> ${p.active?"":"<span class='adm-muted'>(скрыт)</span>"}</div>
        <div class="adm-muted">${esc(p.category)} · ${money(p.price)} · Остаток ${p.stock}</div>
        <div class="adm-actions"><button class="alt" data-edit="${p.id}">Изменить</button>${p.active?`<button class="del" data-off="${p.id}">Скрыть</button>`:`<button class="alt" data-on="${p.id}">Вернуть</button>`}</div>
      </div>`).join(""):"Товары не найдены.";
      el("admProducts").querySelectorAll("[data-edit]").forEach(b=>b.onclick=()=>{const p=products.find(x=>x.id===Number(b.dataset.edit));el("admId").value=p.id;el("admTitle").value=p.title;el("admDescription").value=p.description||"";el("admPrice").value=p.price;el("admStock").value=p.stock;el("admCategory").value=p.category;el("admImage").value=p.image_url||"";el("admTitle").focus();});
      el("admProducts").querySelectorAll("[data-off]").forEach(b=>b.onclick=async()=>{if(!confirm("Скрыть товар из каталога? История заказов сохранится."))return;try{await req(`/api/admin/catalog/products/${b.dataset.off}`,null,"DELETE");await reload();}catch(e){el("admNotice").textContent=e.message;}});
      el("admProducts").querySelectorAll("[data-on]").forEach(b=>b.onclick=async()=>{try{await req(`/api/admin/catalog/products/${b.dataset.on}/restore`,{},"POST");await reload();}catch(e){el("admNotice").textContent=e.message;}});
    }
  }
  if (document.readyState==="loading") document.addEventListener("DOMContentLoaded",start); else start();
})();
