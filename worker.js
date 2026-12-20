const OWNER_TELEGRAM_ID = "1275803459";
const PRODUCTS = {
  starter: { stars: 25, credits: 3000, vip: 0 },
  pro: { stars: 100, credits: 15000, vip: 0 },
  empire: { stars: 250, credits: 50000, vip: 0 },
  vip: { stars: 350, credits: 0, vip: 1 },
  autoclicker: { stars: 500, credits: 0, vip: 0 }
};
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
const cors = (origin) => ({ "access-control-allow-origin": origin, "access-control-allow-methods": "POST, GET, OPTIONS", "access-control-allow-headers": "content-type, authorization", "vary": "Origin" });
async function hmac(keyBytes, message) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
async function validateInitData(initData, token) {
  if (!initData || initData.length > 8192) return null;
  const p = new URLSearchParams(initData), hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const check = [...p.entries()].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([k,v]) => k + "=" + v).join("\n");
  const secret = await hmac(new TextEncoder().encode("WebAppData"), token);
  if (hex(await hmac(secret, check)) !== hash) return null;
  const authDate = Number(p.get("auth_date"));
  if (!Number.isFinite(authDate) || Date.now()/1000 - authDate > 86400 || authDate > Date.now()/1000 + 60) return null;
  try { const user = JSON.parse(p.get("user") || "null"); return user && user.id ? user : null; } catch { return null; }
}
async function telegram(env, method, body) {
  const r = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json();
  if (!d.ok) throw new Error(d.description || "Telegram API error");
  return d.result;
}
export default {
 async fetch(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = env.APP_ORIGIN || "";
  const headers = cors(allowed);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (origin && origin !== allowed) return json({ error: "Origin not allowed" }, 403, headers);
  const url = new URL(request.url);
  try {
   if (url.pathname === "/api/health" && request.method === "GET") return json({ ok: true, service: "resto-payments" }, 200, headers);
   if (url.pathname === "/api/create-invoice" && request.method === "POST") {
    const auth = request.headers.get("Authorization") || "";
    const user = await validateInitData(auth.startsWith("tma ") ? auth.slice(4) : "", env.BOT_TOKEN);
    if (!user) return json({ error: "Открой игру через Telegram" }, 401, headers);
    const body = await request.json(), product = PRODUCTS[body.product];
    if (!product) return json({ error: "Неизвестный товар" }, 400, headers);
    if (body.product === "autoclicker" && String(user.id) === OWNER_TELEGRAM_ID) return json({ error: "Владельцу игры автокликер доступен бесплатно." }, 409, headers);
    await telegram(env, "setWebhook", { url: new URL("/telegram/webhook", request.url).toString(), secret_token: env.WEBHOOK_SECRET, allowed_updates: ["pre_checkout_query", "message"] });
    const orderId = crypto.randomUUID();
    const payload = JSON.stringify({ order_id: orderId, product: body.product });
    const titles = { starter: "Стартовый капитал", pro: "Профессиональный капитал", empire: "Капитал империи", vip: "VIP навсегда", autoclicker: "Денежный автокликер" };
    const descriptions = { starter: "3 000 игровых рублей", pro: "15 000 игровых рублей", empire: "50 000 игровых рублей", vip: "Постоянный бонус +50% к игровому доходу", autoclicker: "Постоянный автокликер: заказ каждые 3 секунды, пока игра открыта" };
    const invoice = await telegram(env, "createInvoiceLink", { title: titles[body.product], description: descriptions[body.product], payload, provider_token: "", currency: "XTR", prices: [{ label: titles[body.product], amount: product.stars }] });
    await env.DB.prepare("INSERT INTO payments (order_id, telegram_id, product, stars, credits, is_vip, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)")
      .bind(orderId, String(user.id), body.product, product.stars, product.credits, product.vip, Date.now()).run();
    return json({ invoice, order_id: orderId }, 200, headers);
   }
   if (url.pathname === "/api/sync" && request.method === "POST") {
    const auth = request.headers.get("Authorization") || "";
    const user = await validateInitData(auth.startsWith("tma ") ? auth.slice(4) : "", env.BOT_TOKEN);
    if (!user) return json({ error: "Проверка Telegram не пройдена" }, 401, headers);
    const wallet = await env.DB.prepare("SELECT credits, is_vip FROM wallets WHERE telegram_id = ?").bind(String(user.id)).first();
    const isOwner = String(user.id) === OWNER_TELEGRAM_ID;
    const auto = isOwner ? true : !!(await env.DB.prepare("SELECT 1 AS owned FROM payments WHERE telegram_id = ? AND product = 'autoclicker' AND status = 'paid' AND credited = 1 LIMIT 1").bind(String(user.id)).first());
    return json({ ok: true, balance: wallet?.credits || 0, vip: !!wallet?.is_vip, autoClicker: auto, isOwner }, 200, headers);
   }
   if (url.pathname === "/api/leaderboard" && request.method === "POST") {
    const auth = request.headers.get("Authorization") || "";
    const user = await validateInitData(auth.startsWith("tma ") ? auth.slice(4) : "", env.BOT_TOKEN);
    if (!user) return json({ error: "Открой игру через Telegram" }, 401, headers);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS leaderboard (telegram_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, username TEXT, level INTEGER NOT NULL DEFAULT 1, reputation INTEGER NOT NULL DEFAULT 0, orders INTEGER NOT NULL DEFAULT 0, earned INTEGER NOT NULL DEFAULT 0, score INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)").run();
    const body = await request.json();
    const level = Math.max(1, Math.min(100000, Math.floor(Number(body.level) || 1)));
    const reputation = Math.max(0, Math.min(100000000, Math.floor(Number(body.rep) || 0)));
    const orders = Math.max(0, Math.min(100000000, Math.floor(Number(body.orders) || 0)));
    const earned = Math.max(0, Math.min(1000000000000, Math.floor(Number(body.earned) || 0)));
    const score = Math.min(2000000000, level * 1000 + reputation * 20 + orders * 2 + Math.floor(Math.log10(earned + 1) * 500));
    const displayName = [user.first_name, user.last_name].filter(Boolean).join(" ").trim().slice(0, 80) || (user.username ? "@" + user.username : "Игрок");
    const username = (user.username || "").slice(0, 64);
    await env.DB.prepare("INSERT INTO leaderboard (telegram_id, display_name, username, level, reputation, orders, earned, score, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(telegram_id) DO UPDATE SET display_name=excluded.display_name, username=excluded.username, level=excluded.level, reputation=excluded.reputation, orders=excluded.orders, earned=excluded.earned, score=excluded.score, updated_at=excluded.updated_at")
      .bind(String(user.id), displayName, username, level, reputation, orders, earned, score, Date.now()).run();
    const top = await env.DB.prepare("SELECT display_name, username, level, reputation, orders, score FROM leaderboard ORDER BY score DESC, updated_at ASC LIMIT 50").all();
    const rank = await env.DB.prepare("SELECT COUNT(*) + 1 AS position FROM leaderboard WHERE score > ?").bind(score).first();
    return json({ ok: true, score, rank: Number(rank?.position || 1), total: Number((await env.DB.prepare("SELECT COUNT(*) AS total FROM leaderboard").first())?.total || 0), players: top.results || [] }, 200, headers);
   }
   if (url.pathname === "/api/battle" && request.method === "POST") {
    const auth = request.headers.get("Authorization") || "";
    const user = await validateInitData(auth.startsWith("tma ") ? auth.slice(4) : "", env.BOT_TOKEN);
    if (!user) return json({ error: "Открой игру через Telegram" }, 401, headers);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS chef_battles (telegram_id TEXT NOT NULL, battle_day TEXT NOT NULL, display_name TEXT NOT NULL, dish TEXT NOT NULL, score INTEGER NOT NULL, level INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (telegram_id, battle_day))").run();
    const body = await request.json();
    const day = new Date().toISOString().slice(0, 10);
    if (body.action === "list") {
      const top = await env.DB.prepare("SELECT display_name, dish, score, level FROM chef_battles WHERE battle_day = ? ORDER BY score DESC, updated_at ASC LIMIT 50").bind(day).all();
      const mine = await env.DB.prepare("SELECT score FROM chef_battles WHERE telegram_id = ? AND battle_day = ?").bind(String(user.id), day).first();
      const rank = mine ? await env.DB.prepare("SELECT COUNT(*) + 1 AS position FROM chef_battles WHERE battle_day = ? AND score > ?").bind(day, Number(mine.score)).first() : null;
      const total = await env.DB.prepare("SELECT COUNT(*) AS total FROM chef_battles WHERE battle_day = ?").bind(day).first();
      return json({ ok: true, my_score: mine ? Number(mine.score) : null, rank: rank ? Number(rank.position) : null, total: Number(total?.total || 0), players: top.results || [] }, 200, headers);
    }
    const dishes = ["Пельмени ручной лепки", "Стейк с овощами", "Десерт шефа"];
    const dish = dishes.includes(body.dish) ? body.dish : dishes[0];
    const precision = Math.max(55, Math.min(100, Math.floor(Number(body.precision) || 55)));
    const level = Math.max(1, Math.min(100000, Math.floor(Number(body.level) || 1)));
    const reputation = Math.max(0, Math.min(1000000, Math.floor(Number(body.rep) || 0)));
    const score = Math.min(100, Math.max(1, Math.round(precision * 0.72 + Math.min(level, 30) * 0.55 + Math.min(reputation, 100) * 0.12)));
    const displayName = [user.first_name, user.last_name].filter(Boolean).join(" ").trim().slice(0, 80) || (user.username ? "@" + user.username : "Игрок");
    await env.DB.prepare("INSERT INTO chef_battles (telegram_id, battle_day, display_name, dish, score, level, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(telegram_id, battle_day) DO UPDATE SET display_name=excluded.display_name, dish=excluded.dish, score=MAX(chef_battles.score, excluded.score), level=excluded.level, updated_at=excluded.updated_at")
      .bind(String(user.id), day, displayName, dish, score, level, Date.now()).run();
    const top = await env.DB.prepare("SELECT display_name, dish, score, level FROM chef_battles WHERE battle_day = ? ORDER BY score DESC, updated_at ASC LIMIT 50").bind(day).all();
    const mine = await env.DB.prepare("SELECT score FROM chef_battles WHERE telegram_id = ? AND battle_day = ?").bind(String(user.id), day).first();
    const rank = await env.DB.prepare("SELECT COUNT(*) + 1 AS position FROM chef_battles WHERE battle_day = ? AND score > ?").bind(day, Number(mine?.score || score)).first();
    const total = await env.DB.prepare("SELECT COUNT(*) AS total FROM chef_battles WHERE battle_day = ?").bind(day).first();
    return json({ ok: true, my_score: Number(mine?.score || score), rank: Number(rank?.position || 1), total: Number(total?.total || 0), players: top.results || [] }, 200, headers);
   }
   if (url.pathname === "/api/history" && request.method === "POST") {
    const auth = request.headers.get("Authorization") || "";
    const user = await validateInitData(auth.startsWith("tma ") ? auth.slice(4) : "", env.BOT_TOKEN);
    if (!user) return json({ error: "Проверка Telegram не пройдена" }, 401, headers);
    const result = await env.DB.prepare("SELECT product, stars, credits, is_vip, paid_at FROM payments WHERE telegram_id = ? AND status = 'paid' ORDER BY paid_at DESC LIMIT 20").bind(String(user.id)).all();
    return json({ ok: true, purchases: result.results || [] }, 200, headers);
   }
   if (url.pathname === "/api/redeem" && request.method === "POST") {
    const auth = request.headers.get("Authorization") || "";
    const user = await validateInitData(auth.startsWith("tma ") ? auth.slice(4) : "", env.BOT_TOKEN);
    if (!user) return json({ error: "Проверка Telegram не пройдена" }, 401, headers);
    const { order_id } = await request.json();
    const row = await env.DB.prepare("SELECT order_id, status FROM payments WHERE order_id = ? AND telegram_id = ?").bind(order_id, String(user.id)).first();
    if (!row || row.status !== "paid") return json({ error: "Платёж ещё не подтверждён. Подожди несколько секунд и нажми «Проверить оплату»." }, 409, headers);
    const wallet = await env.DB.prepare("SELECT credits, is_vip FROM wallets WHERE telegram_id = ?").bind(String(user.id)).first();
    const isOwner = String(user.id) === OWNER_TELEGRAM_ID;
    const auto = isOwner ? true : !!(await env.DB.prepare("SELECT 1 AS owned FROM payments WHERE telegram_id = ? AND product = 'autoclicker' AND status = 'paid' AND credited = 1 LIMIT 1").bind(String(user.id)).first());
    return json({ ok: true, balance: wallet?.credits || 0, vip: !!wallet?.is_vip, autoClicker: auto, isOwner }, 200, headers);
   }
   if (url.pathname === "/telegram/webhook" && request.method === "POST") {
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return json({ error: "Forbidden" }, 403);
    const update = await request.json();
    if (update.pre_checkout_query) {
      const q = update.pre_checkout_query;
      const p = (() => { try { return JSON.parse(q.invoice_payload); } catch { return null; } })();
      const row = p && await env.DB.prepare("SELECT order_id, telegram_id, stars, status FROM payments WHERE order_id = ?").bind(p.order_id).first();
      const valid = row && row.telegram_id === String(q.from.id) && row.stars === q.total_amount && row.status === "pending";
      await telegram(env, "answerPreCheckoutQuery", { pre_checkout_query_id: q.id, ok: !!valid, ...(valid ? {} : { error_message: "Счёт недействителен. Создай новый." }) });
    }
    if (update.message && update.message.successful_payment) {
      const pmt = update.message.successful_payment;
      let p; try { p = JSON.parse(pmt.invoice_payload); } catch { p = null; }
      if (p) await env.DB.batch([
        env.DB.prepare("UPDATE payments SET status = 'paid', telegram_charge_id = ?, paid_at = ? WHERE order_id = ? AND telegram_id = ? AND stars = ? AND status = 'pending'")
          .bind(pmt.telegram_payment_charge_id, Date.now(), p.order_id, String(update.message.from.id), pmt.total_amount),
        env.DB.prepare("INSERT INTO wallets (telegram_id, credits, is_vip) SELECT telegram_id, credits, is_vip FROM payments WHERE order_id = ? AND status = 'paid' AND credited = 0 ON CONFLICT(telegram_id) DO UPDATE SET credits = wallets.credits + excluded.credits, is_vip = MAX(wallets.is_vip, excluded.is_vip)")
          .bind(p.order_id),
        env.DB.prepare("UPDATE payments SET credited = 1 WHERE order_id = ? AND status = 'paid' AND credited = 0").bind(p.order_id)
      ]);
    }
    if (update.message && update.message.text && !update.message.successful_payment) {
      const msg = update.message, chatId = msg.chat.id, userId = String(msg.from.id);
      const command = msg.text.trim().split(/\s+/)[0].split("@")[0].toLowerCase();
      const gameUrl = "https://fixartzz.github.io/resto-game/";
      const keyboard = { inline_keyboard: [[{ text: "🎮 ОТКРЫТЬ ИГРУ", web_app: { url: gameUrl } }]] };
      const send = (text, reply_markup = keyboard) => telegram(env, "sendMessage", { chat_id: chatId, text, reply_markup, parse_mode: "HTML" });
      if (["/start", "/game", "/profile", "/balance", "/donate", "/help"].includes(command)) {
        if (command === "/start" || command === "/game") {
          await send(command === "/start"
            ? "🍳 <b>Добро пожаловать в СМЕНА: LEGACY!</b>\n\nПострой свою ресторанную империю: принимай заказы, улучшай кухню, зарабатывай и стань легендой!\n\nТвоя смена начинается прямо сейчас."
            : "🎮 <b>СМЕНА: LEGACY</b>\nНажми кнопку ниже, чтобы открыть ресторан.");
        } else if (command === "/profile") {
          const wallet = await env.DB.prepare("SELECT credits, is_vip FROM wallets WHERE telegram_id = ?").bind(userId).first();
          const orders = await env.DB.prepare("SELECT COUNT(*) AS total FROM payments WHERE telegram_id = ? AND status = 'paid'").bind(userId).first();
          await send("👤 <b>ПРОФИЛЬ ВЛАДЕЛЬЦА</b>\n\n⭐ Telegram ID: <code>" + userId + "</code>\n💰 Игровой баланс: <b>" + Number(wallet?.credits || 0).toLocaleString("ru-RU") + " ₽</b>\n👑 VIP: <b>" + (wallet?.is_vip ? "Активен" : "Не активен") + "</b>\n🧾 Покупок: <b>" + Number(orders?.total || 0) + "</b>");
        } else if (command === "/balance") {
          const wallet = await env.DB.prepare("SELECT credits, is_vip FROM wallets WHERE telegram_id = ?").bind(userId).first();
          await send("💰 <b>ТВОЙ БАЛАНС</b>\n\nИгровые деньги: <b>" + Number(wallet?.credits || 0).toLocaleString("ru-RU") + " ₽</b>\nVIP: <b>" + (wallet?.is_vip ? "Активен 👑" : "Не активен") + "</b>");
        } else if (command === "/donate") {
          await send("⭐ <b>ПОДДЕРЖАТЬ СМЕНА: LEGACY</b>\n\nПоддержи развитие игры и получи игровые бонусы. Все покупки добровольные. Открой игру и перейди во вкладку «Донат».");
        } else if (command === "/help") {
          await send("❓ <b>ПОМОЩЬ ПО ИГРЕ</b>\n\n/game — открыть игру\n/profile — профиль владельца\n/balance — игровой баланс\n/donate — поддержать игру\n/start — главное меню\n/help — список команд");
        }
      }
    }
    return json({ ok: true });
   }
   return json({ error: "Not found" }, 404, headers);
  } catch (e) { return json({ error: e.message || "Server error" }, 500, headers); }
 }
};
