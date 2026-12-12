"use strict";

// 在 muse.ai 頁面右下角加一個固定的「切換帳號」按鈕。
// Chrome 已安裝的 PWA 視窗不能釘選插件圖示，但頁面內容可以，
// 所以把按鈕做進頁面裡，PWA 和一般分頁都能一鍵切換。
// 點擊後請 background 輪切到下一個帳號；安全檢查同快捷鍵，
// 目前登入未儲存或與快照不一致時中止，不默默清掉登入狀態。

(function () {
  if (window.__museSwitcherButton) return;
  window.__museSwitcherButton = true;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.title = "切換到下一個 Muse 帳號（Alt+Shift+M 也可以）";
  btn.style.cssText = [
    "position:fixed",
    "right:16px",
    "bottom:96px",
    "z-index:2147483647",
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

  async function refreshLabel() {
    try {
      const { accounts, activeId } = await chrome.storage.local.get({
        accounts: [],
        activeId: null,
      });
      const idx = accounts.findIndex((a) => a.id === activeId);
      btn.textContent =
        idx >= 0 ? `切換帳號（目前：${accounts[idx].name}）` : "切換帳號";
    } catch (e) {
      btn.textContent = "切換帳號";
    }
  }

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = "切換中…";
    try {
      const res = await chrome.runtime.sendMessage({ type: "cycle-next-account" });
      if (res && res.ok) {
        btn.textContent = `已切換：${res.name}`;
        // background 已重新整理分頁，標籤會隨頁面重載更新。
      } else {
        btn.textContent = original;
        alert(
          "切換中止：目前登入狀態還沒儲存，或與快照不一致。\n" +
            "請點右上角插件圖示，先儲存或更新目前帳號快照，再切換。"
        );
      }
    } catch (e) {
      btn.textContent = original;
      alert("切換失敗：插件可能剛更新，請重新整理頁面再試。");
    } finally {
      btn.disabled = false;
      refreshLabel();
    }
  });

  function mount() {
    if (!document.body) return;
    if (!btn.isConnected) document.body.appendChild(btn);
    refreshLabel();
  }

  mount();
  // SPA 換頁可能清掉 body 內容，定期確認按鈕還在。
  setInterval(mount, 3000);
  chrome.storage.onChanged.addListener(refreshLabel);
})();
