---
"@whitehash/capture": patch
"@whitehash/chain-reader": patch
"@whitehash/market": patch
"@whitehash/react": patch
"@whitehash/runtime": patch
"@whitehash/ui": patch
---

Update runtime dependencies to current releases, and allow Puppeteer 26 for captures. `@whitehash/ui` now uses the renamed stable `@base-ui/react` package.

`ToggleGroup` keyboard navigation follows the new Base UI: Home and End now jump to the first and last item, and the up and down arrows no longer move focus in its horizontal layout. Left and right arrows work as before.
