// Self-hosted Umami (stats.enwise.app). The tracker is loaded from the root
// layout; this module holds the client-side helpers and the URL-redaction
// hook it runs before every send.
//
// PRIVACY: never pass emails, names, amounts, invoice numbers, slugs, wallet
// addresses, tx hashes or tokens as event props. Props should be low-cardinality
// labels ("hero", "github", "base").

export const UMAMI_SRC = "https://stats.enwise.app/m.js";
export const UMAMI_WEBSITE_ID = "5fbc94ca-cb01-43e3-93ec-47490bd497dc";
export const UMAMI_DOMAINS = "enwise.app";
export const UMAMI_BEFORE_SEND = "enwiseUmamiBeforeSend";

type EventProps = Record<string, string | number | boolean>;

declare global {
  interface Window {
    umami?: { track: (event: string, props?: EventProps) => void };
  }
}

/** Fire a custom Umami event. No-op on the server, when the tracker hasn't
 *  loaded (blocked, dev host) or if it throws. */
export function track(event: string, props?: EventProps): void {
  if (typeof window === "undefined") return;
  try {
    window.umami?.track(event, props);
  } catch {
    // analytics must never break the page
  }
}

/**
 * Inline script defining the global `data-before-send` hook. It must run
 * before the tracker, so the layout renders it as a plain <script> in <head>.
 *
 * Every payload (pageview, event, performance, error) goes through it:
 *  - `url` and `referrer` lose their query string and hash (share links,
 *    OAuth callbacks and ?callbackUrl= can carry tokens).
 *  - /i/<slug>/... becomes /i/[slug]/... (the slug IS the access token to a
 *    public invoice).
 *  - Any other path segment that looks like an id (uuid, 0x hex, all digits,
 *    or a long token containing a digit) becomes [id].
 *  - On invoice pages the document title is replaced with a constant.
 * If anything goes wrong the payload is dropped rather than sent unredacted.
 */
export const UMAMI_BEFORE_SEND_SCRIPT = `(function(){
var ID=/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|0x[0-9a-f]{6,}|[0-9]+|(?=[^/]*[0-9])[a-z0-9_-]{12,})$/i;
function path(p){var s=p.split("/");for(var i=1;i<s.length;i++){if(!s[i])continue;if(i===2&&s[1]==="i"){s[i]="[slug]";continue}if(ID.test(s[i]))s[i]="[id]"}return s.join("/")}
function clean(u){if(!u)return u;var abs=/^[a-z][a-z0-9+.-]*:/i.test(u);var x=new URL(u,location.origin);var p=path(x.pathname);return abs?x.origin+p:p}
window.${UMAMI_BEFORE_SEND}=function(type,payload){try{if(!payload)return payload;if(payload.url){payload.url=clean(payload.url);if(/^(?:[a-z][a-z0-9+.-]*:\\/\\/[^/]+)?\\/i\\//i.test(payload.url))payload.title="Invoice"}if(payload.referrer)payload.referrer=clean(payload.referrer);return payload}catch(e){return null}};
})();`;
