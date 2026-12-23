// share.js — share icon and share logic for the dashboard and the static tile pages.
//
// Order of attempts (navigator.share must run synchronously inside the click, otherwise
// Safari/iOS rejects it for lack of a user gesture, so callers pass a ready file):
//   1. image + text (+ link in the text) where the system share sheet accepts files (mobile)
//   2. text + link via the share sheet (desktop Safari, Chrome on Windows/ChromeOS, Android)
//   3. copy text + link to the clipboard (Firefox, Chrome on Linux)

// three connected nodes: the common, platform-neutral share symbol
export const SHARE_ICON = `<svg class="share-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"
  fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>
  <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>`;

// Returns a promise of "shared" | "cancelled" | "copied" | "failed".
export function share({ title, text, url, file }) {
  const full = url ? `${text}\n${url}` : text;
  if (file && navigator.canShare?.({ files: [file] })) {
    return attempt(navigator.share({ files: [file], title, text: full }), full);
  }
  if (navigator.share) return attempt(navigator.share({ title, text, url }), full);
  return copy(full);
}

async function attempt(promise, fallbackText) {
  try {
    await promise;
    return "shared";
  } catch (e) {
    if (e?.name === "AbortError") return "cancelled";
    return copy(fallbackText);
  }
}

export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch {
    // navigator.clipboard needs https (missing on a LAN preview over http): the old way still works there
    return legacyCopy(text) ? "copied" : "failed";
  }
}

function legacyCopy(text) {
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { /* not supported */ }
  ta.remove();
  return ok;
}

// project mailbox for feedback and error reports (also in impressum.html)
export const CONTACT = "kontakt@parlstats.de";
export const reportHref = (subject, body) =>
  `mailto:${CONTACT}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

export const SHARE_STATUS = {
  copied: "Text und Link kopiert – zum Einfügen bereit.",
  failed: "Kopieren nicht möglich – bitte Text markieren und kopieren.",
};
