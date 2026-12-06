# DNS settings screenshots

These screenshots use synthetic Control API and Clash API fixtures. They contain
no real subscription, endpoint credentials or user configuration.

| Standard Clash API before                                                    | Standard Clash API after                                   |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------- |
| ![Before: invented fake-ip mode and empty resolver lists](hosted-before.png) | ![After: an explicit capability message](hosted-after.png) |

The before screenshot was captured from upstream commit `747de39`. The remaining
screenshots show the managed DNS editor introduced by this change:

- [Active Profile DNS controls](managed-editor.png)
- [Composed DNS preview before validation and apply](managed-preview.png)
- [Mobile DNS editor](managed-mobile.png)

To reproduce the current screenshots with Chromium installed:

```sh
pnpm --filter @metacubexd/ui build
DNS_SCREENSHOT_DIR="$PWD/docs/dns-settings" pnpm --filter @metacubexd/ui exec vitest run e2e/dns-settings.spec.ts
```

The browser tests start the production UI on `127.0.0.1:4208` and mock all Control
and Clash API traffic. Set `DNS_TEST_BASE` to reuse an existing test UI server.
