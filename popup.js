"use strict";

// 簡易版 Muse 帳號切換：只處理 muse.ai 的 Cookie。
// 不發出任何網路請求，快照只存在 chrome.storage.local。

const MUSE_ORIGINS = ["https://muse.ai", "https://www.muse.ai"];
const $ = (id) => document.getElementById(id);

let accounts = [];   // [{id, name, cookies, fingerprint, savedAt}]
let activeId = null; // 目前推定登入中的帳號 id
let autoUpdatePaused = false; // 使用者手動登出後暫停快照自動更新
let switchingUntil = 0;       // 插件自己切換期間，背景不要誤判登出

function setStatus(text) {
  $("status").textContent = text;
}

async function loadState() {
  const data = await chrome.storage.local.get({
    accounts: [], activeId: null, autoUpdatePaused: false, switchingUntil: 0,
  });
  accounts = data.accounts;
  activeId = data.activeId;
  autoUpdatePaused = data.autoUpdatePaused;
  switchingUntil = data.switchingUntil;
}

async function saveState() {
  await chrome.storage.local.set({ accounts, activeId, autoUpdatePaused, switchingUntil });
}

async function getMuseCookies() {
  // domain 查詢會包含 muse.ai 與其子網域的 Cookie
  return chrome.cookies.getAll({ domain: "muse.ai" });
}

function serializeCookie(c) {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain,
    hostOnly: c.hostOnly,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
    session: c.session,
    expirationDate: c.expirationDate || null,
    storeId: c.storeId,
    partitionKey: c.partitionKey || null,
  };
}

function cookieUrl(c) {
  const host = c.domain.replace(/^\./, "");
  return `https://${host}${c.path || "/"}`;
}

async function fingerprint(cookies) {
  const sess = cookies.find((c) => c.name === "hatch_sess");
  if (!sess) return null;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sess.value));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function snapshotCurrent() {
  const cookies = await getMuseCookies();
  return { cookies: cookies.map(serializeCookie), fingerprint: await fingerprint(cookies) };
}

async function clearMuseLogin() {
  const cookies = await getMuseCookies();
  await Promise.all(cookies.map((c) => {
    const details = { url: cookieUrl(c), name: c.name, storeId: c.storeId };
    if (c.partitionKey) details.partitionKey = c.partitionKey;
    return chrome.cookies.remove(details).catch(() => null);
  }));
  // 清掉上一個帳號的 localStorage 與快取，避免畫面殘留舊帳號資料。
  // 不清 IndexedDB（可能含裝置驗證資料，清了可能被要求重新登入）。
  await chrome.browsingData.remove(
    { origins: MUSE_ORIGINS },
    { localStorage: true, cacheStorage: true }
  ).catch(() => null);
}

async function restoreCookies(saved) {
  let failed = 0;
  for (const c of saved) {
    const details = {
      url: cookieUrl(c),
      name: c.name,
      value: c.value,
      path: c.path || "/",
      secure: c.secure,
      httpOnly: c.httpOnly,
      storeId: c.storeId,
    };
    if (!c.hostOnly) details.domain = c.domain;
    if (c.sameSite && c.sameSite !== "unspecified") details.sameSite = c.sameSite;
    if (!c.session && c.expirationDate) details.expirationDate = c.expirationDate;
    if (c.partitionKey) details.partitionKey = c.partitionKey;
    const result = await chrome.cookies.set(details).catch(() => null);
    if (!result) failed += 1;
  }
  return failed;
}

async function openOrReloadMuse() {
  const tabs = await chrome.tabs.query({ url: ["https://muse.ai/*", "https://*.muse.ai/*"] });
  if (tabs.length > 0) {
    await chrome.tabs.reload(tabs[0].id);
    await chrome.tabs.update(tabs[0].id, { active: true });
    if (tabs[0].windowId != null) {
      await chrome.windows.update(tabs[0].windowId, { focused: true }).catch(() => null);
    }
  } else {
    await chrome.tabs.create({ url: "https://muse.ai/" });
  }
}

// 切換／登出前，保護目前登入狀態不被默默清掉。
// 回傳 false 表示使用者取消。
async function guardCurrentLogin() {
  const current = await snapshotCurrent();
  if (current.cookies.length === 0) return true;

  const active = accounts.find((a) => a.id === activeId);
  if (active) {
    if (current.fingerprint && current.fingerprint === active.fingerprint) return true;
    if (!autoUpdatePaused) {
      // 網站換了新 Cookie：自動更新目前帳號快照，不用再跳確認。
      active.cookies = current.cookies;
      active.fingerprint = current.fingerprint;
      active.savedAt = Date.now();
      await saveState();
      return true;
    }
    const ok = confirm(
      `目前登入狀態和「${active.name}」的快照不一致（可能 Cookie 已更新，或你手動換了帳號）。\n\n` +
      `按「確定」：先把目前狀態更新進「${active.name}」快照，再繼續。\n` +
      `按「取消」：停止操作，你可以先用「儲存目前帳號」另存一個名稱。`
    );
    if (!ok) return false;
    active.cookies = current.cookies;
    active.fingerprint = current.fingerprint;
    active.savedAt = Date.now();
    autoUpdatePaused = false;
    await saveState();
    return true;
  }

  const known = current.fingerprint && accounts.some((a) => a.fingerprint === current.fingerprint);
  if (known) return true;
  return confirm("目前登入的帳號還沒儲存，切換後這個登入狀態會被清掉。確定要繼續嗎？");
}

