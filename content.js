"use strict";

// 在 muse.ai 頁面右下角加一個固定的「切換帳號」浮動按鈕。
// Chrome 已安裝的 PWA 視窗不能釘選插件圖示，但頁面內容可以，
// 所以把按鈕做進頁面裡，PWA 和一般分頁都能用。
// - 滑鼠移到按鈕上：浮出帳號清單，點名字直接切到該帳號
//   （帳號再多也不用一個一個輪切）。
// - 直接點按鈕本身：輪切到下一個帳號。
// 安全檢查在 background：目前登入未儲存或狀態不明時中止，
// 不默默清掉登入狀態。

(function () {
  if (window.__museSwitcherButton) return;
  window.__museSwitcherButton = true;

  const wrap = document.createElement("div");
  wrap.style.cssText = [
    "position:fixed",
    "right:16px",
    "bottom:96px",
    "z-index:2147483647",
    "display:flex",
    "flex-direction:column",
    "align-items:flex-end",
    "gap:8px",
    "font-family:inherit",
  ].join(";");

  const menu = document.createElement("div");
  menu.style.cssText = [
    "display:none",
    "flex-direction:column",
    "min-width:180px",
    "max-height:60vh",
    "overflow-y:auto",
    "padding:6px",
    "border-radius:14px",
    "background:#111827",
    "box-shadow:0 6px 24px rgba(0,0,0,.45)",
  ].join(";");

  const btn = document.createElement("button");
  btn.type = "button";
  btn.title = "滑鼠移上來選帳號；直接點則切到下一個（Alt+Shift+M 也可以）";
  btn.style.cssText = [
    "padding:8px 14px",
    "border:none",
    "border-radius:999px",
    "background:#2563eb",
    "color:#fff",
    "font-size:13px",
    "font-family:inherit",
    "box-shadow:0 2px 10px rgba(0,0,0,.35)",
    "cursor:pointer",
    "opacity:.92",
  ].join(";");

  wrap.append(menu, btn);

  let accounts = [];
  let activeId = null;
  let busy = false;
  let hideTimer = null;

  function accountButton(account, index) {
    const isCurrent = account.id === activeId;
    const item = document.createElement("button");
    item.type = "button";
    item.textContent = `${isCurrent ? "✓ " : ""}${index + 1}. ${account.name}`;
    item.disabled = isCurrent || busy;
    item.style.cssText = [
      "padding:9px 12px",
      "border:none",
      "border-radius:9px",
      `background:${isCurrent ? "#1d4ed8" : "transparent"}`,
      "color:#fff",
      "font-size:14px",
      "font-family:inherit",
      "text-align:left",
      `cursor:${isCurrent ? "default" : "pointer"}`,
      `opacity:${isCurrent ? "1" : ".92"}`,
      "white-space:nowrap",
    ].join(";");
    if (!isCurrent) {
      item.addEventListener("mouseenter", () => { item.style.background = "#374151"; });
      item.addEventListener("mouseleave", () => { item.style.background = "transparent"; });
      item.addEventListener("pointerdown", (e) => { e.preventDefault(); doSwitch({ type: "switch-to-account", accountId: account.id }); });
    }
    return item;
  }

  function render() {
    const idx = accounts.findIndex((a) => a.id === activeId);
    btn.textContent = idx >= 0 ? `切換帳號（目前：${accounts[idx].name}）` : "切換帳號";
    // 選單浮出期間不重建項目：快照自動更新寫入 storage 會頻繁觸發
    // refresh，若把使用者正要點的項目換掉，click 事件就會遺失，
    // 表現為「輪切可以、指定切換沒反應」。選單內容在滑鼠移入時
    // 已更新過，移出後下次移入再重建即可。
    if (menu.style.display === "flex") return;
    menu.textContent = "";
    if (accounts.length === 0) {
      const empty = document.createElement("div");
      empty.textContent = "還沒有儲存的帳號，請點右上角插件圖示先儲存";
      empty.style.cssText = "padding:9px 12px;color:#d1d5db;font-size:13px;white-space:nowrap";
      menu.appendChild(empty);
    } else {
      accounts.forEach((account, i) => menu.appendChild(accountButton(account, i)));
    }
    const footer = document.createElement("div");
    footer.textContent = "Muse 帳號切換 v" + chrome.runtime.getManifest().version;
    footer.style.cssText = "padding:6px 12px 2px;color:#9ca3af;font-size:11px;white-space:nowrap";
    menu.appendChild(footer);
  }

  async function refresh() {
    try {
      const data = await chrome.storage.local.get({ accounts: [], activeId: null });
      accounts = data.accounts;
      activeId = data.activeId;
    } catch (e) {
      accounts = [];
      activeId = null;
    }
    render();
  }

  async function doSwitch(message) {
    if (busy) return;
    busy = true;
    const original = btn.textContent;
    btn.textContent = "切換中…";
    menu.style.display = "none";
    try {
      const res = await chrome.runtime.sendMessage(message);
      if (!res) {
        // 沒收到回覆多半是頁面重整讓訊息遺失、切換其實已成功，
        // 直接重新整理確認新帳號，不跳警告嚇使用者。
        btn.textContent = "已切換，重新整理中…";
        setTimeout(() => location.reload(), 250);
        return;
      }
      if (res.ok) {
        btn.textContent = `已切換：${res.name}`;
        // 保險：自己也重新整理一次，確保眼前這頁真的換成新帳號，
        // 不依賴 background 有沒有重整到正確的分頁。
        if (!res.already) setTimeout(() => location.reload(), 250);
      } else {
        btn.textContent = original;
        alert(
          "切換中止：目前登入狀態還沒儲存，或與快照不一致。\n" +
            "請點右上角插件圖示，先儲存或更新目前帳號快照，再切換。\n" +
            "（原因代碼：" + ((res && res.reason) || "no-response") + "，v" +
            chrome.runtime.getManifest().version + "）"
        );
      }
    } catch (e) {
      btn.textContent = original;
      alert("切換失敗：插件可能剛更新，請重新整理頁面再試。");
    } finally {
      busy = false;
      refresh();
    }
  }

  btn.addEventListener("click", () => doSwitch({ type: "cycle-next-account" }));

  wrap.addEventListener("mouseenter", async () => {
    clearTimeout(hideTimer);
    menu.style.display = "none";
    await refresh();
    menu.style.display = "flex";
  });
  wrap.addEventListener("mouseleave", () => {
    // 稍等一下再收起，滑鼠移動時比較不會閃爍消失。
    hideTimer = setTimeout(() => { menu.style.display = "none"; }, 250);
  });
  wrap.addEventListener("focusin", async () => {
    clearTimeout(hideTimer);
    menu.style.display = "none";
    await refresh();
    menu.style.display = "flex";
  });
  wrap.addEventListener("focusout", () => {
    hideTimer = setTimeout(() => { menu.style.display = "none"; }, 250);
  });

  function mount() {
    if (!document.body) return;
    if (!wrap.isConnected) document.body.appendChild(wrap);
  }

  mount();
  refresh();
  // SPA 換頁可能清掉 body 內容，定期確認按鈕還在。
  setInterval(mount, 3000);
  chrome.storage.onChanged.addListener(refresh);
})();
