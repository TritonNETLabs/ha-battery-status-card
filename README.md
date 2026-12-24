# Battery Status Card

A Home Assistant dashboard card that finds every battery in your home and shows what needs doing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/card-dark.png">
  <img src="docs/card-light.png" alt="The card grouped by battery level, with two batteries to replace, two getting low and one device not reporting">
</picture>

- Finds batteries automatically. No entity list to maintain.
- Groups by battery level, area, device type, battery size, connection, floor or manufacturer.
- Tells you what to buy: "You need 4 × AA and 1 × CR2032."
- Handles hundreds of devices: problems first, healthy groups folded away, and search.
- Follows your theme, light or dark, and works on phones.

## Install

### HACS

1. In HACS, open the menu and choose **Custom repositories**.
2. Add this repository's address with the type **Dashboard**.
3. Install **Battery Status Card** and refresh your browser.

### By hand

1. Copy `dist/ha-battery-status-card.js` to `/config/www/`.
2. In **Settings > Dashboards**, open the menu, choose **Resources** and add `/local/ha-battery-status-card.js` as a **JavaScript module**.
3. Refresh your browser. After an update, change the address to `/local/ha-battery-status-card.js?v=2` (then 3, and so on) so the browser doesn't keep the old copy.

## Use

Add **Battery Status Card** from the card picker, or in YAML:

```yaml
type: custom:battery-status-card
```

Everything below is optional, and the visual editor covers all of it.

| Option | Default | What it does |
| --- | --- | --- |
| `title` | | Replaces the headline. The headline then moves into the line below. |
| `group_by` | `level` | The tab the card opens on. |
| `groups` | `[level, area, type, size, connection, all]` | Tabs to show, in order. Also available: `floor`, `manufacturer`. |
| `tiles` | `auto` | `large`, `compact`, or `auto` (compact in a large home). |
| `low` | `15` | Replace or charge at this percentage or less. |
| `medium` | `40` | Getting low at this percentage or less. Must be below 80. |
| `large_home` | `40` | Above this many devices, show problems first and add search. |
| `group_limit` | `12` | In a large home, tiles shown per group before "Show more". |
| `exclude_entities` | | Entities to hide. `*` works in YAML, such as `sensor.*_phone_battery`. |
| `exclude_areas` | | Area ids to hide. |
| `exclude_labels` | | Label ids to hide, set on the entity or its device. |

To change the colours, set `battery-card-low-color`, `battery-card-medium-color` and `battery-card-good-color` in your theme.

## Battery sizes and replacement dates

Home Assistant doesn't know which battery a device takes. Install [Battery Notes](https://github.com/andrew-codechimp/HA-Battery-Notes) and the card picks up sizes, replacement dates and last report times, and adds a **Mark as replaced** button. Without it, those parts stay hidden.

## How batteries are found

- Sensors with the `battery` device class and a percentage.
- On/off battery sensors, when the device has no percentage.
- Device trackers and vacuums that only have a `battery_level` attribute.

Entities you've hidden in Home Assistant, and helpers that combine other batteries, are left out. Device type is worked out from the device's other entities, so a device that only reports its battery may land under Other.

## Develop

There is no build step. Edit `dist/ha-battery-status-card.js`, then:

- `npm test` runs the detection tests.
- Serve this folder (`python -m http.server`) and open `/demo/` to see the card with made-up devices.

## Release

1. Commit your changes.
2. Run `npm version patch` (or `minor`, or `major`). It updates the version and commits it.
3. Run `git push`. Once the tests pass, GitHub publishes the release and HACS offers the update.

Pushes that don't change the version are only checked, not released.

## Licence

[MIT](LICENSE)
