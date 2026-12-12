"use strict";

// Alt+Shift+M 一鍵輪切到下一個已儲存帳號。
// 安全原則與 popup 相同：目前登入狀態若未儲存、或與快照不一致，
// 絕不默默清掉。快捷鍵沒有確認對話框可用，所以直接中止並在圖示上
// 顯示「!」，請使用者打開 popup 處理一次（更新快照或另存新名稱）。
// 不發出任何網路請求。

const MUSE_ORIGINS = ["https://muse.ai", "https://www.muse.ai"];

async function getMuseCookies() {
  return chrome.cookies.getAll({ domain: "muse.ai" });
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

async function setBadge(text) {
  await chrome.action.setBadgeText({ text }).catch(() => null);
  if (text) {
    await chrome.action.setBadgeBackgroundColor({ color: text === "!" ? "#c0392b" : "#2563eb" }).catch(() => null);
  }
}

let switching = false;

async function cycleNextAccount() {
  if (switching) return { ok: false, reason: "busy" };
  switching = true;
  try {
    const { accounts, activeId } = await chrome.storage.local.get({ accounts: [], activeId: null });
    if (!Array.isArray(accounts) || accounts.length < 2) {
      await setBadge("!");
      return { ok: false, reason: "need-two-accounts" };
    }

    const cookies = await getMuseCookies();
    const fp = await fingerprint(cookies);
    let currentIndex = fp ? accounts.findIndex((a) => a.fingerprint === fp) : -1;

    if (currentIndex < 0 && cookies.length > 0) {
      // 有登入狀態但對不上任何快照：可能是 Cookie 已更新，
      // 也可能是手動換了未儲存的帳號。中止，請打開 popup 確認。
      await setBadge("!");
      return { ok: false, reason: "snapshot-mismatch" };
    }
    if (currentIndex < 0) {
      currentIndex = accounts.findIndex((a) => a.id === activeId);
    }

    const nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % accounts.length;
    const target = accounts[nextIndex];

    await clearMuseLogin();
    const failed = await restoreCookies(target.cookies);
    await chrome.storage.local.set({ accounts, activeId: target.id });
    await openOrReloadMuse();
    // 圖示角標顯示目前是清單第幾個帳號（1 起算），失敗則顯示「!」。
    await setBadge(failed > 0 ? "!" : String(nextIndex + 1));
    return { ok: failed === 0, name: target.name, index: nextIndex + 1 };
  } finally {
    switching = false;
  }
}

chrome.commands.onCommand.addListener((command) => {
  if (command === "cycle-next-account") cycleNextAccount();
});

// 頁面浮動按鈕（content.js）點擊時走這裡。
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "cycle-next-account") {
    cycleNextAccount().then(sendResponse);
    return true; // 非同步回覆
  }
  return false;
});
