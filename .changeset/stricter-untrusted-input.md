---
"@whitehash/archive": patch
"@whitehash/capture": patch
"@whitehash/onchfs-proxy": patch
"@whitehash/runtime": patch
---

Handle untrusted artwork more strictly:

- `@whitehash/capture` compares each `allowlist` entry with the exact origin and the normalized path, and applies the list to redirects and later page navigations. If your artwork gateway redirects to another address, add that address to the list. Entries must be full URLs, so a bare `https://` no longer allows every site.
- `@whitehash/runtime` ignores messages that do not come from the artwork's own window, and malformed ones no longer stop the controller.
- `@whitehash/archive` also checks artwork files named `integrity.json` and rejects links inside an archive. An older archive that contains either needs to be recreated to pass verification.
- `@whitehash/onchfs-proxy` passes on only the artwork headers it needs, refuses service worker scripts, and keeps scripts out of shared caches.
