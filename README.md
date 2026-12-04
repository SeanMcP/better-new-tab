# Better New Tab

A new tab page for Chrome and Firefox with:

- A clock with time zone, 12/24-hour and seconds options
- A calendar you can browse by month
- A 7-day weather forecast from [Open-Meteo](https://open-meteo.com)
- Post-it notes that you can rearrange and group by color, stored only on this device
- News from [yesterday's Hacker News front page](https://news.ycombinator.com/front), with a choice of 1–30 stories (default 5)
- Custom background and accent colors

The four widgets below the clock share two equal columns with content-sized rows and stack on narrow screens.
News follows Hacker News's previous UTC day and page order. Stories are cached locally for
30 minutes, with dated cached results available if a refresh fails. Clicked article and
comments links are dimmed independently, with viewed URLs stored only on this device.
Fetching News requires the extension's Hacker News host
permission; a plain local web preview may be blocked by CORS.

## Install

### Chrome

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `extension` folder.

### Firefox

The extension works in Firefox without changes.

1. Open `about:debugging` and select **This Firefox**.
2. Click **Load Temporary Add-on** and select `extension/manifest.json`.

When Firefox closes, it removes temporary add-ons. Permanent installation requires a Mozilla-signed add-on.

## Hide Chrome's footer

1. Click **Customize Chrome** at the bottom of the new tab page.
2. Turn off **Show footer on New Tab page**.
