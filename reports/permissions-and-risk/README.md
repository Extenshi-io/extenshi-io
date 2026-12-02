# Permissions & Risk

What do browser extensions actually ask for — and how risky do they score? This
report covers two things extenshi.io is built to measure: the **sensitive
permissions** extensions request, and the **automated risk rating** of the
extensions we've scanned.

> **Snapshot:** 2026-12-02 · Permissions over 441,300 extensions · Risk over 451,604 scanned extensions

## Sensitive permissions requested

Share of extensions whose latest version requests each permission. The benign,
ubiquitous ones (`storage`, `activeTab`, `alarms`) are intentionally excluded —
these are the ones that meaningfully widen access to you or your browsing.

| Permission | What it grants | Extensions | Share |
|---|---|---:|---:|
| `tabs` | Read your tabs | 117,705 | 26.7% |
| `downloads` | Manage downloads | 28,228 | 6.4% |
| `<all_urls>` | Access all sites | 26,382 | 6.0% |
| `cookies` | Read/write cookies | 22,025 | 5.0% |
| `webRequest` | Intercept web requests | 21,818 | 4.9% |
| `webNavigation` | Track navigation | 16,763 | 3.8% |
| `declarativeNetRequest` | Modify network requests | 14,310 | 3.2% |
| `webRequestBlocking` | Block web requests | 7,369 | 1.7% |
| `bookmarks` | Read/write bookmarks | 7,187 | 1.6% |
| `nativeMessaging` | Talk to native apps | 6,293 | 1.4% |
| `clipboardRead` | Read clipboard | 5,188 | 1.2% |
| `debugger` | Attach the debugger | 4,817 | 1.1% |
| `history` | Read browsing history | 3,902 | 0.9% |
| `proxy` | Control proxy settings | 3,134 | 0.7% |
| `management` | Manage other extensions | 2,739 | 0.6% |
| `geolocation` | Access location | 1,520 | 0.3% |
| `privacy` | Change privacy settings | 1,254 | 0.3% |

Raw data: [`data/sensitive-permissions.csv`](./data/sensitive-permissions.csv)

## Risk distribution

extenshi.io runs automated security scans and assigns each scanned extension a
risk tier. Across **451,604** extensions scanned so far:

| Risk tier | Extensions | Share |
|---|---:|---:|
| Critical | 2,606 | 0.6% |
| High | 148 | 0.0% |
| Medium | 15,067 | 3.3% |
| Low | 177,656 | 39.3% |
| None | 256,127 | 56.7% |

**2,754** extensions (0.6%) scored **High or Critical**.

Raw data: [`data/risk-distribution.csv`](./data/risk-distribution.csv)

## How to read this

A permission isn't a verdict — `tabs` or `<all_urls>` are load-bearing for
plenty of legitimate tools. The risk tier is the automated judgement that
weighs permissions *together with* code-level signals from the scan. See the
methodology and disclaimer at
<https://catalog.extenshi.io/disclaimers/security-risk>.

## Methodology

Permission counts use each extension's latest visible snapshot
(`permissionsRequired`). Risk uses each extension's latest **completed** scan,
so the denominator is "extensions scanned", not the whole catalog — scan
coverage grows over time. Source: public store listings + extenshi.io scans.

## License

[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) — attribution to
**extenshi.io** (<https://extenshi.io>).