async function render() {
  const current = await snapshotCurrent();
  const currentAccount = current.fingerprint
    ? accounts.find((a) => a.fingerprint === current.fingerprint)
    : null;

  if (current.cookies.length === 0) {
    setStatus("目前未登入 muse.ai");
  } else if (currentAccount) {
    setStatus(`目前帳號：${currentAccount.name}（快照自動更新：${autoUpdatePaused ? "暫停" : "開"}）`);
  } else {
    const active = accounts.find((a) => a.id === activeId);
    setStatus(active ? `目前推定為「${active.name}」（快照會自動更新）` : "目前帳號尚未儲存");
  }

  // 圖示角標顯示目前是清單第幾個帳號，與 Alt+Shift+M 輪切一致。
  const currentIndex = currentAccount ? accounts.findIndex((a) => a.id === currentAccount.id) : -1;
  chrome.action.setBadgeText({ text: currentIndex >= 0 ? String(currentIndex + 1) : "" }).catch(() => null);

  const list = $("list");
  list.textContent = "";
  if (accounts.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "還沒有儲存的帳號。先登入 muse.ai，再按「儲存目前帳號」。";
    list.appendChild(li);
    return;
  }

  for (const account of accounts) {
    const li = document.createElement("li");
    if (currentAccount && currentAccount.id === account.id) li.className = "current";

    const info = document.createElement("div");
    info.className = "info";
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = account.name;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `儲存於 ${new Date(account.savedAt).toLocaleString("zh-TW")}`;
    info.append(name, meta);

    const switchBtn = document.createElement("button");
    switchBtn.textContent = "切換";
    switchBtn.disabled = Boolean(currentAccount && currentAccount.id === account.id);
    switchBtn.addEventListener("click", () => switchTo(account));

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "danger";
    deleteBtn.textContent = "刪除";
    deleteBtn.addEventListener("click", async () => {
      if (!confirm(`刪除「${account.name}」的快照？這不會登出目前帳號。`)) return;
      accounts = accounts.filter((a) => a.id !== account.id);
      if (activeId === account.id) activeId = null;
      await saveState();
      render();
    });

    li.append(info, switchBtn, deleteBtn);
    list.appendChild(li);
  }
}

async function switchTo(target) {
  if (!(await guardCurrentLogin())) return;
  setStatus(`切換到「${target.name}」中…`);
  switchingUntil = Date.now() + 15000;
  await saveState();
  await clearMuseLogin();
  const failed = await restoreCookies(target.cookies);
  activeId = target.id;
  autoUpdatePaused = false;
  switchingUntil = Date.now() + 5000;
  await saveState();
  await openOrReloadMuse();
  if (failed > 0) {
    alert(`有 ${failed} 個 Cookie 還原失敗，可能需要重新登入「${target.name}」，登入後按「更新目前帳號快照」。`);
  }
  render();
}

$("save").addEventListener("click", async () => {
  const current = await snapshotCurrent();
  if (current.cookies.length === 0) {
    alert("目前沒有 muse.ai 登入狀態。請先登入 muse.ai 再儲存。");
    return;
  }
  const name = $("name").value.trim() || `帳號 ${accounts.length + 1}`;
  const existing = accounts.find((a) => a.name === name);
  if (existing) {
    if (!confirm(`「${name}」已存在，要用目前登入狀態覆蓋它的快照嗎？`)) return;
    existing.cookies = current.cookies;
    existing.fingerprint = current.fingerprint;
    existing.savedAt = Date.now();
    activeId = existing.id;
  } else {
    const account = {
      id: crypto.randomUUID(),
      name,
      cookies: current.cookies,
      fingerprint: current.fingerprint,
      savedAt: Date.now(),
    };
    accounts.push(account);
    activeId = account.id;
  }
  $("name").value = "";
  autoUpdatePaused = false;
  await saveState();
  render();
});

$("update").addEventListener("click", async () => {
  const active = accounts.find((a) => a.id === activeId);
  if (!active) {
    alert("還不知道目前是哪個帳號。請先用「儲存目前帳號」存一次。");
    return;
  }
  const current = await snapshotCurrent();
  if (current.cookies.length === 0) {
    alert("目前沒有 muse.ai 登入狀態，無法更新。");
    return;
  }
  if (!confirm(`把目前登入狀態更新進「${active.name}」的快照？請確認你現在登入的正是這個帳號。`)) return;
  active.cookies = current.cookies;
  active.fingerprint = current.fingerprint;
  active.savedAt = Date.now();
  autoUpdatePaused = false;
  await saveState();
  render();
});

$("loginAnother").addEventListener("click", async () => {
  if (!(await guardCurrentLogin())) return;
  switchingUntil = Date.now() + 15000;
  await saveState();
  await clearMuseLogin();
  activeId = null;
  autoUpdatePaused = true;
  switchingUntil = Date.now() + 5000;
  await saveState();
  await openOrReloadMuse();
  render();
});

$("version").textContent = "v" + chrome.runtime.getManifest().version;
loadState().then(render);
