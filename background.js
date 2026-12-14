"use strict";

// 快速切換已儲存的 Muse 帳號：
// - Alt+Shift+M 輪切到下一個
// - 頁面右下角浮動按鈕：滑鼠移過去浮出帳號清單，點名字直接切換；
//   直接點按鈕本身則輪切到下一個。
//
// 快照自動更新：muse.ai 會不定期更換登入 Cookie（hatch_sess），
// 背景監聽到更換時，自動把目前帳號的快照更新成最新狀態，
// 切換時就不會因為快照過期被安全檢查擋下。
// 保護仍在：使用者自己登出（Cookie 被明確移除）時暫停自動更新，
// 之後手動登入別的帳號不會被誤存進目前帳號的快照；
// 目前登入未儲存、或暫停自動更新期間狀態對不上快照時，中止切換。
// 不發出任何網路請求。

const MUSE_ORIGINS = ["https://muse.ai", "https://www.muse.ai"];

async function getMuseCookies() {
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

async function loadState() {
  return chrome.storage.local.get({
    accounts: [],
    activeId: null,
    autoUpdatePaused: false,
    switchingUntil: 0,
  });
}

async function clearMuseLogin() {
  const cookies = await getMuseCookies();
  await Promise.all(cookies.map((c) => {
    const details = { url: cookieUrl(c), name: c.name, storeId: c.storeId };
    if (c.partitionKey) details.partitionKey = c.partitionKey;
    return chrome.cookies.remove(details).catch(() => null);
  }));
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

async function openOrReloadMuse(senderTabId) {
  const tabs = await chrome.tabs.query({ url: ["https://muse.ai/*", "https://*.muse.ai/*"] });
  if (tabs.length > 0) {
    // 其他 muse.ai 分頁都重新整理；發起切換的那一頁不由 background
    // 重整，改由頁面自己在收到成功回覆後重整。否則 background 先
    // 重整發起頁，回覆訊息會遺失，頁面誤判切換失敗跳警告，
    // 但其實已經切換成功（no-response 警告的成因）。
    const others = tabs.filter((t) => t.id !== senderTabId);
    await Promise.all(others.map((t) => chrome.tabs.reload(t.id).catch(() => null)));
    const focus = tabs.find((t) => t.id === senderTabId) || tabs[0];
    await chrome.tabs.update(focus.id, { active: true }).catch(() => null);
    if (focus.windowId != null) {
      await chrome.windows.update(focus.windowId, { focused: true }).catch(() => null);
    }
  } else {
    await chrome.tabs.create({ url: "https://muse.ai/" });
  }
}

async function setBadge(text) {
  await chrome.action.setBadgeText({ text }).catch(() => null);
  if (text) {
    await chrome.action.setBadgeBackgroundColor({ color: text === "!" ? "#c0392b" : "#2563eb" }).catch(() => null);
  }
}

// 把目前瀏覽器裡的登入狀態寫回 activeId 帳號的快照。
async function refreshActiveSnapshot(state, cookies) {
  const active = state.accounts.find((a) => a.id === state.activeId);
  if (!active || cookies.length === 0) return false;
  active.cookies = cookies.map(serializeCookie);
  active.fingerprint = await fingerprint(cookies);
  active.savedAt = Date.now();
  await chrome.storage.local.set({ accounts: state.accounts });
  return true;
}

let switching = false;

// targetId 為 null 時輪切到下一個；有值時直接切到該帳號。
async function switchAccount(targetId, senderTabId) {
  if (switching) return { ok: false, reason: "busy" };
  switching = true;
  try {
    const state = await loadState();
    const { accounts, activeId } = state;
    if (!Array.isArray(accounts) || accounts.length < 2) {
      await setBadge("!");
      return { ok: false, reason: "need-two-accounts" };
    }

    const cookies = await getMuseCookies();
    const fp = await fingerprint(cookies);
    let currentIndex = fp ? accounts.findIndex((a) => a.fingerprint === fp) : -1;

    if (currentIndex < 0 && cookies.length > 0) {
      const activeIndex = accounts.findIndex((a) => a.id === activeId);
      if (activeIndex >= 0 && !state.autoUpdatePaused) {
        // 網站換了新 Cookie、快照還沒跟上：自動更新目前帳號快照後繼續。
        await refreshActiveSnapshot(state, cookies);
        currentIndex = activeIndex;
      } else {
        // 未儲存的帳號，或使用者曾手動登出後又登入別人：中止保護。
        await setBadge("!");
        return { ok: false, reason: "snapshot-mismatch" };
      }
    }
    if (currentIndex < 0) {
      currentIndex = accounts.findIndex((a) => a.id === activeId);
    }

    let targetIndex;
    if (targetId) {
      targetIndex = accounts.findIndex((a) => a.id === targetId);
      if (targetIndex < 0) return { ok: false, reason: "unknown-account" };
      if (targetIndex === currentIndex) {
        return { ok: true, name: accounts[targetIndex].name, index: targetIndex + 1, already: true };
      }
    } else {
      targetIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % accounts.length;
    }
    const target = accounts[targetIndex];

    // 切換期間的 Cookie 移除／還原不要觸發自動更新與登出偵測。
    await chrome.storage.local.set({ switchingUntil: Date.now() + 15000 });
    await clearMuseLogin();
    const failed = await restoreCookies(target.cookies);
    await chrome.storage.local.set({
      accounts,
      activeId: target.id,
      autoUpdatePaused: false,
      switchingUntil: Date.now() + 5000,
    });
    await openOrReloadMuse(senderTabId);
    await setBadge(failed > 0 ? "!" : String(targetIndex + 1));
    return { ok: failed === 0, name: target.name, index: targetIndex + 1 };
  } finally {
    switching = false;
  }
}

// 快照自動更新：監聽 muse.ai 登入 Cookie 的變化。
let refreshTimer = null;
chrome.cookies.onChanged.addListener(async (change) => {
  const { cookie, removed, cause } = change;
  if (cookie.name !== "hatch_sess") return;
  if (!/(^|\.)muse\.ai$/.test(cookie.domain.replace(/^\./, ""))) return;

  const state = await loadState();
  if (Date.now() < (state.switchingUntil || 0)) return; // 插件自己切換中
  if (!state.activeId) return;

  if (removed) {
    // 使用者自己登出（明確移除）→ 暫停自動更新，避免之後手動
    // 登入別的帳號被誤存進目前帳號快照。網站換 Cookie 的覆蓋
    // 移除 cause 是 "overwrite"，不算登出。
    if (cause === "explicit") {
      await chrome.storage.local.set({ autoUpdatePaused: true });
    }
    return;
  }

  if (state.autoUpdatePaused) return;
  // 網站換了新 Cookie：稍等其他 Cookie 一起更新完，再整份存回快照。
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const fresh = await loadState();
    if (!fresh.activeId || fresh.autoUpdatePaused) return;
    if (Date.now() < (fresh.switchingUntil || 0)) return;
    const cookies = await getMuseCookies();
    await refreshActiveSnapshot(fresh, cookies);
  }, 800);
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "cycle-next-account") switchAccount(null);
});

// 頁面浮動按鈕與帳號選單（content.js）走這裡。
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;
  const senderTabId = sender && sender.tab ? sender.tab.id : null;
  if (message.type === "cycle-next-account") {
    switchAccount(null, senderTabId).then(sendResponse);
    return true;
  }
  if (message.type === "switch-to-account" && message.accountId) {
    switchAccount(message.accountId, senderTabId).then(sendResponse);
    return true;
  }
  return false;
});
