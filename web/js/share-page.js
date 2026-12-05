// share-page.js — share button on the static tile and MdB pages (pipeline/07_build_site.py).
// Shares the page link; the link preview of the page shows the tile image.
import { SHARE_ICON, SHARE_STATUS, share } from "./share.js";

const btn = document.getElementById("page-share");
if (btn) {
  btn.innerHTML = SHARE_ICON;
  btn.hidden = false;
  const url = document.querySelector('link[rel="canonical"]')?.href ?? location.href;
  btn.addEventListener("click", () => {
    share({ title: document.title, text: btn.dataset.text, url }).then((result) => {
      const el = document.getElementById("page-status");
      el.textContent = SHARE_STATUS[result] ?? "";
      setTimeout(() => (el.textContent = ""), 4000);
    });
  });
}
